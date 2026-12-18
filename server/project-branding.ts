import type { Express, Request } from 'express';
import { z } from 'zod';
import { hexColourPattern, readableOnWhite, suggestReadableColour } from '../shared/appearance';
import { adminOnly, recheckAdminWrite } from './auth';
import { audit, now, type DB } from './database';
import { canReach, getProject } from './lead-query';
import { readLogo, sendLogo, uploadLogo, type LogoRow } from './logo';
import { HttpError, positiveId } from './validation';

const branding = z
  .object({
    brand_colour: z.string().regex(hexColourPattern).toUpperCase().nullable(),
    show_stripe: z.boolean(),
  })
  .strict();

const base = '/api/projects/:projectId';

export function installProjectBranding(app: Express, db: DB) {
  app.put(base + '/branding', adminOnly, (req, res) => {
    const id = positiveId(req.params.projectId);
    const { brand_colour, show_stripe } = branding.parse(req.body);
    if (brand_colour && !readableOnWhite(brand_colour))
      throw new HttpError(
        400,
        `This colour is too light for white text. Try ${suggestReadableColour(brand_colour)}.`,
      );
    db.transaction(() => {
      const result = db
        .prepare('UPDATE projects SET brand_colour=?,show_stripe=?,updated_at=? WHERE id=?')
        .run(brand_colour, Number(show_stripe), now(), id);
      if (!result.changes) throw new HttpError(404, 'Project not found.');
      audit(db, id, req.user.name, 'project.branding_updated', brand_colour ?? 'default');
    })();
    res.json(getProject(db, id));
  });

  const saveLogo = db.transaction(
    (id: number, req: Request, logo: ReturnType<typeof readLogo> | null) => {
      // Multipart parsing can outlast both the access and archive checks.
      const actor = recheckAdminWrite(db, req);
      const row = db
        .prepare('SELECT archived_at,logo_updated_at FROM projects WHERE id=?')
        .get(id) as { archived_at: string | null; logo_updated_at: string } | undefined;
      if (!row) throw new HttpError(404, 'Project not found.');
      if (row.archived_at) throw new HttpError(409, 'This project is archived. Restore it first.');
      const stamp = new Date(
        Math.max(Date.now(), (Date.parse(row.logo_updated_at) || 0) + 1),
      ).toISOString();
      db.prepare(
        'UPDATE projects SET logo=?,logo_type=?,logo_updated_at=?,updated_at=? WHERE id=?',
      ).run(logo?.buffer ?? null, logo?.type ?? null, stamp, stamp, id);
      audit(db, id, actor.name, logo ? 'project.logo_updated' : 'project.logo_removed', 'logo');
    },
  );

  app.put(base + '/logo', adminOnly, uploadLogo, (req, res) => {
    const id = positiveId(req.params.projectId);
    saveLogo.immediate(id, req, readLogo(req.file));
    res.json(getProject(db, id));
  });
  app.delete(base + '/logo', adminOnly, (req, res) => {
    const id = positiveId(req.params.projectId);
    saveLogo.immediate(id, req, null);
    res.json(getProject(db, id));
  });
  app.get(base + '/logo', (req, res) => {
    const id = positiveId(req.params.projectId);
    if (!canReach(db, req.user, id)) throw new HttpError(404, 'Project not found.');
    const row = db
      .prepare('SELECT logo,logo_type FROM projects WHERE id=? AND logo IS NOT NULL')
      .get(id) as LogoRow | undefined;
    sendLogo(res, row);
  });
}
