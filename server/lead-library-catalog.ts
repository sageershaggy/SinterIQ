import { z } from 'zod';
import type { LibrarySummary } from '../shared/lead-library';
import type { DB } from './database';
import { csvLimit, LibraryError, type LibraryDrive, manifestLimit } from './lead-library-drive';

export const header = [
  'country',
  'lead_quality',
  'priority',
  'company_id',
  'company_name',
  'category',
  'industry',
  'region',
  'city',
  'address',
  'domain',
  'website',
  'company_email',
  'company_phone',
  'size',
  'revenue',
  'founded',
  'contact_name',
  'contact_title',
  'contact_email',
  'contact_phone',
  'contact_mobile',
  'contact_linkedin',
  'contacts_in_library',
  'company_linkedin',
  'sources',
] as const;
const name = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^/\\\p{Cc}]+$/u)
  .refine((s) => s === s.trim() && s !== '.' && s !== '..');
const count = z.int().nonnegative().max(10_000_000);
const entry = z
  .object({
    service: name,
    file: z.string().max(511),
    country: name,
    has_contact: z.boolean(),
    part: z.int().positive().max(100_000).nullable(),
    rows: count,
    bad_rows_dropped: count,
    bytes: z.int().positive().max(csvLimit),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/i)
      .toLowerCase(),
    counts: z.record(z.string().regex(/^[1-5?]\|[ABC?]$/), count),
  })
  .refine((row) => {
    const file = row.file.slice(row.service.length + 1);
    const counts = Object.values(row.counts);
    return (
      row.file.startsWith(row.service + '/') &&
      name.safeParse(file).success &&
      file.endsWith('.csv') &&
      file.length > 4 &&
      (row.rows === 0 || counts.length > 0) &&
      counts.reduce((a, b) => a + b, 0) <= row.rows
    );
  });
const sortField = z.string().trim().min(1).max(512);
const manifest = z
  .object({
    version: z.literal(1),
    header: z
      .array(z.string())
      .length(header.length)
      .refine((cols) => cols.every((v, i) => v === header[i])),
    sort: z.union([sortField, z.array(sortField).min(1).max(26)]),
    files: z.array(entry).min(1).max(20_000),
    total_rows: z.int().nonnegative(),
    total_bytes: z.int().positive(),
  })
  .refine(
    (m) =>
      m.files.reduce((sum, f) => sum + f.rows, 0) === m.total_rows &&
      m.files.reduce((sum, f) => sum + f.bytes, 0) === m.total_bytes &&
      new Set(m.files.map((f) => f.file)).size === m.files.length,
  );

function parseManifest(text: string) {
  try {
    if (Buffer.byteLength(text) <= manifestLimit) {
      const raw = JSON.parse(text);
      // Bound collections before Zod allocates validation issues for individual entries.
      if (
        Array.isArray(raw?.files) &&
        raw.files.length <= 20_000 &&
        raw.header?.length === header.length &&
        (!Array.isArray(raw.sort) || raw.sort.length <= 26) &&
        raw.files.every(
          (file: unknown) =>
            file &&
            typeof file === 'object' &&
            'counts' in file &&
            file.counts &&
            typeof file.counts === 'object' &&
            Object.keys(file.counts).length <= 24,
        )
      )
        return manifest.parse(raw);
    }
  } catch {
    /* Do not persist untrusted JSON or validation errors. */
  }
  throw new LibraryError(
    'The manifest.json file is invalid. Check the version, columns, file details and totals.',
  );
}

export function catalogSummary(db: DB): LibrarySummary {
  const services = db
    .prepare(
      `SELECT service, SUM(rows) AS rows, COUNT(DISTINCT country) AS countries
    FROM lead_library_files GROUP BY service ORDER BY service`,
    )
    .all() as LibrarySummary['services'];
  const warnings = db
    .prepare("SELECT value FROM meta WHERE key='lead_library_warnings'")
    .pluck()
    .get() as string | undefined;
  return {
    files: db.prepare('SELECT COUNT(*) FROM lead_library_files').pluck().get() as number,
    total_rows: services.reduce((n, s) => n + s.rows, 0),
    services,
    warnings: warnings ? JSON.parse(warnings) : [],
  };
}

function checkNames(files: { name: string }[]) {
  if (new Set(files.map((f) => f.name)).size !== files.length)
    throw new LibraryError(
      'Two items in a Drive folder have the same name. Rename the duplicate and refresh.',
    );
}

export async function refreshCatalog(
  db: DB,
  drive: LibraryDrive,
  rootId: string,
  clock: () => number,
  checkAccess: () => void,
) {
  const { root, services } = await drive.listTree(rootId);
  checkNames(root);
  const index = root.find((f) => f.name === 'manifest.json' && !services.has(f.id));
  if (!index)
    throw new LibraryError(
      'Place one manifest.json in the Lead Library folder and check that the folder is shared.',
    );
  if (Number(index.size) > manifestLimit)
    throw new LibraryError('The manifest.json file exceeds 5 MB.');
  const data = parseManifest(await drive.downloadSmall(index.id, manifestLimit));
  const csvs = new Map<string, (typeof root)[number]>();
  const warnings: string[] = [];
  function addCSV(file: (typeof root)[number], prefix = '') {
    if (!/\.csv$/i.test(file.name) || file.mimeType === 'application/vnd.google-apps.folder')
      return;
    if (!name.safeParse(file.name).success) {
      warnings.push('Skipped CSV with an invalid name in ' + (prefix || 'the library folder'));
      return;
    }
    csvs.set(prefix + file.name, file);
  }
  for (const item of root) {
    const children = services.get(item.id);
    if (children) {
      checkNames(children);
      if (!name.safeParse(item.name).success)
        throw new LibraryError('A service folder has an invalid name.');
      for (const child of children) addCSV(child, item.name + '/');
    } else addCSV(item);
  }
  const rows = data.files.map((f) => {
    const file = csvs.get(f.file);
    if (!file)
      throw new LibraryError(
        f.file +
          ' is listed in manifest.json but missing from Drive. Finish uploading the library and refresh.',
      );
    if (Number(file.size) !== f.bytes || file.sha256Checksum?.toLowerCase() !== f.sha256)
      throw new LibraryError(
        f.file + ' differs from manifest.json (size or checksum). Upload it again and refresh.',
      );
    if (!file.modifiedTime || !Number.isFinite(Date.parse(file.modifiedTime)))
      throw new LibraryError('A CSV has no valid modification time in Drive.');
    csvs.delete(f.file);
    return [
      file.id,
      f.service,
      file.name,
      f.country,
      Number(f.has_contact),
      f.part,
      f.rows,
      f.bytes,
      f.sha256,
      JSON.stringify(f.counts),
      file.modifiedTime,
    ];
  });
  for (const path of csvs.keys()) warnings.push('Skipped unlisted CSV ' + path);
  return db
    .transaction(() => {
      checkAccess();
      db.exec('DELETE FROM lead_library_files');
      const insert = db.prepare(`INSERT INTO lead_library_files
      (drive_file_id,service,file_name,country,has_contact,part,rows,bytes,sha256,counts_json,drive_modified_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
      for (const row of rows) insert.run(...row);
      db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('lead_library_warnings',?)").run(
        JSON.stringify(warnings),
      );
      db.prepare("UPDATE lead_library_config SET last_refresh_at=?,last_error='' WHERE id=1").run(
        new Date(clock()).toISOString(),
      );
      return catalogSummary(db);
    })
    .immediate();
}
