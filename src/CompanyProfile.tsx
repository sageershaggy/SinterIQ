import { CompanyCheck } from './CompanyCheck';
import { CompanySendChecks } from './SendGate';
import { CompanyContactPanel } from './CompanyContact';
import { RelatedContacts } from './RelatedContacts';
import { useEffect, useState, type RefObject } from 'react';
import type { Brand } from '../shared/brands';
import type { CompanyDnaSummary, LeadDnaResponse } from '../shared/dna';
import type { Lead, Project, User } from '../shared/types';
import type { LeadSection, LeadTab } from './navigation';
import { api } from './api';
import { Alert } from './ui';
import { CheckCompany } from './CheckCompany';
import { ContactUnlock } from './GuidedDecision';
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
import { ContactsCard } from './LeadInsight';
import { lockMessageFor } from './GateLock';
import { NextAction } from './assistant/NextAction';

/**
 * Profile tab: company details, contact records and outreach tools.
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
  afterContact,
  onTraining,
  onTab,
  onJumpCheck,
  onEditDetails,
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
  afterContact?: React.ReactNode;
  brandPanelRef: RefObject<HTMLDivElement | null>;
  onTraining: () => void;
  onTab: (tab: LeadTab, section?: LeadSection) => void;
  onJumpCheck: () => void;
  onEditDetails?: () => void;
  onLeadPatch: (patch: Partial<Lead>) => void;
  onChanged: () => void;
  onFocusReply: (messageId: number) => void;
  onFocusCall: (callId: number) => void;
  notify: (text: string) => void;
}) {
  const isSales = user.role === 'sales';
  const writable = !isSales && !readOnly && !lead.archived_at && !project.archived_at;
  const { profile, loading, error, loadError, reload, erasing, erase } = useResearchProfile(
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

  function onQualified(updated: Lead) {
    onLeadPatch(updated);
    onChanged();
    onTab('outreach', 'email');
  }

  return (
    <div className="company-profile">
      <div className="company-profile-main" data-profile-section="contacts">
        {error && !(!profile && loadError) && <Alert>{error}</Alert>}

        <CompanyContactPanel
          lead={lead}
          history={profile?.history}
          websiteEmails={profile?.website_emails}
          onEdit={writable ? onEditDetails : undefined}
        />
        {afterContact}
        {!lead.archived_at && !project.archived_at && (
          <NextAction
            projectId={project.id}
            // A company handed to Sales is a Sales lead: its box leads with the Sales steps.
            record={{ type: lead.handoff || lead.has_handoff ? 'sales_lead' : 'company', id: lead.id }}
            refreshKey={refreshKey + lead.revision}
          />
        )}
        <ContactUnlock
          key={base + ':' + lead.latest_run_id}
          lead={lead}
          base={base}
          user={user}
          readOnly={!writable}
          onQualified={onQualified}
          notify={notify}
        />
        <RelatedContacts
          key={'contacts:' + base}
          contacts={profile?.contacts ?? []}
          locked={!!lead.contact_locked}
          loading={!profile && loading}
          loadError={!profile ? loadError : undefined}
          onRetry={reload}
          base={writable ? base : undefined}
          onSaved={(message) => {
            notify(message);
            onChanged();
          }}
        >
          <ContactsCard
            lead={lead}
            profile={profile}
            busy={erasing}
            onErase={(contact) =>
              void erase('/contacts/' + contact.id, contact.name + ' was erased from this lead.')
            }
            onEraseAll={() => void erase('/contacts', 'Researched contacts erased from this lead.')}
            base={writable ? base : undefined}
            canErase={writable}
            onOpenCheck={onJumpCheck}
            onEnrolled={(message) => {
              notify(message);
              onChanged();
            }}
          />
        </RelatedContacts>
        <div data-profile-section="dna">
          <CompanyDna
            project={project}
            key={'dna:' + base}
            onEditWebsite={onEditDetails}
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
        </div>
        <div ref={checkPanelRef} data-profile-section="check">
          <CompanyCheck
            key={base + '/' + lead.revision + '/' + lead.company_check?.dna_run_id}
            base={base}
            lead={lead}
            writable={writable}
            refresh={onChanged}
          />
          {writable && (
            <CompanySendChecks
              key={base}
              lead={lead}
              base={base}
              manager={user.role === 'admin'}
              market={!!project.market_countries?.length}
              refresh={onChanged}
            />
          )}
          <CheckCompany
            projectId={project.id}
            base={base}
            lead={lead}
            user={user}
            ready={ready}
            onTraining={onTraining}
            notify={notify}
            onChanged={onChanged}
            onQualified={onQualified}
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

      <aside data-profile-section="sales" className="company-profile-side" aria-label="Company details and contacts">
        {(lead.handoff || lead.has_handoff) && (
          <LeadSales
            refreshKey={refreshKey}
            projectId={project.id}
            archived={Boolean(project.archived_at)}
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
            disabled={readOnly || !!project.archived_at}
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
      </aside>
    </div>
  );
}
