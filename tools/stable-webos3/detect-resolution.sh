#!/bin/sh
# Read-only graphics resolution selection; usable on its own.
set -eu
case "${TELESERA_RESOLUTION:-auto}" in
    1280x720|1920x1080) printf '%s\n' "$TELESERA_RESOLUTION"; exit 0 ;;
    auto) ;;
    *) echo "ERROR: Invalid TELESERA_RESOLUTION" >&2; exit 1 ;;
esac
if INFO=$(luna-send -n 1 -w 5000 luna://com.webos.service.tv.systemproperty/getSystemInfo '{"keys":["UHD"]}' 2>/dev/null) &&
    RES=$(node -e 'var r=JSON.parse(process.argv[1]);if(r.returnValue!==true)process.exit(1);if(r.UHD===true||r.UHD==="true")console.log("1920x1080");else if(r.UHD===false||r.UHD==="false")console.log("1280x720");else process.exit(1)' "$INFO" 2>/dev/null); then
    printf '%s\n' "$RES"
else
    echo "WARNING: UHD detection failed; using 1280x720. Set TELESERA_RESOLUTION to override." >&2
    printf '%s\n' 1280x720
fi
