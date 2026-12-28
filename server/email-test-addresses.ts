import type { DB } from './database';

// Keep the workspace probes and their expression indexes identical. Existing
// recipient indexes include +tags, so they cannot find a differently tagged copy.
const companySources = [
  ['leads', 'contact_email'],
  ['leads', 'company_email'],
  ['lead_contacts', 'email'],
  ['lead_website_emails', 'email'],
  ['address_confirmations', 'email'],
  ['incoming_messages', 'from_email'],
  ['email_messages', 'to_email'],
] as const;
const blockedSources = [
  ['email_suppressions', 'recipient'],
  ['email_bounces', 'recipient'],
] as const;
type Source = (typeof companySources | typeof blockedSources)[number];

function baseAddress(column: string) {
  return `lower(trim(CASE WHEN instr(${column},'+') BETWEEN 1 AND instr(${column},'@')-1
    THEN substr(${column},1,instr(${column},'+')-1) || substr(${column},instr(${column},'@'))
    ELSE ${column} END))`;
}

export function installTestAddressIndexes(db: DB) {
  for (const [table, column] of [...companySources, ...blockedSources]) {
    db.exec(`CREATE INDEX IF NOT EXISTS test_address_${table}_${column}
      ON ${table}(${baseAddress(column)}) WHERE ${column}<>''`);
  }
}

// Workspace checks return existence only. Read domains only for this company.
function lookup(sources: readonly Source[]) {
  return (
    sources
      .map(
        ([table, column]) =>
          `SELECT 1 FROM ${table} WHERE ${column}<>'' AND ${baseAddress(column)}=@address`,
      )
      .join(' UNION ALL ') + ' LIMIT 1'
  );
}

export const knownTestAddressSql = lookup(companySources);
export const blockedTestAddressSql = lookup(blockedSources);
export const companyAddressesSql = companySources
  .map(
    ([table, column]) =>
      `SELECT ${column} FROM ${table} WHERE project_id=@p AND ${table === 'leads' ? 'id' : 'lead_id'}=@l`,
  )
  .join(' UNION ALL ');
