import type { TelemetrySnapshot } from '../telemetry/types';

export type AppTab = 'page-dashboard' | 'page-tuning' | 'page-logs' | 'page-preferences';
export type TuningSubView =
  | 'hub'
  | 'cpu-clocks'
  | 'gpu-clocks'
  | 'io-management'
  | 'net-management'
  | 'props-management';

export interface HardwareCapabilities {
  socSupported: boolean;
  forceBypass: boolean;
}

export interface AppState {
  activeTab: AppTab;
  currentTuningSubView: TuningSubView;
  deviceModel: string;
  telemetry: TelemetrySnapshot | null;
  hardwareCapabilities: HardwareCapabilities;
}

type Listener<T> = (value: T) => void;

export class AppStateStore {
  private state: AppState = {
    activeTab: 'page-dashboard',
    currentTuningSubView: 'hub',
    deviceModel: 'Snapdragon 8s Gen 4',
    telemetry: null,
    hardwareCapabilities: {
      socSupported: true,
      forceBypass: false
    }
  };

  private listeners = new Map<keyof AppState, Set<(val: unknown) => void>>();

  constructor(initial?: Partial<AppState>) {
    if (initial) {
      this.state = { ...this.state, ...initial };
    }
  }

  public get<K extends keyof AppState>(key: K): AppState[K] {
    return this.state[key];
  }

  public getSnapshot(): Readonly<AppState> {
    return { ...this.state };
  }

  public set<K extends keyof AppState>(key: K, value: AppState[K]): void {
    if (Object.is(this.state[key], value)) return;
    if (
      key === 'hardwareCapabilities' &&
      this.state.hardwareCapabilities.socSupported === (value as HardwareCapabilities).socSupported &&
      this.state.hardwareCapabilities.forceBypass === (value as HardwareCapabilities).forceBypass
    ) {
      return;
    }
    this.state[key] = value;
    const callbacks = this.listeners.get(key);
    if (callbacks) {
      for (const cb of callbacks) {
        cb(value);
      }
    }
  }

  public subscribe<K extends keyof AppState>(
    key: K,
    listener: Listener<AppState[K]>,
    emitImmediately = true
  ): () => void {
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    const wrapper = listener as (val: unknown) => void;
    set.add(wrapper);

    if (emitImmediately) {
      listener(this.state[key]);
    }

    return () => {
      set?.delete(wrapper);
    };
  }
}

export const appState = new AppStateStore();
export const store = appState;
