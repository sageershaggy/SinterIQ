export const themes = {
  auto: 'Automatic',
  quiet: 'Quiet snow',
  christmas: 'Christmas',
  year: 'New Year',
  off: 'Off',
};
export const snowfall = { off: 'Off', light: 'Light', heavy: 'Heavy' };
export type Choices = { theme: keyof typeof themes; snow: keyof typeof snowfall };
export type Season = Exclude<Choices['theme'], 'auto' | 'off'>;

export function inSeason(date: Date) {
  return date.getMonth() === 11 || (date.getMonth() === 0 && date.getDate() <= 7);
}

export function resolveSeason(date: Date, theme: Choices['theme']): Season | null {
  if (!inSeason(date) || theme === 'off') return null;
  if (theme !== 'auto') return theme;
  if (date.getMonth() === 0) return date.getDate() <= 3 ? 'year' : null;
  return date.getDate() <= 26 ? 'christmas' : 'year';
}

export function readChoices(account: number): Choices {
  try {
    const saved = JSON.parse(window.localStorage.getItem('imt_festive_v1:' + account) ?? 'null');
    if (
      typeof saved?.theme === 'string' &&
      Object.hasOwn(themes, saved.theme) &&
      typeof saved.snow === 'string' &&
      Object.hasOwn(snowfall, saved.snow)
    )
      return saved;
  } catch {
    // Storage can be restricted or contain a partial record.
  }
  return { theme: 'auto', snow: 'light' };
}

export function saveChoices(account: number, choices: Choices) {
  try {
    window.localStorage.setItem('imt_festive_v1:' + account, JSON.stringify(choices));
  } catch {
    // The current tab still keeps the selection.
  }
}
