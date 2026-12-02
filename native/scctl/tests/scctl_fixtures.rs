use scctl::cli::{execute_cli, Cli, Commands, PropsAction, ResetTarget};
use scctl::config::{
    check_is_sd8s_gen4, config_path, defaults_path, load_config, load_defaults, save_config,
    CpuPolicyConfig, GpuConfig, SweetClockerConfig,
};
use scctl::cpu::{apply_all_cpu, discover_policies};
use scctl::daemon::{run_daemon, run_drift_check};
use scctl::gpu::{apply_gpu_config, check_gpu_drift, reset_gpu_config};
use scctl::io::{apply_io_config, get_io_stats, reset_io_config};
use scctl::logs::{info_logs, log_msg, rotate_if_24h};
use scctl::net::{apply_net_config, get_net_stats, reset_net_config};
use scctl::props::{list_props, reset_prop, set_prop};
use scctl::sysroot::{parse_mountinfo_targets, FixtureSysRoot, SysRoot};
use scctl::vfs_lock::bind_lock_targets;
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::TempDir;

fn setup_cpu_policy_tree(base: &Path, pol_num: u32, cpus: &[u32], cur_max: u64, avail: &str) {
    let pol_dir = base.join(format!("devices/system/cpu/cpufreq/policy{}", pol_num));
    fs::create_dir_all(&pol_dir).unwrap();
    let related = cpus
        .iter()
        .map(|c| c.to_string())
        .collect::<Vec<_>>()
        .join(" ");
    fs::write(pol_dir.join("related_cpus"), format!("{}\n", related)).unwrap();
    fs::write(pol_dir.join("scaling_max_freq"), format!("{}\n", cur_max)).unwrap();
    fs::write(pol_dir.join("scaling_min_freq"), "364800\n").unwrap();
    fs::write(pol_dir.join("scaling_cur_freq"), format!("{}\n", cur_max)).unwrap();
    fs::write(pol_dir.join("scaling_governor"), "schedutil\n").unwrap();
    fs::write(
        pol_dir.join("scaling_available_governors"),
        "schedutil performance powersave\n",
    )
    .unwrap();
    fs::write(
        pol_dir.join("scaling_available_frequencies"),
        format!("{}\n", avail),
    )
    .unwrap();
    fs::write(pol_dir.join("cpuinfo_min_freq"), "364800\n").unwrap();
    fs::write(pol_dir.join("cpuinfo_max_freq"), format!("{}\n", cur_max)).unwrap();

    for &c in cpus {
        let cpu_dir = base.join(format!("devices/system/cpu/cpu{}", c));
        fs::create_dir_all(&cpu_dir).unwrap();
        let link = cpu_dir.join("cpufreq");
        if !link.exists() {
            #[cfg(windows)]
            {
                let link_win = link.to_string_lossy().replace('/', "\\");
                let pol_win = pol_dir.to_string_lossy().replace('/', "\\");
                let status = std::process::Command::new("cmd")
                    .args(["/C", "mklink", "/J", &link_win, &pol_win])
                    .output()
                    .unwrap();
                assert!(
                    status.status.success(),
                    "failed to create junction for cpu{}/cpufreq: {:?}",
                    c,
                    status
                );
            }
            #[cfg(unix)]
            {
                std::os::unix::fs::symlink(&pol_dir, &link).unwrap();
            }
        }
    }
}

