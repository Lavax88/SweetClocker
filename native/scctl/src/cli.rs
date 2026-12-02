use clap::{Args, Parser, Subcommand, ValueEnum};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::config::{
    check_is_sd8s_gen4, load_config, save_config, CpuPolicyConfig, SocCheckResult,
};
use crate::cpu::{apply_all_cpu, reset_cpu};
use crate::daemon::{run_daemon, run_drift_check};
use crate::gpu::{apply_gpu_config, reset_gpu_config, unmount_gpu_locks};
use crate::io::{apply_io_config, get_io_stats, reset_io_config};
use crate::logs::{clear_logs, info_logs, log_msg, read_logs};
use crate::net::{apply_net_config, get_net_stats, reset_net_config};
use crate::powerhint::{sync_powerhint, unmount_powerhint};
use crate::props::{export_props, import_props, list_props, reset_all_props, reset_prop, set_prop};
use crate::sysroot::SysRoot;
use crate::telemetry::{sample_telemetry, stream_telemetry};
use crate::vfs_lock::unmount_all_sweetclocker_mounts;

#[derive(Parser, Debug)]
#[command(name = "scctl", version, about = "SweetClocker native control CLI")]
pub struct Cli {
    #[command(subcommand)]
    pub command: Commands,
}

#[derive(Subcommand, Debug)]
pub enum Commands {
    /// Initialize all SweetClocker subsystems (post-fs-data / boot)
    Init,
    /// Print current status, SoC verification, and active config as JSON
    Status,
    /// Run a single drift-check pass
    Check {
        #[arg(long)]
        slow: bool,
        #[arg(long, default_value_t = 1)]
        iter: u64,
    },
    /// Run the background drift-check daemon (replaces service.sh)
    Daemon,
    /// Sample telemetry once (JSON) or stream NDJSON
    Telemetry {
        #[arg(long)]
        stream: bool,
        #[arg(long, default_value_t = 800)]
        interval_ms: u64,
    },
    /// Apply configuration to a subsystem
    Apply {
        #[arg(value_enum)]
        target: ApplyTarget,
        #[command(flatten)]
        opts: ApplyOpts,
    },
    /// Reset a subsystem or all subsystems
    Reset {
        #[arg(value_enum)]
        target: ResetTarget,
    },
    /// Print I/O block device scheduler stats as JSON
    IoStats,
    /// Print TCP congestion control stats as JSON
    NetStats,
    /// Manage Android system properties safely via resetprop
    Props {
        #[command(subcommand)]
        action: PropsAction,
    },
    /// Read, clear, or inspect SweetClocker logs
    Logs {
        #[command(subcommand)]
        action: LogsAction,
    },
    /// Unmount all VFS locks, revert hardware defaults, and clean state
    Uninstall,
}

#[derive(Copy, Clone, Debug, ValueEnum)]
pub enum ApplyTarget {
    Cpu,
    Gpu,
    Io,
    Net,
    Bypass,
}

#[derive(Args, Debug, Default)]
pub struct ApplyOpts {
    /// Optional JSON payload for updating config before applying
    #[arg(long)]
    pub json: Option<String>,
    /// Policy label (e.g. policy0, policy2, policy5, policy7)
    #[arg(long)]
    pub policy: Option<String>,
    /// Minimum frequency
    #[arg(long)]
    pub min: Option<u64>,
    /// Maximum frequency
    #[arg(long)]
    pub max: Option<u64>,
    /// Governor name
    #[arg(long)]
    pub gov: Option<String>,
    /// Enable flag (for io/net/bypass)
    #[arg(long)]
    pub enabled: Option<bool>,
    /// Apply-on-boot flag (for io/net)
    #[arg(long)]
    pub boot: Option<bool>,
    /// Block device name (for io)
    #[arg(long)]
    pub dev: Option<String>,
    /// Scheduler name (for io)
    #[arg(long)]
    pub sched: Option<String>,
    /// TCP congestion algorithm (for net)
    #[arg(long)]
    pub algo: Option<String>,
}

#[derive(Copy, Clone, Debug, ValueEnum)]
pub enum ResetTarget {
    Cpu,
    Gpu,
    Io,
    Net,
    Sweetclock,
    All,
}

#[derive(Subcommand, Debug)]
pub enum PropsAction {
    List,
    Set {
        key: String,
        value: String,
        #[arg(long)]
        boot: bool,
    },
    Reset {
        key: String,
    },
    Import {
        input: String,
        #[arg(long)]
        boot: bool,
    },
    Export,
}

