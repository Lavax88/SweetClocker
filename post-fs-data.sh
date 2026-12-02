#!/system/bin/sh
MODDIR="${0%/*}"
[ "$MODDIR" = "$0" ] && MODDIR="."
case "$MODDIR" in
    *modules_update*) [ -d "/data/adb/modules/sweetclocker" ] && MODDIR="/data/adb/modules/sweetclocker" ;;
esac

SCCTL="$MODDIR/bin/arm64-v8a/scctl"
LOG_FILE="/data/local/tmp/sweetclocker.log"

: > "$LOG_FILE" 2>/dev/null || touch "$LOG_FILE" 2>/dev/null
chmod 666 "$LOG_FILE" 2>/dev/null
rm -f "/data/local/tmp/.sweetclocker_state" 2>/dev/null
echo "[$(date '+%Y-%m-%d %H:%M:%S')] post-fs-data.sh: boot start, log truncated" >> "$LOG_FILE"

if [ -f "$SCCTL" ]; then
    chmod 755 "$SCCTL" 2>/dev/null
    exec "$SCCTL" init
fi
