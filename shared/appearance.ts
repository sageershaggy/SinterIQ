/** Workspace colour themes and project branding colours, shared by the server and the browser. */

export const themeIds = ['teal', 'indigo', 'saffron', 'berry', 'harbour', 'forest'] as const;
export type ThemeId = (typeof themeIds)[number];
export const defaultThemeId: ThemeId = 'teal';

export interface ThemeOption {
  id: ThemeId;
  name: string;
  note: string;
  /** Preview colours for theme cards: sidebar, main action, highlight, page background. */
  rail: string;
  action: string;
  signal: string;
  ground: string;
}

export const themeOptions: readonly ThemeOption[] = [
  {
    id: 'teal',
    name: 'Innovista Teal',
    note: 'The original colours, with a deep sidebar',
    rail: '#17211E',
    action: '#0F6E6A',
    signal: '#E0A526',
    ground: '#EEF1EE',
  },
  {
    id: 'indigo',
    name: 'Midnight Indigo',
    note: 'Calm and corporate',
    rail: '#1E1B4B',
    action: '#4338CA',
    signal: '#F59E0B',
    ground: '#F1F2F8',
  },
  {
    id: 'saffron',
    name: 'Saffron Sunrise',
    note: 'Warm and energetic',
    rail: '#5A1E0B',
    action: '#B93D0C',
    signal: '#22B8CF',
    ground: '#FBF6EE',
  },
  {
    id: 'berry',
    name: 'Berry',
    note: 'Bold, for marketing teams',
    rail: '#3F0D2C',
    action: '#A61E58',
    signal: '#E8B10C',
    ground: '#F8F1F5',
  },
  {
    id: 'harbour',
    name: 'Harbour Blue',
    note: 'Clean and familiar',
    rail: '#0B2545',
    action: '#1D5FBF',
    signal: '#F08A24',
    ground: '#EEF3F8',
  },
  {
    id: 'forest',
    name: 'Forest',
    note: 'Earthy and quiet',
    rail: '#1C3318',
    action: '#3B7520',
    signal: '#D99A1E',
    ground: '#F0F4EC',
  },
];

export function parseThemeId(raw: unknown): ThemeId {
  return typeof raw === 'string' && (themeIds as readonly string[]).includes(raw)
    ? (raw as ThemeId)
    : defaultThemeId;
}

/** Ready-made project colours; every one keeps white text readable (4.5:1 or better). */
export const projectSwatches: readonly string[] = [
  '#0F6E6A',
  '#1D5FBF',
  '#4338CA',
  '#6D4FC2',
  '#A61E58',
  '#B42318',
  '#B45309',
  '#3B7520',
  '#0E7490',
  '#17211E',
];

export const hexColourPattern = /^#[0-9A-Fa-f]{6}$/;

export function normaliseHex(raw: string): string | null {
  const value = raw.trim();
  return hexColourPattern.test(value) ? value.toUpperCase() : null;
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return (
    0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
  );
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export const minimumTextContrast = 4.5;

export function readableOnWhite(hex: string): boolean {
  return contrastRatio(hex, '#FFFFFF') >= minimumTextContrast;
}

/** Darkens a colour in small steps until white text on it is readable. */
export function suggestReadableColour(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  let r = (n >> 16) & 255;
  let g = (n >> 8) & 255;
  let b = n & 255;
  for (let step = 0; step < 40; step += 1) {
    const candidate =
      '#' +
      [r, g, b]
        .map((v) => v.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase();
    if (readableOnWhite(candidate)) return candidate;
    r = Math.floor(r * 0.92);
    g = Math.floor(g * 0.92);
    b = Math.floor(b * 0.92);
  }
  return '#17211E';
}

/** A soft tint of a project colour for chips and badges on light backgrounds. */
export function projectTint(hex: string, alpha = 0.14): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Initials for a project badge when no logo is saved. */
export function projectInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}
