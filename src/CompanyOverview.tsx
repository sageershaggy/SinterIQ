import { Fragment, useEffect, useState } from 'react';
import {
  BadgeCheck,
  CircleAlert,
  Flag,
  Mail,
  MessageSquare,
  Phone,
  ScanLine,
  Search,
  Sparkles,
  Users,
} from 'lucide-react';
import type {
  ConflictField,
  CriterionResult,
  DetailConflict,
  Lead,
  ResearchOutcome,
  ResearchableField,
  User,
} from '../shared/types';
import type { LeadContact, ResearchProfile } from '../shared/research';
import type { LeadTab } from './navigation';
import { CameInFact, CompanyFact } from './CompanyFacts';
import { fieldProvenance } from '../shared/field-history';
import { api, date, json, label } from './api';
import { Alert, Badge, ExternalLink, Spinner } from './ui';
import { callOutcomeLabels } from '../shared/calls';
import { crmEvents } from './LeadComments';
import { QuickDecisionCard } from './QuickDecision';
import { IntakePanel } from './IntakePanel';
import { ActivityLog, ContactsCard, RunFindings, type LogEvent } from './LeadInsight';
import { ResearchTrail } from './ResearchTrail';

/** What this record calls each field a research pass can fill. */
const researchableLabels: Record<ResearchableField, string> = {
  name: 'Company name',
  website: 'Website',
  industry: 'Industry',
  country: 'Country',
  city: 'City',
  employee_count: 'Company size',
  contact_name: 'Contact name',
  contact_role: 'Contact role',
  contact_email: 'Contact email',
  contact_phone: 'Contact phone',
};
/**
 * The blanks a research pass would try to fill. Deliberately the same test the server makes,
 * so the button is never offered for a field the pass would skip, nor hidden while one is open.
 */
export function missingDetails(lead: Lead): ResearchableField[] {
  return (Object.keys(researchableLabels) as ResearchableField[]).filter((field) => {
    if (field === 'contact_email' && lead.has_contact_email) return false;
    if (field === 'contact_phone' && lead.has_contact_phone) return false;
    return !String(lead[field] ?? '').trim();
  });
}
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'the website';
  }
};
/** A missing fact, shown quietly so the facts that do exist are what the eye lands on. */
const blank = (text: string) => <span className="fact-missing">{text}</span>;
export interface ResearchControls {
  missing: ResearchableField[];
  /** The last run's result, kept on screen after the lead itself is reloaded. */
  outcome: ResearchOutcome | null;
  running: boolean;
  /** Another action on this lead is in flight, so this one waits its turn. */
  busy: boolean;
  /** Whether the project's published training allows qualifying right now. */
  ready: boolean;
  onRun: () => void;
  onQualify: () => void;
}

/** What a conflict is called in a row that shows more than one field. */
const conflictNames: Record<ConflictField, string> = {
  city: 'city',
  country: 'country',
  industry: 'industry',
  employee_count: 'company size',
};
/**
 * The latest qualification found the company's own website stating this detail differently from
 * a value a PERSON typed. Research replaces imported values on its own (the card then shows the
 * website's value as verified), but never a typed one: that stays until someone chooses the
 * website's. The page is linked and the sentence shows on hover and on "Show the sentence", so
 * the choice is made against the evidence.
 */
function ConflictNote({
  conflict,
  url,
  named,
  typed,
  busy,
  onApply,
  canApply = true,
}: {
  conflict: DetailConflict;
  url: string;
  /** Say which field, where the row shows more than one (Location is city and country). */
  named: boolean;
  /** The record's value was typed by a person (lead_field_history), which is why it stayed. */
  typed: boolean;
  busy: boolean;
  onApply: () => void;
  canApply?: boolean;
}) {
  return (
    <div className="fact-conflict">
      <p title={'“' + conflict.quote + '”'}>
        <CircleAlert size={14} aria-hidden="true" />
        <span>
          The company website gives{named ? ' a different ' + conflictNames[conflict.field] : ''}:{' '}
          <strong>{conflict.found_value}</strong>
        </span>
        {url && <ExternalLink url={url} />}
      </p>
      <p className="fact-conflict-why">
        {typed
          ? 'Your team entered the value above, so research did not replace it.'
          : 'Found by an analysis made before research replaced imported values: choose it now, or qualify again.'}
      </p>
      <details>
        <summary>Show the sentence</summary>
        <blockquote>“{conflict.quote}”</blockquote>
      </details>
      {canApply && (
        <button type="button" className="button small secondary" disabled={busy} onClick={onApply}>
          Use website value
        </button>
      )}
    </div>
  );
}

