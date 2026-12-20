#!/bin/sh
set -eu
ROOT=/media/developer/telesera-test
A=it.ennio.telesera
cd "$ROOT"
test "$(id -u)" = 0
test -f private/config.json
test -x candidato-bd80094/telesera-engine
test ! -e "/media/developer/apps/usr/palm/applications/$A"
RES=$(sh ./detect-resolution.sh)
case "$RES" in
    1280x720) TAG=720p ;;
    1920x1080) TAG=1080p ;;
    *) echo "ERROR: Unexpected resolution" >&2; exit 1 ;;
esac
P="$ROOT/${A}_1.1.3_${TAG}.ipk"
test -s "$P"
echo "Selected graphics: $RES"
J=$(printf '{"id":"%s","ipkUrl":"%s","subscribe":true}' "$A" "$P")
luna-send -i -w 30000 luna://com.webos.appInstallService/dev/install "$J"
