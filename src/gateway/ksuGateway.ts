import type {
  DeviceGateway,
  DeviceMetadata,
  IoApplyPayload,
  NetApplyPayload,
  ResetScope,
  StreamHandle,
  StreamOptions,
  ThemeWallpaperColors
} from './types';
import type {
  ClusterPolicyData,
  CoreCluster,
  CoreStats,
  CpuConfigLimits,
  GpuConfigLimits,
  IoBlockDevice,
  IoStats,
  NetStats,
  PropImportDiffItem,
  PropsState,
  SystemPropItem,
  TelemetrySnapshot
} from '../telemetry/types';
import type { LogData } from '../logs/types';
import { formatGpuFreq, type ProcCpuTimes } from '../telemetry/parse';
import { parseLineToEntry } from '../logs/parser';
import { exec } from './ksuTransport';

interface ScctlCoreTelemetry {
  core: number;
  governor: string;
  min_freq: number;
  max_freq: number;
  cur_freq: number;
}

interface ScctlThermalZone {
  type: string;
  temp: number;
}

interface ScctlGpuTelemetry {
  busy_pct: number;
  cur_freq: number;
  min_freq: number;
  max_freq: number;
  model: string;
  governor: string;
  available_governors: string[];
  available_frequencies: number[];
}

interface ScctlPolicyTelemetry {
  policy_id: number;
  hw_min: number;
  hw_max: number;
  governor: string;
  available_governors: string[];
  available_frequencies: number[];
}

interface ScctlTelemetrySnapshot {
  timestamp_secs: number;
  cores: ScctlCoreTelemetry[];
  thermal_zones: ScctlThermalZone[];
  cpu_stat: string[];
  service_running: boolean;
  force_bypass: boolean;
  gpu: ScctlGpuTelemetry;
  policies: ScctlPolicyTelemetry[];
}

interface ScctlIoBlockDeviceStats {
  name: string;
  active_scheduler: string;
  available_schedulers: string[];
  default_scheduler: string | null;
}

interface ScctlIoStatsResult {
  enabled: boolean;
  apply_boot: boolean;
  devices: ScctlIoBlockDeviceStats[];
}

interface ScctlNetStatsResult {
  enabled: boolean;
  apply_boot: boolean;
  active_congestion_control: string;
  available_congestion_controls: string[];
  default_congestion_control: string | null;
}

interface ScctlPropEntry {
  key: string;
  live_value: string | null;
  default_value: string | null;
  custom_value: string | null;
  boot_value: string | null;
}

interface ScctlPropsListResult {
  count: number;
  props: ScctlPropEntry[];
}

interface ScctlLogsReadResult {
  path: string;
  total_lines: number;
  lines: string[];
}

interface ScctlStatusResult {
  ok: boolean;
  soc?: {
    supported: boolean;
    bypassed: boolean;
    detected: string;
  };
  active_mounts?: number;
  config?: {
    force_bypass?: boolean;
  };
  model?: string;
  module_version?: string;
}

const DEFAULT_GPU_AVAIL_GOVS = [
  'msm-adreno-tz',
  'performance',
  'powersave',
  'userspace',
  'simple_ondemand',
  'bw_hwmon'
];

const DEFAULT_GPU_AVAIL_FREQS = [264, 355, 443, 540, 650, 738, 855, 937];

const DEFAULT_CPU_AVAIL_GOVS = [
  'schedutil',
  'performance',
  'powersave',
  'userspace',
  'ondemand',
  'conservative'
];

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

function formatPropsMap(map: Record<string, string>): string {
  const keys = Object.keys(map).sort();
  return keys.map((k) => `${k}=${map[k] ?? ''}`).join('\n') + (keys.length > 0 ? '\n' : '');
}

function buildScctlCommand(subcommand: string): string {
  return [
    'SCCTL="/data/adb/modules/sweetclocker/bin/arm64-v8a/scctl"',
    '[ -x "$SCCTL" ] || SCCTL="/data/adb/modules/SweetClocker/bin/arm64-v8a/scctl"',
    '[ -x "$SCCTL" ] || SCCTL="/data/adb/modules_update/sweetclocker/bin/arm64-v8a/scctl"',
    '[ -x "$SCCTL" ] || SCCTL="$(command -v scctl 2>/dev/null)"',
    `[ -x "$SCCTL" ] || { echo '{"error":"scctl binary not found"}' >&2; exit 127; }`,
    `"$SCCTL" ${subcommand}`
  ].join('\n');
}

