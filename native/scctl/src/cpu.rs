use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use crate::config::SweetClockerConfig;
use crate::logs::log_msg;
use crate::sysroot::SysRoot;
use crate::vfs_lock::{bind_lock_targets, unmount_targets, write_lock_backing_file};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ClusterKind {
    Little,
    Big,
    Prime,
    Unknown,
}

impl ClusterKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            ClusterKind::Little => "LITTLE",
            ClusterKind::Big => "BIG",
            ClusterKind::Prime => "PRIME",
            ClusterKind::Unknown => "UNKNOWN",
        }
    }
}

#[derive(Debug, Clone)]
pub struct PolicyTarget {
    pub label: String,
    pub real_path: PathBuf,
    pub related_cpus: Vec<u32>,
    pub default_max_khz: u64,
    pub default_min_khz: u64,
    pub cluster: ClusterKind,
}

pub fn sweetspot_for_cpu(cpu_id: u32) -> (u64, ClusterKind) {
    match cpu_id {
        0 | 1 => (1_286_400, ClusterKind::Little),
        2..=6 => (1_920_000, ClusterKind::Big),
        7 => (2_515_200, ClusterKind::Prime),
        _ => (0, ClusterKind::Unknown),
    }
}

pub fn default_min_for_policy(label: &str) -> Option<u64> {
    match label {
        "policy0" => Some(364_800),
        "policy2" | "policy5" | "policy7" => Some(480_000),
        _ => None,
    }
}

pub fn discover_policies(sys: &dyn SysRoot) -> Vec<PolicyTarget> {
    let eff = sys.effective_sysfs();
    let cpufreq_dir = eff.join("devices/system/cpu/cpufreq");
    let entries = match sys.read_dir(&cpufreq_dir) {
        Ok(e) => e,
        Err(_) => return Vec::new(),
    };

    let mut numbered: Vec<(u32, PathBuf)> = Vec::new();
    for entry in entries {
        if !sys.is_dir(&entry) {
            continue;
        }
        if let Some(name) = entry.file_name().and_then(|n| n.to_str()) {
            if let Some(num_str) = name.strip_prefix("policy") {
                if let Ok(num) = num_str.parse::<u32>() {
                    numbered.push((num, entry));
                }
            }
        }
    }
    numbered.sort_by_key(|(n, _)| *n);

    let mut targets = Vec::new();
    for (pol_num, pol_path) in numbered {
        let label = format!("policy{}", pol_num);
        let cpus_str = sys
            .read_to_string(&pol_path.join("related_cpus"))
            .or_else(|_| sys.read_to_string(&pol_path.join("affected_cpus")))
            .unwrap_or_default();

        let cpus: Vec<u32> = cpus_str
            .replace(',', " ")
            .split_whitespace()
            .filter_map(|s| s.parse::<u32>().ok())
            .collect();

        if cpus.is_empty() {
            continue;
        }

        let (first_tgt, first_cls) = sweetspot_for_cpu(cpus[0]);
        let mixed = cpus.iter().any(|c| sweetspot_for_cpu(*c).0 != first_tgt);

        if !mixed && first_tgt > 0 {
            targets.push(PolicyTarget {
                label: label.clone(),
                real_path: pol_path,
                related_cpus: cpus,
                default_max_khz: first_tgt,
                default_min_khz: default_min_for_policy(&label).unwrap_or(364_800),
                cluster: first_cls,
            });
        } else {
            for c in cpus {
                let (tgt, cls) = sweetspot_for_cpu(c);
                if tgt > 0 {
                    let cpu_label = format!("cpu{}", c);
                    let cpu_path = eff.join(format!("devices/system/cpu/cpu{}/cpufreq", c));
                    targets.push(PolicyTarget {
                        label: cpu_label,
                        real_path: cpu_path,
                        related_cpus: vec![c],
                        default_max_khz: tgt,
                        default_min_khz: if c <= 1 { 364_800 } else { 480_000 },
                        cluster: cls,
                    });
                }
            }
        }
    }

    targets
}

/// Returns candidate node paths under the real `/sys` tree (NEVER `/dev/sweetclocker/sysfs`)
/// for bind-mounting/unmounting. `sysfs.rs` canonicalizes & deduplicates symlinks.
pub fn real_sysfs_nodes_for_policy(
    sys: &dyn SysRoot,
    target: &PolicyTarget,
    file_name: &str,
) -> Vec<PathBuf> {
    let real_sys = sys.sys_root();
    let mut nodes = Vec::new();
    if target.label.starts_with("policy") {
        nodes.push(real_sys.join(format!(
            "devices/system/cpu/cpufreq/{}/{}",
            target.label, file_name
        )));
    } else {
        nodes.push(real_sys.join(format!(
            "devices/system/cpu/{}/cpufreq/{}",
            target.label, file_name
        )));
    }
    for c in &target.related_cpus {
        nodes.push(real_sys.join(format!(
            "devices/system/cpu/cpu{}/cpufreq/{}",
            c, file_name
        )));
    }
    nodes
}

