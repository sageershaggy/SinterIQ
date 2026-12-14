import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function lastBackup(dir:string) {
  if (!fs.existsSync(dir)) return null;
  const dates = fs.readdirSync(dir,{withFileTypes:true}).filter(d=>
    d.isDirectory() && /^innovista-backup-\d{8}T\d{6}Z$/.test(d.name)
    && fs.existsSync(path.join(dir,d.name,'innovista.db')))
    .map(d=>fs.statSync(path.join(dir,d.name,'innovista.db')).mtime.toISOString());
  return dates.sort().at(-1) ?? null;
}

// The host can ask for exactly one summary. No SQL or file argument is accepted.
export function readPlatformSummary(dir:string, backups:string) {
  const file = path.join(dir,'innovista.db');
  const db = new Database(file,{readonly:true,fileMustExist:true});
  try {
    const has=(name:string)=>Boolean(db.prepare('SELECT 1 FROM sqlite_master WHERE type=? AND name=?').get('table',name));
    const total=(sql:string,...args:(string|number)[])=>Number(db.prepare(sql).pluck().get(...args) ?? 0);
    const now = new Date();
    const month = now.toISOString().slice(0,7);
    const start = month+'-01T00:00:00.000Z';
    const past = now.getTime()-30*86400000;
    return db.transaction(()=>{
      const role=(name:string)=>total('SELECT COUNT(*) FROM accounts WHERE active=1 AND removed_at IS NULL AND role=?',name);
      const roles={admin:role('admin'),researcher:role('researcher'),sales:role('sales')};
      const tokens=(field:'input_tokens'|'output_tokens')=>
        total('SELECT SUM('+field+') FROM ai_usage_events WHERE month=?',month)+
        total('SELECT SUM('+field+') FROM qualification_runs WHERE created_at>=?',start);
      const sent=(since:number)=>total("SELECT COUNT(*) FROM email_deliveries WHERE status='SENT' AND started_at>=?",since);
      const attempts=sent(past);
      const bounced=has('email_bounces') ? total('SELECT COUNT(*) FROM email_bounces WHERE created_at>=?',new Date(past).toISOString()) : null;
      const signIn = db.prepare("SELECT MAX(value) FROM meta WHERE key='last_sign_in_at'").pluck().get();
      const sha=process.env.INNOVISTA_BUILD_SHA ?? '';
      return {
        build_sha:/^[a-f0-9]{7,64}$/i.test(sha)?sha:'dev',
        accounts_active:roles.admin+roles.researcher+roles.sales,
        accounts_by_role:roles,
        projects:total('SELECT COUNT(*) FROM projects'),
        leads:total('SELECT COUNT(*) FROM leads'),
        qualification_runs_month:total('SELECT COUNT(*) FROM qualification_runs WHERE created_at>=?',start),
        emails_sent_month:sent(Date.parse(start)),
        ai_tokens_month:has('ai_usage_events')?{input:tokens('input_tokens'),output:tokens('output_tokens')}:null,
        mailboxes:total('SELECT COUNT(*) FROM mailboxes'),
        bounce_rate_30d:bounced===null || attempts===0?null:bounced/attempts,
        last_sign_in_at:typeof signIn==='string' && Number.isFinite(Date.parse(signIn)) ? new Date(signIn).toISOString() : null,
        db_bytes:fs.statSync(file).size,
        last_backup:lastBackup(backups),
      };
    })();
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (process.argv.length!==2) throw new Error('No arguments accepted.');
  console.log(JSON.stringify(readPlatformSummary(process.env.INNOVISTA_DATA_DIR || 'data','/app/backups')));
}
