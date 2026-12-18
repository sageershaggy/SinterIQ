import { useEffect, useState } from 'react';
import { defaultThemeId, parseThemeId, type ThemeId } from '../shared/appearance';

/**
 * Workspace colour theme and personal density. The theme is chosen by a Manager and comes from
 * the server; density is each person's own choice, kept in this browser like light and dark.
 */

const PALETTE_CACHE_KEY = 'imt_palette_v1';
export const DENSITY_STORAGE_KEY = 'imt_density_v1';

export type DensityPreference = 'comfortable' | 'compact';

const paletteListeners = new Set<(id: ThemeId) => void>();
const densityListeners = new Set<(pref: DensityPreference) => void>();
let currentPalette: ThemeId = defaultThemeId;

function store(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors in restricted browser contexts.
  }
}

function read(key: string): string | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Paints the workspace theme. The last theme is cached so the next load starts in it. */
export function applyPalette(raw: unknown): ThemeId {
  const id = parseThemeId(raw);
  currentPalette = id;
  if (typeof document !== 'undefined') document.documentElement.setAttribute('data-palette', id);
  if (typeof window !== 'undefined') store(PALETTE_CACHE_KEY, id);
  for (const listener of paletteListeners) listener(id);
  return id;
}

export function currentPaletteId(): ThemeId {
  return currentPalette;
}

export function usePalette(): ThemeId {
  const [id, setId] = useState<ThemeId>(currentPalette);
  useEffect(() => {
    paletteListeners.add(setId);
    return () => {
      paletteListeners.delete(setId);
    };
  }, []);
  return id;
}

export function parseDensity(raw: string | null | undefined): DensityPreference {
  return raw === 'compact' ? 'compact' : 'comfortable';
}

export function applyDensity(pref: DensityPreference): DensityPreference {
  if (typeof document !== 'undefined') document.documentElement.setAttribute('data-density', pref);
  return pref;
}

export function setDensityPreference(pref: DensityPreference) {
  if (typeof window !== 'undefined') store(DENSITY_STORAGE_KEY, pref);
  applyDensity(pref);
  for (const listener of densityListeners) listener(pref);
}

export function useDensityPreference(): readonly [
  DensityPreference,
  (next: DensityPreference) => void,
] {
  const [pref, setPref] = useState<DensityPreference>(() =>
    parseDensity(read(DENSITY_STORAGE_KEY)),
  );
  useEffect(() => {
    densityListeners.add(setPref);
    return () => {
      densityListeners.delete(setPref);
    };
  }, []);
  return [pref, setDensityPreference] as const;
}

/** Call once on boot, before the first paint, next to initTheme(). */
export function initAppearance() {
  applyPalette(read(PALETTE_CACHE_KEY));
  applyDensity(parseDensity(read(DENSITY_STORAGE_KEY)));
}
