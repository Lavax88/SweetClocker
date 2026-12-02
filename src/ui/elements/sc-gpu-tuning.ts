import { LitElement, html, nothing } from 'lit';
import type { M3eBottomSheetElement } from '@m3e/web/bottom-sheet';
import type { M3eSelectionListElement } from '@m3e/web/list';
import type { M3eCheckboxElement } from '@m3e/web/checkbox';
import type { GpuConfigLimits, TelemetrySnapshot } from '../../telemetry/types';
import { hardwareEngine } from '../../telemetry/hardwareEngine';
import { appState } from '../../state/appState';
import { showGpuWarningDialog } from '../components/dialog';
import { overlayCoordinator } from '../overlayCoordinator';
import { toast } from '../feedback';

const GPU_ACK_KEY = 'sweetclocker_gpu_acknowledged';

interface GpuPickerState {
  field: 'min' | 'max' | 'gov';
  title: string;
  subtitle: string;
  options: Array<{ value: string; label: string; badge?: 'default' | 'hwmax' }>;
  selectedValue: string;
}

export class ScGpuTuning extends LitElement {
  static properties = {
    telemetry: { type: Object },
    acknowledged: { type: Boolean },
    draftMin: { type: Number },
    draftMax: { type: Number },
    draftGov: { type: String },
    picker: { type: Object }
  };

  declare telemetry: TelemetrySnapshot | null;
  declare acknowledged: boolean;
  declare draftMin: number | null;
  declare draftMax: number | null;
  declare draftGov: string | null;
  declare picker: GpuPickerState | null;

  private unsubscribe: (() => void) | null = null;
  private releasePickerOverlay: (() => void) | null = null;

  constructor() {
    super();
    this.telemetry = appState.get('telemetry');
    this.acknowledged =
      typeof localStorage !== 'undefined' && localStorage.getItem(GPU_ACK_KEY) === 'true';
    this.draftMin = null;
    this.draftMax = null;
    this.draftGov = null;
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

  private getGpuInfo() {
    const gpuData = this.telemetry?.gpu;
    const liveMin = gpuData?.minFreq || 264;
    const liveMax = gpuData?.maxFreq || 937;
    const liveGov = gpuData?.governor || 'msm-adreno-tz';
    const availGovs =
      gpuData && gpuData.availGovs.length > 0
        ? gpuData.availGovs
        : ['msm-adreno-tz', 'performance', 'powersave', 'userspace', 'simple_ondemand', 'bw_hwmon'];
    const availFreqs =
      gpuData && gpuData.availFreqs.length > 0
        ? gpuData.availFreqs
        : [264, 355, 443, 540, 650, 738, 855, 937];
    const hwMax = gpuData?.hwMax || availFreqs[availFreqs.length - 1] || 937;

    return {
      model: gpuData?.model || 'Adreno GPU',
      liveMin,
      liveMax,
      liveGov,
      selectedMin: this.draftMin ?? liveMin,
      selectedMax: this.draftMax ?? liveMax,
      selectedGov: this.draftGov ?? liveGov,
      availGovs,
      availFreqs,
      hwMax
    };
  }

  private onAckChange(event: Event): void {
    const chk = event.target as M3eCheckboxElement;
    this.acknowledged = chk.checked;
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(GPU_ACK_KEY, String(this.acknowledged));
    }
  }

  private openGovPicker(): void {
    const info = this.getGpuInfo();
    this.picker = {
      field: 'gov',
      title: 'Select GPU Governor',
      subtitle: `${info.model} (Governor)`,
      selectedValue: info.selectedGov,
      options: info.availGovs.map((gov) => ({ value: gov, label: gov }))
    };
    this.showPickerSheet();
  }

  private openFreqPicker(field: 'min' | 'max'): void {
    const info = this.getGpuInfo();
    const current = field === 'min' ? info.selectedMin : info.selectedMax;
    this.picker = {
      field,
      title: field === 'min' ? 'Select GPU Min Frequency' : 'Select GPU Max Frequency',
      subtitle: `${info.model} (${field === 'min' ? 'Min Clock' : 'Max Clock'})`,
      selectedValue: String(current),
      options: info.availFreqs.map((freq) => ({
        value: String(freq),
        label: `${freq} MHz`,
        badge:
          freq === info.hwMax
            ? 'hwmax'
            : (field === 'min' && freq === 264) || (field === 'max' && freq === 937)
              ? 'default'
              : undefined
      }))
    };
    this.showPickerSheet();
  }

