import type { Express, Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { LibrarySettings, LibrarySummary } from '../shared/lead-library';
import { contactHourlyLimit } from './contact-finder';
import { adminOnly, recheckAdminWrite } from './auth';
import { audit, type DB, type Secrets } from './database';
import { catalogSummary, refreshCatalog } from './lead-library-catalog';
import { installLibraryJobs } from './lead-library-jobs';
import {
  createDriveClient,
  driveId,
  type DriveTransport,
  LibraryError,
  parseServiceAccountKey,
} from './lead-library-drive';
import { HttpError } from './validation';

const settingsPath = '/api/lead-library/settings';
const payload = z
  .object({
    key: z.string().min(1).max(32_768).optional(),
    folder: z.string().trim().min(1).max(2048),
  })
  .strict();

export function parseDriveFolder(value: string) {
  if (driveId.test(value)) return value;
  const url = URL.parse(value);
  if (url && url.origin === 'https://drive.google.com' && !url.username && !url.password) {
    const match = /^\/(?:drive\/(?:u\/\d+\/)?)?folders\/([\w-]+)\/?$/.exec(url.pathname);
    if (match && driveId.test(match[1])) return match[1];
  }
  throw new HttpError(400, 'Enter a Google Drive folder ID or folder URL.');
}

function settings(db: DB, summary = catalogSummary(db)): LibrarySettings {
  const row = db
    .prepare(
      `SELECT service_account_email,drive_folder_id,connected_at,connected_by,last_refresh_at,last_error
    FROM lead_library_config WHERE id=1`,
    )
    .get() as Omit<LibrarySettings, 'summary' | 'connected' | 'contact_sites_per_hour'> | undefined;
  return {
    connected: !!row,
    contact_sites_per_hour: contactHourlyLimit(db),
    summary,
    ...(row ?? {
      service_account_email: '',
      drive_folder_id: '',
      connected_at: null,
      connected_by: '',
      last_refresh_at: null,
      last_error: '',
    }),
  };
}

export function installLeadLibrarySettings(
  app: Express,
  db: DB,
  secrets: Secrets,
  clock: () => number,
  transport?: DriveTransport,
  runTimers = true,
) {
  const client = createDriveClient(transport, clock);
  const limit = rateLimit({
    windowMs: 900_000,
    limit: 10,
    keyGenerator: (req) => String(req.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many Lead Library refreshes. Try again in 15 minutes.' },
  });
  let refreshing = false;
  let onDisconnect: (() => void) | undefined;
  function checkIdle() {
    if (refreshing)
      throw new HttpError(
        409,
        'A Lead Library refresh is already running. Try again when it finishes.',
      );
  }
  function record(req: Request, action: string, summary: LibrarySummary) {
    audit(
      db,
      null,
      req.user.name,
      'Lead Library ' + action,
      JSON.stringify({
        files: summary.files,
        rows: summary.total_rows,
        warnings: summary.warnings.length,
      }),
    );
  }

  async function refresh(req: Request, save: boolean) {
    checkIdle();
    const stored = db
      .prepare('SELECT drive_folder_id,key_secret FROM lead_library_config WHERE id=1')
      .get() as { drive_folder_id: string; key_secret: string } | undefined;
    const parsed = save ? payload.safeParse(req.body) : undefined;
    if (parsed && !parsed.success)
      throw new HttpError(400, 'Enter a folder and a valid service account key.');
    const input = parsed?.data;
    const folder = input ? parseDriveFolder(input.folder) : stored?.drive_folder_id;
    if (!folder) throw new HttpError(409, 'Connect the Lead Library first.');
    if (!input?.key && !stored)
      throw new HttpError(400, 'A service account key is required to connect.');
    let account;
    try {
      account = parseServiceAccountKey(input?.key ?? secrets.decrypt(stored!.key_secret));
    } catch {
      throw new HttpError(
        400,
        'Paste a valid Google service account JSON key with an RSA private key.',
      );
    }
    if (input) {
      const secret = input.key ? secrets.encrypt(input.key) : stored!.key_secret;
      stopSearches();
      if (stored) onDisconnect?.();
      db.prepare(
        `INSERT INTO lead_library_config
        (id,drive_folder_id,service_account_email,key_secret,connected_at,connected_by)
        VALUES(1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        drive_folder_id=excluded.drive_folder_id,service_account_email=excluded.service_account_email,
        key_secret=excluded.key_secret,connected_at=excluded.connected_at,connected_by=excluded.connected_by,
        last_refresh_at=NULL`,
      ).run(folder, account.clientEmail, secret, new Date(clock()).toISOString(), req.user.name);
      client.forget();
    }
    refreshing = true;
    const action = save ? 'saved' : 'refreshed';
    const checkAccess = () => recheckAdminWrite(db, req);
    try {
      const summary = await refreshCatalog(db, client.forKey(account), folder, clock, checkAccess);
      record(req, action, summary);
      return settings(db, summary);
    } catch (error) {
      checkAccess();
      const message =
        error instanceof LibraryError
          ? error.message
          : 'The catalog could not be updated. Try again later.';
      db.prepare('UPDATE lead_library_config SET last_error=? WHERE id=1').run(message);
      const result = settings(db);
      record(req, action + ' with error', result.summary);
      return result;
    } finally {
      refreshing = false;
    }
  }

  app.use('/api/lead-library', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const connect = () => {
    checkIdle();
    const config = db
      .prepare('SELECT key_secret,last_refresh_at FROM lead_library_config WHERE id=1')
      .get() as { key_secret: string; last_refresh_at: string | null } | undefined;
    if (!config) throw new HttpError(409, 'Connect the Lead Library first.');
    if (!config.last_refresh_at || !db.prepare('SELECT 1 FROM lead_library_files LIMIT 1').get())
      throw new HttpError(409, 'Ask a Manager to refresh the Lead Library catalog.');
    try {
      return client.forKey(parseServiceAccountKey(secrets.decrypt(config.key_secret)));
    } catch {
      throw new HttpError(409, 'Ask a Manager to reconnect the Lead Library.');
    }
  };
  const stopSearches = installLibraryJobs(app, db, secrets, clock, connect, runTimers);
  app.get(settingsPath, adminOnly, (req, res) => {
    const result = settings(db);
    record(req, 'viewed', result.summary);
    res.json(result);
  });
  app.put(settingsPath, adminOnly, limit, async (req, res) => {
    const cap = z
      .object({ contact_sites_per_hour: z.number().int().min(0).max(10000) })
      .strict()
      .safeParse(req.body);
    if (!cap.success && req.body?.contact_sites_per_hour !== undefined)
      throw new HttpError(400, 'Enter a whole number of sites per hour between 0 and 10,000.');
    if (cap.success) {
      const value = String(cap.data.contact_sites_per_hour);
      db.transaction(() => {
        db.prepare(
          "INSERT OR REPLACE INTO settings(key,value) VALUES('contact_sites_per_hour',?)",
        ).run(value);
        audit(db, null, req.user.name, 'settings.contact_sites_per_hour', value);
      })();
      res.json(settings(db));
      return;
    }
    res.json(await refresh(req, true));
  });
  app.post('/api/lead-library/refresh', adminOnly, limit, async (req, res) => {
    res.json(await refresh(req, false));
  });
  app.delete(settingsPath, adminOnly, (req, res) => {
    checkIdle();
    stopSearches();
    db.transaction(() => {
      record(req, 'removed', catalogSummary(db));
      onDisconnect?.();
      db.exec(`DELETE FROM lead_library_files;
        DELETE FROM lead_library_config;
        DELETE FROM meta WHERE key='lead_library_warnings';`);
    }).immediate();
    client.forget();
    res.json(settings(db));
  });
  return {
    connect,
    refreshing: () => refreshing,
    onDisconnect(callback: () => void) {
      onDisconnect = callback;
    },
  };
}
