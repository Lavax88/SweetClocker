use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::logs::log_msg;
use crate::sysroot::SysRoot;

const POWERHINT_REL: &str = "vendor/etc/powerhint.json";
const POWERHINT_SELINUX_CTX: &str = "u:object_r:vendor_configs_file:s0";
const POWER_HAL_SERVICE: &str = "vendor.power-hal-aidl";

fn vendor_powerhint_path(sys: &dyn SysRoot) -> PathBuf {
    sys.sys_root()
        .parent()
        .unwrap_or_else(|| Path::new("/"))
        .join(POWERHINT_REL)
}

fn orig_backup_path(sys: &dyn SysRoot) -> PathBuf {
    sys.dev_dir().join("powerhint_orig.json")
}

fn sanitized_path(sys: &dyn SysRoot) -> PathBuf {
    sys.dev_dir().join("powerhint.json")
}

fn is_path_mounted(sys: &dyn SysRoot, target: &Path) -> bool {
    let canon = sys.canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
    sys.mount_info_targets()
        .unwrap_or_default()
        .into_iter()
        .any(|m| m == target || m == canon)
}

fn restart_power_hal(sys: &dyn SysRoot) {
    let _ = sys.run_command("setprop", &["ctl.restart", POWER_HAL_SERVICE]);
}

/// Checks if a `powerhint.json` node `Path` is usable:
/// - Non-`/sys/devices/system/cpu/` paths are always kept.
/// - `/sys/devices/system/cpu/` paths must exist on `effective_sysfs()` and must not be VFS-locked.
fn is_cpu_sysfs_node_usable(
    sys: &dyn SysRoot,
    node_path: &str,
    eff_sysfs: &Path,
    locked_targets: &HashSet<PathBuf>,
) -> bool {
    let Some(rel) = node_path.strip_prefix("/sys/") else {
        return true;
    };
    if !rel.starts_with("devices/system/cpu/") {
        return true;
    }

    let eff_node = eff_sysfs.join(rel);
    if !sys.exists(&eff_node) {
        return false;
    }

    let real_node = sys.sys_root().join(rel);
    if locked_targets.contains(&real_node) {
        return false;
    }
    if let Ok(canon) = sys.canonicalize(&real_node) {
        if locked_targets.contains(&canon) {
            return false;
        }
    }
    true
}

/// Filters `Nodes` and corresponding `Actions` from `raw_json`.
/// Returns `(sanitized_json_string, removed_count)`.
pub fn filter_powerhint_json(
    sys: &dyn SysRoot,
    raw_json: &str,
) -> Result<(String, usize), String> {
    let mut root: Value = serde_json::from_str(raw_json).map_err(|e| e.to_string())?;
    let eff_sysfs = sys.effective_sysfs();
    let locked_targets: HashSet<PathBuf> = sys
        .mount_info_targets()
        .unwrap_or_default()
        .into_iter()
        .collect();

    let mut removed_names = HashSet::new();

    if let Some(nodes) = root.get_mut("Nodes").and_then(|v| v.as_array_mut()) {
        nodes.retain(|node| {
            let path = node.get("Path").and_then(|v| v.as_str()).unwrap_or("");
            let keep = is_cpu_sysfs_node_usable(sys, path, &eff_sysfs, &locked_targets);
            if !keep {
                if let Some(name) = node.get("Name").and_then(|v| v.as_str()) {
                    removed_names.insert(name.to_string());
                }
            }
            keep
        });
    }

    if !removed_names.is_empty() {
        if let Some(actions) = root.get_mut("Actions").and_then(|v| v.as_array_mut()) {
            actions.retain(|action| {
                let node_name = action.get("Node").and_then(|v| v.as_str()).unwrap_or("");
                !removed_names.contains(node_name)
            });
        }
    }

    let removed_count = removed_names.len();
    let serialized = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    Ok((serialized, removed_count))
}

