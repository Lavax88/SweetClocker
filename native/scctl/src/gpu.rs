use std::path::{Path, PathBuf};

use crate::config::SweetClockerConfig;
use crate::logs::log_msg;
use crate::sysroot::SysRoot;
use crate::vfs_lock::{bind_lock_targets, unmount_targets, write_lock_backing_file};

pub fn find_gpu_devfreq_dir(sys: &dyn SysRoot, base: &Path) -> Option<PathBuf> {
    let fixed = [
        "class/devfreq/3d00000.qcom,kgsl-3d0",
        "devices/platform/soc/3d00000.qcom,kgsl-3d0/devfreq/3d00000.qcom,kgsl-3d0",
        "class/devfreq/gpufreq",
        "class/kgsl/kgsl-3d0/devfreq",
    ];
    for rel in fixed {
        let p = base.join(rel);
        if sys.is_dir(&p) {
            let s = p.to_string_lossy();
            if !s.contains("bw") {
                return Some(p);
            }
        }
    }
    if let Ok(entries) = sys.read_dir(&base.join("class/devfreq")) {
        for p in entries {
            if !sys.is_dir(&p) {
                continue;
            }
            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if (name.contains("kgsl") || name.contains("gpu")) && !name.contains("bw") {
                return Some(p);
            }
        }
    }
    None
}

pub fn find_gpu_kgsl_dir(sys: &dyn SysRoot, base: &Path) -> Option<PathBuf> {
    let fixed = [
        "class/kgsl/kgsl-3d0",
        "devices/platform/soc/3d00000.qcom,kgsl-3d0",
    ];
    for rel in fixed {
        let p = base.join(rel);
        if sys.is_dir(&p) {
            return Some(p);
        }
    }
    None
}

/// Returns ONLY real `/sys/...` GPU node paths (NEVER `/dev/sweetclocker/sysfs`),
/// so GPU drift checks reading `/dev/sweetclocker/sysfs` always see un-mounted kernel values.
pub fn real_gpu_target_nodes(sys: &dyn SysRoot) -> (Vec<PathBuf>, Vec<PathBuf>, Vec<PathBuf>, Vec<PathBuf>, Vec<PathBuf>) {
    let real_sys = sys.sys_root();
    let mut max_freq_nodes = Vec::new();
    let mut max_pwr_nodes = Vec::new();
    let mut min_freq_nodes = Vec::new();
    let mut min_pwr_nodes = Vec::new();
    let mut gov_nodes = Vec::new();

    for rel in [
        "class/kgsl/kgsl-3d0/devfreq",
        "class/devfreq/3d00000.qcom,kgsl-3d0",
        "class/devfreq/gpufreq",
        "devices/platform/soc/3d00000.qcom,kgsl-3d0/devfreq/3d00000.qcom,kgsl-3d0",
    ] {
        let d = real_sys.join(rel);
        if !sys.is_dir(&d) {
            continue;
        }
        if sys.exists(&d.join("max_freq")) {
            max_freq_nodes.push(d.join("max_freq"));
        }
        if sys.exists(&d.join("min_freq")) {
            min_freq_nodes.push(d.join("min_freq"));
        }
        if sys.exists(&d.join("governor")) {
            gov_nodes.push(d.join("governor"));
        }
    }

    for rel in [
        "class/kgsl/kgsl-3d0",
        "devices/platform/soc/3d00000.qcom,kgsl-3d0",
    ] {
        let d = real_sys.join(rel);
        if !sys.is_dir(&d) {
            continue;
        }
        if sys.exists(&d.join("max_gpuclk")) {
            max_freq_nodes.push(d.join("max_gpuclk"));
        }
        if sys.exists(&d.join("max_pwrlevel")) {
            max_pwr_nodes.push(d.join("max_pwrlevel"));
        }
        if sys.exists(&d.join("thermal_pwrlevel")) {
            max_pwr_nodes.push(d.join("thermal_pwrlevel"));
        }
        if sys.exists(&d.join("min_clock_mhz")) {
            min_freq_nodes.push(d.join("min_clock_mhz"));
        }
        if sys.exists(&d.join("min_pwrlevel")) {
            min_pwr_nodes.push(d.join("min_pwrlevel"));
        }
    }

    (max_freq_nodes, max_pwr_nodes, min_freq_nodes, min_pwr_nodes, gov_nodes)
}

