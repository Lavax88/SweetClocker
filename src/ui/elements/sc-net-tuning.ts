import { LitElement, html, nothing } from 'lit';
import type { M3eSelectionListElement } from '@m3e/web/list';
import type { M3eSwitchElement } from '@m3e/web/switch';
import type { NetStats } from '../../telemetry/types';
import { hardwareEngine } from '../../telemetry/hardwareEngine';
import { askApplyBoot } from '../components/dialog';
import { toast } from '../feedback';

const TCP_ALGO_DESCRIPTIONS: Record<string, string> = {
  bbr: 'Google BBR: Model-based congestion control optimizing throughput and latency over Wi-Fi and mobile networks.',
  cubic: 'CUBIC: Window-based congestion control designed for high-bandwidth, high-latency networks.',
  reno: 'TCP Reno: Traditional loss-based additive-increase / multiplicative-decrease (AIMD) algorithm.',
  bic: 'BIC: Binary Increase Congestion control for networks with large delay-bandwidth product.',
  westwood: 'TCP Westwood: Bandwidth-estimation algorithm for lossy wireless environments.',
  westwoodplus: 'TCP Westwood+: Improved Westwood with enhanced RTT estimation.',
  fq_codel: 'FQ-CoDel: Fair Queuing with Controlled Delay packet scheduler.',
  dctcp: 'DCTCP: Data Center TCP utilizing Explicit Congestion Notification (ECN).',
  vegas: 'TCP Vegas: Delay-based congestion avoidance measuring RTT variations.',
  scalable: 'Scalable TCP: Algorithm designed for gigabit wide-area networks.'
};

function getAlgoDescription(algo: string): string {
  return (
    TCP_ALGO_DESCRIPTIONS[algo.toLowerCase()] ??
    `Kernel-provided TCP congestion control module (${algo}).`
  );
}

export class ScNetTuning extends LitElement {
  static properties = {
    netStats: { type: Object },
    enabled: { type: Boolean },
    loading: { type: Boolean },
    selectedAlgo: { type: String }
  };

  declare netStats: NetStats | null;
  declare enabled: boolean;
  declare loading: boolean;
  declare selectedAlgo: string;

  constructor() {
    super();
    this.netStats = null;
    this.enabled = false;
    this.loading = false;
    this.selectedAlgo = '';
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
      const data = await hardwareEngine.fetchNetStats();
      this.netStats = data;
      if (data) {
        this.enabled =
          userEnabledOverride !== null ? userEnabledOverride : data.enabled || this.enabled;
        this.selectedAlgo = data.customAlgo || data.currentAlgo || data.defaultAlgo;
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

  private onAlgoChange(event: Event): void {
    const list = event.currentTarget as M3eSelectionListElement;
    const raw = list.value;
    const val = Array.isArray(raw) ? raw[0] : raw;
    if (val) {
      this.selectedAlgo = val;
    }
  }

  public async apply(): Promise<void> {
    const algo =
      this.selectedAlgo ||
      this.netStats?.customAlgo ||
      this.netStats?.currentAlgo ||
      'cubic';

    const choice = await askApplyBoot({
      title: 'Apply at Boot?',
      message: `Do you want to re-apply TCP congestion control (${algo}) on system boot, or only apply it for the current session?`
    });
    if (choice === null) return;

    toast('Applying TCP congestion control...');
    try {
      await hardwareEngine.reconcile({
        net: { algo, applyBoot: choice, enabled: this.enabled }
      });
      toast(
        choice
          ? `TCP ${algo} applied and saved to boot!`
          : `TCP ${algo} applied for current session!`
      );
      await this.loadStats();
    } catch (err) {
      console.error('Failed to apply network configuration:', err);
      toast('Failed to apply network configuration');
    }
  }

  public async reset(): Promise<void> {
    toast('Resetting TCP congestion control to default...');
    try {
      await hardwareEngine.reset('net');
      toast('TCP congestion control reset to default system value!');
      await this.loadStats();
    } catch (err) {
      console.error('Failed to reset network configuration:', err);
      toast('Failed to reset network configuration');
    }
  }

  override render() {
    const data = this.netStats;
    const activeAlgo = this.selectedAlgo || data?.customAlgo || data?.currentAlgo || data?.defaultAlgo || '';

    return html`
      <m3e-list variant="segmented">
        <m3e-list-item>
          Enable Network Tuning
          <span slot="supporting-text">Enable TCP congestion control customization</span>
          <m3e-switch
            slot="trailing"
            id="net-enable-toggle"
            icons="both"
            ?checked=${this.enabled}
            @change=${this.onToggleChange}
          ></m3e-switch>
        </m3e-list-item>
      </m3e-list>

      <div class="tuning-grid" id="net-tuning-grid">
        ${this.loading && !data
          ? html`<div class="grid-placeholder">Querying kernel TCP congestion controls…</div>`
          : !data
            ? html`<div class="grid-placeholder">Failed to query kernel TCP congestion controls.</div>`
            : !this.enabled
              ? html`<div class="grid-placeholder">Network Tuning is disabled. Turn ON the switch above to inspect and customize TCP congestion controls.</div>`
              : html`
                  <m3e-card variant="elevated" class="tuning-card net-card">
                    <div slot="content" class="tuning-card-inner">
                      <div class="tuning-card-header">
                        <span class="tuning-card-title">/proc/sys/net/ipv4/tcp_congestion_control</span>
                      </div>
                      <div class="tuning-stats-row">
                        <span>Active</span>
                        <span class="tuning-stat-val" id="net-active-lbl">
                          ${data.currentAlgo} ${data.currentAlgo === data.defaultAlgo ? '(Default)' : ''}
                        </span>
                      </div>
                      <m3e-selection-list
                        id="net-algo-radio-list"
                        variant="segmented"
                        @change=${this.onAlgoChange}
                      >
                        ${data.availAlgos.map((algo) => {
                          const isSelected = algo === activeAlgo;
                          const isDefault = algo === data.defaultAlgo;
                          return html`
                            <m3e-list-option value=${algo} ?selected=${isSelected}>
                              ${algo}
                              <span slot="supporting-text">${getAlgoDescription(algo)}</span>
                              ${isDefault
                                ? html`<m3e-badge slot="trailing" size="large" class="m3e-tag-boot">Default</m3e-badge>`
                                : nothing}
                            </m3e-list-option>
                          `;
                        })}
                      </m3e-selection-list>
                    </div>
                  </m3e-card>
                `}
      </div>
    `;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('sc-net-tuning')) {
  customElements.define('sc-net-tuning', ScNetTuning);
}
