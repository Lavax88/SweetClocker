import type { ContrastLevel, M3eThemeElement, ThemeVariant } from '@m3e/web/theme';
import type { M3eButtonElement } from '@m3e/web/button';
import type { M3eSelectionListElement } from '@m3e/web/list';
import type { M3eSwitchElement } from '@m3e/web/switch';
import type { ThemeMode, EffectiveThemeMode, FontMode, ThemeSettings } from './types';
import { getDeviceGateway, type DeviceGateway } from '../gateway';

export const THEME_STORAGE_KEY = 'sweetclocker_theme_settings_v3';
export const DEFAULT_SEED_COLOR = '#6750A4';

export const VARIANT_LABELS: Record<ThemeVariant, string> = {
  expressive: 'Expressive',
  'tonal-spot': 'Tonal Spot',
  vibrant: 'Vibrant',
  fidelity: 'Fidelity',
  content: 'Content',
  monochrome: 'Monochrome',
  neutral: 'Neutral',
  rainbow: 'Rainbow',
  'fruit-salad': 'Fruit Salad'
};

/**
 * Pure, DOM-free state model for SweetClocker theme preferences.
 */
export class ThemeModel {
  private settings: ThemeSettings;

  constructor(initial?: Partial<ThemeSettings>) {
    this.settings = {
      mode: 'auto',
      variant: 'tonal-spot',
      contrast: 'standard',
      font: 'outfit',
      seedColor: DEFAULT_SEED_COLOR,
      isMonet: false,
      reduceEffects: false
    };
    if (initial) {
      this.hydrate(initial);
    }
  }

  public getSettings(): ThemeSettings {
    return { ...this.settings };
  }

  public getEffectiveMode(systemIsDark: boolean): EffectiveThemeMode {
    if (this.settings.mode === 'auto') {
      return systemIsDark ? 'dark' : 'light';
    }
    return this.settings.mode;
  }

  public getVariantLabel(): string {
    return VARIANT_LABELS[this.settings.variant] ?? this.settings.variant;
  }

  public setMode(mode: ThemeMode | string): ThemeSettings {
    const normalized: ThemeMode =
      mode === 'auto' || mode === 'dark' || mode === 'light'
        ? mode
        : mode === 'amoled'
          ? 'dark'
          : 'auto';
    this.settings.mode = normalized;
    return this.getSettings();
  }

  public setVariant(variant: ThemeVariant): ThemeSettings {
    this.settings.variant = variant;
    return this.getSettings();
  }

  public setContrast(contrast: ContrastLevel): ThemeSettings {
    this.settings.contrast = contrast;
    return this.getSettings();
  }

  public setFont(font: FontMode): ThemeSettings {
    this.settings.font = font;
    return this.getSettings();
  }

  public setReduceEffects(reduce: boolean): ThemeSettings {
    this.settings.reduceEffects = reduce;
    return this.getSettings();
  }

  public setManualSeedColor(hex: string): ThemeSettings {
    this.settings.seedColor = hex;
    this.settings.isMonet = false;
    return this.getSettings();
  }

  public setMonetSeedColor(hex: string): ThemeSettings {
    this.settings.seedColor = hex;
    this.settings.isMonet = true;
    return this.getSettings();
  }

  public clearMonet(): ThemeSettings {
    this.settings.isMonet = false;
    return this.getSettings();
  }

  public hydrate(stored: Partial<ThemeSettings>, prefersReducedMotion = false): ThemeSettings {
    this.setMode(stored.mode ?? 'auto');
    if (stored.variant) this.setVariant(stored.variant);
    if (stored.contrast) this.setContrast(stored.contrast);
    if (stored.font) this.setFont(stored.font);
    if (stored.seedColor) {
      this.settings.seedColor = stored.seedColor;
      this.settings.isMonet = Boolean(stored.isMonet);
    }
    this.setReduceEffects(prefersReducedMotion || Boolean(stored.reduceEffects));
    return this.getSettings();
  }

  public serialize(): string {
    return JSON.stringify(this.settings);
  }
}

export const themeModel = new ThemeModel();

function getThemeElement(): M3eThemeElement | null {
  if (typeof document === 'undefined') return null;
  return document.getElementById('app-theme') as M3eThemeElement | null;
}

export function getSystemThemeMode(): 'dark' | 'light' {
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'dark';
}

export function getEffectiveThemeMode(mode?: ThemeMode): EffectiveThemeMode {
  const targetMode = mode ?? themeModel.getSettings().mode;
  if (targetMode === 'auto') {
    return getSystemThemeMode();
  }
  return targetMode;
}

function loadStoredSettings(): Partial<ThemeSettings> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Partial<ThemeSettings>;
  } catch (err) {
    console.warn('Failed to parse theme settings from localStorage:', err);
    return {};
  }
}

function persistSettings(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(THEME_STORAGE_KEY, themeModel.serialize());
  } catch (err) {
    console.warn('Failed to persist theme settings:', err);
  }
}

function syncMetaThemeColor(): void {
  if (typeof document === 'undefined') return;
  const meta = document.getElementById('meta-theme-color');
  const themeEl = getThemeElement();
  if (!meta) return;

  requestAnimationFrame(() => {
    if (!themeEl) return;
    const bg = getComputedStyle(themeEl).getPropertyValue('--md-sys-color-background').trim();
    if (bg) meta.setAttribute('content', bg);
  });
}

export function syncConnectedButtonGroup(groupId: string, value: string): void {
  if (typeof document === 'undefined') return;
  const group = document.getElementById(groupId);
  if (!group) return;
  group.querySelectorAll<M3eButtonElement>('m3e-button').forEach((btn) => {
    btn.selected = btn.getAttribute('value') === value;
  });
}

