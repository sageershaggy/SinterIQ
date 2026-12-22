import type { DB } from './database';
import type { LibraryTemplate, TemplateRevision } from '../shared/template-library';
import type { User } from '../shared/types';
import { blocksToHtml } from '../shared/email-html';
import { HttpError } from './validation';
export function canViewTemplate(
  row: Pick<LibraryTemplate, 'status' | 'owner_id' | 'availability'>,
  user: User,
  forComposer: boolean,
): boolean {
  if (row.availability === 'me' && row.owner_id !== user.id) {
    return false;
  }
  if (user.role === 'sales') {
    return row.status === 'APPROVED' && row.availability === 'project';
  }
  return !forComposer || row.status === 'APPROVED';
}

export function visibleRevision(
  tpl: Pick<LibraryTemplate, 'owner_id'>,
  rev: { availability: string; status: string },
  user: User,
) {
  return (
    (rev.availability === 'project' || tpl.owner_id === user.id) &&
    (user.role !== 'sales' || (rev.status === 'APPROVED' && rev.availability === 'project'))
  );
}

export function approvedTemplate(
  db: DB,
  projectId: number,
  user: User,
  ref: { template_id?: number | null; template_revision?: number | null },
) {
  const missing = () => new HttpError(404, 'Approved template revision not found.');
  if (!ref.template_id) {
    if (ref.template_revision) throw missing();
    return null;
  }
  const tpl = db
    .prepare(
      'SELECT id,name,subject,html,blocks_json,revision,owner_id,status,availability FROM project_email_templates WHERE project_id=? AND id=?',
    )
    .get(projectId, ref.template_id) as
    | (Pick<
        LibraryTemplate,
        'id' | 'name' | 'subject' | 'html' | 'revision' | 'owner_id' | 'status' | 'availability'
      > & { blocks_json: string })
    | undefined;
  if (!tpl) throw missing();
  if (!canViewTemplate(tpl, user, true)) throw missing();
  const rev = db
    .prepare(
      `SELECT revision,status,availability,purpose,name,subject,html,blocks_json FROM email_template_revisions WHERE project_id=? AND template_id=? AND revision=?`,
    )
    .get(projectId, tpl.id, ref.template_revision ?? tpl.revision) as (TemplateRevision & { blocks_json: string }) | undefined;
  if (!rev || rev.status !== 'APPROVED' || !visibleRevision(tpl, rev, user)) throw missing();
  return {
    id: tpl.id,
    revision: rev.revision,
    name: rev.name,
    purpose: rev.purpose,
    subject: rev.subject,
    html: rev.html || blocksToHtml(JSON.parse(rev.blocks_json)),
  };
}