/// Dynamically sanitizes `/vendor/etc/powerhint.json` based on active sysfs nodes and VFS locks.
/// Bind-mounts the sanitized file and restarts `vendor.power-hal-aidl` only when changed.
/// Returns `Ok(true)` if PowerHAL was restarted, `Ok(false)` if no change was needed.
pub fn sync_powerhint(sys: &dyn SysRoot) -> Result<bool, String> {
    let target = vendor_powerhint_path(sys);
    if !sys.exists(&target) {
        return Ok(false);
    }

    let backup = orig_backup_path(sys);
    let mounted = is_path_mounted(sys, &target);

    if !sys.exists(&backup) {
        if mounted {
            let _ = sys.umount_all(&target);
        }
        let orig = sys.read_to_string(&target).map_err(|e| e.to_string())?;
        sys.create_dir_all(sys.dev_dir())
            .map_err(|e| e.to_string())?;
        sys.write_readonly_file(&backup, &orig)
            .map_err(|e| e.to_string())?;
    }

    let orig_json = sys.read_to_string(&backup).map_err(|e| e.to_string())?;
    let (sanitized, removed_count) = filter_powerhint_json(sys, &orig_json)?;

    if removed_count == 0 {
        if is_path_mounted(sys, &target) {
            let _ = sys.umount_all(&target);
            restart_power_hal(sys);
            log_msg(
                sys,
                "powerhint: restored stock /vendor/etc/powerhint.json and restarted PowerHAL",
            );
            return Ok(true);
        }
        return Ok(false);
    }

    let out_file = sanitized_path(sys);
    let existing = sys.read_to_string(&out_file).ok();
    let already_mounted = is_path_mounted(sys, &target);

    if already_mounted && existing.as_deref() == Some(sanitized.as_str()) {
        return Ok(false);
    }

    if already_mounted {
        let _ = sys.umount_all(&target);
    }

    sys.create_dir_all(sys.dev_dir())
        .map_err(|e| e.to_string())?;
    sys.write_readonly_file(&out_file, &sanitized)
        .map_err(|e| e.to_string())?;
    let out_str = out_file.to_string_lossy().to_string();
    let _ = sys.run_command("chcon", &[POWERHINT_SELINUX_CTX, &out_str]);
    sys.bind_mount(&out_file, &target)
        .map_err(|e| e.to_string())?;
    restart_power_hal(sys);

    log_msg(
        sys,
        &format!(
            "powerhint: sanitized {} unavailable/locked nodes in /vendor/etc/powerhint.json and restarted PowerHAL",
            removed_count
        ),
    );
    Ok(true)
}

