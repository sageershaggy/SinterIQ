import { audit, now, type DB } from './database';
import { HttpError } from './validation';

export interface IntroRow {
  id: number;
  project_id: number;
  lead_id: number;
  brand_id: number;
  service: string;
  display_name: string;
  sender_hash: string;
  approved_role: string | null;
  approved_brand: string | null;
  state: 'WRITING' | 'SCRIPT' | 'QUEUED' | 'PLANNING' | 'RENDERING' | 'READY' | 'FAILED';
  revision: number;
  error: string;
  angle: string;
  script_json: string;
  facts_json: string;
  script_source: 'AI' | 'PERSON';
  rules_id: number | null;
  rules_version: number;
  script_approved_by: number | null;
  script_approved_at: string | null;
  board_json: string | null;
  problems_json: string;
  file: string | null;
  seconds: number | null;
  bytes: number | null;
  share_on: number;
  share_hash: string | null;
  share_encrypted: string | null;
  created_by: number;
  created_at: string;
  updated_at: string;
}

export function present(row: IntroRow) {
  const {
    sender_hash,
    approved_role,
    approved_brand,
    share_hash,
    share_encrypted,
    board_json,
    file,
    script_json,
    facts_json,
    problems_json,
    ...fields
  } = row;
  return {
    ...fields,
    share_on: !!row.share_on,
    scenes: JSON.parse(script_json),
    facts: JSON.parse(facts_json),
    problems: JSON.parse(problems_json),
  };
}
export const changed = () => new HttpError(409, 'The video changed. Refresh and try again.');
export const sharingOff = { share_on: 0, share_hash: null, share_encrypted: null };
export const clearApproval = {
  ...sharingOff,
  board_json: null,
  approved_role: null,
  approved_brand: null,
  script_approved_by: null,
  script_approved_at: null,
  error: '',
  problems_json: '[]',
};

export function findVideo(db: DB, project: number, lead: number, id: number) {
  return db
    .prepare('SELECT * FROM intro_videos WHERE project_id=? AND lead_id=? AND id=?')
    .get(project, lead, id) as IntroRow | undefined;
}

// Every transition compares the revision claimed before any asynchronous work.
// Patch keys are internal column names. Request objects never supply them.
export function changeVideo(
  db: DB,
  row: IntroRow,
  actor: string,
  event: string,
  patch: Partial<IntroRow>,
) {
  return db.transaction(() => {
    const columns = Object.keys(patch)
      .map((k) => k + '=?')
      .join(',');
    const result = db
      .prepare(
        `UPDATE intro_videos SET ${columns},updated_at=?,revision=revision+1
      WHERE project_id=? AND lead_id=? AND id=? AND revision=? RETURNING *`,
      )
      .get(...Object.values(patch), now(), row.project_id, row.lead_id, row.id, row.revision) as
      IntroRow | undefined;
    if (!result) throw changed();
    audit(
      db,
      row.project_id,
      actor,
      'intro_video.' + event,
      'Video #' + row.id + ' for company #' + row.lead_id,
    );
    return result;
  })();
}
export function failed(db: DB, row: IntroRow, problems: string[]) {
  return changeVideo(db, row, 'IMT', 'failed', {
    state: 'FAILED',
    error: problems[0],
    problems_json: JSON.stringify(problems),
  });
}
