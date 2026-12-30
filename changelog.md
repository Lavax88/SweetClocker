# SweetClocker Changelog

## v1.7.1 (versionCode 128)

**Bug Fixes & Improvements**
* **Smoother App Startup**: Fixed the brief glitch when opening SweetClocker where unstyled layout elements and icon names would flash on screen before everything finished loading.
* **Instant Theme Matching**: The app now matches your saved light or dark theme right away on launch, with a subtle loading spinner if startup takes a moment.
* **Faster Navigation Setup**: Bottom navigation tabs now finish setting up right as the screen opens instead of waiting for background checks.
* **Updated Libraries**: Updated internal components and build tools to their latest versions for better stability and compatibility.

## v1.7.0 (versionCode 127)

**New Features & Enhancements**
* **Material 3 Expressive WebUI Redesign**: Migrated the WebUI to Light-DOM Lit custom elements powered by `@m3e/web`, featuring unified app bar and bottom navigation bar, live finger-tracking tab swiping, segmented cards, Speed-Dial FABs, and dynamic Monet theming (`system_accent1_500`).
* **Native Rust Core (`scctl`)**: Replaced legacy shell scripts with a static `aarch64-unknown-linux-musl` Rust control-plane binary handling hardware init, VFS bind-mount locking, oneshot telemetry, drift-check daemonization, atomic config/defaults persistence, and system properties.
* **DeviceGateway & Test Suites**: Introduced the `DeviceGateway` (`KsuGateway` / `MemoryGateway`) and `SysRoot` abstractions with Vitest + happy-dom UI/unit tests (53 tests) and Rust fixture tests (7 tests).
* **PowerHAL Sanitization**: Dynamically sanitize `/vendor/etc/powerhint.json` when switching away from `walt` and restore stock hints when switching back.
* **Live Usage & Telemetry**: Added real-time CPU/GPU usage percentages aligned with governor info, and updated Credits with `matraic (@m3e/web)`.

**Bug Fixes & Stability Improvements**
* **Tuning Overlay `popstate` Bounce-Back**: Unified `popstate` handling in `OverlayCoordinator` so closing dialogs, bottom sheets, or pickers never kicks the user back to the Tuning Hub, while hardware Back closes the top overlay first.
* **Modal Layout & Navbar Shift**: Removed `.app-layout` `filter` blur and applied `overflow: clip` on `html, body` and `.app-layout` so bottom sheets and dialogs overlay in the Top Layer without shifting the UI or navigation bar.
* **System Props Virtual List & Buttons**: Moved the loading skeleton outside `#props-list-container` so `VirtualPropList` no longer destroys Lit `ChildPart` markers, restoring Add, Import, Export, Reset, and Edit sheet controls, and fixed double file-picker triggering.
* **GPU Acknowledgement Persistence**: Persisted the GPU "I know what I am doing" checkbox in `localStorage` so GPU controls stay unlocked across subview reopens.
* **Preferences Card Segmentation**: Added vertical spacing between Preferences cards and increased segmented item separation in Author & Credits.
* **ReSukiSU Telemetry Deadlock**: Switched to oneshot `scctl telemetry` polling instead of `ksu.spawn --stream` to prevent WebUI deadlocks on ReSukiSU.
* **Boot Governor Preservation**: Prevented `scctl` from VFS-locking `scaling_governor` on boot when no custom governor is configured.
* **Swipe Gestures & Tab State**: Fixed consecutive tab swipes and release jumps in `@m3e/web/gestures/pan`, and reset tuning subviews/app bar titles when switching tabs.
* **UI Polish & Icons**: Fixed mobile navbar overflow, full-width `m3e-form-field` inputs, snackbar positioning above the navbar, log viewer height, and updated the Logs FAB icon to `+`.

## v1.6.0 (versionCode 126)

**New Features & Enhancements**
* **System Properties Manager**: Integrated a full-featured runtime and early-boot system properties management (system.prop) subview in WebUI with instant search, category filtering, live inspection, and read-only (RO) indicators.
* **Virtualized Prop Rendering (120 FPS)**: Implemented high-performance virtual scrolling (VirtualPropList) capable of rendering all 1,500+ Android system properties with smooth scrolling and near-instant load times.
* **Material 3 Expressive Action Controls**: Replaced static action headers with an M3 Speed-Dial Floating Action Button (FAB) for adding, importing, exporting, and resetting properties.
* **Redesigned Bottom Sheets & Confirmation Dialogs**: Re-architected property edit, import diff, export, and reset dialogs following Material 3 Expressive standards with 44px minimum touch targets and balanced button hierarchy.
* **Dual-Mode Import & Export Engine**: Added support for exporting modified properties or full device dumps in standard .prop format, alongside an intelligent import diff engine with live/boot application controls.
* **Factory Defaults Tracking**: Recorded original firmware property states in persistent storage (.sweetclocker_prop_defaults) with safe reset capabilities and factory default preservation during reflashes.
* **Hot Install & Toolchain Upgrades**: Hardened installer against concurrent hot install race conditions and false SoC aborts, and upgraded toolchain to TypeScript 7.0.2 and Vite 8.3.8.

