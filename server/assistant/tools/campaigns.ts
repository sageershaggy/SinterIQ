import { z } from 'zod';
import { listProjectCampaigns } from '../../campaigns';
import { readLanes } from '../../workspace-lists';
import { textMask } from '../projections';
import { offset, page, read, type ReadArea } from './read';

export const campaigns: ReadArea = {
  name: 'campaigns',
  summary: 'Read project campaigns.',
  actions: {
    list_campaigns: read(
      'List IDs, names, statuses and company counts, with the workspace lanes for a Manager. Optional offset to continue.',
      z.strictObject({ offset }),
      ({ db, project, user }, { offset = 0 }) => {
        const { clean } = textMask(db);
        return page(
          'campaigns',
          listProjectCampaigns(db, project.id),
          offset,
          ({ id, name, status, leads, qualified, interested }) => ({
            entity: { kind: 'campaign', id, label: clean(name).slice(0, 120) },
            item: { id, name: clean(name).slice(0, 120), status, leads, qualified, interested },
          }),
          // Only a Manager can create a campaign, and it must sit in one of these lanes.
          user.role === 'admin' ? { workspace_lanes: readLanes(db).map(clean) } : {},
        );
      },
    ),
  },
};
