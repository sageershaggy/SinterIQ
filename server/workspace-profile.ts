import type { Express } from 'express';
import { z } from 'zod';
import { themeIds } from '../shared/appearance';
import { audit, now, type DB } from './database';
import { adminOnly, recheckAdminWrite } from './auth';
import { readLogo, sendLogo, uploadLogo, type LogoRow } from './logo';
import { HttpError } from './validation';
import {
  readWorkspaceIdentity,
  workspaceTheme,
  workspaceZoneSchema,
} from './workspace-profile-schema';
import {
  saveSetting,
  workspaceSettings,
  settings,
  writeWorkspaceSetting,
} from './workspace-settings';
export { workspaceSettings } from './workspace-settings';
import { stages, stageLabels, type Stage } from '../shared/stages';
import { hasPlan } from './limits';
import type { WorkspaceProfile } from '../shared/workspace-profile';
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
    time_zone: line(100).pipe(workspaceZoneSchema),
    stage_labels: z.partialRecord(z.enum(stages), line(30).min(1)),
  })
  .partial()
  .strict();

export function getProfile(db: DB): WorkspaceProfile {
  const settings = getAuditSettings(db);
  return {
    ...readWorkspaceIdentity(db),
    time_zone: settings.time_zone,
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

const route = '/api/workspace';
export function installPublicWorkspace(app: Express, db: DB) {
  app.get(route + '/public', (_req, res) => {
    const row = db
      .prepare('SELECT product_name,logo IS NOT NULL AS has_logo FROM workspace_profile WHERE id=1')
      .get() as { product_name: string; has_logo: number };
    res.json({ product_name: row.product_name, has_logo: !!row.has_logo, theme: workspaceTheme(db) });
  });
}
export function installWorkspaceProfile(app: Express, db: DB) {
  app.get(route, (req, res) =>
    res.json(req.user.role === 'admin' ? { ...getProfile(db), ...(hasPlan(db) ? { has_plan:true } : {}) } : profileForViewer(db)),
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
    db.transaction(() => {
      writeWorkspaceSetting(db, def, req.body);
      audit(db, null, req.user.name, 'workspace.setting_updated', def.key);
    })();
    res.json(settings(db).find((item) => item.key === def.key));
  });
  app.put(route + '/theme', adminOnly, (req, res) => {
    const { theme } = z.object({ theme: z.enum(themeIds) }).strict().parse(req.body);
    db.transaction(() => {
      db.prepare(saveSetting).run('workspace_theme', theme);
      audit(db, null, req.user.name, 'workspace.theme_updated', theme);
    })();
    res.json({ theme });
  });
  app.put(route + '/logo', adminOnly, uploadLogo, (req, res) => {
    const { buffer, type } = readLogo(req.file);
    db.transaction(() => {
      const actor = recheckAdminWrite(db, req);
      db.prepare(
        'UPDATE workspace_profile SET logo=?,logo_type=?,updated_by=?,updated_at=? WHERE id=1',
      ).run(buffer, type, actor.name, now());
      audit(db, null, actor.name, 'workspace.profile_updated', 'logo');
    }).immediate();
    res.json({ has_logo: true });
  });
  app.get(route + '/logo', (_req, res) => {
    const row = db
      .prepare('SELECT logo,logo_type FROM workspace_profile WHERE id=1 AND logo IS NOT NULL')
      .get() as LogoRow | undefined;
    sendLogo(res, row);
  });
}
