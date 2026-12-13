import { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import type { Brand } from '../shared/brands';
import type { Stage } from '../shared/stages';
import type { Lead, Project, User } from '../shared/types';
import type { LeadSection, LeadTab } from './navigation';
import type { HandoffOrigin } from './GiveToSales';
import { label } from './api';
import { Alert, Badge } from './ui';
import { CompanyOutreachView, type OutreachSectionId } from './CompanyTabsView';
import { LeadAiCostLine } from './LeadAiCostLine';
import { ContactLockedCard } from './CheckCompany';
import { EmailComposer } from './EmailComposer';
import { CompanyVideo } from './CompanyVideo';
import { EmailHistory } from './EmailHistory';
import { CompanyWhatsApp } from './CompanyWhatsApp';
import { IncomingReplies } from './IncomingReplies';
import { OutreachOutcomeForm } from './Funnels';
import { LeadCalls } from './LeadCalls';
import { GateLock, isLeadLocked, lockMessageFor } from './GateLock';

function toOutreachSection(section: LeadSection | undefined, isSales: boolean): OutreachSectionId {
  if (section === 'calls') return 'calls';
  if (section === 'sequences' && !isSales) return 'sequences';
  return 'email';
}

/**
 * Outreach tab: combines Email, Sequences, and Calls into one stacked workspace with an in-tab
 * jump menu. Sales sees Replies and Calls only (no composer, no outcome form, no Sequences).
 */
export function CompanyOutreach({
  project,
  base,
  lead,
  user,
  brands,
  ready,
  readOnly,
  readOnlyTip,
  refresh,
  section,
  composeReady,
  focusReplyId,
  focusCallId,
  canGive,
  onTab,
  onJumpCheck,
  onJumpBrand,
  onEnroll,
  onGiveToSales,
  onLeadPatch,
  onChanged,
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
  refresh: number;
  section?: LeadSection;
  composeReady: boolean;
  focusReplyId: number | null;
  focusCallId: number | null;
  canGive: boolean;
  onTab: (tab: LeadTab, section?: LeadSection) => void;
  onJumpCheck: () => void;
  onJumpBrand: () => void;
  onEnroll: () => void;
  onGiveToSales: (payload: { origin: HandoffOrigin; fromStage?: Stage }) => void;
  onLeadPatch: (patch: Partial<Lead>) => void;
  onChanged: () => void;
  notify: (text: string) => void;
}) {
  const isSales = user.role === 'sales';
  const locked = isLeadLocked(lead);
  const [activeSection, setActiveSection] = useState<OutreachSectionId>(() =>
    toOutreachSection(section, isSales),
  );
  const emailRef = useRef<HTMLElement | null>(null);
  const sequencesRef = useRef<HTMLElement | null>(null);
  const callsRef = useRef<HTMLElement | null>(null);

  function scrollToSection(target: OutreachSectionId) {
    const node =
      target === 'sequences'
        ? sequencesRef.current
        : target === 'calls'
          ? callsRef.current
          : emailRef.current;
    node?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  useEffect(() => {
    const resolved = toOutreachSection(section, isSales);
    setActiveSection(resolved);
    if (!section && !composeReady) return;
    const timer = setTimeout(() => {
      scrollToSection(composeReady ? 'email' : resolved);
    }, 50);
    return () => clearTimeout(timer);
  }, [section, composeReady, isSales]);

  function handleJump(next: OutreachSectionId) {
    setActiveSection(next);
    scrollToSection(next);
    onTab('outreach', next);
  }

  const sequencesBody = (
    <div className="company-campaigns">
      <div className="section-title">
        <div>
          <h3>Sequences</h3>
          <p className="muted">
            Choose a sequence and track the next follow-up for this company.
          </p>
        </div>
        <button
          type="button"
          className="button primary"
          disabled={readOnly || locked || lead.stale || lead.status !== 'QUALIFIED' || !ready}
          title={readOnly ? readOnlyTip : undefined}
          onClick={onEnroll}
        >
          <Plus size={16} />
          Add to sequence
        </button>
      </div>
      {locked ? (
        <GateLock
          message={lockMessageFor(lead)}
          onOpenCheck={onJumpCheck}
        />
      ) : (
        (lead.stale || lead.status !== 'QUALIFIED' || !ready) && (
          <Alert>
            Sequence enrollment requires a qualified lead on the current published training. You
            can create an email draft at any time.
          </Alert>
        )
      )}
      {!lead.campaigns?.length && <p className="muted">This company has no sequences yet.</p>}
      {lead.campaigns?.map((campaign) => (
        <article key={campaign.id} className="company-campaign-card">
          <div>
            <a href={`#projects/${project.id}/funnels`}>
              <strong>{campaign.funnel_name}</strong>
            </a>
            <small>
              {campaign.recipient} · {label(campaign.funnel_status)} sequence
            </small>
          </div>
          <Badge value={campaign.status.toLowerCase()}>{label(campaign.status)}</Badge>
          <p>
            {campaign.next_step} of {campaign.step_count} messages sent
          </p>
          <p>
            {campaign.status === 'QUEUED'
              ? campaign.funnel_status === 'ACTIVE'
                ? 'Next: ' + new Date(campaign.next_send_at).toLocaleString()
                : 'Waiting for sequence activation'
              : campaign.reason}
          </p>
        </article>
      ))}
    </div>
  );

  return (
    <CompanyOutreachView
      isSales={isSales}
      locked={locked}
      activeSection={activeSection}
      onJump={handleJump}
      emailRef={emailRef}
      sequencesRef={sequencesRef}
      callsRef={callsRef}
      emailHeader={
        <>
          <LeadAiCostLine base={base} refresh={refresh} />
          {!locked && (
            <CompanyVideo
              key={base}
              base={base}
              refresh={refresh}
              isSales={isSales}
              notify={notify}
              onChanged={onChanged}
            />
          )}
        </>
      }
      composer={
        locked ? (
          <ContactLockedCard lead={lead} onOpenCheck={onJumpCheck} />
        ) : (
          <EmailComposer
            base={base}
            lead={lead}
            brands={brands}
            startEditing={composeReady}
            onCampaign={() => handleJump('sequences')}
            onOpenCheck={onJumpCheck}
            onChangeBrand={
              !lead.brand_fixed_at &&
              (user.role === 'admin' ||
                (user.role === 'researcher' && lead.assigned_to === user.id))
                ? onJumpBrand
                : undefined
            }
            onSent={() => {
              onChanged();
              notify('Email sent and logged against this lead.');
            }}
          />
        )
      }
      outcomeForm={
        <OutreachOutcomeForm
          base={base}
          lead={lead}
          onSaved={() => {
            onChanged();
            notify('Response recorded. Further sequence messages stopped.');
          }}
        />
      }
      replies={
        <IncomingReplies
          base={base}
          readOnly={isSales || readOnly}
          highlightMessageId={focusReplyId}
          onGiveToSales={
            canGive
              ? (message) =>
                  onGiveToSales({
                    origin: { kind: 'reply', id: message.id, text: message.body },
                  })
              : undefined
          }
          onSent={onChanged}
        />
      }
      whatsapp={
        <CompanyWhatsApp base={base} lead={lead} user={user} refresh={refresh} notify={notify} />
      }
      emailHistory={<EmailHistory base={base} emails={lead.emails || []} loadFiles={!isSales} />}
      sequences={sequencesBody}
      calls={
        <LeadCalls
          projectId={project.id}
          lead={lead}
          calls={lead.calls || []}
          highlightCallId={focusCallId}
          onOpenCheck={onJumpCheck}
          onGiveToSales={
            canGive
              ? ({ callId, notes, stage }) =>
                  onGiveToSales({
                    origin: callId ? { kind: 'call', id: callId, text: notes } : null,
                    fromStage: stage,
                  })
              : undefined
          }
          onSaved={(row) => {
            if (row?.stage) onLeadPatch({ stage: row.stage });
            onChanged();
            notify('Call status saved to the call history.');
          }}
        />
      }
    />
  );
}
