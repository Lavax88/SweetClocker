use serde::{Deserialize, Serialize};
use std::path::PathBuf;

use crate::config::{load_defaults, save_defaults, SweetClockerConfig, SweetClockerDefaults};
use crate::logs::log_msg;
use crate::sysroot::SysRoot;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IoBlockDeviceStats {
    pub name: String,
    pub active_scheduler: String,
    pub available_schedulers: Vec<String>,
    pub default_scheduler: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IoStatsResult {
    pub enabled: bool,
    pub apply_boot: bool,
    pub devices: Vec<IoBlockDeviceStats>,
}

fn block_dir(sys: &dyn SysRoot) -> PathBuf {
    let eff = sys.effective_sysfs().join("block");
    if sys.is_dir(&eff) {
        eff
    } else {
        sys.sys_root().join("block")
    }
}

pub fn parse_active_scheduler(raw: &str) -> (String, Vec<String>) {
    let mut active = String::new();
    let mut avail = Vec::new();
    for word in raw.split_whitespace() {
        if let Some(inner) = word.strip_prefix('[').and_then(|w| w.strip_suffix(']')) {
            active = inner.to_string();
            avail.push(inner.to_string());
        } else {
            avail.push(word.to_string());
        }
    }
    if active.is_empty() {
        if let Some(first) = avail.first() {
            active = first.clone();
        }
    }
    (active, avail)
}

pub fn init_io_defaults(sys: &dyn SysRoot, defs: &mut SweetClockerDefaults) -> bool {
    let bdir = block_dir(sys);
    let entries = match sys.read_dir(&bdir) {
        Ok(e) => e,
        Err(_) => return false,
    };
    let mut changed = false;
    for blk in entries {
        if !sys.is_dir(&blk) {
            continue;
        }
        let dev = match blk.file_name().and_then(|n| n.to_str()) {
            Some(d) => d.to_string(),
            None => continue,
        };
        if dev.starts_with("loop") || dev.starts_with("zram") {
            continue;
        }
        if defs.io.contains_key(&dev) {
            continue;
        }
        let sched_file = blk.join("queue/scheduler");
        if sys.exists(&sched_file) {
            if let Ok(raw) = sys.read_to_string(&sched_file) {
                let (active, _) = parse_active_scheduler(&raw);
                if !active.is_empty() {
                    log_msg(
                        sys,
                        &format!(
                            "io/defaults: recorded initial default scheduler '{}' for block device '{}'",
                            active, dev
                        ),
                    );
                    defs.io.insert(dev, active);
                    changed = true;
                }
            }
        }
    }
    changed
}

pub fn apply_io_config(sys: &dyn SysRoot, cfg: &SweetClockerConfig) -> usize {
    let mut defs = load_defaults(sys).unwrap_or_default();
    if init_io_defaults(sys, &mut defs) {
        let _ = save_defaults(sys, &defs);
    }
    if !cfg.io.enabled {
        return 0;
    }
    let bdir = block_dir(sys);
    let mut applied = 0;
    for (dev, target_sched) in &cfg.io.schedulers {
        let mut sched_file = bdir.join(dev).join("queue/scheduler");
        if !sys.exists(&sched_file) {
            sched_file = sys.sys_root().join("block").join(dev).join("queue/scheduler");
        }
        if sys.exists(&sched_file) {
            let _ = sys.write_string(&sched_file, target_sched);
            let readback = sys
                .read_to_string(&sched_file)
                .map(|r| parse_active_scheduler(&r).0)
                .unwrap_or_default();
            let eff = if readback.is_empty() {
                target_sched.as_str()
            } else {
                readback.as_str()
            };
            log_msg(
                sys,
                &format!("io/scheduler: set scheduler '{}' for block device '{}'", eff, dev),
            );
            applied += 1;
        }
    }
    applied
}

pub fn reset_io_config(sys: &dyn SysRoot, cfg: &mut SweetClockerConfig) -> usize {
    let mut defs = load_defaults(sys).unwrap_or_default();
    if init_io_defaults(sys, &mut defs) {
        let _ = save_defaults(sys, &defs);
    }
    let bdir = block_dir(sys);
    let mut reverted = 0;
    for (dev, default_sched) in &defs.io {
        let mut sched_file = bdir.join(dev).join("queue/scheduler");
        if !sys.exists(&sched_file) {
            sched_file = sys.sys_root().join("block").join(dev).join("queue/scheduler");
        }
        if sys.exists(&sched_file) {
            let _ = sys.write_string(&sched_file, default_sched);
            log_msg(
                sys,
                &format!(
                    "io/reset: reverted block device '{}' to default scheduler '{}'",
                    dev, default_sched
                ),
            );
            reverted += 1;
        }
    }
    cfg.io = Default::default();
    reverted
}

pub fn check_io_drift(sys: &dyn SysRoot, cfg: &SweetClockerConfig) -> usize {
    if !cfg.io.enabled || !cfg.io.apply_boot {
        return 0;
    }
    let bdir = block_dir(sys);
    let mut drift = 0;
    for (dev, target_sched) in &cfg.io.schedulers {
        let mut sched_file = bdir.join(dev).join("queue/scheduler");
        if !sys.exists(&sched_file) {
            sched_file = sys.sys_root().join("block").join(dev).join("queue/scheduler");
        }
        if sys.exists(&sched_file) {
            if let Ok(raw) = sys.read_to_string(&sched_file) {
                let (curr, _) = parse_active_scheduler(&raw);
                if !curr.is_empty() && curr != *target_sched {
                    log_msg(
                        sys,
                        &format!(
                            "daemon: I/O scheduler drift detected on {} (was '{}', expected '{}'), re-applying",
                            dev, curr, target_sched
                        ),
                    );
                    let _ = sys.write_string(&sched_file, target_sched);
                    drift += 1;
                }
            }
        }
    }
    drift
}

pub fn get_io_stats(sys: &dyn SysRoot, cfg: &SweetClockerConfig) -> IoStatsResult {
    let mut defs = load_defaults(sys).unwrap_or_default();
    if init_io_defaults(sys, &mut defs) {
        let _ = save_defaults(sys, &defs);
    }
    let bdir = block_dir(sys);
    let mut devices = Vec::new();
    if let Ok(entries) = sys.read_dir(&bdir) {
        for blk in entries {
            if !sys.is_dir(&blk) {
                continue;
            }
            let dev = match blk.file_name().and_then(|n| n.to_str()) {
                Some(d) => d.to_string(),
                None => continue,
            };
            if dev.starts_with("loop") || dev.starts_with("zram") {
                continue;
            }
            let sched_file = blk.join("queue/scheduler");
            if sys.exists(&sched_file) {
                let raw = sys.read_to_string(&sched_file).unwrap_or_default();
                let (active, available) = parse_active_scheduler(&raw);
                devices.push(IoBlockDeviceStats {
                    default_scheduler: defs.io.get(&dev).cloned(),
                    name: dev,
                    active_scheduler: active,
                    available_schedulers: available,
                });
            }
        }
    }
    IoStatsResult {
        enabled: cfg.io.enabled,
        apply_boot: cfg.io.apply_boot,
        devices,
    }
}
