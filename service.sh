#!/system/bin/sh
MODDIR="${0%/*}"
[ "$MODDIR" = "$0" ] && MODDIR="."
case "$MODDIR" in
    *modules_update*) [ -d "/data/adb/modules/sweetclocker" ] && MODDIR="/data/adb/modules/sweetclocker" ;;
esac
[ ! -f "$MODDIR/bin/arm64-v8a/scctl" ] && [ -f "/data/adb/modules/sweetclocker/bin/arm64-v8a/scctl" ] && MODDIR="/data/adb/modules/sweetclocker"

SCCTL="$MODDIR/bin/arm64-v8a/scctl"
[ -f "$SCCTL" ] || exit 1
chmod 755 "$SCCTL" 2>/dev/null
exec "$SCCTL" daemon
