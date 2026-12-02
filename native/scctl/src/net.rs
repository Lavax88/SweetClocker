use serde::{Deserialize, Serialize};
use std::path::PathBuf;

use crate::config::{load_defaults, save_defaults, SweetClockerConfig, SweetClockerDefaults};
use crate::logs::log_msg;
use crate::sysroot::SysRoot;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetStatsResult {
    pub enabled: bool,
    pub apply_boot: bool,
    pub active_congestion_control: String,
    pub available_congestion_controls: Vec<String>,
    pub default_congestion_control: Option<String>,
}

fn cc_path(sys: &dyn SysRoot) -> PathBuf {
    sys.proc_root().join("sys/net/ipv4/tcp_congestion_control")
}

fn avail_cc_path(sys: &dyn SysRoot) -> PathBuf {
    sys.proc_root()
        .join("sys/net/ipv4/tcp_available_congestion_control")
}

pub fn init_net_defaults(sys: &dyn SysRoot, defs: &mut SweetClockerDefaults) -> bool {
    if defs.net.contains_key("tcp_congestion_control") {
        return false;
    }
    let p = cc_path(sys);
    if sys.exists(&p) {
        if let Ok(raw) = sys.read_to_string(&p) {
            let active = raw.trim().to_string();
            if !active.is_empty() {
                log_msg(
                    sys,
                    &format!(
                        "net/defaults: recorded initial default TCP congestion control '{}'",
                        active
                    ),
                );
                defs.net
                    .insert("tcp_congestion_control".to_string(), active);
                return true;
            }
        }
    }
    false
}

pub fn apply_net_config(sys: &dyn SysRoot, cfg: &SweetClockerConfig) -> bool {
    let mut defs = load_defaults(sys).unwrap_or_default();
    if init_net_defaults(sys, &mut defs) {
        let _ = save_defaults(sys, &defs);
    }
    if !cfg.net.enabled {
        return false;
    }
    let target = match &cfg.net.tcp_congestion_control {
        Some(t) if !t.is_empty() => t,
        _ => return false,
    };
    let p = cc_path(sys);
    if !sys.exists(&p) {
        return false;
    }
    let _ = sys.write_string(&p, target);
    let _ = sys.run_command(
        "sysctl",
        &["-w", &format!("net.ipv4.tcp_congestion_control={}", target)],
    );
    let readback = sys
        .read_to_string(&p)
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let eff = if readback.is_empty() {
        target.as_str()
    } else {
        readback.as_str()
    };
    log_msg(
        sys,
        &format!("net/congestion: set TCP congestion control to '{}'", eff),
    );
    true
}

pub fn reset_net_config(sys: &dyn SysRoot, cfg: &mut SweetClockerConfig) -> bool {
    let mut defs = load_defaults(sys).unwrap_or_default();
    if init_net_defaults(sys, &mut defs) {
        let _ = save_defaults(sys, &defs);
    }
    let mut reverted = false;
    if let Some(default_cc) = defs.net.get("tcp_congestion_control") {
        let p = cc_path(sys);
        if sys.exists(&p) {
            let _ = sys.write_string(&p, default_cc);
            let _ = sys.run_command(
                "sysctl",
                &[
                    "-w",
                    &format!("net.ipv4.tcp_congestion_control={}", default_cc),
                ],
            );
            log_msg(
                sys,
                &format!(
                    "net/reset: reverted TCP congestion control to default ('{}')",
                    default_cc
                ),
            );
            reverted = true;
        }
    }
    cfg.net = Default::default();
    reverted
}

pub fn check_net_drift(sys: &dyn SysRoot, cfg: &SweetClockerConfig) -> usize {
    if !cfg.net.enabled || !cfg.net.apply_boot {
        return 0;
    }
    let target = match &cfg.net.tcp_congestion_control {
        Some(t) if !t.is_empty() => t,
        _ => return 0,
    };
    let p = cc_path(sys);
    if sys.exists(&p) {
        if let Ok(raw) = sys.read_to_string(&p) {
            let curr = raw.trim();
            if !curr.is_empty() && curr != target {
                log_msg(
                    sys,
                    &format!(
                        "daemon: TCP congestion control drift detected (was '{}', expected '{}'), re-applying",
                        curr, target
                    ),
                );
                let _ = sys.write_string(&p, target);
                let _ = sys.run_command(
                    "sysctl",
                    &["-w", &format!("net.ipv4.tcp_congestion_control={}", target)],
                );
                return 1;
            }
        }
    }
    0
}

pub fn get_net_stats(sys: &dyn SysRoot, cfg: &SweetClockerConfig) -> NetStatsResult {
    let mut defs = load_defaults(sys).unwrap_or_default();
    if init_net_defaults(sys, &mut defs) {
        let _ = save_defaults(sys, &defs);
    }
    let active = sys
        .read_to_string(&cc_path(sys))
        .unwrap_or_default()
        .trim()
        .to_string();
    let avail = sys
        .read_to_string(&avail_cc_path(sys))
        .unwrap_or_default()
        .split_whitespace()
        .map(|s| s.to_string())
        .collect();

    NetStatsResult {
        enabled: cfg.net.enabled,
        apply_boot: cfg.net.apply_boot,
        active_congestion_control: active,
        available_congestion_controls: avail,
        default_congestion_control: defs.net.get("tcp_congestion_control").cloned(),
    }
}
