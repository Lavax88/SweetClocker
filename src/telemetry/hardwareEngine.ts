import type {
  TelemetrySnapshot,
  CoreStats,
  ClusterPolicyData,
  GpuStats,
  IoStats,
  NetStats,
  CpuConfigLimits,
  GpuConfigLimits
} from './types';
import { getDeviceGateway, type DeviceGateway, type ResetScope, type StreamHandle } from '../gateway';

export type SubsystemKey = 'cpu' | 'gpu' | 'io' | 'net';

export interface CpuTelemetry {
  cores: CoreStats[];
  clusters: Record<string, ClusterPolicyData>;
  totalLoad: number;
}

export interface SubsystemMap {
  cpu: CpuTelemetry;
  gpu: GpuStats;
  io: IoStats | null;
  net: NetStats | null;
}

export interface HardwareIntent {
  cpu?: Record<string, CpuConfigLimits>;
  gpu?: GpuConfigLimits;
  io?: { config: Record<string, string>; applyBoot: boolean; enabled: boolean };
  net?: { algo: string; applyBoot: boolean; enabled: boolean };
  bypass?: boolean;
}

export type HardwarePreset = 'sweetclock' | 'defaults';

export type HardwareObserver<T = any> = (data: T) => void;

export class HardwareModule {
  private gateway: DeviceGateway;
  private isSamplingPaused = false;
  private streamHandle: StreamHandle | null = null;
  private lastSnapshot: TelemetrySnapshot | null = null;
  private cachedIoStats: IoStats | null = null;
  private cachedNetStats: NetStats | null = null;
  private busyCount = 0;

  private observers: Map<SubsystemKey | 'all', Set<HardwareObserver>> = new Map([
    ['all', new Set()],
    ['cpu', new Set()],
    ['gpu', new Set()],
    ['io', new Set()],
    ['net', new Set()]
  ]);

  private queue: Promise<unknown> = Promise.resolve();

