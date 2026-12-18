import type { ComponentProps, ReactNode } from 'react';
import {
  Building2,
  ArrowDownToLine,
  ArrowRight,
  Factory,
  Globe,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Search,
  Sparkles,
  Users,
} from 'lucide-react';
import { FLOW_READ_ONLY_TIP, flowActionHref } from '../shared/flow';
import { Menu, Path, RecordHeader } from './ui/index';
import { FlowLine } from './FlowLine';
import { stageProgressItems } from './theme';
import { ServiceFitCell } from './LeadFilters';
import { ContactLockedInfo } from './CompanyFacts';
import { useEffect, useState, type RefObject } from 'react';
import type { Brand } from '../shared/brands';
import type { CompanyDnaSummary, LeadDnaResponse } from '../shared/dna';
import type { Lead, Project, User } from '../shared/types';
import type { LeadSection, LeadTab } from './navigation';
import { api } from './api';
import { Alert, ExternalLink, Spinner } from './ui';
import { CheckCompany } from './CheckCompany';
import { CompanyDna } from './CompanyDna';
import { CompanyProfileFacts } from './CompanyTabsView';
import { CompanyWhatChanged } from './CompanyWhatChanged';
import {
  CompanyDetailsCard,
  ResearchSection,
  useResearchProfile,
  type ResearchControls,
} from './CompanyOverview';
import { BrandPanel } from './BrandPanel';
import { ContactPlan } from './ContactPlan';
import { IntakePanel } from './IntakePanel';
import { LeadSales } from './LeadSales';
import { ContactsCard, FitScore, type LeadHeader } from './LeadInsight';
import { isLeadLocked, lockMessageFor } from './GateLock';

/**
 * Profile tab: two-column company dossier.
 * Left: Company DNA with quoted answers, check panel, five structured DNA cards,
 * missing details / research report, and company details with provenance and conflicts.
 * Right: Sales hand-off panel (when handed off), Brand panel, Contact plan, Intake panel,
 * and researched Contacts card.
 */
