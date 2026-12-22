import { z } from 'zod';
import { visibleCalls } from '../../calls';
import { getLead } from '../../lead-query';
import { listSalesLeads } from '../../sales';
import { salesTasks } from '../../today';
import { modelName } from '../projections';
import { companyId, companyLink, offset, page, read, type ReadArea } from './read';

export const calls: ReadArea = {
  name: 'calls',
  summary: 'Read your calls: booked Sales calls for Sales, the Calls queue for everyone else.',
  actions: {
    list_calls: read(
      'Latest outcome and dates per company in your calls. Optional company_id within this list, offset to continue.',
      z.strictObject({ company_id: companyId, offset }),
      ({ db, project, user, clock }, { company_id, offset = 0 }) => {
        // Sales ownership lives on hand-offs and booked calls, never on lead assignment: read
        // the same booking list as Today and Sales leads.
        if (user.role === 'sales') {
          const { rows } = listSalesLeads(db, project.id, { filterOwnerId: null, clock });
          const booked = salesTasks(rows, user.id).calls;
          const selected = company_id ? booked.filter((row) => row.lead_id === company_id) : booked;
          return page(
            'calls',
            selected,
            offset,
            (row) => {
              const lead = getLead(db, project, row.lead_id);
              return {
                item: {
                  company_id: lead.id,
                  name: modelName(db, lead).slice(0, 160),
                  outcome: null,
                  scheduled_at: row.open_call.scheduled_at,
                  channel: row.open_call.channel,
                },
                link: companyLink(lead.id, lead.created_at),
              };
            },
            { queue: 'Your booked Sales calls' },
          );
        }
        const { rows, truncated, assignee } = visibleCalls(db, project, user, {});
        const selected = company_id ? rows.filter((row) => row.lead_id === company_id) : rows;
        return page(
          'calls',
          selected,
          offset,
          (row) => {
            const lead = getLead(db, project, row.lead_id);
            return {
              entity:
                row.open_call || row.last_call_id
                  ? {
                      kind: 'call',
                      id: row.open_call?.id ?? row.last_call_id!,
                      label: modelName(db, lead).slice(0, 160),
                      company_id: lead.id,
                    }
                  : undefined,
              item: {
                company_id: lead.id,
                name: modelName(db, lead).slice(0, 160),
                outcome: row.call_status,
                called_at: row.last_call_at,
                next_action_at: row.next_action_at,
                scheduled_at: row.open_call?.scheduled_at ?? null,
              },
              link: companyLink(lead.id, lead.created_at),
            };
          },
          {
            truncated,
            queue: assignee === 'me' ? 'Your Calls queue' : 'The whole team’s Calls queue',
          },
        );
      },
    ),
  },
};
