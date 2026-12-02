use std::collections::BTreeSet;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Abstraction over filesystem, sysfs, procfs, mount table, and subprocesses.
/// Allows deterministic testing via `FixtureSysRoot` without touching host `/sys` or `/proc`.
pub trait SysRoot: Send + Sync {
    fn sys_root(&self) -> &Path;
    fn alt_sys_root(&self) -> &Path;
    fn proc_root(&self) -> &Path;
    fn dev_dir(&self) -> &Path;
    fn data_dir(&self) -> &Path;
    fn module_dir(&self) -> &Path;
    fn pid_file(&self) -> PathBuf;

    /// Returns `/dev/sweetclocker/sysfs` (or fixture equivalent) if available/mounted,
    /// otherwise falls back to `sys_root()`.
    fn effective_sysfs(&self) -> PathBuf;

    fn read_to_string(&self, path: &Path) -> io::Result<String>;
    fn write_string(&self, path: &Path, content: &str) -> io::Result<()>;
    fn write_readonly_file(&self, path: &Path, content: &str) -> io::Result<()>;
    fn append_line(&self, path: &Path, line: &str, mode: u32) -> io::Result<()>;

    fn exists(&self, path: &Path) -> bool;
    fn is_dir(&self, path: &Path) -> bool;
    fn is_file(&self, path: &Path) -> bool;
    fn canonicalize(&self, path: &Path) -> io::Result<PathBuf>;
    fn read_dir(&self, path: &Path) -> io::Result<Vec<PathBuf>>;
    fn create_dir_all(&self, path: &Path) -> io::Result<()>;
    fn remove_file(&self, path: &Path) -> io::Result<()>;
    fn remove_dir_all(&self, path: &Path) -> io::Result<()>;
    fn file_len(&self, path: &Path) -> io::Result<u64>;

    /// Returns all active mount points from `/proc/self/mountinfo` (or fixture mount table).
    fn mount_info_targets(&self) -> io::Result<Vec<PathBuf>>;

    /// Bind-mounts `source` onto canonicalized `target`, deduplicating existing mounts.
    /// NEVER bind-mounts over `alt_sys_root()` (`/dev/sweetclocker/sysfs`).
    fn bind_mount(&self, source: &Path, target: &Path) -> io::Result<()>;

    /// Unmounts `target` in a loop while `/proc/self/mountinfo` still lists it.
    /// Returns the number of unmount operations performed.
    fn umount_all(&self, target: &Path) -> io::Result<usize>;

    /// Atomically writes `content` to `path` under an exclusive `flock(2)` on a sidecar `.lock` file.
    fn flock_write_atomic(&self, path: &Path, content: &str) -> io::Result<()>;

    /// Executes an external command safely via `Command::args` (never `sh -c`).
    fn run_command(&self, program: &str, args: &[&str]) -> io::Result<(i32, String, String)>;

    fn now_unix_secs(&self) -> u64;
    fn now_formatted(&self) -> String;
    fn sleep_ms(&self, ms: u64);
    fn is_process_running(&self, name_substr: &str) -> bool;
    fn parent_pid(&self) -> u32;
    fn pid_alive(&self, pid: u32) -> bool;
}

/// Parse `/proc/self/mountinfo` content and return the list of mount points (column 5).
pub fn parse_mountinfo_targets(content: &str) -> Vec<PathBuf> {
    let mut targets = Vec::new();
    for line in content.lines() {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() >= 5 {
            let unescaped = unescape_mount_field(fields[4]);
            targets.push(PathBuf::from(unescaped));
        }
    }
    targets
}

fn unescape_mount_field(s: &str) -> String {
    s.replace("\\040", " ")
        .replace("\\011", "\t")
        .replace("\\012", "\n")
        .replace("\\134", "\\")
}

/// Formats a Unix timestamp (seconds) as `YYYY-MM-DD HH:MM:SS` in UTC.
pub fn format_unix_timestamp(secs: u64) -> String {
    let days = (secs / 86400) as i64;
    let rem = secs % 86400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;

    // Howard Hinnant's civil-from-days algorithm
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };

    format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}", year, m, d, hour, min, sec)
}

/// Live Android/Linux `SysRoot` implementation.
pub struct RealSysRoot {
    sys: PathBuf,
    alt_sys: PathBuf,
    proc: PathBuf,
    dev: PathBuf,
    data: PathBuf,
    module: PathBuf,
}

impl Default for RealSysRoot {
    fn default() -> Self {
        Self::new()
    }
}