export function CompanyProfile({
  project,
  base,
  lead,
  user,
  brands,
  ready,
  readOnly,
  readOnlyTip,
  refreshKey,
  research,
  checkPanelRef,
  brandPanelRef,
  onTraining,
  onTab,
  onJumpCheck,
  onEditWebsite,
  onLeadPatch,
  onChanged,
  onFocusReply,
  onFocusCall,
  notify,
}: {
  project: Project;
  base: string;
  lead: Lead;
  user: User;
  brands: Brand[];
  ready: boolean;
  readOnly: boolean;
  readOnlyTip: string;
  refreshKey: number;
  research: ResearchControls;
  checkPanelRef: RefObject<HTMLDivElement | null>;
  brandPanelRef: RefObject<HTMLDivElement | null>;
  onTraining: () => void;
  onTab: (tab: LeadTab, section?: LeadSection) => void;
  onJumpCheck: () => void;
  onEditWebsite?: () => void;
  onLeadPatch: (patch: Partial<Lead>) => void;
  onChanged: () => void;
  onFocusReply: (messageId: number) => void;
  onFocusCall: (callId: number) => void;
  notify: (text: string) => void;
}) {
  const isSales = user.role === 'sales';
  const { profile, error, erasing, erase } = useResearchProfile(
    base,
    lead,
    research.outcome,
    refreshKey,
    onChanged,
    notify,
  );
  const [dnaSummary, setDnaSummary] = useState<CompanyDnaSummary | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<LeadDnaResponse>(base + '/dna')
      .then((res) => {
        if (cancelled) return;
        if (res.facts) {
          setDnaSummary({
            ready: Boolean(res.ready),
            score: res.score ?? null,
            stale: Boolean(res.stale),
            facts: res.facts,
          });
        } else {
          setDnaSummary(null);
        }
      })
      .catch(() => {
        if (!cancelled) setDnaSummary(null);
      });
    return () => {
      cancelled = true;
    };
  }, [base, lead.revision, lead.updated_at, lead.stage, lead.latest_run_id, refreshKey]);

  return (
    <div className="company-profile">
      <div className="company-profile-main">
        {error && <Alert>{error}</Alert>}

        <CompanyDna
          key={base}
          onEditWebsite={onEditWebsite}
          onJumpCheck={onJumpCheck}
          base={base}
          lead={lead}
          user={user}
          readOnly={readOnly}
          readOnlyTip={readOnlyTip}
          refreshKey={refreshKey}
          notify={notify}
          onChanged={onChanged}
        />

        <div ref={checkPanelRef}>
          <CheckCompany
            projectId={project.id}
            base={base}
            lead={lead}
            user={user}
            ready={ready}
            onTraining={onTraining}
            notify={notify}
            onChanged={onChanged}
            onQualified={(updated) => {
              onLeadPatch(updated);
              onChanged();
              onTab('outreach', 'email');
            }}
          />
        </div>

        {dnaSummary ? (
          <CompanyProfileFacts
            dna={dnaSummary}
            lockedMessage={lockMessageFor(lead)}
            onOpenCheck={onJumpCheck}
            whatChangedCard={
              <CompanyWhatChanged
                base={base}
                lead={lead}
                user={user}
                ready={ready}
                readOnly={readOnly}
                readOnlyTip={readOnlyTip}
                refreshKey={refreshKey}
                qualifying={research.busy}
                fallbackFacts={dnaSummary.facts.what_changed}
                onRequalify={isSales ? undefined : research.onQualify}
                notify={notify}
              />
            }
          />
        ) : (
          <CompanyWhatChanged
            base={base}
            lead={lead}
            user={user}
            ready={ready}
            readOnly={readOnly}
            readOnlyTip={readOnlyTip}
            refreshKey={refreshKey}
            qualifying={research.busy}
            onRequalify={isSales ? undefined : research.onQualify}
            notify={notify}
          />
        )}

        {!isSales && (!!research.missing.length || !!research.outcome) && (
          <ResearchSection
            lead={lead}
            research={research}
            readOnly={readOnly}
            readOnlyTip={readOnlyTip}
          />
        )}

        <CompanyDetailsCard
          base={base}
          lead={lead}
          profile={profile}
          research={research}
          isSales={isSales}
          readOnly={readOnly}
          readOnlyTip={readOnlyTip}
          onOpenQualification={() => onTab('qualification', 'reasoning')}
          onChanged={onChanged}
          notify={notify}
        />
      </div>

      <aside className="company-profile-side" aria-label="Company details and contacts">
        {(lead.handoff || lead.has_handoff) && (
          <LeadSales
            refreshKey={refreshKey}
            projectId={project.id}
            lead={lead}
            user={user}
            brands={brands}
            notify={notify}
            onChanged={onChanged}
            onOpenReply={(messageId) => {
              onFocusReply(messageId);
              onTab('outreach', 'email');
            }}
            onOpenCall={(callId) => {
              onFocusCall(callId);
              onTab('outreach', 'calls');
            }}
          />
        )}

        <div ref={brandPanelRef}>
          <BrandPanel
            base={base}
            lead={lead}
            brands={brands}
            user={user}
            notify={notify}
            onSaved={(updated) => {
              onLeadPatch(updated);
              onChanged();
            }}
          />
        </div>

        <ContactPlan base={base} lead={lead} refresh={refreshKey} />

        <IntakePanel base={base} lead={lead} user={user} onChanged={onChanged} notify={notify} />

        <ContactsCard
          lead={lead}
          profile={profile}
          busy={erasing}
          onErase={(contact) =>
            void erase('/contacts/' + contact.id, contact.name + ' was erased from this lead.')
          }
          onEraseAll={() => void erase('/contacts', 'Researched contacts erased from this lead.')}
          base={isSales ? undefined : base}
          canErase={!isSales && !readOnly}
          onOpenCheck={onJumpCheck}
          onEnrolled={(message) => {
            notify(message);
            onChanged();
          }}
        />
      </aside>
    </div>
  );
}