fn unmount_policy_locks(sys: &dyn SysRoot, target: &PolicyTarget) {
    let mut cands = Vec::new();
    cands.extend(real_sysfs_nodes_for_policy(sys, target, "scaling_max_freq"));
    cands.extend(real_sysfs_nodes_for_policy(sys, target, "scaling_min_freq"));
    cands.extend(real_sysfs_nodes_for_policy(sys, target, "scaling_governor"));
    unmount_targets(sys, &cands);
}

pub fn apply_policy(
    sys: &dyn SysRoot,
    cfg: &mut SweetClockerConfig,
    target: &PolicyTarget,
) -> Result<(), String> {
    let max_node = target.real_path.join("scaling_max_freq");
    if !sys.exists(&max_node) {
        let msg = format!("error: {} not found", max_node.display());
        log_msg(sys, &msg);
        return Err(msg);
    }

    unmount_policy_locks(sys, target);

    let custom = cfg.cpu.get(&target.label).cloned().unwrap_or_default();
    let desired_max = custom.max_freq.unwrap_or(target.default_max_khz);
    let desired_min = custom.min_freq.unwrap_or(target.default_min_khz);
    let desired_gov = custom.governor;

    // 1. Governor (only override if explicitly configured; otherwise preserve stock/boot governor)
    let gov_node = target.real_path.join("scaling_governor");
    if sys.exists(&gov_node) {
        if let Some(ref gov) = desired_gov {
            let _ = sys.write_string(&gov_node, gov);
        }
        let readback_gov = sys
            .read_to_string(&gov_node)
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|_| desired_gov.clone().unwrap_or_default());
        let effective_gov = if readback_gov.is_empty() {
            desired_gov.clone().unwrap_or_else(|| "walt".to_string())
        } else {
            readback_gov
        };
        log_msg(
            sys,
            &format!("{}/scaling_governor: {} {}", target.label, if desired_gov.is_some() { "set governor" } else { "preserved stock governor" }, effective_gov),
        );
        if desired_gov.is_some() {
            if let Ok(src_gov) =
                write_lock_backing_file(sys, &format!("{}_governor", target.label), &effective_gov)
            {
                let gov_targets = real_sysfs_nodes_for_policy(sys, target, "scaling_governor");
                let _ = bind_lock_targets(sys, &src_gov, &gov_targets);
            }
        }
        cfg.runtime_state
            .insert(format!("{}_gov", target.label), effective_gov);
    }

    // 2. Min frequency
    let min_node = target.real_path.join("scaling_min_freq");
    if sys.exists(&min_node) {
        let _ = sys.write_string(&min_node, &desired_min.to_string());
        log_msg(
            sys,
            &format!("{}/scaling_min_freq: set min {} kHz", target.label, desired_min),
        );
    }

    let current_min = sys
        .read_to_string(&min_node)
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok());

    if let Some(m) = current_min {
        if desired_max < m {
            let msg = format!(
                "warning: skipping {}/scaling_max_freq: target {} kHz is below scaling_min_freq ({} kHz)",
                target.label, desired_max, m
            );
            log_msg(sys, &msg);
            return Err(msg);
        }
    }

    // 3. Max frequency with fallback to nearest available <= desired_max
    let landed_max = match write_max_with_fallback(sys, &target.label, &target.real_path, desired_max, current_min) {
        Ok(v) => v,
        Err(e) => {
            log_msg(sys, &e);
            return Err(e);
        }
    };

    // 4. Bind VFS locks on max and min
    if let Ok(src_max) = write_lock_backing_file(
        sys,
        &format!("{}_max_freq", target.label),
        &landed_max.to_string(),
    ) {
        let max_targets = real_sysfs_nodes_for_policy(sys, target, "scaling_max_freq");
        let _ = bind_lock_targets(sys, &src_max, &max_targets);
    }

    if let Some(m) = current_min {
        if let Ok(src_min) =
            write_lock_backing_file(sys, &format!("{}_min_freq", target.label), &m.to_string())
        {
            let min_targets = real_sysfs_nodes_for_policy(sys, target, "scaling_min_freq");
            let _ = bind_lock_targets(sys, &src_min, &min_targets);
        }
    }

    cfg.runtime_state
        .insert(target.label.clone(), landed_max.to_string());
    Ok(())
}

