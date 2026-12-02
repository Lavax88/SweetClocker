#!/system/bin/sh
MODDIR="${0%/*}"
[ "$MODDIR" = "$0" ] && MODDIR="."
case "$MODDIR" in
    *modules_update*) [ -d "/data/adb/modules/sweetclocker" ] && MODDIR="/data/adb/modules/sweetclocker" ;;
esac
[ ! -f "$MODDIR/bin/arm64-v8a/scctl" ] && [ -f "/data/adb/modules/sweetclocker/bin/arm64-v8a/scctl" ] && MODDIR="/data/adb/modules/sweetclocker"

SCCTL="$MODDIR/bin/arm64-v8a/scctl"
PID_FILE="/dev/.sweetclocker_service.pid"

if [ -f "$PID_FILE" ]; then
    old_pid=$(cat "$PID_FILE" 2>/dev/null)
    if [ -n "$old_pid" ] && [ "$old_pid" != "$$" ] && kill -0 "$old_pid" 2>/dev/null; then
        case "$(tr '\0' ' ' < "/proc/$old_pid/cmdline" 2>/dev/null)" in
            *scctl*|*service.sh*)
                kill -TERM "$old_pid" 2>/dev/null
                i=0
                while [ "$i" -lt 20 ] && kill -0 "$old_pid" 2>/dev/null; do
                    sleep 0.1
                    i=$((i + 1))
                done
                kill -0 "$old_pid" 2>/dev/null && kill -KILL "$old_pid" 2>/dev/null
                ;;
        esac
    fi
    rm -f "$PID_FILE" 2>/dev/null
else
    pkill -f "scctl daemon" 2>/dev/null
    pkill -f "sweetclocker/service.sh" 2>/dev/null
    sleep 0.3
fi
pkill -f "scctl telemetry" 2>/dev/null

[ -f "$MODDIR/system.prop" ] && command -v resetprop >/dev/null 2>&1 && resetprop --file "$MODDIR/system.prop" 2>/dev/null

if [ -f "$SCCTL" ]; then
    chmod 755 "$SCCTL" "$MODDIR/service.sh" 2>/dev/null
    "$SCCTL" init
    if command -v setsid >/dev/null 2>&1; then
        setsid "$SCCTL" daemon </dev/null >/dev/null 2>&1 &
    else
        nohup "$SCCTL" daemon </dev/null >/dev/null 2>&1 &
    fi
fi
echo "- SweetClocker hot-installed: background service reloaded without reboot!"