**Bug Fixes & Stability Improvements**
* **Virtual Keyboard Performance**: Removed full-screen backdrop-filter Gaussian blur passes from modal backdrops, restoring 120 FPS frame rates during Android soft keyboard (IME) animations.
* **Input Focus Outline**: Removed harsh 2px box-shadow outline rings and default focus-visible outlines on property input fields, replacing them with clean Material 3 border color transitions.
* **Floating Navbar Glass Blur**: Restored live frosted glass blur effects across floating navigation bar capsules.
* **Export Dialog Clean-Up**: Removed redundant Full

## v1.5.1 (versionCode 125)

**New Features & Enhancements**
* **Live Page Swipe ViewPager**: Introduced gesture-driven horizontal live swiping between all dashboard views (Dashboard, Tuning, Logs, Preferences) with real-time 1:1 finger tracking, velocity flick detection, and dual elastic rubber-band boundaries.
* **Module Hot Install (No Reboot Required)**: Added full support for hot module updates/installation without needing a device reboot on modern root managers (KernelSU, APatch, and Magisk).
* **Interactive Installation Volume Key Selector**: Added an interactive volume key prompt during ZIP flashing (`KEY_VOLUMEUP` to preserve existing user settings, `KEY_VOLUMEDOWN` to reset to factory defaults) with fallback timer.
* **Material 3 Expressive Morphing Icons**: Implemented hardware-accelerated outline-to-filled icon cross-fade and scale morphing (`0.48s cubic-bezier(0.2, 0, 0, 1)`) across active and unselected navigation tabs.
* **Refined Floating Navigation Transitions**: Synchronized floating nav capsule movement with ViewPager gestures, introduced hysteresis to eliminate micro-flutter during live dragging, and added gentle, slow fade-in animations for active tab labels.

**Bug Fixes & Stability Improvements**
* **Preferences Card Squashing**: Resolved CSS flexbox `flex-shrink` bug where settings cards were squashed on smaller viewports, restoring full natural scroll height and preventing content clipping.
* **Swipe Gesture Unblocking**: Removed restrictive exclusion filters so horizontal swiping initiates smoothly across controls without getting blocked.
* **Boundary Freeze Fix**: Fixed edge clipping and freeze bugs when dragging the floating navbar capsule to extreme screen edges.

## v1.5.0 (versionCode 124)

**New Features & Enhancements**
* **Dynamic TCP Congestion Control**: Dynamically discover and select kernel-supported TCP congestion algorithms (BBR, CUBIC, Reno, Westwood, BIC, etc.) with automatic default recording, runtime drift compensation, and one-click reset.
* **Interactive Boot Persistence Confirmation**: Replaced static apply-at-boot checkboxes with an interactive Material 3 dialog when applying tuning changes, allowing users to apply settings for the active session only or save them across reboots.
* **Modernized WebUI & Telemetry Engine**: Complete TypeScript and Vite migration with a deep declarative HardwareEngine, batch sampling daemon protocol (telemetry.sh), and smooth real-time metrics.
* **Fluid Floating Navigation Bar**: Introduced gesture-driven floating nav ("Jelly Bar") with boundary containment, spring-like elastic overscroll effects, and customizable navigation preferences.
* **Icon & Layout Redesign**: Re-architected CPU and GPU stroked chip icons, status-bar styled Wi-Fi network icon, official Material Symbols storage hard drive icon, and symmetric divider layout spacing.

**Bug Fixes & Stability Improvements**
* **Navigation & Layout**: Fixed text descender clipping and vertical centering in navigation pills, and decoupled viewport state to prevent layout squashing on various screen aspect ratios.
* **Storage Filtering**: Filtered out non-configurable virtual block devices (loop*, zram*) from I/O discovery.

## v1.4.0 (versionCode 123)
**New Features & Enhancements**