function parseToHex(val: string | null | undefined): string | null {
  if (!val) return null;
  const clean = val.trim();
  if (/^#?[0-9A-Fa-f]{6}$/.test(clean)) {
    return clean.startsWith('#') ? clean : '#' + clean;
  }
  const intVal = parseInt(clean, 10);
  if (!isNaN(intVal) && intVal !== 0) {
    const r = (intVal >> 16) & 255;
    const g = (intVal >> 8) & 255;
    const b = intVal & 255;
    return '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1).toUpperCase();
  }
  return null;
}

function normalizeTemp(rawTemp: number): number {
  if (rawTemp > 1000 || rawTemp < -1000) {
    return Math.round(rawTemp / 1000);
  }
  return rawTemp;
}

function buildThermalMap(zones: ScctlThermalZone[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const z of zones) {
    if (z.type) {
      map[z.type.toLowerCase().trim()] = z.temp;
    }
  }
  return map;
}

function getCoreTemp(thermalMap: Record<string, number>, coreId: number): number {
  let targetPattern = '';
  if (coreId === 0 || coreId === 1) {
    targetPattern = `cpu-0-${coreId}`;
  } else if (coreId >= 2 && coreId <= 6) {
    targetPattern = `cpu-1-${coreId - 2}`;
  } else if (coreId === 7) {
    targetPattern = 'cpu-2-0';
  }

  const standardCpuPattern = `cpu-${coreId}`;

  for (const [type, rawTemp] of Object.entries(thermalMap)) {
    let matched = false;

    if (targetPattern && type.includes(targetPattern)) {
      matched = true;
    } else if (type.includes(standardCpuPattern)) {
      const indexAfter = type.indexOf(standardCpuPattern) + standardCpuPattern.length;
      if (indexAfter < type.length) {
        const nextChar = type.charAt(indexAfter);
        if (nextChar >= '0' && nextChar <= '9') {
          continue;
        }
      }
      matched = true;
    }

    if (type.includes('apc0-cpu')) {
      const numPart = type.split('apc0-cpu')[1];
      if (numPart && parseInt(numPart, 10) === coreId) matched = true;
    }

    if (type.includes('apc1-cpu')) {
      const numPart = type.split('apc1-cpu')[1];
      if (numPart && parseInt(numPart, 10) + 3 === coreId) matched = true;
    }

    if (type.includes(`cpu${coreId}_`)) {
      matched = true;
    }

    if (matched) {
      return normalizeTemp(rawTemp);
    }
  }

  const fallbackTemp =
    thermalMap['cpu_therm'] ||
    thermalMap['cpu-0-0-0'] ||
    thermalMap['thermal_zone0'] ||
    thermalMap['tsens_tz_sensor0'] ||
    0;
  return normalizeTemp(fallbackTemp);
}

function getGpuTemp(thermalMap: Record<string, number>): number {
  for (const [type, rawTemp] of Object.entries(thermalMap)) {
    if (
      type.includes('gpu-0') ||
      type.includes('gpu_therm') ||
      (type.includes('gpu') && !type.includes('gpubusy'))
    ) {
      return normalizeTemp(rawTemp);
    }
  }
  return 0;
}

function coreClusterForId(id: number): CoreCluster {
  if (id >= 2 && id <= 6) return 'BIG';
  if (id === 7) return 'PRIME';
  return 'LITTLE';
}

export class KsuGateway implements DeviceGateway {
  private prevCpuTimes: Record<string, ProcCpuTimes> = {};

  private async runScctlJson<T>(subcommand: string, timeoutMs = 10000): Promise<T> {
    const cmd = buildScctlCommand(subcommand);
    const { errno, stdout, stderr } = await exec(cmd, { timeoutMs });
    if (errno !== 0) {
      throw new Error(stderr?.trim() || stdout?.trim() || `scctl exited with code ${errno}`);
    }
    const trimmed = stdout.trim();
    if (!trimmed) {
      return {} as T;
    }
    return JSON.parse(trimmed) as T;
  }

