#!/bin/sh
# Only the already-created Telesera service jail, only Linux 3.x before 3.17.
# Keep getrandom's original entropy readiness check; do not change system policy.
set -eu
fail() { echo "ERROR: Telesera RNG setup: $*" >&2; exit 1; }
test "$(id -u)" = 0 || fail "root required"
test "$#" = 1 || fail "expected sandbox UID from ping"
U=$1
case "$U" in ''|*[!0-9]*) fail "invalid UID" ;; esac
test "$U" -ge 1000 && test "$U" -le 65534 || fail "invalid UID"
K=$(uname -r) || fail "cannot read kernel version"
MAJOR=${K%%.*}
REST=${K#*.}
MINOR=${REST%%.*}
case "$MAJOR:$MINOR" in *[!0-9:]*|:*|*:) fail "unrecognized kernel version" ;; esac
if test "$MAJOR" -gt 3 || { test "$MAJOR" -eq 3 && test "$MINOR" -ge 17; }; then
    echo "RNG: kernel $K, no legacy device change"
    exit 0
fi
test "$MAJOR" -eq 3 || fail "unsupported kernel version"
J=/var/palm/jail/it.ennio.telesera.autonomous.service
R="$J/dev/random"
test -d "$J/dev" || fail "service jail is not ready"
test "$(readlink -f "$J/dev")" = "$J/dev" || fail "unexpected jail path"
test "$(stat -c '%u' "$J")" = "$U" || fail "unexpected jail owner"
test ! -L "$J/dev/urandom" || fail "unexpected urandom symlink"
test -c "$J/dev/urandom" || fail "urandom is not a character device"
test "$(stat -c '%t:%T' "$J/dev/urandom")" = "1:9" || fail "unexpected urandom device"
test ! -L "$R" || fail "unexpected random symlink"
if test -e "$R"; then
    test -c "$R" && test "$(stat -c '%t:%T' "$R")" = "1:8" || fail "unexpected existing random entry"
    echo "RNG: existing genuine random device retained"
    exit 0
fi
test -c /dev/random && test "$(stat -c '%t:%T' /dev/random)" = "1:8" || fail "unexpected host random device"
# This creates a device node in the app's own jail on /var, not a firmware partition.
mknod -m 444 "$R" c 1 8 || fail "could not create device"
test ! -L "$R" && test -c "$R" && test "$(stat -c '%t:%T' "$R")" = "1:8" && test "$(stat -c '%a' "$R")" = 444 || fail "new device failed verification"
echo "RNG: added read-only kernel random device to Telesera jail"