/**
 * The gap-filling pass, reported in full. The refusals are half the point: they are how
 * someone sees that a value reached the record only because the page itself said so, and why a
 * run that changed nothing was a real answer rather than a reason to keep re-running the lead.
 */
function ResearchSection({ lead, research }: { lead: Lead; research: ResearchControls }) {
  const { missing, outcome, running, busy, ready } = research;
  const applied = outcome?.applied || [];
  const proposals = outcome?.proposals || [];
  const filled = proposals.filter((item) => applied.includes(item.field));
  // Only `applied` was written. A proposal can pass the citation check and still be turned
  // away — a website another lead in the project already holds, for one — so anything that did
  // not land is reported here as refused. Nothing unsaved may read as if it had been saved.
  const refused = [
    ...(outcome?.refused || []),
    ...proposals
      .filter(
        (item) =>
          !applied.includes(item.field) &&
          !(outcome?.refused || []).some((entry) => entry.field === item.field),
      )
      .map((item) => ({
        field: item.field,
        value: item.value,
        reason: 'It was not written to the record.',
      })),
  ];
  const notes = outcome?.notes || [];
  const found = outcome?.contacts_added || 0;
  return (
    <>
      {!!missing.length && (
        <section className="company-card missing-card">
          <div className="section-title">
            <div>
              <h3>Missing details</h3>
              <p className="muted">
                Qualification researches these on the company’s own website before it judges the
                lead. Research now to see what the website proves first.
              </p>
            </div>
            <button
              className="button secondary"
              disabled={running || busy}
              onClick={research.onRun}
            >
              {running ? (
                <Spinner text="Reading pages…" />
              ) : (
                <>
                  <Search size={16} />
                  Research now
                </>
              )}
            </button>
          </div>
          <ul className="missing-chips" aria-label="Blank fields">
            {missing.map((field) => (
              <li key={field}>{researchableLabels[field]}</li>
            ))}
          </ul>
          <p className="fine-print">
            A value is saved only if the page it came from really contains the sentence quoted
            for it; everything else is reported back instead of recorded.
            {!lead.website &&
              (lead.contact_email || lead.has_contact_email
                ? ' With no website on record, the domain of the contact email is checked first (never a free-mail or provider domain), then the web is searched (when web search is on in Settings) and suggested and likely addresses are tried; one is kept only if its page names the company.'
                : ' With no website on record, the web is searched (when web search is on in Settings) and suggested and likely addresses are tried; one is kept only if its page names the company.')}
            {running && ' Pages are fetched one at a time, so this can take a minute.'}
          </p>
        </section>
      )}
      {outcome && !running && (
        <section className="company-card">
          <div className="section-title">
            <div>
              <h3>What the last research did</h3>
              <p className="muted">
                {filled.length === 0
                  ? 'No detail was saved, so the record is unchanged.'
                  : filled.length === 1
                    ? 'One detail was saved, with the sentence it came from.'
                    : filled.length + ' details were saved, each with the sentence it came from.'}
                {found > 0 &&
                  ' ' +
                    (found === 1 ? 'One person' : found + ' people') +
                    ' added from the company website.'}
              </p>
            </div>
            {!!outcome.website && (
              <span className="muted">
                Read from: <ExternalLink url={outcome.website} />
                {outcome.discovered && !applied.includes('website') && ' · not saved'}
              </span>
            )}
          </div>
          {filled.map((item) => (
            <div className="human-review-history" key={item.field}>
              <div>
                <Badge value="match">{researchableLabels[item.field]}</Badge>
                <strong>{item.value}</strong>
                <ExternalLink url={item.source_url} />
              </div>
              {item.evidence ? (
                <p className="preserve-text">“{item.evidence}”</p>
              ) : (
                <p className="fine-print">
                  Kept because this page is on the domain that was checked and names the company.
                  This line is the check that ran, not a quotation from the page.
                </p>
              )}
            </div>
          ))}
          {!!outcome.facts?.length && (
            <div className="company-gaps">
              <strong>Sentences that bear on your qualification rules</strong>
              <ul>
                {outcome.facts.map((fact, index) => (
                  <li key={index}>
                    <em>{fact.rule}</em> — “{fact.quote}”
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!!outcome.opportunities?.length && (
            <div className="company-gaps">
              <strong>Signs of an opportunity for your offering</strong>
              <ul>
                {outcome.opportunities.map((item, index) => (
                  <li key={index}>
                    <em>{item.rule}</em> — “{item.quote}”
                  </li>
                ))}
              </ul>
            </div>
          )}
          <ResearchTrail searches={outcome.searches} pages={outcome.pages_read} />
          {!!applied.length && lead.stale && (
            <div className="inline-notice">
              <Sparkles size={17} />
              <span>
                <strong>The record changed, so the earlier qualification is out of date.</strong>{' '}
                Check these values, then analyze this company again when you are happy with them.
              </span>
              <button
                className="button secondary"
                disabled={busy || running}
                onClick={research.onQualify}
              >
                {ready ? 'Run AI qualification' : 'Open training'}
              </button>
            </div>
          )}
          {!!refused.length && (
            <div className="gaps-box">
              <h3>Offered but not saved</h3>
              <ul>
                {refused.map((item, index) => (
                  <li key={item.field + index}>
                    <strong>{researchableLabels[item.field]}</strong> — “{item.value}” ·{' '}
                    {item.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {(!!notes.length || !!outcome.tried.length) && (
            <div className="company-gaps">
              <strong>What was checked</strong>
              {!!notes.length && (
                <ul>
                  {notes.map((note, index) => (
                    <li key={index}>{note}</li>
                  ))}
                </ul>
              )}
              {!!outcome.tried.length && (
                <p className="fine-print">
                  Candidate domains fetched and checked: {outcome.tried.join(', ')}.
                  {outcome.discovered
                    ? ' The one whose page names this company is the website shown above.'
                    : ' None of them proved to be this company, so no website was saved.'}
                </p>
              )}
            </div>
          )}
        </section>
      )}
    </>
  );
}

export function CompanyOverview({
  base,
  lead,
  user,
  onTab,
  research,
  onChanged,
  notify,
  readOnly = false,
}: {
  /** The lead's API path, for the research profile and contact erasure. */
  base: string;
  lead: Lead;
  user?: User;
  onTab: (tab: LeadTab) => void;
  research: ResearchControls;
  onChanged?: () => void;
  notify?: (text: string) => void;
  /** Sales views company details read-only (no research, qualify, conflict apply, erase or campaigns). */
  readOnly?: boolean;
}) {
  const [profile, setProfile] = useState<ResearchProfile | null>(null),
    [error, setError] = useState(''),
    [erasing, setErasing] = useState(false),
    [applying, setApplying] = useState(false);
  // Reloaded whenever the record or a research result changes, so provenance never lags.
  useEffect(() => {
    let cancelled = false;
    api<ResearchProfile>(base + '/research-profile')
      .then((data) => {
        if (!cancelled) {
          setProfile(data);
          setError('');
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [base, lead.revision, lead.updated_at, research.outcome]);
  async function erase(path: string, message: string) {
    setErasing(true);
    setError('');
    try {
      const result = await api<
        LeadContact[] | { contacts: LeadContact[]; whatsapp_notice?: string }
      >(base + path, { method: 'DELETE' });
      const contacts = Array.isArray(result) ? result : result.contacts;
      const notice = Array.isArray(result) ? undefined : result.whatsapp_notice;
      setProfile((current) => (current ? { ...current, contacts } : current));
      notify?.(notice ? message + ' ' + notice : message);
      onChanged?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setErasing(false);
    }
  }
  const citations = profile?.citations || [];
  const history = profile?.history || [];
  // The imported list's other columns (an event, a funding round): the team's data, as entered.
  const listed = Object.entries(lead.list_data ?? {});
  const latest = lead.runs?.[0];
  const current = latest && !lead.stale ? latest : null;
  // Conflicts from the latest run that still describe the record: one research applied (the
  // value was imported) is the current value now, and a field someone has changed since, or a
  // value already taken from the website, no longer has one. What is left is a typed value.
  const conflicts =
    latest && latest.id === lead.latest_run_id
      ? (latest.result.conflicts ?? []).filter(
          (item) =>
            !item.applied &&
            String(lead[item.field] ?? '').trim().toLowerCase() ===
              item.record_value.trim().toLowerCase(),
        )
      : [];
  // What the latest run itself replaced, for the research summary.
  const replacedByRun = (latest?.result.conflicts ?? []).filter((item) => item.applied);
  /** "Use website value": a recorded edit with its quote kept as the citation (POST .../conflicts/apply). */
  async function applyConflict(conflict: DetailConflict) {
    if (!latest) return;
    setApplying(true);
    setError('');
    try {
      await api(base + '/conflicts/apply', {
        method: 'POST',
        body: json({ run_id: latest.id, field: conflict.field, revision: lead.revision }),
      });
      notify?.('Saved. Requalify to use it.');
      onChanged?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setApplying(false);
    }
  }
  const conflictNotes = (fields: ConflictField[]) => {
    const shown = conflicts.filter((item) => fields.includes(item.field));
    return shown.length
      ? shown.map((item) => (
          <ConflictNote
            key={item.field}
            conflict={item}
            url={latest?.evidence.find((entry) => item.source_ids.includes(entry.id))?.url || ''}
            named={fields.length > 1}
            typed={
              fieldProvenance(history, item.field, String(lead[item.field] ?? '')).origin ===
              'person'
            }
            busy={applying || research.busy || research.running}
            onApply={() => void applyConflict(item)}
            canApply={!readOnly}
          />
        ))
      : undefined;
  };
  const tally = (items: CriterionResult[]) => ({
    meets: items.filter((item) => item.outcome === 'MATCH').length,
    not: items.filter((item) => item.outcome === 'NO_MATCH').length,
    unable: items.filter((item) => item.outcome === 'UNKNOWN').length,
  });
  const criteria = current ? tally(current.result.criteria) : null;
  const exclusions = current ? tally(current.result.exclusions) : null;
  const researchedFirst = latest?.result.research;
  const events: LogEvent[] = [
    ...(lead.runs || []).map((item) => ({
      key: 'run-' + item.id,
      when: item.created_at,
      title:
        'AI qualification · ' + label(item.result.decision) + ' · ' + item.result.score + '/100',
      detail: item.result.summary,
      who: item.created_by,
      icon: <ScanLine size={15} />,
      onOpen: () => onTab('reasoning'),
    })),
    ...(profile?.runs || []).map((item) => ({
      key: 'research-' + item.id,
      when: item.created_at,
      title:
        (item.origin === 'qualification' ? 'Research before qualification · ' : 'Research · ') +
        (item.applied.length
          ? 'filled ' + item.applied.map((field) => researchableLabels[field].toLowerCase()).join(', ')
          : 'nothing new confirmed') +
        (item.contacts_added
          ? ' · ' + item.contacts_added + (item.contacts_added === 1 ? ' person' : ' people') + ' found'
          : ''),
      detail: item.pages.length
        ? 'Read ' +
          item.pages.length +
          (item.pages.length === 1 ? ' page' : ' pages') +
          ' of ' +
          hostOf(item.website) +
          '.'
        : item.notes[0] || '',
      who: item.created_by,
      icon: <Search size={15} />,
    })),
    // The research history: a value the website replaced, with the one it replaced. This is
    // where the original imported value is read in passing; the card itself shows the current.
    ...history
      .filter((item) => item.origin === 'research' && item.previous_value)
      .map((item) => ({
        key: 'field-' + item.id,
        when: item.changed_at,
        title: 'Research updated the ' + (conflictNames[item.field as ConflictField] || item.field),
        detail: '“' + item.previous_value + '” replaced by “' + item.new_value + '”, as the company website states.',
        who: item.changed_by,
        icon: <BadgeCheck size={15} />,
      })),
    ...(lead.calls || []).map((item) => ({
      key: 'call-' + item.id,
      when: item.created_at,
      title: 'Call · ' + (callOutcomeLabels[item.outcome] || label(item.outcome)),
      detail: item.notes,
      who: item.created_by,
      icon: <Phone size={15} />,
      onOpen: () => onTab('calls'),
    })),
    ...crmEvents(lead).map(({ tab, ...item }) => ({
      ...item,
      icon: item.key.startsWith('status-') ? <Flag size={15} /> : <MessageSquare size={15} />,
      onOpen: () => onTab(tab),
    })),
    ...(lead.emails || []).map((item) => ({
      key: 'email-' + item.id,
      when: item.created_at,
      title: 'Email · ' + label(item.status),
      detail: item.subject,
      who: item.created_by,
      icon: <Mail size={15} />,
      onOpen: () => onTab('email'),
    })),
    ...(lead.outreach_events || []).map((item) => ({
      key: 'response-' + item.id,
      when: item.created_at,
      title: label(item.outcome),
      detail: item.notes,
      who: item.created_by,
      icon: <MessageSquare size={15} />,
      onOpen: () => onTab('email'),
    })),
  ]
    .sort((a, b) => b.when.localeCompare(a.when))
    .slice(0, 12);
  return (
    <div className="company-overview">
      {error && <Alert>{error}</Alert>}
      <div className="company-stats">
        <div>
          <small>RULES</small>
          {criteria && exclusions ? (
            <>
              <strong>
                {criteria.meets} of {current!.result.criteria.length} criteria met
              </strong>
              <span>
                {[
                  criteria.not && criteria.not + ' not met',
                  criteria.unable && criteria.unable + ' unable to verify',
                  exclusions.meets
                    ? exclusions.meets + (exclusions.meets === 1 ? ' exclusion' : ' exclusions') + ' met'
                    : 'no exclusion met',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </>
          ) : (
            <>
              <strong>{lead.stale ? 'Out of date' : 'Not evaluated'}</strong>
              <span>
                {lead.stale
                  ? 'The training or company details changed.'
                  : 'Every approved rule is checked when this lead is qualified.'}
              </span>
            </>
          )}
        </div>
        <div>
          <small>OUTREACH</small>
          <strong>{label(lead.outreach_status || 'NOT_CONTACTED')}</strong>
          <span>
            {lead.emails?.filter((e) => e.status === 'SENT').length || 0} emails sent ·{' '}
            {lead.calls?.length || 0} calls recorded
          </span>
        </div>
        <div>
          <small>CAMPAIGNS</small>
          <strong>
            {lead.campaigns?.filter((c) => c.status === 'QUEUED' || c.status === 'SENDING')
              .length || 0}{' '}
            in progress
          </strong>
          {!readOnly && (
            <button className="text-button" onClick={() => onTab('campaigns')}>
              View follow-ups
            </button>
          )}
        </div>
      </div>
      {!readOnly && (
        <QuickDecisionCard
          base={base}
          lead={lead}
          ready={research.ready}
          onQualify={research.onQualify}
          onDecided={onChanged}
          notify={notify}
        />
      )}
      {!readOnly && (!!research.missing.length || !!research.outcome) && (
        <ResearchSection lead={lead} research={research} />
      )}
      <div className="company-overview-grid">
        <section className="company-card">
          <div className="section-title">
            <h3>Company</h3>
            <Users size={18} />
          </div>
          <dl className="company-facts">
            <dt>Website</dt>
            <CompanyFact
              lead={lead}
              fields={['website']}
              citations={citations}
              history={history}
              empty="Not found yet"
            >
              <ExternalLink url={lead.website} />
            </CompanyFact>
            <dt>Industry</dt>
            <CompanyFact
              lead={lead}
              fields={['industry']}
              citations={citations}
              history={history}
              empty="Not found yet"
              conflicts={conflictNotes(['industry'])}
            >
              {lead.industry}
            </CompanyFact>
            <dt>Location</dt>
            <CompanyFact
              lead={lead}
              fields={['city', 'country']}
              citations={citations}
              history={history}
              empty="Not found yet"
              conflicts={conflictNotes(['city', 'country'])}
            >
              {[lead.city, lead.country].filter(Boolean).join(', ')}
            </CompanyFact>
            <dt>Company size</dt>
            <CompanyFact
              lead={lead}
              fields={['employee_count']}
              citations={citations}
              history={history}
              empty="Not found yet"
              conflicts={conflictNotes(['employee_count'])}
            >
              {lead.employee_count}
            </CompanyFact>
            <dt>Assigned to</dt>
            <dd>{lead.assigned_to_name || blank('Unassigned')}</dd>
            <CameInFact lead={lead} />
          </dl>
          {lead.notes && (
            <details className="company-notes">
              <summary>Notes from the lead record</summary>
              <p>{lead.notes}</p>
            </details>
          )}
          {listed.length > 0 && (
            <section className="company-list-data" aria-label="From your lead list">
              <strong>From your lead list</strong>
              <small>Provided by you, not checked on the web</small>
              <dl>
                {listed.map(([name, value]) => (
                  <Fragment key={name}>
                    <dt>{name}</dt>
                    <dd>{value}</dd>
                  </Fragment>
                ))}
              </dl>
            </section>
          )}
          <p className="fine-print">
            “Verified by research” was read on the company’s own website; Source evidence shows
            the sentence and the page. Research replaces an imported value and keeps the original
            under “Original imported value”; it never replaces one your team typed.
            {conflicts.length > 0 &&
              ' Where the website gives something else for a value your team typed, both are shown until you choose.'}
          </p>
        </section>
        <section className="company-card">
          <div className="section-title">
            <h3>Research summary</h3>
            {latest && (
              <button className="text-button" onClick={() => onTab('reasoning')}>
                Rule by rule
              </button>
            )}
          </div>
          {latest ? (
            <>
              <p>{latest.result.summary}</p>
              <small className="muted">
                {lead.stale ? 'Previous result · ' : ''}Training v{latest.training_version} ·{' '}
                {date(latest.created_at)}
              </small>
              <RunFindings run={latest} />
              {researchedFirst && (
                <p className="research-before">
                  <Search size={14} />
                  <span>
                    {researchedFirst.ran
                      ? 'Researched before judging: ' +
                        (researchedFirst.filled.length
                          ? 'filled ' +
                            researchedFirst.filled
                              .map((field) => researchableLabels[field].toLowerCase())
                              .join(', ')
                          : 'no new detail could be confirmed') +
                        (researchedFirst.contacts_added
                          ? ', ' + researchedFirst.contacts_added + ' people found'
                          : '') +
                        '.'
                      : 'This version of the record had already been researched, so that research was used.'}
                    {!researchedFirst.website_found &&
                      ' No company website could be verified; what was checked is listed below.'}
                  </span>
                </p>
              )}
              <ResearchTrail
                searches={researchedFirst?.searches}
                pages={latest.result.pages_read}
              />
              {replacedByRun.length > 0 && (
                <p className="research-before">
                  <BadgeCheck size={14} />
                  <span>
                    Updated from the company website:{' '}
                    {replacedByRun.map((item) => conflictNames[item.field]).join(', ')}. The
                    imported {replacedByRun.length === 1 ? 'value is' : 'values are'} kept in this
                    lead’s history.
                  </span>
                </p>
              )}
            </>
          ) : (
            // An empty card is where the next step belongs, not a sentence about it.
            <div className="summary-empty">
              <span className="summary-empty-icon">
                <Sparkles size={19} />
              </span>
              <strong>Not analyzed yet</strong>
              <p>
                AI qualification researches the blank details first, then checks every approved
                rule as meets, does not meet or unable to verify, and returns a fit score.
              </p>
              {!readOnly && (
                <button
                  className="button primary"
                  disabled={research.running || research.busy}
                  onClick={research.onQualify}
                >
                  <Sparkles size={15} />
                  {research.ready ? 'Run AI qualification' : 'Open training'}
                </button>
              )}
            </div>
          )}
          {!!latest?.result.gaps.length && (
            <div className="company-gaps">
              <strong>Still to confirm</strong>
              <ul>
                {latest.result.gaps.map((gap) => (
                  <li key={gap}>{gap}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>
      <IntakePanel
        base={base}
        lead={lead}
        user={user}
        onChanged={onChanged}
        notify={notify}
      />
      <ContactsCard
        lead={lead}
        profile={profile}
        busy={erasing}
        onErase={(contact) =>
          void erase('/contacts/' + contact.id, contact.name + ' was erased from this lead.')
        }
        onEraseAll={() => void erase('/contacts', 'Researched contacts erased from this lead.')}
        base={readOnly ? undefined : base}
        canErase={!readOnly}
        onOpenCheck={() => onTab('reasoning')}
        onEnrolled={(message) => {
          notify?.(message);
          onChanged?.();
        }}
      />
      <section className="company-card">
        <div className="section-title">
          <h3>Recent activity</h3>
          <span className="muted">Research, analysis and conversations</span>
        </div>
        {events.length ? (
          <ActivityLog events={events} />
        ) : (
          <p className="muted">
            New company added. Research, emails and responses will appear here as you work.
          </p>
        )}
      </section>
    </div>
  );
}
