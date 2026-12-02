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
  CoreStats,
  CpuConfigLimits,
  GpuConfigLimits,
  GpuStats,
  IoBlockDevice,
  IoStats,
  NetStats,
  PropImportDiffItem,
  PropsState,
  SystemPropItem,
  TelemetrySnapshot
} from '../telemetry/types';
import type { LogData } from '../logs/types';
import { parseLineToEntry } from '../logs/parser';

export interface InMemoryGatewayOptions {
  deterministic?: boolean;
  socSupported?: boolean;
  monetSeed?: string | null;
}

const DEFAULT_CPU_AVAIL_GOVS = [
  'schedutil',
  'performance',
  'powersave',
  'userspace',
  'ondemand',
  'conservative'
];

const SWEETCLOCK_CPU_LIMITS: Record<string, { min: number; max: number; gov: string }> = {
  policy0: { min: 307200, max: 1804800, gov: 'schedutil' },
  policy2: { min: 499200, max: 2400000, gov: 'schedutil' },
  policy7: { min: 614400, max: 2803200, gov: 'schedutil' }
};

const DEFAULT_CPU_LIMITS: Record<string, { min: number; max: number; gov: string }> = {
  policy0: { min: 307200, max: 2016000, gov: 'schedutil' },
  policy2: { min: 499200, max: 3014400, gov: 'schedutil' },
  policy7: { min: 614400, max: 3206400, gov: 'schedutil' }
};