pub fn unmount_gpu_locks(sys: &dyn SysRoot) {
    let (max_f, max_p, min_f, min_p, gov) = real_gpu_target_nodes(sys);
    let mut all = Vec::new();
    all.extend(max_f);
    all.extend(max_p);
    all.extend(min_f);
    all.extend(min_p);
    all.extend(gov);
    unmount_targets(sys, &all);
}

fn normalize_freq(val: u64) -> (u64, u64, u64) {
    if val <= 2000 {
        (val * 1_000_000, val * 1_000, val)
    } else if val <= 2_000_000 {
        (val * 1_000, val, val / 1_000)
    } else {
        (val, val / 1_000, val / 1_000_000)
    }
}

fn read_sorted_avail_freqs(sys: &dyn SysRoot, df_dir: &Path) -> Vec<u64> {
    let raw = sys
        .read_to_string(&df_dir.join("available_frequencies"))
        .unwrap_or_default();
    let mut freqs: Vec<u64> = raw
        .split_whitespace()
        .filter_map(|s| s.parse::<u64>().ok())
        .collect();
    freqs.sort_unstable();
    freqs.dedup();
    freqs
}

pub fn apply_gpu_config(sys: &dyn SysRoot, cfg: &mut SweetClockerConfig) -> bool {
    if cfg.gpu.min_freq.is_none() && cfg.gpu.max_freq.is_none() && cfg.gpu.governor.is_none() {
        return false;
    }

    let eff = sys.effective_sysfs();
    let gpu_df = find_gpu_devfreq_dir(sys, &eff);
    let gpu_kgsl = find_gpu_kgsl_dir(sys, &eff);
    if gpu_df.is_none() && gpu_kgsl.is_none() {
        return false;
    }

    unmount_gpu_locks(sys);
    let _ = sys.create_dir_all(sys.dev_dir());

    // Thermal sconfig unlock if max > 937 MHz
    let sconfig_path = sys.sys_root().join("class/thermal/thermal_message/sconfig");
    if sys.exists(&sconfig_path) {
        let max_mhz = cfg.gpu.max_freq.map(|v| normalize_freq(v).2).unwrap_or(0);
        if max_mhz > 937 {
            let _ = sys.write_string(&sconfig_path, "6");
            log_msg(
                sys,
                &format!(
                    "gpu/thermal: set sconfig 6 (49°C thermal limit unlock for custom max GPU freq {}MHz)",
                    max_mhz
                ),
            );
        } else {
            let _ = sys.write_string(&sconfig_path, "0");
            log_msg(
                sys,
                "gpu/thermal: set sconfig 0 (stock thermal profile for max GPU freq <=937MHz)",
            );
        }
    }

    let mut src_gov_file: Option<PathBuf> = None;
    if let (Some(ref gov), Some(ref df)) = (&cfg.gpu.governor, &gpu_df) {
        let gov_node = df.join("governor");
        if sys.exists(&gov_node) {
            let _ = sys.write_string(&gov_node, gov);
            let rb = sys
                .read_to_string(&gov_node)
                .map(|s| s.trim().to_string())
                .unwrap_or_else(|_| gov.clone());
            let eff_gov = if rb.is_empty() { gov.clone() } else { rb };
            log_msg(sys, &format!("gpu/governor: set custom governor {}", eff_gov));
            if let Ok(p) = write_lock_backing_file(sys, "gpu_governor", &eff_gov) {
                src_gov_file = Some(p);
            }
            cfg.runtime_state.insert("gpu_gov".to_string(), eff_gov);
        }
    }

    let mut src_min_file: Option<PathBuf> = None;
    let mut src_min_pwr_file: Option<PathBuf> = None;
    if let Some(gpu_min) = cfg.gpu.min_freq {
        let (target_hz, target_khz, target_mhz) = normalize_freq(gpu_min);
        if let Some(ref df) = gpu_df {
            let min_node = df.join("min_freq");
            if sys.exists(&min_node) {
                let _ = sys.write_string(&min_node, &target_hz.to_string());
            }
        }
        if let Some(ref kgsl) = gpu_kgsl {
            let mhz_node = kgsl.join("min_clock_mhz");
            if sys.exists(&mhz_node) {
                let _ = sys.write_string(&mhz_node, &target_mhz.to_string());
            }
            if let Some(ref df) = gpu_df {
                let freqs = read_sorted_avail_freqs(sys, df);
                if freqs.len() > 1 {
                    if let Some(idx) = freqs.iter().position(|&f| f >= target_hz) {
                        let pwr = freqs.len() - 1 - idx;
                        let pwr_node = kgsl.join("min_pwrlevel");
                        if sys.exists(&pwr_node) {
                            let _ = sys.write_string(&pwr_node, &pwr.to_string());
                            if let Ok(p) = write_lock_backing_file(sys, "gpu_min_pwrlevel", &pwr.to_string()) {
                                src_min_pwr_file = Some(p);
                            }
                            log_msg(sys, &format!("gpu/pwrlevel: set min_pwrlevel {} for min freq {}MHz", pwr, target_mhz));
                        }
                    }
                }
            }
        }

        let mut rb_min = gpu_df
            .as_ref()
            .and_then(|df| sys.read_to_string(&df.join("min_freq")).ok())
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        if rb_min.is_empty() || rb_min == "0" {
            if let Some(ref df) = gpu_df {
                let min_node = df.join("min_freq");
                if sys.exists(&min_node) {
                    let _ = sys.write_string(&min_node, &target_khz.to_string());
                    rb_min = sys
                        .read_to_string(&min_node)
                        .map(|s| s.trim().to_string())
                        .unwrap_or_default();
                }
            }
        }
        let eff_min = if rb_min.is_empty() {
            target_hz.to_string()
        } else {
            rb_min
        };
        log_msg(sys, &format!("gpu/min_freq: set custom min {}", eff_min));
        if let Ok(p) = write_lock_backing_file(sys, "gpu_min_freq", &eff_min) {
            src_min_file = Some(p);
        }
        cfg.runtime_state.insert("gpu_min".to_string(), eff_min);
    }

    let mut src_max_file: Option<PathBuf> = None;
    let mut src_max_pwr_file: Option<PathBuf> = None;
    if let Some(gpu_max) = cfg.gpu.max_freq {
        let (target_hz, target_khz, target_mhz) = normalize_freq(gpu_max);
        if let Some(ref df) = gpu_df {
            let max_node = df.join("max_freq");
            if sys.exists(&max_node) {
                let _ = sys.write_string(&max_node, &target_hz.to_string());
            }
        }
        if let Some(ref kgsl) = gpu_kgsl {
            if sys.exists(&kgsl.join("max_gpuclk")) {
                let _ = sys.write_string(&kgsl.join("max_gpuclk"), &target_hz.to_string());
            }
            if sys.exists(&kgsl.join("max_clock_mhz")) {
                let _ = sys.write_string(&kgsl.join("max_clock_mhz"), &target_mhz.to_string());
            }
        }

        let mut rb_max = gpu_df
            .as_ref()
            .and_then(|df| sys.read_to_string(&df.join("max_freq")).ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                gpu_kgsl
                    .as_ref()
                    .and_then(|k| sys.read_to_string(&k.join("max_gpuclk")).ok())
                    .map(|s| s.trim().to_string())
            })
            .unwrap_or_default();

        if rb_max.is_empty() || rb_max == "0" {
            if let Some(ref df) = gpu_df {
                let _ = sys.write_string(&df.join("max_freq"), &target_khz.to_string());
                rb_max = sys
                    .read_to_string(&df.join("max_freq"))
                    .map(|s| s.trim().to_string())
                    .unwrap_or_default();
            }
            if let Some(ref kgsl) = gpu_kgsl {
                let _ = sys.write_string(&kgsl.join("max_gpuclk"), &target_khz.to_string());
            }
        }

        if let (Some(ref kgsl), Some(ref df)) = (&gpu_kgsl, &gpu_df) {
            let freqs = read_sorted_avail_freqs(sys, df);
            if freqs.len() > 1 {
                if let Some(idx) = freqs.iter().position(|&f| f >= target_hz) {
                    let pwr = freqs.len() - 1 - idx;
                    if sys.exists(&kgsl.join("max_pwrlevel")) {
                        let _ = sys.write_string(&kgsl.join("max_pwrlevel"), &pwr.to_string());
                    }
                    if sys.exists(&kgsl.join("thermal_pwrlevel")) {
                        let _ = sys.write_string(&kgsl.join("thermal_pwrlevel"), &pwr.to_string());
                    }
                    if let Ok(p) = write_lock_backing_file(sys, "gpu_max_pwrlevel", &pwr.to_string()) {
                        src_max_pwr_file = Some(p);
                    }
                    log_msg(sys, &format!("gpu/pwrlevel: set max_pwrlevel {}", pwr));
                }
            }
        }

        let eff_max = if rb_max.is_empty() {
            target_hz.to_string()
        } else {
            rb_max
        };
        log_msg(sys, &format!("gpu/max_freq: set custom max {}", eff_max));
        if let Ok(p) = write_lock_backing_file(sys, "gpu_max_freq", &eff_max) {
            src_max_file = Some(p);
        }
        cfg.runtime_state.insert("gpu_max".to_string(), eff_max);
    }

    // Bind locks ONLY on real /sys paths
    let (max_f_nodes, max_p_nodes, min_f_nodes, min_p_nodes, gov_nodes) =
        real_gpu_target_nodes(sys);

    if let Some(ref src) = src_max_file {
        let _ = bind_lock_targets(sys, src, &max_f_nodes);
    }
    if let Some(ref src) = src_max_pwr_file {
        let _ = bind_lock_targets(sys, src, &max_p_nodes);
    }
    if let Some(ref src) = src_min_file {
        let _ = bind_lock_targets(sys, src, &min_f_nodes);
    }
    if let Some(ref src) = src_min_pwr_file {
        let _ = bind_lock_targets(sys, src, &min_p_nodes);
    }
    if let Some(ref src) = src_gov_file {
        let _ = bind_lock_targets(sys, src, &gov_nodes);
    }

    true
}

