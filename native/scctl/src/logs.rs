use serde::{Deserialize, Serialize};
use std::io;
use std::path::PathBuf;

use crate::sysroot::SysRoot;

pub fn log_path(sys: &dyn SysRoot) -> PathBuf {
    sys.data_dir().join("sweetclocker.log")
}

pub fn log_msg(sys: &dyn SysRoot, msg: &str) {
    let ts = sys.now_formatted();
    let line = format!("[{}] {}", ts, msg);
    let _ = sys.append_line(&log_path(sys), &line, 0o666);
}

pub fn rotate_if_24h(sys: &dyn SysRoot, slow_check_iter: u64) {
    if slow_check_iter > 0 && slow_check_iter % 1440 == 0 {
        let _ = sys.remove_file(&log_path(sys));
        log_msg(
            sys,
            "service.sh: log file cleared automatically (24-hour retention policy)",
        );
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct LogsReadResult {
    pub path: String,
    pub total_lines: usize,
    pub lines: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct LogsInfoResult {
    pub path: String,
    pub exists: bool,
    pub size_bytes: u64,
    pub line_count: usize,
}

pub fn read_logs(sys: &dyn SysRoot, tail: Option<usize>) -> io::Result<LogsReadResult> {
    let p = log_path(sys);
    if !sys.exists(&p) {
        return Ok(LogsReadResult {
            path: p.to_string_lossy().to_string(),
            total_lines: 0,
            lines: Vec::new(),
        });
    }
    let content = sys.read_to_string(&p)?;
    let all: Vec<String> = content.lines().map(|s| s.to_string()).collect();
    let total_lines = all.len();
    let lines = match tail {
        Some(n) if n < total_lines => all[total_lines - n..].to_vec(),
        _ => all,
    };
    Ok(LogsReadResult {
        path: p.to_string_lossy().to_string(),
        total_lines,
        lines,
    })
}

pub fn clear_logs(sys: &dyn SysRoot) -> io::Result<()> {
    let p = log_path(sys);
    if sys.exists(&p) {
        sys.remove_file(&p)?;
    }
    Ok(())
}

pub fn info_logs(sys: &dyn SysRoot) -> LogsInfoResult {
    let p = log_path(sys);
    let exists = sys.exists(&p);
    let size_bytes = if exists { sys.file_len(&p).unwrap_or(0) } else { 0 };
    let line_count = if exists {
        sys.read_to_string(&p)
            .map(|c| c.lines().count())
            .unwrap_or(0)
    } else {
        0
    };
    LogsInfoResult {
        path: p.to_string_lossy().to_string(),
        exists,
        size_bytes,
        line_count,
    }
}
