export const leadTabs = ['profile', 'outreach', 'qualification', 'activity'] as const;
export type LeadTab = (typeof leadTabs)[number];

export const leadSections = [
  'dna',
  'check',
  'contacts',
  'sales',
  'details',
  'deals',
  'email',
  'sequences',
  'calls',
  'reasoning',
  'evidence',
  'history',
  'feedback',
  'comments',
] as const;
export type LeadSection = (typeof leadSections)[number];

const sectionsByTab: Record<LeadTab, readonly LeadSection[]> = {
  profile: ['dna', 'check', 'contacts', 'sales', 'details', 'deals'],
  outreach: ['email', 'sequences', 'calls'],
  qualification: ['reasoning', 'evidence', 'history', 'feedback'],
  activity: ['comments'],
};

/** Old tab names still open: they land on the new tab and scroll to the old content. */
export const legacyTabs: Record<string, { tab: LeadTab; section?: LeadSection }> = {
  dna: { tab: 'profile' },
  overview: { tab: 'profile' },
  email: { tab: 'outreach', section: 'email' },
  campaigns: { tab: 'outreach', section: 'sequences' },
  calls: { tab: 'outreach', section: 'calls' },
  reasoning: { tab: 'qualification', section: 'reasoning' },
  evidence: { tab: 'qualification', section: 'evidence' },
  history: { tab: 'qualification', section: 'history' },
  feedback: { tab: 'qualification', section: 'feedback' },
  comments: { tab: 'activity', section: 'comments' },
};

/**
 * Resolves a company-page tab segment from the URL.
 * New tab ids map to themselves with no section; legacy tab ids map to their new tab + section;
 * anything else falls back to `profile`.
 */
export function resolveTab(raw?: string): { tab: LeadTab; section?: LeadSection } {
  if (!raw) return { tab: 'profile' };
  if ((leadTabs as readonly string[]).includes(raw)) {
    return { tab: raw as LeadTab };
  }
  if (Object.hasOwn(legacyTabs, raw)) {
    const mapped = legacyTabs[raw];
    return mapped.section ? { tab: mapped.tab, section: mapped.section } : { tab: mapped.tab };
  }
  return { tab: 'profile' };
}

/** Validates an explicit section slug against the tab it belongs to. */
export function resolveSectionForTab(tab: LeadTab, raw?: string): LeadSection | undefined {
  if (!raw) return undefined;
  return sectionsByTab[tab].includes(raw as LeadSection) ? (raw as LeadSection) : undefined;
}

/** Arrow-key / Home / End tab index helper for the company tablist. */
export function nextTabIndex(current: number, total: number, key: string): number | null {
  if (total <= 0) return null;
  if (key === 'ArrowRight') return (current + 1) % total;
  if (key === 'ArrowLeft') return (current - 1 + total) % total;
  if (key === 'Home') return 0;
  if (key === 'End') return total - 1;
  return null;
}