pub fn reset_gpu_config(sys: &dyn SysRoot, cfg: &mut SweetClockerConfig) {
    unmount_gpu_locks(sys);

    cfg.gpu = Default::default();
    let gpu_keys: Vec<String> = cfg
        .runtime_state
        .keys()
        .filter(|k| k.starts_with("gpu_"))
        .cloned()
        .collect();
    for k in gpu_keys {
        cfg.runtime_state.remove(&k);
    }

    if let Ok(entries) = sys.read_dir(sys.dev_dir()) {
        for p in entries {
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                if name.starts_with("gpu_") {
                    let _ = sys.remove_file(&p);
                }
            }
        }
    }

    let sconfig_path = sys.sys_root().join("class/thermal/thermal_message/sconfig");
    if sys.exists(&sconfig_path) {
        let _ = sys.write_string(&sconfig_path, "0");
        log_msg(sys, "gpu/thermal: reset sconfig to 0 (default thermal profile)");
    }

    let eff = sys.effective_sysfs();
    let gpu_df = match find_gpu_devfreq_dir(sys, &eff) {
        Some(d) => d,
        None => return,
    };
    let gpu_kgsl = find_gpu_kgsl_dir(sys, &eff);

    // Governor reset
    let mut def_gov = "msm-adreno-tz".to_string();
    if let Ok(avail) = sys.read_to_string(&gpu_df.join("available_governors")) {
        if !avail.split_whitespace().any(|g| g == "msm-adreno-tz") {
            if let Some(first) = avail.split_whitespace().next() {
                def_gov = first.to_string();
            }
        }
    }
    if sys.exists(&gpu_df.join("governor")) {
        let _ = sys.write_string(&gpu_df.join("governor"), &def_gov);
        log_msg(sys, &format!("gpu/governor: reset to default {}", def_gov));
    }

    // Min freq reset
    if sys.exists(&gpu_df.join("min_freq")) {
        let curr_raw = sys
            .read_to_string(&gpu_df.join("min_freq"))
            .unwrap_or_default()
            .trim()
            .to_string();
        let avail = read_sorted_avail_freqs(sys, &gpu_df);
        let def_min = if let Some(&lowest) = avail.first() {
            lowest.to_string()
        } else if curr_raw.len() >= 9 {
            "264000000".to_string()
        } else if curr_raw.len() >= 6 {
            "264000".to_string()
        } else {
            "264".to_string()
        };
        let _ = sys.write_string(&gpu_df.join("min_freq"), &def_min);
        log_msg(sys, &format!("gpu/min_freq: reset to default {}", def_min));
    }

    // KGSL pwrlevels reset
    if let Some(ref kgsl) = gpu_kgsl {
        if sys.exists(&kgsl.join("max_pwrlevel")) {
            let _ = sys.write_string(&kgsl.join("max_pwrlevel"), "0");
        }
        if sys.exists(&kgsl.join("thermal_pwrlevel")) {
            let _ = sys.write_string(&kgsl.join("thermal_pwrlevel"), "0");
        }
        if sys.exists(&kgsl.join("min_clock_mhz")) {
            let _ = sys.write_string(&kgsl.join("min_clock_mhz"), "264");
        }
        let freqs = read_sorted_avail_freqs(sys, &gpu_df);
        if freqs.len() > 1 && sys.exists(&kgsl.join("min_pwrlevel")) {
            let _ = sys.write_string(&kgsl.join("min_pwrlevel"), &(freqs.len() - 1).to_string());
        }
        log_msg(
            sys,
            "gpu/pwrlevel: reset max_pwrlevel & thermal_pwrlevel to 0 (unlocked)",
        );
    }

    // Max freq reset
    let curr_max = sys
        .read_to_string(&gpu_df.join("max_freq"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            gpu_kgsl
                .as_ref()
                .and_then(|k| sys.read_to_string(&k.join("max_gpuclk")).ok())
                .map(|s| s.trim().to_string())
        })
        .unwrap_or_default();

    let def_max = if curr_max.len() <= 4 && !curr_max.is_empty() {
        "937"
    } else if curr_max.len() <= 7 && !curr_max.is_empty() {
        "937000"
    } else {
        "937000000"
    };
    if sys.exists(&gpu_df.join("max_freq")) {
        let _ = sys.write_string(&gpu_df.join("max_freq"), def_max);
    }
    if let Some(ref kgsl) = gpu_kgsl {
        if sys.exists(&kgsl.join("max_gpuclk")) {
            let _ = sys.write_string(&kgsl.join("max_gpuclk"), def_max);
        }
    }
    log_msg(sys, &format!("gpu/max_freq: reset to default {}", def_max));
}