impl RealSysRoot {
    pub fn new() -> Self {
        let mod_dir = if Path::new("/data/adb/modules/SweetClocker").is_dir() {
            PathBuf::from("/data/adb/modules/SweetClocker")
        } else {
            PathBuf::from("/data/adb/modules/sweetclocker")
        };
        Self {
            sys: PathBuf::from("/sys"),
            alt_sys: PathBuf::from("/dev/sweetclocker/sysfs"),
            proc: PathBuf::from("/proc"),
            dev: PathBuf::from("/dev/sweetclocker"),
            data: PathBuf::from("/data/local/tmp"),
            module: mod_dir,
        }
    }

    fn is_under_alt_sys(&self, path: &Path) -> bool {
        if path.starts_with(&self.alt_sys) {
            return true;
        }
        if let Ok(canon_alt) = fs::canonicalize(&self.alt_sys) {
            if path.starts_with(&canon_alt) {
                return true;
            }
        }
        false
    }
}

impl SysRoot for RealSysRoot {
    fn sys_root(&self) -> &Path {
        &self.sys
    }

    fn alt_sys_root(&self) -> &Path {
        &self.alt_sys
    }

    fn proc_root(&self) -> &Path {
        &self.proc
    }

    fn dev_dir(&self) -> &Path {
        &self.dev
    }

    fn data_dir(&self) -> &Path {
        &self.data
    }

    fn module_dir(&self) -> &Path {
        &self.module
    }

    fn pid_file(&self) -> PathBuf {
        PathBuf::from("/dev/.sweetclocker_service.pid")
    }

    fn effective_sysfs(&self) -> PathBuf {
        let probe = self.alt_sys.join("devices/system/cpu");
        if probe.is_dir() {
            return self.alt_sys.clone();
        }
        #[cfg(target_os = "linux")]
        {
            let _ = fs::create_dir_all(&self.alt_sys);
            use std::ffi::CString;
            if let (Ok(src), Ok(tgt), Ok(fstype)) = (
                CString::new("sysfs"),
                CString::new(self.alt_sys.to_string_lossy().as_bytes()),
                CString::new("sysfs"),
            ) {
                let rc = unsafe {
                    libc::mount(
                        src.as_ptr(),
                        tgt.as_ptr(),
                        fstype.as_ptr(),
                        0,
                        std::ptr::null(),
                    )
                };
                if rc == 0 && probe.is_dir() {
                    return self.alt_sys.clone();
                }
            }
        }
        self.sys.clone()
    }

    fn read_to_string(&self, path: &Path) -> io::Result<String> {
        fs::read_to_string(path)
    }

    fn write_string(&self, path: &Path, content: &str) -> io::Result<()> {
        fs::write(path, content)
    }

