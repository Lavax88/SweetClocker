use serde::{Deserialize, Serialize};
use std::io::{self, Write};

use crate::config::SweetClockerConfig;
use crate::cpu::read_available_freqs;
use crate::gpu::{find_gpu_devfreq_dir, find_gpu_kgsl_dir};
use crate::sysroot::SysRoot;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoreTelemetry {
    pub core: u32,
    pub governor: String,
    pub min_freq: u64,
    pub max_freq: u64,
    pub cur_freq: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThermalZoneTelemetry {
    #[serde(rename = "type")]
    pub zone_type: String,
    pub temp: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GpuTelemetry {
    pub busy_pct: u64,
    pub cur_freq: u64,
    pub min_freq: u64,
    pub max_freq: u64,
    pub model: String,
    pub governor: String,
    pub available_governors: Vec<String>,
    pub available_frequencies: Vec<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PolicyTelemetry {
    pub policy_id: u32,
    pub hw_min: u64,
    pub hw_max: u64,
    pub governor: String,
    pub available_governors: Vec<String>,
    pub available_frequencies: Vec<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelemetrySnapshot {
    pub timestamp_secs: u64,
    pub cores: Vec<CoreTelemetry>,
    pub thermal_zones: Vec<ThermalZoneTelemetry>,
    pub cpu_stat: Vec<String>,
    pub service_running: bool,
    pub force_bypass: bool,
    pub gpu: GpuTelemetry,
    pub policies: Vec<PolicyTelemetry>,
}

fn read_u64_node(sys: &dyn SysRoot, path: &std::path::Path) -> u64 {
    sys.read_to_string(path)
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .unwrap_or(0)
}

fn read_str_node(sys: &dyn SysRoot, path: &std::path::Path, default: &str) -> String {
    sys.read_to_string(path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default.to_string())
}

pub fn sample_telemetry(sys: &dyn SysRoot, cfg: &SweetClockerConfig) -> TelemetrySnapshot {
    let eff = sys.effective_sysfs();

    // 1. Per-core CPU frequencies & governor (0..7)
    let mut cores = Vec::with_capacity(8);
    for c in 0..8u32 {
        let p = eff.join(format!("devices/system/cpu/cpu{}/cpufreq", c));
        cores.push(CoreTelemetry {
            core: c,
            governor: read_str_node(sys, &p.join("scaling_governor"), "unknown"),
            min_freq: read_u64_node(sys, &p.join("scaling_min_freq")),
            max_freq: read_u64_node(sys, &p.join("scaling_max_freq")),
            cur_freq: read_u64_node(sys, &p.join("scaling_cur_freq")),
        });
    }

    // 2. Thermal zones
    let mut thermal_zones = Vec::new();
    let tz_root = sys.sys_root().join("class/thermal");
    if let Ok(entries) = sys.read_dir(&tz_root) {
        for tz in entries {
            let name = tz.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if !name.starts_with("thermal_zone") {
                continue;
            }
            let zt = match sys.read_to_string(&tz.join("type")) {
                Ok(s) => s.trim().to_string(),
                Err(_) => continue,
            };
            let temp = match sys
                .read_to_string(&tz.join("temp"))
                .ok()
                .and_then(|s| s.trim().parse::<i64>().ok())
            {
                Some(t) => t,
                None => continue,
            };
            thermal_zones.push(ThermalZoneTelemetry {
                zone_type: zt,
                temp,
            });
        }
    }

    // 3. /proc/stat lines for cpu0..cpu7
    let mut cpu_stat = Vec::new();
    if let Ok(stat) = sys.read_to_string(&sys.proc_root().join("stat")) {
        for line in stat.lines() {
            if line.starts_with("cpu") {
                if let Some(rest) = line.strip_prefix("cpu") {
                    if let Some(ch) = rest.chars().next() {
                        if ('0'..='7').contains(&ch) && rest[1..].starts_with(' ') {
                            cpu_stat.push(line.to_string());
                        }
                    }
                }
            }
        }
    }

    // 4. Service & force_bypass status
    let service_running = sys.exists(&sys.pid_file())
        || sys.is_process_running("scctl daemon")
        || sys.is_process_running("sweetclocker/service.sh");
    let force_bypass =
        cfg.force_bypass || sys.exists(&sys.data_dir().join("sweetclocker_force"));

    // 5. GPU telemetry
    let gpu_dir = find_gpu_kgsl_dir(sys, &eff).unwrap_or_else(|| sys.sys_root().join("class/kgsl/kgsl-3d0"));
    let gpu_df_dir = find_gpu_devfreq_dir(sys, &eff);

    let mut gpu_busy = read_u64_node(sys, &gpu_dir.join("gpu_busy_percent"));
    if gpu_busy == 0 {
        if let Ok(raw) = sys.read_to_string(&gpu_dir.join("gpubusy")) {
            let mut parts = raw.split_whitespace().filter_map(|s| s.parse::<u64>().ok());
            if let (Some(busy), Some(total)) = (parts.next(), parts.next()) {
                if total > 0 {
                    gpu_busy = (busy * 100) / total;
                }
            }
        }
    }

    let mut gpu_max = read_u64_node(sys, &gpu_dir.join("max_gpuclk"));
    let mut gpu_cur = read_u64_node(sys, &gpu_dir.join("gpuclk"));
    let mut gpu_min = 0u64;
    let mut gpu_gov = "msm-adreno-tz".to_string();
    let mut gpu_avail_govs = Vec::new();
    let mut gpu_avail_freqs = Vec::new();

    if let Some(ref df) = gpu_df_dir {
        if gpu_cur == 0 {
            gpu_cur = read_u64_node(sys, &df.join("cur_freq"));
        }
        gpu_min = read_u64_node(sys, &df.join("min_freq"));
        if gpu_max == 0 {
            gpu_max = read_u64_node(sys, &df.join("max_freq"));
        }
        gpu_gov = read_str_node(sys, &df.join("governor"), "msm-adreno-tz");
        if let Ok(ag) = sys.read_to_string(&df.join("available_governors")) {
            gpu_avail_govs = ag.split_whitespace().map(|s| s.to_string()).collect();
        }
        let af_path = if sys.exists(&gpu_dir.join("gpu_available_frequencies")) {
            gpu_dir.join("gpu_available_frequencies")
        } else {
            df.join("available_frequencies")
        };
        if let Ok(af) = sys.read_to_string(&af_path) {
            gpu_avail_freqs = af
                .split_whitespace()
                .filter_map(|s| s.parse::<u64>().ok())
                .collect();
        }
    }

    if gpu_max > 0 && gpu_min > gpu_max {
        gpu_min = 264_000_000;
    }

    let gpu_model = read_str_node(sys, &gpu_dir.join("gpu_model"), "Adreno GPU");

    // 6. Policies (0, 2, 5, 7)
    let mut policies = Vec::new();
    for p in [0u32, 2, 5, 7] {
        let mut pol_dir = eff.join(format!("devices/system/cpu/cpufreq/policy{}", p));
        if !sys.is_dir(&pol_dir) {
            pol_dir = eff.join(format!("devices/system/cpu/cpu{}/cpufreq", p));
        }
        let hw_min = read_u64_node(sys, &pol_dir.join("cpuinfo_min_freq"));
        let hw_max = read_u64_node(sys, &pol_dir.join("cpuinfo_max_freq"));
        let gov = read_str_node(sys, &pol_dir.join("scaling_governor"), "");
        let avail_govs = sys
            .read_to_string(&pol_dir.join("scaling_available_governors"))
            .map(|s| s.split_whitespace().map(|w| w.to_string()).collect())
            .unwrap_or_default();
        let avail_freqs = read_available_freqs(sys, &pol_dir);

        policies.push(PolicyTelemetry {
            policy_id: p,
            hw_min,
            hw_max,
            governor: gov,
            available_governors: avail_govs,
            available_frequencies: avail_freqs,
        });
    }

    TelemetrySnapshot {
        timestamp_secs: sys.now_unix_secs(),
        cores,
        thermal_zones,
        cpu_stat,
        service_running,
        force_bypass,
        gpu: GpuTelemetry {
            busy_pct: gpu_busy,
            cur_freq: gpu_cur,
            min_freq: gpu_min,
            max_freq: gpu_max,
            model: gpu_model,
            governor: gpu_gov,
            available_governors: gpu_avail_govs,
            available_frequencies: gpu_avail_freqs,
        },
        policies,
    }
}

pub fn stream_telemetry(
    sys: &dyn SysRoot,
    interval_ms: u64,
    max_frames: Option<usize>,
) -> io::Result<()> {
    let parent_pid = sys.parent_pid();
    let stdout = io::stdout();
    let mut frames = 0usize;

    loop {
        if parent_pid > 1 && !sys.pid_alive(parent_pid) {
            break;
        }
        let cfg = crate::config::load_config(sys).unwrap_or_default();
        let snap = sample_telemetry(sys, &cfg);
        let line = serde_json::to_string(&snap)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;

        {
            let mut lock = stdout.lock();
            writeln!(lock, "{}", line)?;
            lock.flush()?;
        }

        frames += 1;
        if let Some(max) = max_frames {
            if frames >= max {
                break;
            }
        }
        sys.sleep_ms(interval_ms);
    }
    Ok(())
}