fn setup_gpu_tree(base: &Path) {
    let df = base.join("class/devfreq/3d00000.qcom,kgsl-3d0");
    let kgsl = base.join("class/kgsl/kgsl-3d0");
    fs::create_dir_all(&df).unwrap();
    fs::create_dir_all(&kgsl).unwrap();

    fs::write(df.join("min_freq"), "264000000\n").unwrap();
    fs::write(df.join("max_freq"), "937000000\n").unwrap();
    fs::write(df.join("cur_freq"), "400000000\n").unwrap();
    fs::write(df.join("governor"), "msm-adreno-tz\n").unwrap();
    fs::write(
        df.join("available_governors"),
        "msm-adreno-tz performance powersave\n",
    )
    .unwrap();
    fs::write(
        df.join("available_frequencies"),
        "264000000 400000000 600000000 937000000 1050000000\n",
    )
    .unwrap();

    fs::write(kgsl.join("max_gpuclk"), "937000000\n").unwrap();
    fs::write(kgsl.join("gpuclk"), "400000000\n").unwrap();
    fs::write(kgsl.join("gpu_busy_percent"), "25\n").unwrap();
    fs::write(kgsl.join("gpu_model"), "Adreno830\n").unwrap();
    fs::write(kgsl.join("max_pwrlevel"), "0\n").unwrap();
    fs::write(kgsl.join("thermal_pwrlevel"), "0\n").unwrap();
    fs::write(kgsl.join("min_pwrlevel"), "4\n").unwrap();
    fs::write(kgsl.join("min_clock_mhz"), "264\n").unwrap();
    fs::write(kgsl.join("max_clock_mhz"), "937\n").unwrap();
}

#[test]
fn test_symlink_mount_deduplication_and_umount() {
    let tmp = TempDir::new().unwrap();
    let sys = FixtureSysRoot::new(tmp.path());

    // Set up real /sys and alt /dev/sweetclocker/sysfs
    setup_cpu_policy_tree(
        sys.sys_root(),
        0,
        &[0, 1],
        2_016_000,
        "364800 768000 1286400 2016000",
    );
    setup_cpu_policy_tree(
        sys.alt_sys_root(),
        0,
        &[0, 1],
        2_016_000,
        "364800 768000 1286400 2016000",
    );

    let mut cfg = SweetClockerConfig {
        version: 2,
        force_bypass: true,
        ..Default::default()
    };
    cfg.cpu.insert(
        "policy0".to_string(),
        scctl::config::CpuPolicyConfig {
            governor: Some("schedutil".to_string()),
            ..Default::default()
        },
    );

    let policies = discover_policies(&sys);
    assert_eq!(policies.len(), 1);
    assert_eq!(policies[0].label, "policy0");

    let applied = apply_all_cpu(&sys, &mut cfg);
    assert_eq!(applied, 1);

    // policy0, cpu0/cpufreq, and cpu1/cpufreq all canonicalize to the SAME file!
    // Therefore each of scaling_max_freq, scaling_min_freq, scaling_governor must have EXACTLY 1 mount.
    let canon_max = sys
        .canonicalize(&sys.sys_root().join("devices/system/cpu/cpufreq/policy0/scaling_max_freq"))
        .unwrap();
    let canon_min = sys
        .canonicalize(&sys.sys_root().join("devices/system/cpu/cpufreq/policy0/scaling_min_freq"))
        .unwrap();
    let canon_gov = sys
        .canonicalize(&sys.sys_root().join("devices/system/cpu/cpufreq/policy0/scaling_governor"))
        .unwrap();

    assert_eq!(sys.active_mounts_for(&canon_max), 1, "scaling_max_freq must not stack duplicate mounts");
    assert_eq!(sys.active_mounts_for(&canon_min), 1, "scaling_min_freq must not stack duplicate mounts");
    assert_eq!(sys.active_mounts_for(&canon_gov), 1, "scaling_governor must not stack duplicate mounts");

    // Re-applying must still result in exactly 1 mount (unmount-before-mount deduplication)
    let applied2 = apply_all_cpu(&sys, &mut cfg);
    assert_eq!(applied2, 1);
    assert_eq!(sys.active_mounts_for(&canon_max), 1);

    // Explicitly test mountinfo parser
    let sample_mountinfo = "101 50 0:21 / /sys/devices/system/cpu/cpufreq/policy0/scaling_max_freq rw,relatime - tmpfs tmpfs rw\n\
                            102 50 0:21 / /sys/devices/system/cpu/cpufreq/policy0/scaling\\040test rw - tmpfs tmpfs rw\n";
    let parsed = parse_mountinfo_targets(sample_mountinfo);
    assert_eq!(
        parsed,
        vec![
            PathBuf::from("/sys/devices/system/cpu/cpufreq/policy0/scaling_max_freq"),
            PathBuf::from("/sys/devices/system/cpu/cpufreq/policy0/scaling test"),
        ]
    );
}

