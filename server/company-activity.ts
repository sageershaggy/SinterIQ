import type { Lead, Project, User } from '../shared/types';
import { leadCrm } from './crm';
import { leadEngagement } from './email-engagement';
import type { DB } from './database';
import { providerPrivacy, providerScreen } from './email-projection';
import { stageSql } from './stages';

/** Dates and generated ids, whose digits can look like a phone number. */
const notText = /^(?:\d{4}-\d\d-\d\d(?:[T ][\d:.]+(?:Z|[+-]\d\d:?\d\d)?)?|[\da-f-]{32,})$/i;

/**
 * A company's details for someone who may not see its contacts yet: no address or phone number in any text, however
 * deep. People's names stay, as on the company itself. `lead` is the stored record, whose own contacts are not hidden.
 */
export function withoutContacts<T extends object>(db: DB, lead: Lead, detail: T): T {
  const { phones, literals } = providerPrivacy(db, lead);
  // An address that is only the city or country hides nothing, and would blank both everywhere.
  const places = [lead.city, lead.country].map((place) => place.trim().toLowerCase());
  const screen = providerScreen({
    names: [],
    phones,
    notes: '',
    literals: literals.filter((value) => value && !places.includes(value.trim().toLowerCase())),
  });
  return JSON.parse(
    JSON.stringify(detail, (_key, value) => {
      if (typeof value === 'string') return notText.test(value) ? value : screen(value);
      // Saving a screened comment again would lose what it said.
      if (value?.can_edit && typeof value.body === 'string' && screen(value.body) !== value.body)
        return { ...value, can_edit: false };
      return value;
    }),
  );
}

// The company detail and its timeline use the same rows. The project audit feed has no
// reliable company key. Never infer ownership from a name in an audit message.
export function companyActivityRows(
  db: DB,
  project: Project,
  leadId: number,
  user: User,
  fields: 'detail' | 'dates',
) {
  const dates = fields === 'dates';
  function read(columns: string, source: string) {
    return db.prepare(`SELECT ${columns} FROM ${source}`).all(project.id, leadId) as Array<
      Record<string, unknown> & { created_at: string }
    >;
  }
  const columns = dates ? 'created_at' : '*';
  const recent = 'WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 100';
  const campaigns = db
    .prepare(
      `SELECT ${
        dates
          ? 'e.updated_at'
          : `e.*, ${stageSql} lead_stage,f.name funnel_name,
      f.status funnel_status,json_array_length(f.steps_json) step_count`
      }
     FROM funnel_enrollments e JOIN leads l ON l.project_id=e.project_id AND l.id=e.lead_id
     JOIN funnels f ON f.id=e.funnel_id AND f.project_id=e.project_id
     WHERE e.project_id=? AND e.lead_id=? ORDER BY e.id DESC LIMIT 100`,
    )
    .all(project.id, leadId) as Array<{ updated_at: string }>;

  const emails = read(columns, 'email_messages ' + recent);
  if (!dates && emails.length) {
    const engagement = leadEngagement(db, project.id, leadId);
    for (const email of emails) email.engagement = engagement.get(Number(email.id));
  }

  return {
    runs: read(columns, 'qualification_runs WHERE project_id=? AND lead_id=? ORDER BY id DESC'),
    reviews: read(
      dates ? 'r.created_at' : 'r.*',
      'reviews r JOIN qualification_runs q ON q.id=r.run_id WHERE q.project_id=? AND q.lead_id=? ORDER BY r.id DESC',
    ),
    feedback: read(
      dates ? 'f.created_at' : 'f.*,l.name lead_name',
      'lead_feedback f JOIN leads l ON l.id=f.lead_id WHERE f.project_id=? AND f.lead_id=? ORDER BY f.id DESC',
    ),
    calls: read(columns, 'call_logs ' + recent),
    emails,
    outreach_events: read(columns, 'outreach_events ' + recent),
    campaigns,
    ...leadCrm(db, project.id, leadId, user),
  };
}
