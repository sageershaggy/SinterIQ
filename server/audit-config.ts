import { z } from 'zod';
import { auditFamilies, type AuditConfig } from '../shared/data-audit';
import { defaultKeepWeekly } from '../shared/weekly-keep';
import type { DB } from './database';

const workerKey = z.string().regex(/^(?:(?:agy|codex)(?:-[23])?|claude-[1-9]|local-\d{2,5})$/);
const percent = z.int().min(0).max(90);
export const auditConfig = z.strictObject({
  families: z
    .array(z.enum(auditFamilies))
    .min(2)
    .max(auditFamilies.length)
    .refine((values) => new Set(values).size === values.length)
    .default([...auditFamilies]),
  workers: z
    .array(workerKey)
    .min(1)
    .max(11)
    .refine((keys) => new Set(keys).size === keys.length)
    .nullable()
    .default(null),
  keep_weekly: z
    .strictObject({
      percent: percent.default(defaultKeepWeekly),
      workers: z.record(workerKey, percent).optional(),
    })
    .prefault({}),
});

export function readerConfig(db: DB): AuditConfig {
  const raw = db.prepare('SELECT config FROM audit_control WHERE id=1').pluck().get() as string;
  return auditConfig.parse(JSON.parse(raw));
}
