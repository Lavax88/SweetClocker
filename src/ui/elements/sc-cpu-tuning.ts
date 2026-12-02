import { LitElement, html, nothing } from 'lit';
import type { M3eBottomSheetElement } from '@m3e/web/bottom-sheet';
import type { M3eSelectionListElement } from '@m3e/web/list';
import type { CpuConfigLimits, TelemetrySnapshot } from '../../telemetry/types';
import { hardwareEngine } from '../../telemetry/hardwareEngine';
import { appState } from '../../state/appState';
import { formatFreqMHz } from '../formatters';
import { overlayCoordinator } from '../overlayCoordinator';
import { showConfirmDialog } from '../components/confirmDialog';
import { toast } from '../feedback';

export interface ClusterConfig {
  id: string;
  name: string;
  clusterLabel: string;
  policy: string;
  cpus: number[];
  sweetclockMax: number;
  defaultMin: number;
  fallbackHwMax: number;
  fallbackAvail: number[];
}

export const CLUSTERS_CONFIG: ClusterConfig[] = [
  {
    id: 'cluster-0',
    name: 'Cluster 0 (CPUs 0-1)',
    clusterLabel: 'LITTLE',
    policy: 'policy0',
    cpus: [0, 1],
    sweetclockMax: 1286400,
    defaultMin: 364800,
    fallbackHwMax: 2016000,
    fallbackAvail: [
      364800, 441600, 614400, 748800, 883200, 979200, 1075200, 1190400, 1286400, 1401600,
      1516800, 1632000, 1785600, 1900800, 2016000
    ]
  },
  {
    id: 'cluster-1',
    name: 'Cluster 1 (CPUs 2-4)',
    clusterLabel: 'BIG 1',
    policy: 'policy2',
    cpus: [2, 3, 4],
    sweetclockMax: 1920000,
    defaultMin: 480000,
    fallbackHwMax: 3014400,
    fallbackAvail: [
      480000, 633600, 787200, 940800, 1056000, 1190400, 1286400, 1401600, 1516800, 1632000,
      1728000, 1824000, 1920000, 2073600, 2208000, 2323200, 2438400, 2515200, 2611200,
      2707200, 2803200, 2918400, 3014400
    ]
  },
  {
    id: 'cluster-2',
    name: 'Cluster 2 (CPUs 5-6)',
    clusterLabel: 'BIG 2',
    policy: 'policy5',
    cpus: [5, 6],
    sweetclockMax: 1920000,
    defaultMin: 480000,
    fallbackHwMax: 2803200,
    fallbackAvail: [
      480000, 633600, 787200, 940800, 1056000, 1190400, 1286400, 1401600, 1516800, 1632000,
      1728000, 1824000, 1920000, 2073600, 2208000, 2323200, 2438400, 2515200, 2611200,
      2707200, 2803200
    ]
  },
  {
    id: 'cluster-3',
    name: 'Cluster 3 (CPU 7)',
    clusterLabel: 'PRIME',
    policy: 'policy7',
    cpus: [7],
    sweetclockMax: 2515200,
    defaultMin: 480000,
    fallbackHwMax: 3206400,
    fallbackAvail: [
      480000, 633600, 787200, 960000, 1094400, 1228800, 1363200, 1478400, 1670400, 1785600,
      1920000, 2054400, 2169600, 2284800, 2400000, 2515200, 2630400, 2745600, 2841600,
      2956800, 3072000, 3206400
    ]
  }
];

interface PickerState {
  kind: 'freq' | 'gov';
  clusterId: string;
  field: 'min' | 'max' | 'gov';
  title: string;
  subtitle: string;
  options: Array<{ value: string; label: string; badge?: 'sweet' | 'hwmax' | 'recommended' }>;
  selectedValue: string;
}

export class ScCpuTuning extends LitElement {
  static properties = {
    telemetry: { type: Object },
    drafts: { type: Object },
    picker: { type: Object }
  };