#[test]
fn test_gpu_sysfs_isolation_and_drift_detection() {
    let tmp = TempDir::new().unwrap();
    let sys = FixtureSysRoot::new(tmp.path());

    // Need devices/system/cpu in alt_sys_root so effective_sysfs() picks alt_sys_root
    fs::create_dir_all(sys.alt_sys_root().join("devices/system/cpu")).unwrap();
    setup_gpu_tree(sys.sys_root());
    setup_gpu_tree(sys.alt_sys_root());

    // Explicit guard test: bind_lock_targets must NEVER bind-mount over alt_sys_root
    let backing = sys.dev_dir().join("test_backing");
    fs::write(&backing, "1050000000\n").unwrap();
    let alt_node = sys
        .alt_sys_root()
        .join("class/devfreq/3d00000.qcom,kgsl-3d0/max_freq");
    let count = bind_lock_targets(&sys, &backing, &[alt_node.clone()]).unwrap();
    assert_eq!(count, 0, "must filter out alt_sys_root targets");
    assert!(sys.bind_mount(&backing, &alt_node).is_err(), "direct bind_mount on alt_sys_root must fail");

    let mut cfg = SweetClockerConfig {
        version: 2,
        force_bypass: true,
        gpu: GpuConfig {
            min_freq: Some(400),
            max_freq: Some(1050),
            governor: Some("performance".to_string()),
        },
        ..Default::default()
    };

    assert!(apply_gpu_config(&sys, &mut cfg));

    // Verify real /sys is bind-mounted, while alt_sys_root has 0 mounts
    let real_max = sys
        .sys_root()
        .join("class/devfreq/3d00000.qcom,kgsl-3d0/max_freq");
    assert_eq!(sys.active_mounts_for(&real_max), 1);
    assert_eq!(sys.active_mounts_for(&alt_node), 0);

    // Simulate PowerHAL overwriting the underlying kernel node in alt_sys_root
    fs::write(&alt_node, "937000000\n").unwrap();
    let drift = check_gpu_drift(&sys, &mut cfg);
    assert_eq!(drift, 1, "drift check via isolated alt_sys_root must detect kernel overwrite");
    assert_eq!(
        fs::read_to_string(&alt_node).unwrap().trim(),
        "1050000000",
        "drift check must re-apply custom GPU max_freq"
    );

    // Reset GPU restores defaults and clears mounts
    reset_gpu_config(&sys, &mut cfg);
    assert_eq!(sys.active_mounts_for(&real_max), 0);
    assert!(cfg.gpu.max_freq.is_none());
    assert_eq!(
        fs::read_to_string(&alt_node).unwrap().trim(),
        "937000000"
    );
}

