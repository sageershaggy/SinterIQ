import { calendarDayInTimeZone } from '../../shared/lead-filters';
import { plainSearches } from '../../shared/plain-filters';
import type { User } from '../../shared/types';
import { latestCallSql } from '../calls';
import { leadFilter } from '../lead-query';

// Keep literal searches unchanged unless the entire input consists of known filter expressions.
export function companyListFilter(
  project: Parameters<typeof leadFilter>[0],
  input: Parameters<typeof leadFilter>[1],
  user: User,
  now: number,
  viewAs?: Pick<User, 'id' | 'role'> | null,
) {
  const terms = input.search.split(' ');
  if (!terms.every((term) => plainSearches.some((value) => term === value)))
    return leadFilter(project, input, user.id);
  const filter = leadFilter(project, { ...input, search: '' }, user.id);
  const sources = terms
    .filter((term) => term.startsWith('source:'))
    .map((term) => term.slice(7).toLowerCase());
  if (sources.length) {
    const slots = sources.map(() => '?').join(',');
    const channels = sources.includes('linkedin') ? [...sources, 'linkedin ad'] : sources;
    filter.where += ` AND (lower(l.channel) IN (${channels.map(() => '?').join(',')}) OR lower(l.intake_channel) IN (${slots})
      OR EXISTS (SELECT 1 FROM signals s WHERE s.project_id=l.project_id AND s.lead_id=l.id AND s.source IN (${slots})))`;
    filter.params.push(...channels, ...sources, ...sources);
  }
  if (terms.some((term) => term.startsWith('calls:'))) {
    // View as only selects whose calls the list displays. Access and the base filter stay unchanged.
    const display = viewAs ?? user;
    if (display.role === 'sales' || terms.includes('calls:mine-overdue')) {
      const mine = terms.includes('calls:mine-overdue');
      filter.where += ` AND EXISTS(SELECT 1 FROM sales_calls sc WHERE sc.project_id=l.project_id AND sc.lead_id=l.id
        AND sc.status='SCHEDULED' AND julianday(sc.scheduled_at)<julianday(?)${mine ? ' AND sc.caller_id=?' : ''})`;
      filter.params.push(new Date(now).toISOString());
      if (mine) filter.params.push(display.id);
    } else {
      filter.where += ` AND EXISTS(SELECT 1 FROM call_logs c WHERE c.project_id=l.project_id AND c.lead_id=l.id
        AND c.id=${latestCallSql} AND c.next_action_at<>'' AND c.next_action_at<?)`;
      filter.params.push(calendarDayInTimeZone(now, input.tz));
    }
  }
  return filter;
}
