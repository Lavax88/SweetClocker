import { describe, it, expect, vi } from 'vitest';
import { ThemeModel, DEFAULT_SEED_COLOR, THEME_STORAGE_KEY, initTheme, themeModel } from './theme';
import { InMemoryGateway } from '../gateway/memoryGateway';

describe('ThemeModel', () => {
  it('initializes with default M3E settings', () => {
    const model = new ThemeModel();
    expect(model.getSettings()).toEqual({
      mode: 'auto',
      variant: 'tonal-spot',
      contrast: 'standard',
      font: 'outfit',
      seedColor: DEFAULT_SEED_COLOR,
      isMonet: false,
      reduceEffects: false
    });
  });

  it('migrates legacy amoled mode to dark and resolves effective mode', () => {
    const model = new ThemeModel({ mode: 'amoled' as never });
    expect(model.getSettings().mode).toBe('dark');
    expect(model.getEffectiveMode(false)).toBe('dark');

    model.setMode('auto');
    expect(model.getEffectiveMode(true)).toBe('dark');
    expect(model.getEffectiveMode(false)).toBe('light');
  });

  it('tracks Monet vs manual seed color and variant labels', () => {
    const model = new ThemeModel();
    model.setMonetSeedColor('#112233');
    expect(model.getSettings().isMonet).toBe(true);
    expect(model.getSettings().seedColor).toBe('#112233');

    model.setManualSeedColor('#AABBCC');
    expect(model.getSettings().isMonet).toBe(false);
    expect(model.getSettings().seedColor).toBe('#AABBCC');

    model.setVariant('expressive');
    expect(model.getVariantLabel()).toBe('Expressive');
  });

  it('hydrates stored settings with prefersReducedMotion override and serializes', () => {
    const model = new ThemeModel();
    const hydrated = model.hydrate(
      {
        mode: 'light',
        font: 'system',
        contrast: 'high',
        reduceEffects: false
      },
      true
    );

    expect(hydrated.mode).toBe('light');
    expect(hydrated.font).toBe('system');
    expect(hydrated.contrast).toBe('high');
    expect(hydrated.reduceEffects).toBe(true);
    expect(JSON.parse(model.serialize())).toEqual(hydrated);
  });

  it('initTheme recovers Monet color even when localStorage cached isMonet:false with default seed', async () => {
    const storeMap = new Map<string, string>();
    storeMap.set(
      THEME_STORAGE_KEY,
      JSON.stringify({
        mode: 'auto',
        variant: 'tonal-spot',
        contrast: 'standard',
        font: 'outfit',
        seedColor: DEFAULT_SEED_COLOR,
        isMonet: false,
        reduceEffects: false
      })
    );
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => storeMap.set(k, v),
      removeItem: (k: string) => storeMap.delete(k)
    });

    const gw = new InMemoryGateway();
    vi.spyOn(gw, 'getThemeWallpapers').mockResolvedValue({
      monetSeed: '#607998',
      source: 'overlay_500'
    });

    await initTheme(gw);
    expect(themeModel.getSettings().seedColor).toBe('#607998');
    expect(themeModel.getSettings().isMonet).toBe(true);
    vi.unstubAllGlobals();
  });
});
