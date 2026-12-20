#!/bin/sh
# Fresh ARMv7 installation only. No account session transfer, no firmware changes.
set -eu
umask 077
ROOT=/media/developer/telesera-test
A=it.ennio.telesera
HOOK=/var/lib/webosbrew/init.d/25-telesera
APP=/media/developer/apps/usr/palm/applications/$A
NODE=/usr/bin/node
cd "$ROOT"
case "$(uname -m)" in armv7*) ;; *) echo "ERROR: ARMv7 required"; exit 1;; esac
test "$(id -u)" = 0
test -x "$NODE"
test -d /var/lib/webosbrew/init.d
test ! -e "$HOOK"
test ! -e "$APP"
test ! -e "$ROOT/private"
test ! -e "$ROOT/ui"
test ! -e "$ROOT/candidato-bd80094"
test -f "$ROOT/api-credentials.json"
test -f "$ROOT/telesera-webos3-stable.tar.gz"
test -s "$ROOT/${A}_1.1.3_720p.ipk"
test -s "$ROOT/${A}_1.1.3_1080p.ipk"
test -f "$ROOT/detect-resolution.sh"
test -f "$ROOT/install-tv.sh"
if netstat -ltn | grep -q ':3190 '; then
    echo "ERROR: Port 3190 in use"; exit 1
fi
# Validate credentials without printing them.
chmod 600 "$ROOT/api-credentials.json"
"$NODE" -e 'var c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(typeof c.api_id!=="number"||c.api_id<=0||Math.floor(c.api_id)!==c.api_id||c.api_id>2147483647||typeof c.api_hash!=="string"||!/^[a-f0-9]{32}$/i.test(c.api_hash))throw Error("Invalid API credentials")' "$ROOT/api-credentials.json"
STAGE=$(mktemp -d "$ROOT/stable-stage-XXXXXX")
tar -xzf "$ROOT/telesera-webos3-stable.tar.gz" -C "$STAGE"
test -f "$STAGE/telesera-engine"
test -f "$STAGE/ui/index.html"
grep -q 'search-button' "$STAGE/ui/index.html"
grep -q 'checkPlayerControls' "$STAGE/ui/app.js"
(cd "$STAGE" && sha256sum -c SHA256SUMS)
chmod 755 "$STAGE/telesera-engine"
# Create a distinct token for this TV; do not import the first TV's account key.
mkdir -m 700 "$ROOT/private"
"$NODE" -e 'var f=require("fs"),c=JSON.parse(f.readFileSync(process.argv[1],"utf8")),r=process.argv[2];f.writeFileSync(r+"/private/config.json",JSON.stringify({api_id:c.api_id,api_hash:c.api_hash,token:require("crypto").randomBytes(32).toString("hex"),data_dir:r+"/private",ui_dir:r+"/ui",port:3190}),{mode:384,flag:"wx"})' "$ROOT/api-credentials.json" "$ROOT"
mkdir "$ROOT/candidato-bd80094"
mv "$STAGE/telesera-engine" "$ROOT/candidato-bd80094/"
mv "$STAGE/ui" "$ROOT/ui"
# Static UI files are read by the root-owned local engine.
echo "=== STABLE ENGINE AND NEW PRIVATE CONFIG PREPARED ==="
echo "Run sh install-tv.sh, wait for the installed state, then run sh finish-tv.sh."