fn write_max_with_fallback(
    sys: &dyn SysRoot,
    label: &str,
    real_path: &Path,
    target: u64,
    current_min: Option<u64>,
) -> Result<u64, String> {
    let max_node = real_path.join("scaling_max_freq");
    if sys.write_string(&max_node, &target.to_string()).is_ok() {
        let readback = sys
            .read_to_string(&max_node)
            .ok()
            .and_then(|s| s.trim().parse::<u64>().ok())
            .ok_or_else(|| format!("{}/scaling_max_freq: wrote {}, readback failed", label, target))?;
        if readback == target {
            log_msg(
                sys,
                &format!("{}/scaling_max_freq: wrote {}, readback {} (exact)", label, target, readback),
            );
        } else {
            log_msg(
                sys,
                &format!(
                    "{}/scaling_max_freq: wrote {}, readback {} (snapped, nearest available)",
                    label, target, readback
                ),
            );
        }
        return Ok(readback);
    }

    // Fallback: largest available frequency <= target
    let avail = read_available_freqs(sys, real_path);
    if let Some(fb) = avail.into_iter().filter(|&f| f <= target).max() {
        if fb != target {
            if let Some(m) = current_min {
                if fb < m {
                    log_msg(
                        sys,
                        &format!(
                            "warning: fallback frequency {} kHz is below scaling_min_freq ({} kHz) for {}",
                            fb, m, label
                        ),
                    );
                }
            }
            if sys.write_string(&max_node, &fb.to_string()).is_ok() {
                if let Ok(Some(rb)) = sys
                    .read_to_string(&max_node)
                    .map(|s| s.trim().parse::<u64>().ok())
                {
                    log_msg(
                        sys,
                        &format!(
                            "{}/scaling_max_freq: wrote {} (fallback from {}), readback {}",
                            label, fb, target, rb
                        ),
                    );
                    return Ok(rb);
                }
            }
        }
    }

    Err(format!(
        "{}/scaling_max_freq: write failure for target {} kHz",
        label, target
    ))
}

pub fn read_available_freqs(sys: &dyn SysRoot, pol_path: &Path) -> Vec<u64> {
    let mut freqs = Vec::new();
    for fname in ["scaling_available_frequencies", "scaling_boost_frequencies"] {
        if let Ok(s) = sys.read_to_string(&pol_path.join(fname)) {
            for tok in s.split_whitespace() {
                if let Ok(v) = tok.parse::<u64>() {
                    freqs.push(v);
                }
            }
        }
    }
    freqs.sort_unstable();
    freqs.dedup();
    freqs
}

pub fn apply_all_cpu(sys: &dyn SysRoot, cfg: &mut SweetClockerConfig) -> usize {
    let policies = discover_policies(sys);
    let mut applied = 0;
    for pol in &policies {
        if apply_policy(sys, cfg, pol).is_ok() {
            applied += 1;
        }
    }
    applied
}

pub fn reset_cpu(sys: &dyn SysRoot, cfg: &mut SweetClockerConfig) -> usize {
    cfg.cpu.clear();
    log_msg(
        sys,
        "scctl: Reset CPU cluster frequencies and governors to sweetclock defaults",
    );
    apply_all_cpu(sys, cfg)
}

pub fn check_cpu_drift(sys: &dyn SysRoot, cfg: &mut SweetClockerConfig) -> usize {
    let policies = discover_policies(sys);
    let mut drift_count = 0;

    for pol in &policies {
        let max_node = pol.real_path.join("scaling_max_freq");
        if !sys.exists(&max_node) {
            continue;
        }
        let custom = cfg.cpu.get(&pol.label).cloned().unwrap_or_default();
        let target = custom.max_freq.unwrap_or(pol.default_max_khz);
        let expected_landed = cfg
            .runtime_state
            .get(&pol.label)
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(target);

        let curr_freq = sys
            .read_to_string(&max_node)
            .ok()
            .and_then(|s| s.trim().parse::<u64>().ok());

        if let Some(curr) = curr_freq {
            if curr != expected_landed && curr != target {
                let avail = read_available_freqs(sys, &pol.real_path);
                let is_thermal_snap = curr <= target && avail.contains(&curr);
                if is_thermal_snap {
                    cfg.runtime_state.insert(pol.label.clone(), curr.to_string());
                } else {
                    drift_count += 1;
                    log_msg(
                        sys,
                        &format!(
                            "daemon: drift detected on {}, was reset to {}, re-applying {}",
                            pol.label, curr, target
                        ),
                    );
                    let _ = apply_policy(sys, cfg, &pol);
                }
                continue;
            }
        }

        if let Some(custom_gov) = custom.governor {
            let gov_node = pol.real_path.join("scaling_governor");
            if sys.exists(&gov_node) {
                let curr_gov = sys
                    .read_to_string(&gov_node)
                    .map(|s| s.trim().to_string())
                    .unwrap_or_default();
                if !curr_gov.is_empty() && curr_gov != custom_gov {
                    drift_count += 1;
                    log_msg(
                        sys,
                        &format!(
                            "daemon: governor drift detected on {}, was {}, re-applying {} with VFS lock",
                            pol.label, curr_gov, custom_gov
                        ),
                    );
                    let gov_targets = real_sysfs_nodes_for_policy(sys, &pol, "scaling_governor");
                    unmount_targets(sys, &gov_targets);
                    let _ = sys.write_string(&gov_node, &custom_gov);
                    let rb = sys
                        .read_to_string(&gov_node)
                        .map(|s| s.trim().to_string())
                        .unwrap_or_else(|_| custom_gov.clone());
                    if let Ok(src_gov) =
                        write_lock_backing_file(sys, &format!("{}_governor", pol.label), &rb)
                    {
                        let _ = bind_lock_targets(sys, &src_gov, &gov_targets);
                    }
                    cfg.runtime_state.insert(format!("{}_gov", pol.label), rb);
                }
            }
        }
    }

    drift_count
}
