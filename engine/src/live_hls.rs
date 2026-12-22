//! Experimental on-demand HLS access for RTMP Telegram livestreams.
//! Groups self-contained 1-second MP4 pieces into longer MPEG-TS HLS segments.
//! Uses a small sliding playlist and does not transcode.
//! Every media URL is authorized with the same local bearer token.
use crate::*;
use axum::extract::Path;
use axum::http::HeaderValue;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

const MAX_SEGMENTS: usize = 24;
const MAX_BYTES: usize = 24 * 1024 * 1024;
const WINDOW: usize = 5;
const PART_MS: i64 = 1000;
const SEGMENT_MS: i64 = 3000;
// Telegram's stream-channel RPC must not be called on every HLS refresh.
const STREAM_POLL_INTERVAL: Duration = Duration::from_secs(5);
const STREAM_STALE_LIMIT: Duration = Duration::from_secs(12);

// The source clock belongs to a Telegram call, not to the HLS player.
// Keep a virtual clock across call changes and source timestamp resets.
#[derive(Clone, Copy)]
struct StreamClock {
    call_id: i64,
    latest: i64,
    offset: i64,
    first: i64,
    discontinuities: u64,
}
impl StreamClock {
    fn discontinuity_sequence(self, oldest: i64) -> u64 {
        self.discontinuities
            .saturating_sub(u64::from(self.discontinuities > 0 && oldest <= self.first))
    }
}

struct Cache {
    pieces: HashMap<(String, i64), Vec<u8>>,
    order: std::collections::VecDeque<(String, i64)>,
    size: usize,
    continuation: HashMap<String, (i64, crate::hls_ts::Continuity)>,
    published: HashMap<String, (i64, i64)>,
    clocks: HashMap<String, StreamClock>,
}
impl Cache {
    fn new() -> Self {
        Self {
            pieces: HashMap::new(),
            order: std::collections::VecDeque::new(),
            size: 0,
            continuation: HashMap::new(),
            published: HashMap::new(),
            clocks: HashMap::new(),
        }
    }
    fn update_clock(&mut self, id: &str, call_id: i64, latest: i64, oldest: i64) -> StreamClock {
        let clock = if let Some(mut previous) = self.clocks.get(id).copied() {
            let next = self.continuation.get(id).map(|(next, _)| *next);
            let reset = previous.call_id != call_id || latest < previous.latest - 6_000;
            let gap = next.is_some_and(|next| {
                next < oldest + previous.offset && next < latest + previous.offset - 24_000
            });
            if reset || gap {
                // Preserve old cached bytes for outstanding HTTP requests, but
                // never publish the old window again after a source restart.
                let first = next.unwrap_or(previous.first);
                self.published.remove(id);
                self.continuation.remove(id);
                eprintln!(
                    "HLS timeline reset chat={} previous_latest={} latest={} first={} gap={}",
                    id, previous.latest, latest, first, gap
                );
                StreamClock {
                    call_id,
                    latest,
                    offset: first - oldest,
                    first,
                    discontinuities: previous.discontinuities + 1,
                }
            } else {
                previous.latest = previous.latest.max(latest);
                previous
            }
        } else {
            StreamClock {
                call_id,
                latest,
                offset: 0,
                first: oldest,
                discontinuities: 0,
            }
        };
        self.clocks.insert(id.to_owned(), clock);
        clock
    }
    fn get(&self, id: &str, time: i64) -> Option<Vec<u8>> {
        self.pieces.get(&(id.to_owned(), time)).cloned()
    }
    fn contains(&self, id: &str, time: i64) -> bool {
        self.pieces.contains_key(&(id.to_owned(), time))
    }
    fn has_window(&self, id: &str, first: i64, last: i64) -> bool {
        (first..=last)
            .step_by(SEGMENT_MS as usize)
            .all(|ts| self.contains(id, ts))
    }
    fn put(&mut self, id: String, time: i64, bytes: Vec<u8>) {
        let key = (id, time);
        if self.pieces.contains_key(&key) {
            return;
        }
        self.size += bytes.len();
        self.order.push_back(key.clone());
        self.pieces.insert(key, bytes);
        while self.order.len() > MAX_SEGMENTS || self.size > MAX_BYTES {
            if let Some(key) = self.order.pop_front()
                && let Some(bytes) = self.pieces.remove(&key)
            {
                self.size -= bytes.len();
            }
        }
    }
}
static CACHE: OnceLock<tokio::sync::Mutex<Cache>> = OnceLock::new();
static BUILD_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
fn build_lock() -> &'static tokio::sync::Mutex<()> {
    BUILD_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}
