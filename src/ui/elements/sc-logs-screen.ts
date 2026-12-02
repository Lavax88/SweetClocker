import { LitElement, html, nothing } from 'lit';
import { getLogs, clearLogs, copyLogs } from '../../logs/reader';
import { VirtualLogList } from '../../logs/virtual-list';
import { appState, type AppTab } from '../../state/appState';
import { showConfirmDialog } from '../components/confirmDialog';
import { toast } from '../feedback';

export class ScLogsScreen extends LitElement {
  static properties = {
    logSize: { type: Number },
    searchTerm: { type: String },
    activeTab: { type: String }
  };

  declare logSize: number;
  declare searchTerm: string;
  declare activeTab: AppTab;

  private virtualList: VirtualLogList | null = null;
  private currentRawLogs = '';
  private unsubTab: (() => void) | null = null;

  constructor() {
    super();
    this.logSize = 0;
    this.searchTerm = '';
    this.activeTab = appState.get('activeTab');
  }

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubTab = appState.subscribe('activeTab', (tab) => {
      this.activeTab = tab;
      if (tab === 'page-logs') {
        void this.refreshLogs();
      }
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubTab?.();
    this.unsubTab = null;
    this.virtualList?.destroy();
    this.virtualList = null;
  }

  override firstUpdated(): void {
    const container = this.querySelector<HTMLElement>('#log-viewer');
    if (container && !this.virtualList) {
      this.virtualList = new VirtualLogList({
        container,
        itemHeight: 22,
        overscan: 12
      });
    }
    if (this.activeTab === 'page-logs') {
      void this.refreshLogs();
    }
  }

  public async refreshLogs(): Promise<void> {
    try {
      const data = await getLogs(300);
      this.currentRawLogs = data.rawText;
      this.logSize = data.size;

      if (this.virtualList) {
        const isSearching = this.searchTerm.trim().length > 0;
        this.virtualList.setEntries(data.entries, !isSearching);
      }
    } catch (err) {
      console.error('Failed to update logs view:', err);
    }
  }

  private onSearchInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.searchTerm = input.value;
    this.virtualList?.setSearchTerm(this.searchTerm);
  }

  private onSearchClear(): void {
    this.searchTerm = '';
    this.virtualList?.setSearchTerm('');
  }

  private async onClearLogs(): Promise<void> {
    const confirmed = await showConfirmDialog({
      title: 'Clear Log File?',
      message: 'Are you sure you want to clear the system log file? This cannot be undone.',
      confirmLabel: 'Clear Logs',
      cancelLabel: 'Cancel',
      isDanger: true
    });
    if (confirmed) {
      await clearLogs();
      await this.refreshLogs();
    }
  }

  private async onCopyLogs(): Promise<void> {
    const ok = await copyLogs(this.currentRawLogs);
    toast(ok ? 'Logs copied to clipboard' : 'No log content to copy');
  }

  override render() {
    const showFab = this.activeTab === 'page-logs';
    return html`
      <div class="logs-header">
        <m3e-search-bar id="log-search-bar" clearable @clear=${this.onSearchClear}>
          <m3e-icon slot="leading" name="search"></m3e-icon>
          <input
            slot="input"
            type="text"
            id="log-search"
            placeholder="Filter logs…"
            .value=${this.searchTerm}
            @input=${this.onSearchInput}
          />
        </m3e-search-bar>
      </div>

      <div class="log-viewer" id="log-viewer">
        <pre class="log-pre" id="log-pre">Reading /data/local/tmp/sweetclocker.log…</pre>
      </div>

      ${showFab
        ? html`
            <div class="fab-slot props-fab-container" id="logs-fab-container">
              <m3e-fab id="logs-fab-trigger" variant="primary" size="large" aria-label="Log Actions">
                <m3e-fab-menu-trigger for="logs-fab-menu">
                  <m3e-icon name="add"></m3e-icon>
                </m3e-fab-menu-trigger>
              </m3e-fab>
              <m3e-fab-menu id="logs-fab-menu" variant="primary">
                <m3e-fab-menu-item id="copy-log-btn" @click=${this.onCopyLogs}>
                  <m3e-icon slot="icon" name="content_copy"></m3e-icon>
                  Copy Logs
                </m3e-fab-menu-item>
                <m3e-fab-menu-item id="clear-log-btn" @click=${this.onClearLogs}>
                  <m3e-icon slot="icon" name="delete"></m3e-icon>
                  Clear Log File
                </m3e-fab-menu-item>
              </m3e-fab-menu>
            </div>
          `
        : nothing}
    `;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('sc-logs-screen')) {
  customElements.define('sc-logs-screen', ScLogsScreen);
}