export async function detectMonetColor(
  gateway: DeviceGateway = getDeviceGateway()
): Promise<string | null> {
  try {
    const { monetSeed } = await gateway.getThemeWallpapers();
    if (monetSeed) {
      themeModel.setMonetSeedColor(monetSeed);
      const themeEl = getThemeElement();
      if (themeEl) themeEl.color = monetSeed;
      syncMetaThemeColor();
      persistSettings();
      return monetSeed;
    }
  } catch (err) {
    console.error('Error detecting Monet theme color:', err);
  }

  themeModel.clearMonet();
  persistSettings();
  return null;
}

export function setThemeMode(mode: ThemeMode): void {
  const updated = themeModel.setMode(mode);
  const effective = themeModel.getEffectiveMode(getSystemThemeMode() === 'dark');
  const root = document.documentElement;
  const themeEl = getThemeElement();

  root.classList.remove('theme-dark', 'theme-light', 'dark-mode', 'light-mode');

  if (effective === 'light') {
    root.classList.add('theme-light', 'light-mode');
    if (themeEl) themeEl.scheme = 'light';
  } else {
    root.classList.add('theme-dark', 'dark-mode');
    if (themeEl) themeEl.scheme = updated.mode === 'auto' ? 'auto' : 'dark';
  }

  syncConnectedButtonGroup('pref-theme-mode', updated.mode);
  syncMetaThemeColor();
  persistSettings();
}

export function setThemeVariant(variant: ThemeVariant): void {
  themeModel.setVariant(variant);
  const themeEl = getThemeElement();
  if (themeEl) {
    themeEl.variant = variant;
    themeEl.setAttribute('variant', variant);
  }

  const valLabel = document.getElementById('pref-theme-variant-val');
  if (valLabel) {
    valLabel.innerText = themeModel.getVariantLabel();
  }

  const list = document.getElementById('variant-sheet-options') as M3eSelectionListElement | null;
  if (list) {
    list.querySelectorAll<HTMLElement>('m3e-list-option').forEach((opt) => {
      const isMatch = opt.getAttribute('value') === variant;
      (opt as HTMLElement & { selected: boolean }).selected = isMatch;
      opt.toggleAttribute('selected', isMatch);
    });
  }

  syncMetaThemeColor();
  persistSettings();
}

export function setThemeContrast(contrast: ContrastLevel): void {
  themeModel.setContrast(contrast);
  const themeEl = getThemeElement();
  if (themeEl) themeEl.contrast = contrast;

  syncConnectedButtonGroup('pref-theme-contrast', contrast);
  persistSettings();
}

export function setFontMode(font: FontMode): void {
  themeModel.setFont(font);
  const root = document.documentElement;

  if (font === 'system') {
    root.classList.add('system-font');
    root.style.setProperty('--font-family', 'system-ui, -apple-system, Roboto, sans-serif');
  } else {
    root.classList.remove('system-font');
    root.style.setProperty(
      '--font-family',
      "'Outfit', 'Inter', system-ui, -apple-system, Roboto, sans-serif"
    );
  }

  syncConnectedButtonGroup('pref-font-mode', font);
  persistSettings();
}

export function setReduceEffects(reduce: boolean): void {
  themeModel.setReduceEffects(reduce);
  const root = document.documentElement;
  const themeEl = getThemeElement();

  root.classList.toggle('reduce-effects', reduce);
  if (themeEl) {
    themeEl.motion = reduce ? 'standard' : 'expressive';
  }

  const toggle = document.getElementById('reduce-effects-toggle') as M3eSwitchElement | null;
  if (toggle) toggle.checked = reduce;

  persistSettings();
}

export function setManualSeedColor(hex: string): void {
  themeModel.setManualSeedColor(hex);
  const themeEl = getThemeElement();
  if (themeEl) themeEl.color = hex;
  syncMetaThemeColor();
  persistSettings();
}

export async function initTheme(gateway: DeviceGateway = getDeviceGateway()): Promise<void> {
  const stored = loadStoredSettings();

  let prefersReduced = false;
  if (typeof window !== 'undefined' && window.matchMedia) {
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const prefersReducedTransparency = window.matchMedia(
      '(prefers-reduced-transparency: reduce)'
    ).matches;
    prefersReduced = prefersReducedMotion || prefersReducedTransparency;
  }

  const hydrated = themeModel.hydrate(stored, prefersReduced);

  setReduceEffects(hydrated.reduceEffects);
  setThemeMode(hydrated.mode);
  setThemeVariant(hydrated.variant);
  setThemeContrast(hydrated.contrast);
  setFontMode(hydrated.font);

  const monet = await detectMonetColor(gateway);
  if (!monet) {
    const fallbackSeed = stored.seedColor || DEFAULT_SEED_COLOR;
    const themeEl = getThemeElement();
    if (themeEl) themeEl.color = fallbackSeed;
    syncMetaThemeColor();
  }
}

if (typeof window !== 'undefined' && window.matchMedia) {
  const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const handleSystemSchemeChange = () => {
    if (themeModel.getSettings().mode === 'auto') {
      setThemeMode('auto');
    }
  };
  if (mediaQuery.addEventListener) {
    mediaQuery.addEventListener('change', handleSystemSchemeChange);
  } else if ((mediaQuery as unknown as { addListener?: (cb: () => void) => void }).addListener) {
    (mediaQuery as unknown as { addListener: (cb: () => void) => void }).addListener(
      handleSystemSchemeChange
    );
  }
}