    fn write_readonly_file(&self, path: &Path, content: &str) -> io::Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if path.exists() {
                let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o644));
            }
            fs::write(path, content)?;
            fs::set_permissions(path, fs::Permissions::from_mode(0o444))?;
            Ok(())
        }
        #[cfg(not(unix))]
        {
            fs::write(path, content)
        }
    }

    fn append_line(&self, path: &Path, line: &str, mode: u32) -> io::Result<()> {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let existed = path.exists();
        let mut f = OpenOptions::new().create(true).append(true).open(path)?;
        writeln!(f, "{}", line)?;
        #[cfg(unix)]
        if !existed {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(mode));
        }
        #[cfg(not(unix))]
        let _ = (existed, mode);
        Ok(())
    }

    fn exists(&self, path: &Path) -> bool {
        path.exists()
    }

    fn is_dir(&self, path: &Path) -> bool {
        path.is_dir()
    }

    fn is_file(&self, path: &Path) -> bool {
        path.is_file()
    }

    fn canonicalize(&self, path: &Path) -> io::Result<PathBuf> {
        fs::canonicalize(path)
    }

    fn read_dir(&self, path: &Path) -> io::Result<Vec<PathBuf>> {
        let mut out = Vec::new();
        for entry in fs::read_dir(path)? {
            if let Ok(e) = entry {
                out.push(e.path());
            }
        }
        out.sort();
        Ok(out)
    }

    fn create_dir_all(&self, path: &Path) -> io::Result<()> {
        fs::create_dir_all(path)
    }

    fn remove_file(&self, path: &Path) -> io::Result<()> {
        fs::remove_file(path)
    }

    fn remove_dir_all(&self, path: &Path) -> io::Result<()> {
        fs::remove_dir_all(path)
    }

    fn file_len(&self, path: &Path) -> io::Result<u64> {
        Ok(fs::metadata(path)?.len())
    }

    fn mount_info_targets(&self) -> io::Result<Vec<PathBuf>> {
        let content = fs::read_to_string(self.proc.join("self/mountinfo"))?;
        Ok(parse_mountinfo_targets(&content))
    }

    fn bind_mount(&self, source: &Path, target: &Path) -> io::Result<()> {
        let canonical_target = fs::canonicalize(target)?;
        if self.is_under_alt_sys(&canonical_target) || self.is_under_alt_sys(target) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!(
                    "refusing to bind-mount over isolated alt_sys_root: {}",
                    canonical_target.display()
                ),
            ));
        }

        let _ = self.umount_all(&canonical_target);

        #[cfg(target_os = "linux")]
        {
            use std::ffi::CString;
            let c_src = CString::new(source.to_string_lossy().as_bytes())
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
            let c_tgt = CString::new(canonical_target.to_string_lossy().as_bytes())
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
            let rc = unsafe {
                libc::mount(
                    c_src.as_ptr(),
                    c_tgt.as_ptr(),
                    std::ptr::null(),
                    libc::MS_BIND,
                    std::ptr::null(),
                )
            };
            if rc != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = source;
            Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "bind_mount requires Linux",
            ))
        }
    }

    fn umount_all(&self, target: &Path) -> io::Result<usize> {
        let canonical_target = fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
        #[allow(unused_mut)]
        let mut count = 0usize;
        #[cfg(target_os = "linux")]
        {
            use std::ffi::CString;
            for _ in 0..32 {
                let mounts = self.mount_info_targets().unwrap_or_default();
                if !mounts.iter().any(|m| m == &canonical_target) {
                    break;
                }
                let c_tgt = CString::new(canonical_target.to_string_lossy().as_bytes())
                    .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
                let rc = unsafe { libc::umount2(c_tgt.as_ptr(), 0) };
                if rc != 0 {
                    let rc_detach = unsafe { libc::umount2(c_tgt.as_ptr(), libc::MNT_DETACH) };
                    if rc_detach != 0 {
                        return Err(io::Error::last_os_error());
                    }
                }
                count += 1;
            }
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = &canonical_target;
        }
        Ok(count)
    }

    fn flock_write_atomic(&self, path: &Path, content: &str) -> io::Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let lock_path = PathBuf::from(format!("{}.lock", path.display()));
        let lock_file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .open(&lock_path)?;

        #[cfg(unix)]
        {
            use std::os::unix::io::AsRawFd;
            let fd = lock_file.as_raw_fd();
            let rc = unsafe { libc::flock(fd, libc::LOCK_EX) };
            if rc != 0 {
                return Err(io::Error::last_os_error());
            }
        }

        let tmp_path = PathBuf::from(format!("{}.tmp.{}", path.display(), std::process::id()));
        {
            let mut f = File::create(&tmp_path)?;
            f.write_all(content.as_bytes())?;
            f.sync_all()?;
        }
        fs::rename(&tmp_path, path)?;

        #[cfg(unix)]
        {
            use std::os::unix::io::AsRawFd;
            let fd = lock_file.as_raw_fd();
            unsafe { libc::flock(fd, libc::LOCK_UN) };
        }
        drop(lock_file);
        Ok(())
    }

    fn run_command(&self, program: &str, args: &[&str]) -> io::Result<(i32, String, String)> {
        let out = Command::new(program).args(args).output()?;
        let code = out.status.code().unwrap_or(-1);
        let stdout = String::from_utf8_lossy(&out.stdout).to_string();
        let stderr = String::from_utf8_lossy(&out.stderr).to_string();
        Ok((code, stdout, stderr))
    }

    fn now_unix_secs(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    }

    fn now_formatted(&self) -> String {
        format_unix_timestamp(self.now_unix_secs())
    }

    fn sleep_ms(&self, ms: u64) {
        std::thread::sleep(Duration::from_millis(ms));
    }

    fn is_process_running(&self, name_substr: &str) -> bool {
        if let Ok((code, stdout, _)) = self.run_command("pgrep", &["-f", name_substr]) {
            if code == 0 && !stdout.trim().is_empty() {
                return true;
            }
        }
        false
    }

    fn parent_pid(&self) -> u32 {
        #[cfg(unix)]
        {
            unsafe { libc::getppid() as u32 }
        }
        #[cfg(not(unix))]
        {
            0
        }
    }

    fn pid_alive(&self, pid: u32) -> bool {
        #[cfg(unix)]
        {
            if pid <= 1 {
                return false;
            }
            unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
        }
        #[cfg(not(unix))]
        {
            let _ = pid;
            true
        }
    }
}