  private mapTelemetrySnapshot(raw: ScctlTelemetrySnapshot): TelemetrySnapshot {
    const thermalMap = buildThermalMap(raw.thermal_zones ?? []);

    const cores: CoreStats[] = (raw.cores ?? []).map((c) => ({
      id: c.core,
      cluster: coreClusterForId(c.core),
      governor: c.governor ?? 'unknown',
      minFreq: c.min_freq ?? 0,
      maxFreq: c.max_freq ?? 0,
      curFreq: c.cur_freq ?? 0,
      temp: getCoreTemp(thermalMap, c.core),
      usage: 0
    }));

    const nextCpuTimes: Record<string, ProcCpuTimes> = { ...this.prevCpuTimes };
    let usageSum = 0;
    let usageCount = 0;

    for (const line of raw.cpu_stat ?? []) {
      const parts = line.trim().split(/\s+/);
      const cpuName = parts[0];
      if (!cpuName || !cpuName.startsWith('cpu')) continue;

      const cpuId = parseInt(cpuName.replace('cpu', ''), 10);
      if (isNaN(cpuId) || cpuId < 0 || cpuId > 7) continue;

      const user = parseFloat(parts[1] ?? '0') || 0;
      const nice = parseFloat(parts[2] ?? '0') || 0;
      const system = parseFloat(parts[3] ?? '0') || 0;
      const idle = parseFloat(parts[4] ?? '0') || 0;
      const iowait = parseFloat(parts[5] ?? '0') || 0;
      const irq = parseFloat(parts[6] ?? '0') || 0;
      const softirq = parseFloat(parts[7] ?? '0') || 0;
      const steal = parseFloat(parts[8] ?? '0') || 0;

      const activeTime = user + nice + system + irq + softirq + steal;
      const idleTime = idle + iowait;
      const totalTime = activeTime + idleTime;

      const prev = this.prevCpuTimes[cpuName];
      if (prev) {
        const deltaActive = activeTime - prev.active;
        const deltaTotal = totalTime - prev.total;

        let usagePct = 0;
        if (deltaTotal > 0) {
          usagePct = Math.round((deltaActive / deltaTotal) * 100);
          usagePct = Math.max(0, Math.min(100, usagePct));
        }

        const core = cores.find((c) => c.id === cpuId);
        if (core) {
          core.usage = usagePct;
          usageSum += usagePct;
          usageCount++;
        }
      }

      nextCpuTimes[cpuName] = { active: activeTime, total: totalTime };
    }

    this.prevCpuTimes = nextCpuTimes;

    const rawGpu = raw.gpu ?? ({} as ScctlGpuTelemetry);
    let gpuAvailFreqs = Array.from(
      new Set((rawGpu.available_frequencies ?? []).map((f) => formatGpuFreq(f)).filter((f) => f > 0))
    ).sort((a, b) => a - b);

    if (gpuAvailFreqs.length === 0) {
      gpuAvailFreqs = [...DEFAULT_GPU_AVAIL_FREQS];
    }

    const gpuAvailGovs =
      rawGpu.available_governors && rawGpu.available_governors.length > 0
        ? rawGpu.available_governors
        : [...DEFAULT_GPU_AVAIL_GOVS];

    const clusters: Record<string, ClusterPolicyData> = {};
    for (const pol of raw.policies ?? []) {
      const policyId = String(pol.policy_id);
      const availFreqs = [...(pol.available_frequencies ?? [])].sort((a, b) => a - b);
      const lastFreq = availFreqs[availFreqs.length - 1];
      const hwMax = lastFreq !== undefined ? Math.max(pol.hw_max ?? 0, lastFreq) : (pol.hw_max ?? 0);

      clusters[`policy${policyId}`] = {
        policyId,
        hwMin: pol.hw_min ?? 0,
        hwMax,
        governor: pol.governor?.trim() || 'schedutil',
        availGovs:
          pol.available_governors && pol.available_governors.length > 0
            ? pol.available_governors
            : [...DEFAULT_CPU_AVAIL_GOVS],
        availFreqs
      };
    }

    const totalLoad = usageCount > 0 ? Math.round(usageSum / usageCount) : 0;

    return {
      cores,
      totalLoad,
      serviceRunning: Boolean(raw.service_running),
      bypassActive: Boolean(raw.force_bypass),
      gpu: {
        usage: Math.max(0, Math.min(100, rawGpu.busy_pct ?? 0)),
        curFreq: formatGpuFreq(rawGpu.cur_freq ?? 0),
        minFreq: formatGpuFreq(rawGpu.min_freq ?? 0) || 264,
        maxFreq: formatGpuFreq(rawGpu.max_freq ?? 0) || 937,
        model: rawGpu.model ? rawGpu.model.trim().replace(/Adreno(\d+)/i, 'Adreno $1') : 'Adreno GPU',
        governor: rawGpu.governor ? rawGpu.governor.trim() : 'msm-adreno-tz',
        availGovs: gpuAvailGovs,
        availFreqs: gpuAvailFreqs,
        hwMin: gpuAvailFreqs[0] ?? 264,
        hwMax: gpuAvailFreqs[gpuAvailFreqs.length - 1] ?? 937,
        temp: getGpuTemp(thermalMap)
      },
      clusters
    };
  }

