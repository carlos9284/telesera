#!/bin/sh
# Install or upgrade only the autonomous app. Never touch stable port 3190.
set -eu
A=it.ennio.telesera.autonomous
ROOT=/media/developer/telesera-autonomous
APP="/media/developer/apps/usr/palm/applications/$A/appinfo.json"
cd "$ROOT"
test "$(id -u)" = 0
case "$(uname -m)" in armv7*) ;; *) echo "ERROR: ARMv7 required"; exit 1 ;; esac
test -x /usr/bin/node
test -r /media/developer/telesera-test/private/config.json
# Check the actual TV library before installing.
test -r /usr/lib/node_modules/webos-service/lib/activitymanager.js
grep -q 'useDummyActivity' /usr/lib/node_modules/webos-service/lib/activitymanager.js
grep -q '_createDummy' /usr/lib/node_modules/webos-service/lib/activitymanager.js
# Fail closed on an unavailable listener check.
LISTENERS=$(netstat -ltn)
if printf '%s\n' "$LISTENERS" | grep -q ':3191 '; then
    echo "ERROR: Autonomous motor is active. Close Telesera Autonomo first."; exit 1
fi
if [ -e "$APP" ]; then
    /usr/bin/node -e 'var a=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(a.id!=="it.ennio.telesera.autonomous"||["0.2.0","0.2.1"].indexOf(a.version)<0)throw Error("Unexpected installed app/version");console.log("Existing autonomous app: "+a.version)' "$APP"
fi
RES=$(sh ./detect-resolution.sh)
case "$RES" in
    1280x720) TAG=720p ;;
    1920x1080) TAG=1080p ;;
    *) echo "ERROR: Unexpected resolution" >&2; exit 1 ;;
esac
P="$ROOT/${A}_0.2.1_${TAG}.ipk"
test -s "$P"
echo "Selected autonomous graphics: $RES"
J=$(printf '{"id":"%s","ipkUrl":"%s","subscribe":true}' "$A" "$P")
luna-send -i -w 30000 luna://com.webos.appInstallService/dev/install "$J"
