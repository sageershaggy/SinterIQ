import type { RequestHandler } from 'express';
import type { DB } from './database';
import { seesHiddenContacts, stageOpen } from './contact-privacy';
import { stageSql } from './stage-sql';
import { defaultStage, normalizeStageParam } from '../shared/stages';
import { providerScreen, screenContactText } from './email-projection';
import { positiveId } from './validation';

const generic = providerScreen();

/** Screen the completed response, including nested text, URLs and imported column names.
 * Project routes supply the project, single-company routes supply the lead too. Other
 * responses can mix open and locked rows, so resolve each company's stage independently. */
export function salesResponse<T>(
  db: DB, projectId: number, body: T, leadId?: number, aggregate = false,
) {
  const screens = new Map<number, typeof generic | null>();
  // Prepare once per response. Never trust a stage or a project id inside imported data.
  let read: { get(projectId: number, id: number): unknown } | undefined;
  function forLead(id: number) {
    if (screens.has(id)) return screens.get(id);
    read ??= db.prepare(`SELECT ${stageSql} stage,l.city,l.country,l.address,l.company_linkedin,
      l.company_phone,l.contact_phone,(SELECT json_group_array(c.phone) FROM lead_contacts c
        WHERE c.project_id=l.project_id AND c.lead_id=l.id AND c.phone<>'') phones
      FROM leads l WHERE l.project_id=? AND l.id=?`);
    const row = read.get(projectId, id) as Record<string, string> | undefined;
    if (!row) return generic;
    if (stageOpen(normalizeStageParam(row.stage) ?? defaultStage)) {
      screens.set(id, null);
      return null;
    }
    // An address containing only the city or country should not blank the location.
    const places = [row.city, row.country].map((s) => s.trim().toLowerCase());
    const literals = [row.address, row.company_linkedin].filter(
      (s) => s && !places.includes(s.trim().toLowerCase()),
    );
    const screen = providerScreen({
      names: [], notes: '', literals,
      phones: [row.company_phone, row.contact_phone, ...JSON.parse(row.phones)],
    });
    screens.set(id, screen);
    return screen;
  }

  function visit(value: unknown, screen?: typeof generic | null, key = ''): unknown {
    if (typeof value === 'string') return screen ? screenContactText(value, screen) : value;
    if (Array.isArray(value)) return value.map((item) => visit(item, screen, key));
    if (!value || typeof value !== 'object') return value;
    // Dates and similar values are sent as text, as res.json would do.
    if ('toJSON' in value && typeof value.toJSON === 'function') return visit(value.toJSON(), screen, key);
    const row = value as Record<string, unknown>;
    if (screen === undefined) {
      const id = row.lead_id ?? row.company_id ?? row.existing_id ??
        (['lead', 'leads', 'cards'].includes(key) || 'contact_locked' in row ? row.id : undefined);
      if (typeof id === 'number') screen = forLead(id);
    }
    const entries = Object.entries(row)
      .filter(([field]) => field !== 'legacy_json')
      .map(([field, item]) => [screen && key === 'list_data' ? screen(field) : field, visit(item, screen, field)]);
    const result = Object.fromEntries(entries);
    // Editing a redacted comment would erase the original contact details.
    if (row.can_edit && result.body !== row.body) result.can_edit = false;
    return result;
  }
  return visit(body, leadId ? forLead(leadId) : aggregate ? generic : undefined) as T;
}

export function screenSalesResponses(db: DB): RequestHandler {
  return (req, res, next) => {
    if (seesHiddenContacts(req)) return next();
    const project = req.params.projectId;
    const path = req.path.toLowerCase().replace(/\/+$/, '');
    const json = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode >= 400 && !body?.existing_id) return json(body);
      const lead = req.params.leadId;
      // Facets and summary labels can repeat company text without returning a lead id.
      const aggregate = ['/lead-facets', '/assistant/brief', '/scorecard', '/sales/reasons-summary'].includes(path);
      return json(salesResponse(db, positiveId(project), body, lead ? positiveId(lead) : undefined, aggregate));
    };
    next();
  };
}
