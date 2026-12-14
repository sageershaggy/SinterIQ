import type { Express } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { audit, now, type DB } from './database';
import { adminOnly } from './auth';
import { detectFileType, imageSize } from './email-files';
import { HttpError } from './validation';
import { parseTimeZone } from '../shared/lead-filters';
import { stages, stageLabels, type Stage } from '../shared/stages';
import type { WorkspaceProfile, WorkspaceSetting } from '../shared/workspace-profile';
import { getAuditSettings } from './audit-routes';

const line = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[^\p{Cc}]*$/u, 'Use one line of plain text.')
    .trim();
const fields = z
  .object({
    company_name: line(120),
    product_name: line(40).min(1),
    support_email: line(254).email().or(z.literal('')),
    footer_address: line(300),
    footer_note: line(300),
    time_zone: line(100).refine((zone) => !!parseTimeZone(zone), 'Choose a valid time zone.'),
    stage_labels: z.partialRecord(z.enum(stages), line(30).min(1)),
  })
  .partial()
  .strict();

export function getProfile(db: DB): WorkspaceProfile {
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
  const settings = getAuditSettings(db);
  return {
    ...identity,
    has_logo: !!has_logo,
    time_zone: settings.time_zone,
    stage_labels: { ...stageLabels, ...JSON.parse(stage_labels_json) },
    stages_enabled: stages.filter((s) => settings.stage_enabled || s !== 'AUDIT_SENT'),
  };
}
export function profileForViewer(db: DB) {
  const { footer_note, footer_address, ...publicFields } = getProfile(db);
  return publicFields;
}
export function stageLabel(db: DB, key: Stage) {
  return getProfile(db).stage_labels[key];
}

const bounded = (min: number) => z.number().int().min(min).max(100);
export const workspaceSettings = [
  {
    key: 'audit_weekly_cap',
    label: 'Weekly audit cap',
    group: 'Targets',
    schema: bounded(0),
    default: 10,
    ownerTask: '4.3',
  },
  {
    key: 'stage_audit_sent_enabled',
    label: 'Use the Audit sent stage',
    group: 'Pipeline',
    schema: z.boolean(),
    default: true,
    ownerTask: '4.3',
  },
  {
    key: 'qualify_threshold',
    label: 'Qualifying score',
    group: 'Targets',
    schema: bounded(1),
    default: 60,
    ownerTask: '1.6',
  },
  {
    key: 'today_interested_target',
    label: 'Interested companies per day',
    group: 'Targets',
    schema: bounded(1),
    default: 3,
    ownerTask: '1.10',
  },
];
function settings(db: DB): WorkspaceSetting[] {
  const read = db.prepare('SELECT value FROM settings WHERE key=?').pluck();
  return workspaceSettings.map(({ key, label, group, schema, default: fallback }) => {
    const raw = read.get(key);
    const parsed = schema.safeParse(typeof fallback === 'boolean' ? raw === '1' : Number(raw));
    const saved = raw !== undefined && parsed.success;
    return {
      key,
      label,
      group,
      value: saved ? parsed.data : fallback,
      default: fallback,
      source: saved ? 'saved' : 'default',
    };
  });
}
const saveSetting =
  'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value';
const route = '/api/workspace';
export function installPublicWorkspace(app: Express, db: DB) {
  app.get(route + '/public', (_req, res) => {
    const row = db
      .prepare('SELECT product_name,logo IS NOT NULL AS has_logo FROM workspace_profile WHERE id=1')
      .get() as { product_name: string; has_logo: number };
    res.json({ product_name: row.product_name, has_logo: !!row.has_logo });
  });
}
export function installWorkspaceProfile(app: Express, db: DB) {
  app.get(route, (req, res) =>
    res.json(req.user.role === 'admin' ? getProfile(db) : profileForViewer(db)),
  );
  app.put(route, adminOnly, (req, res) => {
    const data = fields.parse(req.body);
    db.transaction(() => {
      const old = getProfile(db);
      const next = { ...old, ...data };
      const labels = data.stage_labels
        ? { ...stageLabels, ...data.stage_labels }
        : old.stage_labels;
      if (new Set(stages.map((key) => labels[key].toLowerCase())).size !== stages.length)
        throw new HttpError(400, 'Use a different name for each stage.');
      const overrides = Object.fromEntries(
        stages.filter((key) => labels[key] !== stageLabels[key]).map((key) => [key, labels[key]]),
      );
      db.prepare(
        'UPDATE workspace_profile SET company_name=?,product_name=?,support_email=?,footer_address=?,footer_note=?,stage_labels_json=?,updated_by=?,updated_at=? WHERE id=1',
      ).run(
        next.company_name,
        next.product_name,
        next.support_email,
        next.footer_address,
        next.footer_note,
        JSON.stringify(overrides),
        req.user.name,
        now(),
      );
      if (data.time_zone !== undefined)
        db.prepare(saveSetting).run('workspace_time_zone', data.time_zone);
      audit(db, null, req.user.name, 'workspace.profile_updated', Object.keys(data).join(', '));
    })();
    res.json(getProfile(db));
  });
  app.get(route + '/settings', adminOnly, (_req, res) => res.json(settings(db)));
  app.put(route + '/settings/:key', adminOnly, (req, res) => {
    const def = workspaceSettings.find((item) => item.key === req.params.key);
    if (!def) throw new HttpError(404, 'Unknown workspace setting.');
    const { value } = z.object({ value: def.schema }).strict().parse(req.body);
    db.transaction(() => {
      db.prepare(saveSetting).run(def.key, String(Number(value)));
      audit(db, null, req.user.name, 'workspace.setting_updated', def.key);
    })();
    res.json(settings(db).find((item) => item.key === def.key));
  });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { files: 1, fields: 0, fileSize: 200 * 1024 },
  }).single('logo');
  app.put(
    route + '/logo',
    adminOnly,
    (req, res, next) =>
      upload(req, res, (error) => {
        if (error)
          return next(
            new HttpError(
              error.code === 'LIMIT_FILE_SIZE' ? 413 : 400,
              'Choose one PNG or JPEG up to 200 KB.',
            ),
          );
        next();
      }),
    (req, res) => {
      if (!req.file) throw new HttpError(400, 'Choose a logo.');
      const { buffer, originalname } = req.file;
      const type = detectFileType(originalname, buffer, true).contentType;
      const size = imageSize(buffer, type);
      if (!size?.width || !size.height || size.width > 1200)
        throw new HttpError(400, 'Choose a valid image up to 1,200 pixels wide.');
      db.transaction(() => {
        db.prepare(
          'UPDATE workspace_profile SET logo=?,logo_type=?,updated_by=?,updated_at=? WHERE id=1',
        ).run(buffer, type, req.user.name, now());
        audit(db, null, req.user.name, 'workspace.profile_updated', 'logo');
      })();
      res.json({ has_logo: true });
    },
  );
  app.get(route + '/logo', (_req, res) => {
    const row = db
      .prepare('SELECT logo,logo_type FROM workspace_profile WHERE id=1 AND logo IS NOT NULL')
      .get() as { logo: Buffer; logo_type: string } | undefined;
    if (!row) throw new HttpError(404, 'No logo saved.');
    res
      .set({
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      })
      .type(row.logo_type)
      .send(row.logo);
  });
}