pub type MockCmdFn = Box<dyn Fn(&str, &[&str]) -> io::Result<(i32, String, String)> + Send + Sync>;

/// In-memory + temp-dir `SysRoot` for deterministic unit and integration tests.
pub struct FixtureSysRoot {
    pub root: PathBuf,
    sys: PathBuf,
    alt_sys: PathBuf,
    proc: PathBuf,
    dev: PathBuf,
    data: PathBuf,
    module: PathBuf,
    /// Tracks active bind mounts as `(source, canonical_target)` stacked in mount order.
    pub mounts: Arc<Mutex<Vec<(PathBuf, PathBuf)>>>,
    pub bind_mount_calls: Arc<Mutex<Vec<(PathBuf, PathBuf)>>>,
    pub command_log: Arc<Mutex<Vec<(String, Vec<String>)>>>,
    cmd_handler: Arc<Mutex<Option<MockCmdFn>>>,
    pub clock_secs: Arc<Mutex<u64>>,
}

impl FixtureSysRoot {
    pub fn new(root: &Path) -> Self {
        let sys = root.join("sys");
        let alt_sys = root.join("dev/sweetclocker/sysfs");
        let proc = root.join("proc");
        let dev = root.join("dev/sweetclocker");
        let data = root.join("data/local/tmp");
        let module = root.join("data/adb/modules/sweetclocker");
        for d in [&sys, &proc, &dev, &data, &module] {
            let _ = fs::create_dir_all(d);
        }
        Self {
            root: root.to_path_buf(),
            sys,
            alt_sys,
            proc,
            dev,
            data,
            module,
            mounts: Arc::new(Mutex::new(Vec::new())),
            bind_mount_calls: Arc::new(Mutex::new(Vec::new())),
            command_log: Arc::new(Mutex::new(Vec::new())),
            cmd_handler: Arc::new(Mutex::new(None)),
            clock_secs: Arc::new(Mutex::new(1_700_000_000)),
        }
    }

    pub fn set_command_handler(&self, handler: MockCmdFn) {
        *self.cmd_handler.lock().unwrap() = Some(handler);
    }

    pub fn active_mounts_for(&self, target: &Path) -> usize {
        let canon = fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
        self.mounts
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, t)| t == &canon)
            .count()
    }

    pub fn all_mounted_targets(&self) -> BTreeSet<PathBuf> {
        self.mounts
            .lock()
            .unwrap()
            .iter()
            .map(|(_, t)| t.clone())
            .collect()
    }

    fn is_under_alt_sys(&self, path: &Path) -> bool {
        if path.starts_with(&self.alt_sys) {
            return true;
        }
        if let Ok(canon_alt) = fs::canonicalize(&self.alt_sys) {
            if path.starts_with(&canon_alt) {
                return true;
            }
        }
        false
    }
}

impl SysRoot for FixtureSysRoot {
    fn sys_root(&self) -> &Path {
        &self.sys
    }

    fn alt_sys_root(&self) -> &Path {
        &self.alt_sys
    }

    fn proc_root(&self) -> &Path {
        &self.proc
    }

    fn dev_dir(&self) -> &Path {
        &self.dev
    }

    fn data_dir(&self) -> &Path {
        &self.data
    }

    fn module_dir(&self) -> &Path {
        &self.module
    }

    fn pid_file(&self) -> PathBuf {
        self.root.join("dev/.sweetclocker_service.pid")
    }

    fn effective_sysfs(&self) -> PathBuf {
        if self.alt_sys.join("devices/system/cpu").is_dir() {
            self.alt_sys.clone()
        } else {
            self.sys.clone()
        }
    }

    fn read_to_string(&self, path: &Path) -> io::Result<String> {
        // If a bind-mount is active on the canonicalized target, read from the top-most mount source
        if let Ok(canon) = fs::canonicalize(path) {
            let mounts = self.mounts.lock().unwrap();
            if let Some((src, _)) = mounts.iter().rev().find(|(_, t)| t == &canon) {
                return fs::read_to_string(src);
            }
        }
        fs::read_to_string(path)
    }

