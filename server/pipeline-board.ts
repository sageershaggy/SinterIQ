import type { SuggestionFilter } from '../shared/assistant';
import { calendarDayInTimeZone } from '../shared/lead-filters';
import { resolveScorecardTimeZone } from './scorecard';
import type { Express } from 'express';
import { z } from 'zod';
import { legacyStatusToStage, stages, type Stage } from '../shared/stages';
import { getAuditSettings } from './audit-routes';
import type { DB } from './database';
import { dealConfidenceWeightTenths } from '../shared/deal-fields';
import { readDealCurrencies } from './sales';
import { pipelineFilters } from './saved-views';
import { lastActivitySql, leadOrder } from './lead-filters';
import { getProject, companyListFilter, leadQuerySchema } from './lead-query';
import { positiveId } from './validation';

export interface BoardCard {
  id: number;
  name: string;
  deal_id?: number;
  deal_name?: string;
  assigned_to_name: string | null;
  score: number | null;
  entered_at: string;
  expected_value?: number | null;
  expected_currency?: string | null;
  expected_close_date?: string | null;
  stalled?: boolean;
  move?: {
    assigned_to: number | null;
    status: string;
    latest_run_id: number | null;
    stale: boolean;
  };
}

export interface BoardColumn {
  stage: Stage;
  count: number;
  companies?: number;
  cards: BoardCard[];
  totals: { currency: string; amount: number; weighted: number }[];
}

const pageSize = 25;
const query = pipelineFilters
  .extend({
    stage: z.enum(stages).optional(),
    details: z.literal('1').optional(),
    offset: z.coerce.number().int().min(0).max(10_000_000).default(0),
  })
  .strict()
  .refine((input) => !input.offset || input.stage, 'Choose a stage to load more companies.');

// As in currentStage, read the newest event by id, even on an older database.
// A migration event supersedes the original raw value.
const legacyCases = Object.entries(legacyStatusToStage)
  .map(([old, stage]) => `WHEN '${old}' THEN '${stage}'`)
  .join(' ');

const stageCase = `CASE e.to_status ${legacyCases} ELSE COALESCE(e.to_status, 'NEW') END`;

function boardSource(
  where: string,
  focus: SuggestionFilter<'pipeline'> | undefined,
  today: string,
  now: number,
  params: (string | number)[],
  audit: boolean,
) {
  if (focus) {
    where += ' AND ' + stageCase + " NOT IN ('WON','LOST','NOT_A_FIT','LATER')";
    if (!audit) where += ' AND ' + stageCase + " <> 'AUDIT_SENT'";
    if (focus === 'proposals') {
      where += ` AND ${stageCase}='PROPOSAL'
        AND (h.id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM opportunities o WHERE o.project_id=l.project_id AND o.lead_id=l.id))
        AND NOT EXISTS (SELECT 1 FROM incoming_messages i WHERE i.project_id=l.project_id AND i.lead_id=l.id
          AND i.received_at>=e.created_at AND i.reply_category<>'OUT_OF_OFFICE' AND i.notice NOT LIKE '%Delivery failure report%')`;
    } else {
      where += ' AND h.id IS NOT NULL';
      if (focus === 'idle') {
        where += ` AND max(${lastActivitySql},coalesce(julianday(h.updated_at),0)) <= julianday(?)`;
        params.push(new Date(now - 14 * 86400000).toISOString());
      } else if (focus === 'past_close') {
        where += " AND nullif(h.expected_close_date,'') < ?";
        params.push(today);
      } else where += " AND trim(coalesce(h.sales_next_step,''))=''";
    }
  }
  return `FROM leads l
        LEFT JOIN lead_status_events e ON e.project_id=l.project_id AND e.lead_id=l.id
          AND e.id=(SELECT s.id FROM lead_status_events s
                    WHERE s.project_id=l.project_id AND s.lead_id=l.id ORDER BY s.id DESC LIMIT 1)
        LEFT JOIN opportunities h ON h.project_id=l.project_id AND h.lead_id=l.id AND h.stage='OPEN'
        LEFT JOIN sales_handoffs sh ON sh.project_id=l.project_id AND sh.lead_id=l.id
        WHERE ${where}`;
}

// The board counts deals. Its Companies drill-down and export select each
// matching lead once, applying the same deal predicate before pagination.
export function focusedCompanyListFilter(db: DB, ...args: Parameters<typeof companyListFilter>) {
  const filter = companyListFilter(...args);
  const [project, { focus }, , now] = args;
  if (focus && focus !== 'first_contact') {
    const today = calendarDayInTimeZone(now, resolveScorecardTimeZone(db, undefined));
    filter.params.push(project.id);
    const source = boardSource(
      'l.project_id=? AND l.archived_at IS NULL',
      focus,
      today,
      now,
      filter.params,
      getAuditSettings(db).stage_enabled,
    );
    filter.where += ` AND l.id IN (SELECT l.id ${source})`;
  }
  return filter;
}

export function countBoardCards(
  db: DB,
  projectId: number,
  focus: SuggestionFilter<'pipeline'>,
  now: number,
) {
  const params: (number | string)[] = [projectId];
  const today = calendarDayInTimeZone(now, resolveScorecardTimeZone(db, undefined));
  const source = boardSource(
    'l.project_id=? AND l.archived_at IS NULL',
    focus,
    today,
    now,
    params,
    getAuditSettings(db).stage_enabled,
  );
  return db
    .prepare('SELECT count(*) ' + source)
    .pluck()
    .get(...params) as number;
}

