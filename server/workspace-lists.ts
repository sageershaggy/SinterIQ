import { z } from 'zod';
import {
  DEFAULT_CAMPAIGN_CONSENT,
  DEFAULT_IMT_CHANNELS,
  DEFAULT_IMT_LANES,
  type ImtLists,
} from '../shared/campaigns';
import type { DB } from './database';

export const IMT_LANES_KEY = 'imt_lanes';
export const IMT_CHANNELS_KEY = 'imt_channels';
export const CAMPAIGN_CONSENT_DEFAULT_KEY = 'campaign_consent_default';

const listItemSchema = z
  .string()
  .transform((value) => value.trim())
  .refine((value) => value.length >= 1 && value.length <= 40, {
    message: 'Each item must be 1–40 characters.',
  });

export const workspaceListSchema = z
  .array(listItemSchema)
  .min(1, 'Keep at least 1 item.')
  .max(20, 'Use at most 20 items.')
  .refine(
    (items) => {
      const seen = new Set<string>();
      for (const item of items) {
        const key = item.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
      }
      return true;
    },
    { message: 'Items must be unique (ignoring case).' },
  );

export const consentWordingSchema = z
  .string()
  .transform((value) => value.trim())
  .refine((value) => value.length >= 20 && value.length <= 600, {
    message: 'Consent wording must be 20–600 characters.',
  })
  .refine((value) => !/[<>]/.test(value), {
    message: 'Consent wording cannot contain HTML.',
  });

export const imtListsSchema = z
  .object({
    lanes: workspaceListSchema,
    channels: workspaceListSchema,
    consent_default: consentWordingSchema,
  })
  .strict();

/**
 * Reads a workspace list from `settings(key, value)` as a JSON array of 1–20 unique strings
 * (1–40 characters each), falling back to the seeded default when absent or unreadable.
 */
export function readList(db: DB, key: string, fallback: readonly string[]): string[] {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key) as
    | { value: string }
    | undefined;
  if (!row) return [...fallback];
  try {
    const parsed = workspaceListSchema.safeParse(JSON.parse(row.value));
    if (parsed.success) return parsed.data;
  } catch {
    // Fall back to default if corrupted.
  }
  return [...fallback];
}

export function readLanes(db: DB): string[] {
  return readList(db, IMT_LANES_KEY, DEFAULT_IMT_LANES);
}

export function readChannels(db: DB): string[] {
  return readList(db, IMT_CHANNELS_KEY, DEFAULT_IMT_CHANNELS);
}

export function readConsentDefault(db: DB): string {
  const row = db
    .prepare('SELECT value FROM settings WHERE key=?')
    .get(CAMPAIGN_CONSENT_DEFAULT_KEY) as { value: string } | undefined;
  if (!row) return DEFAULT_CAMPAIGN_CONSENT;
  const parsed = consentWordingSchema.safeParse(row.value);
  return parsed.success ? parsed.data : DEFAULT_CAMPAIGN_CONSENT;
}

export function readImtLists(db: DB): ImtLists {
  return {
    lanes: readLanes(db),
    channels: readChannels(db),
    consent_default: readConsentDefault(db),
  };
}

export function saveImtLists(db: DB, input: ImtLists): ImtLists {
  const clean = imtListsSchema.parse(input);
  db.transaction(() => {
    const upsert = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    upsert.run(IMT_LANES_KEY, JSON.stringify(clean.lanes));
    upsert.run(IMT_CHANNELS_KEY, JSON.stringify(clean.channels));
    upsert.run(CAMPAIGN_CONSENT_DEFAULT_KEY, clean.consent_default);
  })();
  return readImtLists(db);
}
