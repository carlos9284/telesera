use std::{sync::Mutex, time::Duration};
use tokio::{sync::Notify, time::Instant};

pub struct Lease {
    last_seen: Mutex<Instant>,
    timeout: Duration,
    stop: Notify,
}

impl Lease {
    pub fn new(timeout: Duration) -> Self {
        Self {
            last_seen: Mutex::new(Instant::now()),
            timeout,
            stop: Notify::new(),
        }
    }

    pub fn touch(&self) {
        *self.last_seen.lock().expect("lease lock") = Instant::now();
    }

    pub fn stop(&self) {
        self.stop.notify_one();
    }

    pub async fn wait(&self) {
        loop {
            let deadline = *self.last_seen.lock().expect("lease lock") + self.timeout;
            tokio::select! {
                _ = self.stop.notified() => return,
                _ = tokio::time::sleep_until(deadline) => {
                    if Instant::now() >= *self.last_seen.lock().expect("lease lock") + self.timeout {
                        return;
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn stop_before_wait_is_not_lost() {
        let lease = Lease::new(Duration::from_secs(60));
        lease.stop();
        tokio::time::timeout(Duration::from_secs(1), lease.wait())
            .await
            .expect("stop was lost");
    }

    #[tokio::test]
    async fn expired_lease_stops() {
        let lease = Lease::new(Duration::from_secs(1));
        *lease.last_seen.lock().unwrap() = Instant::now() - Duration::from_secs(2);
        tokio::time::timeout(Duration::from_secs(1), lease.wait())
            .await
            .expect("lease did not expire");
    }

    #[tokio::test]
    async fn heartbeat_renews_lease() {
        let lease = Lease::new(Duration::from_secs(60));
        *lease.last_seen.lock().unwrap() = Instant::now() - Duration::from_secs(120);
        lease.touch();
        assert!(
            tokio::time::timeout(Duration::from_millis(20), lease.wait())
                .await
                .is_err()
        );
    }
}
