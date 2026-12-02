import { LitElement, html, nothing } from 'lit';
import type { M3eLinearProgressIndicatorElement } from '@m3e/web/progress-indicator';
import type { TelemetrySnapshot, CoreStats } from '../../telemetry/types';
import { appState } from '../../state/appState';
import { formatFreq, formatFreqShort } from '../formatters';

const smoothProgressSheet = new CSSStyleSheet();
smoothProgressSheet.replaceSync(`
  :host(:is(:state(--determinate), :--determinate)) .primary {
    transition: width 480ms cubic-bezier(0.2, 0, 0, 1);
    will-change: width;
  }
  @media (prefers-reduced-motion: reduce) {
    :host(:is(:state(--determinate), :--determinate)) .primary {
      transition: none;
    }
  }
`);

function enableSmoothProgress(el: M3eLinearProgressIndicatorElement | null): void {
  if (!el) return;
  const attach = () => {
    const sr = el.shadowRoot;
    if (sr && !sr.adoptedStyleSheets.includes(smoothProgressSheet)) {
      sr.adoptedStyleSheets = [...sr.adoptedStyleSheets, smoothProgressSheet];
    }
  };
  if (el.shadowRoot) {
    attach();
  } else if (typeof customElements !== 'undefined') {
    customElements.whenDefined('m3e-linear-progress-indicator').then(attach);
  }
}

function getTempColor(temp: number): string {
  if (temp >= 60) return 'var(--md-sys-color-error)';
  if (temp >= 45) return 'var(--md-sys-color-warning)';
  return 'var(--md-sys-color-success)';
}

function getGpuTempColor(temp: number): string {
  if (temp >= 70) return 'var(--md-sys-color-error)';
  if (temp >= 55) return 'var(--md-sys-color-warning)';
  return 'var(--md-sys-color-success)';
}

export class ScDashboardScreen extends LitElement {
  static properties = {
    telemetry: { type: Object }
  };

  declare telemetry: TelemetrySnapshot | null;
  private unsubscribe: (() => void) | null = null;

  constructor() {
    super();
    this.telemetry = appState.get('telemetry');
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

  override updated(): void {
    const indicators = this.querySelectorAll<M3eLinearProgressIndicatorElement>(
      'm3e-linear-progress-indicator'
    );
    indicators.forEach((el) => enableSmoothProgress(el));
  }

  private renderCoreCard(core: CoreStats) {
    const barUsage = Math.max(0.5, Math.min(100, core.usage));
    return html`
      <m3e-card variant="elevated" class="core-card" data-core-id=${String(core.id)}>
        <div slot="content" class="core-card-inner">
          <div class="core-header-compact">
            <div class="core-header-row">
              <span class="core-name">
                CPU ${core.id}
                <m3e-badge size="small" class="cluster-badge">${core.cluster}</m3e-badge>
              </span>
              <span class="core-temp-lbl" style="color: ${getTempColor(core.temp)};">
                ${core.temp > 0 ? `${core.temp}°C` : '—'}
              </span>
            </div>
            <div class="core-sub-row">
              <span class="core-sub-compact">${core.governor}</span>
              <span class="monitor-usage-pct">${Math.round(core.usage)}%</span>
            </div>
          </div>

          <m3e-linear-progress-indicator
            mode="determinate"
            max="100"
            .value=${barUsage}
            variant="flat"
          ></m3e-linear-progress-indicator>

          <div class="freq-compact-list">
            <span class="min-freq-val">${formatFreqShort(core.minFreq)}</span>
            <span class="cur-freq-val">${formatFreq(core.curFreq)}</span>
            <span class="max-freq-val">${formatFreqShort(core.maxFreq)}</span>
          </div>
        </div>
      </m3e-card>
    `;
  }

  override render() {
    const cores = this.telemetry?.cores ?? [];
    const gpu = this.telemetry?.gpu ?? null;
    const gpuUsage = gpu ? Math.max(0.5, Math.min(100, gpu.usage)) : 0.5;

    return html`
      <m3e-heading variant="title" size="small" emphasized>CPU Frequency &amp; Thermals</m3e-heading>
      <div class="cores-grid" id="cores-grid">
        ${cores.length === 0
          ? html`
              <m3e-skeleton shape="rounded" class="skeleton-core-card"></m3e-skeleton>
              <m3e-skeleton shape="rounded" class="skeleton-core-card"></m3e-skeleton>
              <m3e-skeleton shape="rounded" class="skeleton-core-card"></m3e-skeleton>
              <m3e-skeleton shape="rounded" class="skeleton-core-card"></m3e-skeleton>
            `
          : cores.map((core) => this.renderCoreCard(core))}
      </div>

      <m3e-heading variant="title" size="small" emphasized>GPU Frequency &amp; Thermals</m3e-heading>
      <m3e-card variant="elevated" id="gpu-card" class="gpu-card">
        <div slot="content" class="gpu-card-inner">
          <div class="gpu-card-header">
            <m3e-icon name="gpu" class="gpu-icon"></m3e-icon>
            <div class="gpu-header-rows">
              <div class="core-header-row">
                <span class="gpu-name" id="gpu-card-name">${gpu?.model || 'Adreno GPU'}</span>
                <span
                  class="gpu-temp-lbl"
                  id="gpu-temp-badge"
                  style=${gpu ? `color: ${getGpuTempColor(gpu.temp)};` : ''}
                >
                  ${gpu ? (gpu.temp > 0 ? `${gpu.temp}°C` : 'N/A') : '--°C'}
                </span>
              </div>
              <div class="core-sub-row">
                <span class="gpu-sub-compact" id="gpu-card-gov">${gpu?.governor || '--'}</span>
                <span class="monitor-usage-pct" id="gpu-usage-pct">
                  ${gpu ? `${Math.round(gpu.usage)}%` : '—'}
                </span>
              </div>
            </div>
          </div>

          <m3e-linear-progress-indicator
            id="gpu-progress-bar"
            mode="determinate"
            max="100"
            .value=${gpuUsage}
            variant="flat"
          ></m3e-linear-progress-indicator>

          <div class="gpu-freq-meta-row">
            <div class="gpu-freq-col">
              <span class="gpu-freq-limits" id="gpu-freq-min">
                ${gpu ? (gpu.minFreq > 0 ? `${gpu.minFreq} MHz` : '—') : '-- MHz'}
              </span>
              <span class="gpu-freq-label">Min</span>
            </div>
            <div class="gpu-freq-col center">
              <span class="gpu-freq-now" id="gpu-freq-now">
                ${gpu ? (gpu.curFreq > 0 ? `${gpu.curFreq} MHz` : 'Idle') : '-- MHz'}
              </span>
              <span class="gpu-freq-label">Current</span>
            </div>
            <div class="gpu-freq-col end">
              <span class="gpu-freq-limits" id="gpu-freq-max">
                ${gpu ? (gpu.maxFreq > 0 ? `${gpu.maxFreq} MHz` : '—') : '-- MHz'}
              </span>
              <span class="gpu-freq-label">Max</span>
            </div>
          </div>
        </div>
      </m3e-card>
      ${nothing}
    `;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('sc-dashboard-screen')) {
  customElements.define('sc-dashboard-screen', ScDashboardScreen);
}
