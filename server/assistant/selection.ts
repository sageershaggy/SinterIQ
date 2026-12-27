import { z } from 'zod';
import { stages, stageLabels } from '../../shared/stages';
import { calendarDayInWorkingHours } from '../../shared/sales';
import { getProject } from '../lead-query';
import { stageSql } from '../stage-sql';
import { potentialPartnerSql } from '../potential-partners';
import { salesNewSql, readWorkingHours } from '../sales';
import type { ToolContext } from './tools';

export const selectionFilter = z.strictObject({
  stage: z.enum(stages).optional(),
  assigned: z.enum(['none', 'me']).optional(),
  country: z.string().trim().min(1).max(120).optional(),
  industry: z.string().trim().min(1).max(120).optional(),
  score_below: z.int().min(1).max(100).optional(),
  check_older_than_days: z.int().positive().max(36500).optional(),
});
export type SelectionFilter = z.infer<typeof selectionFilter>;

export function resolveSelection(ctx: ToolContext, f: SelectionFilter, queue?: 'bda' | 'sales') {
  const { db, project, user, clock } = ctx;
  const where = ['l.project_id=?', 'l.archived_at IS NULL'];
  const params: (string | number)[] = [project.id];
  const add = (sql: string, value: string | number) => {
    where.push(sql);
    params.push(value);
  };
  if (getProject(db, project.id, user).archived_at) where.push('0');
  if (f.stage) add('(' + stageSql + ')=?', f.stage);
  if (queue) where.push('NOT ' + potentialPartnerSql);
  if (queue === 'sales')
    add(
      'h.lead_id IS NOT NULL AND ' + salesNewSql,
      calendarDayInWorkingHours(clock(), readWorkingHours(db)),
    );
  else if (queue === 'bda')
    where.push('l.assigned_to IS NULL AND (' + stageSql + ") IN ('NEW','ASSIGNED')");
  const owner = queue === 'sales' || user.role === 'sales' ? 'h.owner_id' : 'l.assigned_to';
  if (f.assigned === 'none') where.push(owner + ' IS NULL');
  if (f.assigned === 'me') add(owner + '=?', user.id);
  if (f.country) add('trim(l.country)=? COLLATE NOCASE', f.country);
  if (f.industry) add('trim(l.industry)=? COLLATE NOCASE', f.industry);
  if (f.score_below) add('l.score < ?', f.score_below);
  if (f.check_older_than_days)
    add(
      'EXISTS (SELECT 1 FROM qualification_runs r WHERE r.project_id=l.project_id AND r.lead_id=l.id AND r.id=l.latest_run_id AND r.created_at < ?)',
      new Date(clock() - f.check_older_than_days * 86400000).toISOString(),
    );
  const rows = db
    .prepare(
      `SELECT l.id,l.revision,count(*) OVER() total FROM leads l
 LEFT JOIN sales_handoffs h ON h.project_id=l.project_id AND h.lead_id=l.id
 WHERE ${where.join(' AND ')} ORDER BY l.id LIMIT 50`,
    )
    .all(...params) as { id: number; revision: number; total: number }[];
  const total = rows[0]?.total ?? 0;
  return {
    ids: rows.map((r) => r.id),
    revisions: Object.fromEntries(rows.map((r) => [r.id, r.revision])) as Record<number, number>,
    total,
    truncated: total > rows.length,
  };
}

export function describeSelection(f: SelectionFilter, total: number) {
  return [
    f.stage && stageLabels[f.stage],
    f.assigned === 'none' ? 'Unassigned' : f.assigned === 'me' ? 'Assigned to me' : '',
    f.country && 'Country ' + f.country,
    f.industry && 'Industry ' + f.industry,
    f.score_below && 'Score below ' + f.score_below,
    f.check_older_than_days && 'Checked over ' + f.check_older_than_days + ' days ago',
    total + ' matches' + (total > 50 ? ' (first 50 shown)' : ''),
  ]
    .filter(Boolean)
    .join(' · ');
}

// Generate only spellings of the proposed date. "Next Monday" means the
// first Monday strictly after today in the Sales working-hours calendar.
export function laterDatePattern(ctx: ToolContext, laterOn: string) {
  const today = calendarDayInWorkingHours(ctx.clock(), readWorkingHours(ctx.db));
  const date = new Date(laterOn);
  const days = (date.getTime() - Date.parse(today)) / 86400000;
  const month = date.toLocaleString('en', { month: 'long', timeZone: 'UTC' });
  const day = date.getUTCDate();
  const suffix = day >= 11 && day <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] ?? 'th');
  const number = day + '(?:' + suffix + ')?';
  const dates = [laterOn];
  if (days > 0 && days <= 365) {
    dates.push(number + ' ' + month, month + ' ' + number);
    if (days <= 7)
      dates.push('next ' + date.toLocaleString('en', { weekday: 'long', timeZone: 'UTC' }));
  }
  return new RegExp('^ (?:until |on |for )?(?:' + dates.join('|') + ')\\b', 'i');
}

// Consume the requested constraints, then reject any unexplained words. A dictionary of
// known countries/industries would miss typos and values absent from this project.
export function filterRefusal(text: string, f: SelectionFilter, person?: string) {
  const error = 'Include every filter the person typed and no others.';
  let rest =
    ' ' +
    text
      .toLowerCase()
      .replace(/[,!?]+|\.$/g, ' ')
      .replace(/\s+/g, ' ') +
    ' ';
  function take(pattern: RegExp) {
    if (!pattern.test(rest)) return false;
    rest = rest.replace(pattern, ' ');
    return true;
  }
  if (person) {
    // Reserve the exact recipient before matching filters, even when a
    // colleague has the same name as a country or an industry.
    const name = person.toLowerCase().replace(/\s+/g, ' ') + ' ';
    const recipient = [' to ', ' give '].find((prefix) => rest.includes(prefix + name));
    if (!recipient) return error;
    rest = rest.replace(recipient + name, recipient);
  }
  for (const value of [f.country, f.industry, f.stage && stageLabels[f.stage]]) {
    if (!value) continue;
    const phrase = ' ' + value.toLowerCase() + ' ';
    if (!rest.includes(phrase)) return error;
    rest = rest.replace(phrase, ' ');
  }
  if (
    f.assigned === 'none' &&
    !take(/\b(unassigned|unowned|nobody|not assigned|no one|without an? (owner|bda|sales))\b/)
  )
    return error;
  if (f.assigned === 'me' && !take(/\b(assigned to me|my|mine)\b/)) return error;
  if (
    f.score_below &&
    !take(
      new RegExp('\\b(?:fit )?score(?:s|d)? (?:below|under|less than|<) ?' + f.score_below + '\\b'),
    )
  )
    return error;
  if (
    f.check_older_than_days &&
    !take(
      new RegExp(
        '\\b(?:checks? older than|checked (?:more than|over)) ' +
          f.check_older_than_days +
          ' days?(?: ago)?\\b',
      ),
    )
  )
    return error;
  rest = rest.replace(
    /\b(please|can|could|you|assign|give|share|split|distribute|divide|hand|allocate|spread|evenly|among|between|our|sales|team|bdas?|all|every|whole|entire|everything|a|an|the|of|queue|companies|company|leads?|to|in|from|with|and|where|is|country|industry|stage|move|set|mark|as|put|defer|for|until|on)\b/g,
    ' ',
  );
  return rest.trim() ? error : null;
}
