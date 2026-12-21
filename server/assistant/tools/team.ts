import { z } from 'zod';
import { requireAdmin } from '../../auth';
import { teamActivity } from '../../team-activity';
import { ownerLabel } from '../metrics';
import { offset, page, read, type ReadArea } from './read';

export const team: ReadArea = {
  name: 'team',
  summary: 'Manager team workload by owner alias.',
  actions: {
    team_workload: read(
      'Current companies owned and activity over the last 30 calendar days in this project. Optional offset to continue.',
      z.strictObject({ offset }),
      (ctx, { offset = 0 }) => {
        requireAdmin(ctx.user);
        const rows = teamActivity(
          ctx.db,
          { project_id: String(ctx.project.id), tz: ctx.tz },
          ctx.clock(),
        );
        return page('people', rows, offset, (row) => ({
          item: {
            owner: ownerLabel(ctx, row.account_id),
            owned: row.owned,
            checked: row.checked,
            calls: row.calls,
            emails_sent: row.emails_sent,
            given_to_sales: row.given_to_sales,
          },
        }));
      },
      ['admin'],
    ),
  },
};
