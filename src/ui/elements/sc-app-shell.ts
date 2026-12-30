import { LitElement, html } from 'lit';
import { appState, type AppTab, type TuningSubView } from '../../state/appState';
import { getDeviceGateway } from '../../gateway';
import { hardwareEngine } from '../../telemetry/hardwareEngine';
import type { TelemetrySnapshot } from '../../telemetry/types';
import { initTheme } from '../../theme/theme';
import { initNavigation, syncNavigationState } from '../components/navigation';
import { overlayCoordinator } from '../overlayCoordinator';
import { toast } from '../feedback';
import './sc-dashboard-screen';
import './sc-tuning-screen';
import './sc-logs-screen';
import './sc-preferences-screen';
import type { ScLogsScreen } from './sc-logs-screen';

const SUBVIEW_TITLES: Record<TuningSubView, string> = {
  hub: 'SweetClocker',
  'cpu-clocks': 'CPU Configuration',
  'gpu-clocks': 'GPU Configuration',
  'io-management': 'I/O Management',
  'net-management': 'Network Configuration',
  'props-management': 'System Properties'
};

const overlayBackdropSheet = new CSSStyleSheet();
overlayBackdropSheet.replaceSync(`
  :host([modal]:popover-open)::backdrop,
  .base[open]::backdrop {
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
  }
`);

const appBarInsetSheet = new CSSStyleSheet();
appBarInsetSheet.replaceSync(`
  :host(:has(.wrapper.on-scroll)) {
    background-color: var(--m3e-app-bar-container-color-on-scroll, var(--md-sys-color-surface-container));
  }
`);

export class ScAppShell extends LitElement {
  static properties = {
    activeTab: { type: String },
    subView: { type: String },
    telemetry: { type: Object }
  };

  declare activeTab: AppTab;
  declare subView: TuningSubView;
  declare telemetry: TelemetrySnapshot | null;

  private unsubTab: (() => void) | null = null;
  private unsubSub: (() => void) | null = null;
  private unsubTel: (() => void) | null = null;
  private unsubHw: (() => void) | null = null;
  private destroyNav: (() => void) | null = null;
  private initialized = false;

  private handlePopState = (): void => {
    if (appState.get('currentTuningSubView') !== 'hub') {
      appState.set('currentTuningSubView', 'hub');
    }
  };

  constructor() {
    super();
    this.activeTab = appState.get('activeTab');
    this.subView = appState.get('currentTuningSubView');
    this.telemetry = appState.get('telemetry');
  }

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubTab = appState.subscribe('activeTab', (tab) => {
      this.activeTab = tab;
      this.syncTelemetryStream(tab);
    });
    this.unsubSub = appState.subscribe('currentTuningSubView', (sub) => {
      this.subView = sub;
    });
    this.unsubTel = appState.subscribe('telemetry', (snap) => {
      this.telemetry = snap;
    });