#[test]
fn test_scoped_resets_and_soc_decoupling() {
    let tmp = TempDir::new().unwrap();
    let sys = FixtureSysRoot::new(tmp.path());

    // Non-SM8735 device (no force_bypass)
    sys.set_command_handler(Box::new(|prog, args| {
        if prog == "getprop" && args == ["ro.soc.model"] {
            return Ok((0, "SM8650\n".to_string(), String::new()));
        }
        Ok((0, String::new(), String::new()))
    }));

    // Setup I/O & Net fixtures
    let blk_sda = sys.sys_root().join("block/sda/queue");
    fs::create_dir_all(&blk_sda).unwrap();
    fs::write(blk_sda.join("scheduler"), "[mq-deadline] kyber none\n").unwrap();

    let net_dir = sys.proc_root().join("sys/net/ipv4");
    fs::create_dir_all(&net_dir).unwrap();
    fs::write(net_dir.join("tcp_congestion_control"), "cubic\n").unwrap();
    fs::write(
        net_dir.join("tcp_available_congestion_control"),
        "cubic reno bbr\n",
    )
    .unwrap();

    let mut cfg = SweetClockerConfig::default();
    let soc = check_is_sd8s_gen4(&sys, &cfg);
    assert!(!soc.supported);

    // I/O and Net must work even when SoC is not SM8735
    cfg.io.enabled = true;
    cfg.io.schedulers.insert("sda".to_string(), "kyber".to_string());
    assert_eq!(apply_io_config(&sys, &cfg), 1);
    let io_stats = get_io_stats(&sys, &cfg);
    assert_eq!(io_stats.devices[0].default_scheduler.as_deref(), Some("mq-deadline"));

    cfg.net.enabled = true;
    cfg.net.tcp_congestion_control = Some("bbr".to_string());
    assert!(apply_net_config(&sys, &cfg));
    let net_stats = get_net_stats(&sys, &cfg);
    assert_eq!(net_stats.default_congestion_control.as_deref(), Some("cubic"));

    // Scoped reset IO does not touch Net
    reset_io_config(&sys, &mut cfg);
    assert!(!cfg.io.enabled);
    assert!(cfg.net.enabled);
    assert_eq!(
        fs::read_to_string(net_dir.join("tcp_congestion_control")).unwrap().trim(),
        "bbr"
    );

    // Scoped reset Net
    reset_net_config(&sys, &mut cfg);
    assert!(!cfg.net.enabled);
    assert_eq!(
        fs::read_to_string(net_dir.join("tcp_congestion_control")).unwrap().trim(),
        "cubic"
    );

    // Test CLI reset sweetclock with force_bypass
    setup_cpu_policy_tree(
        sys.sys_root(),
        0,
        &[0, 1],
        2_016_000,
        "364800 768000 1286400 2016000",
    );
    setup_gpu_tree(sys.sys_root());
    cfg.force_bypass = true;
    cfg.cpu.insert(
        "policy0".to_string(),
        CpuPolicyConfig {
            min_freq: Some(768_000),
            max_freq: Some(2_016_000),
            governor: Some("performance".to_string()),
        },
    );
    cfg.gpu.max_freq = Some(1050);
    save_config(&sys, &cfg).unwrap();

    let rc = execute_cli(
        &sys,
        Cli {
            command: Commands::Reset {
                target: ResetTarget::Sweetclock,
            },
        },
    )
    .unwrap();
    assert_eq!(rc, 0);
    let reloaded = load_config(&sys).unwrap();
    assert!(reloaded.cpu.is_empty());
    assert!(reloaded.gpu.max_freq.is_none());
    assert_eq!(
        reloaded.runtime_state.get("policy0").map(String::as_str),
        Some("1286400")
    );
}

