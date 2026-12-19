import { z } from 'zod';
import { salesSteps } from '../shared/sales';
export const salesFilters = z.object({
  who: z
    .string()
    .regex(/^(all|mine|none|[1-9]\d{0,9})$/)
    .optional(),
  focus: z.enum(['outcomes', 'booked_today']).optional(),
  tab: z.enum(salesSteps).optional(),
  sort: z.enum(['updated', 'name_asc', 'name_desc']).optional(),
});
