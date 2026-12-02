// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

if (typeof HTMLElement !== 'undefined' && !HTMLElement.prototype.attachInternals) {
  HTMLElement.prototype.attachInternals = function () {
    return {
      states: new Set<string>(),
      setFormValue: () => {},
      setValidity: () => {},
      checkValidity: () => true,
      reportValidity: () => true,
      validationMessage: '',
      validity: {} as ValidityState,
      willValidate: false,
      form: null,
      labels: [] as unknown as NodeListOf<HTMLLabelElement>,
      shadowRoot: null
    } as unknown as ElementInternals;
  };
}

import { appState } from '../../state/appState';
import { hardwareEngine } from '../../telemetry/hardwareEngine';
import './sc-tuning-screen';
import type { ScTuningScreen } from './sc-tuning-screen';
import type { ScCpuTuning } from './sc-cpu-tuning';
import type { ScGpuTuning } from './sc-gpu-tuning';
import type { ScIoTuning } from './sc-io-tuning';
import type { ScNetTuning } from './sc-net-tuning';
import type { TelemetrySnapshot } from '../../telemetry/types';

const MOCK_SNAPSHOT: TelemetrySnapshot = {
  cores: [
    { id: 0, cluster: 'LITTLE', governor: 'schedutil', minFreq: 364800, curFreq: 883200, maxFreq: 1286400, usage: 25, temp: 38 }
  ],
  clusters: {
    policy0: {
      policyId: 'policy0',
      governor: 'schedutil',
      availGovs: ['schedutil', 'performance'],
      availFreqs: [364800, 1286400],
      hwMin: 364800,
      hwMax: 2016000
    }
  },
  gpu: {
    model: 'Adreno 830',
    governor: 'msm-adreno-tz',
    minFreq: 264,
    curFreq: 443,
    maxFreq: 937,
    hwMin: 264,
    hwMax: 1100,
    usage: 15,
    temp: 39,
    availFreqs: [264, 443, 937, 1100],
    availGovs: ['msm-adreno-tz', 'performance']
  },
  totalLoad: 20,
  serviceRunning: true,
  bypassActive: false
};

describe('sc-tuning-screen & scoped resets', () => {
  let el: ScTuningScreen;

  beforeEach(() => {
    appState.set('activeTab', 'page-tuning');
    appState.set('currentTuningSubView', 'hub');
    appState.set('telemetry', MOCK_SNAPSHOT);
    appState.set('hardwareCapabilities', { socSupported: true, forceBypass: false });

    el = document.createElement('sc-tuning-screen') as ScTuningScreen;
    document.body.appendChild(el);
  });

  afterEach(() => {
    el.remove();
    vi.restoreAllMocks();
  });

  it('shows non-SM8735 callout, disables CPU/GPU, and keeps I/O & Net enabled', async () => {
    appState.set('hardwareCapabilities', { socSupported: false, forceBypass: false });
    await el.updateComplete;

    const callout = el.querySelector('#non-sm8735-callout');
    expect(callout).not.toBeNull();

    const cpuItem = el.querySelector('[data-tune-feature="performance-profile"]');
    const gpuItem = el.querySelector('[data-tune-feature="gpu-clocks"]');
    const ioItem = el.querySelector('[data-tune-feature="io-management"]');
    const netItem = el.querySelector('[data-tune-feature="network-management"]');

    expect(cpuItem?.hasAttribute('disabled')).toBe(true);
    expect(cpuItem?.classList.contains('tune-item-disabled')).toBe(true);
    expect(gpuItem?.hasAttribute('disabled')).toBe(true);
    expect(gpuItem?.classList.contains('tune-item-disabled')).toBe(true);

    expect(ioItem?.hasAttribute('disabled')).toBe(false);
    expect(netItem?.hasAttribute('disabled')).toBe(false);

    // Clicking disabled CPU item must not navigate away from hub
    (cpuItem as HTMLElement).click();
    expect(appState.get('currentTuningSubView')).toBe('hub');

    // Clicking enabled I/O item navigates to io-management
    (ioItem as HTMLElement).click();
    expect(appState.get('currentTuningSubView')).toBe('io-management');
  });

  it('unlocks CPU/GPU when Force Bypass is clicked', async () => {
    const reconcileSpy = vi
      .spyOn(hardwareEngine, 'reconcile')
      .mockResolvedValue(MOCK_SNAPSHOT);

    appState.set('hardwareCapabilities', { socSupported: false, forceBypass: false });
    await el.updateComplete;

    const bypassBtn = el.querySelector<HTMLElement>('#force-bypass-btn');
    expect(bypassBtn).not.toBeNull();
    bypassBtn!.click();

    await vi.waitFor(() => {
      expect(reconcileSpy).toHaveBeenCalledWith({ bypass: true });
    });
    await el.updateComplete;

    expect(appState.get('hardwareCapabilities').forceBypass).toBe(true);
    expect(el.querySelector('#non-sm8735-callout')).toBeNull();
    expect(
      el.querySelector('[data-tune-feature="performance-profile"]')?.hasAttribute('disabled')
    ).toBe(false);
  });

  it('dispatches scoped reset calls for CPU, GPU, I/O, and Net subviews', async () => {
    const resetSpy = vi.spyOn(hardwareEngine, 'reset').mockResolvedValue(MOCK_SNAPSHOT);
    vi.spyOn(hardwareEngine, 'fetchIoStats').mockResolvedValue({
      enabled: false,
      applyBoot: false,
      blocks: [],
      defaultsMap: {},
      customMap: {}
    });
    vi.spyOn(hardwareEngine, 'fetchNetStats').mockResolvedValue({
      enabled: false,
      applyBoot: false,
      currentAlgo: 'cubic',
      defaultAlgo: 'cubic',
      customAlgo: '',
      availAlgos: ['cubic', 'bbr']
    });

    appState.set('currentTuningSubView', 'cpu-clocks');
    await el.updateComplete;
    await el.querySelector<ScCpuTuning>('sc-cpu-tuning')!.reset();
    expect(resetSpy).toHaveBeenCalledWith('sweetclock');

    appState.set('currentTuningSubView', 'gpu-clocks');
    await el.updateComplete;
    await el.querySelector<ScGpuTuning>('sc-gpu-tuning')!.reset();
    expect(resetSpy).toHaveBeenCalledWith('gpu');

    appState.set('currentTuningSubView', 'io-management');
    await el.updateComplete;
    await el.querySelector<ScIoTuning>('sc-io-tuning')!.reset();
    expect(resetSpy).toHaveBeenCalledWith('io');

    appState.set('currentTuningSubView', 'net-management');
    await el.updateComplete;
    await el.querySelector<ScNetTuning>('sc-net-tuning')!.reset();
    expect(resetSpy).toHaveBeenCalledWith('net');
  });
});
