import { settingsPatchSchema, validateDnaSettings } from './dna-refresh';
import { z } from 'zod';
import type { DB } from './database';
import type { WorkspaceSetting, SettingValue } from '../shared/workspace-profile';
import { HttpError } from './validation';
import { parseTimeZone } from '../shared/lead-filters';
import {
  DEFAULT_IMT_LANES,
  DEFAULT_IMT_CHANNELS,
  DEFAULT_CAMPAIGN_CONSENT,
} from '../shared/campaigns';
import { workspaceListSchema, consentWordingSchema } from './workspace-lists';
import { DEFAULT_WORKING_HOURS, DEFAULT_DEAL_CURRENCIES } from '../shared/sales';
import { parseWorkingHours } from './sales';
import { DEFAULT_SCORECARD_TARGETS } from '../shared/scorecard';
import { scorecardTargetsFullSchema } from './scorecard';
import { validateVideoHosts } from './video-validation';
import { parsePriceTable } from './ai-cost-routes';
import { DNA_REFRESH_DEFAULTS } from '../shared/dna-refresh';
import { DEFAULT_CONTACT_RHYTHM } from '../shared/contact-rhythm';
import { DEFAULT_SENDING_POLICY } from '../shared/sending-policy';
import { updateRhythmSchema, saveContactRhythmSetting, readContactRhythm } from './contact-rhythm';
import {
  updateSendingPolicySchema,
  saveSendingPolicySetting,
  readSendingPolicy,
} from './sending-policy';

export const workspaceZoneSchema = z
  .string()
  .max(100)
  .refine((v) => parseTimeZone(v)?.kind === 'iana', 'Choose a valid time zone.');
const bounded = (min: number, max = 100) => z.number().int().min(min).max(max);
const currencies = z
  .array(
    z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/),
  )
  .min(1)
  .max(100)
  .transform((values) => [...new Set(values)]);
const templates = z
  .record(z.string().trim().min(1).max(100), z.enum(['conversation', 'grid', 'timeline']))
  .refine((v) => Object.keys(v).length <= 100);