    overlayCoordinator.setSubviewBackHandler(this.handlePopState);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubTab?.();
    this.unsubSub?.();
    this.unsubTel?.();
    this.unsubHw?.();
    this.destroyNav?.();
    this.unsubTab = null;
    this.unsubSub = null;
    this.unsubTel = null;
    this.unsubHw = null;
    this.destroyNav = null;
    overlayCoordinator.setSubviewBackHandler(null);
  }

  override firstUpdated(): void {
    if (!this.initialized) {
      this.initialized = true;
      void this.bootstrap();
    }
  }

  override updated(): void {
    syncNavigationState(this.activeTab);
    this.enhanceShadows();
  }

  private enhanceShadows(): void {
    if (typeof customElements === 'undefined') return;
    const applySheet = (tag: string, sheet: CSSStyleSheet) => {
      customElements.whenDefined(tag).then(() => {
        document.querySelectorAll<HTMLElement>(tag).forEach((el) => {
          const sr = el.shadowRoot;
          if (sr && !sr.adoptedStyleSheets.includes(sheet)) {
            sr.adoptedStyleSheets = [...sr.adoptedStyleSheets, sheet];
          }
        });
      });
    };
    applySheet('m3e-bottom-sheet', overlayBackdropSheet);
    applySheet('m3e-dialog', overlayBackdropSheet);
    applySheet('m3e-app-bar', appBarInsetSheet);
  }

  private async revealApp(): Promise<void> {
    try {
      const themeEl = document.getElementById('app-theme') as (HTMLElement & {
        updateComplete?: Promise<unknown>;
      }) | null;

      await Promise.all([
        themeEl?.updateComplete ?? Promise.resolve(),
        this.updateComplete
      ]);

      if (typeof document !== 'undefined' && document.fonts?.ready) {
        await Promise.race([
          document.fonts.ready,
          new Promise<void>((resolve) => setTimeout(resolve, 150))
        ]);
      }

      if (typeof requestAnimationFrame === 'function') {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
    } catch (err) {
      console.warn('Initial render settle failed:', err);
    } finally {
      document.documentElement.classList.add('app-ready');
    }
  }

  private async bootstrap(): Promise<void> {
    // initTheme() applies stored theme settings synchronously before awaiting Monet lookup.
    const themePromise = initTheme();

    // Attach navigation listeners & nav-item shadow styles immediately before revealing UI.
    this.destroyNav = initNavigation((target) => this.selectTab(target));
    syncNavigationState(this.activeTab);
    this.enhanceShadows();

    await this.revealApp();

    this.syncTelemetryStream(this.activeTab);

    try {
      const [, meta] = await Promise.all([
        themePromise,
        getDeviceGateway().getDeviceMetadata()
      ]);
      if (meta.model) {
        appState.set('deviceModel', meta.model);
      }
      appState.set('hardwareCapabilities', {
        socSupported: meta.socSupported,
        forceBypass: meta.forceBypass
      });
    } catch (err) {
      console.warn('Failed to query device metadata:', err);
    }
  }

  private syncTelemetryStream(tab: AppTab): void {
    if (tab === 'page-dashboard' || tab === 'page-tuning') {
      if (!this.unsubHw) {
        this.unsubHw = hardwareEngine.observe('all', (snapshot) => {
          appState.set('telemetry', snapshot);
        });
      }
      hardwareEngine.resume();
    } else {
      hardwareEngine.pause();
    }
  }

  public selectTab(target: AppTab): void {
    const currentTab = appState.get('activeTab');
    if (target === currentTab) {
      if (target === 'page-tuning' && appState.get('currentTuningSubView') !== 'hub') {
        appState.set('currentTuningSubView', 'hub');
      }
      syncNavigationState(target);
      return;
    }

    if (typeof history !== 'undefined' && history.state?.subview) {
      try {
        history.replaceState(null, '');
      } catch (_) {}
    }

    if (target === 'page-tuning' || appState.get('currentTuningSubView') !== 'hub') {
      appState.set('currentTuningSubView', 'hub');
    }

    appState.set('activeTab', target);
    syncNavigationState(target);
  }

  private onBackClick(): void {
    if (typeof history !== 'undefined' && history.state?.subview) {
      history.back();
    } else {
      appState.set('currentTuningSubView', 'hub');
    }
  }

  private onStatusClick(): void {
    const running = this.telemetry?.serviceRunning;
    toast(running ? 'SweetClocker service is active' : 'SweetClocker service is inactive');
  }

  private async onRefreshClick(): Promise<void> {
    toast('Refreshing data...');
    if (this.activeTab === 'page-dashboard' || this.activeTab === 'page-tuning') {
      try {
        const snap = await hardwareEngine.query('all');
        appState.set('telemetry', snap);
      } catch (err) {
        console.warn('Refresh telemetry failed:', err);
      }
    } else if (this.activeTab === 'page-logs') {
      await this.querySelector<ScLogsScreen>('sc-logs-screen')?.refreshLogs();
    }
  }

  override render() {
    const inSubview = this.activeTab === 'page-tuning' && this.subView !== 'hub';
    const titleText = inSubview ? SUBVIEW_TITLES[this.subView] : 'SweetClocker';
    const running = this.telemetry?.serviceRunning;
    const statusLabel =
      this.telemetry === null ? 'Loading…' : running ? 'Active' : 'Inactive';
    const statusStyle =
      this.telemetry === null
        ? ''
        : running
          ? '--m3e-badge-container-color: var(--md-sys-color-success-container); --m3e-badge-color: var(--md-sys-color-on-success-container);'
          : '--m3e-badge-container-color: var(--md-sys-color-error-container); --m3e-badge-color: var(--md-sys-color-on-error-container);';

    return html`
      <div class="app-layout">
        <m3e-app-bar id="main-app-bar" centered scroll-behavior="elevate">
          <div slot="leading" id="app-bar-leading">
            <m3e-icon-button
              id="subview-back-btn"
              style="display: ${inSubview ? 'inline-flex' : 'none'};"
              aria-label="Back to Tuning Hub"
              @click=${this.onBackClick}
            >
              <m3e-icon name="arrow_back"></m3e-icon>
            </m3e-icon-button>
            <m3e-badge
              id="service-status"
              size="large"
              class="m3e-tag-boot"
              style="display: ${inSubview ? 'none' : 'inline-flex'}; ${statusStyle}"
              @click=${this.onStatusClick}
            >
              ${statusLabel}
            </m3e-badge>
          </div>

          <span slot="title" id="app-bar-title" class="app-bar-brand">
            <m3e-icon
              id="app-bar-brand-icon"
              name="lightning"
              style="display: ${inSubview ? 'none' : 'inline-flex'};"
            ></m3e-icon>
            <span id="app-bar-title-text">${titleText}</span>
          </span>

          <m3e-icon-button
            slot="trailing"
            id="refresh-btn"
            variant="standard"
            aria-label="Refresh"
            @click=${this.onRefreshClick}
          >
            <m3e-icon name="refresh"></m3e-icon>
          </m3e-icon-button>
        </m3e-app-bar>

        <main class="content-container">
          <m3e-slide id="main-pager" selected-index="0">
            <section
              id="page-dashboard"
              class="page-section ${this.activeTab === 'page-dashboard' ? 'active' : ''}"
            >
              <sc-dashboard-screen></sc-dashboard-screen>
            </section>

            <section
              id="page-tuning"
              class="page-section ${this.activeTab === 'page-tuning' ? 'active' : ''}"
            >
              <sc-tuning-screen></sc-tuning-screen>
            </section>

            <section
              id="page-logs"
              class="page-section ${this.activeTab === 'page-logs' ? 'active' : ''}"
            >
              <sc-logs-screen></sc-logs-screen>
            </section>

            <section
              id="page-preferences"
              class="page-section ${this.activeTab === 'page-preferences' ? 'active' : ''}"
            >
              <sc-preferences-screen></sc-preferences-screen>
            </section>
          </m3e-slide>
        </main>

        <m3e-nav-bar id="main-nav-bar" mode="compact">
          <m3e-nav-item data-target="page-dashboard" ?selected=${this.activeTab === 'page-dashboard'}>
            <m3e-icon slot="icon" name="home"></m3e-icon>
            <m3e-icon slot="selected-icon" name="home" filled></m3e-icon>
            Home
          </m3e-nav-item>
          <m3e-nav-item data-target="page-tuning" ?selected=${this.activeTab === 'page-tuning'}>
            <m3e-icon slot="icon" name="tune"></m3e-icon>
            <m3e-icon slot="selected-icon" name="tune" filled></m3e-icon>
            Tuning
          </m3e-nav-item>
          <m3e-nav-item data-target="page-logs" ?selected=${this.activeTab === 'page-logs'}>
            <m3e-icon slot="icon" name="description"></m3e-icon>
            <m3e-icon slot="selected-icon" name="description" filled></m3e-icon>
            Logs
          </m3e-nav-item>
          <m3e-nav-item data-target="page-preferences" ?selected=${this.activeTab === 'page-preferences'}>
            <m3e-icon slot="icon" name="settings"></m3e-icon>
            <m3e-icon slot="selected-icon" name="settings" filled></m3e-icon>
            Preferences
          </m3e-nav-item>
        </m3e-nav-bar>
      </div>

      <!-- Apply at Boot Prompt Dialog -->
      <m3e-dialog id="apply-boot-dialog" dismissible>
        <span slot="header" id="apply-boot-dialog-title">Apply at Boot?</span>
        <p id="apply-boot-dialog-message" class="dialog-body-text">
          Do you want to re-apply this configuration on system boot, or only apply it for the current session?
        </p>
        <div slot="actions" class="dialog-actions-end">
          <m3e-button variant="tonal" class="m3e-btn-tonal" id="apply-boot-dialog-now">
            <m3e-dialog-action return-value="now">Only for now</m3e-dialog-action>
          </m3e-button>
          <m3e-button variant="filled" class="m3e-btn-primary" id="apply-boot-dialog-boot">
            <m3e-dialog-action return-value="boot">Apply on Boot</m3e-dialog-action>
          </m3e-button>
        </div>
      </m3e-dialog>

      <!-- GPU Thermal Warning Dialog -->
      <m3e-dialog id="gpu-warning-dialog" dismissible>
        <span slot="header">GPU Thermal Limit Notice</span>
        <div class="dialog-body-stack">
          <p class="dialog-body-text">
            Custom GPU frequencies (&gt;937 MHz) set the MiThermal profile (<code class="code-pill">sconfig 6</code>) to increase the thermal cap to 49°C.
          </p>
          <p class="dialog-body-text muted">
            To access GPU tuning controls, check the <strong>“I know what I am doing”</strong> box inside the GPU section.
          </p>
        </div>
        <div slot="actions" class="dialog-actions-between">
          <m3e-checkbox id="gpu-dont-show-again-checkbox">Don’t show again</m3e-checkbox>
          <m3e-button variant="filled" class="m3e-btn-primary" id="gpu-warning-dialog-dismiss">
            <m3e-dialog-action return-value="ok">I Understand</m3e-dialog-action>
          </m3e-button>
        </div>
      </m3e-dialog>

      <!-- Confirmation Alert Dialog -->
      <m3e-dialog id="m3-confirm-dialog" alert>
        <span slot="header" id="m3-confirm-dialog-title">Confirm Action</span>
        <p id="m3-confirm-dialog-message" class="dialog-body-text">Are you sure you want to proceed?</p>
        <div slot="actions" class="dialog-actions-end">
          <m3e-button variant="outlined" class="m3e-btn-outlined" id="m3-confirm-dialog-cancel-btn">
            <m3e-dialog-action return-value="cancel">Cancel</m3e-dialog-action>
          </m3e-button>
          <m3e-button variant="filled" class="m3e-btn-primary" id="m3-confirm-dialog-confirm-btn">
            <m3e-dialog-action return-value="confirm">Confirm</m3e-dialog-action>
          </m3e-button>
        </div>
      </m3e-dialog>
    `;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('sc-app-shell')) {
  customElements.define('sc-app-shell', ScAppShell);
}
