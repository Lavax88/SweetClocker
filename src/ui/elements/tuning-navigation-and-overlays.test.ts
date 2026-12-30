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
  } else {
    // happy-dom 21 eagerly creates `finished` on Animation and rejects it on cancel(),
    // producing spurious unhandled rejections for animations whose `finished` is never awaited
    // (e.g., M3eSkeletonElement stopping motion in disconnectedCallback).
    const nativeAnimate = HTMLElement.prototype.animate;
    HTMLElement.prototype.animate = function (...args) {
      const animation = nativeAnimate.apply(this, args);
      animation?.finished?.catch(() => {});
      return animation;
    };
  }
}
if (typeof document !== 'undefined' && typeof Document !== 'undefined' && !(document instanceof Document)) {
  // happy-dom 21 makes window.Document a subclass separate from the base Document that
  // HTMLDocument extends, so `document instanceof Document` evaluates to false.
  const baseDocument = Object.getPrototypeOf(Document);
  if (typeof baseDocument === 'function' && (document as unknown) instanceof baseDocument) {
    (globalThis as unknown as { Document: typeof Document }).Document = baseDocument;
  }
}
if (typeof document !== 'undefined' && !('timeline' in document)) {
  Object.defineProperty(document, 'timeline', {
    value: { currentTime: 0 },
    configurable: true
  });
}

import '../m3e';
import './sc-app-shell';
import { appState } from '../../state/appState';
import { hardwareEngine } from '../../telemetry/hardwareEngine';
import { propsEngine } from '../../telemetry/propsEngine';
import { overlayCoordinator } from '../overlayCoordinator';
import type { ScAppShell } from './sc-app-shell';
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

const flushAll = async () => {
  await new Promise((r) => setTimeout(r, 30));
};

