import type { Role } from './roles';

// Most controls are workspace-wide. Only explicitly shared cards are shown to members.
type Access = 'manager' | 'everyone' | 'manager-self' | 'personal';

function item<Id extends string>(
  id: Id,
  label: string,
  keywords: string,
  access: Access = 'manager',
) {
  return { id, label, keywords, access };
}

export const settingsGroups = [
  {
    label: 'Your account',
    items: [
      item('password', 'Password and sign-in', 'login security sessions account', 'everyone'),
      item(
        'appearance',
        'Appearance',
        'your view dark light mode spacing density compact',
        'everyone',
      ),
    ],
  },
  {
    label: 'Workspace',
    items: [
      item(
        'workspace',
        'Company profile',
        'logo branding identity name footer plan data setup guide',
      ),
      item('company-theme', 'Company theme', 'appearance company theme palette colours colors', 'manager-self'),
      item('projects', 'Projects', 'workspace administration create archived restore'),
      item('team', 'Team', 'members invite roles users access activity assignments'),
      item('guide-book', 'Team guide book', 'guides manual help documentation'),
    ],
  },
  {
    label: 'Sales process',
    items: [
      item(
        'crm',
        'CRM fields and pipeline',
        'account monday summary email revenue targets',
        'everyone',
      ),
      item('qualification', 'Qualification', 'fit score threshold qualify checks'),
      item('contact-rhythm', 'Contact rhythm', 'follow up cadence outreach'),
      item('dna', 'Company DNA', 'questions refresh research website'),
      item('lists', 'Lists', 'dropdown options choices'),
      item('working-hours', 'Working hours', 'schedule business days time zone'),
      item('targets', 'Targets', 'scorecard goals performance'),
      item('weekly-audits', 'Weekly audits', 'audit sent stage limit cap'),
      item('alerts', 'Alerts', 'webhooks notifications'),
    ],
  },
  {
    label: 'Email and outreach',
    items: [
      item('mailboxes', 'Mailboxes', 'sender incoming imap delivery paused'),
      item('brands', 'Brands', 'voice tone proof'),
      item('system-email', 'System email', 'smtp sender invitations reset links'),
      item('video', 'Video replies', 'recording script'),
      item('flow-usage', 'Flow usage', 'kit video credits voice AI Studio limits renewal', 'manager-self'),
      item('whatsapp', 'WhatsApp', 'messaging consent'),
      item('website-status', 'Website status', 'chrome company extension pair connect', 'personal'),
    ],
  },
  {
    label: 'AI',
    items: [
      item('ai-provider', 'AI provider', 'models by task api key openai gemini openrouter'),
      item('assistant', 'Assistant', 'chat budget limits'),
      item('assistant-quality', 'Assistant quality', 'feedback ratings evaluation metrics'),
      item('ai-service-log', 'AI service log', 'agy codex timeouts requests failures', 'manager-self'),
      item('ai-workers', 'AI workers', 'bulk company checks claude agy codex pause sign-in', 'manager-self'),
      item('bulk-import', 'Bulk import', 'library companies checks workers schedule history', 'manager-self'),
      item('ai-cost', 'AI cost', 'planner prices pricing tokens usage estimates'),
      item('jev', 'Jev', 'fast decisions openrouter triage'),
    ],
  },
  {
    label: 'Lead sources',
    items: [
      item('google-places', 'Google Places', 'maps local search'),
      item('lead-library', 'Lead Library', 'google drive service account catalog csv'),
      item('hybrid-discovery', 'Hybrid discovery', 'search providers web'),
      item('upwork', 'Upwork', 'jobs signals'),
      item('extension', 'Chrome extension', 'capture usage install download browser', 'everyone'),
    ],
  },
  {
    label: 'Integrations',
    items: [
      item('calendar', 'Calendar', 'google microsoft calls sync', 'personal'),
      item('slack', 'Slack', 'notifications messages alerts', 'personal'),
    ],
  },
  {
    label: 'Security and audit',
    items: [
      item('signup-domains', 'Sign-up domains', 'signup registration allowed email'),
      item('audit', 'Audit history', 'log changes events', 'manager-self'),
      item('request-history', 'Request history', 'capture traces diagnostics', 'manager-self'),
    ],
  },
];

type SettingsItem = (typeof settingsGroups)[number]['items'][number];
export type SettingsSection = SettingsItem['id'];
export type SettingsGroup = { label: string; items: SettingsItem[] };
type Availability = Partial<Record<SettingsSection, boolean>>;

function filterGroups(groups: SettingsGroup[], keep: (item: SettingsItem) => boolean) {
  return groups
    .map(({ label, items }) => ({ label, items: items.filter(keep) }))
    .filter(({ items }) => items.length > 0);
}

export function visibleSettingsGroups(role: Role, readOnly = false, available: Availability = {}) {
  return filterGroups(settingsGroups, ({ id, access }) => {
    if (role !== 'admin' && (access === 'manager' || access === 'manager-self')) return false;
    if (readOnly && (access === 'personal' || access === 'manager-self')) return false;
    return available[id] !== false;
  });
}

export function searchSettings(groups: SettingsGroup[], search: string) {
  const words = search.trim().toLowerCase().split(/\s+/);
  return filterGroups(groups, ({ label, keywords }) => {
    const text = (label + ' ' + keywords).toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export function resolveSettingsSection(groups: SettingsGroup[], query: string): SettingsSection {
  const params = new URLSearchParams(query);
  const requested = params.get('section') ?? (params.get('activity') === 'today' ? 'team' : null);
  const items = groups.flatMap((group) => group.items);
  return (
    items.find(({ id }) => id === requested)?.id ??
    (items.some(({ id }) => id === 'workspace') ? 'workspace' : 'password')
  );
}