#[test]
fn test_legacy_v1_6_0_migration_one_shot() {
    let tmp = TempDir::new().unwrap();
    let sys = FixtureSysRoot::new(tmp.path());
    let data = sys.data_dir();

    fs::write(data.join("sweetclocker_force"), "").unwrap();
    fs::write(data.join(".sweetclocker_state"), "policy0=1286400\ngpu_max=937000000\n").unwrap();
    fs::write(
        data.join(".sweetclocker_custom"),
        "policy0_max=1500000\npolicy0_min=500000\npolicy0_gov=performance\ngpu_max=1050\ngpu_min=400\ngpu_gov=msm-adreno-tz\n",
    )
    .unwrap();
    fs::write(data.join(".sweetclocker_io_defaults"), "sda=mq-deadline\n").unwrap();
    fs::write(
        data.join(".sweetclocker_io_custom"),
        "io_enabled=1\nio_apply_boot=1\nsda=kyber\n",
    )
    .unwrap();
    fs::write(
        data.join(".sweetclocker_net_defaults"),
        "tcp_congestion_control=cubic\n",
    )
    .unwrap();
    fs::write(
        data.join(".sweetclocker_net_custom"),
        "net_enabled=1\nnet_apply_boot=1\ntcp_congestion_control=bbr\n",
    )
    .unwrap();
    fs::write(
        data.join(".sweetclocker_props_defaults"),
        "[ro.test.prop]: [orig]\n",
    )
    .unwrap();
    fs::write(
        data.join(".sweetclocker_props_custom"),
        "ro.test.prop=custom\n",
    )
    .unwrap();

    let cfg = load_config(&sys).unwrap();
    let defs = load_defaults(&sys).unwrap();

    assert!(cfg.force_bypass);
    assert_eq!(cfg.cpu["policy0"].max_freq, Some(1_500_000));
    assert_eq!(cfg.cpu["policy0"].min_freq, Some(500_000));
    assert_eq!(cfg.cpu["policy0"].governor.as_deref(), Some("performance"));
    assert_eq!(cfg.gpu.max_freq, Some(1050));
    assert_eq!(cfg.gpu.min_freq, Some(400));
    assert!(cfg.io.enabled && cfg.io.apply_boot);
    assert_eq!(cfg.io.schedulers.get("sda").map(String::as_str), Some("kyber"));
    assert!(cfg.net.enabled && cfg.net.apply_boot);
    assert_eq!(cfg.net.tcp_congestion_control.as_deref(), Some("bbr"));
    assert_eq!(cfg.props.custom.get("ro.test.prop").map(String::as_str), Some("custom"));
    assert_eq!(cfg.runtime_state.get("policy0").map(String::as_str), Some("1286400"));

    assert_eq!(defs.io.get("sda").map(String::as_str), Some("mq-deadline"));
    assert_eq!(defs.net.get("tcp_congestion_control").map(String::as_str), Some("cubic"));
    assert_eq!(defs.props.get("ro.test.prop").map(String::as_str), Some("orig"));

    // Legacy files removed, JSON files created
    assert!(sys.exists(&config_path(&sys)));
    assert!(sys.exists(&defaults_path(&sys)));
    assert!(!sys.exists(&data.join(".sweetclocker_custom")));
    assert!(!sys.exists(&data.join("sweetclocker_force")));
}

#[test]
fn test_props_safe_command_args_and_daemon_lifecycle() {
    let tmp = TempDir::new().unwrap();
    let sys = FixtureSysRoot::new(tmp.path());

    sys.set_command_handler(Box::new(|prog, args| {
        if prog == "getprop" && args.is_empty() {
            return Ok((0, "[ro.boot.mode]: [normal]\n".to_string(), String::new()));
        }
        if prog == "getprop" && args == ["sys.boot_completed"] {
            return Ok((0, "1\n".to_string(), String::new()));
        }
        Ok((0, String::new(), String::new()))
    }));

    set_prop(&sys, "persist.sweet.test", "hello; rm -rf /", true).unwrap();
    let log = sys.command_log.lock().unwrap().clone();
    assert!(log.iter().any(|(p, a)| {
        p == "resetprop" && a == &vec!["-n", "persist.sweet.test", "hello; rm -rf /"]
    }));

    // Module boot prop file written
    let sys_prop = sys.module_dir().join("system.prop");
    assert!(fs::read_to_string(&sys_prop)
        .unwrap()
        .contains("persist.sweet.test=hello; rm -rf /"));

    let listed = list_props(&sys).unwrap();
    assert!(listed.props.iter().any(|p| p.key == "persist.sweet.test"));

    reset_prop(&sys, "persist.sweet.test").unwrap();
    let res = execute_cli(
        &sys,
        Cli {
            command: Commands::Props {
                action: PropsAction::Export,
            },
        },
    )
    .unwrap();
    assert_eq!(res, 0);

    // Test 24h log rotation
    log_msg(&sys, "entry 1");
    assert!(info_logs(&sys).line_count >= 1);
    rotate_if_24h(&sys, 1440);
    assert_eq!(info_logs(&sys).line_count, 1);

    // Test daemon exits cleanly when disable marker exists
    fs::write(sys.module_dir().join("disable"), "").unwrap();
    run_daemon(&sys, Some(1));
    assert!(!sys.exists(&sys.pid_file()));

    // Test check_all via run_drift_check
    let summary = run_drift_check(&sys, false, 1);
    assert_eq!(summary.total_drift, 0);
}
