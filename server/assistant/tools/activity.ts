import { z } from 'zod';
import { companyActivityRows } from '../../company-activity';
import { getLead } from '../../lead-query';
import { modelName } from '../projections';
import { refuse } from '../tools';
import { companyId, companyLink, offset, page, read, type ReadArea } from './read';

export const activity: ReadArea = {
  name: 'activity',
  summary: 'Read a single company timeline.',
  actions: {
    company_activity: read(
      'Event types and dates for company_id or the open company, newest first. Optional offset to continue.',
      z.strictObject({ company_id: companyId, offset }),
      ({ db, project, user, companyId }, args) => {
        const id = args.company_id ?? companyId;
        if (id === null) return refuse('No company is open.');
        const lead = getLead(db, project, id);
        const history = companyActivityRows(db, project, id, user, 'dates');
        const events: { type: string; at: string }[] = [];
        function add(type: string, rows: { created_at: string }[]) {
          for (const row of rows) events.push({ type, at: row.created_at });
        }
        add('qualification', history.runs);
        add('review', history.reviews);
        add('feedback', history.feedback);
        add('call', history.calls);
        add('stage_change', history.stage_changes);
        add('comment', history.comments);
        add('email', history.emails);
        add('response', history.outreach_events);
        for (const row of history.campaigns) events.push({ type: 'sequence', at: row.updated_at });
        events.sort((a, b) => b.at.localeCompare(a.at));
        const link = companyLink(id, lead.created_at);
        return page('events', events, args.offset ?? 0, (item) => ({ item, link }), {
          company_id: id,
          name: modelName(db, lead).slice(0, 160),
        });
      },
    ),
  },
};