/** Shared by all company tabs. Stage changes still go through LeadStatus. */
export function CompanyHeader({
  project,
  lead,
  missing,
  ready,
  busy,
  researching,
  next,
  onNext,
  nextBusy,
  readOnly,
  onEdit,
  onResearch,
  onQualify,
  onEmail,
  onGiveToSales,
  compact,
  canExport,
  canSchedule,
  stage,
  owner,
  brand,
  lane,
  children,
}: ComponentProps<typeof LeadHeader> & {
  canSchedule: boolean;
  stage: ReactNode;
  owner: ReactNode;
  brand: ReactNode;
  lane: ReactNode;
}) {
  const location = lead ? [lead.city, lead.country].filter(Boolean).join(', ') : '';
  const canResearch = !!lead && (missing > 0 || !!lead.website);
  const emailLocked = isLeadLocked(lead);
  const nextHref = lead && next?.action ? flowActionHref(next.action.id, project.id) : null;
  const showSecondaryGiveToSales = onGiveToSales && next?.action?.id !== 'give_to_sales';
  const schedule = next?.action?.id === 'schedule_call' && !readOnly;
  return (
    <>
      <RecordHeader
        icon={<Building2 size={21} />}
        object={'Company · ' + project.name}
        title={lead?.name || 'Loading company…'}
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
                { label: 'Stage', value: stage },
                { label: 'Owner', value: owner || lead.assigned_to_name || 'Unassigned' },
                { label: 'Brand', value: brand },
                {
                  label: 'Fit score',
                  value: (
                    <details className="company-fit-details">
                      <summary>
                        {lead.score ?? '—'}
                        {lead.score !== null && ' / 100'}
                        {lead.stale && ' · Out of date'}
                      </summary>
                      <FitScore lead={lead} />
                    </details>
                  ),
                },
                { label: 'Lane', value: lane },
                { label: 'Service', value: <ServiceFitCell lead={lead} /> },
              ]
            : []
        }
        actions={
          <>
            {canSchedule &&
              (schedule && nextHref ? (
                <a className="button primary" href={nextHref}>
                  <Phone size={15} /> Schedule call
                </a>
              ) : (
                <button
                  type="button"
                  className="button secondary"
                  disabled
                  title={
                    readOnly
                      ? FLOW_READ_ONLY_TIP
                      : emailLocked
                        ? lockMessageFor(lead)
                        : 'Available at the scheduling step in Sales.'
                  }
                >
                  Schedule call
                </button>
              ))}
            {onEmail && (
              <button
                type="button"
                className="button secondary"
                onClick={onEmail}
                disabled={!lead || emailLocked || readOnly}
                title={
                  emailLocked ? lockMessageFor(lead) : readOnly ? FLOW_READ_ONLY_TIP : undefined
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

            {lead && canExport && (
              <Menu
                label="More company actions"
                title={compact ? 'Company details & actions' : 'More company actions'}
              >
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
                <a
                  className="button secondary"
                  href={'/api/projects/' + lead.project_id + '/leads/export?lead=' + lead.id}
                  title="Download this lead's details, analysis and researched contacts as a CSV."
                >
                  <ArrowDownToLine size={15} />
                  Export
                </a>
                {children}
              </Menu>
            )}
          </>
        }
      />
      {lead && (
        <Path
          steps={stageProgressItems(lead.stage || lead.pipeline_status || 'NEW')}
          guidance={
            next && (
              <div className="company-guidance">
                <FlowLine guide={next} />
                {compact && next.step !== null && (
                  <details className="company-workflow">
                    <summary>Qualification workflow</summary>
                    <Path
                      label="Qualification workflow"
                      steps={[
                        'Find',
                        'Assign',
                        'Check',
                        'Brand',
                        'Contact',
                        'Handoff',
                        'Sales',
                      ].map((label, index) => ({
                        label,
                        stage: label,
                        state:
                          index + 1 === next.step
                            ? 'current'
                            : index + 1 < next.step!
                              ? 'done'
                              : 'upcoming',
                      }))}
                    />
                  </details>
                )}
                {next?.action && next.action.id !== 'schedule_call' ? (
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
              </div>
            )
          }
        />
      )}
    </>
  );
}