    fn write_string(&self, path: &Path, content: &str) -> io::Result<()> {
        if let Ok(canon) = fs::canonicalize(path) {
            let mounts = self.mounts.lock().unwrap();
            if mounts.iter().any(|(_, t)| t == &canon) {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    format!("target {} is read-only bind-mounted", canon.display()),
                ));
            }
        }
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(path, content)
    }

    fn write_readonly_file(&self, path: &Path, content: &str) -> io::Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if path.exists() {
                let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o644));
            }
            fs::write(path, content)?;
            fs::set_permissions(path, fs::Permissions::from_mode(0o444))?;
            Ok(())
        }
        #[cfg(not(unix))]
        {
            fs::write(path, content)
        }
    }

    fn append_line(&self, path: &Path, line: &str, _mode: u32) -> io::Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut f = OpenOptions::new().create(true).append(true).open(path)?;
        writeln!(f, "{}", line)
    }

    fn exists(&self, path: &Path) -> bool {
        path.exists()
    }

    fn is_dir(&self, path: &Path) -> bool {
        path.is_dir()
    }

    fn is_file(&self, path: &Path) -> bool {
        path.is_file()
    }

    fn canonicalize(&self, path: &Path) -> io::Result<PathBuf> {
        fs::canonicalize(path)
    }

    fn read_dir(&self, path: &Path) -> io::Result<Vec<PathBuf>> {
        let mut out = Vec::new();
        for entry in fs::read_dir(path)? {
            if let Ok(e) = entry {
                out.push(e.path());
            }
        }
        out.sort();
        Ok(out)
    }

    fn create_dir_all(&self, path: &Path) -> io::Result<()> {
        fs::create_dir_all(path)
    }

    fn remove_file(&self, path: &Path) -> io::Result<()> {
        fs::remove_file(path)
    }

    fn remove_dir_all(&self, path: &Path) -> io::Result<()> {
        fs::remove_dir_all(path)
    }

    fn file_len(&self, path: &Path) -> io::Result<u64> {
        Ok(fs::metadata(path)?.len())
    }

    fn mount_info_targets(&self) -> io::Result<Vec<PathBuf>> {
        let mounts = self.mounts.lock().unwrap();
        Ok(mounts.iter().map(|(_, t)| t.clone()).collect())
    }

    fn bind_mount(&self, source: &Path, target: &Path) -> io::Result<()> {
        let canonical_target = fs::canonicalize(target)?;
        if self.is_under_alt_sys(&canonical_target) || self.is_under_alt_sys(target) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!(
                    "refusing to bind-mount over isolated alt_sys_root: {}",
                    canonical_target.display()
                ),
            ));
        }
        let _ = self.umount_all(&canonical_target);
        self.bind_mount_calls
            .lock()
            .unwrap()
            .push((source.to_path_buf(), canonical_target.clone()));
        self.mounts
            .lock()
            .unwrap()
            .push((source.to_path_buf(), canonical_target));
        Ok(())
    }

    fn umount_all(&self, target: &Path) -> io::Result<usize> {
        let canonical_target = fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
        let mut mounts = self.mounts.lock().unwrap();
        let before = mounts.len();
        mounts.retain(|(_, t)| t != &canonical_target);
        Ok(before - mounts.len())
    }

    fn flock_write_atomic(&self, path: &Path, content: &str) -> io::Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let tmp_path = PathBuf::from(format!("{}.tmp.{}", path.display(), std::process::id()));
        fs::write(&tmp_path, content)?;
        fs::rename(&tmp_path, path)?;
        Ok(())
    }

    fn run_command(&self, program: &str, args: &[&str]) -> io::Result<(i32, String, String)> {
        self.command_log.lock().unwrap().push((
            program.to_string(),
            args.iter().map(|s| s.to_string()).collect(),
        ));
        if let Some(handler) = self.cmd_handler.lock().unwrap().as_ref() {
            return handler(program, args);
        }
        Ok((0, String::new(), String::new()))
    }

    fn now_unix_secs(&self) -> u64 {
        *self.clock_secs.lock().unwrap()
    }

    fn now_formatted(&self) -> String {
        format_unix_timestamp(self.now_unix_secs())
    }

    fn sleep_ms(&self, _ms: u64) {}

    fn is_process_running(&self, _name_substr: &str) -> bool {
        false
    }

    fn parent_pid(&self) -> u32 {
        1000
    }

    fn pid_alive(&self, _pid: u32) -> bool {
        true
    }
}
