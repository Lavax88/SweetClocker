import type {
  TelemetrySnapshot,
  IoStats,
  NetStats,
  CpuConfigLimits,
  GpuConfigLimits,
  PropsState,
  PropImportDiffItem
} from '../telemetry/types';
import type { LogData } from '../logs/types';

export type ResetScope = 'cpu' | 'gpu' | 'io' | 'net' | 'sweetclock' | 'all';

export interface StreamHandle {
  stop(): void;
  done: Promise<number>;
}

export interface StreamOptions {
  intervalMs?: number;
  onError?: (err: Error) => void;
}

export interface IoApplyPayload {
  config: Record<string, string>;
  applyBoot: boolean;
  enabled: boolean;
}

export interface NetApplyPayload {
  algo: string;
  applyBoot: boolean;
  enabled: boolean;
}

export interface DeviceMetadata {
  model: string;
  soc: string;
  socSupported: boolean;
  forceBypass: boolean;
  moduleVersion?: string;
}

export interface ThemeWallpaperColors {
  monetSeed: string | null;
  source?: string;
}

/**
 * Typed abstraction over device/root operations.
 * Implemented by KsuGateway (production KernelSU/scctl) and InMemoryGateway (dev/test).
 */
export interface DeviceGateway {
  queryTelemetry(): Promise<TelemetrySnapshot>;
  streamTelemetry(
    onSnapshot: (snapshot: TelemetrySnapshot) => void,
    options?: StreamOptions
  ): StreamHandle;

  applyCpu(clusters: Record<string, CpuConfigLimits>): Promise<void>;
  applyGpu(limits: GpuConfigLimits): Promise<void>;
  applyIo(payload: IoApplyPayload): Promise<void>;
  applyNet(payload: NetApplyPayload): Promise<void>;
  setForceBypass(enabled: boolean): Promise<void>;
  resetScope(scope: ResetScope): Promise<void>;

  fetchIoStats(): Promise<IoStats>;
  fetchNetStats(): Promise<NetStats>;

  fetchProps(): Promise<PropsState>;
  applyProp(key: string, value: string, applyBoot: boolean): Promise<boolean>;
  resetProp(key: string): Promise<boolean>;
  importProps(
    diffs: PropImportDiffItem[],
    applyBoot: boolean,
    applyLive: boolean
  ): Promise<boolean>;
  exportProps(includeAll: boolean): Promise<string>;

  readLogs(tailLines?: number): Promise<LogData>;
  clearLogs(): Promise<boolean>;

  getDeviceMetadata(): Promise<DeviceMetadata>;
  getThemeWallpapers(): Promise<ThemeWallpaperColors>;
}
