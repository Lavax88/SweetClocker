#!/system/bin/sh
MODDIR="${0%/*}"
[ "$MODDIR" = "$0" ] && MODDIR="."
case "$MODDIR" in
    *modules_update*) [ -d "/data/adb/modules/sweetclocker" ] && MODDIR="/data/adb/modules/sweetclocker" ;;
esac

SCCTL="$MODDIR/bin/arm64-v8a/scctl"
if [ -f "$SCCTL" ]; then
    chmod 755 "$SCCTL" 2>/dev/null
    "$SCCTL" uninstall 2>/dev/null
fi

pkill -f "scctl daemon" 2>/dev/null
pkill -f "sweetclocker/service.sh" 2>/dev/null
for mp in $(grep "sweetclocker" /proc/mounts 2>/dev/null | awk '{print $2}'); do
    umount -l "$mp" 2>/dev/null
done
umount -l /vendor/etc/powerhint.json 2>/dev/null
setprop ctl.restart vendor.power-hal-aidl 2>/dev/null
rm -rf /dev/sweetclocker /dev/.sweetclocker_* 2>/dev/null
rm -f /data/local/tmp/sweetclocker.log /data/local/tmp/sweetclocker.json \
      /data/local/tmp/sweetclocker_defaults.json /data/local/tmp/sweetclocker_force \
      /data/local/tmp/.sweetclocker_* /data/adb/modules/sweetclocker/system.prop 2>/dev/null