#[derive(Subcommand, Debug)]
pub enum LogsAction {
    Read {
        #[arg(long)]
        tail: Option<usize>,
    },
    Clear,
    Info,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CommandResponse {
    pub ok: bool,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub soc: Option<SocCheckResult>,
}

pub fn execute_cli(sys: &dyn SysRoot, cli: Cli) -> Result<i32, String> {
    match cli.command {
        Commands::Init => {
            let mut cfg = load_config(sys).map_err(|e| e.to_string())?;
            let soc = check_is_sd8s_gen4(sys, &cfg);
            let mut cpu_applied = 0;
            let mut gpu_applied = false;
            if soc.supported {
                cpu_applied = apply_all_cpu(sys, &mut cfg);
                gpu_applied = apply_gpu_config(sys, &mut cfg);
                let _ = sync_powerhint(sys);
            }
            // Hardware-agnostic subsystems run on ANY device
            let io_applied = apply_io_config(sys, &cfg);
            let net_applied = apply_net_config(sys, &cfg);
            save_config(sys, &cfg).map_err(|e| e.to_string())?;
            print_json(&serde_json::json!({
                "ok": true,
                "soc": soc,
                "cpu_policies_applied": cpu_applied,
                "gpu_applied": gpu_applied,
                "io_applied": io_applied,
                "net_applied": net_applied,
            }));
            Ok(0)
        }
        Commands::Status => {
            let cfg = load_config(sys).map_err(|e| e.to_string())?;
            let soc = check_is_sd8s_gen4(sys, &cfg);
            let mounts = sys.mount_info_targets().unwrap_or_default();
            print_json(&serde_json::json!({
                "ok": true,
                "soc": soc,
                "active_mounts": mounts.len(),
                "config": cfg,
            }));
            Ok(0)
        }
        Commands::Check { slow, iter } => {
            let summary = run_drift_check(sys, slow, iter);
            print_json(&summary);
            Ok(0)
        }
        Commands::Daemon => {
            run_daemon(sys, None);
            Ok(0)
        }
        Commands::Telemetry {
            stream,
            interval_ms,
        } => {
            if stream {
                stream_telemetry(sys, interval_ms, None).map_err(|e| e.to_string())?;
            } else {
                let cfg = load_config(sys).map_err(|e| e.to_string())?;
                let snap = sample_telemetry(sys, &cfg);
                print_json(&snap);
            }
            Ok(0)
        }
        Commands::Apply { target, opts } => handle_apply(sys, target, opts),
        Commands::Reset { target } => handle_reset(sys, target),
        Commands::IoStats => {
            let cfg = load_config(sys).map_err(|e| e.to_string())?;
            print_json(&get_io_stats(sys, &cfg));
            Ok(0)
        }
        Commands::NetStats => {
            let cfg = load_config(sys).map_err(|e| e.to_string())?;
            print_json(&get_net_stats(sys, &cfg));
            Ok(0)
        }
        Commands::Props { action } => handle_props(sys, action),
        Commands::Logs { action } => handle_logs(sys, action),
        Commands::Uninstall => handle_uninstall(sys),
    }
}

fn handle_apply(sys: &dyn SysRoot, target: ApplyTarget, opts: ApplyOpts) -> Result<i32, String> {
    let mut cfg = load_config(sys).map_err(|e| e.to_string())?;
    match target {
        ApplyTarget::Bypass => {
            let new_val = opts.enabled.unwrap_or(!cfg.force_bypass);
            cfg.force_bypass = new_val;
            save_config(sys, &cfg).map_err(|e| e.to_string())?;
            log_msg(sys, &format!("config: force_bypass set to {}", new_val));
            print_json(&CommandResponse {
                ok: true,
                message: format!("force_bypass={}", new_val),
                soc: Some(check_is_sd8s_gen4(sys, &cfg)),
            });
            Ok(0)
        }
        ApplyTarget::Cpu => {
            let soc = check_is_sd8s_gen4(sys, &cfg);
            if !soc.supported {
                print_json(&CommandResponse {
                    ok: false,
                    message: "SoC is not SM8735 and force_bypass is false".to_string(),
                    soc: Some(soc),
                });
                return Ok(1);
            }
            if let Some(ref json_str) = opts.json {
                let map: BTreeMap<String, CpuPolicyConfig> =
                    serde_json::from_str(json_str).map_err(|e| e.to_string())?;
                for (k, v) in map {
                    cfg.cpu.insert(k, v);
                }
            } else if let Some(ref pol) = opts.policy {
                let entry = cfg.cpu.entry(pol.clone()).or_default();
                if opts.min.is_some() {
                    entry.min_freq = opts.min;
                }
                if opts.max.is_some() {
                    entry.max_freq = opts.max;
                }
                if opts.gov.is_some() {
                    entry.governor = opts.gov.clone();
                }
            }
            let applied = apply_all_cpu(sys, &mut cfg);
            let _ = sync_powerhint(sys);
            save_config(sys, &cfg).map_err(|e| e.to_string())?;
            print_json(&serde_json::json!({
                "ok": true,
                "applied_policies": applied,
            }));
            Ok(0)
        }
        ApplyTarget::Gpu => {
            let soc = check_is_sd8s_gen4(sys, &cfg);
            if !soc.supported {
                print_json(&CommandResponse {
                    ok: false,
                    message: "SoC is not SM8735 and force_bypass is false".to_string(),
                    soc: Some(soc),
                });
                return Ok(1);
            }
            if let Some(ref json_str) = opts.json {
                cfg.gpu = serde_json::from_str(json_str).map_err(|e| e.to_string())?;
            } else {
                if opts.min.is_some() {
                    cfg.gpu.min_freq = opts.min;
                }
                if opts.max.is_some() {
                    cfg.gpu.max_freq = opts.max;
                }
                if opts.gov.is_some() {
                    cfg.gpu.governor = opts.gov.clone();
                }
            }
            let applied = apply_gpu_config(sys, &mut cfg);
            save_config(sys, &cfg).map_err(|e| e.to_string())?;
            print_json(&serde_json::json!({
                "ok": true,
                "gpu_applied": applied,
            }));
            Ok(0)
        }
        ApplyTarget::Io => {
            if let Some(ref json_str) = opts.json {
                cfg.io = serde_json::from_str(json_str).map_err(|e| e.to_string())?;
            } else {
                if let Some(en) = opts.enabled {
                    cfg.io.enabled = en;
                }
                if let Some(b) = opts.boot {
                    cfg.io.apply_boot = b;
                }
                if let (Some(dev), Some(sched)) = (opts.dev, opts.sched) {
                    cfg.io.enabled = true;
                    cfg.io.schedulers.insert(dev, sched);
                }
            }
            let applied = apply_io_config(sys, &cfg);
            save_config(sys, &cfg).map_err(|e| e.to_string())?;
            print_json(&serde_json::json!({
                "ok": true,
                "io_applied": applied,
            }));
            Ok(0)
        }
        ApplyTarget::Net => {
            if let Some(ref json_str) = opts.json {
                cfg.net = serde_json::from_str(json_str).map_err(|e| e.to_string())?;
            } else {
                if let Some(en) = opts.enabled {
                    cfg.net.enabled = en;
                }
                if let Some(b) = opts.boot {
                    cfg.net.apply_boot = b;
                }
                if let Some(algo) = opts.algo {
                    cfg.net.enabled = true;
                    cfg.net.tcp_congestion_control = Some(algo);
                }
            }
            let applied = apply_net_config(sys, &cfg);
            save_config(sys, &cfg).map_err(|e| e.to_string())?;
            print_json(&serde_json::json!({
                "ok": true,
                "net_applied": applied,
            }));
            Ok(0)
        }
    }
}

fn handle_reset(sys: &dyn SysRoot, target: ResetTarget) -> Result<i32, String> {
    let mut cfg = load_config(sys).map_err(|e| e.to_string())?;
    match target {
        ResetTarget::Cpu => {
            let soc = check_is_sd8s_gen4(sys, &cfg);
            if !soc.supported {
                print_json(&CommandResponse {
                    ok: false,
                    message: "SoC is not SM8735 and force_bypass is false".to_string(),
                    soc: Some(soc),
                });
                return Ok(1);
            }
            let applied = reset_cpu(sys, &mut cfg);
            let _ = sync_powerhint(sys);
            save_config(sys, &cfg).map_err(|e| e.to_string())?;
            print_json(&serde_json::json!({ "ok": true, "reset": "cpu", "applied": applied }));
            Ok(0)
        }
        ResetTarget::Gpu => {
            let soc = check_is_sd8s_gen4(sys, &cfg);
            if !soc.supported {
                print_json(&CommandResponse {
                    ok: false,
                    message: "SoC is not SM8735 and force_bypass is false".to_string(),
                    soc: Some(soc),
                });
                return Ok(1);
            }
            reset_gpu_config(sys, &mut cfg);
            save_config(sys, &cfg).map_err(|e| e.to_string())?;
            print_json(&serde_json::json!({ "ok": true, "reset": "gpu" }));
            Ok(0)
        }
        ResetTarget::Io => {
            let reverted = reset_io_config(sys, &mut cfg);
            save_config(sys, &cfg).map_err(|e| e.to_string())?;
            print_json(&serde_json::json!({ "ok": true, "reset": "io", "reverted": reverted }));
            Ok(0)
        }
        ResetTarget::Net => {
            let reverted = reset_net_config(sys, &mut cfg);
            save_config(sys, &cfg).map_err(|e| e.to_string())?;
            print_json(&serde_json::json!({ "ok": true, "reset": "net", "reverted": reverted }));
            Ok(0)
        }
        ResetTarget::Sweetclock => {
            let soc = check_is_sd8s_gen4(sys, &cfg);
            if !soc.supported {
                print_json(&CommandResponse {
                    ok: false,
                    message: "SoC is not SM8735 and force_bypass is false".to_string(),
                    soc: Some(soc),
                });
                return Ok(1);
            }
            cfg.cpu.clear();
            reset_gpu_config(sys, &mut cfg);
            let applied = apply_all_cpu(sys, &mut cfg);
            let _ = sync_powerhint(sys);
            save_config(sys, &cfg).map_err(|e| e.to_string())?;
            log_msg(sys, "scctl: Reset CPU and GPU to SweetClock defaults");
            print_json(&serde_json::json!({ "ok": true, "reset": "sweetclock", "applied": applied }));
            Ok(0)
        }
        ResetTarget::All => {
            unmount_powerhint(sys);
            unmount_all_sweetclocker_mounts(sys);
            reset_gpu_config(sys, &mut cfg);
            reset_io_config(sys, &mut cfg);
            reset_net_config(sys, &mut cfg);
            reset_all_props(sys, &mut cfg);
            cfg.cpu.clear();
            cfg.runtime_state.clear();
            save_config(sys, &cfg).map_err(|e| e.to_string())?;
            print_json(&serde_json::json!({ "ok": true, "reset": "all" }));
            Ok(0)
        }
    }
}

fn handle_props(sys: &dyn SysRoot, action: PropsAction) -> Result<i32, String> {
    match action {
        PropsAction::List => {
            let res = list_props(sys).map_err(|e| e.to_string())?;
            print_json(&res);
            Ok(0)
        }
        PropsAction::Set { key, value, boot } => {
            set_prop(sys, &key, &value, boot).map_err(|e| e.to_string())?;
            print_json(&serde_json::json!({ "ok": true, "key": key, "value": value, "boot": boot }));
            Ok(0)
        }
        PropsAction::Reset { key } => {
            reset_prop(sys, &key).map_err(|e| e.to_string())?;
            print_json(&serde_json::json!({ "ok": true, "reset": key }));
            Ok(0)
        }
        PropsAction::Import { input, boot } => {
            let count = import_props(sys, &input, boot).map_err(|e| e.to_string())?;
            print_json(&serde_json::json!({ "ok": true, "imported": count }));
            Ok(0)
        }
        PropsAction::Export => {
            let map = export_props(sys).map_err(|e| e.to_string())?;
            print_json(&map);
            Ok(0)
        }
    }
}

fn handle_logs(sys: &dyn SysRoot, action: LogsAction) -> Result<i32, String> {
    match action {
        LogsAction::Read { tail } => {
            let res = read_logs(sys, tail).map_err(|e| e.to_string())?;
            print_json(&res);
            Ok(0)
        }
        LogsAction::Clear => {
            clear_logs(sys).map_err(|e| e.to_string())?;
            print_json(&serde_json::json!({ "ok": true, "cleared": true }));
            Ok(0)
        }
        LogsAction::Info => {
            let info = info_logs(sys);
            print_json(&info);
            Ok(0)
        }
    }
}

fn handle_uninstall(sys: &dyn SysRoot) -> Result<i32, String> {
    let mut cfg = load_config(sys).unwrap_or_default();
    unmount_powerhint(sys);
    unmount_gpu_locks(sys);
    let unmounted = unmount_all_sweetclocker_mounts(sys);
    let _ = sys.umount_all(sys.alt_sys_root());
    if sys.exists(sys.dev_dir()) {
        let _ = sys.remove_dir_all(sys.dev_dir());
    }
    reset_io_config(sys, &mut cfg);
    reset_net_config(sys, &mut cfg);
    reset_all_props(sys, &mut cfg);

    for f in [
        "sweetclocker.json",
        "sweetclocker_defaults.json",
        "sweetclocker_force",
        "sweetclocker.log",
    ] {
        let p = sys.data_dir().join(f);
        if sys.exists(&p) {
            let _ = sys.remove_file(&p);
        }
    }
    print_json(&serde_json::json!({
        "ok": true,
        "unmounted": unmounted,
    }));
    Ok(0)
}

fn print_json<T: Serialize>(val: &T) {
    if let Ok(s) = serde_json::to_string(val) {
        println!("{}", s);
    }
}