const SWEETCLOCK_GPU_LIMITS = { min: 264, max: 738, gov: 'msm-adreno-tz' };
const DEFAULT_GPU_LIMITS = { min: 264, max: 937, gov: 'msm-adreno-tz' };

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export class InMemoryGateway implements DeviceGateway {
  private deterministic: boolean;
  private socSupported: boolean;
  private forceBypass = false;
  private monetSeed: string | null;

  private cores: CoreStats[];
  private clusters: Record<string, ClusterPolicyData>;
  private gpu: GpuStats;
  private ioStats: IoStats;
  private netStats: NetStats;

  private propDefaults: Record<string, string>;
  private propLive: Record<string, string>;
  private propCustom: Record<string, string>;
  private propBoot: Record<string, string>;

  private logLines: string[];

  constructor(options: InMemoryGatewayOptions = {}) {
    this.deterministic = options.deterministic ?? false;
    this.socSupported = options.socSupported ?? true;
    this.monetSeed = options.monetSeed ?? '#6750A4';

    this.clusters = {
      policy0: {
        policyId: '0',
        hwMin: 307200,
        hwMax: 2016000,
        governor: 'schedutil',
        availGovs: [...DEFAULT_CPU_AVAIL_GOVS],
        availFreqs: [307200, 499200, 691200, 998400, 1305600, 1593600, 1804800, 2016000]
      },
      policy2: {
        policyId: '2',
        hwMin: 499200,
        hwMax: 3014400,
        governor: 'schedutil',
        availGovs: [...DEFAULT_CPU_AVAIL_GOVS],
        availFreqs: [499200, 806400, 1209600, 1612800, 2016000, 2400000, 2707200, 3014400]
      },
      policy7: {
        policyId: '7',
        hwMin: 614400,
        hwMax: 3206400,
        governor: 'schedutil',
        availGovs: [...DEFAULT_CPU_AVAIL_GOVS],
        availFreqs: [614400, 1017600, 1420800, 1996800, 2400000, 2803200, 3014400, 3206400]
      }
    };

    this.cores = [
      { id: 0, cluster: 'LITTLE', governor: 'schedutil', minFreq: 307200, maxFreq: 2016000, curFreq: 1305600, temp: 36, usage: 22 },
      { id: 1, cluster: 'LITTLE', governor: 'schedutil', minFreq: 307200, maxFreq: 2016000, curFreq: 1305600, temp: 37, usage: 18 },
      { id: 2, cluster: 'BIG', governor: 'schedutil', minFreq: 499200, maxFreq: 3014400, curFreq: 1612800, temp: 39, usage: 34 },
      { id: 3, cluster: 'BIG', governor: 'schedutil', minFreq: 499200, maxFreq: 3014400, curFreq: 1612800, temp: 38, usage: 28 },
      { id: 4, cluster: 'BIG', governor: 'schedutil', minFreq: 499200, maxFreq: 3014400, curFreq: 1612800, temp: 39, usage: 30 },
      { id: 5, cluster: 'BIG', governor: 'schedutil', minFreq: 499200, maxFreq: 3014400, curFreq: 1612800, temp: 38, usage: 24 },
      { id: 6, cluster: 'BIG', governor: 'schedutil', minFreq: 499200, maxFreq: 3014400, curFreq: 1612800, temp: 37, usage: 21 },
      { id: 7, cluster: 'PRIME', governor: 'schedutil', minFreq: 614400, maxFreq: 3206400, curFreq: 1996800, temp: 41, usage: 42 }
    ];

    this.gpu = {
      usage: 24,
      curFreq: 443,
      minFreq: DEFAULT_GPU_LIMITS.min,
      maxFreq: DEFAULT_GPU_LIMITS.max,
      model: 'Adreno 825',
      governor: DEFAULT_GPU_LIMITS.gov,
      availGovs: ['msm-adreno-tz', 'performance', 'powersave', 'userspace', 'simple_ondemand'],
      availFreqs: [264, 355, 443, 540, 650, 738, 855, 937],
      hwMin: 264,
      hwMax: 937,
      temp: 39
    };

    const blocks: IoBlockDevice[] = [
      { dev: 'sda', active: 'mq-deadline', avail: ['mq-deadline', 'kyber', 'bfq', 'none'], defaultSched: 'mq-deadline', customSched: null },
      { dev: 'nvme0n1', active: 'none', avail: ['none', 'mq-deadline'], defaultSched: 'none', customSched: null }
    ];

    this.ioStats = {
      enabled: false,
      applyBoot: false,
      defaultsMap: { sda: 'mq-deadline', nvme0n1: 'none' },
      customMap: {},
      blocks
    };

    this.netStats = {
      enabled: false,
      applyBoot: false,
      currentAlgo: 'cubic',
      defaultAlgo: 'cubic',
      availAlgos: ['cubic', 'reno', 'bbr', 'westwood'],
      customAlgo: null
    };

    this.propDefaults = {
      'ro.product.model': 'SM8735 Reference',
      'ro.build.version.release': '15',
      'dalvik.vm.heapsize': '512m',
      'debug.sf.hw': '1',
      'persist.sys.theme.accentcolor': '#6750A4'
    };
    this.propLive = { ...this.propDefaults };
    this.propCustom = {};
    this.propBoot = {};

    this.logLines = [
      '[2026-12-02 10:00:01] [Info] SweetClocker daemon started (scctl)',
      '[2026-12-02 10:00:02] [Success] Discovered 3 CPU policies and Adreno 825 GPU',
      '[2026-12-02 10:00:05] [Info] Heartbeat: ok, no drift detected'
    ];
  }

  public async queryTelemetry(): Promise<TelemetrySnapshot> {
    const cores = this.cores.map((core) => {
      if (this.deterministic) return { ...core };
      const jitter = Math.floor((Math.random() - 0.5) * 10);
      const usage = Math.max(2, Math.min(100, core.usage + jitter));
      return { ...core, usage };
    });

    const totalLoad = Math.round(cores.reduce((acc, c) => acc + c.usage, 0) / cores.length);
    return {
      cores,
      totalLoad,
      serviceRunning: true,
      bypassActive: this.forceBypass,
      gpu: { ...this.gpu },
      clusters: clone(this.clusters)
    };
  }

  public streamTelemetry(
    onSnapshot: (snapshot: TelemetrySnapshot) => void,
    options: StreamOptions = {}
  ): StreamHandle {
    const intervalMs = options.intervalMs ?? 800;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let resolveDone: (code: number) => void = () => {};
    const done = new Promise<number>((resolve) => {
      resolveDone = resolve;
    });

    const tick = async () => {
      if (!active) return;
      try {
        const snap = await this.queryTelemetry();
        if (active) onSnapshot(snap);
      } catch (err) {
        options.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
      if (active) {
        timer = setTimeout(tick, intervalMs);
      }
    };

    void tick();

    return {
      stop: () => {
        if (!active) return;
        active = false;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        resolveDone(0);
      },
      done
    };
  }

  private getClusterRange(clusterId: number): string {
    if (clusterId <= 1) return 'policy0';
    if (clusterId <= 6) return 'policy2';
    return 'policy7';
  }

  public async applyCpu(clusters: Record<string, CpuConfigLimits>): Promise<void> {
    for (const [policyKey, limits] of Object.entries(clusters)) {
      const cluster = this.clusters[policyKey];
      if (!cluster) continue;

      if (limits.gov !== undefined) cluster.governor = limits.gov;

      for (const core of this.cores) {
        if (this.getClusterRange(core.id) !== policyKey) continue;
        if (limits.min !== undefined) core.minFreq = limits.min;
        if (limits.max !== undefined) core.maxFreq = limits.max;
        if (limits.gov !== undefined) core.governor = limits.gov;
        core.curFreq = Math.min(core.maxFreq, Math.max(core.minFreq, core.curFreq));
      }
    }
    this.logLines.push(`[Info] Applied CPU limits for ${Object.keys(clusters).join(', ')}`);
  }

  public async applyGpu(limits: GpuConfigLimits): Promise<void> {
    if (limits.min !== undefined) this.gpu.minFreq = limits.min;
    if (limits.max !== undefined) this.gpu.maxFreq = limits.max;
    if (limits.gov !== undefined) this.gpu.governor = limits.gov;
    this.gpu.curFreq = Math.min(this.gpu.maxFreq, Math.max(this.gpu.minFreq, this.gpu.curFreq));
    this.logLines.push(`[Info] Applied GPU limits (${this.gpu.minFreq}-${this.gpu.maxFreq} MHz, ${this.gpu.governor})`);
  }

  public async applyIo(payload: IoApplyPayload): Promise<void> {
    this.ioStats.enabled = payload.enabled;
    this.ioStats.applyBoot = payload.applyBoot;
    this.ioStats.customMap = { ...payload.config };
    for (const block of this.ioStats.blocks) {
      const target = payload.config[block.dev];
      if (target && block.avail.includes(target)) {
        block.active = target;
        block.customSched = target;
      }
    }
    this.logLines.push(`[Info] Applied I/O scheduler config`);
  }

  public async applyNet(payload: NetApplyPayload): Promise<void> {
    this.netStats.enabled = payload.enabled;
    this.netStats.applyBoot = payload.applyBoot;
    if (this.netStats.availAlgos.includes(payload.algo)) {
      this.netStats.currentAlgo = payload.algo;
      this.netStats.customAlgo = payload.algo;
    }
    this.logLines.push(`[Info] Applied TCP congestion control: ${payload.algo}`);
  }

  public async setForceBypass(enabled: boolean): Promise<void> {
    this.forceBypass = enabled;
    this.logLines.push(`[Info] Force bypass ${enabled ? 'enabled' : 'disabled'}`);
  }

  public async resetScope(scope: ResetScope): Promise<void> {
    if (scope === 'cpu' || scope === 'all') {
      await this.applyCpu(DEFAULT_CPU_LIMITS);
    }
    if (scope === 'gpu' || scope === 'all') {
      await this.applyGpu(DEFAULT_GPU_LIMITS);
    }
    if (scope === 'io' || scope === 'all') {
      this.ioStats.enabled = false;
      this.ioStats.applyBoot = false;
      this.ioStats.customMap = {};
      for (const block of this.ioStats.blocks) {
        block.active = block.defaultSched;
        block.customSched = null;
      }
    }
    if (scope === 'net' || scope === 'all') {
      this.netStats.enabled = false;
      this.netStats.applyBoot = false;
      this.netStats.currentAlgo = this.netStats.defaultAlgo;
      this.netStats.customAlgo = null;
    }
    if (scope === 'sweetclock') {
      await this.applyCpu(SWEETCLOCK_CPU_LIMITS);
      await this.applyGpu(SWEETCLOCK_GPU_LIMITS);
    }
    this.logLines.push(`[Success] Reset scope '${scope}' completed`);
  }

  public async fetchIoStats(): Promise<IoStats> {
    return clone(this.ioStats);
  }

  public async fetchNetStats(): Promise<NetStats> {
    return clone(this.netStats);
  }

  public async fetchProps(): Promise<PropsState> {
    const allKeys = new Set<string>([
      ...Object.keys(this.propDefaults),
      ...Object.keys(this.propCustom),
      ...Object.keys(this.propBoot),
      ...Object.keys(this.propLive)
    ]);

    const items: SystemPropItem[] = [];
    for (const key of allKeys) {
      const hasDefault = Object.prototype.hasOwnProperty.call(this.propDefaults, key);
      const defaultValue = hasDefault ? this.propDefaults[key]! : '';
      const customValue = Object.prototype.hasOwnProperty.call(this.propCustom, key)
        ? this.propCustom[key]!
        : null;
      const applyBoot = Object.prototype.hasOwnProperty.call(this.propBoot, key);
      const liveVal = Object.prototype.hasOwnProperty.call(this.propLive, key)
        ? this.propLive[key]!
        : '';
      const value = liveVal || (customValue !== null ? customValue : defaultValue);

      items.push({
        key,
        value,
        defaultValue,
        customValue,
        isModified: customValue !== null || applyBoot || (hasDefault && defaultValue !== value),
        isCustom: !hasDefault,
        applyBoot,
        isReadOnly: key.startsWith('ro.')
      });
    }

    items.sort((a, b) => a.key.localeCompare(b.key));
    return {
      props: items,
      defaultsMap: { ...this.propDefaults },
      customMap: { ...this.propCustom },
      bootMap: { ...this.propBoot }
    };
  }

  public async applyProp(key: string, value: string, applyBoot: boolean): Promise<boolean> {
    const k = key.trim();
    const v = value.trim();
    if (!k) return false;

    this.propLive[k] = v;
    if (applyBoot) {
      this.propCustom[k] = v;
      this.propBoot[k] = v;
    } else {
      delete this.propCustom[k];
      delete this.propBoot[k];
    }
    return true;
  }

  public async resetProp(key: string): Promise<boolean> {
    const k = key.trim();
    if (!k) return false;

    delete this.propCustom[k];
    delete this.propBoot[k];
    if (Object.prototype.hasOwnProperty.call(this.propDefaults, k)) {
      this.propLive[k] = this.propDefaults[k]!;
    } else {
      delete this.propLive[k];
    }
    return true;
  }

  public async importProps(
    diffs: PropImportDiffItem[],
    applyBoot: boolean,
    applyLive: boolean
  ): Promise<boolean> {
    for (const diff of diffs) {
      if (diff.selected === false) continue;
      const k = diff.key.trim();
      const v = diff.newValue.trim();
      if (!k) continue;

      const boot = diff.applyBoot !== undefined ? diff.applyBoot : applyBoot;
      if (applyLive) {
        this.propLive[k] = v;
      }
      if (boot) {
        this.propCustom[k] = v;
        this.propBoot[k] = v;
      } else {
        delete this.propCustom[k];
        delete this.propBoot[k];
      }
    }
    return true;
  }

  public async exportProps(includeAll: boolean): Promise<string> {
    const state = await this.fetchProps();
    const timestamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const header = [
      '# SweetClocker System Properties Export',
      `# Exported: ${timestamp}`,
      `# Mode: ${includeAll ? 'Full Dump' : 'Custom / Modified Only'}`,
      ''
    ];
    const targetProps = includeAll
      ? state.props
      : state.props.filter((p) => p.isModified || p.isCustom || p.applyBoot || p.customValue !== null);
    const lines = targetProps.map((p) => `${p.key}=${p.value}`);
    return [...header, ...lines, ''].join('\n');
  }

  public async readLogs(tailLines = 250): Promise<LogData> {
    if (this.logLines.length === 0) {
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

    const sliced = this.logLines.slice(-tailLines);
    const rawText = sliced.join('\n');
    return {
      entries: sliced.map(parseLineToEntry),
      rawText,
      size: rawText.length
    };
  }

  public async clearLogs(): Promise<boolean> {
    this.logLines = [];
    return true;
  }

  public async getDeviceMetadata(): Promise<DeviceMetadata> {
    return {
      model: 'Snapdragon 8s Gen 4',
      soc: 'SM8735',
      socSupported: this.socSupported,
      forceBypass: this.forceBypass,
      moduleVersion: '1.6.0'
    };
  }

  public async getThemeWallpapers(): Promise<ThemeWallpaperColors> {
    return {
      monetSeed: this.monetSeed,
      source: 'in-memory'
    };
  }
}
