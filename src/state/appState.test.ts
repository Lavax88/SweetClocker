import { describe, it, expect, vi } from 'vitest';
import { AppStateStore } from './appState';

describe('AppStateStore', () => {
  it('initializes with hardwareCapabilities and no dead error key', () => {
    const store = new AppStateStore();
    const snap = store.getSnapshot();
    expect(snap.activeTab).toBe('page-dashboard');
    expect(snap.currentTuningSubView).toBe('hub');
    expect(snap.hardwareCapabilities).toEqual({
      socSupported: true,
      forceBypass: false
    });
    expect('error' in snap).toBe(false);
  });

  it('notifies subscribers on change and deduplicates identical updates', () => {
    const store = new AppStateStore();
    const tabListener = vi.fn();
    const unsub = store.subscribe('activeTab', tabListener);

    expect(tabListener).toHaveBeenCalledTimes(1);
    expect(tabListener).toHaveBeenLastCalledWith('page-dashboard');

    store.set('activeTab', 'page-dashboard');
    expect(tabListener).toHaveBeenCalledTimes(1);

    store.set('activeTab', 'page-tuning');
    expect(tabListener).toHaveBeenCalledTimes(2);
    expect(tabListener).toHaveBeenLastCalledWith('page-tuning');

    unsub();
    store.set('activeTab', 'page-logs');
    expect(tabListener).toHaveBeenCalledTimes(2);
  });

  it('deduplicates identical hardwareCapabilities objects', () => {
    const store = new AppStateStore();
    const capListener = vi.fn();
    store.subscribe('hardwareCapabilities', capListener, false);

    store.set('hardwareCapabilities', { socSupported: true, forceBypass: false });
    expect(capListener).not.toHaveBeenCalled();

    store.set('hardwareCapabilities', { socSupported: false, forceBypass: true });
    expect(capListener).toHaveBeenCalledTimes(1);
    expect(capListener).toHaveBeenLastCalledWith({ socSupported: false, forceBypass: true });
  });
});
