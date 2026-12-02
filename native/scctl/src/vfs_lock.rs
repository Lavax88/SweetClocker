use std::collections::BTreeSet;
use std::io;
use std::path::{Path, PathBuf};

use crate::sysroot::SysRoot;

/// Creates a read-only (`0444`) backing file in `sys.dev_dir()` for VFS bind-mounting.
pub fn write_lock_backing_file(sys: &dyn SysRoot, name: &str, value: &str) -> io::Result<PathBuf> {
    sys.create_dir_all(sys.dev_dir())?;
    let path = sys.dev_dir().join(name);
    let content = format!("{}\n", value.trim());
    sys.write_readonly_file(&path, &content)?;
    Ok(path)
}

/// Canonicalizes candidate target paths, deduplicates them, filters out any paths
/// under `alt_sys_root()` (`/dev/sweetclocker/sysfs`), and returns only existing real `/sys` targets.
pub fn deduplicate_real_sysfs_targets(sys: &dyn SysRoot, candidates: &[PathBuf]) -> Vec<PathBuf> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    let alt_sys = sys.alt_sys_root();
    let canon_alt = sys.canonicalize(alt_sys).ok();

    for cand in candidates {
        if cand.starts_with(alt_sys) {
            continue;
        }
        if !sys.exists(cand) {
            continue;
        }
        let canon = match sys.canonicalize(cand) {
            Ok(p) => p,
            Err(_) => continue,
        };
        if canon.starts_with(alt_sys) {
            continue;
        }
        if let Some(ref ca) = canon_alt {
            if canon.starts_with(ca) {
                continue;
            }
        }
        if seen.insert(canon.clone()) {
            out.push(canon);
        }
    }
    out
}

/// Unmounts all bind-mounts on the given candidate target paths (deduplicated & canonicalized).
pub fn unmount_targets(sys: &dyn SysRoot, candidates: &[PathBuf]) -> usize {
    let targets = deduplicate_real_sysfs_targets(sys, candidates);
    let mut total = 0;
    for t in targets {
        if let Ok(n) = sys.umount_all(&t) {
            total += n;
        }
    }
    total
}

/// Bind-mounts `backing_file` over each deduplicated, canonicalized real `/sys` target.
/// Never bind-mounts over `/dev/sweetclocker/sysfs`.
pub fn bind_lock_targets(
    sys: &dyn SysRoot,
    backing_file: &Path,
    candidates: &[PathBuf],
) -> io::Result<usize> {
    let targets = deduplicate_real_sysfs_targets(sys, candidates);
    let mut mounted = 0;
    for t in targets {
        sys.bind_mount(backing_file, &t)?;
        mounted += 1;
    }
    Ok(mounted)
}

/// Unmounts any active mount whose mount point is listed in `/proc/self/mountinfo`
/// and matches a SweetClocker-managed sysfs node or `/dev/sweetclocker/sysfs`.
pub fn unmount_all_sweetclocker_mounts(sys: &dyn SysRoot) -> usize {
    let mut count = 0;
    if let Ok(targets) = sys.mount_info_targets() {
        let mut unique: BTreeSet<PathBuf> = BTreeSet::new();
        for t in targets {
            let s = t.to_string_lossy();
            if s.contains("sweetclocker")
                || s.contains("/cpufreq/scaling_")
                || s.contains("/kgsl-3d0/")
                || s.contains("/devfreq/")
                || s.contains("powerhint.json")
            {
                unique.insert(t);
            }
        }
        for t in unique {
            if let Ok(n) = sys.umount_all(&t) {
                count += n;
            }
        }
    }
    count
}
