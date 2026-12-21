#!/bin/sh
# Run as root on the TV after installing the separate autonomous IPK.
# No credentials are displayed, no existing session is copied, no system partition is modified.
set -eu
umask 077
A=it.ennio.telesera.autonomous
S="$A.service"
D=/var/luna-service2-dev
ROOT=/media/developer/telesera-test
DEST=/media/internal/.telesera-autonomous-private
APP=/media/developer/apps/usr/palm/applications/$A/appinfo.json
C="$D/client-permissions.d/$A.app.json"
P="$D/api-permissions.d/$S.api.public.json"
NODE=/usr/bin/node
test "$(id -u)" = 0
test -x "$NODE"
test -f "$APP"
test -f "$C"
test -r "$ROOT/private/config.json"
"$NODE" -e 'var a=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(a.id!=="it.ennio.telesera.autonomous"||a.version!=="0.2.1")process.exit(1)' "$APP"

# Root can obtain the real sandbox uid/gid without revealing a token.
R=$(luna-send -n 1 -w 7000 "luna://$S/ping" '{}')
IDS=$("$NODE" -e 'var r=JSON.parse(process.argv[1]);function valid(x){return typeof x==="number"&&x>=1000&&x<=65534&&Math.floor(x)===x}if(!r.returnValue||r.version!=="0.2.1"||r.activityMode!=="local"||!valid(r.uid)||!valid(r.gid)||r.running)process.exit(1);process.stdout.write(r.uid+" "+r.gid)' "$R")
set -- $IDS
test "$#" = 2
U=$1
G=$2

# ping creates the actual service jail before the app-specific legacy RNG setup.
sh "$(dirname "$0")/ensure-jail-random.sh" "$U"

if [ ! -e "$DEST" ] && [ ! -L "$DEST" ]; then
    # Stage in a root-owned 0700 directory before handing it to the sandbox.
    T=$(mktemp -d /media/internal/.telesera-setup-XXXXXX)
    trap 'if [ -n "${T:-}" ]; then rm -f "$T/credentials.json"; rmdir "$T" 2>/dev/null || true; fi' EXIT HUP INT TERM
    "$NODE" -e 'var f=require("fs"),r=JSON.parse(f.readFileSync(process.argv[1],"utf8"));if(typeof r.api_id!=="number"||r.api_id<=0||Math.floor(r.api_id)!==r.api_id||r.api_id>2147483647||typeof r.api_hash!=="string"||!/^[a-f0-9]{32}$/i.test(r.api_hash))process.exit(1);f.writeFileSync(process.argv[2],JSON.stringify({api_id:r.api_id,api_hash:r.api_hash}),{mode:384,flag:"wx"})' "$ROOT/private/config.json" "$T/credentials.json"
    chmod 600 "$T/credentials.json"
    chmod 700 "$T"
    chown "$U:$G" "$T/credentials.json" "$T"
    "$NODE" -e 'var f=require("fs");try{f.lstatSync(process.argv[2]);process.exit(1)}catch(e){if(e.code!=="ENOENT")throw e}f.renameSync(process.argv[1],process.argv[2])' "$T" "$DEST"
    T=
    trap - EXIT HUP INT TERM
else
    "$NODE" -e 'var f=require("fs"),d=f.lstatSync(process.argv[1]),c=f.lstatSync(process.argv[1]+"/credentials.json"),u=Number(process.argv[2]);if(!d.isDirectory()||!c.isFile()||d.uid!==u||c.uid!==u||(d.mode&511)!==448||(c.mode&511)!==384)process.exit(1)' "$DEST" "$U"
fi

# Reapply only the same app-specific compatibility rule proven by the probe.
# The start method additionally verifies the bus-provided caller identity.
B=$(mktemp -d "$ROOT/autonomous-permissions-XXXXXX")
cp -p "$C" "$B/client-original.json"
if [ -f "$P" ]; then cp -p "$P" "$B/api-public-original.json"; fi
printf '%s\n' '{"it.ennio.telesera.autonomous-*":["public","it.ennio.telesera.autonomous.service.group"]}' > "$C"
printf '%s\n' '{"public":["it.ennio.telesera.autonomous.service/ping"]}' > "$P"
chmod 644 "$P"
ls-control scan-services
luna-send -n 1 -w 3000 "luna://$S/quit" '{}' || true
sleep 2
echo "=== AUTONOMOUS SERVICE CONFIGURED ==="
echo "Private data owner: $U:$G"
echo "Permission backup: $B"
echo "Existing Telesera session has not been copied or modified."
# This must refuse a root CLI request without the app's bus identity.
luna-send -n 1 -w 7000 "luna://$S/start" '{}'
