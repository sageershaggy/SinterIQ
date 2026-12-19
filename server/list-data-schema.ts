import type { DB } from './database';
import { addressAliases, normalizeHeader } from './import-headers';

/**
 * Column for the lead list's own data (server/import.ts).
 *
 * leads.list_data: the columns of an imported list that are not lead fields — an event, a booth,
 * a funding round — as a JSON object of label → value, cleaned by listData before it is written.
 * It is the team's data, never checked on the web, and qualification may cite it as such. Only an
 * import writes it: the lead form neither sends nor clears it, and it never holds personal details.
 */
export function installListDataSchema(db: DB) {
  const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all('leads') as Array<{
    name: string;
  }>;
  if (!columns.some((column) => column.name === 'list_data'))
    db.exec("ALTER TABLE leads ADD COLUMN list_data TEXT NOT NULL DEFAULT '{}'");
  migrateListAddresses(db);
}

// Before the address column existed, imports kept these labels as qualification evidence.
// Preserve unrelated entries verbatim, even if today's import filters would omit them.
function migrateListAddresses(db: DB) {
  const key = 'list_addresses_v1';
  db.transaction(() => {
    if (db.prepare('SELECT 1 FROM meta WHERE key=?').get(key)) return;
    const rows = db.prepare<[number], { project_id: number; id: number; list_data: string }>(
      "SELECT project_id,id,list_data FROM leads WHERE id>? AND list_data <> '{}' ORDER BY id LIMIT 500",
    );
    const save = db.prepare(
      `UPDATE leads SET address=CASE WHEN trim(address)='' THEN ? ELSE address END,
        list_data=? WHERE project_id=? AND id=?`,
    );
    let after = 0;
    while (true) {
      const batch = rows.all(after);
      if (!batch.length) break;
      for (const row of batch) {
        after = row.id;
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(row.list_data);
        } catch {
          continue;
        }
        if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
        let address = '';
        let priority = addressAliases.length;
        let changed = false;
        for (const [label, value] of Object.entries(data)) {
          const index = addressAliases.indexOf(normalizeHeader(label));
          if (index < 0) continue;
          if (index < priority && typeof value === 'string' && value.trim()) {
            address = value.trim();
            priority = index;
          }
          delete data[label];
          changed = true;
        }
        if (changed) save.run(address, JSON.stringify(data), row.project_id, row.id);
      }
    }
    db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(key, new Date().toISOString());
  }).immediate();
}
