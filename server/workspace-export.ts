import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { companyContactScreen, exportProfile, screenContactText } from './email-projection';
import { privateContactFields } from './contact-privacy';
import { csvCell } from '../shared/csv';
import type { DB } from './database';
import { exportedTables, omittedTables } from './export-projections';
import { workspaceSettings } from './workspace-settings';
export { exportedTables } from './export-projections';

export const exportName = () => randomBytes(24).toString('hex') + '.zip';
export const validExportName = (name: string) => /^[0-9a-f]{48}\.zip$/.test(name);

export function exportDirectory(dir: string) {
  const root = path.join(dir, 'exports');
  fs.mkdirSync(root, { mode: 0o700, recursive: true });
  if (!fs.lstatSync(root).isDirectory()) throw new Error('Invalid workspace export directory.');
  if (process.platform !== 'win32') fs.chmodSync(root, 0o700);
  return root;
}

export function assertExportCoverage(db: DB) {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .pluck()
    .all() as string[];
  const unknown = tables.filter(
    (name) => !Object.hasOwn(exportedTables, name) && !Object.hasOwn(omittedTables, name),
  );
  if (unknown.length) throw new Error('Unreviewed workspace export tables ' + unknown.join(', '));
}

// A reply can quote a sent unsubscribe link. Never make one-click actions portable.
// Exclude credential columns at query time, even where the current value is encrypted.
function cell(value: unknown) {
  return csvCell(
    typeof value === 'string'
      ? value
          .replace(/\/f\/[a-f0-9]{64}\.[a-f0-9]{32}/gi, '/f/[removed]')
          .replace(/(\/(?:unsubscribe|e\/[oc]|c|v)\/|#set-password=)[a-z0-9_-]{20,}/gi, '$1[removed]')
          .replace(
            /([?&](?:access_token|api_key|token|key|signature)=)[^\s&#"<>]+/gi,
            '$1[removed]',
          )
          .replace(/(https?:\/\/)[^/\s@]+:[^/\s@]+@/gi, '$1[removed]@')
      : value,
  );
}
const csvRow = (values: unknown[]) => Buffer.from(values.map(cell).join(',') + '\r\n');
const FILE_LIMIT = 200 * 1024 * 1024;

// The same address can be stored both as a check recipient and as a contact.
// These are fixed projection names, never selectors from a request.
function contactOpen(table: string) {
  const id = table === 'leads' ? 'id' : 'lead_id';
  return `(SELECT s.to_status FROM lead_status_events s WHERE s.project_id=${table}.project_id
    AND s.lead_id=${table}.${id} ORDER BY s.id DESC LIMIT 1) NOT IN ('NEW','ASSIGNED','NOT_A_FIT')`;
}

function archiveColumns(table: string, projection: string) {
  if (!['leads', 'lead_contacts', 'campaign_submissions'].includes(table)) return projection;
  const id = table === 'leads' ? 'id' : 'lead_id';
  const allowed = `NOT EXISTS (SELECT 1 FROM company_checks c WHERE c.project_id=${table}.project_id
    AND c.lead_id=${table}.${id}) OR ${contactOpen(table)}`;
  return projection.split(',').map((column) =>
    ['contact_email', 'company_email', 'email', 'evidence', 'source_url'].includes(column)
      ? `CASE WHEN ${allowed} THEN ${column} ELSE '' END AS ${column}`
      : column,
  ).join(',');
}

// Evidence can repeat the recipient in page text, a URL, an answer or nested JSON.
// The last, non-exported column is 1 for open rows. For locked rows return
// the company's literal mask inputs, falling back to generic screening on a missing link.
function evidenceAccess(table: string, projection: string) {
  // A numeric profile identifier must still be checked against this company's
  // saved numbers. These inputs live only in the discarded access column.
  const phones = table === 'lead_contacts' ? `,
    'contact_phone',l.contact_phone,'company_phone',l.company_phone,
    'phones',(SELECT json_group_array(DISTINCT c.phone) FROM lead_contacts c
      WHERE c.project_id=l.project_id AND c.lead_id=l.id AND c.phone<>'')` : '';
  const details = (alias: string) => `json_object('address',${alias}.address,'company_linkedin',${alias}.company_linkedin,
    'city',${alias}.city,'country',${alias}.country${phones})`;
  const access = (owner: string) => `CASE WHEN ${contactOpen(owner)} THEN 1 ELSE
    (SELECT ${details('l')} FROM leads l WHERE l.project_id=${owner}.project_id AND l.id=${owner}.lead_id) END`;
  if (table === 'dna_answers' || table === 'reviews') {
    const runs = table === 'dna_answers' ? 'dna_runs' : 'qualification_runs';
    return `(SELECT ${access('r')} FROM ${runs} r WHERE r.id=${table}.run_id)`;
  }
  if (table === 'leads') return `CASE WHEN ${contactOpen(table)} THEN 1 ELSE ${details(table)} END`;
  const fields = projection.split(',');
  return fields.includes('lead_id') && fields.includes('project_id')
    ? `CASE WHEN ${table}.lead_id IS NULL THEN 1 ELSE ${access(table)} END` : '';
}

const channels = new Set([
  ...privateContactFields, 'email', 'from_email', 'to_email', 'recipient', 'phone',
]);

function redactCell(value: unknown, column: string, screen?: ReturnType<typeof companyContactScreen>): unknown {
  if (typeof value !== 'string' || !value) return value;
  if (channels.has(column)) return '[redacted]';
  if (column === 'profile_url') return exportProfile(value, screen);
  if (/^\s*[[{]/.test(value)) {
    try {
      const parsed = JSON.parse(value);
      // Import headers are user data too, and can themselves hold a contact.
      const data = column === 'list_data' && parsed && !Array.isArray(parsed)
        ? Object.fromEntries(Object.entries(parsed).map(([key, item]) => [screenContactText(key, screen), item]))
        : parsed;
      return JSON.stringify(data, (_, part) => screenContactText(part, screen));
    } catch {
      // A note can also start with a bracket.
    }
  }
  return screenContactText(value, screen);
}

// Synchronous compression runs in the export child, never on the HTTP event loop.
// Iterate inside a read transaction so edits between batches cannot shift rows.
export function writeArchive(db: DB, fd: number) {
  const hash = createHash('sha256');
  let bytes = 0,
    entries = 0,
    complete = false;
  const zip = new Zip((err, chunk, final) => {
    if (err) throw err;
    bytes += chunk.length;
    if (bytes >= 0xffffffff) throw new Error('ZIP limit exceeded.');
    hash.update(chunk);
    for (let p = 0; p < chunk.length;) {
      const written = fs.writeSync(fd, chunk, p, chunk.length - p);
      if (!written) throw new Error('Workspace archive write failed.');
      p += written;
    }
    if (final) complete = true;
  });
  const add = (name: string, compressed = true) => {
    if (++entries >= 65535) throw new Error('Too many ZIP entries.');
    const entry = compressed ? new ZipDeflate(name, { level: 3 }) : new ZipPassThrough(name);
    zip.add(entry);
    return entry;
  };
  db.transaction(() => {
    assertExportCoverage(db);
    const notes = [
      'IMT workspace export · ' + new Date().toISOString(),
      '',
      'UTF-8 spreadsheets. Formula-like values carry a leading apostrophe.',
      'This archive includes personal data, email bodies and uploaded files. Keep it private.',
      'Account status is derived. The export omits credentials, mailbox connection details, active link tokens, legacy lead payloads, feed configuration, raw website HTML, uploaded source originals, the logo and internal delivery identifiers.',
      'Only registered workspace settings are included. Training text is in sources.csv.',
      '',
    ];
    for (const [table, projection] of Object.entries(exportedTables)) {
      const keys = workspaceSettings.map((item) => item.key);
      const filter =
        table === 'settings'
          ? ' WHERE key IN (' + keys.map(() => '?').join(',') + ')'
          : table === 'address_confirmations' || table === 'lead_website_emails'
            ? ' WHERE ' + contactOpen(table)
            : '';
      const columns = archiveColumns(table, projection);
      const access = evidenceAccess(table, projection);
      const params = table === 'settings' ? keys : [];
      const primary = db
        .prepare('SELECT name FROM pragma_table_info(?) WHERE pk>0 ORDER BY pk')
        .pluck()
        .all(table) as string[];
      const order =
        primary.map((key) => '"' + key.replaceAll('"', '""') + '"').join(',') || 'rowid';
      const file = add(table + '.csv');
      let count = 0;
      for (;;) {
        const page = db
          .prepare(
            'SELECT ' +
              columns +
              (access ? ',' + access : '') +
              ' FROM "' +
              table +
              '"' +
              filter +
              ' ORDER BY ' +
              order +
              ' LIMIT 1000 OFFSET ?',
          )
          .raw();
        const headers = page.columns().slice(0, access ? -1 : undefined).map((c) => c.name);
        if (count === 0) file.push(csvRow(headers));
        const start = count;
        for (const row of page.iterate(...params, start)) {
          const values = row as unknown[];
          const privacy = access ? values.pop() : 1;
          const details = typeof privacy === 'string' ? JSON.parse(privacy) : undefined;
          const screen = details && companyContactScreen(details, details.phones
            ? [details.contact_phone, details.company_phone, ...details.phones] : []);
          const buffer = csvRow(privacy === 1 ? values : values.map((value, i) => redactCell(value, headers[i], screen)));
          if (file.size + buffer.length >= 0xffffffff) throw new Error('CSV exceeds ZIP limit.');
          for (let p = 0; p < buffer.length; p += 65536) file.push(buffer.subarray(p, p + 65536));
          count++;
        }
        if (count - start < 1000) break;
      }
      file.push(new Uint8Array(), true);
      notes.push(table + '.csv — ' + count + ' rows');
    }
    notes.push('', 'Attachments by file ID, with original names and sizes in email_files.csv');
    let total = 0,
      skipped = 0;
    const files = db
      .prepare('SELECT id,project_id,filename,length(data) AS size FROM email_files ORDER BY id')
      .iterate() as Iterable<{ id: number; project_id: number; filename: string; size: number }>;
    const contents = db.prepare('SELECT data FROM email_files WHERE project_id=? AND id=?').pluck();
    for (const row of files) {
      if (row.size > FILE_LIMIT - total || entries >= 65533) {
        skipped++;
        continue;
      }
      const suffix = /\.[a-z0-9]{1,10}$/i.exec(row.filename)?.[0] ?? '.bin';
      const fileName = 'files/' + row.id + suffix;
      const data = contents.get(row.project_id, row.id) as Buffer;
      add(fileName, false).push(data, true);
      notes.push(fileName + ' — ' + data.length + ' bytes');
      total += data.length;
    }
    notes.push(
      'Attachment limit 200 MB. Files omitted due to size or ZIP entry limits — ' + skipped,
      '',
      'Excluded tables and reasons',
    );
    for (const [name, reason] of Object.entries(omittedTables)) notes.push(name + ' — ' + reason);
    add('README.txt').push(Buffer.from(notes.join('\r\n') + '\r\n'), true);
  })();
  zip.end();
  if (!complete) throw new Error('Workspace archive did not finish.');
  return { bytes, sha256: hash.digest('hex') };
}

export function exportAll(db: DB, dir: string, file_name = exportName()) {
  if (!validExportName(file_name)) throw new Error('Invalid archive name.');
  const target = path.join(exportDirectory(dir), file_name);
  const fd = fs.openSync(target, 'wx', 0o600);
  try {
    try {
      const result = writeArchive(db, fd);
      fs.fsyncSync(fd);
      return { ...result, file_name };
    } finally {
      fs.closeSync(fd);
    }
  } catch (err) {
    fs.rmSync(target, { force: true });
    throw err;
  }
}