export function installPipelineBoard(app: Express, db: DB, clock = Date.now) {
  app.get('/api/projects/:projectId/pipeline-board', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const { stage, offset, details, focus } = query.parse(req.query);
    const now = clock(),
      filters = leadQuerySchema.parse(req.query);
    const { where, params } = companyListFilter(project, filters, req.user, now, req.viewAs);
    const today = calendarDayInTimeZone(now, resolveScorecardTimeZone(db, undefined));
    const currency = readDealCurrencies(db)[0] || 'USD';
    const { stage_enabled } = getAuditSettings(db);
    const columns: BoardColumn[] = stages
      .filter((s) => (!stage || s === stage) && (stage_enabled || s !== 'AUDIT_SENT'))
      .map((stage) => ({ stage, count: 0, cards: [], totals: [] }));
    if (!columns.length) return res.json({ columns });

    // Count before slicing, so each column has its own page. Keep the first row
    // for the count alone if the column shrank past the requested offset.
    const source = boardSource(where, focus, today, now, params, stage_enabled);
    const weight = Object.entries(dealConfidenceWeightTenths)
      .map(([key, n]) => " WHEN '" + key + "' THEN " + n)
      .join('');
    const totals = db
      .prepare(
        `SELECT ${stageCase} AS stage, coalesce(h.expected_currency,?) AS currency, sum(h.expected_value) amount,
       sum(h.expected_value*(CASE h.confidence ${weight} ELSE 0 END)) AS tenths ${source}
       AND h.expected_value > 0 AND l.archived_at IS NULL
       AND ${stageCase} <> 'NOT_A_FIT' AND NOT (${stageCase}='LATER' AND sh.later_on IS NULL)
       AND (sh.later_on IS NULL OR sh.later_on<=?) GROUP BY 1,2 ORDER BY 2`,
      )
      .all(currency, ...params, today) as {
      stage: Stage;
      currency: string;
      amount: number;
      tenths: number;
    }[];
    for (const row of totals)
      columns
        .find((c) => c.stage === row.stage)
        ?.totals.push({
          currency: row.currency,
          amount: row.amount,
          weighted: Math.round(row.tenths / 10),
        });
    const rows = db
      .prepare(
        `
      WITH current AS (
        SELECT l.id,l.name,l.assigned_to,l.score,l.updated_at,l.created_at,l.industry,l.came_to_us_at,
          l.status,l.latest_run_id,l.training_version,l.qualified_revision,l.revision,
          h.id deal_id,h.name deal_name,h.owner_id,h.expected_value,h.expected_currency,h.expected_close_date,
          ROW_NUMBER() OVER (PARTITION BY l.id ORDER BY h.id) AS company_row,
          CASE WHEN h.id IS NULL AND e.to_status NOT IN ('WON','LOST') AND EXISTS(
            SELECT 1 FROM opportunities o WHERE o.project_id=l.project_id AND o.lead_id=l.id
          ) THEN 0 ELSE 1 END AS show_card,
          ${stageCase} AS stage,COALESCE(e.created_at,l.created_at) AS entered_at ${source}
      ), ranked AS (
        SELECT l.*, SUM(company_row=1) OVER (PARTITION BY stage) AS companies, SUM(show_card) OVER (PARTITION BY stage) AS total,
          ROW_NUMBER() OVER (PARTITION BY stage ORDER BY show_card DESC,${leadOrder(filters.sort)},l.deal_id) AS position
        FROM current l WHERE stage IN (${columns.map(() => '?').join(',')})
      )
      SELECT r.id, r.name,r.deal_id,r.deal_name,r.companies, r.stage, r.score, r.entered_at, r.total, r.position, a.name AS assigned_to_name,
      r.expected_value, r.expected_currency, r.expected_close_date, r.assigned_to,r.status,r.latest_run_id,
      r.training_version,r.qualified_revision,r.revision,
      CASE WHEN r.stage IN ('CALL_BOOKED','PROPOSAL') THEN ${lastActivitySql}<=julianday(?) ELSE 0 END stalled
      FROM ranked r JOIN leads l ON l.id=r.id AND l.project_id=? LEFT JOIN accounts a ON a.id=CASE WHEN r.deal_id IS NULL THEN r.assigned_to ELSE r.owner_id END
      WHERE (r.show_card AND r.position BETWEEN ? AND ?) OR (r.position=1 AND r.total<=?)
      ORDER BY r.stage, r.position
    `,
      )
      .all(
        ...params,
        ...columns.map((c) => c.stage),
        new Date(now - 7 * 86400000).toISOString(),
        project.id,
        offset + 1,
        offset + pageSize,
        offset,
      ) as Array<
      BoardCard &
        NonNullable<BoardCard['move']> & {
          training_version: number | null;
          qualified_revision: number | null;
          revision: number;
          stage: Stage;
          total: number;
          companies: number;
          position: number;
        }
    >;
    for (const {
      stage,
      total,
      companies,
      deal_id,
      deal_name,
      position,
      assigned_to,
      status,
      latest_run_id,
      training_version,
      qualified_revision,
      revision,
      expected_currency,
      expected_value,
      expected_close_date,
      stalled,
      ...card
    } of rows) {
      const column = columns.find((c) => c.stage === stage)!;
      column.count = total;
      column.companies = companies;
      if (position > offset && position <= total)
        column.cards.push({
          ...card,
          ...(deal_id ? { deal_id, deal_name } : {}),
          ...(details || expected_value != null || expected_close_date
            ? {
                expected_value,
                expected_currency: expected_currency || currency,
                expected_close_date,
              }
            : {}),
          ...(stalled ? { stalled: true } : {}),
          ...(details
            ? {
                move: {
                  assigned_to,
                  status,
                  latest_run_id,
                  stale:
                    project.active_version === null ||
                    training_version !== project.active_version ||
                    qualified_revision !== revision ||
                    project.trained_revision !== project.revision,
                },
              }
            : {}),
        });
    }
    res.json({
      columns,
      today,
    });
  });
}