interface SettingDef {
  key: string;
  label: string;
  group: string;
  schema: z.ZodType;
  default: SettingValue;
  ownerTask: string;
}
function setting(
  key: string,
  label: string,
  group: string,
  schema: z.ZodType,
  fallback: SettingValue,
  ownerTask: string,
): SettingDef {
  return { key, label, group, schema, default: fallback, ownerTask };
}
export const workspaceSettings: SettingDef[] = [
  setting('audit_weekly_cap', 'Weekly audit cap', 'Targets', bounded(0), 10, '4.3'),
  setting(
    'stage_audit_sent_enabled',
    'Use the Audit sent stage',
    'Pipeline',
    z.boolean(),
    true,
    '4.3',
  ),
  setting('qualify_threshold', 'Qualifying score', 'Targets', bounded(1), 60, '1.6'),
  setting(
    'today_interested_target',
    'Interested companies per day',
    'Targets',
    bounded(1),
    3,
    '1.10',
  ),
  setting(
    'workspace_time_zone',
    'Workspace time zone',
    'Time',
    workspaceZoneSchema,
    'Asia/Dubai',
    '4.3',
  ),
  setting(
    'sales_working_hours',
    'Sales working hours',
    'Sales',
    z.unknown().transform(parseWorkingHours),
    DEFAULT_WORKING_HOURS,
    '1.9',
  ),
  setting(
    'deal_currencies',
    'Deal currencies',
    'Lists',
    currencies,
    DEFAULT_DEAL_CURRENCIES,
    '1.9',
  ),
  setting('imt_lanes', 'Campaign lanes', 'Lists', workspaceListSchema, DEFAULT_IMT_LANES, '3.1'),
  setting(
    'imt_channels',
    'Campaign channels',
    'Lists',
    workspaceListSchema,
    DEFAULT_IMT_CHANNELS,
    '3.1',
  ),
  setting(
    'campaign_consent_default',
    'Campaign consent',
    'Campaigns',
    consentWordingSchema,
    DEFAULT_CAMPAIGN_CONSENT,
    '3.1',
  ),
  setting(
    'video_hosts',
    'Video hosts',
    'Lists',
    z.array(z.string()).max(30).transform(validateVideoHosts),
    ['loom.com', 'youtube.com', 'youtu.be', 'vimeo.com', 'wistia.com', 'drive.google.com'],
    '4.2',
  ),
  setting('video_min_score', 'Minimum video score', 'Targets', bounded(0), 80, '4.2'),
  setting(
    'scorecard_targets',
    'Scorecard targets',
    'Targets',
    scorecardTargetsFullSchema,
    DEFAULT_SCORECARD_TARGETS,
    '3.6',
  ),
  setting('whatsapp_enabled', 'Enable WhatsApp', 'Messaging', z.boolean(), false, '4.4'),
  setting(
    'ai_price_table',
    'AI prices',
    'AI',
    z.unknown().transform((prices) => parsePriceTable({ prices })),
    {},
    '4.5',
  ),
  setting(
    'image_template_map',
    'Image templates',
    'Images',
    templates,
    { partner: 'grid', 'lead engine': 'grid', delivery: 'timeline', capacity: 'timeline' },
    '4.1',
  ),
  setting(
    'contact_rhythm',
    'Contact rhythm',
    'Messaging',
    updateRhythmSchema,
    DEFAULT_CONTACT_RHYTHM,
    '2.5',
  ),
  setting(
    'sending_policy',
    'Sending rules',
    'Messaging',
    updateSendingPolicySchema,
    DEFAULT_SENDING_POLICY,
    '2.2',
  ),
  ...Object.entries(DNA_REFRESH_DEFAULTS).map(([key, fallback]) => {
    return setting(
      key,
      key.slice(4).replaceAll('_', ' '),
      'DNA',
      settingsPatchSchema.shape[key as keyof typeof DNA_REFRESH_DEFAULTS].unwrap(),
      fallback,
      '3.5',
    );
  }),
];

function decode(db: DB, def: SettingDef, raw: string) {
  if (def.key === 'contact_rhythm') return readContactRhythm(db);
  if (def.key === 'sending_policy') return readSendingPolicy(db);
  switch (typeof def.default) {
    case 'boolean':
      return raw === '1' ? true : raw === '0' ? false : undefined;
    case 'number':
      return Number(raw);
    case 'string':
      return raw;
    default:
      return JSON.parse(raw);
  }
}
export function settings(db: DB): WorkspaceSetting[] {
  const read = db.prepare('SELECT value FROM settings WHERE key=?').pluck();
  return workspaceSettings.map((def) => {
    const { key, label, group, schema, default: fallback } = def;
    const raw = read.get(key) as string | undefined;
    const base = { key, label, group, default: fallback };
    if (raw !== undefined) {
      try {
        const value = schema.parse(decode(db, def, raw)) as SettingValue;
        return { ...base, value, source: 'saved' };
      } catch (error) {
        if (!(
          error instanceof SyntaxError ||
          error instanceof z.ZodError ||
          error instanceof HttpError
        ))
          throw error;
      }
    }
    return { ...base, value: fallback, source: 'default' };
  });
}
export const saveSetting =
  'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value';
export function writeWorkspaceSetting(db: DB, def: SettingDef, input: unknown) {
  const { value } = z.object({ value: def.schema }).strict().parse(input);
  if (def.key === 'contact_rhythm')
    return saveContactRhythmSetting(db, updateRhythmSchema.parse(value));
  if (def.key === 'sending_policy')
    return saveSendingPolicySetting(db, updateSendingPolicySchema.parse(value));
  const stored =
    typeof value === 'boolean'
      ? String(Number(value))
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  if (def.key.startsWith('dna_')) validateDnaSettings(db, { [def.key]: value });
  db.prepare(saveSetting).run(def.key, stored);
}
