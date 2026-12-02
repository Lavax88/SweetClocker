use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::Path;

use crate::config::{
    load_config, load_defaults, parse_props_text, save_config, save_defaults, SweetClockerConfig,
};
use crate::logs::log_msg;
use crate::sysroot::SysRoot;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PropEntry {
    pub key: String,
    pub live_value: Option<String>,
    pub default_value: Option<String>,
    pub custom_value: Option<String>,
    pub boot_value: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PropsListResult {
    pub count: usize,
    pub props: Vec<PropEntry>,
}

fn read_live_props(sys: &dyn SysRoot) -> BTreeMap<String, String> {
    match sys.run_command("getprop", &[]) {
        Ok((0, stdout, _)) => parse_props_text(&stdout),
        _ => BTreeMap::new(),
    }
}

fn ensure_props_defaults(sys: &dyn SysRoot, live: &BTreeMap<String, String>) -> io::Result<()> {
    let mut defs = load_defaults(sys)?;
    if defs.props.is_empty() && !live.is_empty() {
        defs.props = live.clone();
        save_defaults(sys, &defs)?;
    }
    Ok(())
}

fn write_module_system_prop(sys: &dyn SysRoot, cfg: &SweetClockerConfig) -> io::Result<()> {
    let sys_prop_path = sys.module_dir().join("system.prop");
    if cfg.props.boot.is_empty() {
        if sys.exists(&sys_prop_path) {
            let _ = sys.remove_file(&sys_prop_path);
        }
        return Ok(());
    }
    let mut out = String::new();
    for (k, v) in &cfg.props.boot {
        out.push_str(&format!("{}={}\n", k, v));
    }
    sys.flock_write_atomic(&sys_prop_path, &out)
}

pub fn list_props(sys: &dyn SysRoot) -> io::Result<PropsListResult> {
    let cfg = load_config(sys)?;
    let live = read_live_props(sys);
    ensure_props_defaults(sys, &live)?;
    let defs = load_defaults(sys)?;

    let mut keys: BTreeSet<String> = BTreeSet::new();
    keys.extend(live.keys().cloned());
    keys.extend(defs.props.keys().cloned());
    keys.extend(cfg.props.custom.keys().cloned());
    keys.extend(cfg.props.boot.keys().cloned());

    let props: Vec<PropEntry> = keys
        .into_iter()
        .map(|k| PropEntry {
            live_value: live.get(&k).cloned(),
            default_value: defs.props.get(&k).cloned(),
            custom_value: cfg.props.custom.get(&k).cloned(),
            boot_value: cfg.props.boot.get(&k).cloned(),
            key: k,
        })
        .collect();

    Ok(PropsListResult {
        count: props.len(),
        props,
    })
}

pub fn set_prop(
    sys: &dyn SysRoot,
    key: &str,
    value: &str,
    persist_boot: bool,
) -> io::Result<()> {
    if key.trim().is_empty() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "empty prop key"));
    }
    let live = read_live_props(sys);
    ensure_props_defaults(sys, &live)?;

    let (code, _, stderr) = sys.run_command("resetprop", &["-n", key, value])?;
    if code != 0 {
        return Err(io::Error::other(format!(
            "resetprop -n failed (exit {}): {}",
            code,
            stderr.trim()
        )));
    }

    let mut cfg = load_config(sys)?;
    cfg.props.custom.insert(key.to_string(), value.to_string());
    if persist_boot {
        cfg.props.boot.insert(key.to_string(), value.to_string());
    }
    save_config(sys, &cfg)?;
    if persist_boot {
        let _ = write_module_system_prop(sys, &cfg);
    }
    log_msg(sys, &format!("props/set: {}={}", key, value));
    Ok(())
}

pub fn reset_prop(sys: &dyn SysRoot, key: &str) -> io::Result<()> {
    let mut cfg = load_config(sys)?;
    let defs = load_defaults(sys)?;

    if let Some(orig) = defs.props.get(key) {
        let (code, _, stderr) = sys.run_command("resetprop", &["-n", key, orig])?;
        if code != 0 {
            return Err(io::Error::other(format!(
                "resetprop -n failed (exit {}): {}",
                code,
                stderr.trim()
            )));
        }
        log_msg(sys, &format!("props/reset: reverted '{}' to '{}'", key, orig));
    } else {
        let (code, _, stderr) = sys.run_command("resetprop", &["--delete", key])?;
        if code != 0 {
            return Err(io::Error::other(format!(
                "resetprop --delete failed (exit {}): {}",
                code,
                stderr.trim()
            )));
        }
        log_msg(sys, &format!("props/reset: deleted custom prop '{}'", key));
    }

    cfg.props.custom.remove(key);
    cfg.props.boot.remove(key);
    save_config(sys, &cfg)?;
    let _ = write_module_system_prop(sys, &cfg);
    Ok(())
}

pub fn reset_all_props(sys: &dyn SysRoot, cfg: &mut SweetClockerConfig) {
    let defs = load_defaults(sys).unwrap_or_default();
    let keys: Vec<String> = cfg.props.custom.keys().cloned().collect();
    for key in keys {
        if let Some(orig) = defs.props.get(&key) {
            let _ = sys.run_command("resetprop", &["-n", &key, orig]);
        } else {
            let _ = sys.run_command("resetprop", &["--delete", &key]);
        }
    }
    cfg.props.custom.clear();
    cfg.props.boot.clear();
    let _ = write_module_system_prop(sys, cfg);
}

pub fn import_props(
    sys: &dyn SysRoot,
    input: &str,
    persist_boot: bool,
) -> io::Result<usize> {
    let text = if Path::new(input).is_file() {
        sys.read_to_string(Path::new(input))?
    } else {
        input.to_string()
    };

    let map: BTreeMap<String, String> = if text.trim_start().starts_with('{') {
        serde_json::from_str(&text)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?
    } else {
        parse_props_text(&text)
    };

    let live = read_live_props(sys);
    ensure_props_defaults(sys, &live)?;
    let mut cfg = load_config(sys)?;

    let mut count = 0;
    for (k, v) in map {
        let (code, _, _) = sys.run_command("resetprop", &["-n", &k, &v])?;
        if code == 0 {
            cfg.props.custom.insert(k.clone(), v.clone());
            if persist_boot {
                cfg.props.boot.insert(k, v);
            }
            count += 1;
        }
    }
    save_config(sys, &cfg)?;
    if persist_boot {
        let _ = write_module_system_prop(sys, &cfg);
    }
    log_msg(sys, &format!("props/import: applied {} properties", count));
    Ok(count)
}

pub fn export_props(sys: &dyn SysRoot) -> io::Result<BTreeMap<String, String>> {
    let cfg = load_config(sys)?;
    Ok(cfg.props.custom)
}
