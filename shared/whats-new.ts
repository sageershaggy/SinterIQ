export const newWindowDays = 45;

export const whatsNew = {
  extension: { label: 'Chrome extension', since: '2026-12-06' },
  'extension-usage': { label: 'Chrome capture usage', since: '2026-12-06' },
  signals: { label: 'Signals', since: '2026-12-06' },
  'signal-merge-fields': { label: 'Signal merge fields', since: '2026-12-06' },
  'signal-sources': { label: 'Signal sources', since: '2026-12-06' },
  'derived-names': { label: 'Name from email domain', since: '2026-12-06' },
  'build-identity': { label: 'Build identity', since: '2026-12-06' },
  'ai-usage': { label: 'AI usage', since: '2026-12-06' },
  'weak-site': { label: 'Website opportunity', since: '2026-12-06' },
  'upwork-integration': { label: 'Upwork job search', since: '2026-12-07' },
} as const satisfies Record<string, { label: string; since: string }>;

export type NewFeature = keyof typeof whatsNew;

export function isNew(feature: NewFeature, today = new Date()): boolean {
  const wholeDays = Math.floor((today.getTime() - Date.parse(whatsNew[feature].since)) / 86_400_000);
  return wholeDays >= 0 && wholeDays < newWindowDays;
}