/// Unmounts any SweetClocker `powerhint.json` overlay and restarts `vendor.power-hal-aidl`.
pub fn unmount_powerhint(sys: &dyn SysRoot) -> bool {
    let target = vendor_powerhint_path(sys);
    if is_path_mounted(sys, &target) {
        let _ = sys.umount_all(&target);
        restart_power_hal(sys);
        log_msg(
            sys,
            "powerhint: unmounted /vendor/etc/powerhint.json overlay and restarted PowerHAL",
        );
        return true;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sysroot::FixtureSysRoot;
    use tempfile::TempDir;

    const SAMPLE_POWERHINT: &str = r#"{
  "Nodes": [
    {
      "Name": "WaltAdaptiveHigh",
      "Path": "/sys/devices/system/cpu/cpufreq/policy0/walt/adaptive_high_freq",
      "Values": ["0", "1632000"],
      "DefaultIndex": 0,
      "ResetOnInit": true
    },
    {
      "Name": "Policy0MinFreq",
      "Path": "/sys/devices/system/cpu/cpufreq/policy0/scaling_min_freq",
      "Values": ["441600", "1190400"],
      "DefaultIndex": 0,
      "ResetOnInit": true
    },
    {
      "Name": "ProcWaltUpmigrate",
      "Path": "/proc/sys/walt/sched_upmigrate",
      "Values": ["85 95", "65 85"],
      "DefaultIndex": 0,
      "ResetOnInit": true
    },
    {
      "Name": "UclampTopApp",
      "Path": "/dev/cpuctl/top-app/cpu.uclamp.min",
      "Values": ["0", "20"],
      "DefaultIndex": 0,
      "ResetOnInit": true
    }
  ],
  "Actions": [
    {
      "PowerHint": "INTERACTION",
      "Node": "WaltAdaptiveHigh",
      "Duration": 80,
      "Value": "1632000"
    },
    {
      "PowerHint": "INTERACTION",
      "Node": "Policy0MinFreq",
      "Duration": 80,
      "Value": "1190400"
    },
    {
      "PowerHint": "INTERACTION",
      "Node": "ProcWaltUpmigrate",
      "Duration": 80,
      "Value": "65 85"
    },
    {
      "PowerHint": "INTERACTION",
      "Node": "UclampTopApp",
      "Duration": 80,
      "Value": "20"
    }
  ]
}"#;

    fn write_fx(fx: &FixtureSysRoot, rel: &str, content: &str) {
        let p = fx.root.join(rel);
        if let Some(parent) = p.parent() {
            let _ = fx.create_dir_all(parent);
        }
        fx.write_string(&p, content).unwrap();
    }

    fn setup_fixture(with_walt: bool, lock_min_freq: bool) -> (TempDir, FixtureSysRoot) {
        let tmp = TempDir::new().unwrap();
        let fx = FixtureSysRoot::new(tmp.path());
        write_fx(&fx, "vendor/etc/powerhint.json", SAMPLE_POWERHINT);
        write_fx(
            &fx,
            "sys/devices/system/cpu/cpufreq/policy0/scaling_min_freq",
            "441600\n",
        );
        if with_walt {
            write_fx(
                &fx,
                "sys/devices/system/cpu/cpufreq/policy0/walt/adaptive_high_freq",
                "0\n",
            );
        }
        if lock_min_freq {
            write_fx(&fx, "dev/sweetclocker/policy0_min", "441600\n");
            fx.bind_mount(
                &fx.root.join("dev/sweetclocker/policy0_min"),
                &fx.root
                    .join("sys/devices/system/cpu/cpufreq/policy0/scaling_min_freq"),
            )
            .unwrap();
        }
        (tmp, fx)
    }

    #[test]
    fn strips_missing_walt_and_locked_min_freq_preserving_other_nodes() {
        let (_tmp, fx) = setup_fixture(false, true);
        let restarted = sync_powerhint(&fx).unwrap();
        assert!(restarted);

        let sanitized = fx
            .read_to_string(&fx.dev_dir().join("powerhint.json"))
            .unwrap();
        let parsed: Value = serde_json::from_str(&sanitized).unwrap();
        let nodes = parsed["Nodes"].as_array().unwrap();
        let names: Vec<&str> = nodes
            .iter()
            .map(|n| n["Name"].as_str().unwrap())
            .collect();
        assert_eq!(names, vec!["ProcWaltUpmigrate", "UclampTopApp"]);

        let actions = parsed["Actions"].as_array().unwrap();
        let action_nodes: Vec<&str> = actions
            .iter()
            .map(|a| a["Node"].as_str().unwrap())
            .collect();
        assert_eq!(action_nodes, vec!["ProcWaltUpmigrate", "UclampTopApp"]);

        // Second sync with unchanged state is a no-op
        assert!(!sync_powerhint(&fx).unwrap());
    }

    #[test]
    fn restores_stock_powerhint_when_walt_active_and_unlocked() {
        let (_tmp, fx) = setup_fixture(false, false);
        assert!(sync_powerhint(&fx).unwrap());
        assert!(is_path_mounted(&fx, &vendor_powerhint_path(&fx)));

        // Switch back to walt: node now exists
        write_fx(
            &fx,
            "sys/devices/system/cpu/cpufreq/policy0/walt/adaptive_high_freq",
            "0\n",
        );
        assert!(sync_powerhint(&fx).unwrap());
        assert!(!is_path_mounted(&fx, &vendor_powerhint_path(&fx)));
    }
}