  constructor(gateway: DeviceGateway = getDeviceGateway()) {
    this.gateway = gateway;

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          this.stopStream();
        } else if (!this.isSamplingPaused) {
          this.ensureStream();
        }
      });
    }
  }

  public get isBusy(): boolean {
    return this.busyCount > 0;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    this.busyCount++;
    const res = this.queue.then(async () => {
      try {
        return await task();
      } finally {
        this.busyCount = Math.max(0, this.busyCount - 1);
      }
    });
    this.queue = res.catch(() => {});
    return res;
  }

  public observe(target: 'all', listener: (data: TelemetrySnapshot) => void): () => void;
  public observe<K extends SubsystemKey>(target: K, listener: (data: SubsystemMap[K]) => void): () => void;
  public observe(target: SubsystemKey | 'all', listener: HardwareObserver): () => void {
    const channelSet = this.observers.get(target);
    if (channelSet) {
      channelSet.add(listener);
    }

    if (this.lastSnapshot) {
      this.dispatchSingle(target, listener, this.lastSnapshot);
    }

    this.ensureStream();

    return () => {
      channelSet?.delete(listener);
      if (!this.hasActiveObservers()) {
        this.stopStream();
      }
    };
  }

  public pause(): void {
    this.isSamplingPaused = true;
    this.stopStream();
  }

  public resume(): void {
    this.isSamplingPaused = false;
    this.ensureStream();
  }

  public destroy(): void {
    this.stopStream();
    for (const set of this.observers.values()) {
      set.clear();
    }
  }

  private hasActiveObservers(): boolean {
    for (const set of this.observers.values()) {
      if (set.size > 0) return true;
    }
    return false;
  }

  private ensureStream(): void {
    if (this.isSamplingPaused || !this.hasActiveObservers() || this.streamHandle) {
      return;
    }

    this.streamHandle = this.gateway.streamTelemetry(
      (snapshot) => {
        this.lastSnapshot = snapshot;
        this.dispatchSnapshot(snapshot);
      },
      {
        intervalMs: 800,
        onError: (err) => {
          console.warn('HardwareModule telemetry stream warning:', err);
        }
      }
    );
  }

  private stopStream(): void {
    if (this.streamHandle) {
      this.streamHandle.stop();
      this.streamHandle = null;
    }
  }

  private async refreshSnapshot(): Promise<TelemetrySnapshot> {
    const snapshot = await this.gateway.queryTelemetry();
    this.lastSnapshot = snapshot;
    this.dispatchSnapshot(snapshot);
    return snapshot;
  }

  private dispatchSnapshot(snapshot: TelemetrySnapshot): void {
    for (const [target, set] of this.observers.entries()) {
      for (const listener of set) {
        this.dispatchSingle(target, listener, snapshot);
      }
    }
  }

  private dispatchSingle(
    target: SubsystemKey | 'all',
    listener: HardwareObserver,
    snapshot: TelemetrySnapshot
  ): void {
    try {
      if (target === 'all') {
        listener(snapshot);
      } else if (target === 'cpu') {
        listener({
          cores: snapshot.cores,
          clusters: snapshot.clusters,
          totalLoad: snapshot.totalLoad
        });
      } else if (target === 'gpu') {
        listener(snapshot.gpu);
      } else if (target === 'io') {
        listener(this.cachedIoStats);
      } else if (target === 'net') {
        listener(this.cachedNetStats);
      }
    } catch (err) {
      console.error(`Error in observer for channel '${target}':`, err);
    }
  }

  public async query(target: 'all'): Promise<TelemetrySnapshot>;
  public async query<K extends SubsystemKey>(target: K): Promise<SubsystemMap[K]>;
  public async query(target: SubsystemKey | 'all'): Promise<any> {
    if (target === 'io') {
      return this.fetchIoStatsInternal();
    }
    if (target === 'net') {
      return this.fetchNetStatsInternal();
    }

    const snap = this.lastSnapshot ?? (await this.refreshSnapshot());

    if (target === 'all') return snap;
    if (target === 'cpu') {
      return {
        cores: snap.cores,
        clusters: snap.clusters,
        totalLoad: snap.totalLoad
      };
    }
    if (target === 'gpu') return snap.gpu;
    return null;
  }

  /**
   * Declarative transactional mutation. Applies any combination of CPU, GPU,
   * I/O, Net, or bypass settings, serializes execution, and returns verified state.
   */
  public async reconcile(intent: HardwareIntent = {}): Promise<TelemetrySnapshot> {
    return this.enqueue(async () => {
      if (intent.bypass !== undefined) {
        await this.gateway.setForceBypass(intent.bypass);
      }
      if (intent.cpu) {
        await this.gateway.applyCpu(intent.cpu);
      }
      if (intent.gpu) {
        await this.gateway.applyGpu(intent.gpu);
      }
      if (intent.io) {
        await this.gateway.applyIo(intent.io);
        await this.fetchIoStatsInternal();
      }
      if (intent.net) {
        await this.gateway.applyNet(intent.net);
        await this.fetchNetStatsInternal();
      }

      return this.refreshSnapshot();
    });
  }

  /**
   * Scoped hardware reset. Resets only the requested subsystem without wiping others.
   */
  public async reset(scope: ResetScope): Promise<TelemetrySnapshot> {
    return this.enqueue(async () => {
      await this.gateway.resetScope(scope);
      if (scope === 'io' || scope === 'all') {
        await this.fetchIoStatsInternal();
      }
      if (scope === 'net' || scope === 'all') {
        await this.fetchNetStatsInternal();
      }
      return this.refreshSnapshot();
    });
  }

  /**
   * Apply predefined presets.
   */
  public async applyPreset(preset: HardwarePreset): Promise<TelemetrySnapshot> {
    return this.reset(preset === 'sweetclock' ? 'sweetclock' : 'all');
  }

  public async fetchIoStats(): Promise<IoStats | null> {
    return this.enqueue(() => this.fetchIoStatsInternal());
  }

  public async fetchNetStats(): Promise<NetStats | null> {
    return this.enqueue(() => this.fetchNetStatsInternal());
  }

  public async resetNet(): Promise<void> {
    await this.reset('net');
  }

  private async fetchIoStatsInternal(): Promise<IoStats | null> {
    try {
      const stats = await this.gateway.fetchIoStats();
      this.cachedIoStats = stats;
      const ioListeners = this.observers.get('io');
      if (ioListeners) {
        for (const l of ioListeners) {
          try {
            l(stats);
          } catch (_) {}
        }
      }
      return stats;
    } catch (err) {
      console.error('Failed to get I/O stats:', err);
      return null;
    }
  }

  private async fetchNetStatsInternal(): Promise<NetStats | null> {
    try {
      const stats = await this.gateway.fetchNetStats();
      this.cachedNetStats = stats;
      const netListeners = this.observers.get('net');
      if (netListeners) {
        for (const l of netListeners) {
          try {
            l(stats);
          } catch (_) {}
        }
      }
      return stats;
    } catch (err) {
      console.error('Failed to get Network stats:', err);
      return null;
    }
  }
}

export const hardwareEngine = new HardwareModule();
