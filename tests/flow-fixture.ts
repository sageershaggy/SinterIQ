import type { DB } from '../server/database';
import type { Lead } from '../shared/types';

export interface FlowFixture {
  company: { name: string; website: string; country: string; city: string };
  service: string;
  dna: { key: string; answer: string; quotes: { quote: string }[] }[];
  separateQuotes?: boolean;
}

// The export has website-level provenance only. One synthetic page per lead
// lets the real current-page checks run against the complete unsorted export.
export function seedFlowCompany(db: DB, { company, dna, separateQuotes }: FlowFixture) {
  const stamp = new Date().toISOString();
  const project = db
    .prepare('INSERT INTO projects(name,created_at,updated_at) VALUES(?,?,?)')
    .run(company.name, stamp, stamp).lastInsertRowid;
  const id = db
    .prepare(
      'INSERT INTO leads(project_id,name,name_key,website,country,city,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
    )
    .run(
      project,
      company.name,
      company.name.toLowerCase(),
      company.website,
      company.country,
      company.city,
      stamp,
      stamp,
    ).lastInsertRowid;
  seedFlowAnswers(db, Number(project), Number(id), company.website, dna, separateQuotes);
  return db.prepare('SELECT * FROM leads WHERE project_id=? AND id=?').get(project, id) as Lead;
}
export function seedFlowAnswers(
  db: DB,
  p: number,
  id: number,
  url: string,
  dna: FlowFixture['dna'],
  separateQuotes = false,
) {
  const stamp = new Date().toISOString();
  const quotes = dna.flatMap((a) => a.quotes.map((q) => q.quote));
  const addPage = db.prepare(
    "INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at) VALUES(?,?,'website',?,?,'fixture',?)",
  );
  const pages = separateQuotes ? [...new Set(quotes)] : [quotes.join('\n')];
  const ids = pages.map((text, index) =>
    Number(addPage.run(p, id, index ? url + '/page-' + index : url, text, stamp).lastInsertRowid),
  );
  const run = db
    .prepare(
      "INSERT INTO dna_runs(project_id,lead_id,source_ids_json,questions_json,provider,model,created_by,created_at) VALUES(?,?,?,'[]','test','test','tester',?)",
    )
    .run(p, id, JSON.stringify(ids), stamp);
  const add = db.prepare(
    'INSERT INTO dna_answers(run_id,question_id,question_key,answer,found,evidence_json) VALUES(?,?,?,?,?,?)',
  );
  dna.forEach(({ key, answer, quotes }, i) =>
    add.run(
      run.lastInsertRowid,
      i + 1,
      key,
      answer,
      Number(!!quotes.length),
      JSON.stringify(
        quotes.map(({ quote }) => ({
          quote,
          source_id: ids[separateQuotes ? pages.indexOf(quote) : 0],
        })),
      ),
    ),
  );
}
