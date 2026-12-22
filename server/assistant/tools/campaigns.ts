import { z } from 'zod';
import { listProjectCampaigns } from '../../campaigns';
import { textMask } from '../projections';
import { offset, page, read, type ReadArea } from './read';

export const campaigns: ReadArea = {
  name: 'campaigns',
  summary: 'Read project campaigns.',
  actions: {
    list_campaigns: read(
      'List IDs, names, statuses and company counts. Optional offset to continue.',
      z.strictObject({ offset }),
      ({ db, project }, { offset = 0 }) => {
        const { clean } = textMask(db);
        return page(
          'campaigns',
          listProjectCampaigns(db, project.id),
          offset,
          ({ id, name, status, leads, qualified, interested }) => ({
            entity: { kind: 'campaign', id, label: clean(name).slice(0, 120) },
            item: { id, name: clean(name).slice(0, 120), status, leads, qualified, interested },
          }),
        );
      },
    ),
  },
};
