import { ProjectSignatures } from './SignatureDesigner';
import { useEffect, useRef, useState } from 'react';
import { Pause, Play, Plus } from 'lucide-react';
import type { Brand } from '../shared/brands';
import type { Stage } from '../shared/stages';
import type { Lead, Project, User } from '../shared/types';
import type { LeadSection, LeadTab } from './navigation';
import type { HandoffOrigin } from './GiveToSales';
import { api, json, label } from './api';
import { ActionWithTip, Alert, Badge, Modal } from './ui';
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
  const [pauseTarget, setPauseTarget] = useState<{
    id: number;
    funnel_id: number;
    funnel_name: string;
  } | null>(null);
  const [pauseUntil, setPauseUntil] = useState('');
  const [pauseReason, setPauseReason] = useState('');
  const [pauseBusy, setPauseBusy] = useState(false);
  const [pauseError, setPauseError] = useState('');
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

  async function pauseOne(e: React.FormEvent) {
    e.preventDefault();
    if (!pauseTarget || readOnly) return;
    setPauseBusy(true);
    setPauseError('');
    try {
      await api(
        `/projects/${project.id}/funnels/${pauseTarget.funnel_id}/enrollments/${pauseTarget.id}/pause`,
        {
          method: 'POST',
          body: json({
            until: pauseUntil.trim() ? pauseUntil.trim() : null,
            reason: pauseReason.trim(),
          }),
        },
      );
      setPauseTarget(null);
      setPauseUntil('');
      setPauseReason('');
      onChanged();
      notify(`Paused ${lead.name} in ${pauseTarget.funnel_name}.`);
    } catch (err) {
      setPauseError((err as Error).message);
    } finally {
      setPauseBusy(false);
    }
  }

  async function resumeOne(enrollmentId: number, funnelId: number, funnelName: string) {
    if (readOnly) return;
    setPauseBusy(true);
    setPauseError('');
    try {
      await api(`/projects/${project.id}/funnels/${funnelId}/enrollments/${enrollmentId}/resume`, {
        method: 'POST',
      });
      onChanged();
      notify(`Resumed ${lead.name} in ${funnelName}.`);
    } catch (err) {
      setPauseError((err as Error).message);
    } finally {
      setPauseBusy(false);
    }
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
        <ActionWithTip id="company.sequence_add">
          <button
            type="button"
            className="button primary"
            disabled={readOnly || locked || !!lead.outreach_hold || lead.stale || lead.status !== 'QUALIFIED' || !ready}
            title={readOnly ? readOnlyTip : undefined}
            onClick={onEnroll}
          >
            <Plus size={16} />
            Add to sequence
          </button>
        </ActionWithTip>
      </div>
      {pauseError && !pauseTarget && <Alert>{pauseError}</Alert>}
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
      {lead.campaigns?.map((campaign) => {
        const isPaused = Boolean(
          campaign.paused_at && (!campaign.paused_until || campaign.paused_until > Date.now()),
        );
        return (
          <article key={campaign.id} className="company-campaign-card">
            <div>
              <a href={`#projects/${project.id}/funnels`}>
                <strong>{campaign.funnel_name}</strong>
              </a>
              <small>
                {campaign.recipient} · {label(campaign.funnel_status)} sequence
              </small>
            </div>
            {isPaused ? (
              <Badge tone="warning">Paused</Badge>
            ) : (
              <Badge value={campaign.status.toLowerCase()}>{label(campaign.status)}</Badge>
            )}
            <p>
              {campaign.next_step} of {campaign.step_count} messages sent
            </p>
            <p>
              {campaign.status === 'QUEUED'
                ? isPaused
                  ? campaign.paused_until
                    ? 'Paused until ' + new Date(campaign.paused_until).toLocaleDateString()
                    : 'Paused indefinitely'
                  : campaign.funnel_status === 'ACTIVE'
                    ? 'Next: ' + new Date(campaign.next_send_at).toLocaleString()
                    : 'Waiting for sequence activation'
                : campaign.reason}
            </p>
            {!isSales && campaign.status === 'QUEUED' && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {isPaused ? (
                  <ActionWithTip id="company.sequence_resume">
                    <button
                      type="button"
                      className="button secondary small"
                      disabled={readOnly || pauseBusy}
                      title={readOnly ? readOnlyTip : 'Resume this company now'}
                      onClick={() =>
                        void resumeOne(campaign.id, campaign.funnel_id, campaign.funnel_name)
                      }
                    >
                      <Play size={12} /> Resume early
                    </button>
                  </ActionWithTip>
                ) : (
                  <ActionWithTip id="company.sequence_pause">
                    <button
                      type="button"
                      className="button secondary small"
                      disabled={readOnly || pauseBusy}
                      title={readOnly ? readOnlyTip : 'Pause only this company'}
                      onClick={() => {
                        setPauseError('');
                        setPauseUntil('');
                        setPauseReason('');
                        setPauseTarget({
                          id: campaign.id,
                          funnel_id: campaign.funnel_id,
                          funnel_name: campaign.funnel_name,
                        });
                      }}
                    >
                      <Pause size={12} /> Pause
                    </button>
                  </ActionWithTip>
                )}
              </div>
            )}
          </article>
        );
      })}
      {pauseTarget && (
        <Modal
          title={`Pause ${lead.name} in ${pauseTarget.funnel_name}`}
          onClose={() => !pauseBusy && setPauseTarget(null)}
        >
          <form className="form-stack" onSubmit={(e) => void pauseOne(e)}>
            <p className="muted">
              Pauses only {lead.name}. Other companies in this sequence keep running.
            </p>
            <label>
              Resume on date (leave blank to pause indefinitely)
              <input
                type="date"
                value={pauseUntil}
                onChange={(e) => setPauseUntil(e.target.value)}
              />
            </label>
            <label>
              Reason (optional)
              <input
                maxLength={300}
                value={pauseReason}
                placeholder="e.g. Waiting for Q1 budget"
                onChange={(e) => setPauseReason(e.target.value)}
              />
            </label>
            {pauseError && <Alert>{pauseError}</Alert>}
            <div className="form-actions">
              <button
                type="button"
                className="button secondary"
                disabled={pauseBusy}
                onClick={() => setPauseTarget(null)}
              >
                Cancel
              </button>
              <ActionWithTip id="company.sequence_pause">
                <button type="submit" className="button primary" disabled={pauseBusy}>
                  {pauseBusy ? 'Pausing…' : 'Pause company'}
                </button>
              </ActionWithTip>
            </div>
          </form>
        </Modal>
      )}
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
          <ProjectSignatures key={project.id} projectId={project.id} />
          {!locked && (
            <CompanyVideo
              key={base}
              base={base}
              projectId={project.id}
              leadId={lead.id}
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
