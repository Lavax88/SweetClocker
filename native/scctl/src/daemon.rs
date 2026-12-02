use serde::{Deserialize, Serialize};

use crate::config::{check_is_sd8s_gen4, getprop_value, load_config, save_config};
use crate::cpu::check_cpu_drift;
use crate::gpu::check_gpu_drift;
use crate::io::check_io_drift;
use crate::logs::{log_msg, rotate_if_24h};
use crate::net::check_net_drift;
use crate::sysroot::SysRoot;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriftCheckSummary {
    pub soc_ok: bool,
    pub cpu_drift: usize,
    pub gpu_drift: usize,
    pub io_drift: usize,
    pub net_drift: usize,
    pub total_drift: usize,
}

pub fn module_disabled_or_removed(sys: &dyn SysRoot) -> bool {
    let mod_dir = sys.module_dir();
    sys.exists(&mod_dir.join("disable")) || sys.exists(&mod_dir.join("remove"))
}

pub fn run_drift_check(
    sys: &dyn SysRoot,
    slow: bool,
    iter: u64,
) -> DriftCheckSummary {
    let mut cfg = load_config(sys).unwrap_or_default();

    // Hardware-agnostic checks always run
    let io_drift = check_io_drift(sys, &cfg);
    let net_drift = check_net_drift(sys, &cfg);

    let soc = check_is_sd8s_gen4(sys, &cfg);
    let (cpu_drift, gpu_drift) = if soc.supported {
        let c = check_cpu_drift(sys, &mut cfg);
        let g = check_gpu_drift(sys, &mut cfg);
        let _ = crate::powerhint::sync_powerhint(sys);
        (c, g)
    } else {
        (0, 0)
    };

    let _ = save_config(sys, &cfg);

    let total_drift = cpu_drift + gpu_drift + io_drift + net_drift;
    if total_drift == 0 {
        if !slow && iter == 1 {
            log_msg(sys, "daemon: check ok, no drift");
        } else if iter > 0 && iter % 10 == 0 {
            log_msg(
                sys,
                &format!("daemon: heartbeat, no drift (check #{})", iter),
            );
        }
    }

    DriftCheckSummary {
        soc_ok: soc.supported,
        cpu_drift,
        gpu_drift,
        io_drift,
        net_drift,
        total_drift,
    }
}

/// Replaces `service.sh`:
/// - Writes PID file
/// - Waits for `sys.boot_completed == "1"`
/// - Checks module disable/remove markers
/// - Fast-poll phase: 5s x 36 iterations
/// - Slow-poll phase: 60s loop with 24h log rotation (every 1440 iterations)
pub fn run_daemon(sys: &dyn SysRoot, max_slow_iters: Option<u64>) {
    let pid_file = sys.pid_file();
    let _ = sys.write_string(&pid_file, &format!("{}\n", std::process::id()));

    // Wait for boot_completed
    while getprop_value(sys, "sys.boot_completed") != "1" {
        if module_disabled_or_removed(sys) {
            log_msg(sys, "daemon: module disabled or marked for removal, exiting");
            let _ = sys.remove_file(&pid_file);
            return;
        }
        sys.sleep_ms(1000);
    }

    if module_disabled_or_removed(sys) {
        log_msg(sys, "daemon: module disabled or marked for removal, exiting");
        let _ = sys.remove_file(&pid_file);
        return;
    }

    log_msg(
        sys,
        "daemon: loop started, fast-poll phase (5s interval, 3min)",
    );

    for fast_iter in 1..=36u64 {
        sys.sleep_ms(5000);
        if module_disabled_or_removed(sys) {
            log_msg(sys, "daemon: module disabled/removed during fast-poll, exiting");
            let _ = sys.remove_file(&pid_file);
            return;
        }
        run_drift_check(sys, false, fast_iter);
    }

    log_msg(sys, "daemon: switching to slow-poll (60s interval)");

    let mut slow_iter = 1u64;
    loop {
        if let Some(limit) = max_slow_iters {
            if slow_iter > limit {
                break;
            }
        }
        sys.sleep_ms(60_000);
        if module_disabled_or_removed(sys) {
            log_msg(sys, "daemon: module disabled/removed during slow-poll, exiting");
            break;
        }
        rotate_if_24h(sys, slow_iter);
        run_drift_check(sys, true, slow_iter);
        slow_iter += 1;
    }

    let _ = sys.remove_file(&pid_file);
}