describe('Tuning section bug reproducer', () => {
  let shell: ScAppShell;

  beforeEach(async () => {
    vi.spyOn(window.history, 'back').mockImplementation(() => {
      setTimeout(() => {
        window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
      }, 0);
    });
    if (typeof localStorage?.clear === 'function') {
      localStorage.clear();
    } else {
      const store = new Map<string, string>();
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, String(v)); },
        removeItem: (k: string) => { store.delete(k); },
        clear: () => { store.clear(); }
      });
    }
    overlayCoordinator.clear();
    vi.spyOn(hardwareEngine, 'query').mockResolvedValue(MOCK_SNAPSHOT);
    vi.spyOn(hardwareEngine, 'observe').mockImplementation((_scope, cb) => {
      cb(MOCK_SNAPSHOT);
      return () => {};
    });
    vi.spyOn(hardwareEngine, 'resume').mockImplementation(() => {});
    vi.spyOn(hardwareEngine, 'pause').mockImplementation(() => {});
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
    vi.spyOn(propsEngine, 'fetchProps').mockResolvedValue({
      props: [
        {
          key: 'ro.build.display.id',
          value: 'test',
          defaultValue: 'test',
          customValue: null,
          applyBoot: false,
          isModified: false,
          isCustom: false,
          isReadOnly: true
        },
        {
          key: 'persist.sys.test',
          value: '1',
          defaultValue: '0',
          customValue: '1',
          applyBoot: true,
          isModified: true,
          isCustom: false,
          isReadOnly: false
        }
      ],
      defaultsMap: { 'ro.build.display.id': 'test', 'persist.sys.test': '0' },
      customMap: { 'persist.sys.test': '1' },
      bootMap: { 'persist.sys.test': '1' }
    });

    appState.set('activeTab', 'page-tuning');
    appState.set('currentTuningSubView', 'hub');
    appState.set('telemetry', MOCK_SNAPSHOT);
    appState.set('hardwareCapabilities', { socSupported: true, forceBypass: false });

    shell = document.createElement('sc-app-shell') as ScAppShell;
    document.body.appendChild(shell);
    await shell.updateComplete;
    await flushAll();
  });

  afterEach(() => {
    shell?.remove();
    overlayCoordinator.clear();
    vi.restoreAllMocks();
  });

  it('BUG 1: closing GPU warning dialog must NOT kick user back to tuning hub', async () => {
    const tuning = shell.querySelector('sc-tuning-screen') as any;
    tuning.showSubView('gpu-clocks');
    await tuning.updateComplete;
    await flushAll();

    expect(appState.get('currentTuningSubView')).toBe('gpu-clocks');

    const dialog = document.getElementById('gpu-warning-dialog') as any;
    expect(dialog).not.toBeNull();
    expect(dialog.open).toBe(true);

    // Dismiss the GPU warning dialog normally
    const dismissBtn = document.getElementById('gpu-warning-dialog-dismiss') as HTMLElement;
    dismissBtn.click();
    if (dialog.open && typeof dialog.hide === 'function') {
      dialog.hide('ok');
    }
    await flushAll();

    expect(appState.get('currentTuningSubView')).toBe('gpu-clocks');
  });

  it('BUG 1b: selecting an option in GPU picker sheet must NOT kick user back to tuning hub', async () => {
    localStorage.setItem('sweetclocker_hide_gpu_warning', 'true');
    const tuning = shell.querySelector('sc-tuning-screen') as any;
    tuning.showSubView('gpu-clocks');
    await tuning.updateComplete;
    await flushAll();

    const gpu = tuning.querySelector('sc-gpu-tuning') as any;
    const minTrigger = gpu.querySelector('#gpu-min-trigger') as HTMLElement;
    minTrigger.click();
    await gpu.updateComplete;
    await flushAll();

    const sheet = gpu.querySelector('#gpu-picker-sheet') as any;
    expect(sheet.open).toBe(true);

    const opt = sheet.querySelector('m3e-list-option[value="443"]') as HTMLElement;
    opt.click();
    await gpu.updateComplete;
    await flushAll();

    expect(appState.get('currentTuningSubView')).toBe('gpu-clocks');
  });

  it('BUG 2: System props buttons (Add, Import, Export) open their sheets and stay in props-management', async () => {
    const tuning = shell.querySelector('sc-tuning-screen') as any;
    tuning.showSubView('props-management');
    await tuning.updateComplete;
    await flushAll();

    const propsScreen = tuning.querySelector('sc-props-screen') as any;
    expect(propsScreen).not.toBeNull();

    // Try clicking Import button in FAB menu
    const importBtn = propsScreen.querySelector('#fab-import-props') as HTMLElement;
    expect(importBtn).not.toBeNull();
    importBtn.click();
    await propsScreen.updateComplete;
    await flushAll();

    const importDialog = propsScreen.querySelector('#prop-import-dialog') as any;
    expect(importDialog.open).toBe(true);
    expect(appState.get('currentTuningSubView')).toBe('props-management');

    // Close import dialog
    const closeBtn = propsScreen.querySelector('#prop-import-cancel-btn') as HTMLElement;
    closeBtn.click();
    if (importDialog.open && typeof importDialog.hide === 'function') {
      importDialog.hide('cancel');
    }
    await propsScreen.updateComplete;
    await flushAll();

    expect(appState.get('currentTuningSubView')).toBe('props-management');

    // Add Prop button
    const addBtn = propsScreen.querySelector('#fab-add-prop') as HTMLElement;
    expect(addBtn).not.toBeNull();
    addBtn.click();
    await propsScreen.updateComplete;
    await flushAll();

    const editSheet = propsScreen.querySelector('#prop-edit-sheet') as any;
    expect(editSheet.open).toBe(true);
    editSheet.hide();
    await propsScreen.updateComplete;
    await flushAll();
    expect(appState.get('currentTuningSubView')).toBe('props-management');

    // Export Props button
    const exportBtn = propsScreen.querySelector('#fab-export-props') as HTMLElement;
    expect(exportBtn).not.toBeNull();
    exportBtn.click();
    await propsScreen.updateComplete;
    await flushAll();

    const exportSheet = propsScreen.querySelector('#prop-export-sheet') as any;
    expect(exportSheet.open).toBe(true);
    exportSheet.hide();
    await propsScreen.updateComplete;
    await flushAll();
    expect(appState.get('currentTuningSubView')).toBe('props-management');
  });

  it('hardware back closes open overlay first, then returns to hub on second back', async () => {
    const tuning = shell.querySelector('sc-tuning-screen') as any;
    tuning.showSubView('gpu-clocks');
    await tuning.updateComplete;
    await flushAll();

    const dialog = document.getElementById('gpu-warning-dialog') as any;
    expect(dialog.open).toBe(true);

    // First hardware back closes the dialog, stays in gpu-clocks
    window.dispatchEvent(new PopStateEvent('popstate', { state: { subview: 'gpu-clocks' } }));
    await flushAll();
    expect(dialog.open).toBe(false);
    expect(appState.get('currentTuningSubView')).toBe('gpu-clocks');

    // Second hardware back returns to hub
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    await flushAll();
    expect(appState.get('currentTuningSubView')).toBe('hub');
  });
});
