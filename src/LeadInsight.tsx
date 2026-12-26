import { ContactSource } from './CompanyContact';
import { TipButton } from './ui/InfoTip';
import { type ComponentProps, useId, useState, type ReactNode } from 'react';
import {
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
import { stageLabel, defaultStage } from '../shared/stages';
import {
  qualifiedFloor,
  fitVerdict,
  nextStepBands,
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
import { useViewAs } from './ViewAs';
import {
  ActionWithTip,
  Badge,
  CameToUsChip,
  ContactedAgainBadge,
  ExternalLink,
  Spinner,
  Menu,
  MenuItem,
  RecordHeader,
  NextStep,
  StepList,
  StepItem,
} from './ui';
import { ContactCampaigns, ResearchedContactsPrompt } from './ContactCampaigns';
import { FlowLine } from './FlowLine';
import { LeadStatus } from './LeadStatus';
import { ServiceFitCell } from './LeadFilters';
import './LeadInsight.css';

/** One sentence for a title attribute wherever a fit score appears without room for more. */
const bandRange = (band: (typeof fitBands)[number]) =>
  band.min === 0 ? 'Below ' + (band.max + 1) : band.min + '–' + band.max;
export const fitBandsText =
  'Fit score bands: ' +
  fitBands.map((band) => bandRange(band) + ' ' + band.label.toLowerCase()).join(' · ') +
  '.';

/** The owner's words for a rule outcome. An exclusion that is met is what disqualifies. */
export function ruleOutcomeLabel(
  outcome: CriterionResult['outcome'],
  kind: 'criterion' | 'exclusion',
) {
  if (kind === 'exclusion' && outcome === 'MATCH') return 'Meets (excluded)';
  return ruleOutcomeLabels[outcome];
}

/** What each band means, with the current one marked. */
export function FitBands({
  score,
  inline,
  review,
}: {
  score: number | null;
  inline?: boolean;
  review?: boolean;
}) {
  const current = fitBandFor(review && score !== null ? nextStepBands.review : score);
  return (
    <ul
      className={'fit-bands' + (inline ? ' is-inline' : '')}
      aria-label="What the fit score means"
    >
      {fitBands.map((band) => (
        <li
          key={band.label}
          className={current?.label === band.label ? 'is-current' : ''}
          aria-current={current?.label === band.label ? 'true' : undefined}
        >
          <strong>
            {review && current === band && score !== null && (score < band.min || score > band.max)
              ? 'Check needs review'
              : bandRange(band)}
          </strong>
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
  const verdict = fitVerdict(lead.status, lead.score);
  const review = verdict === 'NEEDS_REVIEW';
  const band = lead.stale ? null : fitBandFor(lead.score);
  const scored = lead.score !== null;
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
          <strong className="lead-fit-empty">Not scored</strong>
        )}
      </div>
      <p className="lead-fit-band">
        {!scored
          ? 'Not scored yet'
          : lead.stale
            ? 'Out of date'
            : review
              ? 'Review with client'
              : verdict === 'DISQUALIFIED' || verdict === 'NOT_A_TARGET'
                ? 'Not a fit'
                : band?.label}
      </p>
      <div className="lead-fit-badges">
        {/* The earlier decision stays on show; the band line above already says out of date. */}
        <Badge value={lead.stale ? 'stale' : verdict}>
          {lead.stale ? label(lead.status) + ' · requalify' : label(verdict)}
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
          <FitBands
            review={review}
            score={
              lead.stale || verdict === 'DISQUALIFIED' || verdict === 'NOT_A_TARGET'
                ? null
                : lead.score
            }
          />
          <p>
            The score is the share of the project’s positive criteria this company meets, with a web
            source or your lead list behind each. A supported exclusion sets it to 0.
          </p>
          <p>
            Qualified starts at {qualifiedFloor}. Scores from 50 to 69 need client review. Scores
            below 50 mean Not a fit. Unverified evidence or a missing required criterion can send a
            check to review even at a high score.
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
const contactFieldLabels: Record<string, string> = {
  name: 'name',
  role: 'job title',
  buying_role: 'buying role',
  email: 'email',
  phone: 'phone',
  profile_url: 'profile link',
  linkedin_url: 'LinkedIn profile',
};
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
            <span className={'service-chip is-' + item.fit.toLowerCase()}>
              {fitLabels[item.fit]}
            </span>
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
 * status chip naming who has it), secondary tools, and the fit score. Archive and delete actions go in the overflow menu.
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
  onCheck,
  onOpenMail,
  nextBusy = false,
  readOnly = false,
  onEdit,
  onResearch,
  onQualify,
  onEmail,
  onGiveToSales,
  compact = false,
  canExport = true,
  loading = !lead,
  status,
  owner,
  brand,
  brandLabel,
  lane,
  brief,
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
  onCheck?: () => void;
  onOpenMail?: () => void;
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
  loading?: boolean;
  status: Pick<ComponentProps<typeof LeadStatus>, 'base' | 'userRole' | 'onSaved'>;
  owner: ReactNode;
  brand: ReactNode;
  brandLabel?: ReactNode;
  lane: ReactNode;
  brief?: ReactNode;
  children?: ReactNode;
}) {
  const { viewAs, readOnly: contextReadOnly, readOnlyTip } = useViewAs();
  const isReadOnly =
    readOnly || contextReadOnly || Boolean(project.archived_at || lead?.archived_at);
  const disabledReason = viewAs
    ? FLOW_READ_ONLY_TIP
    : project.archived_at
      ? 'This project is archived. Restore it first.'
      : lead?.archived_at
        ? 'This company is archived. Unarchive it first.'
        : contextReadOnly
          ? readOnlyTip
          : readOnly
            ? FLOW_READ_ONLY_TIP
            : undefined;
  const location = lead ? [lead.city, lead.country].filter(Boolean).join(', ') : '';
  const canResearch = !!lead && (missing > 0 || !!lead.website);
  const emailLocked = isLeadLocked(lead);
  const nextHref = lead && next?.action ? flowActionHref(next.action.id, project.id) : null;
  const showSecondaryGiveToSales = onGiveToSales && next?.action?.id !== 'give_to_sales';
  const stage = lead?.stage || lead?.pipeline_status || defaultStage;
  const qualified = !!lead && !emailLocked;
  const needsOwner =
    stage === 'QUALIFIED' &&
    lead?.assigned_to === null &&
    !lead.has_handoff &&
    lead.is_first_email !== false;
  const assignFirst = needsOwner && status.userRole !== 'sales';
  const firstEmail = lead?.emails?.some((message) => message.status === 'SENT');
  const remaining =
    Number(!qualified) + Number(!lead?.assigned_to) + Number(!lead?.brand_id) + Number(!firstEmail);
  const showReview = !compact || next?.action?.id !== 'qualify_or_not';
  return (
    <>
      <RecordHeader
        helpId="company"
        helpRole={status.userRole}
        object={'Company · ' + project.name}
        title={lead?.name || (loading ? 'Loading company…' : 'Company')}
        meta={
          <>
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
                <span className="header-brand">{brandLabel ?? brand}</span>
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
          </>
        }
        fields={
          lead
            ? [
                {
                  label: 'Stage',
                  value: (
                    <>
                      <Badge>{stageLabel(stage)}</Badge> <CameToUsChip lead={lead} />{' '}
                      {lead.potential_partner && <Badge>Potential partner</Badge>}
                      <ContactedAgainBadge lead={lead} />
                    </>
                  ),
                },
                ...(!next ? [{label: 'Owner', value: owner || lead.assigned_to_name || 'Unassigned'}] : []),
                { label: 'Lane', value: lane },
                ...(lead.handoff
                  ? [
                      {
                        label: 'Expected value',
                        value:
                          lead.handoff.expected_value != null
                            ? (lead.handoff.expected_currency || '') +
                              ' ' +
                              lead.handoff.expected_value.toLocaleString() +
                              '/mo'
                            : 'Not set',
                      },
                      { label: 'Close date', value: lead.handoff.expected_close_date || 'Not set' },
                    ]
                  : [
                      { label: 'Service', value: <ServiceFitCell lead={lead} /> },
                    ]),
              ]
            : []
        }
        actions={
          <>
            {lead && (
              <div className="score-overview">
                <details className="company-fit-details">
                  <summary aria-label={lead.score == null ? 'Not scored' : lead.score + ' / 100'}>
                    <span
                      className="score-ring"
                      style={{ '--score': (lead.score ?? 0) + '%' } as React.CSSProperties}
                    >
                      {lead.score ?? 'N/A'}
                    </span>
                  </summary>
                  <FitScore lead={lead} />
                </details>
                <div>
                  <strong>Fit score</strong>
                  {lead.stale && <small>Out of date</small>}
                  <ActionWithTip id="company.fit_detail">
                    <button
                      type="button"
                      className="text-button"
                      data-readonly-allow="1"
                      onClick={(event) => {
                        const detail = event.currentTarget
                          .closest('.ui-record')
                          ?.querySelector<HTMLDetailsElement>('.company-fit-details');
                        if (detail) {
                          detail.open = true;
                          detail.querySelector('summary')?.focus();
                        }
                      }}
                    >
                      See why
                    </button>
                  </ActionWithTip>
                </div>
              </div>
            )}
            {next?.action?.id === 'schedule_call' &&
              (!isReadOnly && !emailLocked && nextHref ? (
                <a className="button secondary" href={nextHref}>
                  <Phone size={15} /> Schedule call
                </a>
              ) : (
                <TipButton
                  tip="Choose a time for the company call."
                  type="button"
                  className="button secondary"
                  disabled
                  title={
                    isReadOnly
                      ? disabledReason
                      : emailLocked
                        ? lockMessageFor(lead)
                        : 'Available at the scheduling step in Sales.'
                  }
                >
                  Schedule call
                </TipButton>
              ))}
            {onEmail && (
              <ActionWithTip id="company.email">
                <button
                  type="button"
                  className="button secondary"
                  onClick={onEmail}
                  disabled={!lead || emailLocked || isReadOnly}
                  title={
                    emailLocked ? lockMessageFor(lead) : isReadOnly ? disabledReason : undefined
                  }
                  aria-label={'Create email for ' + (lead?.name || 'company')}
                >
                  <Mail size={16} />
                  Create email
                </button>
              </ActionWithTip>
            )}
            {lead &&
              status.userRole !== 'sales' &&
              (canExport || onResearch || onEdit || children) && (
                <Menu
                  label="More company actions"
                  title={compact ? 'Company details & actions' : 'More company actions'}
                >
                  {onResearch && (
                    <MenuItem tip="company.research_run">
                      <button
                        type="button"
                        className="button secondary"
                        disabled={!canResearch || isReadOnly || busy || researching}
                        onClick={onResearch}
                        title={
                          isReadOnly
                            ? disabledReason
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
                    </MenuItem>
                  )}
                  {onEdit && (
                    <MenuItem tip="company.edit">
                      <button
                        type="button"
                        className="button secondary"
                        disabled={!lead || isReadOnly || busy || researching}
                        title={isReadOnly ? disabledReason : undefined}
                        onClick={onEdit}
                      >
                        <Pencil size={15} />
                        Edit
                      </button>
                    </MenuItem>
                  )}
                  {canExport && (
                    <MenuItem tip="company.export">
                      <a
                        className="button secondary"
                        href={'/api/projects/' + lead.project_id + '/leads/export?lead=' + lead.id}
                        title="Download this lead's details, analysis and researched contacts as a CSV."
                      >
                        <ArrowDownToLine size={15} />
                        Export
                      </a>
                    </MenuItem>
                  )}
                  {children}
                </Menu>
              )}
          </>
        }
      >
        {lead && (
          <LeadStatus
            key={stage}
            {...status}
            lead={lead}
            readOnly={isReadOnly}
            disabledReason={disabledReason}
            tools={
              <>
                {onQualify && (
                  <ActionWithTip id="company.qualify">
                    <button
                      type="button"
                      className="button secondary"
                      disabled={!lead || isReadOnly || busy || researching}
                      onClick={onQualify}
                      title={
                        isReadOnly
                          ? disabledReason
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
                  </ActionWithTip>
                )}

                {brief}
              </>
            }
            guidance={
              next && (
                <>
                  <NextStep
                    description={next.title}
                    label={
                      <>
                        Next step
                        {lead.is_first_email &&
                          ['NEW', 'ASSIGNED', 'QUALIFIED'].includes(stage) &&
                          !firstEmail &&
                          ', ' + remaining + ' left before first email'}
                      </>
                    }
                    title={
                      assignFirst
                        ? 'Assign an owner'
                        : (next.action?.label ?? next.chip ?? next.title.split(': ').at(-1))
                    }
                    reason={
                      assignFirst
                        ? 'Nobody owns this company yet. Choose a person to follow up.'
                        : next.text
                    }
                    actions={
                      <>
                        {assignFirst && (
                          <ActionWithTip id="company.assign">
                            <button
                              type="button"
                              className="button primary"
                              disabled={isReadOnly || nextBusy || busy}
                              onClick={() =>
                                onNext?.(status.userRole === 'admin' ? 'assign' : 'take')
                              }
                            >
                              {status.userRole === 'admin' ? 'Assign' : 'Take it'}
                            </button>
                          </ActionWithTip>
                        )}
                        {showReview && next?.action ? (
                          nextHref && !isReadOnly && !emailLocked ? (
                            <ActionWithTip id="company.sales_next">
                              <a className="button primary" href={nextHref}>
                                {next.action.label}
                              </a>
                            </ActionWithTip>
                          ) : (
                            <TipButton
                              tip="Continue with the suggested next step for this company."
                              type="button"
                              className={'button ' + (assignFirst ? 'secondary' : 'primary')}
                              disabled={
                                !lead ||
                                isReadOnly ||
                                nextBusy ||
                                busy ||
                                researching ||
                                (!!nextHref && emailLocked)
                              }
                              title={isReadOnly ? disabledReason : undefined}
                              onClick={() => onNext?.(next.action!.id)}
                            >
                              {nextBusy ? <Spinner text="Working…" /> : next.action.label}
                            </TipButton>
                          )
                        ) : null}
                        {showSecondaryGiveToSales && onGiveToSales && (
                          <ActionWithTip id="company.give_to_sales">
                            <button
                              type="button"
                              className="button secondary"
                              onClick={onGiveToSales}
                              disabled={!lead || isReadOnly || busy || researching}
                              title={isReadOnly ? disabledReason : undefined}
                            >
                              <ArrowRight size={16} />
                              Give to Sales
                            </button>
                          </ActionWithTip>
                        )}
                      </>
                    }
                  >
                    <StepList>
                      <StepItem state={qualified ? 'done' : 'current'}>
                        <ActionWithTip id="company.check_status">
                          <button type="button" data-readonly-allow="1" onClick={onCheck}>
                            Qualified{' '}
                            <span>
                              {qualified
                                ? lead.score != null
                                  ? lead.score + ' / 100'
                                  : 'Yes'
                                : stage === 'NOT_A_FIT'
                                  ? 'Not a fit'
                                  : 'Not yet'}
                            </span>
                          </button>
                        </ActionWithTip>
                      </StepItem>
                      <StepItem state={lead.assigned_to ? 'done' : 'current'}>
                        Owner <span>{owner || lead.assigned_to_name || 'Not assigned'}</span>
                      </StepItem>
                      <StepItem state={lead.brand_id ? 'done' : undefined}>
                        Brand <span>{brand}</span>
                      </StepItem>
                      <StepItem state={firstEmail ? 'done' : undefined}>
                        <ActionWithTip id="company.email_status">
                          <button type="button" data-readonly-allow="1" onClick={onOpenMail}>
                            First email{' '}
                            <span>
                              {firstEmail
                                ? 'Sent'
                                : lead.is_first_email === false
                                  ? 'Check history'
                                  : 'Not sent'}
                            </span>
                          </button>
                        </ActionWithTip>
                      </StepItem>
                    </StepList>
                  </NextStep>
                  {assignFirst && (
                    <p className="muted">
                      {next.text}
                      {next.chip && ' · ' + next.chip}
                    </p>
                  )}
                  {compact && <FlowLine guide={next} compact />}
                </>
              )
            }
          />
        )}
      </RecordHeader>
    </>
  );
}

/** Opens the email or phone app, once the company may be contacted. Until then it is only text. */
const ContactLink = ({ href, children }: { href?: string; children: ReactNode }) =>
  href ? <a href={href}>{children}</a> : <span>{children}</span>;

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
  const emailLocked = isLeadLocked(lead);
  return (
    <section className="company-card contacts-card" aria-labelledby="lead-contacts-title">
      <div className="section-title">
        <div>
          <h3 id="lead-contacts-title">People at this company</h3>
          <p className="muted">
            {soughtText.length
              ? 'The training asks for: ' + soughtText.join(', ') + '.'
              : 'Check each person’s source before contacting them.'}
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
            {lead.contact_name && <ContactSource history={profile?.history} field="contact_name" />}
            <small>{lead.contact_role || 'Role not recorded'}</small>
            {lead.contact_role && <ContactSource history={profile?.history} field="contact_role" />}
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
                  <ContactLink href={emailLocked ? undefined : 'mailto:' + lead.contact_email}>
                    <Mail size={13} />
                    {lead.contact_email}
                  </ContactLink>
                )}
                {lead.contact_email && <ContactSource history={profile?.history} field="contact_email" />}
                {lead.contact_phone && (
                  <ContactLink href={emailLocked ? undefined : 'tel:' + lead.contact_phone.replace(/[^\d+]/g, '')}>
                    <Phone size={13} />
                    {lead.contact_phone}
                  </ContactLink>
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
                      <ContactLink href={emailLocked ? undefined : 'mailto:' + contact.email}>
                        <Mail size={13} />
                        {contact.email}
                      </ContactLink>
                    )}
                    {contact.phone && (
                      <ContactLink href={emailLocked ? undefined : 'tel:' + contact.phone.replace(/[^\d+]/g, '')}>
                        <Phone size={13} />
                        {contact.phone}
                      </ContactLink>
                    )}
                  </>
                )}
              </div>
              {contact.evidence && (
                <details className="contact-source">
                  <summary>Where this came from</summary>
                  {contact.field_sources && (
                    <p>
                      Website evidence applies to{' '}
                      {Object.entries(contact.field_sources)
                        .filter(([, source]) => source === 'website')
                        .map(([field]) => contactFieldLabels[field] ?? field.replaceAll('_', ' '))
                        .join(', ') || 'no fields'}
                      .
                    </p>
                  )}
                  <blockquote>“{contact.evidence}”</blockquote>
                  <ExternalLink url={contact.source_url}>
                    {safePath(contact.source_url)}
                  </ExternalLink>
                </details>
              )}
              {canErase && (
                <ActionWithTip id="company.contact_erase">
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
                </ActionWithTip>
              )}
              {base && (
                <ContactCampaigns
                  contacts={contacts}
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
        <ActionWithTip id="company.contact_erase">
          <button
            type="button"
            className="text-button contacts-erase-all"
            disabled={busy}
            onClick={onEraseAll}
          >
            Erase all {contacts.length} contacts
          </button>
        </ActionWithTip>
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
                <TipButton tip="Inspect this activity in the company history." type="button" className="lead-activity-open" onClick={event.onOpen}>
                  {event.title}
                  <ArrowUpRight size={12} />
                </TipButton>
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
