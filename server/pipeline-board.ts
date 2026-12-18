import type { Express } from 'express';
import { z } from 'zod';
import { legacyStatusToStage, stages, type Stage } from '../shared/stages';
import { getAuditSettings } from './audit-routes';
import type { DB } from './database';
import { leadOrder } from './lead-filters';
import { getProject, leadFilter, leadQuerySchema } from './lead-query';
import { positiveId } from './validation';

export interface BoardCard {
  id: number;
  name: string;
  assigned_to_name: string | null;
  score: number | null;
  entered_at: string;
}

export interface BoardColumn {
  stage: Stage;
  count: number;
  cards: BoardCard[];
}

const pageSize = 25;
const query = leadQuerySchema
  .pick({ assignee: true })
  .extend({
    stage: z.enum(stages).optional(),
    offset: z.coerce.number().int().min(0).max(10_000_000).default(0),
  })
  .strict()
  .refine((input) => !input.offset || input.stage, 'Choose a stage to load more companies.');

// As in currentStage, read the newest event by id, even on an older database.
// A migration event supersedes the original raw value.
const legacyCases = Object.entries(legacyStatusToStage)
  .map(([old, stage]) => `WHEN '${old}' THEN '${stage}'`)
  .join(' ');

export function installPipelineBoard(app: Express, db: DB) {
  app.get('/api/projects/:projectId/pipeline-board', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const { stage, offset, assignee } = query.parse(req.query);
    const filters = leadQuerySchema.parse({ assignee });
    const { where, params } = leadFilter(project, filters, req.user.id);
    const { stage_enabled } = getAuditSettings(db);
    const columns: BoardColumn[] = stages
      .filter((s) => (!stage || s === stage) && (stage_enabled || s !== 'AUDIT_SENT'))
      .map((stage) => ({ stage, count: 0, cards: [] }));
    if (!columns.length) return res.json({ columns });

    // Count before slicing, so each column has its own page. Keep the first row
    // for the count alone if the column shrank past the requested offset.
    const rows = db
      .prepare(
        `
      WITH current AS (
        SELECT l.id, l.name, l.assigned_to, l.score, l.updated_at,
          CASE e.to_status ${legacyCases} ELSE COALESCE(e.to_status, 'NEW') END AS stage,
          COALESCE(e.created_at, l.created_at) AS entered_at
        FROM leads l
        LEFT JOIN lead_status_events e ON e.project_id=l.project_id AND e.lead_id=l.id
          AND e.id=(SELECT s.id FROM lead_status_events s
                    WHERE s.project_id=l.project_id AND s.lead_id=l.id ORDER BY s.id DESC LIMIT 1)
        WHERE ${where}
      ), ranked AS (
        SELECT l.*, COUNT(*) OVER (PARTITION BY stage) AS total,
          ROW_NUMBER() OVER (PARTITION BY stage ORDER BY ${leadOrder(filters.sort)}) AS position
        FROM current l WHERE stage IN (${columns.map(() => '?').join(',')})
      )
      SELECT r.id, r.name, r.stage, r.score, r.entered_at, r.total, r.position, a.name AS assigned_to_name
      FROM ranked r LEFT JOIN accounts a ON a.id=r.assigned_to
      WHERE r.position BETWEEN ? AND ? OR (r.position=1 AND r.total<=?)
      ORDER BY r.stage, r.position
    `,
      )
      .all(
        ...params,
        ...columns.map((c) => c.stage),
        offset + 1,
        offset + pageSize,
        offset,
      ) as Array<BoardCard & { stage: Stage; total: number; position: number }>;
    for (const { stage, total, position, ...card } of rows) {
      const column = columns.find((c) => c.stage === stage)!;
      column.count = total;
      if (position > offset) column.cards.push(card);
    }
    res.json({ columns });
  });
}
