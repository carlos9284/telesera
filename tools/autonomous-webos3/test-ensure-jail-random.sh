#!/bin/sh
# Mock only the commands used by the helper. No real device nodes or TV paths touched.
set -eu
SCRIPT="$(cd "$(dirname "$0")" && pwd)/ensure-jail-random.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
MARK="$TMP/created"
J=/var/palm/jail/it.ennio.telesera.autonomous.service
R="$J/dev/random"

run_case() (
    KERNEL=$1; STATE=$2; ROOT_UID=${3:-0}
    id() { printf '%s\n' "$ROOT_UID"; }
    uname() { printf '%s\n' "$KERNEL"; }
    readlink() {
        if [ "$STATE" = wrongpath ]; then printf '%s\n' /unexpected/dev
        else printf '%s\n' "$J/dev"; fi
    }
    stat() {
        case "$2:$3" in
            "%u:$J") if [ "$STATE" = wrongowner ]; then echo 1234; else echo 5946; fi ;;
            "%t:%T:$J/dev/urandom") if [ "$STATE" = wrongurandom ]; then echo 1:3; else echo 1:9; fi ;;
            "%t:%T:/dev/random") if [ "$STATE" = wronghost ]; then echo 1:3; else echo 1:8; fi ;;
            "%t:%T:$R") if [ "$STATE" = wrongexisting ]; then echo 1:3; else echo 1:8; fi ;;
            "%a:$R") echo 444 ;;
            *) return 1 ;;
        esac
    }
    test() {
        # Interpret fixed device paths in a simulated jail. All other tests are real.
        if [ "$#" = 2 ]; then
            case "$1:$2" in
                "-d:$J/dev") [ "$STATE" != missingjail ]; return ;;
                "-L:$J/dev/urandom") [ "$STATE" = urandomlink ]; return ;;
                "-c:$J/dev/urandom"|"-c:/dev/random") return 0 ;;
                "-L:$R") [ "$STATE" = randomlink ]; return ;;
                "-e:$R"|"-c:$R")
                    case "$STATE" in existing|wrongexisting) return 0 ;; esac
                    [ -f "$MARK" ]; return ;;
            esac
        elif [ "$#" = 3 ] && [ "$1" = '!' ] && [ "$2" = '-L' ]; then
            case "$3" in
                "$R") [ "$STATE" != randomlink ]; return ;;
                "$J/dev/urandom") [ "$STATE" != urandomlink ]; return ;;
            esac
        fi
        command test "$@"
    }
    mknod() {
        [ "$#" = 6 ] && [ "$1" = -m ] && [ "$2" = 444 ] &&
        [ "$3" = "$R" ] && [ "$4" = c ] && [ "$5" = 1 ] && [ "$6" = 8 ] || return 1
        [ "$STATE" != denied ] || return 1
        : > "$MARK"
    }
    set -- 5946
    . "$SCRIPT"
)
check() {
    EXPECT=$1; CREATE=$2; shift 2
    rm -f "$MARK"
    if run_case "$@" > "$TMP/result" 2>&1; then ACTUAL=ok; else ACTUAL=fail; fi
    if [ "$ACTUAL" != "$EXPECT" ]; then
        cat "$TMP/result" >&2; echo "Unexpected status: $*" >&2; exit 1
    fi
    if [ -f "$MARK" ]; then ACTUAL=yes; else ACTUAL=no; fi
    [ "$ACTUAL" = "$CREATE" ] || { echo "Unexpected device creation: $*" >&2; exit 1; }
}
check ok yes 3.10.19-p.58.digya.k2lp.2 absent
check ok no 3.10.19 existing
check ok no 3.17.0 absent
check ok no 4.4.3 absent
check ok no 6.12.0 absent
check fail no 3.10.19 wrongpath
check fail no 3.10.19 wrongowner
check fail no 3.10.19 missingjail
check fail no 3.10.19 wrongurandom
check fail no 3.10.19 wronghost
check fail no 3.10.19 wrongexisting
check fail no 3.10.19 randomlink
check fail no 3.10.19 urandomlink
check fail no 3.10.19 denied
check fail no 3.10.19 absent 1000
check fail no unknown absent
echo "16 RNG compatibility cases passed"