  private showPickerSheet(): void {
    void this.updateComplete.then(() => {
      const sheet = this.querySelector<M3eBottomSheetElement>('#gpu-picker-sheet');
      if (!sheet) return;
      this.releasePickerOverlay = overlayCoordinator.push('gpu-picker-sheet', () => {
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

    if (this.picker.field === 'gov') {
      this.draftGov = val;
    } else if (this.picker.field === 'min') {
      this.draftMin = parseInt(val, 10);
    } else {
      this.draftMax = parseInt(val, 10);
    }

    this.querySelector<M3eBottomSheetElement>('#gpu-picker-sheet')?.hide();
  }

  public async apply(): Promise<void> {
    if (!this.acknowledged) {
      toast("Please check 'I know what I am doing' before applying GPU custom clocks");
      showGpuWarningDialog();
      return;
    }

    const info = this.getGpuInfo();
    const gpuConfig: GpuConfigLimits = {
      min: info.selectedMin,
      max: info.selectedMax,
      gov: info.selectedGov
    };

    toast('Applying GPU configuration...');
    try {
      const snap = await hardwareEngine.reconcile({ gpu: gpuConfig });
      this.draftMin = null;
      this.draftMax = null;
      this.draftGov = null;
      appState.set('telemetry', snap);
      toast('GPU configuration applied!');
    } catch (err) {
      console.error('Failed to apply GPU configuration:', err);
      toast('Failed to apply GPU configuration');
    }
  }

  public async reset(): Promise<void> {
    toast('Resetting GPU to defaults...');
    try {
      const snap = await hardwareEngine.reset('gpu');
      this.draftMin = null;
      this.draftMax = null;
      this.draftGov = null;
      appState.set('telemetry', snap);
      toast('GPU reset to defaults & thermal limit!');
    } catch (err) {
      console.error('Failed to reset GPU configuration:', err);
      toast('Failed to reset GPU configuration');
    }
  }

  override render() {
    const info = this.getGpuInfo();

    return html`
      <m3e-callout variant="error" id="gpu-thermal-warning-card" class="warning-callout">
        <m3e-icon slot="icon" name="warning"></m3e-icon>
        <span slot="label">Thermal Limit Warning (49°C)</span>
        <p class="warning-callout-body">
          Applying custom GPU clocks activates the MiThermal profile (<code class="code-pill">sconfig 6</code>) to increase the thermal cap to 49°C. This allows higher surface temperatures under high GPU load.
        </p>
        <div class="warning-ack-row">
          <m3e-checkbox
            id="gpu-acknowledge-checkbox"
            ?checked=${this.acknowledged}
            @change=${this.onAckChange}
          >
            I know what I am doing
          </m3e-checkbox>
        </div>
      </m3e-callout>

      <div
        class="tuning-grid ${this.acknowledged ? '' : 'gpu-controls-disabled'}"
        id="gpu-tuning-grid"
      >
        ${!this.telemetry
          ? html`<m3e-skeleton shape="rounded" class="skeleton-tuning-card"></m3e-skeleton>`
          : html`
              <m3e-card variant="elevated" class="tuning-card" data-gpu-card="true">
                <div slot="content" class="tuning-card-inner">
                  <div class="tuning-card-header">
                    <span class="tuning-card-title">${info.model}</span>
                  </div>

                  <div class="tuning-stats-row">
                    <span>Active</span>
                    <span class="tuning-stat-val" id="gpu-active-lbl">
                      ${info.liveMin} MHz – ${info.liveMax} MHz [${info.liveGov}]
                    </span>
                  </div>

                  <m3e-action-list variant="segmented">
                    <m3e-list-action id="gpu-gov-trigger" @click=${this.openGovPicker}>
                      Governor
                      <span slot="supporting-text" id="gpu-gov-val">${info.selectedGov}</span>
                      <m3e-icon slot="trailing" name="arrow_drop_down"></m3e-icon>
                    </m3e-list-action>

                    <m3e-list-action id="gpu-min-trigger" @click=${() => this.openFreqPicker('min')}>
                      Min Frequency
                      <span slot="supporting-text" id="gpu-min-val">${info.selectedMin} MHz</span>
                      <span slot="trailing" id="gpu-min-badge" style="display: inline-flex; align-items: center; gap: 6px;">
                        ${info.selectedMin === 264
                          ? html`<m3e-badge size="large" class="m3e-tag-boot">Default</m3e-badge>`
                          : nothing}
                        <m3e-icon name="arrow_drop_down"></m3e-icon>
                      </span>
                    </m3e-list-action>

                    <m3e-list-action id="gpu-max-trigger" @click=${() => this.openFreqPicker('max')}>
                      Max Frequency
                      <span slot="supporting-text" id="gpu-max-val">${info.selectedMax} MHz</span>
                      <span slot="trailing" id="gpu-max-badge" style="display: inline-flex; align-items: center; gap: 6px;">
                        ${info.selectedMax === info.hwMax
                          ? html`<m3e-badge size="large" class="m3e-tag-ro">HW Max</m3e-badge>`
                          : info.selectedMax === 937
                            ? html`<m3e-badge size="large" class="m3e-tag-boot">Default</m3e-badge>`
                            : nothing}
                        <m3e-icon name="arrow_drop_down"></m3e-icon>
                      </span>
                    </m3e-list-action>
                  </m3e-action-list>
                </div>
              </m3e-card>
            `}
      </div>

      <m3e-bottom-sheet
        id="gpu-picker-sheet"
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
                  ${opt.badge === 'default'
                    ? html`<span slot="trailing"><m3e-badge size="large" class="m3e-tag-boot">Default</m3e-badge></span>`
                    : opt.badge === 'hwmax'
                      ? html`<span slot="trailing"><m3e-badge size="large" class="m3e-tag-ro">HW Max</m3e-badge></span>`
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

if (typeof customElements !== 'undefined' && !customElements.get('sc-gpu-tuning')) {
  customElements.define('sc-gpu-tuning', ScGpuTuning);
}
