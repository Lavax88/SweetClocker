# SweetClocker Domain & Architecture Glossary

Canonical vocabulary for SweetClocker's native Rust core (`scctl`), KernelSU/APatch/Magisk module lifecycle, and Material 3 Expressive WebUI.

---

## Core Architecture & Seams

### `scctl`
The static `aarch64-unknown-linux-musl` Rust CLI binary (`native/scctl/`) that serves as SweetClocker's single native control plane. It replaces legacy shell scripts for hardware initialization, VFS bind-mount locking, telemetry sampling (oneshot and NDJSON streaming), drift-check daemonization, atomic config/defaults persistence, and system property management.

### `DeviceGateway`
The TypeScript bridge abstraction in the WebUI (`src/bridge/`) that mediates all communication between the browser UI and the Android root environment (via KernelSU `exec`/`spawn` or mock fixtures during local development), invoking `scctl` subcommands and parsing their structured JSON / NDJSON output.

### `SysRoot`
The trait seam (`native/scctl/src/sysroot.rs`) abstracting all filesystem, sysfs, procfs, and mount-table operations.
- **`RealSysRoot`**: Interacts with the live Android `/sys`, `/proc`, `/dev/sweetclocker`, and `/data/local/tmp` paths, using `fs::canonicalize` and `mount(2)`/`umount2(2)` syscalls.
- **`FixtureSysRoot`**: Operates on isolated temporary directories and an in-memory mount table for deterministic `cargo test` execution on host platforms.

### `KernelModule`
The root module package (KernelSU Next / KernelSU Classic / APatch / Magisk) installed under `/data/adb/modules/sweetclocker` (or `SweetClocker`), comprising `post-fs-data.sh`, `service.sh`, `uninstall.sh`, `system.prop`, the `scctl` binary, and the compiled `webroot/` WebUI.

### `TuningHub`
The WebUI hardware-tuning subsystem (`src/telemetry/` and tuning screens) that aggregates CPU cluster policies, GPU devfreq/KGSL controls, block I/O schedulers, TCP congestion control, and system properties into a unified state model backed by `scctl`.

### `OverlayCoordinator`
The WebUI modal, bottom-sheet, and dialog coordinator (`src/ui/`) that manages Material 3 Expressive overlays (frequency/governor pickers, I/O & Net selectors, prop import/export sheets, confirmation dialogs) with consistent touch targets and focus/back-navigation handling.

---

## Hardware Control & Domain Concepts

### `SweetSpot`
The benchmark-derived efficiency frequency caps for Snapdragon 8s Gen 4 (**SM8735**, POCO F7 / Redmi Turbo 4) CPU clusters:
- **LITTLE** (`cpu0`–`cpu1`, `policy0`): `1286400` kHz (1286.4 MHz)
- **BIG** (`cpu2`–`cpu6`, `policy2` / `policy5`): `1920000` kHz (1920.0 MHz)
- **PRIME** (`cpu7`, `policy7`): `2515200` kHz (2515.2 MHz)

### `ForceBypass`
The override flag (`force_bypass: true` in `/data/local/tmp/sweetclocker.json`, migrated from legacy `/data/local/tmp/sweetclocker_force`) that allows CPU and GPU tuning to run on devices that fail the SM8735 SoC detection check (`check_is_sd8s_gen4`). Hardware-agnostic subsystems (I/O schedulers, TCP congestion control, and system properties) always run regardless of SoC or `ForceBypass`.

### `VfsLock`
SweetClocker's read-only (`chmod 444`) VFS bind-mount protection mechanism (`native/scctl/src/vfs_lock.rs`). After writing target frequencies or governors to real kernel sysfs nodes, `scctl` creates immutable backing files under `/dev/sweetclocker/` and bind-mounts them over the canonicalized `/sys/...` paths (never over `/dev/sweetclocker/sysfs`). This blocks thermal daemons and PowerHAL from silently overwriting user/SweetSpot settings while keeping monitoring apps accurate.

### `DriftCheck`
The periodic verification pass executed by the `scctl daemon` loop (fast-poll every 5s for 36 iterations, then slow-poll every 60s, with 24h log rotation). It reads the **un-mounted** real kernel values via `/dev/sweetclocker/sysfs` (or unmounted sysfs), distinguishes intentional thermal snaps (valid lower frequencies in `scaling_available_frequencies`) from unauthorized external overrides, and re-applies `VfsLock` + target values when drift is detected across CPU, GPU, I/O, or TCP congestion settings.
