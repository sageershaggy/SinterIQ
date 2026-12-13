import { useEffect, useState } from 'react';
import { stageLabels, type Stage } from '../shared/stages';

export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'imt_theme_v1';

const THEME_META_COLOR: Record<ResolvedTheme, string> = {
  light: '#EEF1EE',
  dark: '#121815',
};

const listeners = new Set<(pref: ThemePreference) => void>();

export function parseThemePreference(raw: string | null | undefined): ThemePreference {
  if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  return 'light';
}

export function resolveTheme(pref: ThemePreference, prefersDark: boolean): ResolvedTheme {
  if (pref === 'dark') return 'dark';
  if (pref === 'light') return 'light';
  return prefersDark ? 'dark' : 'light';
}

function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function readStoredTheme(): ThemePreference {
  if (typeof window === 'undefined') return 'light';
  try {
    return parseThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'light';
  }
}

export function applyTheme(pref: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(pref, systemPrefersDark());
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', resolved);
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) meta.content = THEME_META_COLOR[resolved];
  }
  return resolved;
}

export function setThemePreference(pref: ThemePreference): ResolvedTheme {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, pref);
    } catch {
      // Ignore storage errors in restricted browser contexts.
    }
  }
  const resolved = applyTheme(pref);
  for (const listener of listeners) listener(pref);
  return resolved;
}

/**
 * Applies the saved theme on boot and keeps "system" in sync with OS colour-scheme changes.
 */
export function initTheme(): () => void {
  applyTheme(readStoredTheme());
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = () => {
    if (readStoredTheme() === 'system') applyTheme('system');
  };
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

export function useThemePreference(): readonly [ThemePreference, (next: ThemePreference) => void] {
  const [pref, setPref] = useState<ThemePreference>(() => readStoredTheme());
  useEffect(() => {
    const sync = (next: ThemePreference) => setPref(next);
    listeners.add(sync);
    return () => {
      listeners.delete(sync);
    };
  }, []);
  const update = (next: ThemePreference) => {
    setThemePreference(next);
  };
  return [pref, update] as const;
}

export type LaneToneClass = '' | 'lane-partner' | 'lane-uae' | 'lane-agency';

/** Maps a workspace lane name onto the mock-up's three lane colour classes. */
export function laneToneClass(lane: string | null | undefined): LaneToneClass {
  const value = (lane ?? '').trim().toLowerCase();
  if (!value) return '';
  if (value.includes('partner')) return 'lane-partner';
  if (/\buae\b/.test(value) || value.includes('sme') || value.includes('dubai')) return 'lane-uae';
  if (value.includes('agenc')) return 'lane-agency';
  return '';
}

export type StageProgressState = 'done' | 'current' | 'upcoming' | 'current-bad' | 'current-warn';

export interface StageProgressItem {
  stage: Stage;
  label: string;
  state: StageProgressState;
}

const MAIN_STAGES: readonly Stage[] = [
  'NEW',
  'ASSIGNED',
  'QUALIFIED',
  'CONTACTED',
  'REPLIED',
  'CALL_BOOKED',
  'PROPOSAL',
  'WON',
];

/** Builds the ordered stage bar items for the company page header. */
export function stageProgressItems(current: Stage): StageProgressItem[] {
  if (current === 'NOT_A_FIT') {
    const list: Stage[] = [
      'NEW',
      'ASSIGNED',
      'NOT_A_FIT',
      'CONTACTED',
      'REPLIED',
      'CALL_BOOKED',
      'PROPOSAL',
      'WON',
    ];
    return list.map((stage, index) => ({
      stage,
      label: stageLabels[stage],
      state: index < 2 ? 'done' : index === 2 ? 'current-bad' : 'upcoming',
    }));
  }

  if (current === 'LOST') {
    const list: Stage[] = [
      'NEW',
      'ASSIGNED',
      'QUALIFIED',
      'CONTACTED',
      'REPLIED',
      'CALL_BOOKED',
      'PROPOSAL',
      'LOST',
    ];
    return list.map((stage, index) => ({
      stage,
      label: stageLabels[stage],
      state: index === list.length - 1 ? 'current-bad' : 'done',
    }));
  }

  if (current === 'LATER') {
    const list: Stage[] = [
      'NEW',
      'ASSIGNED',
      'QUALIFIED',
      'CONTACTED',
      'REPLIED',
      'CALL_BOOKED',
      'PROPOSAL',
      'LATER',
    ];
    return list.map((stage, index) => ({
      stage,
      label: stageLabels[stage],
      state: index === list.length - 1 ? 'current-warn' : 'done',
    }));
  }

  const list: Stage[] =
    current === 'AUDIT_SENT'
      ? [
          'NEW',
          'ASSIGNED',
          'QUALIFIED',
          'CONTACTED',
          'REPLIED',
          'AUDIT_SENT',
          'CALL_BOOKED',
          'PROPOSAL',
          'WON',
        ]
      : [...MAIN_STAGES];

  const activeIndex = Math.max(0, list.indexOf(current));
  return list.map((stage, index) => ({
    stage,
    label: stageLabels[stage],
    state: index < activeIndex ? 'done' : index === activeIndex ? 'current' : 'upcoming',
  }));
}
