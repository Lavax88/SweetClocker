import { LitElement, html } from 'lit';
import type { ContrastLevel, ThemeVariant } from '@m3e/web/theme';
import type { M3eButtonElement } from '@m3e/web/button';
import type { M3eBottomSheetElement } from '@m3e/web/bottom-sheet';
import type { M3eSelectionListElement } from '@m3e/web/list';
import type { M3eSwitchElement } from '@m3e/web/switch';
import {
  VARIANT_LABELS,
  themeModel,
  setThemeMode,
  setThemeVariant,
  setThemeContrast,
  setFontMode,
  setReduceEffects
} from '../../theme/theme';
import type { ThemeMode, FontMode } from '../../theme/types';
import { appState, type HardwareCapabilities } from '../../state/appState';
import { hardwareEngine } from '../../telemetry/hardwareEngine';
import { overlayCoordinator } from '../overlayCoordinator';
import { openUrl, toast } from '../feedback';

const VARIANT_OPTIONS: Array<{ value: ThemeVariant; label: string; desc: string }> = [
  { value: 'expressive', label: 'Expressive', desc: 'Playful, detached accent harmonies' },
  { value: 'tonal-spot', label: 'Tonal Spot', desc: 'Classic Material 3 balanced tonal palette (Default)' },
  { value: 'vibrant', label: 'Vibrant', desc: 'High-chroma accents with vivid contrast' },
  { value: 'fidelity', label: 'Fidelity', desc: 'Stays closely faithful to the seed color' },
  { value: 'content', label: 'Content', desc: 'Balanced surface tones matched to content' },
  { value: 'monochrome', label: 'Monochrome', desc: 'Pure grayscale Material 3 palette' },
  { value: 'neutral', label: 'Neutral', desc: 'Subtle, near-neutral surface & accent tones' },
  { value: 'rainbow', label: 'Rainbow', desc: 'Multi-hue chromatic accents across roles' },
  { value: 'fruit-salad', label: 'Fruit Salad', desc: 'Two-tone playful complementary palette' }
];

export class ScPreferencesScreen extends LitElement {
  static properties = {
    capabilities: { type: Object },
    themeMode: { type: String },
    themeVariant: { type: String },
    themeContrast: { type: String },
    fontMode: { type: String },
    reduceEffects: { type: Boolean }
  };

  declare capabilities: HardwareCapabilities;
  declare themeMode: ThemeMode;
  declare themeVariant: ThemeVariant;
  declare themeContrast: ContrastLevel;
  declare fontMode: FontMode;
  declare reduceEffects: boolean;

  private unsubCaps: (() => void) | null = null;
  private releaseVariantOverlay: (() => void) | null = null;