static JOINED: OnceLock<tokio::sync::Mutex<HashMap<String, i64>>> = OnceLock::new();
fn joined() -> &'static tokio::sync::Mutex<HashMap<String, i64>> {
    JOINED.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()))
}

/// Join each distinct Telegram call, not just each channel.
async fn ensure_join(
    app: &Shared,
    id: &str,
    call: tl::enums::InputGroupCall,
    call_id: i64,
) -> ApiResult<()> {
    let mut guard = joined().lock().await;
    if guard.get(id) == Some(&call_id) {
        return Ok(());
    }
    crate::live_join::join_spectator(app, call).await?;
    guard.insert(id.to_owned(), call_id);
    Ok(())
}

fn cache() -> &'static tokio::sync::Mutex<Cache> {
    CACHE.get_or_init(|| tokio::sync::Mutex::new(Cache::new()))
}

async fn source(app: &Shared, id: &str) -> ApiResult<(tl::enums::InputGroupCall, i32, i64)> {
    let peer = telegram::peer(app, id).await?;
    let Peer::Channel(_) = peer else {
        return Err(bad("HLS requires a channel"));
    };
    let reference = telegram::peer_ref(app, id).await?;
    let full = app
        .client
        .invoke(&tl::functions::channels::GetFullChannel {
            channel: reference.into(),
        })
        .await?;
    let tl::enums::messages::ChatFull::Full(full) = full;
    let tl::enums::ChatFull::ChannelFull(details) = full.full_chat else {
        return Err(bad("unsupported channel"));
    };
    let call = details.call.ok_or_else(|| bad("no active livestream"))?;
    let group = app
        .client
        .invoke(&tl::functions::phone::GetGroupCall {
            call: call.clone(),
            limit: 0,
        })
        .await?;
    let tl::enums::phone::GroupCall::Call(group) = group;
    let tl::enums::GroupCall::Call(info) = group.call else {
        return Err(bad("livestream ended"));
    };
    if info.schedule_date.is_some() || !info.rtmp_stream {
        return Err(bad("RTMP live stream unavailable"));
    }
    let dc = info
        .stream_dc_id
        .ok_or_else(|| bad("media datacenter unavailable"))?;
    Ok((call, dc, info.id))
}

#[derive(Clone)]
struct StreamSnapshot {
    call: tl::enums::InputGroupCall,
    dc: i32,
    call_id: i64,
    selected: i64,
    polled: Instant,
}

#[derive(Default)]
struct StreamQueryState {
    snapshots: HashMap<String, StreamSnapshot>,
    blocked_until: HashMap<String, Instant>,
}

static STREAM_QUERY_STATE: OnceLock<tokio::sync::Mutex<StreamQueryState>> = OnceLock::new();
static STREAM_QUERY_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

fn stream_query_state() -> &'static tokio::sync::Mutex<StreamQueryState> {
    STREAM_QUERY_STATE.get_or_init(|| tokio::sync::Mutex::new(StreamQueryState::default()))
}

