import type { DB } from './database';

export function installFlowUsageSchema(db: DB) {
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM meta WHERE key='flow_usage_v1'").get()) return;
    // Keep spent units when a kit is replaced or a project is deleted. A null
    // clip rate means the Manager hasn't entered the first plan yet.
    db.exec(`
      CREATE TABLE flow_usage_events (
        id INTEGER PRIMARY KEY,
        project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
        account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
        shot TEXT NOT NULL CHECK(shot IN ('s1','s3','s4','s5')),
        credits INTEGER,
        created_at TEXT NOT NULL
      );
      CREATE INDEX flow_usage_time ON flow_usage_events(created_at);
      CREATE INDEX flow_usage_kit ON flow_usage_events(project_id,lead_id,shot);

      -- Old uploads_json holds only the latest file and edit. Each successful
      -- upload also wrote a dated audit row, including every replacement.
      INSERT INTO flow_usage_events(project_id,lead_id,account_id,shot,created_at)
        SELECT k.project_id,k.lead_id,a.account_id,substr(a.action,-2),
               strftime('%Y-%m-%dT%H:%M:%fZ',a.created_at)
        FROM audit_events a JOIN flow_kits k
          ON k.project_id=a.project_id AND k.lead_id=cast(substr(a.detail,10) AS INTEGER)
          AND a.detail='Company #'||k.lead_id
        WHERE a.action IN ('flow_kit.uploaded_s1','flow_kit.uploaded_s3',
                           'flow_kit.uploaded_s4','flow_kit.uploaded_s5')
          AND julianday(a.created_at) IS NOT NULL;

      -- A dated take without audit history is still usable. Never infer dates
      -- from startup, kit revision, or the modification time of a restored file.
      INSERT INTO flow_usage_events(project_id,lead_id,account_id,shot,created_at)
        SELECT k.project_id,k.lead_id,u.id,t.key,strftime('%Y-%m-%dT%H:%M:%fZ',t.value->>'uploaded_at')
        FROM flow_kits k JOIN json_each(k.uploads_json) t
        LEFT JOIN accounts u ON u.id=t.value->>'uploaded_by'
        WHERE t.key IN ('s1','s3','s4','s5') AND t.type='object'
          AND julianday(t.value->>'uploaded_at') IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM flow_usage_events e
            WHERE e.project_id=k.project_id AND e.lead_id=k.lead_id AND e.shot=t.key);
      INSERT INTO meta(key,value) VALUES('flow_usage_v1','1');
    `);
  }).immediate();
}
