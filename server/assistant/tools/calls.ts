import { z } from 'zod';
import { visibleCalls } from '../../calls';
import { getLead } from '../../lead-query';
import { modelName } from '../projections';
import { companyId, companyLink, offset, page, read, type ReadArea } from './read';

export const calls: ReadArea = {
  name: 'calls',
  summary: 'Read the default Calls queue.',
  actions: {
    list_calls: read(
      'Latest outcome and dates per assigned company. Optional company_id within this queue, offset to continue.',
      z.strictObject({ company_id: companyId, offset }),
      ({ db, project, user }, { company_id, offset = 0 }) => {
        const { rows, truncated } = visibleCalls(db, project, user, {});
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
          { truncated },
        );
      },
    ),
  },
};