  public async queryTelemetry(): Promise<TelemetrySnapshot> {
    const raw = await this.runScctlJson<ScctlTelemetrySnapshot>('telemetry', 6000);
    return this.mapTelemetrySnapshot(raw);
  }

  public streamTelemetry(
    onSnapshot: (snapshot: TelemetrySnapshot) => void,
    options: StreamOptions = {}
  ): StreamHandle {
    const intervalMs = options.intervalMs ?? 800;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let resolveDone!: (code: number) => void;
    const done = new Promise<number>((resolve) => {
      resolveDone = resolve;
    });

    const tick = async (): Promise<void> => {
      if (!active) return;
      try {
        const snapshot = await this.queryTelemetry();
        if (active) onSnapshot(snapshot);
      } catch (err) {
        if (active) {
          options.onError?.(err instanceof Error ? err : new Error(String(err)));
        }
      }
      if (active) {
        timer = setTimeout(() => {
          void tick();
        }, intervalMs);
      }
    };

    timer = setTimeout(() => {
      void tick();
    }, 0);

    return {
      stop: () => {
        if (!active) return;
        active = false;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        resolveDone(0);
      },
      done
    };
  }

  public async applyCpu(clusters: Record<string, CpuConfigLimits>): Promise<void> {
    const payload: Record<string, { min_freq?: number; max_freq?: number; governor?: string }> = {};
    for (const [policy, limits] of Object.entries(clusters)) {
      const entry: { min_freq?: number; max_freq?: number; governor?: string } = {};
      if (limits.min !== undefined) entry.min_freq = limits.min;
      if (limits.max !== undefined) entry.max_freq = limits.max;
      if (limits.gov !== undefined) entry.governor = limits.gov;
      payload[policy] = entry;
    }
    await this.runScctlJson(`apply cpu --json ${shellQuote(JSON.stringify(payload))}`);
  }

  public async applyGpu(limits: GpuConfigLimits): Promise<void> {
    const payload: { min_freq?: number; max_freq?: number; governor?: string } = {};
    if (limits.min !== undefined) payload.min_freq = limits.min;
    if (limits.max !== undefined) payload.max_freq = limits.max;
    if (limits.gov !== undefined) payload.governor = limits.gov;
    await this.runScctlJson(`apply gpu --json ${shellQuote(JSON.stringify(payload))}`);
  }

  public async applyIo(payload: IoApplyPayload): Promise<void> {
    const scctlPayload = {
      enabled: payload.enabled,
      apply_boot: payload.applyBoot,
      schedulers: payload.config
    };
    await this.runScctlJson(`apply io --json ${shellQuote(JSON.stringify(scctlPayload))}`);
  }

  public async applyNet(payload: NetApplyPayload): Promise<void> {
    const scctlPayload: {
      enabled: boolean;
      apply_boot: boolean;
      tcp_congestion_control?: string;
    } = {
      enabled: payload.enabled,
      apply_boot: payload.applyBoot
    };
    if (payload.algo) {
      scctlPayload.tcp_congestion_control = payload.algo;
    }
    await this.runScctlJson(`apply net --json ${shellQuote(JSON.stringify(scctlPayload))}`);
  }

  public async setForceBypass(enabled: boolean): Promise<void> {
    await this.runScctlJson(`apply bypass --enabled ${enabled ? 'true' : 'false'}`);
  }

  public async resetScope(scope: ResetScope): Promise<void> {
    await this.runScctlJson(`reset ${scope}`);
  }

