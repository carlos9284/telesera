#!/bin/sh
set -eu
SCRIPT="$(dirname "$0")/detect-resolution.sh"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
cat > "$T/luna-send" <<'EOF'
#!/bin/sh
printf '%s\n' "${MOCK_REPLY:-}"
exit "${MOCK_STATUS:-0}"
EOF
chmod 755 "$T/luna-send"
export PATH="$T:$PATH"
unset TELESERA_RESOLUTION
check() {
    EXPECTED="$1"
    export MOCK_REPLY="$2" MOCK_STATUS="${3:-0}"
    ACTUAL=$(sh "$SCRIPT")
    test "$ACTUAL" = "$EXPECTED" || { echo "Expected $EXPECTED, got $ACTUAL" >&2; exit 1; }
}
check 1920x1080 '{"returnValue":true,"UHD":"true"}'
check 1920x1080 '{"returnValue":true,"UHD":true}'
check 1280x720 '{"returnValue":true,"UHD":"false"}'
check 1280x720 '{"returnValue":true,"UHD":false}'
check 1280x720 '{"returnValue":false,"UHD":true}'
check 1280x720 '{"returnValue":true}'
check 1280x720 'invalid'
check 1280x720 '{"returnValue":true,"UHD":true}' 1
test "$(TELESERA_RESOLUTION=1920x1080 sh "$SCRIPT")" = 1920x1080
test "$(TELESERA_RESOLUTION=1280x720 sh "$SCRIPT")" = 1280x720
if TELESERA_RESOLUTION=3840x2160 sh "$SCRIPT"; then exit 1; fi
echo "11 resolution cases passed"
