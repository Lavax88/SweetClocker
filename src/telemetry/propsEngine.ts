import type { SystemPropItem, PropsState, PropImportDiffItem } from './types';
import { getDeviceGateway, type DeviceGateway } from '../gateway';

export function parsePropLine(line: string): { key: string; value: string } | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;

  // Format 1: [prop.name]: [prop.value] (from getprop)
  if (trimmed.startsWith('[') && trimmed.includes(']: [')) {
    const splitIndex = trimmed.indexOf(']: [');
    const key = trimmed.slice(1, splitIndex).trim();
    const rest = trimmed.slice(splitIndex + 4);
    const value = rest.endsWith(']') ? rest.slice(0, -1) : rest;
    return key ? { key, value } : null;
  }

  // Format 2: prop.name=prop.value (from system.prop or custom)
  const equalsIndex = trimmed.indexOf('=');
  if (equalsIndex > 0) {
    const key = trimmed.slice(0, equalsIndex).trim();
    const value = trimmed.slice(equalsIndex + 1).trim();
    return key ? { key, value } : null;
  }

  return null;
}

export function parsePropsText(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!text) return result;

  const lines = text.split('\n');
  for (const line of lines) {
    const parsed = parsePropLine(line);
    if (parsed) {
      result[parsed.key] = parsed.value;
    }
  }
  return result;
}

export function formatPropsMap(map: Record<string, string>): string {
  const keys = Object.keys(map).sort();
  return keys.map((k) => `${k}=${map[k] ?? ''}`).join('\n') + (keys.length > 0 ? '\n' : '');
}

/**
 * Pure diff computation between an imported key=value map and the current PropsState.
 */
export function computeImportDiffs(
  importedMap: Readonly<Record<string, string>>,
  currentState: PropsState
): PropImportDiffItem[] {
  const existingByKey = new Map<string, SystemPropItem>();
  for (const prop of currentState.props) {
    existingByKey.set(prop.key, prop);
  }

  const diffs: PropImportDiffItem[] = [];
  const sortedKeys = Object.keys(importedMap).sort();

  for (const rawKey of sortedKeys) {
    const key = rawKey.trim();
    if (!key) continue;

    const newValue = (importedMap[rawKey] ?? '').trim();
    const existing = existingByKey.get(key);

    if (!existing) {
      diffs.push({
        key,
        currentValue: '',
        newValue,
        status: 'add',
        selected: true
      });
    } else if (existing.value !== newValue) {
      diffs.push({
        key,
        currentValue: existing.value,
        newValue,
        status: 'modify',
        selected: true
      });
    } else {
      diffs.push({
        key,
        currentValue: existing.value,
        newValue,
        status: 'unchanged',
        selected: false
      });
    }
  }

  return diffs;
}

export class PropsModule {
  private gateway: DeviceGateway;
  private cachedState: PropsState | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(gateway: DeviceGateway = getDeviceGateway()) {
    this.gateway = gateway;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const res = this.queue.then(async () => {
      try {
        return await task();
      } catch (err) {
        console.error('PropsModule operation error:', err);
        throw err;
      }
    });
    this.queue = res.catch(() => {});
    return res;
  }

  public getCachedState(): PropsState | null {
    return this.cachedState;
  }

  public async fetchProps(forceRefresh = false): Promise<PropsState> {
    if (this.cachedState && !forceRefresh) {
      return this.cachedState;
    }

    return this.enqueue(async () => {
      if (this.cachedState && !forceRefresh) {
        return this.cachedState;
      }

      const state = await this.gateway.fetchProps();
      this.cachedState = state;
      return state;
    });
  }

  public async applyProp(key: string, value: string, applyBoot: boolean): Promise<boolean> {
    return this.enqueue(async () => {
      const sanitizedKey = key.trim();
      const sanitizedVal = value.trim();
      if (!sanitizedKey) return false;

      const ok = await this.gateway.applyProp(sanitizedKey, sanitizedVal, applyBoot);
      if (ok) {
        this.cachedState = await this.gateway.fetchProps();
      }
      return ok;
    });
  }

  public async resetProp(key: string): Promise<boolean> {
    return this.enqueue(async () => {
      const sanitizedKey = key.trim();
      if (!sanitizedKey) return false;

      const ok = await this.gateway.resetProp(sanitizedKey);
      if (ok) {
        this.cachedState = await this.gateway.fetchProps();
      }
      return ok;
    });
  }

  public async resetAllProps(): Promise<boolean> {
    return this.enqueue(async () => {
      const state = this.cachedState ?? (await this.gateway.fetchProps());
      let allOk = true;
      for (const prop of state.props) {
        if (!prop.isModified && !prop.isCustom && !prop.applyBoot) continue;
        const ok = await this.gateway.resetProp(prop.key);
        if (!ok) allOk = false;
      }
      this.cachedState = await this.gateway.fetchProps();
      return allOk;
    });
  }

  public async importProps(
    diffs: PropImportDiffItem[],
    applyBoot: boolean,
    applyLive: boolean
  ): Promise<boolean> {
    return this.enqueue(async () => {
      const ok = await this.gateway.importProps(diffs, applyBoot, applyLive);
      if (ok) {
        this.cachedState = await this.gateway.fetchProps();
      }
      return ok;
    });
  }

  public computeDiffs(importedText: string, state: PropsState): PropImportDiffItem[] {
    return computeImportDiffs(parsePropsText(importedText), state);
  }

  public exportProps(includeAll: boolean): string {
    const state = this.cachedState;
    if (!state) return '';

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
}

export const propsEngine = new PropsModule();
export { PropsModule as PropsEngine };
export default propsEngine;