  public async fetchIoStats(): Promise<IoStats> {
    const raw = await this.runScctlJson<ScctlIoStatsResult>('io-stats');
    const defaultsMap: Record<string, string> = {};
    const customMap: Record<string, string> = {};
    const blocks: IoBlockDevice[] = (raw.devices ?? []).map((d) => {
      const defaultSched = d.default_scheduler ?? d.active_scheduler;
      defaultsMap[d.name] = defaultSched;
      const isCustom = Boolean(raw.enabled) && d.active_scheduler !== defaultSched;
      if (isCustom) {
        customMap[d.name] = d.active_scheduler;
      }
      return {
        dev: d.name,
        active: d.active_scheduler,
        avail: d.available_schedulers ?? [],
        defaultSched,
        customSched: isCustom ? d.active_scheduler : null
      };
    });

    return {
      enabled: Boolean(raw.enabled),
      applyBoot: Boolean(raw.apply_boot),
      defaultsMap,
      customMap,
      blocks
    };
  }

  public async fetchNetStats(): Promise<NetStats> {
    const raw = await this.runScctlJson<ScctlNetStatsResult>('net-stats');
    const currentAlgo = raw.active_congestion_control ?? '';
    const defaultAlgo = raw.default_congestion_control ?? currentAlgo;
    return {
      enabled: Boolean(raw.enabled),
      applyBoot: Boolean(raw.apply_boot),
      currentAlgo,
      defaultAlgo,
      availAlgos: raw.available_congestion_controls ?? [],
      customAlgo: raw.enabled ? currentAlgo : null
    };
  }

  public async fetchProps(): Promise<PropsState> {
    const raw = await this.runScctlJson<ScctlPropsListResult>('props list');
    const defaultsMap: Record<string, string> = {};
    const customMap: Record<string, string> = {};
    const bootMap: Record<string, string> = {};
    const props: SystemPropItem[] = [];

    for (const entry of raw.props ?? []) {
      const value = entry.live_value ?? entry.custom_value ?? entry.default_value ?? '';
      const defaultValue = entry.default_value ?? '';
      const customValue = entry.custom_value ?? null;
      const applyBoot = entry.boot_value !== null && entry.boot_value !== undefined;
      const isCustom = entry.default_value === null && customValue !== null;
      const isModified =
        customValue !== null ||
        applyBoot ||
        (entry.default_value !== null && entry.default_value !== undefined && value !== defaultValue);

      if (entry.default_value !== null && entry.default_value !== undefined) {
        defaultsMap[entry.key] = entry.default_value;
      }
      if (customValue !== null) {
        customMap[entry.key] = customValue;
      }
      if (applyBoot && entry.boot_value !== null) {
        bootMap[entry.key] = entry.boot_value;
      }

      props.push({
        key: entry.key,
        value,
        defaultValue,
        customValue,
        isModified,
        isCustom,
        applyBoot,
        isReadOnly: entry.key.startsWith('ro.')
      });
    }

    return {
      props,
      defaultsMap,
      customMap,
      bootMap
    };
  }

  public async applyProp(key: string, value: string, applyBoot: boolean): Promise<boolean> {
    const bootFlag = applyBoot ? ' --boot' : '';
    const res = await this.runScctlJson<{ ok?: boolean }>(
      `props set ${shellQuote(key)} ${shellQuote(value)}${bootFlag}`
    );
    return res.ok ?? true;
  }

  public async resetProp(key: string): Promise<boolean> {
    const res = await this.runScctlJson<{ ok?: boolean }>(`props reset ${shellQuote(key)}`);
    return res.ok ?? true;
  }

  public async importProps(
    diffs: PropImportDiffItem[],
    applyBoot: boolean,
    _applyLive: boolean
  ): Promise<boolean> {
    const map: Record<string, string> = {};
    for (const diff of diffs) {
      if (diff.selected === false) continue;
      const key = diff.key.trim();
      if (!key) continue;
      map[key] = diff.newValue.trim();
    }
    const bootFlag = applyBoot ? ' --boot' : '';
    const res = await this.runScctlJson<{ ok?: boolean }>(
      `props import ${shellQuote(JSON.stringify(map))}${bootFlag}`
    );
    return res.ok ?? true;
  }

  public async exportProps(includeAll: boolean): Promise<string> {
    if (includeAll) {
      const state = await this.fetchProps();
      const map: Record<string, string> = {};
      for (const item of state.props) {
        map[item.key] = item.value;
      }
      return formatPropsMap(map);
    }

    const map = await this.runScctlJson<Record<string, string>>('props export');
    return formatPropsMap(map);
  }

