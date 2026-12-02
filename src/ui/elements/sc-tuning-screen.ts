import { LitElement, html, nothing } from 'lit';
import {
  appState,
  type AppTab,
  type HardwareCapabilities,
  type TuningSubView
} from '../../state/appState';
import { hardwareEngine } from '../../telemetry/hardwareEngine';
import { showGpuWarningDialog } from '../components/dialog';
import { toast } from '../feedback';
import './sc-cpu-tuning';
import './sc-gpu-tuning';
import './sc-io-tuning';
import './sc-net-tuning';
import './sc-props-screen';
import type { ScCpuTuning } from './sc-cpu-tuning';
import type { ScGpuTuning } from './sc-gpu-tuning';
import type { ScIoTuning } from './sc-io-tuning';
import type { ScNetTuning } from './sc-net-tuning';

export class ScTuningScreen extends LitElement {
  static properties = {
    activeTab: { type: String },
    subView: { type: String },
    capabilities: { type: Object }
  };

  declare activeTab: AppTab;
  declare subView: TuningSubView;
  declare capabilities: HardwareCapabilities;

  private unsubTab: (() => void) | null = null;
  private unsubSub: (() => void) | null = null;
  private unsubCaps: (() => void) | null = null;

  constructor() {
    super();
    this.activeTab = appState.get('activeTab');
    this.subView = appState.get('currentTuningSubView');
    this.capabilities = appState.get('hardwareCapabilities');
  }

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubTab = appState.subscribe('activeTab', (tab) => {
      this.activeTab = tab;
    });
    this.unsubSub = appState.subscribe('currentTuningSubView', (sub) => {
      this.subView = sub;
    });
    this.unsubCaps = appState.subscribe('hardwareCapabilities', (caps) => {
      this.capabilities = caps;
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubTab?.();
    this.unsubSub?.();
    this.unsubCaps?.();
    this.unsubTab = null;
    this.unsubSub = null;
    this.unsubCaps = null;
  }

  public showSubView(viewName: TuningSubView, pushHistory = true): void {
    const currentView = appState.get('currentTuningSubView');
    if (pushHistory && currentView !== viewName && typeof history !== 'undefined') {
      try {
        history.pushState({ subview: viewName }, '');
      } catch (_) {}
    }
    appState.set('currentTuningSubView', viewName);

    if (viewName === 'gpu-clocks') {
      showGpuWarningDialog();
    }
  }

  private async onForceBypass(): Promise<void> {
    try {
      await hardwareEngine.reconcile({ bypass: true });
      appState.set('hardwareCapabilities', {
        ...this.capabilities,
        forceBypass: true
      });
      toast('Force bypass enabled — CPU & GPU tuning unlocked');
    } catch (err) {
      console.error('Failed to enable force bypass:', err);
      toast('Failed to enable force bypass');
    }
  }

  private async onApply(): Promise<void> {
    if (this.subView === 'cpu-clocks') {
      await this.querySelector<ScCpuTuning>('sc-cpu-tuning')?.apply();
    } else if (this.subView === 'gpu-clocks') {
      await this.querySelector<ScGpuTuning>('sc-gpu-tuning')?.apply();
    } else if (this.subView === 'io-management') {
      await this.querySelector<ScIoTuning>('sc-io-tuning')?.apply();
    } else if (this.subView === 'net-management') {
      await this.querySelector<ScNetTuning>('sc-net-tuning')?.apply();
    }
  }

  private async onReset(): Promise<void> {
    if (this.subView === 'cpu-clocks') {
      await this.querySelector<ScCpuTuning>('sc-cpu-tuning')?.reset();
    } else if (this.subView === 'gpu-clocks') {
      await this.querySelector<ScGpuTuning>('sc-gpu-tuning')?.reset();
    } else if (this.subView === 'io-management') {
      await this.querySelector<ScIoTuning>('sc-io-tuning')?.reset();
    } else if (this.subView === 'net-management') {
      await this.querySelector<ScNetTuning>('sc-net-tuning')?.reset();
    }
  }

  private renderHub() {
    const cpuGpuLocked = !this.capabilities.socSupported && !this.capabilities.forceBypass;

    return html`
      <div id="tuning-hub-view" class="tuning-subview active">
        ${cpuGpuLocked
          ? html`
              <m3e-callout variant="warning" id="non-sm8735-callout">
                <m3e-icon slot="icon" name="warning"></m3e-icon>
                <span slot="label">Unsupported SoC Detected</span>
                <p class="warning-callout-body">
                  CPU &amp; GPU sweet-spot tuning is locked to Snapdragon 8s Gen 4 (SM8735). I/O Scheduler, TCP Congestion, and System Properties remain available.
                </p>
                <div class="callout-actions-row">
                  <m3e-button
                    variant="tonal"
                    class="m3e-btn-tonal"
                    id="force-bypass-btn"
                    @click=${() => this.onForceBypass()}
                  >
                    Force Bypass
                  </m3e-button>
                </div>
              </m3e-callout>
            `
          : nothing}

        <m3e-action-list variant="segmented" class="tune-list">
          <m3e-list-action
            data-tune-feature="performance-profile"
            ?disabled=${cpuGpuLocked}
            class=${cpuGpuLocked ? 'tune-item-disabled' : ''}
            @click=${() => {
              if (!cpuGpuLocked) this.showSubView('cpu-clocks', true);
            }}
          >
            <m3e-shape slot="leading" class="tune-shape-icon tune-shape-cpu" name="4-sided-cookie">
              <m3e-icon name="cpu"></m3e-icon>
            </m3e-shape>
            CPU Configuration
            <span slot="supporting-text">
              ${cpuGpuLocked
                ? 'Locked to SM8735 (enable Force Bypass to unlock)'
                : 'Cluster frequency limits & governors'}
            </span>
            <m3e-icon slot="trailing" name="chevron_right"></m3e-icon>
          </m3e-list-action>

          <m3e-list-action
            data-tune-feature="gpu-clocks"
            ?disabled=${cpuGpuLocked}
            class=${cpuGpuLocked ? 'tune-item-disabled' : ''}
            @click=${() => {
              if (!cpuGpuLocked) this.showSubView('gpu-clocks', true);
            }}
          >
            <m3e-shape slot="leading" class="tune-shape-icon tune-shape-gpu" name="sunny">
              <m3e-icon name="gpu"></m3e-icon>
            </m3e-shape>
            GPU Configuration
            <span slot="supporting-text">
              ${cpuGpuLocked
                ? 'Locked to SM8735 (enable Force Bypass to unlock)'
                : 'GPU frequency limits & governor'}
            </span>
            <m3e-icon slot="trailing" name="chevron_right"></m3e-icon>
          </m3e-list-action>

          <m3e-list-action
            data-tune-feature="io-management"
            @click=${() => this.showSubView('io-management', true)}
          >
            <m3e-shape slot="leading" class="tune-shape-icon tune-shape-io" name="flower">
              <m3e-icon name="io"></m3e-icon>
            </m3e-shape>
            I/O Management
            <span slot="supporting-text">Block device I/O schedulers</span>
            <m3e-icon slot="trailing" name="chevron_right"></m3e-icon>
          </m3e-list-action>

          <m3e-list-action
            data-tune-feature="network-management"
            @click=${() => this.showSubView('net-management', true)}
          >
            <m3e-shape slot="leading" class="tune-shape-icon tune-shape-net" name="gem">
              <m3e-icon name="network"></m3e-icon>
            </m3e-shape>
            Network Configuration
            <span slot="supporting-text">TCP congestion control</span>
            <m3e-icon slot="trailing" name="chevron_right"></m3e-icon>
          </m3e-list-action>

          <m3e-list-action
            data-tune-feature="props-management"
            @click=${() => this.showSubView('props-management', true)}
          >
            <m3e-shape slot="leading" class="tune-shape-icon tune-shape-props" name="pentagon">
              <m3e-icon name="props"></m3e-icon>
            </m3e-shape>
            System Properties
            <span slot="supporting-text">Android getprop, resetprop &amp; boot props</span>
            <m3e-icon slot="trailing" name="chevron_right"></m3e-icon>
          </m3e-list-action>
        </m3e-action-list>
      </div>
    `;
  }

  override render() {
    const showTuningFabs =
      this.activeTab === 'page-tuning' &&
      this.subView !== 'hub' &&
      this.subView !== 'props-management';

    return html`
      ${this.subView === 'hub'
        ? this.renderHub()
        : this.subView === 'cpu-clocks'
          ? html`<div id="tuning-cpu-clocks-view" class="tuning-subview active"><sc-cpu-tuning></sc-cpu-tuning></div>`
          : this.subView === 'gpu-clocks'
            ? html`<div id="tuning-gpu-clocks-view" class="tuning-subview active"><sc-gpu-tuning></sc-gpu-tuning></div>`
            : this.subView === 'io-management'
              ? html`<div id="tuning-io-view" class="tuning-subview active"><sc-io-tuning></sc-io-tuning></div>`
              : this.subView === 'net-management'
                ? html`<div id="tuning-net-view" class="tuning-subview active"><sc-net-tuning></sc-net-tuning></div>`
                : html`<div id="tuning-props-subview" class="tuning-subview active"><sc-props-screen></sc-props-screen></div>`}

      ${showTuningFabs
        ? html`
            <div class="fab-slot" id="tuning-fab-container">
              <m3e-fab
                id="reset-sweetclock-btn"
                variant="secondary"
                size="small"
                aria-label="Reset to Predefined Sweetclocks"
                @click=${() => this.onReset()}
              >
                <m3e-icon name="refresh"></m3e-icon>
              </m3e-fab>
              <m3e-fab
                id="apply-tuning-btn"
                variant="primary"
                size="medium"
                aria-label="Apply Custom Clocks"
                @click=${() => this.onApply()}
              >
                <m3e-icon name="check"></m3e-icon>
              </m3e-fab>
            </div>
          `
        : nothing}
    `;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('sc-tuning-screen')) {
  customElements.define('sc-tuning-screen', ScTuningScreen);
}