pub fn check_gpu_drift(sys: &dyn SysRoot, cfg: &mut SweetClockerConfig) -> usize {
    if cfg.gpu.min_freq.is_none() && cfg.gpu.max_freq.is_none() && cfg.gpu.governor.is_none() {
        return 0;
    }

    let eff = sys.effective_sysfs();
    let gpu_df = find_gpu_devfreq_dir(sys, &eff);
    let gpu_kgsl = find_gpu_kgsl_dir(sys, &eff);
    let mut drift = false;

    if let (Some(ref exp_gov), Some(ref df)) = (&cfg.gpu.governor, &gpu_df) {
        if sys.exists(&df.join("governor")) {
            let curr = sys
                .read_to_string(&df.join("governor"))
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            if curr != *exp_gov {
                drift = true;
                log_msg(
                    sys,
                    &format!("daemon: GPU governor drift detected (was {}, expected {})", curr, exp_gov),
                );
            }
        }
    }

    if cfg.gpu.max_freq.is_some() {
        let curr_max = gpu_df
            .as_ref()
            .and_then(|df| sys.read_to_string(&df.join("max_freq")).ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                gpu_kgsl
                    .as_ref()
                    .and_then(|k| sys.read_to_string(&k.join("max_gpuclk")).ok())
                    .map(|s| s.trim().to_string())
            })
            .unwrap_or_default();

        if let Some(exp_max) = cfg.runtime_state.get("gpu_max") {
            if !curr_max.is_empty() && curr_max != *exp_max {
                drift = true;
                log_msg(
                    sys,
                    &format!(
                        "daemon: GPU max freq drift detected (was {}, expected {})",
                        curr_max, exp_max
                    ),
                );
            }
        }
    }

    if drift {
        log_msg(
            sys,
            "daemon: GPU drift detected, re-applying custom GPU settings with VFS locks",
        );
        apply_gpu_config(sys, cfg);
        1
    } else {
        0
    }
}