  constructor() {
    super();
    this.capabilities = appState.get('hardwareCapabilities');
    const settings = themeModel.getSettings();
    this.themeMode = settings.mode;
    this.themeVariant = settings.variant;
    this.themeContrast = settings.contrast;
    this.fontMode = settings.font;
    this.reduceEffects = settings.reduceEffects;
  }

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubCaps = appState.subscribe('hardwareCapabilities', (caps) => {
      this.capabilities = caps;
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubCaps?.();
    this.unsubCaps = null;
  }

  private handleConnectedGroupChange(event: Event, onSelect: (value: string) => void): void {
    const btn = event.target as M3eButtonElement | null;
    if (!btn || btn.tagName !== 'M3E-BUTTON') return;
    if (!btn.selected) {
      btn.selected = true;
      return;
    }
    const val = btn.getAttribute('value');
    if (val !== null) onSelect(val);
  }

  private onThemeModeChange(event: Event): void {
    this.handleConnectedGroupChange(event, (val) => {
      const mode = val as ThemeMode;
      this.themeMode = mode;
      setThemeMode(mode);
      const label = mode === 'auto' ? 'Auto (System)' : mode.toUpperCase();
      toast(`Theme mode set to ${label}`);
    });
  }

  private onContrastChange(event: Event): void {
    this.handleConnectedGroupChange(event, (val) => {
      const contrast = val as ContrastLevel;
      this.themeContrast = contrast;
      setThemeContrast(contrast);
      toast(`Contrast set to ${contrast}`);
    });
  }

  private onFontChange(event: Event): void {
    this.handleConnectedGroupChange(event, (val) => {
      const mode = val as FontMode;
      this.fontMode = mode;
      setFontMode(mode);
      toast(`Font family set to ${mode === 'system' ? 'System Font' : 'Outfit (Default)'}`);
    });
  }

  private onReduceEffectsChange(event: Event): void {
    const toggle = event.target as M3eSwitchElement;
    this.reduceEffects = toggle.checked;
    setReduceEffects(toggle.checked);
    toast(`Effects ${toggle.checked ? 'reduced (standard motion)' : 'expressive'}`);
  }

  private onBypassChange(event: Event): void {
    this.handleConnectedGroupChange(event, async (val) => {
      const enabled = val === 'true';
      try {
        await hardwareEngine.reconcile({ bypass: enabled });
        appState.set('hardwareCapabilities', {
          ...this.capabilities,
          forceBypass: enabled
        });
        toast(`Force bypass ${enabled ? 'enabled' : 'disabled'}`);
      } catch (err) {
        console.error('Failed to update force bypass:', err);
        toast('Failed to update force bypass');
      }
    });
  }

  private openVariantSheet(): void {
    const sheet = this.querySelector<M3eBottomSheetElement>('#variant-sheet');
    if (!sheet) return;
    this.releaseVariantOverlay = overlayCoordinator.push('variant-sheet', () => {
      this.releaseVariantOverlay = null;
      if (sheet.open) sheet.hide();
    });
    sheet.show(0);
  }

  private onVariantSheetClosed(): void {
    const release = this.releaseVariantOverlay;
    this.releaseVariantOverlay = null;
    if (release) release();
  }

  private onVariantSelect(event: Event): void {
    const list = event.currentTarget as M3eSelectionListElement;
    const raw = list.value;
    const variant = (Array.isArray(raw) ? raw[0] : raw) as ThemeVariant | undefined;
    if (!variant) return;
    this.themeVariant = variant;
    setThemeVariant(variant);
    const sheet = this.querySelector<M3eBottomSheetElement>('#variant-sheet');
    sheet?.hide();
    toast(`Palette variant set to ${VARIANT_LABELS[variant] ?? variant}`);
  }

  private handleExternalClick(event: Event, url: string): void {
    event.preventDefault();
    event.stopPropagation();
    void openUrl(url);
  }

  override render() {
    const variantLabel = VARIANT_LABELS[this.themeVariant] ?? this.themeVariant;
    const bypassStr = this.capabilities.forceBypass ? 'true' : 'false';

    return html`
      <m3e-card variant="elevated">
        <div slot="content" class="prefs-card-content">
          <m3e-heading variant="title" size="medium" emphasized>Theme &amp; Appearance</m3e-heading>

          <div class="setting-group">
            <label class="setting-label">Theme Mode</label>
            <m3e-button-group
              id="pref-theme-mode"
              variant="connected"
              class="pref-connected-group"
              @change=${this.onThemeModeChange}
            >
              <m3e-button variant="tonal" toggle value="auto" ?selected=${this.themeMode === 'auto'}>Auto</m3e-button>
              <m3e-button variant="tonal" toggle value="dark" ?selected=${this.themeMode === 'dark'}>Dark</m3e-button>
              <m3e-button variant="tonal" toggle value="light" ?selected=${this.themeMode === 'light'}>Light</m3e-button>
            </m3e-button-group>
          </div>

          <div class="setting-group">
            <m3e-action-list variant="segmented">
              <m3e-list-action id="pref-theme-variant-trigger" @click=${this.openVariantSheet}>
                Palette Variant
                <span slot="supporting-text" id="pref-theme-variant-val">${variantLabel}</span>
                <m3e-icon slot="trailing" name="arrow_drop_down"></m3e-icon>
              </m3e-list-action>
            </m3e-action-list>
          </div>

          <div class="setting-group">
            <label class="setting-label">Contrast Level</label>
            <m3e-button-group
              id="pref-theme-contrast"
              variant="connected"
              class="pref-connected-group"
              @change=${this.onContrastChange}
            >
              <m3e-button variant="tonal" toggle value="standard" ?selected=${this.themeContrast === 'standard'}>Standard</m3e-button>
              <m3e-button variant="tonal" toggle value="medium" ?selected=${this.themeContrast === 'medium'}>Medium</m3e-button>
              <m3e-button variant="tonal" toggle value="high" ?selected=${this.themeContrast === 'high'}>High</m3e-button>
            </m3e-button-group>
          </div>

          <div class="setting-group">
            <label class="setting-label">Font Family</label>
            <m3e-button-group
              id="pref-font-mode"
              variant="connected"
              class="pref-connected-group"
              @change=${this.onFontChange}
            >
              <m3e-button variant="tonal" toggle value="outfit" ?selected=${this.fontMode === 'outfit'}>Outfit (Default)</m3e-button>
              <m3e-button variant="tonal" toggle value="system" ?selected=${this.fontMode === 'system'}>System Font</m3e-button>
            </m3e-button-group>
          </div>

          <m3e-list variant="segmented">
            <m3e-list-item>
              Reduce Visual Effects
              <span slot="supporting-text">Use standard motion and disable blur for smoother performance</span>
              <m3e-switch
                slot="trailing"
                id="reduce-effects-toggle"
                icons="both"
                ?checked=${this.reduceEffects}
                @change=${this.onReduceEffectsChange}
              ></m3e-switch>
            </m3e-list-item>
          </m3e-list>

          <m3e-divider></m3e-divider>

          <div class="setting-group">
            <label class="setting-label">Force Bypass Override</label>
            <p class="hero-desc">Bypass SoC hardware verification check and enforce clock limits anyway.</p>
            <m3e-button-group
              id="pref-bypass-mode"
              variant="connected"
              class="pref-connected-group"
              @change=${this.onBypassChange}
            >
              <m3e-button variant="tonal" toggle value="false" ?selected=${bypassStr === 'false'}>Disabled</m3e-button>
              <m3e-button variant="tonal" toggle value="true" ?selected=${bypassStr === 'true'}>Enabled</m3e-button>
            </m3e-button-group>
          </div>
        </div>
      </m3e-card>

      <m3e-card variant="elevated">
        <div slot="content" class="prefs-card-content">
          <m3e-heading variant="title" size="medium" emphasized>Author &amp; Credits</m3e-heading>
          <m3e-action-list variant="segmented" class="credits-list">
            <m3e-list-item>
              <m3e-avatar slot="leading">
                <img src="https://github.com/Lavax88.png" alt="Lavax88" fetchpriority="high" />
              </m3e-avatar>
              Lava
              <span slot="supporting-text" class="credit-supporting">Author</span>
              <div slot="trailing" class="credit-trailing-actions">
                <m3e-icon-button
                  aria-label="Telegram Profile"
                  @click=${(e: Event) => this.handleExternalClick(e, 'https://t.me/FreakyLava')}
                >
                  <m3e-icon name="telegram"></m3e-icon>
                </m3e-icon-button>
                <m3e-icon-button
                  aria-label="GitHub Profile"
                  @click=${(e: Event) => this.handleExternalClick(e, 'https://github.com/Lavax88')}
                >
                  <m3e-icon name="github"></m3e-icon>
                </m3e-icon-button>
              </div>
            </m3e-list-item>
            <m3e-list-item>
              <m3e-avatar slot="leading">
                <img src="https://github.com/iRedDragonICY.png" alt="iRedDragonICY" fetchpriority="high" />
              </m3e-avatar>
              iRedDragonICY
              <span slot="supporting-text" class="credit-supporting">Sweetclock Values Discovery</span>
              <div slot="trailing" class="credit-trailing-actions">
                <m3e-icon-button
                  aria-label="Telegram Profile"
                  @click=${(e: Event) => this.handleExternalClick(e, 'https://t.me/ireddragonicy')}
                >
                  <m3e-icon name="telegram"></m3e-icon>
                </m3e-icon-button>
                <m3e-icon-button
                  aria-label="GitHub Profile"
                  @click=${(e: Event) => this.handleExternalClick(e, 'https://github.com/iRedDragonICY')}
                >
                  <m3e-icon name="github"></m3e-icon>
                </m3e-icon-button>
              </div>
            </m3e-list-item>
            <m3e-list-item>
              <m3e-avatar slot="leading">
                <img src="https://github.com/matraic.png" alt="matraic" fetchpriority="high" />
              </m3e-avatar>
              matraic (@m3e/web)
              <span slot="supporting-text" class="credit-supporting">Material 3 Expressive Web Components</span>
              <div slot="trailing" class="credit-trailing-actions">
                <m3e-icon-button
                  aria-label="M3E Web GitHub Repository"
                  @click=${(e: Event) => this.handleExternalClick(e, 'https://github.com/matraic/m3e')}
                >
                  <m3e-icon name="github"></m3e-icon>
                </m3e-icon-button>
              </div>
            </m3e-list-item>
          </m3e-action-list>
        </div>
      </m3e-card>

      <m3e-bottom-sheet
        id="variant-sheet"
        modal
        handle
        hideable
        detents="fit full"
        @closed=${this.onVariantSheetClosed}
      >
        <m3e-heading slot="header" variant="title" size="large">Palette Variant</m3e-heading>
        <div class="sheet-body-stack">
          <span class="sheet-subtitle">Material 3 Expressive dynamic color algorithm</span>
          <m3e-selection-list
            id="variant-sheet-options"
            variant="segmented"
            @change=${this.onVariantSelect}
          >
            ${VARIANT_OPTIONS.map(
              (opt) => html`
                <m3e-list-option value=${opt.value} ?selected=${this.themeVariant === opt.value}>
                  ${opt.label}
                  <span slot="supporting-text">${opt.desc}</span>
                </m3e-list-option>
              `
            )}
          </m3e-selection-list>
        </div>
      </m3e-bottom-sheet>
    `;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('sc-preferences-screen')) {
  customElements.define('sc-preferences-screen', ScPreferencesScreen);
}
