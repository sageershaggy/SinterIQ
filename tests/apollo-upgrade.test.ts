import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../server/database';
import { matchApolloForLead } from '../server/apollo-index';

test('delta: upgrade the Apollo index after lead host migration and combine collisions once', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-apollo-'));
  let { db } = openDatabase(dir);
  t.after(() => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`
    DELETE FROM meta WHERE key='canonical_apollo_keys_v1';
    INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,'First','2026','2026');
    INSERT INTO leads(id,project_id,name,name_key,website_key,created_at,updated_at)
    VALUES(1,1,'Acme Pumps Ltd','acme pumps','acme.example','2026','2026');
    INSERT INTO workspace_apollo_contacts(company_name,name_key,website_key,contact_name,contact_key,email,phone,created_at)
    VALUES('Acme','acme','acme.example.','Jane','jane','jane@acme.example','','2026'),
          ('Acme','acme','acme.example','Jane','jane','','1234567890','2026'),
          ('Acme','acme','acme.example.','Jon','jon','jon@acme.example','','2026');
  `);
  for (let i = 0; i < 2; i++) {
    db.close();
    db = openDatabase(dir).db;
    assert.deepEqual(
      db
        .prepare(
          'SELECT website_key,email,phone FROM workspace_apollo_contacts ORDER BY contact_key',
        )
        .all(),
      [
        { website_key: 'acme.example', email: 'jane@acme.example', phone: '1234567890' },
        { website_key: 'acme.example', email: 'jon@acme.example', phone: '' },
      ],
    );
  }
  assert.equal(matchApolloForLead(db, 1, 1, 'Manager'), 2);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});
