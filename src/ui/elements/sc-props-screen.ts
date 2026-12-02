import { LitElement, html, nothing } from 'lit';
import type { M3eBottomSheetElement } from '@m3e/web/bottom-sheet';
import type { M3eDialogElement } from '@m3e/web/dialog';
import type { M3eFabMenuElement } from '@m3e/web/fab-menu';
import type { M3eFilterChipSetElement } from '@m3e/web/chips';
import type { M3eSelectionListElement } from '@m3e/web/list';
import type { M3eCheckboxElement } from '@m3e/web/checkbox';
import type { M3eSwitchElement } from '@m3e/web/switch';
import { propsEngine } from '../../telemetry/propsEngine';
import type { SystemPropItem, PropImportDiffItem } from '../../telemetry/types';
import { appState, type AppTab, type TuningSubView } from '../../state/appState';
import { VirtualPropList } from '../components/virtualPropList';
import { showConfirmDialog } from '../components/confirmDialog';
import { overlayCoordinator } from '../overlayCoordinator';
import { toast } from '../feedback';

function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export class ScPropsScreen extends LitElement {
  static properties = {
    activeTab: { type: String },
    subView: { type: String },
    searchTerm: { type: String },
    filterMode: { type: String },
    filteredCount: { type: Number },
    totalCount: { type: Number },
    loaded: { type: Boolean },
    activeEditProp: { type: Object },
    editKey: { type: String },
    editValue: { type: String },
    editBoot: { type: Boolean },
    importFilename: { type: String },
    importText: { type: String },
    importDiffs: { type: Array },
    importApplyLive: { type: Boolean },
    importSetBoot: { type: Boolean },
    exportScope: { type: String }
  };

  declare activeTab: AppTab;
  declare subView: TuningSubView;
  declare searchTerm: string;
  declare filterMode: 'all' | 'modified' | 'boot';
  declare filteredCount: number;
  declare totalCount: number;
  declare loaded: boolean;
  declare activeEditProp: SystemPropItem | null;
  declare editKey: string;
  declare editValue: string;
  declare editBoot: boolean;
  declare importFilename: string;
  declare importText: string;
  declare importDiffs: PropImportDiffItem[];
  declare importApplyLive: boolean;
  declare importSetBoot: boolean;
  declare exportScope: 'modified' | 'all';

  private virtualPropList: VirtualPropList | null = null;
  private currentPropsList: SystemPropItem[] = [];
  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private textareaDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubTab: (() => void) | null = null;
  private unsubSub: (() => void) | null = null;
  private releaseEditOverlay: (() => void) | null = null;
  private releaseImportOverlay: (() => void) | null = null;
  private releaseExportOverlay: (() => void) | null = null;

  constructor() {
    super();
    this.activeTab = appState.get('activeTab');
    this.subView = appState.get('currentTuningSubView');
    this.searchTerm = '';
    this.filterMode = 'all';
    this.filteredCount = 0;
    this.totalCount = 0;
    this.loaded = false;
    this.activeEditProp = null;
    this.editKey = '';
    this.editValue = '';
    this.editBoot = true;
    this.importFilename = '';
    this.importText = '';
    this.importDiffs = [];
    this.importApplyLive = true;
    this.importSetBoot = true;
    this.exportScope = 'modified';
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
      if (sub === 'props-management') {
        void this.refreshProps();
      }
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubTab?.();
    this.unsubSub?.();
    this.unsubTab = null;
    this.unsubSub = null;
    if (this.searchDebounceTimer) clearTimeout(this.searchDebounceTimer);
    if (this.textareaDebounceTimer) clearTimeout(this.textareaDebounceTimer);
  }

  override firstUpdated(): void {
    this.ensureVirtualList();
    void this.refreshProps();
  }

  private ensureVirtualList(): void {
    const container = this.querySelector<HTMLElement>('#props-list-container');
    if (container && !this.virtualPropList) {
      this.virtualPropList = new VirtualPropList({
        container,
        itemHeight: 68,
        overscan: 6,
        onSelectProp: (prop) => this.openEditSheet(prop),
        onResetProp: async (prop) => {
          toast(`Resetting ${prop.key}...`);
          const ok = await propsEngine.resetProp(prop.key);
          if (ok) {
            toast(`Property ${prop.key} reset to default!`);
            await this.refreshProps(false);
          } else {
            toast(`Failed to reset ${prop.key}`);
          }
        }
      });
    }
  }

  public async refreshProps(forceRefresh = false): Promise<void> {
    this.ensureVirtualList();
    try {
      const state = await propsEngine.fetchProps(forceRefresh);
      this.currentPropsList = state.props;
      this.loaded = true;
      if (this.virtualPropList) {
        this.virtualPropList.setProps(this.currentPropsList);
        this.syncCounts();
      }
    } catch (err) {
      console.error('Failed to load system properties:', err);
      toast('Failed to load system properties');
    }
  }

  private syncCounts(): void {
    if (!this.virtualPropList) return;
    this.filteredCount = this.virtualPropList.getFilteredCount();
    this.totalCount = this.virtualPropList.getTotalCount();
  }

  public closeSpeedDial(): void {
    const menu = this.querySelector<M3eFabMenuElement>('#props-fab-menu');
    if (menu && menu.isOpen) {
      menu.hide(false);
    }
  }

  private onSearchInput(event: Event): void {
    const val = (event.target as HTMLInputElement).value;
    this.searchTerm = val;
    if (this.searchDebounceTimer) clearTimeout(this.searchDebounceTimer);
    this.searchDebounceTimer = setTimeout(() => {
      if (this.virtualPropList) {
        this.virtualPropList.setSearchTerm(val);
        this.syncCounts();
      }
    }, 150);
  }

  private onSearchClear(): void {
    this.searchTerm = '';
    if (this.virtualPropList) {
      this.virtualPropList.setSearchTerm('');
      this.syncCounts();
    }
  }

  private onFilterChange(event: Event): void {
    const chipSet = event.currentTarget as M3eFilterChipSetElement;
    const val = chipSet.value;
    const mode = ((Array.isArray(val) ? val[0] : val) || 'all') as 'all' | 'modified' | 'boot';
    this.filterMode = mode;
    if (this.virtualPropList) {
      this.virtualPropList.setFilterMode(mode);
      this.syncCounts();
    }
  }

  public openEditSheet(prop?: SystemPropItem): void {
    this.closeSpeedDial();
    if (prop) {
      this.activeEditProp = prop;
      this.editKey = prop.key;
      this.editValue = prop.customValue !== null ? prop.customValue : prop.value;
      this.editBoot = prop.applyBoot;
    } else {
      this.activeEditProp = null;
      this.editKey = '';
      this.editValue = '';
      this.editBoot = true;
    }

    void this.updateComplete.then(() => {
      const sheet = this.querySelector<M3eBottomSheetElement>('#prop-edit-sheet');
      if (!sheet) return;
      this.releaseEditOverlay = overlayCoordinator.push('prop-edit-sheet', () => {
        this.releaseEditOverlay = null;
        if (sheet.open) sheet.hide();
      });
      sheet.show(0);
    });
  }

  private onEditSheetClosed(): void {
    const release = this.releaseEditOverlay;
    this.releaseEditOverlay = null;
    if (release) release();
  }

  private async onSaveProp(): Promise<void> {
    const key = this.editKey.trim();
    const val = this.editValue.trim();
    if (!key) {
      toast('Property key cannot be empty');
      return;
    }
    toast(`Applying ${key}...`);
    const ok = await propsEngine.applyProp(key, val, this.editBoot);
    if (ok) {
      toast(`Property ${key} saved & applied!`);
      this.querySelector<M3eBottomSheetElement>('#prop-edit-sheet')?.hide();
      await this.refreshProps(false);
    } else {
      toast(`Failed to apply property ${key}`);
    }
  }

  private async onResetSingleProp(isDelete = false): Promise<void> {
    if (!this.activeEditProp) return;
    const key = this.activeEditProp.key;
    toast(isDelete ? `Deleting custom property ${key}...` : `Resetting ${key}...`);
    const ok = await propsEngine.resetProp(key);
    if (ok) {
      toast(isDelete ? `Custom property ${key} deleted!` : `Property ${key} reset to default!`);
      this.querySelector<M3eBottomSheetElement>('#prop-edit-sheet')?.hide();
      await this.refreshProps(false);
    } else {
      toast(isDelete ? `Failed to delete ${key}` : `Failed to reset ${key}`);
    }
  }

  public openImportDialog(): void {
    this.closeSpeedDial();
    this.importFilename = '';
    this.importText = '';
    this.importDiffs = [];
    this.importApplyLive = true;
    this.importSetBoot = true;

    void this.updateComplete.then(() => {
      const fileInput = this.querySelector<HTMLInputElement>('#prop-import-file-input');
      if (fileInput) fileInput.value = '';
      const dialog = this.querySelector<M3eDialogElement>('#prop-import-dialog');
      if (!dialog) return;
      this.releaseImportOverlay = overlayCoordinator.push('prop-import-dialog', () => {
        this.releaseImportOverlay = null;
        if (dialog.open) dialog.hide('cancel');
      });
      dialog.show();
    });
  }

  private onImportDialogClosed(): void {
    const release = this.releaseImportOverlay;
    this.releaseImportOverlay = null;
    if (release) release();
  }

  private updateImportPreview(rawText: string): void {
    const cached = propsEngine.getCachedState() ?? {
      props: this.currentPropsList,
      customCount: 0,
      modifiedCount: 0,
      bootCount: 0,
      defaultsMap: {},
      customMap: {},
      bootMap: {}
    };
    this.importDiffs = propsEngine.computeDiffs(rawText, cached).map((d) => ({
      ...d,
      selected: true
    }));
  }

  private onImportFileChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    this.importFilename = file.name;
    const reader = new FileReader();
    reader.onload = () => {
      const text = (reader.result as string) || '';
      this.importText = text;
      this.updateImportPreview(text);
    };
    reader.readAsText(file);
  }

  private onImportTextareaInput(event: Event): void {
    const text = (event.target as HTMLTextAreaElement).value;
    this.importText = text;
    if (this.textareaDebounceTimer) clearTimeout(this.textareaDebounceTimer);
    this.textareaDebounceTimer = setTimeout(() => {
      this.updateImportPreview(text);
    }, 200);
  }

  private onImportDiffListChange(event: Event): void {
    const list = event.currentTarget as M3eSelectionListElement;
    const selectedFlags = list.options.map((opt) => opt.selected);
    this.importDiffs = this.importDiffs.map((d, idx) => ({
      ...d,
      selected: selectedFlags[idx] ?? d.selected
    }));
  }

  private onImportSelectAllChange(event: Event): void {
    const checked = (event.target as M3eCheckboxElement).checked;
    this.importDiffs = this.importDiffs.map((d) => ({ ...d, selected: checked }));
  }

  private async onImportSubmit(): Promise<void> {
    if (this.importDiffs.length === 0 && this.importText.trim()) {
      this.updateImportPreview(this.importText);
    }
    const selectedDiffs = this.importDiffs.filter((d) => d.selected !== false);
    if (selectedDiffs.length === 0) {
      toast('No properties selected for import');
      return;
    }

    toast(`Importing ${selectedDiffs.length} properties...`);
    const ok = await propsEngine.importProps(selectedDiffs, this.importSetBoot, this.importApplyLive);
    if (ok) {
      toast(`Successfully imported ${selectedDiffs.length} properties!`);
      this.querySelector<M3eDialogElement>('#prop-import-dialog')?.hide('ok');
      await this.refreshProps(false);
    } else {
      toast('Failed to import properties');
    }
  }

  public openExportSheet(): void {
    this.closeSpeedDial();
    void this.updateComplete.then(() => {
      const sheet = this.querySelector<M3eBottomSheetElement>('#prop-export-sheet');
      if (!sheet) return;
      this.releaseExportOverlay = overlayCoordinator.push('prop-export-sheet', () => {
        this.releaseExportOverlay = null;
        if (sheet.open) sheet.hide();
      });
      sheet.show(0);
    });
  }

  private onExportSheetClosed(): void {
    const release = this.releaseExportOverlay;
    this.releaseExportOverlay = null;
    if (release) release();
  }

  private onExportScopeChange(event: Event): void {
    const list = event.currentTarget as M3eSelectionListElement;
    const val = list.value;
    this.exportScope = (Array.isArray(val) ? val[0] : val) === 'all' ? 'all' : 'modified';
  }

  private onExportDownload(): void {
    const text = propsEngine.exportProps(this.exportScope === 'all');
    downloadTextFile('sweetclocker_props.prop', text);
    toast('Properties downloaded as .prop file');
    this.querySelector<M3eBottomSheetElement>('#prop-export-sheet')?.hide();
  }

  private async onExportCopy(): Promise<void> {
    const text = propsEngine.exportProps(this.exportScope === 'all');
    try {
      await navigator.clipboard.writeText(text);
      toast('Properties copied to clipboard!');
      this.querySelector<M3eBottomSheetElement>('#prop-export-sheet')?.hide();
    } catch (err) {
      console.error('Clipboard copy failed:', err);
      toast('Failed to copy to clipboard');
    }
  }

  private async onResetAllProps(): Promise<void> {
    this.closeSpeedDial();
    const confirmed = await showConfirmDialog({
      title: 'Reset All Properties?',
      message:
        'This will revert all modified and custom properties back to original system defaults and clear boot overrides.',
      confirmLabel: 'Reset All',
      cancelLabel: 'Cancel',
      isDanger: true
    });
    if (!confirmed) return;

    toast('Resetting all properties to defaults...');
    const ok = await propsEngine.resetAllProps();
    if (ok) {
      toast('All properties reset to original defaults!');
      await this.refreshProps(false);
    } else {
      toast('Failed to reset all properties');
    }
  }

  override render() {
    const showFab = this.activeTab === 'page-tuning' && this.subView === 'props-management';
    const countLabel =
      this.filteredCount !== this.totalCount
        ? `${this.filteredCount} / ${this.totalCount} props`
        : `${this.totalCount} props`;
    const allDiffsSelected =
      this.importDiffs.length > 0 && this.importDiffs.every((d) => d.selected !== false);

    return html`
      <div class="props-controls-bar">
        <m3e-search-bar id="prop-search-bar" clearable @clear=${this.onSearchClear}>
          <m3e-icon slot="leading" name="search"></m3e-icon>
          <input
            slot="input"
            type="text"
            id="prop-search-input"
            placeholder="Search property name or value…"
            .value=${this.searchTerm}
            @input=${this.onSearchInput}
          />
        </m3e-search-bar>
        <div class="props-filter-row">
          <m3e-filter-chip-set id="prop-filter-chips" @change=${this.onFilterChange}>
            <m3e-filter-chip value="all" ?selected=${this.filterMode === 'all'}>All Props</m3e-filter-chip>
            <m3e-filter-chip value="modified" ?selected=${this.filterMode === 'modified'}>Modified</m3e-filter-chip>
            <m3e-filter-chip value="boot" ?selected=${this.filterMode === 'boot'}>Boot Config</m3e-filter-chip>
          </m3e-filter-chip-set>
          <m3e-chip id="props-count-badge" variant="outlined">${countLabel}</m3e-chip>
        </div>
      </div>

      ${!this.loaded
        ? html`
            <div class="skeleton-list-stack">
              <m3e-skeleton shape="rounded" class="skeleton-prop-row"></m3e-skeleton>
              <m3e-skeleton shape="rounded" class="skeleton-prop-row"></m3e-skeleton>
              <m3e-skeleton shape="rounded" class="skeleton-prop-row"></m3e-skeleton>
              <m3e-skeleton shape="rounded" class="skeleton-prop-row"></m3e-skeleton>
            </div>
          `
        : nothing}
      <div
        id="props-list-container"
        class="props-list-container"
        ?hidden=${!this.loaded}
      ></div>

      ${showFab
        ? html`
            <div class="fab-slot props-fab-container" id="props-fab-container">
              <m3e-fab id="props-fab-trigger" variant="primary" size="large" aria-label="Props Actions">
                <m3e-fab-menu-trigger for="props-fab-menu">
                  <m3e-icon name="add"></m3e-icon>
                </m3e-fab-menu-trigger>
              </m3e-fab>
              <m3e-fab-menu id="props-fab-menu" variant="primary">
                <m3e-fab-menu-item id="fab-add-prop" @click=${() => this.openEditSheet()}>
                  <m3e-icon slot="icon" name="add"></m3e-icon>
                  Add Prop
                </m3e-fab-menu-item>
                <m3e-fab-menu-item id="fab-import-props" @click=${() => this.openImportDialog()}>
                  <m3e-icon slot="icon" name="upload"></m3e-icon>
                  Import Props
                </m3e-fab-menu-item>
                <m3e-fab-menu-item id="fab-export-props" @click=${() => this.openExportSheet()}>
                  <m3e-icon slot="icon" name="download"></m3e-icon>
                  Export Props
                </m3e-fab-menu-item>
                <m3e-fab-menu-item id="fab-reset-props" @click=${() => this.onResetAllProps()}>
                  <m3e-icon slot="icon" name="restart_alt"></m3e-icon>
                  Reset All
                </m3e-fab-menu-item>
              </m3e-fab-menu>
            </div>
          `
        : nothing}

      <!-- System Prop Edit Bottom Sheet -->
      <m3e-bottom-sheet
        id="prop-edit-sheet"
        modal
        handle
        hideable
        detents="fit full"
        @closed=${this.onEditSheetClosed}
      >
        <m3e-heading slot="header" id="prop-edit-sheet-title" variant="title" size="large">
          ${this.activeEditProp ? 'Edit Property' : 'Add Property'}
        </m3e-heading>
        <div class="sheet-body-stack">
          <span class="sheet-subtitle" id="prop-edit-sheet-subtitle">
            ${this.activeEditProp ? this.activeEditProp.key : 'Create custom system property'}
          </span>

          <m3e-form-field variant="outlined">
            <label slot="label" for="prop-edit-key">Property Key</label>
            <input
              type="text"
              id="prop-edit-key"
              class="mono-input"
              placeholder="e.g. ro.build.display.id"
              autocomplete="off"
              spellcheck="false"
              .value=${this.editKey}
              ?readonly=${Boolean(this.activeEditProp)}
              ?disabled=${Boolean(this.activeEditProp)}
              @input=${(e: Event) => {
                this.editKey = (e.target as HTMLInputElement).value;
              }}
            />
          </m3e-form-field>

          <m3e-form-field variant="outlined">
            <label slot="label" for="prop-edit-value">Target Value</label>
            <input
              type="text"
              id="prop-edit-value"
              class="mono-input"
              placeholder="Enter new property value"
              autocomplete="off"
              spellcheck="false"
              .value=${this.editValue}
              @input=${(e: Event) => {
                this.editValue = (e.target as HTMLInputElement).value;
              }}
            />
          </m3e-form-field>

          <m3e-list variant="segmented" id="prop-edit-segmented-list">
            ${this.activeEditProp
              ? html`
                  <m3e-list-item id="prop-edit-meta-card">
                    Factory Default
                    <span slot="supporting-text" class="mono-input" id="prop-edit-orig-val">
                      ${this.activeEditProp.defaultValue || '(none)'}
                    </span>
                    <span
                      slot="trailing"
                      class="mono-input"
                      id="prop-edit-live-val"
                      style="color: var(--md-sys-color-primary); font-weight: 600;"
                    >
                      Live: ${this.activeEditProp.value || '(empty)'}
                    </span>
                  </m3e-list-item>
                `
              : nothing}
            <m3e-list-item>
              Apply on Boot
              <span slot="supporting-text">Save to module system.prop for persistent early boot injection</span>
              <m3e-switch
                slot="trailing"
                id="prop-edit-boot-switch"
                icons="both"
                ?checked=${this.editBoot}
                @change=${(e: Event) => {
                  this.editBoot = (e.target as M3eSwitchElement).checked;
                }}
              ></m3e-switch>
            </m3e-list-item>
          </m3e-list>

          <div class="m3e-edit-actions">
            <div class="m3e-edit-secondary-group">
              ${this.activeEditProp && (this.activeEditProp.isModified || this.activeEditProp.applyBoot)
                ? html`
                    <m3e-button
                      variant="outlined"
                      class="m3e-btn-outlined danger-btn"
                      id="prop-edit-reset-btn"
                      @click=${() => this.onResetSingleProp(false)}
                    >
                      Reset
                    </m3e-button>
                  `
                : nothing}
              ${this.activeEditProp?.isCustom
                ? html`
                    <m3e-button
                      variant="outlined"
                      class="m3e-btn-outlined danger-btn"
                      id="prop-edit-delete-btn"
                      @click=${() => this.onResetSingleProp(true)}
                    >
                      Delete
                    </m3e-button>
                  `
                : nothing}
              <m3e-button variant="outlined" class="m3e-btn-outlined" id="prop-edit-cancel-btn">
                <m3e-bottom-sheet-action>Cancel</m3e-bottom-sheet-action>
              </m3e-button>
            </div>
            <m3e-button
              variant="filled"
              class="m3e-btn-primary"
              id="prop-edit-save-btn"
              @click=${() => this.onSaveProp()}
            >
              <m3e-icon slot="icon" name="check"></m3e-icon>
              Save &amp; Apply
            </m3e-button>
          </div>
        </div>
      </m3e-bottom-sheet>

      <!-- Prop Import Dialog -->
      <m3e-dialog id="prop-import-dialog" dismissible @closed=${this.onImportDialogClosed}>
        <span slot="header">Import Properties</span>
        <m3e-scroll-container class="prop-import-scroll" thin>
          <div class="dialog-body-stack">
            <p class="sheet-subtitle">Upload a .prop configuration file or paste key=value tweaks</p>

            <m3e-card variant="outlined" id="prop-import-upload-zone">
              <div slot="content" class="upload-zone-inner">
                <div class="upload-trigger-label">
                  <m3e-button
                    variant="tonal"
                    class="m3e-btn-tonal"
                    id="prop-import-choose-btn"
                    type="button"
                    @click=${() => this.querySelector<HTMLInputElement>('#prop-import-file-input')?.click()}
                  >
                    <m3e-icon slot="icon" name="upload"></m3e-icon>
                    Choose .prop File
                  </m3e-button>
                  <input
                    type="file"
                    id="prop-import-file-input"
                    accept=".prop,.txt"
                    style="display: none;"
                    @change=${this.onImportFileChange}
                  />
                </div>
                ${this.importFilename
                  ? html`
                      <m3e-chip id="prop-import-filename-pill" variant="outlined">
                        <span id="prop-import-filename">${this.importFilename}</span>
                      </m3e-chip>
                    `
                  : nothing}
              </div>
            </m3e-card>

            <m3e-form-field variant="outlined">
              <label slot="label" for="prop-import-paste-textarea">Paste .prop content</label>
              <textarea
                id="prop-import-paste-textarea"
                class="mono-input"
                rows="3"
                spellcheck="false"
                .value=${this.importText}
                @input=${this.onImportTextareaInput}
              ></textarea>
              <m3e-textarea-autosize
                for="prop-import-paste-textarea"
                min-rows="3"
                max-rows="8"
              ></m3e-textarea-autosize>
            </m3e-form-field>

            ${this.importDiffs.length > 0
              ? html`
                  <m3e-card variant="outlined" id="prop-import-diff-container">
                    <div slot="content" class="diff-card-inner">
                      <div class="diff-card-header">
                        <m3e-checkbox
                          id="prop-import-select-all"
                          ?checked=${allDiffsSelected}
                          @change=${this.onImportSelectAllChange}
                        >
                          Detected Properties
                        </m3e-checkbox>
                        <m3e-chip id="prop-import-count-badge" variant="outlined">
                          ${this.importDiffs.length} items
                        </m3e-chip>
                      </div>
                      <m3e-scroll-container class="diff-table-wrapper" thin>
                        <m3e-selection-list
                          id="prop-import-diff-list"
                          multi
                          variant="segmented"
                          @change=${this.onImportDiffListChange}
                        >
                          ${this.importDiffs.map((diff) => {
                            const tagClass =
                              diff.status === 'add'
                                ? 'm3e-tag-custom'
                                : diff.status === 'modify'
                                  ? 'm3e-tag-modified'
                                  : 'm3e-tag-ro';
                            const tagLabel =
                              diff.status === 'add'
                                ? 'NEW'
                                : diff.status === 'modify'
                                  ? 'MOD'
                                  : 'SAME';
                            return html`
                              <m3e-list-option value=${diff.key} ?selected=${diff.selected !== false}>
                                <span class="mono-input">${diff.key}</span>
                                <span slot="supporting-text" class="mono-input">
                                  ${diff.currentValue || '(none)'} → ${diff.newValue}
                                </span>
                                <m3e-badge slot="trailing" size="large" class=${tagClass}>
                                  ${tagLabel}
                                </m3e-badge>
                              </m3e-list-option>
                            `;
                          })}
                        </m3e-selection-list>
                      </m3e-scroll-container>
                    </div>
                  </m3e-card>
                `
              : nothing}

            <m3e-list variant="segmented">
              <m3e-list-item>
                Apply Live
                <span slot="supporting-text">Set runtime values immediately via resetprop</span>
                <m3e-switch
                  slot="trailing"
                  id="prop-import-apply-live"
                  icons="both"
                  ?checked=${this.importApplyLive}
                  @change=${(e: Event) => {
                    this.importApplyLive = (e.target as M3eSwitchElement).checked;
                  }}
                ></m3e-switch>
              </m3e-list-item>
              <m3e-list-item>
                Save to Boot
                <span slot="supporting-text">Persist in module system.prop on reboot</span>
                <m3e-switch
                  slot="trailing"
                  id="prop-import-set-boot"
                  icons="both"
                  ?checked=${this.importSetBoot}
                  @change=${(e: Event) => {
                    this.importSetBoot = (e.target as M3eSwitchElement).checked;
                  }}
                ></m3e-switch>
              </m3e-list-item>
            </m3e-list>
          </div>
        </m3e-scroll-container>

        <div slot="actions" class="dialog-actions-end">
          <m3e-button variant="outlined" class="m3e-btn-outlined" id="prop-import-cancel-btn">
            <m3e-dialog-action return-value="cancel">Cancel</m3e-dialog-action>
          </m3e-button>
          <m3e-button
            variant="filled"
            class="m3e-btn-primary"
            id="prop-import-submit-btn"
            @click=${() => this.onImportSubmit()}
          >
            <m3e-icon slot="icon" name="upload"></m3e-icon>
            Import Selected
          </m3e-button>
        </div>
      </m3e-dialog>

      <!-- Prop Export Bottom Sheet -->
      <m3e-bottom-sheet
        id="prop-export-sheet"
        modal
        handle
        hideable
        detents="fit full"
        @closed=${this.onExportSheetClosed}
      >
        <m3e-heading slot="header" variant="title" size="large">Export Properties</m3e-heading>
        <div class="sheet-body-stack">
          <span class="sheet-subtitle">Share with others or create a full system backup</span>

          <m3e-selection-list
            id="prop-export-radio-list"
            variant="segmented"
            @change=${this.onExportScopeChange}
          >
            <m3e-list-option value="modified" ?selected=${this.exportScope === 'modified'}>
              Custom &amp; Modified Props
              <span slot="supporting-text">Exports only properties you modified or added. Clean and ideal to share.</span>
              <m3e-chip slot="trailing" variant="elevated">Recommended</m3e-chip>
            </m3e-list-option>
            <m3e-list-option value="all" ?selected=${this.exportScope === 'all'}>
              Full System Props Dump
              <span slot="supporting-text">Exports all ~1,500+ live system properties from your device as a reference backup.</span>
            </m3e-list-option>
          </m3e-selection-list>

          <m3e-callout variant="secondary">
            <m3e-icon slot="icon" name="info"></m3e-icon>
            Saved in standard Android <code class="code-pill">.prop</code> (key=value) format. Compatible with Magisk, KernelSU, and APatch.
          </m3e-callout>

          <div class="m3e-export-actions">
            <div class="m3e-export-primary-row">
              <m3e-button
                variant="tonal"
                class="m3e-btn-tonal"
                id="prop-export-copy-btn"
                @click=${() => this.onExportCopy()}
              >
                <m3e-icon slot="icon" name="content_copy"></m3e-icon>
                Copy Text
              </m3e-button>
              <m3e-button
                variant="filled"
                class="m3e-btn-primary"
                id="prop-export-download-btn"
                @click=${() => this.onExportDownload()}
              >
                <m3e-icon slot="icon" name="download"></m3e-icon>
                Download .prop
              </m3e-button>
            </div>
            <m3e-button
              variant="outlined"
              class="m3e-btn-outlined m3e-export-cancel-btn"
              id="prop-export-close-btn"
            >
              <m3e-bottom-sheet-action>Cancel</m3e-bottom-sheet-action>
            </m3e-button>
          </div>
        </div>
      </m3e-bottom-sheet>
    `;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('sc-props-screen')) {
  customElements.define('sc-props-screen', ScPropsScreen);
}
