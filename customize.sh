#!/system/bin/sh
export MODULE_HOT_INSTALL_REQUEST=true
export MODULE_HOT_RUN_SCRIPT="hotinstall.sh"

STATE_DIR="/data/local/tmp"
chosen_action="keep"

if [ -f "$STATE_DIR/sweetclocker.json" ] || [ -f "$STATE_DIR/.sweetclocker_custom" ] || \
   [ -f "$STATE_DIR/.sweetclocker_io_custom" ] || [ -f "$STATE_DIR/.sweetclocker_net_custom" ] || \
   [ -f "$STATE_DIR/.sweetclocker_props_custom" ]; then
    ui_print " "
    ui_print "=========================================="
    ui_print " Existing custom settings detected!"
    ui_print "   Vol UP (+)   = KEEP custom settings (Default)"
    ui_print "   Vol DOWN (-) = RESET to sweetspot defaults"
    ui_print "=========================================="
    tmp_event="/dev/.sc_key_$$"
    rm -f "$tmp_event" 2>/dev/null
    getevent -l > "$tmp_event" 2>/dev/null &
    getevent_pid=$!
    start_time=$(date +%s)
    while [ $(($(date +%s) - start_time)) -lt 5 ]; do
        if grep -qE "KEY_VOLUMEUP.*DOWN|0073.*00000001" "$tmp_event" 2>/dev/null; then
            chosen_action="keep"; break
        elif grep -qE "KEY_VOLUMEDOWN.*DOWN|0072.*00000001" "$tmp_event" 2>/dev/null; then
            chosen_action="reset"; break
        fi
        sleep 0.1
    done
    kill -9 "$getevent_pid" 2>/dev/null
    wait "$getevent_pid" 2>/dev/null
    rm -f "$tmp_event" 2>/dev/null

    if [ "$chosen_action" = "reset" ]; then
        ui_print "- Resetting custom settings to SweetClocker defaults..."
        rm -f "$STATE_DIR/sweetclocker.json" "$STATE_DIR/sweetclocker_defaults.json" \
              "$STATE_DIR/sweetclocker_force" "$STATE_DIR/.sweetclocker_"* \
              "$MODPATH/system.prop" "/data/adb/modules/sweetclocker/system.prop" 2>/dev/null
    else
        ui_print "- Keeping your current custom configuration."
    fi
else
    ui_print "- Clean install: sweetspot defaults will be applied."
fi

rm -f "$STATE_DIR/sweetclocker.log" "$STATE_DIR/.sweetclocker_state" 2>/dev/null
for mp in $(grep "sweetclocker" /proc/mounts 2>/dev/null | awk '{print $2}'); do
    umount -l "$mp" 2>/dev/null
done
rm -rf /dev/sweetclocker /dev/.sweetclocker_hotinstall.lock 2>/dev/null

set_perm_recursive "$MODPATH" 0 0 0755 0644
for f in bin/arm64-v8a/scctl service.sh post-fs-data.sh hotinstall.sh uninstall.sh; do
    [ -f "$MODPATH/$f" ] && set_perm "$MODPATH/$f" 0 0 0755
done
set_perm_recursive "$MODPATH/webroot" 0 0 0755 0644
[ -f "$MODPATH/system.prop" ] && set_perm "$MODPATH/system.prop" 0 0 0644

TARGET_MOD="/data/adb/modules/sweetclocker"
if [ "$KSU_HAS_HOT_INSTALL" = "true" ]; then
    if [ "$chosen_action" != "reset" ] && [ -f "$TARGET_MOD/system.prop" ] && [ ! -f "$MODPATH/system.prop" ]; then
        cp -af "$TARGET_MOD/system.prop" "$MODPATH/system.prop" 2>/dev/null
        set_perm "$MODPATH/system.prop" 0 0 0644
    fi
    ui_print "- KernelSU native hot-install detected; deferring reload to hotinstall.sh."
else
    pkill -f "scctl daemon" 2>/dev/null
    pkill -f "sweetclocker/service.sh" 2>/dev/null
    sleep 0.3
    if [ "$MODPATH" != "$TARGET_MOD" ] && [ -d "/data/adb/modules" ]; then
        ui_print "- Syncing module files to live path for no-reboot support..."
        kept_prop="/dev/.sc_keep_system.prop"
        rm -f "$kept_prop" 2>/dev/null
        [ "$chosen_action" != "reset" ] && [ -f "$TARGET_MOD/system.prop" ] && [ ! -f "$MODPATH/system.prop" ] && cp -af "$TARGET_MOD/system.prop" "$kept_prop" 2>/dev/null
        rm -rf "$TARGET_MOD" 2>/dev/null && mkdir -p "$TARGET_MOD" 2>/dev/null
        cp -af "$MODPATH"/* "$TARGET_MOD"/ 2>/dev/null
        [ -f "$kept_prop" ] && mv -f "$kept_prop" "$TARGET_MOD/system.prop" 2>/dev/null
        set_perm_recursive "$TARGET_MOD" 0 0 0755 0644
        for f in bin/arm64-v8a/scctl service.sh post-fs-data.sh hotinstall.sh uninstall.sh; do
            [ -f "$TARGET_MOD/$f" ] && set_perm "$TARGET_MOD/$f" 0 0 0755
        done
        [ -f "$TARGET_MOD/system.prop" ] && set_perm "$TARGET_MOD/system.prop" 0 0 0644
    fi
    [ -f "$TARGET_MOD/hotinstall.sh" ] && sh "$TARGET_MOD/hotinstall.sh" || sh "$MODPATH/hotinstall.sh"
fi
ui_print "- SweetClocker installation complete!"