fn stream_query_lock() -> &'static tokio::sync::Mutex<()> {
    STREAM_QUERY_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn flood_wait_duration(message: &str) -> Option<Duration> {
    let offset = message.find("FLOOD_WAIT")?;
    let suffix = &message[offset + "FLOOD_WAIT".len()..];
    let seconds = suffix
        .strip_prefix('_')
        .and_then(|part| {
            part.chars()
                .take_while(|ch| ch.is_ascii_digit())
                .collect::<String>()
                .parse::<u64>()
                .ok()
        })
        .or_else(|| {
            suffix.split("value:").nth(1).and_then(|part| {
                part.trim_start()
                    .chars()
                    .take_while(|ch| ch.is_ascii_digit())
                    .collect::<String>()
                    .parse::<u64>()
                    .ok()
            })
        })
        .unwrap_or(10);
    // Add a small margin to the Telegram-reported wait and cap malformed values.
    Some(Duration::from_secs(seconds.clamp(1, 300) + 2))
}

async fn record_stream_flood_wait(id: &str, error: &ApiError) -> bool {
    let Some(delay) = flood_wait_duration(&error.1) else {
        return false;
    };
    let deadline = Instant::now() + delay;
    let mut state = stream_query_state().lock().await;
    state
        .blocked_until
        .entry(id.to_owned())
        .and_modify(|previous| *previous = (*previous).max(deadline))
        .or_insert(deadline);
    eprintln!(
        "HLS Telegram FLOOD_WAIT chat={} pause_secs={}",
        id,
        delay.as_secs()
    );
    true
}

async fn stream_query_paused(id: &str) -> bool {
    let state = stream_query_state().lock().await;
    state
        .blocked_until
        .get(id)
        .is_some_and(|deadline| *deadline > Instant::now())
}

// A shared, serialized poll serves both HLS and the one-shot MP4 diagnostic.
// Keep a short-lived source snapshot instead of reissuing three Telegram RPCs
// for every native-player playlist refresh.
async fn stream_snapshot(app: &Shared, id: &str) -> ApiResult<StreamSnapshot> {
    let _poll_guard = stream_query_lock().lock().await;
    let now = Instant::now();
    {
        let state = stream_query_state().lock().await;
        let cached = state.snapshots.get(id);
        if let Some(deadline) = state.blocked_until.get(id).filter(|time| **time > now) {
            if let Some(snapshot) =
                cached.filter(|snapshot| now.duration_since(snapshot.polled) < STREAM_STALE_LIMIT)
            {
                return Ok(snapshot.clone());
            }
            return Err(ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                format!(
                    "Telegram stream query cooldown: {} seconds",
                    deadline
                        .saturating_duration_since(now)
                        .as_secs()
                        .saturating_add(1)
                ),
            ));
        }
        if let Some(snapshot) =
            cached.filter(|snapshot| now.duration_since(snapshot.polled) < STREAM_POLL_INTERVAL)
        {
            return Ok(snapshot.clone());
        }
    }

    let response: ApiResult<StreamSnapshot> = async {
        let (call, dc, call_id) = source(app, id).await?;
        ensure_join(app, id, call.clone(), call_id).await?;
        let stream = app
            .pool
            .invoke_in_dc(
                dc,
                &tl::functions::phone::GetGroupCallStreamChannels { call: call.clone() },
            )
            .await?;
        let tl::enums::phone::GroupCallStreamChannels::Channels(stream) = stream;
        let selected = stream
            .channels
            .iter()
            .find_map(|channel| {
                let tl::enums::GroupCallStreamChannel::Channel(ch) = channel;
                (ch.channel == 1).then_some(ch.last_timestamp_ms)
            })
            .ok_or_else(|| bad("unified channel not found"))?;
        Ok(StreamSnapshot {
            call,
            dc,
            call_id,
            selected,
            polled: Instant::now(),
        })
    }
    .await;

    match response {
        Ok(snapshot) => {
            let mut state = stream_query_state().lock().await;
            state.blocked_until.remove(id);
            state.snapshots.insert(id.to_owned(), snapshot.clone());
            Ok(snapshot)
        }
        Err(error) => {
            if record_stream_flood_wait(id, &error).await {
                let state = stream_query_state().lock().await;
                if let Some(snapshot) = state.snapshots.get(id).filter(|snapshot| {
                    Instant::now().duration_since(snapshot.polled) < STREAM_STALE_LIMIT
                }) {
                    return Ok(snapshot.clone());
                }
            }
            Err(error)
        }
    }
}