  public async readLogs(tailLines = 250): Promise<LogData> {
    const res = await this.runScctlJson<ScctlLogsReadResult>(`logs read --tail ${tailLines}`, 5000);
    const lines = (res.lines ?? []).filter((l) => l.trim().length > 0);
    const rawText = lines.join('\n');
    const size = rawText.length;

    if (lines.length === 0) {
      return {
        entries: [
          {
            raw: '[System] No log entries found.',
            level: 'info',
            highlightedHtml:
              '[System] No log entries found. Module logs are stored at /data/local/tmp/sweetclocker.log'
          }
        ],
        rawText: '',
        size: 0
      };
    }

    return {
      entries: lines.map(parseLineToEntry),
      rawText,
      size
    };
  }

  public async clearLogs(): Promise<boolean> {
    const res = await this.runScctlJson<{ ok?: boolean }>('logs clear');
    return res.ok ?? true;
  }

  public async getDeviceMetadata(): Promise<DeviceMetadata> {
    const res = await this.runScctlJson<ScctlStatusResult>('status');
    const socDetected = res.soc?.detected ?? 'Unknown';
    return {
      model: res.model ?? socDetected,
      soc: socDetected,
      socSupported: Boolean(res.soc?.supported),
      forceBypass: Boolean(res.config?.force_bypass || res.soc?.bypassed),
      moduleVersion: res.module_version
    };
  }

  public async getThemeWallpapers(): Promise<ThemeWallpaperColors> {
    try {
      const cmd = [
        'echo "aosp:$(settings get secure theme_customization_overlay_packages 2>/dev/null)"',
        'echo "xiaomi:$(getprop persist.sys.theme.accentcolor 2>/dev/null)"',
        'echo "system_accent:$(settings get system accent_color 2>/dev/null)"',
        'echo "secure_accent:$(settings get secure accent_color 2>/dev/null)"',
        'echo "theme_accent:$(settings get system theme_accent_color 2>/dev/null)"',
        'echo "system_accent_col:$(settings get system system_accent_color 2>/dev/null)"',
        'echo "overlay_500:$(cmd overlay lookup android android:color/system_accent1_500 2>/dev/null)"',
        'echo "overlay_400:$(cmd overlay lookup android android:color/system_accent1_400 2>/dev/null)"',
        'echo "overlay_300:$(cmd overlay lookup android android:color/system_accent1_300 2>/dev/null)"',
        'echo "overlay_600:$(cmd overlay lookup android android:color/system_accent1_600 2>/dev/null)"'
      ].join('\n');
      const { errno, stdout } = await exec(cmd, { timeoutMs: 3000 });
      if (errno !== 0 || !stdout) return { monetSeed: null };

      const values: Record<string, string> = {};
      for (const line of stdout.trim().split('\n')) {
        const idx = line.indexOf(':');
        if (idx > 0) {
          values[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
        }
      }

      if (values['aosp'] && values['aosp'] !== 'null') {
        const systemPaletteMatch = values['aosp'].match(
          /"android\.theme\.customization\.system_palette":"(#[A-Fa-f0-9]{6})"/
        );
        if (systemPaletteMatch?.[1]) {
          return { monetSeed: systemPaletteMatch[1], source: 'aosp_palette' };
        }
        const accentColorMatch = values['aosp'].match(
          /"android\.theme\.customization\.accent_color":"(#[A-Fa-f0-9]{6})"/
        );
        if (accentColorMatch?.[1]) {
          return { monetSeed: accentColorMatch[1], source: 'aosp_accent' };
        }
      }

      for (const key of ['xiaomi', 'system_accent', 'secure_accent', 'theme_accent', 'system_accent_col']) {
        const parsed = parseToHex(values[key]);
        if (parsed) return { monetSeed: parsed, source: key };
      }

      for (const key of ['overlay_500', 'overlay_400', 'overlay_300', 'overlay_600']) {
        const raw = values[key];
        if (raw) {
          const match = raw.match(/#([A-Fa-f0-9]{6,8})/);
          if (match?.[1]) {
            const hex = match[1].length === 8 ? '#' + match[1].substring(2) : '#' + match[1];
            return { monetSeed: hex, source: key };
          }
        }
      }
    } catch (err) {
      console.warn('Failed to read device Monet colors:', err);
    }
    return { monetSeed: null };
  }
}
