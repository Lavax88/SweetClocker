import { LitElement, html, nothing } from 'lit';
import type { M3eBottomSheetElement } from '@m3e/web/bottom-sheet';
import type { M3eSelectionListElement } from '@m3e/web/list';
import type { M3eSwitchElement } from '@m3e/web/switch';
import type { IoBlockDevice, IoStats } from '../../telemetry/types';
import { hardwareEngine } from '../../telemetry/hardwareEngine';
import { askApplyBoot } from '../components/dialog';
import { overlayCoordinator } from '../overlayCoordinator';
import { toast } from '../feedback';

interface IoPickerState {
  dev: string;
  defaultSched: string;
  avail: string[];
  selectedValue: string;
}

export class ScIoTuning extends LitElement {
  static properties = {
    ioStats: { type: Object },
    enabled: { type: Boolean },
    loading: { type: Boolean },
    drafts: { type: Object },
    picker: { type: Object }
  };

  declare ioStats: IoStats | null;
  declare enabled: boolean;
  declare loading: boolean;
  declare drafts: Record<string, string>;
  declare picker: IoPickerState | null;

  private releasePickerOverlay: (() => void) | null = null;

  constructor() {
    super();
    this.ioStats = null;
    this.enabled = false;
    this.loading = false;
    this.drafts = {};
    this.picker = null;
  }

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    void this.loadStats();
  }

  public async loadStats(userEnabledOverride: boolean | null = null): Promise<void> {
    this.loading = true;
    try {
      const data = await hardwareEngine.fetchIoStats();
      this.ioStats = data;
      if (data) {
        this.enabled =
          userEnabledOverride !== null ? userEnabledOverride : data.enabled || this.enabled;
        this.drafts = {};
      }
    } finally {
      this.loading = false;
    }
  }

  private async onToggleChange(event: Event): Promise<void> {
    const sw = event.target as M3eSwitchElement;
    this.enabled = sw.checked;
    if (this.enabled) {
      await this.loadStats(true);
    }
  }

  private openSchedPicker(blk: IoBlockDevice): void {
    const currentVal = this.drafts[blk.dev] ?? (blk.customSched || blk.active || blk.defaultSched);
    this.picker = {
      dev: blk.dev,
      defaultSched: blk.defaultSched,
      avail: blk.avail,
      selectedValue: currentVal
    };
    void this.updateComplete.then(() => {
      const sheet = this.querySelector<M3eBottomSheetElement>('#io-picker-sheet');
      if (!sheet) return;
      this.releasePickerOverlay = overlayCoordinator.push('io-picker-sheet', () => {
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

    this.drafts = { ...this.drafts, [this.picker.dev]: val };
    this.querySelector<M3eBottomSheetElement>('#io-picker-sheet')?.hide();
  }

  private getValidBlocks(): IoBlockDevice[] {
    if (!this.ioStats) return [];
    return this.ioStats.blocks.filter((b) => !b.dev.startsWith('loop') && !b.dev.startsWith('zram'));
  }

  public async apply(): Promise<void> {
    const validBlocks = this.getValidBlocks();
    const configMap: Record<string, string> = {};
    for (const blk of validBlocks) {
      configMap[blk.dev] =
        this.drafts[blk.dev] ?? (blk.customSched || blk.active || blk.defaultSched);
    }

    const choice = await askApplyBoot({
      title: 'Apply at Boot?',
      message:
        'Do you want to re-apply these custom storage schedulers on system boot, or only apply them for the current session?'
    });
    if (choice === null) return;

    toast('Applying I/O scheduler configuration...');
    try {
      await hardwareEngine.reconcile({
        io: { config: configMap, applyBoot: choice, enabled: this.enabled }
      });
      toast(
        choice
          ? 'I/O configuration applied and saved to boot!'
          : 'I/O configuration applied for current session!'
      );
      await this.loadStats();
    } catch (err) {
      console.error('Failed to apply I/O configuration:', err);
      toast('Failed to apply I/O configuration');
    }
  }

  public async reset(): Promise<void> {
    toast('Resetting I/O schedulers to defaults...');
    try {
      await hardwareEngine.reset('io');
      toast('I/O schedulers reset to default system values!');
      await this.loadStats();
    } catch (err) {
      console.error('Failed to reset I/O configuration:', err);
      toast('Failed to reset I/O configuration');
    }
  }

  override render() {
    const validBlocks = this.getValidBlocks();

    return html`
      <m3e-list variant="segmented">
        <m3e-list-item>
          Enable I/O Management
          <span slot="supporting-text">Enable block device discovery &amp; scheduler controls</span>
          <m3e-switch
            slot="trailing"
            id="io-enable-toggle"
            icons="both"
            ?checked=${this.enabled}
            @change=${this.onToggleChange}
          ></m3e-switch>
        </m3e-list-item>
      </m3e-list>

      <div class="tuning-grid" id="io-tuning-grid">
        ${this.loading && !this.ioStats
          ? html`<div class="grid-placeholder">Querying storage block devices…</div>`
          : !this.ioStats
            ? html`<div class="grid-placeholder">Failed to query storage block devices.</div>`
            : !this.enabled
              ? html`<div class="grid-placeholder">I/O Management is disabled. Turn ON the switch above to inspect and customize block device schedulers.</div>`
              : validBlocks.length === 0
                ? html`<div class="grid-placeholder">No configurable storage block devices found.</div>`
                : validBlocks.map((blk) => {
                    const activeSched =
                      this.drafts[blk.dev] ?? (blk.customSched || blk.active || blk.defaultSched);
                    const isDefault = activeSched === blk.defaultSched;
                    return html`
                      <m3e-card variant="elevated" class="tuning-card io-card" data-dev=${blk.dev}>
                        <div slot="content" class="tuning-card-inner">
                          <div class="tuning-card-header">
                            <span class="tuning-card-title">/sys/block/${blk.dev}</span>
                          </div>
                          <m3e-action-list variant="segmented">
                            <m3e-list-action
                              class="io-sched-trigger"
                              id="io-trigger-${blk.dev}"
                              @click=${() => this.openSchedPicker(blk)}
                            >
                              I/O Scheduler
                              <span slot="supporting-text" id="io-val-${blk.dev}">${activeSched}</span>
                              <span slot="trailing" id="io-badge-${blk.dev}" style="display: inline-flex; align-items: center; gap: 6px;">
                                ${isDefault
                                  ? html`<m3e-badge size="large" class="m3e-tag-boot">Default</m3e-badge>`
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
        id="io-picker-sheet"
        modal
        handle
        hideable
        detents="fit full"
        @closed=${this.onPickerClosed}
      >
        <m3e-heading slot="header" variant="title" size="large">Select I/O Scheduler</m3e-heading>
        <div class="sheet-body-stack">
          <span class="sheet-subtitle">
            ${this.picker ? `/sys/block/${this.picker.dev} (Storage Scheduler)` : ''}
          </span>
          <m3e-selection-list variant="segmented" @change=${this.onPickerSelect}>
            ${(this.picker?.avail ?? []).map(
              (sched) => html`
                <m3e-list-option
                  value=${sched}
                  ?selected=${sched === this.picker?.selectedValue}
                >
                  ${sched}
                  ${sched === this.picker?.defaultSched
                    ? html`<span slot="trailing"><m3e-badge size="large" class="m3e-tag-boot">Default</m3e-badge></span>`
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

if (typeof customElements !== 'undefined' && !customElements.get('sc-io-tuning')) {
  customElements.define('sc-io-tuning', ScIoTuning);
}