pub(crate) async fn sample_source(
    app: &Shared,
    id: &str,
) -> ApiResult<(tl::enums::InputGroupCall, i32, i64)> {
    let snapshot = stream_snapshot(app, id).await?;
    Ok((snapshot.call, snapshot.dc, snapshot.selected))
}

pub async fn playlist(State(app): State<Shared>, Path(id): Path<String>) -> ApiResult<Response> {
    // A single producer builds in chronological order. Segment HTTP requests
    // are cache-only and never wait for Telegram RPCs or the producer lock.
    let started = std::time::Instant::now();
    let _build_guard = build_lock().lock().await;
    let stream = stream_snapshot(&app, &id).await?;
    let (call, dc, call_id, selected) = (stream.call, stream.dc, stream.call_id, stream.selected);
    // Advertise only complete 3-second segments that are safely behind live.
    // Keep the advertised window inside Telegram's short media retention buffer.
    let source_newest = (selected - 4000).div_euclid(SEGMENT_MS) * SEGMENT_MS;
    if source_newest < WINDOW as i64 * SEGMENT_MS {
        return Err(bad("live buffer not ready"));
    }
    let source_oldest = source_newest - (WINDOW as i64 - 1) * SEGMENT_MS;
    let (clock, next) = {
        let mut guard = cache().lock().await;
        let clock = guard.update_clock(&id, call_id, selected, source_oldest);
        let next = guard.continuation.get(&id).map(|(next, _)| *next);
        (clock, next)
    };
    let oldest = source_oldest + clock.offset;
    let newest = source_newest + clock.offset;
    // Bridge a short gap if the player refreshed late but Telegram still
    // retains the intervening fragments. Never regenerate older segments.
    let first = match next {
        Some(next) if next < oldest && next >= selected + clock.offset - 24_000 => next,
        _ => oldest.max(clock.first),
    };
    // During a Telegram cooldown, serve only previously buffered fragments.
    // In particular, do not immediately retry a failed three-part download.
    if !stream_query_paused(&id).await {
        for ts in (first..=newest).step_by(SEGMENT_MS as usize) {
            if cache().lock().await.contains(&id, ts) || next.is_some_and(|next| ts < next) {
                continue;
            }
            // Reuse the call and data center found once for this playlist.
            if let Err(error) =
                build_segment(&app, &id, call.clone(), dc, call_id, ts - clock.offset, ts).await
            {
                if error.1.contains("VIDEO_CHANNEL_INVALID") {
                    joined().lock().await.remove(&id);
                }
                record_stream_flood_wait(&id, &error).await;
                eprintln!(
                    "HLS build failed chat={} time_ms={} error={}",
                    id, ts, error.1
                );
                break;
            }
        }
    }
    // Never advertise an unavailable segment. If a refresh failed, retain
    // the previous complete playlist while its fragments are still cached.
    let (oldest, newest) = {
        let mut guard = cache().lock().await;
        if oldest >= clock.first
            && guard.has_window(&id, oldest, newest)
            && guard
                .published
                .get(&id)
                .is_none_or(|&(previous, last)| oldest >= previous && newest >= last)
        {
            guard.published.insert(id.clone(), (oldest, newest));
            (oldest, newest)
        } else {
            guard
                .published
                .get(&id)
                .copied()
                .filter(|&(first, last)| {
                    first >= clock.first
                        && last >= selected + clock.offset - 30_000
                        && guard.has_window(&id, first, last)
                })
                .ok_or_else(|| bad("live buffer not ready"))?
        }
    };
    eprintln!(
        "HLS ready playlist chat={} latest={} oldest={} newest={} prepare_ms={}",
        id,
        selected,
        oldest,
        newest,
        started.elapsed().as_millis()
    );
    let token = &app.config.token;
    let mut body = format!(
        "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:3\n#EXT-X-MEDIA-SEQUENCE:{}\n",
        oldest / SEGMENT_MS
    );
    if clock.discontinuities > 0 {
        body.push_str(&format!(
            "#EXT-X-DISCONTINUITY-SEQUENCE:{}\n",
            clock.discontinuity_sequence(oldest)
        ));
    }
    for ts in (oldest..=newest).step_by(SEGMENT_MS as usize) {
        if clock.discontinuities > 0 && ts == clock.first {
            body.push_str("#EXT-X-DISCONTINUITY\n");
        }
        body.push_str(&format!("#EXTINF:3.000,\nsegment/{ts}?token={token}\n"));
    }
    Ok((
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/vnd.apple.mpegurl"),
            ),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("no-cache, no-store"),
            ),
        ],
        body,
    )
        .into_response())
}

