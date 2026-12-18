import { z } from 'zod';
import type { DB } from './database';
import { parseTimeZone } from '../shared/lead-filters';
import { hasPostalAddress } from '../shared/mailbox-status';
import { stageLabels } from '../shared/stages';
import { parseThemeId } from '../shared/appearance';

export function workspaceTheme(db: DB) {
  return parseThemeId(
    db.prepare("SELECT value FROM settings WHERE key='workspace_theme'").pluck().get(),
  );
}

export const workspaceZoneSchema = z
  .string()
  .max(100)
  .refine((v) => parseTimeZone(v)?.kind === 'iana', 'Choose a valid time zone.');

export function readWorkspaceIdentity(db: DB) {
  const row = db
    .prepare(
      'SELECT company_name,product_name,support_email,footer_address,footer_note,stage_labels_json,logo IS NOT NULL AS has_logo FROM workspace_profile WHERE id=1',
    )
    .get() as {
    company_name: string;
    product_name: string;
    support_email: string;
    footer_address: string;
    footer_note: string;
    stage_labels_json: string;
    has_logo: number;
  };
  const { stage_labels_json, has_logo, ...identity } = row;
  return {
    ...identity,
    has_logo: !!has_logo,
    stage_labels: { ...stageLabels, ...JSON.parse(stage_labels_json) } as typeof stageLabels,
  };
}

export function installWorkspaceProfileSchema(db: DB) {
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_profile (
 id INTEGER PRIMARY KEY CHECK(id=1), company_name TEXT NOT NULL DEFAULT '',
 product_name TEXT NOT NULL DEFAULT 'IMT', support_email TEXT NOT NULL DEFAULT '',
 footer_address TEXT NOT NULL DEFAULT '', footer_note TEXT NOT NULL DEFAULT '',
 logo BLOB, logo_type TEXT, stage_labels_json TEXT NOT NULL DEFAULT '{}',
 onboarded_at TEXT, updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT ''
 );
 INSERT OR IGNORE INTO workspace_profile(id) VALUES(1);`);
}

export function workspaceFooter(db: DB, signature: string) {
  if (hasPostalAddress(signature)) return [];
  const row = db
    .prepare('SELECT company_name,footer_address,footer_note FROM workspace_profile WHERE id=1')
    .get() as { company_name: string; footer_address: string; footer_note: string };
  return [row.company_name, row.footer_address, row.footer_note].filter(Boolean);
}
export function workspaceProductName(db: DB) {
  return String(
    db.prepare('SELECT product_name FROM workspace_profile WHERE id=1').pluck().get() || 'IMT',
  );
}

export function savedWorkspaceZone(db: DB): string | undefined {
  return db.prepare("SELECT value FROM settings WHERE key='workspace_time_zone'").pluck().get() as
    string | undefined;
}
