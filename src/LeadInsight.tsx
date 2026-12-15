import { useEffect, useRef, useId, useState, type ReactNode } from 'react';
import {
  Building2,
  Check,
  ChevronDown,
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  Factory,
  Globe,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Search,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import {
  FLOW_READ_ONLY_TIP,
  flowActionHref,
  type FlowAction,
  type FlowGuide,
} from '../shared/flow';
import { defaultQualifyThreshold } from '../shared/qualify';
import { stageLabel, defaultStage, type Stage } from '../shared/stages';
import {
  qualifiedFloor,
  type CriterionResult,
  type Evidence,
  type Lead,
  type Project,
  type Run,
} from '../shared/types';
import {
  fitBandFor,
  fitBands,
  roleCategoryLabels,
  ruleOutcomeLabels,
  type LeadContact,
  type ResearchProfile,
} from '../shared/research';
import { label, safeHref } from './api';
import { ContactLockedInfo } from './CompanyFacts';
import { isLeadLocked, lockMessageFor } from './GateLock';
import { Badge, ExternalLink, Spinner } from './ui';
import { ContactCampaigns, ResearchedContactsPrompt } from './ContactCampaigns';
import { stageProgressItems } from './theme';
import './LeadInsight.css';

/** One sentence for a title attribute wherever a fit score appears without room for more. */
const bandRange = (band: (typeof fitBands)[number]) =>
  band.min === 0 ? 'Below ' + (band.max + 1) : band.min + '–' + band.max;
export const fitBandsText =
  'Fit score bands: ' +
  fitBands.map((band) => bandRange(band) + ' ' + band.label.toLowerCase()).join(' · ') +
  '.';

/** The owner's words for a rule outcome. An exclusion that is met is what disqualifies. */
export function ruleOutcomeLabel(outcome: CriterionResult['outcome'], kind: 'criterion' | 'exclusion') {
  if (kind === 'exclusion' && outcome === 'MATCH') return 'Meets (excluded)';
  return ruleOutcomeLabels[outcome];
}

/** What each band means, with the current one marked. */
export function FitBands({ score, inline }: { score: number | null; inline?: boolean }) {
  const current = fitBandFor(score);
  return (
    <ul className={'fit-bands' + (inline ? ' is-inline' : '')} aria-label="What the fit score means">
      {fitBands.map((band) => (
        <li
          key={band.label}
          className={current?.label === band.label ? 'is-current' : ''}
          aria-current={current?.label === band.label ? 'true' : undefined}
        >
          <strong>{bandRange(band)}</strong>
          <span>{band.label}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The fit score, large, with its band and the decision next to it. A result from older training
 * or an older version of the record is shown as out of date rather than as a live score.
 *
 * Its classes are `lead-fit-*`, not `fit-score`: the lead list's score cell owns `.fit-score`
 * (a 58px column), and sharing the name squeezed this panel to that width.
 */
export function FitScore({ lead }: { lead: Lead }) {
  const [open, setOpen] = useState(false);
  const legendId = useId();
  const threshold = lead.qualify_threshold ?? defaultQualifyThreshold;
  const band = lead.stale ? null : fitBandFor(lead.score);
  const scored = lead.score !== null;
  const inReviewBand =
    !lead.stale && lead.score !== null && lead.score >= qualifiedFloor && lead.score < threshold;
  return (
    <section className={'lead-fit' + (lead.stale ? ' is-stale' : '')} aria-label="Fit score">
      <small className="lead-fit-label">FIT SCORE</small>
      <div className="lead-fit-value">
        {scored ? (
          <>
            <strong>{lead.score}</strong>
            <span>/100</span>
          </>
        ) : (
          <strong className="lead-fit-empty">—</strong>
        )}
      </div>
      <p className="lead-fit-band">
        {!scored
          ? 'Not scored yet'
          : lead.stale
            ? 'Out of date'
            : inReviewBand
              ? 'Score to review'
              : band?.label}
      </p>
      <div className="lead-fit-badges">
        {/* The earlier decision stays on show; the band line above already says out of date. */}
        <Badge value={lead.stale ? 'stale' : lead.status}>
          {lead.stale ? label(lead.status) + ' · requalify' : label(lead.status)}
        </Badge>
        {lead.reviewed && <Badge value="ready">Human reviewed</Badge>}
        {lead.result_changed_after_retraining && (
          <Badge value="stale">Result changed after retraining</Badge>
        )}
      </div>
      <button
        type="button"
        className="text-button lead-fit-help"
        aria-expanded={open}
        aria-controls={legendId}
        onClick={() => setOpen((value) => !value)}
      >
        What does the score mean?
      </button>
      {open && (
        <div className="lead-fit-legend" id={legendId}>
          <FitBands score={lead.stale ? null : lead.score} />
          <p>
            The score is the share of the project’s positive criteria this company meets, with a web
            source or your lead list behind each. A supported exclusion sets it to 0.
          </p>
          <p>
            Qualifying score: {threshold} or more is suggested as qualified
            {threshold > qualifiedFloor
              ? ` (${qualifiedFloor}–${threshold - 1} is Score to review)`
              : ''}
            . Status: {qualifiedFloor}–100 Qualified, 0–{qualifiedFloor - 1} Not a fit. The bands
            above are the outreach step. The AI suggests research when research or verification is blocked,
            such as a website that cannot be read.
          </p>
        </div>
      )}
    </section>
  );
}

/**
 * Cited evidence ids, each opening the page it came from. The lead record has no page, and the
 * team's own list data says so in words, so nobody mistakes it for something read on the web.
 */
export function SourceLinks({ ids, evidence }: { ids: string[]; evidence: Evidence[] }) {
  if (!ids.length) return null;
  return (
    <div className="evidence-tags">
      {ids.map((id) => {
        const item = evidence.find((entry) => entry.id === id);
        if (item?.kind === 'provided_list')
          return (
            <span key={id} className="is-list" title="Provided by you, not checked on the web">
              Your lead list
            </span>
          );
        const href = item?.url ? safeHref(item.url) : '';
        return href ? (
          <a key={id} href={href} target="_blank" rel="noreferrer" title={item?.title}>
            {id}
            <ArrowUpRight size={9} />
          </a>
        ) : (
          <span key={id} title={item?.title}>
            {id}
          </span>
        );
      })}
    </div>
  );
}

/**
 * What a run found beyond the rules: why it needs review, and the opportunity the evidence shows
 * for the project's offering. A run saved before blockers existed says so instead of guessing.
 */
export function RunFindings({ run }: { run: Run }) {
  const { decision, blockers, opportunity } = run.result;
  return (
    <>
      {decision === 'NEEDS_REVIEW' && (
        <section className="gaps-box run-blockers">
          <h3>Why it needs review</h3>
          {blockers?.length ? (
            <ul>
              {blockers.map((blocker) => (
                <li key={blocker}>{blocker}</li>
              ))}
            </ul>
          ) : (
            <p>
              This result was saved before review was limited to research or verification problems.
              Run qualification again to apply the current rules.
            </p>
          )}
        </section>
      )}
      {opportunity?.summary && (
        <section className="run-opportunity">
          <h3>Opportunity</h3>
          <p>{opportunity.summary}</p>
          <SourceLinks ids={opportunity.source_ids} evidence={run.evidence} />
        </section>
      )}
      <ServiceFitList run={run} />
    </>
  );
}

const fitLabels = { GOOD: 'Good fit', POSSIBLE: 'Possible fit', NONE: 'No need shown' } as const;
/**
 * How the lead fits each service the training names: the level, one line on why and the pages
 * that show it, good fits first. Nothing shows for a training without categories or a run saved
 * before they existed.
 */
export function ServiceFitList({ run }: { run: Run }) {
  const fits = run.result.service_fit;
  if (!fits?.length) return null;
  const order = { GOOD: 0, POSSIBLE: 1, NONE: 2 } as const;
  const sorted = [...fits].sort((a, b) => order[a.fit] - order[b.fit]);
  return (
    <section className="run-service-fit">
      <h3>Service fit</h3>
      <ul>
        {sorted.map((item) => (
          <li key={item.category} className={'is-' + item.fit.toLowerCase()}>
            <span className={'service-chip is-' + item.fit.toLowerCase()}>{fitLabels[item.fit]}</span>
            <div>
              <strong>{item.category}</strong>
              {item.reason && <p>{item.reason}</p>}
              <SourceLinks ids={item.source_ids} evidence={run.evidence} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The lead page header: who the company is, the one next action for the viewer's role (or a
 * status chip naming who has it), secondary tools, and the fit score. The status control and
 * anything else another screen adds goes in `children`.
 */
export function LeadHeader({
  project,
  lead,
  missing,
  ready,
  busy,
  researching,
  next,
  onNext,
  nextBusy = false,
  readOnly = false,
  onEdit,
  onResearch,
  onQualify,
  onEmail,
  onGiveToSales,
  compact = false,
  canExport = true,
  children,
}: {
  project: Project;
  lead: Lead | null;
  /** Blank fields a research pass would try to fill. */
  missing: number;
  ready: boolean;
  busy: boolean;
  researching: boolean;
  /** Current step and single next action (or status chip) from `flowGuide`. */
  next?: FlowGuide | null;
  /** Handles non-Sales next actions; Sales-owned actions link via `flowActionHref`. */
  onNext?: (action: FlowAction) => void;
  nextBusy?: boolean;
  /** True while "View as" is active (task 1.12): disables the primary action with a tooltip. */
  readOnly?: boolean;
  onEdit?: () => void;
  onResearch?: () => void;
  onQualify?: () => void;
  onEmail?: () => void;
  onGiveToSales?: () => void;
  compact?: boolean;
  canExport?: boolean;
  children?: ReactNode;
}) {
  const path = useRef<HTMLOListElement>(null);
  const [expanded, setExpanded] = useState(false);
  const showSummary = compact && !!lead && (!next?.action || next.action.id === 'qualify_or_not');
  const step = next?.step;
  useEffect(() => {
    const bar = path.current;
    const current = bar?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!bar || !current) return;
    const center = () => {
      bar.scrollLeft = current.offsetLeft - (bar.clientWidth - current.offsetWidth) / 2;
    };
    center();
    const observer = new ResizeObserver(center);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [lead?.id, lead?.stage, step, compact]);
  const location = lead ? [lead.city, lead.country].filter(Boolean).join(', ') : '';
  const canResearch = !!lead && (missing > 0 || !!lead.website);
  const emailLocked = isLeadLocked(lead);
  const nextHref = lead && next?.action ? flowActionHref(next.action.id, project.id) : null;
  const showSecondaryGiveToSales = Boolean(
    onGiveToSales && next?.action?.id !== 'give_to_sales',
  );
  const showActions = Boolean(
    next?.action ||
      next?.chip ||
      onEmail ||
      showSecondaryGiveToSales ||
      onQualify ||
      onResearch ||
      onEdit ||
      (lead && canExport),
  );
  return (
    // The header is the container its layout answers to, so the score panel sits beside the
    // company at any width that leaves room for it, whatever the sidebar is doing.
    <header className={'lead-header' + (showSummary ? ' lead-review' : '')}>
      {showSummary && (
        <div className="review-record">
          <Building2 className="review-symbol" size={40} aria-hidden="true" />
          <div>
            <h1>{lead.name}</h1>
            <div className="review-facts">
              <strong>{stageLabel(lead.stage || defaultStage)}</strong>
              {lead.assigned_to_name && <span>{lead.assigned_to_name}</span>}
              {location && <span>{location}</span>}
              {lead.industry && <span>{lead.industry}</span>}
            </div>
          </div>
          <button type="button" className="button secondary small" aria-expanded={expanded}
            data-readonly-allow="1" aria-controls="review-tools" onClick={() => setExpanded(!expanded)}>
            Company details &amp; actions <ChevronDown size={15} />
          </button>
        </div>
      )}
      <div id="review-tools" className={'lead-header-inner' + (lead ? '' : ' is-loading')} hidden={showSummary && !expanded}>
        <div className="lead-header-main">
          <span className="eyebrow">COMPANY · {project.name.toUpperCase()}</span>
          {!showSummary && <h1>{lead?.name || 'Loading company…'}</h1>}
          {lead && (
            <div className="lead-header-meta">
              <span className="lead-header-fact">
                <Globe size={13} aria-hidden="true" />
                <ExternalLink url={lead.website} />
              </span>
              <span className="lead-header-fact">
                <MapPin size={13} aria-hidden="true" />
                {location || 'Location unknown'}
              </span>
              <span className="lead-header-fact">
                <Factory size={13} aria-hidden="true" />
                {lead.industry || 'Industry unknown'}
              </span>
              {lead.employee_count && (
                <span className="lead-header-fact">
                  <Users size={13} aria-hidden="true" />
                  {lead.employee_count} employees
                </span>
              )}
            </div>
          )}
          {lead?.contact_locked && (
            <div className="lead-header-locked">
              {lead.contact_name && (
                <strong className="lead-header-contact-name">
                  {lead.contact_name}
                  {lead.contact_role ? ' · ' + lead.contact_role : ''}
                </strong>
              )}
              <ContactLockedInfo
                hasEmail={lead.has_contact_email}
                hasPhone={lead.has_contact_phone}
              />
            </div>
          )}
          {lead && children && (
            // The lead status, the calling assignment (its chip names who calls) and archiving:
            // one row of controls that share a height, so their text sits on one line.
            <div className="lead-header-controls">{children}</div>
          )}
          {showActions && (
            <div className="lead-header-actions">
              {next?.action && !showSummary ? (
                nextHref && !readOnly ? (
                  <a className="button primary" href={nextHref}>
                    {next.action.label}
                  </a>
                ) : (
                  <button
                    type="button"
                    className="button primary"
                    disabled={!lead || readOnly || nextBusy || busy || researching}
                    title={readOnly ? FLOW_READ_ONLY_TIP : undefined}
                    onClick={() => onNext?.(next.action!.id)}
                  >
                    {nextBusy ? <Spinner text="Working…" /> : next.action.label}
                  </button>
                )
              ) : next?.chip ? (
                <span className="flow-status-chip" role="status">
                  {next.chip}
                </span>
              ) : null}
              {showSecondaryGiveToSales && onGiveToSales && (
                <button
                  type="button"
                  className="button secondary"
                  onClick={onGiveToSales}
                  disabled={!lead || readOnly || busy || researching}
                  title={readOnly ? FLOW_READ_ONLY_TIP : undefined}
                >
                  <ArrowRight size={16} />
                  Give to Sales
                </button>
              )}
              {onEmail && (
                <button
                  type="button"
                  className="button secondary"
                  onClick={onEmail}
                  disabled={!lead || emailLocked || readOnly}
                  title={
                    emailLocked
                      ? lockMessageFor(lead)
                      : readOnly
                        ? FLOW_READ_ONLY_TIP
                        : undefined
                  }
                  aria-label={'Create email for ' + (lead?.name || 'company')}
                >
                  <Mail size={16} />
                  Create email
                </button>
              )}
              {onQualify && (
                <button
                  type="button"
                  className="button secondary"
                  disabled={!lead || readOnly || busy || researching}
                  onClick={onQualify}
                  title={
                    readOnly
                      ? FLOW_READ_ONLY_TIP
                      : ready
                        ? 'Researches any blank details first, then checks every approved rule.'
                        : 'Publish the project training before qualifying.'
                  }
                >
                  {busy ? (
                    <Spinner text="Qualifying…" />
                  ) : (
                    <>
                      <Sparkles size={16} />
                      {!ready
                        ? 'Open training'
                        : lead?.latest_run_id
                          ? 'Run AI qualification again'
                          : 'Run AI qualification'}
                    </>
                  )}
                </button>
              )}
              {onResearch && (
                <button
                  type="button"
                  className="button secondary"
                  disabled={!canResearch || readOnly || busy || researching}
                  onClick={onResearch}
                  title={
                    readOnly
                      ? FLOW_READ_ONLY_TIP
                      : 'Reads the company’s own website and fills only what a page proves.'
                  }
                >
                  {researching ? (
                    <Spinner text="Reading pages…" />
                  ) : (
                    <>
                      <Search size={16} />
                      Research missing details
                      {missing > 0 && <span className="lead-header-count">{missing}</span>}
                    </>
                  )}
                </button>
              )}
              {onEdit && (
                <button
                  type="button"
                  className="button secondary"
                  disabled={!lead || readOnly || busy || researching}
                  title={readOnly ? FLOW_READ_ONLY_TIP : undefined}
                  onClick={onEdit}
                >
                  <Pencil size={15} />
                  Edit
                </button>
              )}
              {/*
                This lead on its own, in the columns the list's export uses — the company, the
                qualification and its reasoning, and everyone research found, so one lead can be
                handed on without exporting the list around it.
              */}
              {lead && canExport && (
                <a
                  className="button secondary"
                  href={'/api/projects/' + lead.project_id + '/leads/export?lead=' + lead.id}
                  title="Download this lead's details, analysis and researched contacts as a CSV."
                >
                  <ArrowDownToLine size={15} />
                  Export
                </a>
              )}
            </div>
          )}
        </div>
        {lead && <FitScore lead={lead} />}
      </div>
      {lead && (() => {
        const currentStage: Stage = lead.stage || lead.pipeline_status || defaultStage;
        const workflow = compact && step != null;
        const steps = workflow
          ? ['Find', 'Assign', 'Check', 'Brand', 'Contact', 'Handoff', 'Sales'].map((label, i) => ({
              stage: label,
              label,
              state: i + 1 < step ? 'done' : i + 1 === step ? 'current' : 'upcoming',
            }))
          : stageProgressItems(currentStage);
        return (
          <ol ref={path} className="lead-stage-bar" aria-label={workflow ? 'Qualification workflow' : 'Company stage'}>
            {steps.map((item) => (
              <li
                key={item.stage}
                className={
                  'lead-stage-step' +
                  (item.state === 'done'
                    ? ' is-done'
                    : item.state === 'current'
                      ? ' is-current'
                      : item.state === 'current-bad'
                        ? ' is-current-lost'
                        : item.state === 'current-warn'
                          ? ' is-current-later'
                          : '')
                }
                aria-current={item.state !== 'done' && item.state !== 'upcoming' ? 'step' : undefined}
              >
                {item.state === 'done' && <Check size={16} strokeWidth={3} aria-label="Completed" />}
                {item.label}
              </li>
            ))}
          </ol>
        );
      })()}
    </header>
  );
}

/**
 * The people the company's own website names. Each can be erased, and each shows the sentence
 * it came from; the roles the training asks for come first.
 */
export function ContactsCard({
  lead,
  profile,
  busy,
  onErase,
  onEraseAll,
  base,
  onEnrolled,
  onOpenCheck,
  canErase = true,
}: {
  lead: Lead;
  profile: ResearchProfile | null;
  busy: boolean;
  onErase: (contact: LeadContact) => void;
  onEraseAll: () => void;
  /** The lead's API path; with it, each person can be added to a campaign. */
  base?: string;
  onEnrolled?: (message: string) => void;
  onOpenCheck?: () => void;
  canErase?: boolean;
}) {
  const contacts = profile?.contacts || [];
  const sought = profile?.roles_sought;
  const soughtText = sought
    ? [
        ...sought.phrases,
        ...sought.categories
          .filter((category) => !sought.phrases.some((phrase) => phrase.includes(category.slice(0, 6))))
          .map((category) => roleCategoryLabels[category].toLowerCase()),
      ]
    : [];
  return (
    <section className="company-card contacts-card" aria-labelledby="lead-contacts-title">
      <div className="section-title">
        <div>
          <h3 id="lead-contacts-title">People at this company</h3>
          <p className="muted">
            {soughtText.length
              ? 'The training asks for: ' + soughtText.join(', ') + '.'
              : 'Found on the company’s own website, each with the sentence that names them.'}
          </p>
        </div>
        <Users size={18} />
      </div>
      {(lead.contact_name ||
        lead.contact_email ||
        lead.contact_phone ||
        lead.has_contact_email ||
        lead.has_contact_phone) && (
        <div className="contact-row is-primary">
          <div className="contact-main">
            <strong>{lead.contact_name || 'Primary contact'}</strong>
            <small>{lead.contact_role || 'Role not recorded'}</small>
            <span className="contact-tag">On the record</span>
          </div>
          <div className="contact-channels">
            {lead.contact_locked ? (
              <ContactLockedInfo
                hasEmail={lead.has_contact_email}
                hasPhone={lead.has_contact_phone}
              />
            ) : (
              <>
                {lead.contact_email && (
                  <a href={'mailto:' + lead.contact_email}>
                    <Mail size={13} />
                    {lead.contact_email}
                  </a>
                )}
                {lead.contact_phone && (
                  <a href={'tel:' + lead.contact_phone.replace(/[^\d+]/g, '')}>
                    <Phone size={13} />
                    {lead.contact_phone}
                  </a>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {!profile ? (
        <Spinner text="Loading people…" />
      ) : contacts.length ? (
        <>
          {base && !lead.archived_at && (
            <ResearchedContactsPrompt lead={lead} contacts={contacts} />
          )}
          <ul className="contact-list">
          {contacts.map((contact) => (
            <li className="contact-row" key={contact.id}>
              <div className="contact-main">
                <strong>{contact.name}</strong>
                <small>{contact.role || 'Role not published'}</small>
                <span className={'contact-tag role-' + contact.role_category}>
                  {roleCategoryLabels[contact.role_category]}
                </span>
                {contact.relevant && (
                  <span className="contact-tag is-relevant">Matches a role the training asks for</span>
                )}
              </div>
              <div className="contact-channels">
                {contact.locked || lead.contact_locked ? (
                  <ContactLockedInfo hasEmail={contact.has_email} hasPhone={contact.has_phone} />
                ) : (
                  <>
                    {contact.email && (
                      <a href={'mailto:' + contact.email}>
                        <Mail size={13} />
                        {contact.email}
                      </a>
                    )}
                    {contact.phone && (
                      <a href={'tel:' + contact.phone.replace(/[^\d+]/g, '')}>
                        <Phone size={13} />
                        {contact.phone}
                      </a>
                    )}
                  </>
                )}
              </div>
              {contact.evidence && (
                <details className="contact-source">
                  <summary>Where this came from</summary>
                  <blockquote>“{contact.evidence}”</blockquote>
                  <ExternalLink url={contact.source_url}>
                    {safePath(contact.source_url)}
                  </ExternalLink>
                </details>
              )}
              {canErase && (
                <button
                  type="button"
                  className="icon-button"
                  disabled={busy}
                  onClick={() => onErase(contact)}
                  title="Erase this person from the lead"
                  aria-label={'Erase ' + contact.name + ' from this lead'}
                >
                  <Trash2 size={15} />
                </button>
              )}
              {base && (
                <ContactCampaigns
                  base={base}
                  lead={lead}
                  contact={contact}
                  disabled={busy}
                  onEnrolled={onEnrolled}
                  onOpenCheck={onOpenCheck}
                />
              )}
            </li>
          ))}
        </ul>
        </>
      ) : (
        <p className="muted contacts-empty">
          {lead.website
            ? 'No one has been found on the company website yet. Research reads the contact, team and about pages.'
            : 'Research looks for people once a website is verified for this company.'}
        </p>
      )}
      {canErase && contacts.length > 1 && (
        <button type="button" className="text-button contacts-erase-all" disabled={busy} onClick={onEraseAll}>
          Erase all {contacts.length} researched contacts
        </button>
      )}
    </section>
  );
}
function safePath(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, '') + (parsed.pathname === '/' ? '' : parsed.pathname);
  } catch {
    return url;
  }
}

export interface LogEvent {
  key: string;
  when: string;
  title: string;
  detail: string;
  who?: string;
  icon: ReactNode;
  onOpen?: () => void;
}
/** "12 min ago" reads faster than a date when most of the work happened today. */
function relativeTime(value: string) {
  const minutes = Math.round((Date.now() - new Date(value).getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + ' min ago';
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours + ' h ago';
  const days = Math.round(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return days + ' days ago';
  return new Date(value).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}
/** The lead's activity as one line per event, the same shape as the project overview's log. */
export function ActivityLog({ events }: { events: LogEvent[] }) {
  return (
    <div className="activity-list is-compact lead-activity">
      {events.map((event) => (
        <div className="activity-item" key={event.key}>
          <span className="activity-icon">{event.icon}</span>
          <div className="activity-text">
            <strong>
              {event.onOpen ? (
                <button type="button" className="lead-activity-open" onClick={event.onOpen}>
                  {event.title}
                  <ArrowUpRight size={12} />
                </button>
              ) : (
                event.title
              )}
            </strong>
            {event.detail && <p title={event.detail}>{event.detail}</p>}
          </div>
          <small className="activity-meta" title={new Date(event.when).toLocaleString()}>
            {event.who && <span>{event.who}</span>}
            <span>{relativeTime(event.when)}</span>
          </small>
        </div>
      ))}
    </div>
  );
}
