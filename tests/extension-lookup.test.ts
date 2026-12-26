import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase, type DB } from '../server/database';
import { matchLeadForDnaUrl } from '../server/dna-sources';

/** Every statement the lookup prepares, so its reading can be checked. */
function watch(db: DB) {
  const statements: string[] = [];
  const pieces: unknown[] = [];
  const watched = new Proxy(db, {
    get(target, name) {
      if (name === 'prepare')
        return (sql: string) => {
          statements.push(sql);
          const statement = target.prepare(sql);
          if (!sql.includes('instr(')) return statement;
          return { all: (...values: unknown[]) => (pieces.push(values.at(-1)), statement.all(...values)) };
        };
      const value = Reflect.get(target, name) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { watched, statements, pieces };
}

test('the extension finds a company by its profile page without reading every company or stored page', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-extension-lookup-'));
  const { db } = openDatabase(dir);
  try {
    const at = new Date().toISOString();
    db.prepare("INSERT INTO projects (id,name,created_at,updated_at) VALUES (901,'Lookup',?,?)").run(at, at);
    const add = db.prepare(
      `INSERT INTO leads (id,project_id,name,name_key,website,notes,list_data,archived_at,created_at,updated_at)
       VALUES (?,901,?,?,?,?,?,?,?,?)`,
    );
    const lead = (id: number, values: { website?: string; notes?: string; list?: object; archived?: boolean }) =>
      add.run(id, 'Company ' + id, 'company ' + id, values.website ?? '', values.notes ?? '',
        JSON.stringify(values.list ?? {}), values.archived ? at : null, at, at);
    lead(9001, { notes: 'See https://www.instagram.com/Acme.Pumps/.', archived: true });
    lead(9002, { notes: 'See https://www.instagram.com/Acme.Pumps/.' });
    lead(9003, { list: { LinkedIn: 'https://uk.linkedin.com/company/Caf%C3%A9-North/about' } });
    lead(9004, { website: 'https://www.facebook.com/valve-house' });
    lead(9005, {});
    lead(9006, { notes: 'acme.pumps.fake is not a page. https://www.instagram.com/acme.pumps.fake' });
    db.prepare(
      `INSERT INTO dna_sources (project_id,lead_id,kind,url,text,content_hash,fetched_at)
       VALUES (901,9005,'capture','https://www.instagram.com/only.captured/','x','h',?)`,
    ).run(at);

    const { watched, statements, pieces } = watch(db);
    const find = (url: string) => matchLeadForDnaUrl(watched, 901, url)?.id ?? null;
    assert.equal(find('https://instagram.com/acme.pumps'), 9002, 'an active company comes first');
    assert.equal(find('https://www.linkedin.com/company/caf%c3%a9-north/'), 9003);
    assert.equal(find('https://www.linkedin.com/company/café-north/'), 9003);
    assert.equal(find('https://facebook.com/valve-house/'), 9004);
    assert.equal(find('https://www.linkedin.com/company/abc'), null);
    assert.equal(pieces.at(-1), 'abc', 'never a word that every LinkedIn page has');
    assert.equal(find('https://www.instagram.com/only.captured'), 9005);
    assert.equal(find('https://www.instagram.com/nobody'), null);
    assert.equal(find('https://www.instagram.com/acme'), null, 'part of a name is not a match');

    const pages = statements.filter((sql) => sql.includes('dna_sources'));
    assert.ok(pages.length);
    for (const sql of pages) {
      const plan = (db.prepare('EXPLAIN QUERY PLAN ' + sql).all(901) as { detail: string }[]).map((r) => r.detail).join('\n');
      assert.match(plan, /dna_sources_captures/, plan);
    }
    for (const sql of statements.filter((s) => /list_data/.test(s))) assert.match(sql, /instr\(/);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