  declare telemetry: TelemetrySnapshot | null;
  declare drafts: Record<string, { min?: number; max?: number; gov?: string }>;
  declare picker: PickerState | null;

  private unsubscribe: (() => void) | null = null;
  private releasePickerOverlay: (() => void) | null = null;

  constructor() {
    super();
    this.telemetry = appState.get('telemetry');
    this.drafts = {};
    this.picker = null;
  }

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = appState.subscribe('telemetry', (snap) => {
      this.telemetry = snap;
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private getClusterInfo(cluster: ClusterConfig) {
    const data = this.telemetry;
    const coreData = data?.cores.find((c) => c.id === cluster.cpus[0]);
    const liveMin = coreData ? coreData.minFreq : cluster.defaultMin;
    const liveMax = coreData ? coreData.maxFreq : cluster.sweetclockMax;

    const polData = data?.clusters[cluster.policy];
    const liveGov = polData?.governor ?? coreData?.governor ?? 'schedutil';
    const availGovs =
      polData && polData.availGovs.length > 0
        ? [...polData.availGovs]
        : ['schedutil', 'performance', 'powersave', 'userspace', 'ondemand', 'conservative'];

    let avail =
      polData && polData.availFreqs.length > 0
        ? [...polData.availFreqs]
        : [...cluster.fallbackAvail];
    const lastAvailFreq = avail[avail.length - 1];
    const realHwMax =
      polData && polData.hwMax > 0
        ? Math.max(polData.hwMax, lastAvailFreq ?? cluster.fallbackHwMax)
        : lastAvailFreq ?? cluster.fallbackHwMax;

    if (realHwMax > 0) avail = avail.filter((f) => f <= realHwMax);
    if (!avail.includes(liveMin)) avail.push(liveMin);
    if (!avail.includes(liveMax) && liveMax <= realHwMax) avail.push(liveMax);
    if (!avail.includes(cluster.sweetclockMax) && cluster.sweetclockMax <= realHwMax) {
      avail.push(cluster.sweetclockMax);
    }
    avail = Array.from(new Set(avail)).sort((a, b) => a - b);
    const hwMax = avail[avail.length - 1] ?? realHwMax;

    const draft = this.drafts[cluster.id];
    const selectedMin = draft?.min ?? liveMin;
    const selectedMax = draft?.max ?? liveMax;
    const selectedGov = draft?.gov ?? liveGov;

    return {
      liveMin,
      liveMax,
      liveGov,
      selectedMin,
      selectedMax,
      selectedGov,
      availGovs,
      availFreqs: avail,
      hwMax
    };
  }

  private openGovPicker(cluster: ClusterConfig): void {
    const info = this.getClusterInfo(cluster);
    const hasWalt = info.availGovs.includes('walt');
    this.picker = {
      kind: 'gov',
      clusterId: cluster.id,
      field: 'gov',
      title: 'Select Governor',
      subtitle: `${cluster.name} (${cluster.clusterLabel})`,
      selectedValue: info.selectedGov,
      options: info.availGovs.map((gov) => ({
        value: gov,
        label: gov,
        badge: hasWalt
          ? gov === 'walt'
            ? 'recommended'
            : undefined
          : gov === 'schedutil'
            ? 'recommended'
            : undefined
      }))
    };
    this.showPickerSheet();
  }

  private openFreqPicker(cluster: ClusterConfig, field: 'min' | 'max'): void {
    const info = this.getClusterInfo(cluster);
    const current = field === 'min' ? info.selectedMin : info.selectedMax;
    this.picker = {
      kind: 'freq',
      clusterId: cluster.id,
      field,
      title: field === 'min' ? 'Select Min Frequency' : 'Select Max Frequency',
      subtitle: `${cluster.name} (${cluster.clusterLabel})`,
      selectedValue: String(current),
      options: info.availFreqs.map((freq) => ({
        value: String(freq),
        label: formatFreqMHz(freq),
        badge:
          freq === cluster.sweetclockMax
            ? 'sweet'
            : freq === info.hwMax
              ? 'hwmax'
              : undefined
      }))
    };
    this.showPickerSheet();
  }

  private showPickerSheet(): void {
    void this.updateComplete.then(() => {
      const sheet = this.querySelector<M3eBottomSheetElement>('#cpu-picker-sheet');
      if (!sheet) return;
      this.releasePickerOverlay = overlayCoordinator.push('cpu-picker-sheet', () => {
        this.releasePickerOverlay = null;
        if (sheet.open) sheet.hide();
      });
      sheet.show(0);
    });
  }

  private onPickerClosed(): void {
    const release = this.releasePickerOverlay;
    this.releasePickerOverlay = null;
    if (release) release();
  }

  private onPickerSelect(event: Event): void {
    if (!this.picker) return;
    const list = event.currentTarget as M3eSelectionListElement;
    const raw = list.value;
    const val = Array.isArray(raw) ? raw[0] : raw;
    if (!val) return;

    const { clusterId, field } = this.picker;
    const prev = this.drafts[clusterId] ?? {};
    const updated =
      field === 'gov'
        ? { ...prev, gov: val }
        : field === 'min'
          ? { ...prev, min: parseInt(val, 10) }
          : { ...prev, max: parseInt(val, 10) };

    this.drafts = { ...this.drafts, [clusterId]: updated };
    this.querySelector<M3eBottomSheetElement>('#cpu-picker-sheet')?.hide();
  }

  public async apply(): Promise<void> {
    const config: Record<string, CpuConfigLimits> = {};
    let leavingWalt = false;
    for (const cluster of CLUSTERS_CONFIG) {
      const info = this.getClusterInfo(cluster);
      if (info.liveGov === 'walt' && info.selectedGov !== 'walt') {
        leavingWalt = true;
      }
      config[cluster.policy] = {
        min: info.selectedMin,
        max: info.selectedMax,
        gov: info.selectedGov
      };
    }

    if (leavingWalt) {
      const confirmed = await showConfirmDialog({
        title: 'Switch Governor Away From WALT?',
        message:
          'Switching away from walt removes kernel WALT sysfs nodes. SweetClocker will dynamically sanitize /vendor/etc/powerhint.json (disabling WALT power hints) and restart PowerHAL to prevent libperfmgr errors. Switching back to walt restores stock hints.',
        confirmLabel: 'Switch & Apply',
        cancelLabel: 'Cancel'
      });
      if (!confirmed) return;
    }

    toast('Applying CPU configuration...');
    try {
      const snap = await hardwareEngine.reconcile({ cpu: config });
      this.drafts = {};
      appState.set('telemetry', snap);
      toast('CPU configuration applied!');
    } catch (err) {
      console.error('Failed to apply CPU configuration:', err);
      toast('Failed to apply CPU configuration');
    }
  }

  public async reset(): Promise<void> {
    toast('Resetting CPU to sweetclocks...');
    try {
      const snap = await hardwareEngine.reset('sweetclock');
      this.drafts = {};
      appState.set('telemetry', snap);
      toast('CPU reset to sweetclocks!');
    } catch (err) {
      console.error('Failed to reset CPU configuration:', err);
      toast('Failed to reset CPU configuration');
    }
  }

  override render() {
    if (!this.telemetry) {
      return html`
        <div class="tuning-grid" id="tuning-grid">
          <m3e-skeleton shape="rounded" class="skeleton-tuning-card"></m3e-skeleton>
          <m3e-skeleton shape="rounded" class="skeleton-tuning-card"></m3e-skeleton>
        </div>
      `;
    }

    return html`
      <div class="tuning-grid" id="tuning-grid">
        ${CLUSTERS_CONFIG.map((cluster) => {
          const info = this.getClusterInfo(cluster);
          return html`
            <m3e-card variant="elevated" class="tuning-card" data-cluster-id=${cluster.id}>
              <div slot="content" class="tuning-card-inner">
                <div class="tuning-card-header">
                  <span class="tuning-card-title">${cluster.name}</span>
                  <m3e-badge size="large" class="cluster-badge">${cluster.clusterLabel}</m3e-badge>
                </div>

                <div class="tuning-stats-row">
                  <span>Active</span>
                  <span class="tuning-stat-val" id="${cluster.id}-active-lbl">
                    ${formatFreqMHz(info.liveMin)} – ${formatFreqMHz(info.liveMax)} [${info.liveGov}]
                  </span>
                </div>

                <m3e-action-list variant="segmented">
                  <m3e-list-action
                    id="${cluster.id}-gov-trigger"
                    @click=${() => this.openGovPicker(cluster)}
                  >
                    Governor
                    <span slot="supporting-text" id="${cluster.id}-gov-val">${info.selectedGov}</span>
                    <m3e-icon slot="trailing" name="arrow_drop_down"></m3e-icon>
                  </m3e-list-action>

                  <m3e-list-action
                    id="${cluster.id}-min-trigger"
                    @click=${() => this.openFreqPicker(cluster, 'min')}
                  >
                    Min Frequency
                    <span slot="supporting-text" id="${cluster.id}-min-val">${formatFreqMHz(info.selectedMin)}</span>
                    <m3e-icon slot="trailing" name="arrow_drop_down"></m3e-icon>
                  </m3e-list-action>

                  <m3e-list-action
                    id="${cluster.id}-max-trigger"
                    @click=${() => this.openFreqPicker(cluster, 'max')}
                  >
                    Max Frequency
                    <span slot="supporting-text" id="${cluster.id}-max-val">${formatFreqMHz(info.selectedMax)}</span>
                    <span slot="trailing" id="${cluster.id}-max-badge" style="display: inline-flex; align-items: center; gap: 6px;">
                      ${info.selectedMax === cluster.sweetclockMax
                        ? html`<m3e-badge size="large" class="m3e-tag-modified">★ Sweetclock</m3e-badge>`
                        : info.selectedMax === info.hwMax
                          ? html`<m3e-badge size="large" class="m3e-tag-ro">HW Max</m3e-badge>`
                          : nothing}
                      <m3e-icon name="arrow_drop_down"></m3e-icon>
                    </span>
                  </m3e-list-action>
                </m3e-action-list>
              </div>
            </m3e-card>
          `;
        })}
      </div>

      <m3e-bottom-sheet
        id="cpu-picker-sheet"
        modal
        handle
        hideable
        detents="fit full"
        @closed=${this.onPickerClosed}
      >
        <m3e-heading slot="header" variant="title" size="large">
          ${this.picker?.title ?? 'Select'}
        </m3e-heading>
        <div class="sheet-body-stack">
          <span class="sheet-subtitle">${this.picker?.subtitle ?? ''}</span>
          <m3e-selection-list variant="segmented" @change=${this.onPickerSelect}>
            ${(this.picker?.options ?? []).map(
              (opt) => html`
                <m3e-list-option
                  value=${opt.value}
                  ?selected=${opt.value === this.picker?.selectedValue}
                >
                  ${opt.label}
                  ${opt.badge === 'sweet'
                    ? html`<span slot="trailing"><m3e-badge size="large" class="m3e-tag-modified">★ Sweetclock</m3e-badge></span>`
                    : opt.badge === 'hwmax'
                      ? html`<span slot="trailing"><m3e-badge size="large" class="m3e-tag-ro">HW Max</m3e-badge></span>`
                      : opt.badge === 'recommended'
                        ? html`<span slot="trailing"><m3e-badge size="large" class="m3e-tag-modified">Recommended</m3e-badge></span>`
                        : nothing}
                </m3e-list-option>
              `
            )}
          </m3e-selection-list>
        </div>
      </m3e-bottom-sheet>
    `;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('sc-cpu-tuning')) {
  customElements.define('sc-cpu-tuning', ScCpuTuning);
}
