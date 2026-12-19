#!/bin/sh
set -eu
umask 077
ROOT=/media/developer/telesera-test
HOOK=/var/lib/webosbrew/init.d/25-telesera
APP=/media/developer/apps/usr/palm/applications/it.ennio.telesera
NODE=/usr/bin/node
CONFIG="$ROOT/private/config.json"
test "$(id -u)" = 0
test -x "$NODE"
test -d /var/lib/webosbrew/init.d
test -x "$ROOT/candidato-bd80094/telesera-engine"
test -f "$ROOT/ui/index.html"
test -r "$CONFIG"
test -f "$APP/appinfo.json"
test -f "$APP/bootstrap.js"
test ! -e "$HOOK"
if netstat -ltn | grep -q ':3190 '; then
    echo "ERROR: Port 3190 in use"; exit 1
fi
# Provision the installed wrapper locally. The public IPK never contains a token.
"$NODE" -e 'var f=require("fs"),a=process.argv[1],c=JSON.parse(f.readFileSync(process.argv[2],"utf8")),i=JSON.parse(f.readFileSync(a+"/appinfo.json","utf8"));if(i.id!=="it.ennio.telesera"||i.version!=="1.1.3"||!/^[a-f0-9]{64}$/.test(c.token))throw Error("Unexpected app/config");var p=a+"/bootstrap.js",s=f.lstatSync(p);if(!s.isFile())throw Error("Unexpected bootstrap");f.writeFileSync(p,"window.TeleseraTarget="+JSON.stringify("http://127.0.0.1:3190/#token="+c.token)+";\n");' "$APP" "$CONFIG"
# Install the exact Homebrew hook pattern tested on the original TV.
H=$(mktemp /var/lib/webosbrew/init.d/.telesera-XXXXXX)
cat > "$H" <<'HOOKEOF'
#!/bin/sh
ROOT=/media/developer/telesera-test
VERSION=bd80094
ENGINE="$ROOT/candidato-$VERSION/telesera-engine"
CONFIG="$ROOT/private/config.json"
LOG=/tmp/telesera-auto.log
[ -x "$ENGINE" ] || exit 1
[ -r "$CONFIG" ] || exit 1
for p in /proc/[0-9]*/exe; do
    case "$(readlink "$p" 2>/dev/null)" in
        "$ROOT"/*telesera-engine*) echo "Telesera ya esta iniciado"; exit 0 ;;
    esac
done
if netstat -ltn | grep -q ':3190 '; then
    echo "Puerto 3190 ocupado"; exit 1
fi
cd "$ROOT" || exit 1
umask 077
nohup "$ENGINE" --config "$CONFIG" > "$LOG" 2>&1 </dev/null &
echo "Telesera iniciado: $VERSION"
HOOKEOF
sh -n "$H"
chmod 755 "$H"
mv "$H" "$HOOK"
"$HOOK"
sleep 5
netstat -ltn | grep ':3190 '
grep 'ready on loopback:3190' /tmp/telesera-auto.log
echo "=== OPEN TELESERA AND SIGN IN ON THIS TV ==="
