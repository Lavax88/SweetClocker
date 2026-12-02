use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io;
use std::path::PathBuf;

use crate::logs::log_msg;
use crate::sysroot::SysRoot;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct CpuPolicyConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_freq: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_freq: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub governor: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct GpuConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_freq: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_freq: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub governor: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct IoConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub apply_boot: bool,
    #[serde(default)]
    pub schedulers: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct NetConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub apply_boot: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tcp_congestion_control: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PropsConfig {
    #[serde(default)]
    pub custom: BTreeMap<String, String>,
    #[serde(default)]
    pub boot: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SweetClockerConfig {
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub force_bypass: bool,
    #[serde(default)]
    pub cpu: BTreeMap<String, CpuPolicyConfig>,
    #[serde(default)]
    pub gpu: GpuConfig,
    #[serde(default)]
    pub io: IoConfig,
    #[serde(default)]
    pub net: NetConfig,
    #[serde(default)]
    pub props: PropsConfig,
    #[serde(default)]
    pub runtime_state: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SweetClockerDefaults {
    #[serde(default)]
    pub io: BTreeMap<String, String>,
    #[serde(default)]
    pub net: BTreeMap<String, String>,
    #[serde(default)]
    pub props: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SocCheckResult {
    pub supported: bool,
    pub bypassed: bool,
    pub detected: String,
}

pub fn config_path(sys: &dyn SysRoot) -> PathBuf {
    sys.data_dir().join("sweetclocker.json")
}

pub fn defaults_path(sys: &dyn SysRoot) -> PathBuf {
    sys.data_dir().join("sweetclocker_defaults.json")
}

pub fn load_config(sys: &dyn SysRoot) -> io::Result<SweetClockerConfig> {
    migrate_legacy_if_needed(sys)?;
    let path = config_path(sys);
    if !sys.exists(&path) {
        return Ok(SweetClockerConfig {
            version: 2,
            ..Default::default()
        });
    }
    let raw = sys.read_to_string(&path)?;
    let mut cfg: SweetClockerConfig = serde_json::from_str(&raw)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    if cfg.version == 0 {
        cfg.version = 2;
    }
    Ok(cfg)
}

pub fn save_config(sys: &dyn SysRoot, cfg: &SweetClockerConfig) -> io::Result<()> {
    let mut to_save = cfg.clone();
    if to_save.version == 0 {
        to_save.version = 2;
    }
    let json = serde_json::to_string_pretty(&to_save)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    sys.flock_write_atomic(&config_path(sys), &json)
}

pub fn load_defaults(sys: &dyn SysRoot) -> io::Result<SweetClockerDefaults> {
    migrate_legacy_if_needed(sys)?;
    let path = defaults_path(sys);
    if !sys.exists(&path) {
        return Ok(SweetClockerDefaults::default());
    }
    let raw = sys.read_to_string(&path)?;
    serde_json::from_str(&raw).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

pub fn save_defaults(sys: &dyn SysRoot, defs: &SweetClockerDefaults) -> io::Result<()> {
    let json = serde_json::to_string_pretty(defs)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    sys.flock_write_atomic(&defaults_path(sys), &json)
}

/// One-shot migration of legacy v1.6.0 `.sweetclocker_*` dotfiles and `sweetclocker_force`
/// into `sweetclocker.json` and `sweetclocker_defaults.json`.
pub fn migrate_legacy_if_needed(sys: &dyn SysRoot) -> io::Result<bool> {
    let cfg_p = config_path(sys);
    let defs_p = defaults_path(sys);
    if sys.exists(&cfg_p) && sys.exists(&defs_p) {
        return Ok(false);
    }

    let data = sys.data_dir();
    let legacy_files = [
        ".sweetclocker_state",
        ".sweetclocker_custom",
        ".sweetclocker_io_defaults",
        ".sweetclocker_io_custom",
        ".sweetclocker_net_defaults",
        ".sweetclocker_net_custom",
        ".sweetclocker_props_defaults",
        ".sweetclocker_props_custom",
        "sweetclocker_force",
    ];

    let any_legacy = legacy_files.iter().any(|f| sys.exists(&data.join(f)));
    if !any_legacy {
        return Ok(false);
    }

    let mut cfg = if sys.exists(&cfg_p) {
        let raw = sys.read_to_string(&cfg_p)?;
        serde_json::from_str(&raw).unwrap_or_default()
    } else {
        SweetClockerConfig {
            version: 2,
            ..Default::default()
        }
    };

    let mut defs = if sys.exists(&defs_p) {
        let raw = sys.read_to_string(&defs_p)?;
        serde_json::from_str(&raw).unwrap_or_default()
    } else {
        SweetClockerDefaults::default()
    };

    // 1. sweetclocker_force
    if sys.exists(&data.join("sweetclocker_force")) {
        cfg.force_bypass = true;
    }

    // 2. .sweetclocker_state
    if let Ok(text) = sys.read_to_string(&data.join(".sweetclocker_state")) {
        for (k, v) in parse_kv_lines(&text) {
            cfg.runtime_state.insert(k, v);
        }
    }

    // 3. .sweetclocker_custom (CPU policyN_{max,min,gov} + gpu_{max,min,gov})
    if let Ok(text) = sys.read_to_string(&data.join(".sweetclocker_custom")) {
        for (k, v) in parse_kv_lines(&text) {
            if k == "gpu_max" {
                cfg.gpu.max_freq = v.parse::<u64>().ok();
            } else if k == "gpu_min" {
                cfg.gpu.min_freq = v.parse::<u64>().ok();
            } else if k == "gpu_gov" {
                cfg.gpu.governor = Some(v);
            } else if let Some(pol) = k.strip_suffix("_max") {
                if let Ok(val) = v.parse::<u64>() {
                    cfg.cpu.entry(pol.to_string()).or_default().max_freq = Some(val);
                }
            } else if let Some(pol) = k.strip_suffix("_min") {
                if let Ok(val) = v.parse::<u64>() {
                    cfg.cpu.entry(pol.to_string()).or_default().min_freq = Some(val);
                }
            } else if let Some(pol) = k.strip_suffix("_gov") {
                cfg.cpu.entry(pol.to_string()).or_default().governor = Some(v);
            }
        }
    }

    // 4. .sweetclocker_io_defaults
    if let Ok(text) = sys.read_to_string(&data.join(".sweetclocker_io_defaults")) {
        for (k, v) in parse_kv_lines(&text) {
            defs.io.insert(k, v);
        }
    }

    // 5. .sweetclocker_io_custom
    if let Ok(text) = sys.read_to_string(&data.join(".sweetclocker_io_custom")) {
        for (k, v) in parse_kv_lines(&text) {
            if k == "io_enabled" {
                cfg.io.enabled = v == "1" || v.eq_ignore_ascii_case("true");
            } else if k == "io_apply_boot" {
                cfg.io.apply_boot = v == "1" || v.eq_ignore_ascii_case("true");
            } else {
                cfg.io.schedulers.insert(k, v);
            }
        }
    }

    // 6. .sweetclocker_net_defaults
    if let Ok(text) = sys.read_to_string(&data.join(".sweetclocker_net_defaults")) {
        for (k, v) in parse_kv_lines(&text) {
            defs.net.insert(k, v);
        }
    }

    // 7. .sweetclocker_net_custom
    if let Ok(text) = sys.read_to_string(&data.join(".sweetclocker_net_custom")) {
        for (k, v) in parse_kv_lines(&text) {
            if k == "net_enabled" {
                cfg.net.enabled = v == "1" || v.eq_ignore_ascii_case("true");
            } else if k == "net_apply_boot" {
                cfg.net.apply_boot = v == "1" || v.eq_ignore_ascii_case("true");
            } else if k == "tcp_congestion_control" {
                cfg.net.tcp_congestion_control = Some(v);
            }
        }
    }

    // 8. .sweetclocker_props_defaults (getprop format `[k]: [v]` or `k=v`)
    if let Ok(text) = sys.read_to_string(&data.join(".sweetclocker_props_defaults")) {
        for (k, v) in parse_props_text(&text) {
            defs.props.insert(k, v);
        }
    }

    // 9. .sweetclocker_props_custom
    if let Ok(text) = sys.read_to_string(&data.join(".sweetclocker_props_custom")) {
        for (k, v) in parse_props_text(&text) {
            cfg.props.custom.insert(k, v);
        }
    }

    // Save atomically before removing legacy dotfiles
    let cfg_json = serde_json::to_string_pretty(&cfg)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    sys.flock_write_atomic(&cfg_p, &cfg_json)?;

    let defs_json = serde_json::to_string_pretty(&defs)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    sys.flock_write_atomic(&defs_p, &defs_json)?;

    for f in legacy_files {
        let p = data.join(f);
        if sys.exists(&p) {
            let _ = sys.remove_file(&p);
        }
    }

    log_msg(sys, "config: migrated legacy v1.6.0 dotfiles to sweetclocker.json");
    Ok(true)
}

fn parse_kv_lines(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let k = k.trim();
            let v = v.trim();
            if !k.is_empty() {
                out.push((k.to_string(), v.to_string()));
            }
        }
    }
    out
}

pub fn parse_props_text(text: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed.starts_with('[') {
            if let Some(idx) = trimmed.find("]: [") {
                let key = trimmed[1..idx].trim();
                let rest = &trimmed[idx + 4..];
                let val = rest.strip_suffix(']').unwrap_or(rest);
                if !key.is_empty() {
                    map.insert(key.to_string(), val.to_string());
                }
                continue;
            }
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let k = k.trim();
            let v = v.trim();
            if !k.is_empty() {
                map.insert(k.to_string(), v.to_string());
            }
        }
    }
    map
}

/// Decoupled SoC check:
/// - CPU/GPU require SM8735 ("sm8735" or "8s gen 4") OR `force_bypass == true`.
/// - I/O, Net, and Props run on any device without calling this gate.
pub fn check_is_sd8s_gen4(sys: &dyn SysRoot, cfg: &SweetClockerConfig) -> SocCheckResult {
    if cfg.force_bypass || sys.exists(&sys.data_dir().join("sweetclocker_force")) {
        return SocCheckResult {
            supported: true,
            bypassed: true,
            detected: "bypassed".to_string(),
        };
    }

    let soc_machine = sys
        .read_to_string(&sys.sys_root().join("devices/soc0/machine"))
        .unwrap_or_default()
        .trim()
        .to_string();

    let soc_compat = sys
        .read_to_string(&sys.sys_root().join("firmware/devicetree/base/compatible"))
        .unwrap_or_default()
        .replace('\0', " ");

    let soc_cpuinfo = sys
        .read_to_string(&sys.proc_root().join("cpuinfo"))
        .unwrap_or_default()
        .lines()
        .filter(|l| {
            let lower = l.to_ascii_lowercase();
            lower.contains("hardware") || lower.contains("model name")
        })
        .collect::<Vec<_>>()
        .join(" ");

    let prop_soc = getprop_value(sys, "ro.soc.model");
    let prop_plat = getprop_value(sys, "ro.board.platform");
    let prop_hw = getprop_value(sys, "ro.hardware");

    let combined = format!(
        "{} {} {} {} {} {}",
        soc_machine, soc_compat, soc_cpuinfo, prop_soc, prop_plat, prop_hw
    )
    .to_ascii_lowercase();

    let detected = if !prop_soc.is_empty() {
        prop_soc
    } else if !prop_plat.is_empty() {
        prop_plat
    } else if !soc_machine.is_empty() {
        soc_machine
    } else {
        "unknown".to_string()
    };

    if combined.contains("sm8735") || combined.contains("8s gen 4") {
        SocCheckResult {
            supported: true,
            bypassed: false,
            detected,
        }
    } else {
        log_msg(
            sys,
            &format!(
                "error: Device is NOT running Snapdragon 8s Gen 4 (SM8735)! Detected SoC: '{}'.",
                detected
            ),
        );
        SocCheckResult {
            supported: false,
            bypassed: false,
            detected,
        }
    }
}

pub fn getprop_value(sys: &dyn SysRoot, key: &str) -> String {
    match sys.run_command("getprop", &[key]) {
        Ok((0, stdout, _)) => stdout.trim().to_string(),
        _ => String::new(),
    }
}
