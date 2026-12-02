// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

if (typeof HTMLElement !== 'undefined') {
  if (!HTMLElement.prototype.attachInternals) {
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
  if (!HTMLElement.prototype.showPopover) {
    HTMLElement.prototype.showPopover = function () {
      this.setAttribute('popover-open', '');
    };
  }
  if (!HTMLElement.prototype.hidePopover) {
    HTMLElement.prototype.hidePopover = function () {
      this.removeAttribute('popover-open');
    };
  }
  if (!HTMLElement.prototype.getAnimations) {
    HTMLElement.prototype.getAnimations = function () {
      return [];
    };
  }
  if (!HTMLElement.prototype.animate) {
    HTMLElement.prototype.animate = function () {
      return {
        cancel: () => {},
        finish: () => {},
        play: () => {},
        pause: () => {},
        finished: Promise.resolve(),
        currentTime: 0
      } as unknown as Animation;
    };
  }
}

import '../m3e';
import './sc-tuning-screen';
import { appState } from '../../state/appState';
import { hardwareEngine } from '../../telemetry/hardwareEngine';
import type { ScTuningScreen } from './sc-tuning-screen';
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

describe('Tuning persistence across reopen', () => {
  let el: ScTuningScreen;

  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); }
    });
    localStorage.setItem('sweetclocker_hide_gpu_warning', 'true');
    appState.set('activeTab', 'page-tuning');
    appState.set('currentTuningSubView', 'hub');
    appState.set('telemetry', MOCK_SNAPSHOT);
    appState.set('hardwareCapabilities', { socSupported: true, forceBypass: false });

    el = document.createElement('sc-tuning-screen') as ScTuningScreen;
    document.body.appendChild(el);
  });

  afterEach(() => {
    el?.remove();
    vi.restoreAllMocks();
  });

  it('persists GPU "I know what I am doing" acknowledgement across subview reopen', async () => {
    el.showSubView('gpu-clocks', false);
    await el.updateComplete;

    let gpu = el.querySelector('sc-gpu-tuning') as any;
    const chk = gpu.querySelector('#gpu-acknowledge-checkbox') as any;
    chk.checked = true;
    chk.dispatchEvent(new Event('change', { bubbles: true }));
    await gpu.updateComplete;

    expect(gpu.querySelector('#gpu-tuning-grid')?.classList.contains('gpu-controls-disabled')).toBe(false);

    // Leave GPU section and reopen it
    el.showSubView('hub', false);
    await el.updateComplete;
    el.showSubView('gpu-clocks', false);
    await el.updateComplete;

    gpu = el.querySelector('sc-gpu-tuning') as any;
    expect(gpu.acknowledged).toBe(true);
    expect(gpu.querySelector('#gpu-tuning-grid')?.classList.contains('gpu-controls-disabled')).toBe(false);
  });

  it('persists I/O and Net enabled state and applied values across subview reopen', async () => {
    let ioEnabled = false;
    let ioSched = 'mq-deadline';
    vi.spyOn(hardwareEngine, 'fetchIoStats').mockImplementation(async () => {
      const customMap: Record<string, string> =
        ioEnabled && ioSched !== 'mq-deadline' ? { sda: ioSched } : {};
      return {
        enabled: ioEnabled,
        applyBoot: false,
        defaultsMap: { sda: 'mq-deadline' },
        customMap,
        blocks: [
          {
            dev: 'sda',
            active: ioSched,
            avail: ['none', 'mq-deadline', 'kyber', 'bfq'],
            defaultSched: 'mq-deadline',
            customSched: ioEnabled && ioSched !== 'mq-deadline' ? ioSched : null
          }
        ]
      };
    });

    let netEnabled = false;
    let netAlgo = 'cubic';
    vi.spyOn(hardwareEngine, 'fetchNetStats').mockImplementation(async () => ({
      enabled: netEnabled,
      applyBoot: false,
      currentAlgo: netAlgo,
      defaultAlgo: 'cubic',
      customAlgo: netEnabled ? netAlgo : null,
      availAlgos: ['cubic', 'bbr', 'reno']
    }));

    // Simulate apply updating backend state
    ioEnabled = true;
    ioSched = 'kyber';
    el.showSubView('io-management', false);
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 20));
    let io = el.querySelector('sc-io-tuning') as any;
    expect(io.enabled).toBe(true);
    expect(io.querySelector('#io-val-sda')?.textContent?.trim()).toBe('kyber');

    // Reopen I/O
    el.showSubView('hub', false);
    await el.updateComplete;
    el.showSubView('io-management', false);
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 20));
    io = el.querySelector('sc-io-tuning') as any;
    expect(io.enabled).toBe(true);
    expect(io.querySelector('#io-val-sda')?.textContent?.trim()).toBe('kyber');

    // Simulate Net applied state
    netEnabled = true;
    netAlgo = 'bbr';
    el.showSubView('net-management', false);
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 20));
    let net = el.querySelector('sc-net-tuning') as any;
    expect(net.enabled).toBe(true);
    expect(net.selectedAlgo).toBe('bbr');

    // Reopen Net
    el.showSubView('hub', false);
    await el.updateComplete;
    el.showSubView('net-management', false);
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 20));
    net = el.querySelector('sc-net-tuning') as any;
    expect(net.enabled).toBe(true);
    expect(net.selectedAlgo).toBe('bbr');
  });
});
