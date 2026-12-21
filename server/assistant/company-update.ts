import { z } from 'zod';
import type { Lead } from '../../shared/types';
import { listData, listDataLimits } from '../import';
import { HttpError, text, webUrl } from '../validation';
import type { ChangeContext, Operations } from './changes';

export const companyFields = z.strictObject({
  website: webUrl.optional(),
  industry: text(200).optional(),
  city: text(120).optional(),
  country: text(120).optional(),
  size: text(60).optional(),
  services: text(listDataLimits.value).optional(),
});
export type CompanyFields = z.infer<typeof companyFields>;

function serviceKey(lead: Lead) {
  return Object.keys(lead.list_data ?? {}).find((key) => /^services?$/i.test(key)) ?? 'Services';
}

// A person-provided service is list data, never a verified research citation.
function serviceData(lead: Lead, value: string) {
  const data = { ...lead.list_data };
  const key = serviceKey(lead);
  if (!value) delete data[key];
  else {
    if (listData({ Services: value }).Services !== value)
      throw new HttpError(400, 'Use plain company services without contact details.');
    data[key] = value;
  }
  const raw = JSON.stringify(data);
  if (Object.keys(data).length > listDataLimits.columns || raw.length > listDataLimits.total)
    throw new HttpError(409, 'There is no space for this service in the company list data.');
  return raw;
}

export function previousFields(lead: Lead, fields: CompanyFields): CompanyFields {
  const before: CompanyFields = {};
  for (const key of Object.keys(fields) as (keyof CompanyFields)[]) {
    before[key] =
      key === 'services'
        ? (lead.list_data?.[serviceKey(lead)] ?? '')
        : key === 'size'
          ? lead.employee_count
          : lead[key];
  }
  if (fields.services !== undefined) serviceData(lead, fields.services);
  return before;
}

export function updateCompany(
  ctx: ChangeContext,
  ops: Operations,
  lead: Lead,
  fields: CompanyFields,
) {
  if (ctx.user.role === 'sales') throw new HttpError(403, 'You cannot edit this company.');
  const { size, services, ...changes } = companyFields.parse(fields);
  // The shared editor supplies all unchanged values from the current record.
  ops.updateLead(ctx.project, ctx.user, lead.id, lead.revision, {
    ...changes,
    ...(size !== undefined && { employee_count: size }),
  });
  if (services !== undefined)
    ctx.db
      .prepare('UPDATE leads SET list_data=? WHERE project_id=? AND id=?')
      .run(serviceData(lead, services), ctx.project.id, lead.id);
}