*   **Storage I/O Scheduler Management**
    *   Added dedicated **I/O Management** tuning subview in WebUI with storage category card.
    *   Implemented automatic discovery of physical storage block devices (`/sys/block/*`) and supported I/O schedulers.
    *   Added Master **Enable I/O Management** switch and **Apply at Boot** persistence controls with Material 3 switch styling.
    *   Integrated Material 3 bottom sheet picker dialogs for selecting per-device I/O schedulers.
    *   Initial factory schedulers recorded to `/data/local/tmp/.sweetclocker_io_defaults` on first read and preserved permanently.
    *   Added `Default` indicator badges inside dropdown triggers and picker popups.
    *   Added one-click reset to revert storage block devices to original system defaults.

*   **Module Lifecycle & Logging**
    *   Added state file cleanup in `customize.sh` on module updates or reflashes.
    *   Added automatic restoration of default I/O schedulers and file cleanup in `uninstall.sh`.
    *   Added timestamped logging for all I/O scheduler applications, drift checks, and reset operations in `/data/local/tmp/sweetclocker.log`.

*   **User Interface & Design**
    *   Updated `#icon-io` SVG vector geometry to solid-filled 24x24 architecture matching CPU & GPU icons.
    *   Filtered out non-configurable virtual block devices (`loop*`, `zram*`) from UI discovery.

## v1.3.0 (versionCode 122)

**New Features & Enhancements**

*   **User Interface (UI & WebUI)**
    *   Added an Author & Credits section.
    *   Added a Floating Action Button (FAB) for copying logs.
    *   Implemented a default browser link handler.
    *   Added a tuning categories hub.
    *   Added system font selection.
    *   Added navigation controls.

*   **System Tuning (CPU & GPU)**
    *   Set the default CPU governor to `schedutil` with VFS lock on install.
    *   Added GPU frequency tuning.
    *   Introduced an `sconfig` thermal override capability.
    *   Added a dashboard governor monitor.

**Bug Fixes & Stability Improvements**

*   **GPU Fixes**
    *   Prevented thermal throttling override.
    *   Locked power levels.
    *   Fixed reset stuck clock.

---

## v1.2.0 (versionCode 121)

**New Features & Enhancements**

*   **User Interface (WebUI & Design)**
    *   Added a Cluster Frequency Tuning section (`#page-tuning`) in WebUI with per-cluster min/max controls.
    *   Implemented custom M3 Tonal Bottom Sheet frequency picker dialogs with radio selection & M3 chip badges.
    *   Added Material 3 Floating Action Buttons (FABs) with checkmark apply and refresh reset icons.
    *   Added smooth double-rAF spring fly-in / fly-out entrance animation for FAB container.

*   **System Tuning (CPU Frequency)**
    *   Supported full hardware frequency scaling up to peak boost clocks (3.21 GHz Prime, 3.01 GHz Big, 2.02 GHz Little).
    *   Included `scaling_boost_frequencies` in sysfs discovery to unlock true overclock/boost steps (3.206 GHz).
    *   Updated Little core minimum frequency default to 365 MHz (364.8 MHz / 364800 kHz).

*   **Documentation & General**
    *   Updated module description to 'A barebones kernel manager module made with love'.
    *   Cleaned up `README.md` with concise feature list and benchmark sweet spot reference table.

**Bug Fixes & Stability Improvements**

*   **Scripts & Monitoring Compatibility**
    *   Locked scaling & `cpuinfo` max/min freq paths across policy & per-cpu nodes for third-party monitoring apps.
    *   Renamed MID to BIG.

---

## v1.2.0 (versionCode 120)

*   Added Cluster Frequency Tuning section (`#page-tuning`) in WebUI with per-cluster min/max controls.
*   Supported full hardware frequency scaling up to peak boost clocks (3.21 GHz Prime, 3.01 GHz Big, 2.02 GHz Little).
*   Included `scaling_boost_frequencies` in sysfs discovery to unlock true overclock/boost steps (3.206 GHz).
*   Implemented custom M3 Tonal Bottom Sheet frequency picker dialogs with radio selection & M3 chip badges.
*   Added Material 3 Floating Action Buttons (FABs) with checkmark apply and refresh reset icons.
*   Added smooth double-rAF spring fly-in / fly-out entrance animation for FAB container.
*   Updated Little core minimum frequency default to 365 MHz (364.8 MHz / 364800 kHz).
*   Updated module description to 'A barebones kernel manager module made with love'.

---

## v1.0.0 (versionCode 1)

*   Initial release.
*   Hardware-locked CPU sweet spot caps (1286 MHz / 1920 MHz / 2515 MHz).
*   Isolated sysfs monitoring to prevent namespace-based daemon overrides.
*   Real-time WebUI dashboard with CPU/GPU telemetry, logs, and Monet theme engine.
