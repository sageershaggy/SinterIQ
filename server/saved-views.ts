import type { Express, Request } from 'express';
import { z } from 'zod';
import type { DB } from './database';
import { addedRange } from './lead-filters';
import { getProject, leadQuerySchema } from './lead-query';
import { HttpError, positiveId } from './validation';
import { viewPages, viewColumns, type ViewPage } from '../shared/saved-views';
import { salesFilters } from './sales-filters';

const name = z.string().trim().min(1).max(60);
const fields = z
  .object({
    name,
    filters: z.record(z.string(), z.union([z.string(), z.array(z.string())])),
    columns: z.array(z.string()).max(12),
    sort: z.string(),
    shared: z.boolean(),
  })
  .strict();
const create = fields.partial().extend({ name, page: z.enum(viewPages) });
export const pipelineFilters = leadQuerySchema.pick({
  assignee: true,
  inactive: true,
  lead_status: true,
  sort: true,
});
function validate(
  page: ViewPage,
  { filters, sort, columns }: Pick<z.infer<typeof fields>, 'filters' | 'sort' | 'columns'>,
) {
  const schema =
    page === 'sales' ? salesFilters : page === 'pipeline' ? pipelineFilters : leadQuerySchema;
  schema.strict().parse({ ...filters, sort });
  if (page === 'companies') {
    const input = leadQuerySchema.parse(filters);
    addedRange(input);
    if (input.entered_from && input.entered_to && input.entered_from > input.entered_to)
      throw new HttpError(400, 'Choose an end date after the start date.');
  }
  if (
    'sort' in filters ||
    columns.some((c) => !viewColumns[page].includes(c)) ||
    new Set(columns).size !== columns.length ||
    JSON.stringify(filters).length > 16000
  )
    throw new HttpError(400, 'Choose valid filters and columns.');
}
type Row = {
  id: number;
  owner_id: number;
  name: string;
  page: ViewPage;
  shared: number;
  pinned: number;
  filters_json: string;
  columns_json: string;
  sort: string;
};
function serialize({ filters_json, columns_json, shared, pinned, ...row }: Row, id: number) {
  return {
    ...row,
    mine: row.owner_id === id,
    shared: Boolean(shared),
    pinned: Boolean(pinned),
    filters: JSON.parse(filters_json),
    columns: JSON.parse(columns_json),
  };
}
export function installSavedViews(app: Express, db: DB, clock: () => number) {
  const path = '/api/projects/:projectId/saved-views';
  const project = (req: Request) => getProject(db, positiveId(req.params.projectId), req.user).id;
  const read = `SELECT v.*, EXISTS(SELECT 1 FROM saved_view_pins p WHERE p.project_id=v.project_id AND p.view_id=v.id AND p.account_id=?) pinned FROM saved_views v WHERE v.project_id=?`;
  function find(req: Request, mode: 'pin' | 'patch' | 'delete') {
    const pid = project(req),
      id = positiveId(req.params.viewId);
    const row = db.prepare(read + ' AND v.id=?').get(req.user.id, pid, id) as Row | undefined;
    const canDeletePrivate = mode === 'delete' && req.user.role === 'admin';
    if (!row || (!row.shared && row.owner_id !== req.user.id && !canDeletePrivate))
      throw new HttpError(404, 'View not found.');
    if (mode !== 'pin' && row.owner_id !== req.user.id && req.user.role !== 'admin')
      throw new HttpError(403, 'Only the owner or a Manager can change this view.');
    return { pid, id, row };
  }
  app.get(path, (req, res) => {
    const pid = project(req),
      page = z.enum(viewPages).parse(req.query.page);
    const uid = req.user.id;
    const rows = db
      .prepare(
        read + ' AND v.page=? AND (v.owner_id=? OR v.shared=1) ORDER BY v.name COLLATE NOCASE,v.id',
      )
      .all(uid, pid, page, uid) as Row[];
    res.json(rows.map((r) => serialize(r, uid)));
  });
  app.post(path, (req, res) => {
    const pid = project(req);
    const {
      page,
      name,
      filters = {},
      sort = 'updated',
      columns = [],
      shared = false,
    } = create.parse(req.body);
    validate(page, { filters, sort, columns });
    const now = new Date(clock()).toISOString();
    const { lastInsertRowid } = db
      .prepare(
        'INSERT INTO saved_views(project_id,page,name,filters_json,columns_json,sort,owner_id,shared,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        pid,
        page,
        name,
        JSON.stringify(filters),
        JSON.stringify(columns),
        sort,
        req.user.id,
        +shared,
        now,
        now,
      );
    res
      .status(201)
      .json(
        serialize(
          db.prepare(read + ' AND v.id=?').get(req.user.id, pid, lastInsertRowid) as Row,
          req.user.id,
        ),
      );
  });
  app.patch(path + '/:viewId', (req, res) => {
    const { pid, id, row } = find(req, 'patch');
    const patch = fields.partial().parse(req.body);
    if (row.owner_id !== req.user.id && Object.keys(patch).some((k) => k !== 'shared'))
      throw new HttpError(403, 'Only the owner can change the name, filters or columns.');
    const input = { ...serialize(row, req.user.id), ...patch };
    validate(row.page, input);
    db.transaction(() => {
      db.prepare(
        'UPDATE saved_views SET name=?,filters_json=?,columns_json=?,sort=?,shared=?,updated_at=? WHERE project_id=? AND id=?',
      ).run(
        input.name,
        JSON.stringify(input.filters),
        JSON.stringify(input.columns),
        input.sort,
        +input.shared,
        new Date(clock()).toISOString(),
        pid,
        id,
      );
      if (!input.shared)
        db.prepare(
          'DELETE FROM saved_view_pins WHERE project_id=? AND view_id=? AND account_id<>?',
        ).run(pid, id, row.owner_id);
    })();
    res.json(input);
  });
  app.delete(path + '/:viewId', (req, res) => {
    const { pid, id } = find(req, 'delete');
    db.prepare('DELETE FROM saved_views WHERE project_id=? AND id=?').run(pid, id);
    res.sendStatus(204);
  });
  app.put(path + '/:viewId/pin', (req, res) => {
    const { pid, id } = find(req, 'pin');
    const { pinned } = z.object({ pinned: z.boolean() }).strict().parse(req.body);
    db.prepare(
      pinned
        ? 'INSERT OR IGNORE INTO saved_view_pins(project_id,view_id,account_id) VALUES(?,?,?)'
        : 'DELETE FROM saved_view_pins WHERE project_id=? AND view_id=? AND account_id=?',
    ).run(pid, id, req.user.id);
    res.json({ pinned });
  });
}
