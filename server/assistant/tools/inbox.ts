import { z } from 'zod';
import { inboxFilters } from '../../../shared/inbox';
import { inboxPage } from '../../inbox';
import { companyLink, read, result, type ReadArea } from './read';

export const inbox: ReadArea = {
  name: 'inbox',
  summary: 'Read inbox counts and company links only.',
  actions: {
    inbox_summary: read(
      'Counts and links for a page of replies. Optional filter (waiting, interested, all) and page (starts at 1).',
      z.strictObject({
        filter: z.enum(inboxFilters).optional(),
        page: z.int().min(1).max(100000).optional(),
      }),
      ({ db, user, project, clock }, args) => {
        const { counts, total, page, companies } = inboxPage(db, user, project.id, args, clock);
        const { waiting, interested, all } = counts;
        const links = new Map<number, ReturnType<typeof companyLink>>();
        for (const { lead_id, created_at } of companies())
          links.set(lead_id, companyLink(lead_id, created_at));
        return result(
          { counts: { waiting, interested, all }, total, page, company_ids: [...links.keys()] },
          [...links.values()],
        );
      },
      ['admin', 'researcher'],
    ),
  },
};