async fn fetch_three(
    app: &Shared,
    call: tl::enums::InputGroupCall,
    dc: i32,
    timestamp: i64,
) -> ApiResult<(Vec<u8>, Vec<u8>, Vec<u8>)> {
    tokio::try_join!(
        fetch_piece(app, call.clone(), dc, timestamp),
        fetch_piece(app, call.clone(), dc, timestamp + PART_MS),
        fetch_piece(app, call, dc, timestamp + 2 * PART_MS)
    )
}

async fn fetch_piece(
    app: &Shared,
    call: tl::enums::InputGroupCall,
    dc: i32,
    part_time: i64,
) -> ApiResult<Vec<u8>> {
    let request = tl::functions::upload::GetFile {
        precise: false,
        cdn_supported: false,
        location: tl::enums::InputFileLocation::InputGroupCallStream(
            tl::types::InputGroupCallStream {
                call,
                time_ms: part_time,
                scale: 0,
                video_channel: Some(1),
                video_quality: Some(2),
            },
        ),
        offset: 0,
        limit: 1024 * 1024,
    };
    let response = app.pool.invoke_in_dc(dc, &request).await?;
    let tl::enums::upload::File::File(file) = response else {
        return Err(bad("unexpected Telegram stream response"));
    };
    let mp4 = crate::stream_part::extract_single_mp4(&file.bytes).map_err(bad)?;
    Ok(mp4.to_vec())
}

pub async fn segment(
    State(_app): State<Shared>,
    Path((id, time)): Path<(String, String)>,
) -> ApiResult<Response> {
    let timestamp: i64 = time.parse().map_err(|_| bad("invalid HLS timestamp"))?;
    if timestamp <= 0 || timestamp % SEGMENT_MS != 0 {
        return Err(bad("invalid segment timestamp"));
    }
    let data = cache().lock().await.get(&id, timestamp);
    if let Some(data) = data {
        eprintln!("HLS served chat={} time_ms={}", id, timestamp);
        return Ok(([(header::CONTENT_TYPE, "video/mp2t")], data).into_response());
    }
    eprintln!("HLS cache miss chat={} time_ms={}", id, timestamp);
    Err(missing("HLS segment not in the ready buffer"))
}

