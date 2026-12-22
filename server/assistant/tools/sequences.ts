import { z } from 'zod';
import { listProjectFunnels } from '../../funnels';
import { textMask } from '../projections';
import { offset, page, read, type ReadArea } from './read';

export const sequences: ReadArea = {
  name: 'sequences',
  summary: 'Read project sequences.',
  actions: {
    list_sequences: read(
      'List IDs, names, statuses and enrollment counts. Optional offset to continue.',
      z.strictObject({ offset }),
      ({ db, project, user, clock }, { offset = 0 }) => {
        const { clean } = textMask(db);
        return page(
          'sequences',
          listProjectFunnels(db, project.id, user, clock()),
          offset,
          ({ id, name, status, enrolled_count, queued_count, converted_count }) => ({
            entity: { kind: 'sequence', id, label: clean(name).slice(0, 120) },
            item: {
              id,
              name: clean(name).slice(0, 120),
              status,
              enrolled_count,
              queued_count,
              converted_count,
            },
          }),
        );
      },
      ['admin', 'researcher'],
    ),
  },
};
