import { TipButton } from './ui/InfoTip';
import { Fragment, useEffect, useState } from 'react';
import { BadgeCheck, CircleAlert, Search, Sparkles, Users } from 'lucide-react';
import type {
  ConflictField,
  DetailConflict,
  Lead,
  ResearchOutcome,
  ResearchableField,
} from '../shared/types';
import type { LeadContact, ResearchProfile } from '../shared/research';
import { CameInFact, CompanyFact } from './CompanyFacts';
import { fieldProvenance } from '../shared/field-history';
import { api, date, json } from './api';
import { ActionWithTip, Alert, Badge, ExternalLink, Spinner } from './ui';
import { RunFindings } from './LeadInsight';
import { ResearchTrail } from './ResearchTrail';

/** What this record calls each field a research pass can fill. */
export const researchableLabels: Record<ResearchableField, string> = {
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

export const hostOf = (url: string) => {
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
export const conflictNames: Record<ConflictField, string> = {
  city: 'city',
  country: 'country',
  industry: 'industry',
  employee_count: 'company size',
};

/**
 * Loads the lead's research profile (citations, field history, discovered contacts and research
 * runs) and provides contact erasure helpers. Reloaded whenever the record or research changes.
 */
export function useResearchProfile(
  base: string,
  lead: Pick<Lead, 'revision' | 'updated_at'>,
  researchOutcome: ResearchOutcome | null,
  refreshKey = 0,
  onChanged?: () => void,
  notify?: (text: string) => void,
) {
  const [rawProfile, setProfile] = useState<ResearchProfile | null>(null);
  const [loadedBase, setLoadedBase] = useState('');
  const profile = loadedBase === base ? rawProfile : null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const [erasing, setErasing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    api<ResearchProfile>(base + '/research-profile')
      .then((data) => {
        if (!cancelled) {
          setProfile(data);
          setLoadedBase(base);
          setLoadError('');
          setError('');
        }
      })
      .catch((e) => {
        if (!cancelled) {
          const message = (e as Error).message;
          setLoadError(message);
          setError(message);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [base, lead.revision, lead.updated_at, researchOutcome, refreshKey, retryKey]);

  function reload() {
    setLoadError('');
    setError('');
    setRetryKey((n) => n + 1);
  }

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

  return { profile, loading: loading || (loadedBase !== base && !loadError), error, setError, loadError, reload, erasing, erase };
}

/**
 * The latest qualification found the company's own website stating this detail differently from
 * a value a PERSON typed. Research replaces imported values on its own (the card then shows the
 * website's value as verified), but never a typed one: that stays until someone chooses the
 * website's.
 */
function ConflictNote({
  conflict,
  url,
  named,
  typed,
  busy,
  onApply,
  canApply = true,
  readOnly = false,
  readOnlyTip = '',
}: {
  conflict: DetailConflict;
  url: string;
  named: boolean;
  typed: boolean;
  busy: boolean;
  onApply: () => void;
  canApply?: boolean;
  readOnly?: boolean;
  readOnlyTip?: string;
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
          : conflict.field === 'country' || conflict.field === 'city'
            ? 'The sentence is not clear proof of where the company has its head office, so the saved value was kept.'
            : 'Found by an analysis made before research replaced imported values: choose it now, or qualify again.'}
      </p>
      <details>
        <summary>Show the sentence</summary>
        <blockquote>“{conflict.quote}”</blockquote>
      </details>
      {canApply && (
        <ActionWithTip id="company.use_website_value">
          <button
            type="button"
            className="button small secondary"
            disabled={readOnly || busy}
            title={readOnly ? readOnlyTip : undefined}
            onClick={onApply}
          >
            Use website value
          </button>
        </ActionWithTip>
      )}
    </div>
  );
}

/**
 * The gap-filling pass, reported in full. The refusals are half the point: they are how
 * someone sees that a value reached the record only because the page itself said so.
 */
export function ResearchSection({
  lead,
  research,
  readOnly = false,
  readOnlyTip = '',
}: {
  lead: Lead;
  research: ResearchControls;
  readOnly?: boolean;
  readOnlyTip?: string;
}) {
  const { missing, outcome, running, busy, ready } = research;
  const applied = outcome?.applied || [];
  const proposals = outcome?.proposals || [];
  const filled = proposals.filter((item) => applied.includes(item.field));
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
            <ActionWithTip id="company.research_run">
              <button
                className="button secondary"
                disabled={readOnly || running || busy}
                title={readOnly ? readOnlyTip : undefined}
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
            </ActionWithTip>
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
              <ActionWithTip id="company.qualify">
                <button
                  className="button secondary"
                  disabled={readOnly || busy || running}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={research.onQualify}
                >
                  {ready ? 'Run AI qualification' : 'Open training'}
                </button>
              </ActionWithTip>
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

/**
 * Company details card (website, industry, location, size, assignment, conflicts, notes,
 * imported list fields) and latest research summary for the Profile tab.
 */
export function CompanyDetailsCard({
  base,
  lead,
  profile,
  research,
  isSales = false,
  readOnly,
  readOnlyTip = '',
  onOpenQualification,
  onChanged,
  notify,
}: {
  base: string;
  lead: Lead;
  profile: ResearchProfile | null;
  research: ResearchControls;
  isSales?: boolean;
  readOnly: boolean;
  readOnlyTip?: string;
  onOpenQualification: () => void;
  onChanged?: () => void;
  notify?: (text: string) => void;
}) {
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const citations = profile?.citations || [];
  const history = profile?.history || [];
  const listed = Object.entries(lead.list_data ?? {});
  const latest = lead.runs?.[0];
  const conflicts =
    latest && latest.id === lead.latest_run_id
      ? (latest.result.conflicts ?? []).filter(
          (item) =>
            !item.applied &&
            String(lead[item.field] ?? '').trim().toLowerCase() ===
              item.record_value.trim().toLowerCase(),
        )
      : [];
  const replacedByRun = (latest?.result.conflicts ?? []).filter((item) => item.applied);
  const researchedFirst = latest?.result.research;

  const move = profile?.website_move;
  const [dismissed, setDismissed] = useState('');
  const moveKey = JSON.stringify([base, lead.website, move?.website]);

  async function resolveMove(choice: 'use' | 'keep') {
    if (!move) return;
    setApplying(true);
    setError('');
    try {
      await api(base + '/website-move', {
        method: 'POST',
        body: json({ choice, website: move.website, revision: lead.revision }),
      });
      setDismissed(moveKey);
      notify?.(choice === 'use' ? 'Website saved. Run the check again.' : 'Kept the current website.');
      onChanged?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setApplying(false);
    }
  }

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
            canApply={!isSales}
            readOnly={readOnly}
            readOnlyTip={readOnlyTip}
          />
        ))
      : undefined;
  };

  return (
    <>
      {error && <Alert>{error}</Alert>}
      <section className="company-card">
        <div className="section-title">
          <h3>Company details</h3>
          <Users size={18} />
        </div>
        <dl className="company-facts">
          <dt>Website</dt>
          <CompanyFact
            lead={lead}
            fields={['website']}
            conflicts={move && dismissed !== moveKey && (
              <div className="fact-conflict">
                <p><span>The website moved to <strong>{move.website}</strong>. Use it?</span></p>
                {move.duplicate && (
                  <p className="fact-conflict-why">This website already belongs to {move.duplicate}.</p>
                )}
                {!isSales && (['use', 'keep'] as const).map(choice => (
                  <ActionWithTip key={choice} id={choice === 'use' ? 'company.use_moved_website' : 'company.keep_website'}>
                    <button
                      type="button"
                      className="button small secondary"
                      disabled={readOnly || applying || research.busy || research.running}
                      title={readOnly ? readOnlyTip : undefined}
                      onClick={() => void resolveMove(choice)}
                    >
                      {choice === 'use' ? 'Use it' : 'Keep the current one'}
                    </button>
                  </ActionWithTip>
                ))}
              </div>
            )}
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
          “Verified by research” was read on the company’s own website; Source evidence shows the
          sentence and the page. Research replaces an imported value and keeps the original under
          “Original imported value”; it never replaces one your team typed.
          {conflicts.length > 0 &&
            ' Where the website gives something else for a value your team typed, or gives a city or country without clear proof, both are shown until you choose.'}
        </p>
      </section>

      {latest && (() => {
        const matched = latest.result.criteria.filter((c) => c.outcome === 'MATCH').length;
        const missed = latest.result.criteria.filter((c) => c.outcome === 'NO_MATCH').length;
        const unknown = latest.result.criteria.filter((c) => c.outcome === 'UNKNOWN').length;
        const excluded = latest.result.exclusions.filter((c) => c.outcome === 'MATCH').length;
        return (
          <section className="company-card">
            <div className="section-title">
              <h3>Research summary</h3>
              <TipButton
                tip="See how the company matches each rule."
                type="button"
                className="text-button"
                data-readonly-allow="1"
                onClick={onOpenQualification}
              >
                Rule by rule
              </TipButton>
            </div>
            <p>{latest.result.summary}</p>
            <small className="muted">
              {lead.stale ? 'Previous result · ' : ''}
              {!isSales && `Training v${latest.training_version} · `}
              {date(latest.created_at)}
            </small>
            {(latest.result.criteria.length > 0 || excluded > 0) && (
              <div className="rule-tally">
                {latest.result.criteria.length > 0 && (
                  <Badge value="match">
                    {matched} of {latest.result.criteria.length} criteria met
                  </Badge>
                )}
                {missed > 0 && <Badge value="no_match">{missed} not met</Badge>}
                {unknown > 0 && <Badge value="unknown">{unknown} unable to verify</Badge>}
                {excluded > 0 && (
                  <Badge value="not_a_target">
                    {excluded} {excluded === 1 ? 'exclusion' : 'exclusions'} met
                  </Badge>
                )}
              </div>
            )}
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
                  {replacedByRun.map((item) => conflictNames[item.field]).join(', ')}. The imported{' '}
                  {replacedByRun.length === 1 ? 'value is' : 'values are'} kept in this lead’s
                  history.
                </span>
              </p>
            )}
            {!!latest.result.gaps.length && (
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
        );
      })()}
    </>
  );
}