async fn build_segment(
    app: &Shared,
    id: &str,
    call: tl::enums::InputGroupCall,
    dc: i32,
    call_id: i64,
    source_timestamp: i64,
    timestamp: i64,
) -> ApiResult<()> {
    // Telegram exposes independent one-second MP4 fragments. Fetch all three
    // concurrently to stay ahead of the LG player's three-second deadline.
    let started = std::time::Instant::now();
    let (a, b, c) = match fetch_three(app, call.clone(), dc, source_timestamp).await {
        Ok(parts) => parts,
        Err(error) if error.1.contains("GROUPCALL_JOIN_MISSING") => {
            joined().lock().await.remove(id);
            ensure_join(app, id, call.clone(), call_id).await?;
            fetch_three(app, call, dc, source_timestamp).await?
        }
        Err(error) => return Err(error),
    };
    let downloaded_ms = started.elapsed().as_millis();
    let mut continuity = cache()
        .lock()
        .await
        .continuation
        .get(id)
        .and_then(|(next, state)| (*next == timestamp).then(|| state.clone()))
        .unwrap_or_else(crate::hls_ts::Continuity::new);
    let mut data = Vec::new();
    for (index, mp4) in [a, b, c].into_iter().enumerate() {
        let part_time = timestamp + (index as i64) * PART_MS;
        let piece = crate::hls_ts::remux(&mp4, part_time, &mut continuity).map_err(bad)?;
        data.extend_from_slice(&piece);
    }
    eprintln!(
        "HLS built chat={} time_ms={} source_ms={} download_ms={} total_ms={} ts_bytes={}",
        id,
        timestamp,
        source_timestamp,
        downloaded_ms,
        started.elapsed().as_millis(),
        data.len()
    );
    let mut guard = cache().lock().await;
    guard
        .continuation
        .insert(id.to_owned(), (timestamp + SEGMENT_MS, continuity));
    guard.put(id.to_owned(), timestamp, data);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flood_wait_parser_handles_telegram_errors_and_defaults() {
        assert_eq!(
            flood_wait_duration(
                "rpc error 420: FLOOD_WAIT caused by phone.getGroupCallStreamChannels (value: 3)"
            )
            .unwrap()
            .as_secs(),
            5
        );
        assert_eq!(flood_wait_duration("FLOOD_WAIT_7").unwrap().as_secs(), 9);
        assert_eq!(flood_wait_duration("FLOOD_WAIT").unwrap().as_secs(), 12);
        assert_eq!(
            flood_wait_duration("FLOOD_WAIT (value: 9999)")
                .unwrap()
                .as_secs(),
            302
        );
        assert!(flood_wait_duration("GROUPCALL_JOIN_MISSING").is_none());
    }

    #[test]
    fn restart_preserves_sequence_and_drops_old_playlist() {
        let mut cache = Cache::new();
        let id = "channel";
        cache.update_clock(id, 1, 585_000, 567_000);
        cache
            .continuation
            .insert(id.to_owned(), (582_000, crate::hls_ts::Continuity::new()));
        cache.published.insert(id.to_owned(), (567_000, 579_000));
        cache.put(id.to_owned(), 579_000, vec![1]);
        let clock = cache.update_clock(id, 2, 22_000, 6_000);
        assert_eq!(clock.first, 582_000);
        assert_eq!(6_000 + clock.offset, 582_000);
        assert_eq!(clock.discontinuity_sequence(582_000), 0);
        assert_eq!(clock.discontinuity_sequence(585_000), 1);
        assert!(!cache.published.contains_key(id));
        assert!(!cache.continuation.contains_key(id));
        assert_eq!(cache.get(id, 579_000), Some(vec![1]));
    }

    #[test]
    fn same_call_clock_reset_is_detected_but_small_jitter_is_not() {
        let mut cache = Cache::new();
        let id = "channel";
        cache.update_clock(id, 1, 585_000, 567_000);
        let clock = cache.update_clock(id, 1, 582_000, 564_000);
        assert_eq!(clock.discontinuities, 0);
        assert_eq!(clock.latest, 585_000);
        let clock = cache.update_clock(id, 1, 22_000, 6_000);
        assert_eq!(clock.discontinuities, 1);
        assert_eq!(6_000 + clock.offset, 567_000);
    }
}
