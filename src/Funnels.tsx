import { ConfirmAddress } from './SendGate';
import { ContactPicker } from './ContactPicker';
import type { LeadContact } from '../shared/research';
import { TipButton } from './ui/InfoTip';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Plus,
  Pause,
  Play,
  Mail,
  Phone,
  ArrowLeft,
  Trash2,
  Users,
  GitBranch,
  ChevronDown,
  Paperclip,
  X,
  Braces,
  MessageSquareReply,
  Search,
  SearchX,
  SlidersHorizontal,
  Eye,
  EyeOff,
  CalendarDays,
  CheckSquare,
  OctagonX,
  Split,
  Sparkles,
} from 'lucide-react';
import type { Brand } from '../shared/brands';
import type { VoiceKitFlags } from '../shared/brand-voice';
import type { Lead, Project, User, EmailTemplate } from '../shared/types';
import type { EmailFile } from '../shared/email';
import type {
  Enrollment,
  FitBand,
  Funnel,
  FunnelCounts,
  FunnelGenerateAngle,
  FunnelGreetingStyle,
  FunnelProgress,
  FunnelStep,
  FunnelStepChannel,
  GeneratedFunnelDraft,
  OutreachOutcome,
} from '../shared/funnels';
import {
  emptyCounts,
  funnelCompleted,
  funnelGenerateAngleLabels,
  funnelGenerateAngles,
  funnelHasAbTest,
  isCallStep,
  isNonEmailStep,
  isStopStep,
  isTaskStep,
  stepHasVariantB,
  stepChannelLabels,
  stepTitle,
  stepCondition,
} from '../shared/funnels';
import { stepDayNumber, type ContactRhythm } from '../shared/contact-rhythm';
import {
  activeFunnelFilterCount,
  emptyFunnelFilters,
  filterFunnels,
  funnelAudiences,
  funnelCampaigns,
  funnelCompletedHint,
  funnelPerformanceFilters,
  funnelPerformanceLabels,
  funnelSorts,
  funnelStatusFilters,
  funnelStatusLabels,
  funnelTypeLabels,
  funnelTypes,
  type FunnelFilters,
  type FunnelPerformance,
  type FunnelSort,
  type FunnelStatusFilter,
  type FunnelType,
} from '../shared/funnel-filters';
import {
  blocksToHtml,
  htmlToText,
  mergeFieldsIn,
  parseEmailHtml,
  textToHtml,
} from '../shared/email-html';
import {
  countImagesInNodes,
  countWords,
  firstEmailProblems,
} from '../shared/first-email-guards';
import { pageHelp } from '../shared/page-help';
import { api, json, label, date, endRequest, startRequest } from './api';
import { RichEmailEditor } from './RichEmailEditor';
import { FirstEmailChecklist } from './FirstEmailChecklist';
import { attachmentAccept, formatSize, uploadEmailFile } from './emailFiles';
import { ActionWithTip, Alert, Badge, Empty, ListLoadError, Modal, PageHeader, PageHelp, Spinner, Tabs } from './ui';
import { GateLock, isGateMessage, isLeadLocked, lockMessageFor } from './GateLock';
import { TemplateLibrary } from './TemplateLibrary';
import { OutboxPanel } from './OutboxPanel';
import { EmailReports } from './EmailReports';
import { VoiceWarnings } from './VoiceWarnings';
import { useViewAs } from './ViewAs';
import './Funnels.css';

const sequenceBandLabels: Record<FitBand, string> = {
  ANY: 'Any fit score',
  HIGH: 'Fit 80–100 · high-priority sequence',
  EMAIL: 'Fit 70–79 · email sequence',
};

const sequenceBandFilterLabels: Record<FitBand, string> = {
  HIGH: 'High-priority sequence (fit 80–100)',
  EMAIL: 'Email sequence (fit 70–79)',
  ANY: 'Any fit score',
};

const starterSteps: FunnelStep[] = [
  {
    delay_days: 0,
    send_time: '09:00',
    to: '{{contact_email}}',
    subject: 'A question for {{company}}',
    body: 'Hello,\n\nI wanted to ask whether our services could be useful to {{company}}. Would a short introduction be helpful?\n\nBest regards,\n{{sender_name}}',
  },
  {
    delay_days: 3,
    send_time: '09:00',
    to: '{{contact_email}}',
    subject: 'Following up with {{company}}',
    body: 'Hello,\n\nFollowing up on my introduction. Is there a relevant requirement at {{company}} that we could discuss?\n\nBest regards,\n{{sender_name}}',
  },
  {
    delay_days: 7,
    send_time: '09:00',
    to: '{{contact_email}}',
    subject: 'Closing the loop',
    body: 'Hello,\n\nThis is my final follow-up. If a conversation would be useful, please reply whenever it suits you. Otherwise, I will leave it here.\n\nBest regards,\n{{sender_name}}',
  },
];

function localDateOffset(days: number): string {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

function daysFromLocalDate(value: string, minDays: number): number {
  if (!value) return minDays;
  const picked = new Date(value + 'T12:00:00');
  if (Number.isNaN(picked.getTime())) return minDays;
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const diff = Math.round((picked.getTime() - today.getTime()) / 86_400_000);
  return Math.min(90, Math.max(minDays, diff));
}

/** Prefer the sequence templates (2nd, 3rd, last email) near the top of the template menu. */
function funnelTemplateOrder(a: EmailTemplate, b: EmailTemplate): number {
  const rank = (template: EmailTemplate) =>
    template.custom
      ? 0
      : template.id.startsWith('follow-up-')
        ? Number(template.id.slice('follow-up-'.length))
        : 100 + template.id.length;
  return rank(a) - rank(b) || a.name.localeCompare(b.name);
}
/** A step's body as the rich-text editor shows it, however it was first written. */
const stepHtml = (step: FunnelStep) =>
  isNonEmailStep(step)
    ? ''
    : step.html || (step.blocks?.length ? blocksToHtml(step.blocks) : textToHtml(step.body || ''));
const imageToken = '{{company_image}}';
const imageParagraph = '<p>' + imageToken + '</p>';
const stepHtmlB = (step: FunnelStep) =>
  isNonEmailStep(step) ? '' : step.html_b || (step.body_b ? textToHtml(step.body_b) : '');
/** The lead data a funnel relies on: every merge field its messages and recipients use. */
const funnelFields = (funnel: Pick<Funnel, 'steps'>) =>
  mergeFieldsIn(
    ...funnel.steps
      .filter((step) => !isNonEmailStep(step))
      .flatMap((step) => [
        step.to || '{{contact_email}}',
        step.subject || '',
        stepHtml(step).replaceAll(imageToken, ''),
        ...(step.subject_b ? [step.subject_b] : []),
        ...(step.html_b || step.body_b ? [stepHtmlB(step)] : []),
      ]),
  );
const emptyProgress: FunnelProgress = {
  waiting: [0, 0, 0, 0],
  replied: 0,
  bounced: 0,
  stopped: 0,
  blocked: 0,
  completed: 0,
  total: 0,
};
const opensNote =
  'Opens are approximate: some mail apps load images automatically, others block them.';
const percent = (rate: number | null) => (rate === null ? '—' : Math.round(rate * 100) + '%');

interface StepDraft {
  template_id?: number;
  template_revision?: number;
  channel: FunnelStepChannel;
  condition?: 'if_no_reply';
  delay_days: number;
  send_time: string;
  to: string;
  subject: string;
  html: string;
  attachments: EmailFile[];
  ab_enabled: boolean;
  subject_b: string;
  html_b: string;
  title: string;
  note: string;
}

export default function Funnels({
  draftId,
  focusQuery = '',
  project,
  user,
  notify,
  onSettings,
}: {
  draftId?: number;
  focusQuery?: string;
  project: Project;
  user: User;
  notify: (message: string) => void;
  onSettings: () => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const base = '/projects/' + project.id + '/funnels';
  const [tab, setTab] = useState<'sequences' | 'templates' | 'outbox' | 'reports'>('sequences');
  const [brands, setBrands] = useState<Brand[]>([]);
  const [rawItems, setItems] = useState<Funnel[]>([]),
    [selected, setSelected] = useState<number | null>(null);
  const [loading, setLoading] = useState(true),
    [loadedScope, setLoadedScope] = useState(''),
    [loadError, setLoadError] = useState(''),
    [error, setError] = useState(''),
    [refresh, setRefresh] = useState(0);
  const scope = `${base}:${focusQuery}`;
  const loaded = loadedScope === scope;
  const items = loaded ? rawItems : [];
  const [editing, setEditing] = useState<Funnel | 'new' | null>(null),
    [enrolling, setEnrolling] = useState(false);
  const [ready, setReady] = useState(false),
    [starting, setStarting] = useState(false),
    [busy, setBusy] = useState(false);
  const [filters, setFilters] = useState<FunnelFilters>(emptyFunnelFilters);
  const shown = useMemo(() => filterFunnels(items, filters), [items, filters]);
  const active = items.find((item) => item.id === selected);
  const reload = () => setRefresh((n) => n + 1);
  useEffect(() => {
    let cancelled = false;
    api<Brand[]>('/brands')
      .then((list) => {
        if (!cancelled) setBrands(list || []);
      })
      .catch(() => {
        /* Brands are optional for sequence editing. */
      });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    api<{ funnels: Funnel[]; delivery_ready: boolean }>(base + (focusQuery ? '?' + focusQuery : ''))
      .then((result) => {
        if (!cancelled) {
          setItems(result.funnels);
          setReady(result.delivery_ready);
          setLoadedScope(`${base}:${focusQuery}`);
          setLoadError('');
        }
      })
      .catch((e) => {
        if (!cancelled) setLoadError(e.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [base, refresh, focusQuery]);
  const [openedDraft, setOpenedDraft] = useState(false);
  useEffect(() => {
    const draft = items.find((item) => item.id === draftId && item.status === 'DRAFT');
    if (!openedDraft && draft && user.role === 'admin' && !readOnly) {
      setSelected(draft.id);
      setEditing(draft);
      setOpenedDraft(true);
    }
  }, [items, draftId, openedDraft, user.role, readOnly]);
  async function changeStatus(status: 'ACTIVE' | 'PAUSED') {
    if (!active) return;
    setBusy(true);
    setError('');
    try {
      await api(base + '/' + active.id, {
        method: 'PATCH',
        body: json({ status, revision: active.revision }),
      });
      setStarting(false);
      reload();
      notify(
        status === 'ACTIVE'
          ? 'Sequence started. Due messages will enter the delivery queue.'
          : 'Sequence paused.',
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  /** "Count opens" may change on a running funnel: it only affects messages not yet sent. */
  async function changeTrackOpens(on: boolean) {
    if (!active) return;
    setBusy(true);
    setError('');
    try {
      await api(base + '/' + active.id, {
        method: 'PATCH',
        body: json({ track_opens: on, revision: active.revision }),
      });
      reload();
      notify(on ? 'Opens will be counted from the next message.' : 'Opens are no longer counted.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader object="Sequences" title="Sequences" helpId="funnels" helpRole={user.role}
        meta="See the steps, company data and progress of each sequence."
        actions={<>
        {tab === 'sequences' && user.role === 'admin' && (
          <ActionWithTip id="sequences.new">
            <button
              className="button primary"
              disabled={readOnly}
              title={readOnly ? readOnlyTip : undefined}
              onClick={() => setEditing('new')}
            >
              <Plus size={16} />
              New sequence
            </button>
          </ActionWithTip>
        )}
      </>} />
      <Tabs
        label="Email tools"
        value={tab}
        onChange={(next) => setTab(next as typeof tab)}
        tabs={[
          {
            id: 'sequences',
            label: 'Sequences',
            hint: pageHelp['funnels:sequences'].short,
            content: (
              <>
                <PageHelp id="funnels:sequences" role={user.role} compact />
      {loaded && !ready && (
        <div className="funnel-setup">
          <Mail size={20} />
          <div>
            <strong>Delivery setup needed</strong>
            <p>
              Starting a sequence requires this project’s mailbox, a copy address and a public HTTPS
              app address. You can prepare sequences and queues now.
            </p>
          </div>
          {user.role === 'admin' && (
            <ActionWithTip id="sequences.mailbox_settings">
              <button className="button secondary" onClick={onSettings}>
                Mailbox settings
              </button>
            </ActionWithTip>
          )}
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      {loadError && loaded && (
        <ListLoadError
          what="sequences"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setLoading(true);
            reload();
          }}
        />
      )}
      {loading && !loaded ? (
        <Spinner text="Loading sequences…" />
      ) : loadError && !loaded ? (
        <ListLoadError
          what="sequences"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setLoading(true);
            reload();
          }}
        />
      ) : !active ? (
        <>
          <div className="funnel-policy">
            <span>Up to 3 emails per recipient</span>
            <span>You set the date and time of each follow-up</span>
            <span>Stops on a reply, a bounce or an opt-out</span>
          </div>
          {items.length ? (
            <>
              <FunnelToolbar
                funnels={items}
                shown={shown.length}
                filters={filters}
                onChange={setFilters}
              />
              {shown.length ? (
                <div className="funnel-list">
                  {shown.map((item) => (
                    <button
                      className="funnel-row"
                      key={item.id}
                      onClick={() => setSelected(item.id)}
                    >
                      <FunnelSummary funnel={item} />
                    </button>
                  ))}
                </div>
              ) : (
                <Empty
                  icon={<SearchX size={30} />}
                  title="No sequences match"
                  action={
                    <TipButton
                      tip="Reset the sequence filters."
                      className="button secondary"
                      onClick={() => setFilters({ ...emptyFunnelFilters, sort: filters.sort })}
                    >
                      Clear all
                    </TipButton>
                  }
                >
                  Try another search, or fewer filters.
                </Empty>
              )}
            </>
          ) : loadError ? null : (
            <Empty
              icon={<GitBranch size={30} />}
              title="Build your first email sequence"
              action={
                user.role === 'admin' && (
                  <ActionWithTip id="sequences.new">
                    <button
                      className="button primary"
                      disabled={readOnly}
                      title={readOnly ? readOnlyTip : undefined}
                      onClick={() => setEditing('new')}
                    >
                      Create sequence
                    </button>
                  </ActionWithTip>
                )
              }
            >
              Keep different audiences in their own sequences. Enrollment and delivery remain
              visible at every step.
            </Empty>
          )}
        </>
      ) : (
        <>
          <TipButton tip="Return to the list of sequences." className="text-button" onClick={() => setSelected(null)}>
            <ArrowLeft size={15} /> All sequences
          </TipButton>
          <div className="funnel-detail-heading">
            <div>
              <h2>{active.name}</h2>
              <p>{active.audience}</p>
            </div>
            <Badge value={active.status} />
            {funnelCompleted(active) && <Badge value="completed">Completed</Badge>}
            <ActionWithTip id="sequences.enroll">
              <button
                className="button secondary"
                disabled={readOnly}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => setEnrolling(true)}
              >
                <Users size={15} />
                Add qualified leads
              </button>
            </ActionWithTip>
            {user.role === 'admin' && (
              <>
                {active.enrolled_count === 0 && active.status !== 'ACTIVE' && (
                  <ActionWithTip id="sequences.save">
                    <button className="button secondary" disabled={readOnly} title={readOnly ? readOnlyTip : undefined} onClick={() => setEditing(active)}>
                      Edit sequence
                    </button>
                  </ActionWithTip>
                )}
                <ActionWithTip
                  id={active.status === 'ACTIVE' ? 'sequences.pause_sequence' : 'sequences.review_start'}
                >
                  <button
                    className="button primary"
                    disabled={readOnly || busy}
                    title={readOnly ? readOnlyTip : undefined}
                    onClick={() =>
                      active.status === 'ACTIVE' ? void changeStatus('PAUSED') : setStarting(true)
                    }
                  >
                    {active.status === 'ACTIVE' ? <Pause size={15} /> : <Play size={15} />}
                    {active.status === 'ACTIVE' ? 'Pause sequence' : 'Review & start'}
                  </button>
                </ActionWithTip>
              </>
            )}
          </div>
          <section className="panel funnel-overview">
            <FunnelSummary
              funnel={active}
              detailed
              openSetting={
                <div className="funnel-open-setting">
                  {user.role === 'admin' && (
                    <label className="funnel-open-switch">
                      <input
                        type="checkbox"
                        checked={active.track_opens}
                        disabled={readOnly || busy} title={readOnly ? readOnlyTip : undefined}
                        onChange={(e) => void changeTrackOpens(e.target.checked)}
                      />
                      Count opens
                    </label>
                  )}
                  <small>{opensNote}</small>
                </div>
              }
            />
          </section>
          <div className="funnel-sequence">
            {active.steps.map((step, i) => {
              const call = isCallStep(step);
              const task = isTaskStep(step);
              const stop = isStopStep(step);
              const nonEmail = isNonEmailStep(step);
              return (
                <details key={i} className={'funnel-step' + (nonEmail ? ' is-call' : '')}>
                  <summary>
                    <span className="funnel-number">{i + 1}</span>
                    <span>
                      <strong className="funnel-step-heading">
                        {call && <Phone size={13} aria-hidden="true" />}
                        {task && <CheckSquare size={13} aria-hidden="true" />}
                        {stop && <OctagonX size={13} aria-hidden="true" />}
                        {stepTitle(step)}
                      </strong>
                      <small>
                        {i > 0 && (step.condition ? 'If no reply · ' : 'Always · ')}
                        {stepChannelLabels[step.channel ?? 'email']} ·{' '}
                        {!nonEmail && step.to ? 'To: ' + step.to + ' · ' : ''}
                        {i === 0
                          ? step.delay_days
                            ? step.delay_days + ' days after enrollment'
                            : 'When started'
                          : step.delay_days + ' days after the previous step'}
                        {step.send_time && !stop ? ' at ' + step.send_time : ''}
                        {!nonEmail && step.attachment_ids?.length
                          ? ' · ' +
                            step.attachment_ids.length +
                            ' attachment' +
                            (step.attachment_ids.length === 1 ? '' : 's')
                          : ''}
                      </small>
                    </span>
                  </summary>
                  {nonEmail ? (
                    <div className="funnel-call-details">
                      {step.note ? (
                        <p className="preserve-text">{step.note}</p>
                      ) : (
                        <p className="muted">
                          {stop
                            ? 'Ends this sequence.'
                            : 'No note set.'}
                        </p>
                      )}
                      {call && (
                        <small className="muted">
                          The company’s call opener from its check also shows on the task.
                        </small>
                      )}
                    </div>
                  ) : (
                    <>
                      <p className="preserve-text">{htmlToText(stepHtml(step))}</p>
                      {stepHasVariantB(step) && (
                        <div className="funnel-step-variant-b">
                          <span className="funnel-variant-pill">Variant B</span>
                          <strong>{step.subject_b || step.subject}</strong>
                          <p className="preserve-text">
                            {step.html_b || step.body_b
                              ? htmlToText(stepHtmlB(step))
                              : 'Uses Variant A message body.'}
                          </p>
                        </div>
                      )}
                    </>
                  )}
                </details>
              );
            })}
          </div>
          <FunnelQueue
            key={active.id}
            projectId={project.id}
            funnel={active}
            refresh={refresh}
            onChange={reload}
          />
        </>
      )}
      {editing && (
        <FunnelEditor
          base={base}
          project={project}
          brands={brands}
          initial={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={(f) => {
            setEditing(null);
            setSelected(f.id);
            reload();
            notify('Sequence saved as a draft.');
          }}
        />
      )}
      {enrolling && active && (
        <EnrollmentPicker
          projectId={project.id}
          funnel={active}
          onClose={() => setEnrolling(false)}
          onSaved={(message) => {
            setEnrolling(false);
            reload();
            notify(message);
          }}
        />
      )}
      {starting && active && (
        <Modal title="Start this email sequence?" onClose={() => !busy && setStarting(false)}>
          <div className="form-stack">
            <p>
              <strong>{active.name}</strong> has {active.queued_count} queued leads and{' '}
              {active.steps.length} {active.steps.length === 1 ? 'step' : 'steps'}. Starting enables
              scheduled delivery, at most one due message per minute.
            </p>
            <p>
              Messages are sent from this project’s mailbox, with a copy to the configured address
              and an unsubscribe link.{' '}
              {active.stop_on_reply
                ? 'A reply received in this project’s mailbox stops the remaining follow-ups.'
                : 'This sequence keeps sending after a reply; record a response to stop it.'}{' '}
              A bounced address and an opt-out stop it automatically. Messages already handed to the
              mailbox cannot be recalled.
            </p>
            {error && (isGateMessage(error) ? <GateLock message={error} /> : <Alert>{error}</Alert>)}
            {!ready && (
              <Alert>
                Finish this project’s mailbox, copy address and public HTTPS origin setup before
                starting.
              </Alert>
            )}
            <div className="form-actions">
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => setStarting(false)}
              >
                Keep paused
              </button>
              <ActionWithTip id="sequences.review_start">
                <button
                  className="button primary"
                  disabled={busy || !ready}
                  onClick={() => void changeStatus('ACTIVE')}
                >
                  {busy ? <Spinner /> : 'Start scheduled delivery'}
                </button>
              </ActionWithTip>
            </div>
          </div>
        </Modal>
      )}
              </>
            ),
          },
          {
            id: 'templates',
            label: 'Templates & snippets',
            hint: pageHelp['funnels:templates'].short,
            content: (
              <TemplateLibrary
                projectId={project.id}
                isAdmin={user.role === 'admin'}
                currentUserId={user.id}
                brands={brands}
                notify={notify}
              />
            ),
          },
          {
            id: 'outbox',
            label: 'Outbox',
            hint: pageHelp['funnels:outbox'].short,
            content: <OutboxPanel projectId={project.id} notify={notify} />,
          },
          {
            id: 'reports',
            label: 'Email reports',
            hint: pageHelp['funnels:reports'].short,
            content: <EmailReports projectId={project.id} />,
          },
        ]}
      />
    </>
  );
}

/**
 * Enrolled → Sent → Opened → Replied → Follow-up → Bounced: how many of the funnel's sequences
 * reached each stage, as the server counted them, with the open and reply rates of those sent.
 */
function FunnelReach({ counts, trackOpens }: { counts: FunnelCounts; trackOpens: boolean }) {
  const stages = [
    { key: 'enrolled', label: 'Enrolled', value: counts.enrolled },
    { key: 'sent', label: 'Sent', value: counts.sent },
    { key: 'opened', label: 'Opened', value: counts.opened, hint: opensNote },
    { key: 'replied', label: 'Replied', value: counts.replied },
    { key: 'followed-up', label: 'Follow-up', value: counts.followed_up },
    { key: 'bounced', label: 'Bounced', value: counts.bounced },
  ];
  const nothingSent = 'Nothing has been sent yet.';
  // A funnel that never counted opens has no open rate, not a rate of 0%.
  const uncounted = !trackOpens && !counts.opened;
  const variants = counts.variants;
  const leader: 'A' | 'B' | null = (() => {
    if (!variants || variants.A.sent < 5 || variants.B.sent < 5) return null;
    const replyA = variants.A.reply_rate ?? -1;
    const replyB = variants.B.reply_rate ?? -1;
    if (replyA !== replyB) return replyA > replyB ? 'A' : 'B';
    if (!uncounted) {
      const openA = variants.A.open_rate ?? -1;
      const openB = variants.B.open_rate ?? -1;
      if (openA !== openB) return openA > openB ? 'A' : 'B';
    }
    return null;
  })();
  return (
    <div className="funnel-reach">
      <ol className="funnel-counts" aria-label="Leads at each stage">
        {stages.map((stage, index) => (
          <li
            key={stage.key}
            className={'stage-' + stage.key + (stage.value ? '' : ' is-zero')}
            title={stage.hint}
          >
            {index > 0 && (
              <span className="funnel-counts-arrow" aria-hidden="true">
                →
              </span>
            )}
            {stage.label} <strong>{stage.value}</strong>
          </li>
        ))}
      </ol>
      <p className="funnel-rates">
        <span
          title={
            uncounted
              ? 'This sequence does not count opens.'
              : counts.open_rate === null
                ? nothingSent
                : 'Opened, of those sent'
          }
        >
          Open rate <strong>{uncounted ? '—' : percent(counts.open_rate)}</strong>
        </span>
        <span title={counts.reply_rate === null ? nothingSent : 'Replied, of those sent'}>
          Reply rate <strong>{percent(counts.reply_rate)}</strong>
        </span>
      </p>
      {variants && (
        <div className="funnel-ab-strip" aria-label="A/B variant performance">
          {(['A', 'B'] as const).map((key) => {
            const stats = variants[key];
            const isLeader = leader === key;
            return (
              <div
                key={key}
                className={'funnel-ab-pill' + (isLeader ? ' is-leader' : '')}
              >
                <span className="funnel-ab-pill-head">
                  <strong>Variant {key}</strong>
                  {isLeader && <span className="funnel-ab-leader">Leading</span>}
                </span>
                <span className="funnel-ab-metrics">
                  <span>
                    Sent <strong>{stats.sent}</strong>
                  </span>
                  <span>
                    Open <strong>{uncounted ? '—' : percent(stats.open_rate)}</strong>
                  </span>
                  <span>
                    Reply <strong>{percent(stats.reply_rate)}</strong>
                  </span>
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * One funnel, simply: which steps it runs and when, which lead data it uses, and how many
 * leads reached each stage. The detailed view adds where every sequence is now — waiting at
 * step 1, 2, 3 or 4, finished, or ended by a reply, a bounce or a stop.
 */
function FunnelSummary({
  funnel,
  detailed = false,
  openSetting,
}: {
  funnel: Funnel;
  detailed?: boolean;
  /** The "Count opens" switch and its note, shown under the counts. */
  openSetting?: ReactNode;
}) {
  const progress = funnel.progress || emptyProgress;
  const fields = funnelFields(funnel);
  const stages = [
    ...funnel.steps.map((step, index) => ({
      key: 'm' + index,
      label: 'Step ' + (index + 1),
      isCall: isCallStep(step),
      value: progress.waiting[index] || 0,
      tone: 'waiting',
    })),
    { key: 'completed', label: 'Finished', isCall: false, value: progress.completed, tone: 'good' },
    {
      key: 'replied',
      label: 'Ended by a reply',
      isCall: false,
      value: progress.replied,
      tone: 'good',
    },
    {
      key: 'bounced',
      label: 'Ended by a bounce',
      isCall: false,
      value: progress.bounced,
      tone: 'bad',
    },
    { key: 'stopped', label: 'Stopped', isCall: false, value: progress.stopped, tone: 'muted' },
    ...(progress.blocked
      ? [
          {
            key: 'blocked',
            label: 'Needs attention',
            isCall: false,
            value: progress.blocked,
            tone: 'bad',
          },
        ]
      : []),
  ];
  return (
    <div className={'funnel-summary' + (detailed ? ' is-detailed' : '')}>
      <div className="funnel-summary-head">
        <GitBranch size={19} />
        <div>
          <strong>{funnel.name}</strong>
          <small>{funnel.audience || 'All relevant qualified leads'}</small>
        </div>
        <span className="funnel-badges">
          <Badge value={funnel.status}>{label(funnel.status)}</Badge>
          {funnelCompleted(funnel) && <Badge value="completed">Completed</Badge>}
        </span>
      </div>
      <div className="funnel-tags">
        <span>{sequenceBandLabels[funnel.fit_band || 'ANY']}</span>
        <span>
          <MessageSquareReply size={12} />
          {funnel.stop_on_reply ? 'Stops when the lead replies' : 'Keeps going after a reply'}
        </span>
        <span>
          {funnel.track_opens ? <Eye size={12} /> : <EyeOff size={12} />}
          {funnel.track_opens ? 'Counts opens' : 'Opens not counted'}
        </span>
        <span>
          <CalendarDays size={12} />
          {funnel.skip_weekends ? 'Mon–Fri · recipient hours' : 'Sends any day'}
        </span>
        {funnelHasAbTest(funnel.steps) && (
          <span className="funnel-ab-tag">
            <Split size={12} />
            A/B test (50/50)
          </span>
        )}
      </div>
      <div className="funnel-summary-grid">
        <div>
          <span className="funnel-summary-label">Steps</span>
          <ol className="funnel-messages">
            {funnel.steps.map((step, index) => {
              const call = isCallStep(step);
              return (
                <li key={index}>
                  <strong className="funnel-step-heading">
                    {call && <Phone size={12} aria-hidden="true" />}
                    {stepTitle(step)}
                  </strong>
                  <small>
                    {stepChannelLabels[step.channel ?? 'email']} ·{' '}
                    {index > 0 && (step.condition ? 'If no reply · ' : 'Always · ')}
                    {index === 0
                      ? step.delay_days
                        ? 'Day ' + step.delay_days
                        : 'First'
                      : '+' + step.delay_days + ' day' + (step.delay_days === 1 ? '' : 's')}
                    {step.send_time ? ' · ' + step.send_time : ''}
                    {!isNonEmailStep(step) && step.attachment_ids?.length
                      ? ' · ' + step.attachment_ids.length + ' file(s)'
                      : ''}
                    {step.attach_company_image ? ' · Company image' : ''}
                    {stepHasVariantB(step) ? ' · A/B test' : ''}
                  </small>
                </li>
              );
            })}
          </ol>
        </div>
        <div>
          <span className="funnel-summary-label">Lead data it uses</span>
          <div className="funnel-fields">
            {fields.length ? (
              fields.map((field) => (
                <code key={field}>
                  <Braces size={11} />
                  {field}
                </code>
              ))
            ) : (
              <small className="muted">No merge fields</small>
            )}
          </div>
        </div>
      </div>
      <div>
        <span className="funnel-summary-label">How many leads reached each stage</span>
        <FunnelReach counts={funnel.counts || emptyCounts} trackOpens={funnel.track_opens} />
        {openSetting}
      </div>
      {detailed && (
        <div className="funnel-progress" aria-label="Where each sequence is now">
          <span className="funnel-summary-label">
            Where each sequence is now · {progress.total} in total
          </span>
          <ol>
            {stages.map((stage) => (
              <li
                key={stage.key}
                className={'tone-' + stage.tone + (stage.value ? '' : ' is-zero')}
              >
                <strong>{stage.value}</strong>
                <small className="funnel-progress-label">
                  {stage.isCall && <Phone size={12} aria-hidden="true" />}
                  {stage.label}
                </small>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

/**
 * Search, filters and sort for the funnel list. Each choice applies at once: the list is a few
 * funnels already in the browser, with their counts from the server, so nothing is fetched.
 */
function FunnelToolbar({
  funnels,
  shown,
  filters,
  onChange,
}: {
  funnels: Funnel[];
  /** How many funnels pass the filters. */
  shown: number;
  filters: FunnelFilters;
  onChange: (filters: FunnelFilters) => void;
}) {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const count = activeFunnelFilterCount(filters);
  const narrowed = count > 0 || Boolean(filters.search.trim());
  const audiences = funnelAudiences(funnels);
  const set = (patch: Partial<FunnelFilters>) => onChange({ ...filters, ...patch });
  const panel = 'funnel-filter-panel';
  return (
    <div className="funnel-toolbar-wrap">
      <div className="funnel-toolbar">
        <label className="search-input funnel-search">
          <Search size={15} aria-hidden="true" />
          <span className="visually-hidden">Search funnels</span>
          <input
            type="search"
            value={filters.search}
            onChange={(e) => set({ search: e.target.value })}
            placeholder="Search name, audience, fit band or subject"
          />
        </label>
        <TipButton
          tip="Choose which sequences to show."
          ref={toggle}
          type="button"
          className={'funnel-filters-button' + (count ? ' is-active' : '')}
          aria-expanded={open}
          aria-controls={open ? panel : undefined}
          onClick={() => setOpen((value) => !value)}
        >
          <SlidersHorizontal size={15} aria-hidden="true" />
          Filters
          {count > 0 && (
            <span className="funnel-filters-count" aria-label={count + ' active'}>
              {count}
            </span>
          )}
          <ChevronDown
            size={15}
            aria-hidden="true"
            className={'funnel-filters-caret' + (open ? ' is-open' : '')}
          />
        </TipButton>
        <label className="funnel-sort">
          Sort
          <select
            value={filters.sort}
            onChange={(e) => set({ sort: e.target.value as FunnelSort })}
          >
            {funnelSorts.map((sort) => (
              <option key={sort.value} value={sort.value}>
                {sort.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {open && (
        <div
          className="funnel-filter-panel"
          id={panel}
          role="group"
          aria-label="Filter sequences"
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            setOpen(false);
            toggle.current?.focus();
          }}
        >
          <label>
            Status
            <select
              value={filters.status}
              onChange={(e) => set({ status: e.target.value as FunnelStatusFilter | '' })}
            >
              <option value="">All statuses</option>
              {funnelStatusFilters.map((value) => (
                <option
                  key={value}
                  value={value}
                  title={value === 'COMPLETED' ? funnelCompletedHint : undefined}
                >
                  {funnelStatusLabels[value]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Type
            <select
              value={filters.type}
              onChange={(e) => set({ type: e.target.value as FunnelType | '' })}
            >
              <option value="">All types</option>
              {funnelTypes.map((value) => (
                <option key={value} value={value}>
                  {funnelTypeLabels[value]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Fit band
            <select
              value={filters.campaign}
              onChange={(e) => set({ campaign: e.target.value as FitBand | '' })}
            >
              <option value="">All fit bands</option>
              {funnelCampaigns.map((value) => (
                <option key={value} value={value}>
                  {sequenceBandFilterLabels[value]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Audience
            {/* "=" marks a chosen audience, so a funnel without one can be picked as well. */}
            <select
              value={filters.audience === null ? '' : '=' + filters.audience}
              onChange={(e) => set({ audience: e.target.value ? e.target.value.slice(1) : null })}
            >
              <option value="">All audiences</option>
              {audiences.map((audience) => (
                <option key={audience || 'none'} value={'=' + audience}>
                  {audience
                    ? audience.length > 80
                      ? audience.slice(0, 79) + '…'
                      : audience
                    : 'No audience set'}
                </option>
              ))}
            </select>
          </label>
          <label>
            Performance
            <select
              value={filters.performance}
              onChange={(e) => set({ performance: e.target.value as FunnelPerformance | '' })}
            >
              <option value="">Any performance</option>
              {funnelPerformanceFilters.map((value) => (
                <option key={value} value={value}>
                  {funnelPerformanceLabels[value]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Created from
            <input
              type="date"
              value={filters.created_from}
              max={filters.created_to || undefined}
              onChange={(e) => set({ created_from: e.target.value })}
            />
          </label>
          <label>
            Created to
            <input
              type="date"
              value={filters.created_to}
              min={filters.created_from || undefined}
              onChange={(e) => set({ created_to: e.target.value })}
            />
          </label>
          <p className="funnel-filter-hint">{funnelCompletedHint}</p>
        </div>
      )}
      <div className="funnel-results" aria-live="polite">
        <span>
          {narrowed
            ? shown + ' of ' + funnels.length + ' sequences'
            : funnels.length + (funnels.length === 1 ? ' sequence' : ' sequences')}
        </span>
        {narrowed && (
          <TipButton
            tip="Reset the current filters."
            type="button"
            className="text-button"
            onClick={() => onChange({ ...emptyFunnelFilters, sort: filters.sort })}
          >
            Clear all
          </TipButton>
        )}
      </div>
    </div>
  );
}

function FunnelEditor({
  base,
  project,
  brands = [],
  initial,
  onClose,
  onSaved,
}: {
  base: string;
  project: Project;
  brands?: Brand[];
  initial?: Funnel;
  onClose: () => void;
  onSaved: (f: Funnel) => void;
}) {
  const projectId = project.id;
  const projectServices = useMemo(
    () => (project.rubric?.categories || []).map((c) => c.name).filter(Boolean),
    [project.rubric],
  );
  const [name, setName] = useState(initial?.name || ''),
    [audience, setAudience] = useState(initial?.audience || '');
  const [fitBand, setFitBand] = useState<FitBand>(initial?.fit_band || 'ANY'),
    [stopOnReply, setStopOnReply] = useState(initial?.stop_on_reply ?? true),
    [skipWeekends, setSkipWeekends] = useState(initial?.skip_weekends ?? true),
    [trackOpens, setTrackOpens] = useState(initial?.track_opens ?? true);
  const [steps, setSteps] = useState<StepDraft[]>(() =>
    (initial?.steps || starterSteps).map((step, idx) => ({
      template_id: step.template_id,
      template_revision: step.template_revision,
      channel: step.channel ?? 'email',
      condition: stepCondition(step, idx),
      delay_days: step.delay_days,
      send_time: step.send_time || '09:00',
      to: step.to || '{{contact_email}}',
      subject: step.subject || '',
      html: stepHtml(step),
      attachments: [],
      ab_enabled: stepHasVariantB(step),
      subject_b: step.subject_b || '',
      html_b: stepHtmlB(step),
      title: step.title || '',
      note: step.note || '',
    })),
  );
  const [busy, setBusy] = useState(false),
    [rhythmBusy, setRhythmBusy] = useState(false),
    [addMenuOpen, setAddMenuOpen] = useState(false),
    [error, setError] = useState('');
  const stepErrorMatch = /^(?:Message|Step)\s+(\d+)\s+[—-]\s+/i.exec(error);
  const errorStepIndex = stepErrorMatch ? Number(stepErrorMatch[1]) - 1 : -1;
  const [aiOpen, setAiOpen] = useState(!initial);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiBrandId, setAiBrandId] = useState<string>(brands[0] ? String(brands[0].id) : '');
  const [aiService, setAiService] = useState('');
  const [aiAngle, setAiAngle] = useState<FunnelGenerateAngle>('general');
  const [aiAudience, setAiAudience] = useState(initial?.audience || '');
  const [aiStepCount, setAiStepCount] = useState<1 | 2 | 3 | 4>(3);
  const [aiGreeting, setAiGreeting] = useState<FunnelGreetingStyle>('named');
  const [aiIncludeAb, setAiIncludeAb] = useState(true);
  const [aiNotes, setAiNotes] = useState('');
  const [aiVoiceFlags, setAiVoiceFlags] = useState<VoiceKitFlags | null>(null);
  const [templates, setTemplates] = useState<EmailTemplate[]>([]);
  const [mergeFields, setMergeFields] = useState<string[]>([]);
  const [dnaQuestions, setDnaQuestions] = useState<Record<string, string>>({});
  const [templateMenu, setTemplateMenu] = useState<number | null>(null);
  const [uploading, setUploading] = useState<number | null>(null);
  const templateMenuRef = useRef<HTMLDivElement | null>(null);
  const addMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    let cancelled = false;
    const ids = [...new Set((initial?.steps || []).flatMap((step) => step.attachment_ids || []))];
    Promise.all([
      api<{ templates: EmailTemplate[]; merge_fields: string[]; dna_questions?: Record<string, string> }>(
        base.replace(/\/funnels$/, '') + '/email/templates?composer=1',
      ),
      ids.length
        ? api<EmailFile[]>(base.replace(/\/funnels$/, '') + '/email/files?ids=' + ids.join(','))
        : Promise.resolve([] as EmailFile[]),
    ])
      .then(([result, files]) => {
        if (cancelled) return;
        setTemplates(result.templates);
        setMergeFields(result.merge_fields);
        setDnaQuestions(result.dna_questions || {});
        if (files.length)
          setSteps((list) =>
            list.map((step, index) => ({
              ...step,
              attachments: (initial?.steps[index]?.attachment_ids || [])
                .map((id) => files.find((file) => file.id === id))
                .filter((file): file is EmailFile => Boolean(file)),
            })),
          );
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [base]);
  useEffect(() => {
    if (templateMenu === null) return;
    const away = (event: MouseEvent) => {
      if (!templateMenuRef.current?.contains(event.target as Node)) setTemplateMenu(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTemplateMenu(null);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', key);
    };
  }, [templateMenu]);
  useEffect(() => {
    if (!addMenuOpen) return;
    const away = (event: MouseEvent) => {
      if (!addMenuRef.current?.contains(event.target as Node)) setAddMenuOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAddMenuOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', key);
    };
  }, [addMenuOpen]);
  const update = (i: number, value: Partial<StepDraft>) =>
    setSteps((list) => list.map((s, index) => (index === i ? { ...s, ...value } : s)));
  async function applyContactRhythm() {
    setRhythmBusy(true);
    setError('');
    try {
      const rhythm = await api<ContactRhythm>('/settings/contact-rhythm');
      let emailIndex = 0;
      setSteps(
        rhythm.steps.map((rhythmStep, index) => {
          const day = stepDayNumber(rhythm.steps, index);
          if (rhythmStep.channel === 'call') {
            return {
              channel: 'call',
              delay_days: rhythmStep.delay_days,
              send_time: '09:00',
              to: '{{contact_email}}',
              subject: '',
              html: '',
              attachments: [],
              ab_enabled: false,
              subject_b: '',
              html_b: '',
              title: 'Day ' + day + ' call',
              note: '',
            };
          }
          const starter = starterSteps[Math.min(emailIndex, starterSteps.length - 1)];
          emailIndex += 1;
          return {
            channel: 'email',
            delay_days: rhythmStep.delay_days,
            send_time: starter.send_time || '09:00',
            to: starter.to || '{{contact_email}}',
            subject: starter.subject || '',
            html: stepHtml(starter),
            attachments: [],
            ab_enabled: false,
            subject_b: '',
            html_b: '',
            title: '',
            note: '',
          };
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRhythmBusy(false);
    }
  }
  async function attach(i: number, files: File[]) {
    setUploading(i);
    setError('');
    try {
      for (const file of files) {
        const stored = await uploadEmailFile(projectId, file, 'attachment');
        setSteps((list) =>
          list.map((step, index) =>
            index === i ? { ...step, attachments: [...step.attachments, stored] } : step,
          ),
        );
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(null);
    }
  }
  async function generateWithAi() {
    setAiBusy(true);
    setError('');
    setAiNotes('');
    setAiVoiceFlags(null);
    try {
      const draft = await api<GeneratedFunnelDraft>(base + '/generate', {
        method: 'POST',
        body: json({
          ...(aiBrandId ? { brand_id: Number(aiBrandId) } : {}),
          service_focus: aiService,
          audience: (aiAudience || audience).trim(),
          angle: aiAngle,
          step_count: aiStepCount,
          include_ab_test: aiIncludeAb,
          greeting_style: aiGreeting,
          fit_band: fitBand,
        }),
      });
      setName(draft.name);
      if (draft.audience) setAudience(draft.audience);
      setFitBand(draft.fit_band);
      setSteps(
        draft.steps.map((step, idx) => ({
          channel: 'email',
          condition: idx > 0 ? 'if_no_reply' : undefined,
          delay_days: step.delay_days,
          send_time: step.send_time || '09:30',
          to: step.to || '{{contact_email}}',
          subject: step.subject || '',
          html: stepHtml(step),
          attachments: [],
          ab_enabled: stepHasVariantB(step),
          subject_b: step.subject_b || '',
          html_b: stepHtmlB(step),
          title: '',
          note: '',
        })),
      );
      setAiNotes(
        draft.notes ||
          'Sequence drafted from your project training. Review every message before saving.',
      );
      setAiVoiceFlags(draft.voice_flags ?? null);
      setAiOpen(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAiBusy(false);
    }
  }
  return (
    <Modal
      title={initial ? 'Edit sequence' : 'New sequence'}
      wide
      onClose={() => !busy && !aiBusy && onClose()}
    >
      <div className="funnel-ai-panel">
        <div className="funnel-ai-head">
          <div>
            <strong>
              <Sparkles size={15} /> Generate sequence with AI
            </strong>
            <small>
              Draft a multi-step sequence (with optional Step 1 A/B test) grounded in this project’s
              approved services. Nothing is saved or sent until you review and save.
            </small>
          </div>
          <TipButton
            tip="Show or hide AI drafting options."
            type="button"
            className="button secondary small"
            disabled={busy || aiBusy}
            onClick={() => setAiOpen((open) => !open)}
          >
            {aiOpen ? 'Hide options' : 'Generate with AI'}
          </TipButton>
        </div>
        {aiOpen && (
          <div className="funnel-ai-body">
            <div className="form-grid">
              {brands.length > 0 && (
                <label>
                  Brand voice kit
                  <select
                    value={aiBrandId}
                    disabled={aiBusy}
                    onChange={(e) => setAiBrandId(e.target.value)}
                  >
                    <option value="">Default brand</option>
                    {brands.map((b) => (
                      <option key={b.id} value={String(b.id)}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Service focus
                <select
                  value={aiService}
                  disabled={aiBusy}
                  onChange={(e) => setAiService(e.target.value)}
                >
                  <option value="">All project services</option>
                  {projectServices.map((svc) => (
                    <option key={svc} value={svc}>
                      {svc}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Outreach angle
                <select
                  value={aiAngle}
                  disabled={aiBusy}
                  onChange={(e) => setAiAngle(e.target.value as FunnelGenerateAngle)}
                >
                  {funnelGenerateAngles.map((a) => (
                    <option key={a} value={a}>
                      {funnelGenerateAngleLabels[a]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="form-grid">
              <label>
                Target audience or region
                <input
                  value={aiAudience}
                  disabled={aiBusy}
                  maxLength={300}
                  onChange={(e) => setAiAudience(e.target.value)}
                  placeholder="e.g. UAE real estate & construction SMBs with outdated websites"
                />
              </label>
              <div className="funnel-ai-inline">
                <label>
                  Emails
                  <select
                    value={aiStepCount}
                    disabled={aiBusy}
                    onChange={(e) => setAiStepCount(Number(e.target.value) as 1 | 2 | 3 | 4)}
                  >
                    <option value={4}>4 emails</option>
                    <option value={3}>3 emails</option>
                    <option value={2}>2 emails</option>
                    <option value={1}>1 email</option>
                  </select>
                </label>
                <label>
                  Greeting
                  <select
                    value={aiGreeting}
                    disabled={aiBusy}
                    onChange={(e) => setAiGreeting(e.target.value as FunnelGreetingStyle)}
                  >
                    <option value="named">Named person</option>
                    <option value="team">Company team (info@)</option>
                  </select>
                </label>
              </div>
            </div>
            <div className="funnel-ai-actions">
              <label className="funnel-ai-check">
                <input
                  type="checkbox"
                  checked={aiIncludeAb}
                  disabled={aiBusy}
                  onChange={(e) => setAiIncludeAb(e.target.checked)}
                />
                Include Step 1 A/B test (Variant B)
              </label>
              <ActionWithTip id="sequences.generate_ai">
                <button
                  type="button"
                  className="button primary small"
                  disabled={busy || aiBusy}
                  onClick={() => void generateWithAi()}
                >
                  {aiBusy ? <Spinner /> : <Sparkles size={14} />}
                  {aiBusy ? 'Drafting sequence…' : 'Generate sequence'}
                </button>
              </ActionWithTip>
            </div>
          </div>
        )}
        {aiNotes && (
          <div className="funnel-ai-notes" role="status">
            <div>
              <strong>AI draft ready:</strong> {aiNotes}
              <VoiceWarnings flags={aiVoiceFlags} />
            </div>
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setAiNotes('');
                setAiVoiceFlags(null);
              }}
              aria-label="Dismiss AI note"
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            onSaved(
              await api<Funnel>(base + (initial ? '/' + initial.id : ''), {
                method: initial ? 'PUT' : 'POST',
                body: json({
                  name,
                  audience,
                  fit_band: fitBand,
                  stop_on_reply: stopOnReply,
                  skip_weekends: skipWeekends,
                  track_opens: trackOpens,
                  steps: steps.map((step, index) => {
                    const cond = { condition: stepCondition(step, index) };
                    if (step.channel === 'call' || step.channel === 'task') {
                      return {
                        channel: step.channel,
                        ...cond,
                        delay_days: step.delay_days,
                        send_time: step.send_time?.trim() || '09:00',
                        title: step.title.trim(),
                        note: step.note.trim(),
                      };
                    }
                    if (step.channel === 'stop') {
                      return {
                        channel: 'stop' as const,
                        ...cond,
                        delay_days: step.delay_days,
                        send_time: '',
                        note: step.note.trim(),
                      };
                    }
                    const companyImage = step.html.includes(imageToken);
                    if (
                      companyImage &&
                      (index === 0 ||
                        step.html.split(imageToken).length !== 2 ||
                        !/>\s*{{company_image}}\s*</.test(step.html))
                    ) {
                      throw new Error(
                        'Step ' +
                          (index + 1) +
                          ' - Place one company image on its own line in a follow-up email.',
                      );
                    }
                    const textB = htmlToText(step.html_b).trim();
                    if (companyImage && step.ab_enabled && textB) {
                      throw new Error(
                        'Step ' +
                          (index + 1) +
                          ' - Clear the Variant B message before attaching a company image.',
                      );
                    }
                    const subjectB = step.subject_b.trim();
                    return {
                      channel: 'email' as const,
                      ...cond,
                      delay_days: step.delay_days,
                      send_time: step.send_time?.trim() || '',
                      to: step.to?.trim() || '{{contact_email}}',
                      subject: step.subject,
                      // The plain-text alternative travels with the rich text it came from.
                      body: htmlToText(step.html.replace(imageToken, '')).slice(0, 10000),
                      ...(companyImage ? { attach_company_image: true } : {}),
                      html: step.html,
                      template_id: step.template_id,
                      template_revision: step.template_revision,
                      attachment_ids: step.attachments.map((file) => file.id),
                      ...(step.ab_enabled && subjectB ? { subject_b: subjectB } : {}),
                      ...(step.ab_enabled && textB
                        ? { body_b: textB.slice(0, 10000), html_b: step.html_b }
                        : {}),
                    };
                  }),
                  ...(initial ? { revision: initial.revision } : {}),
                }),
              }),
            );
          } catch (error) {
            setError((error as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="form-grid">
          <label>
            Sequence name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={120}
              placeholder="UAE engineering introduction"
            />
          </label>
          <label>
            Audience or occasion
            <input
              value={audience}
              onChange={(e) => setAudience(e.target.value)}
              maxLength={500}
              placeholder="Industry, role, region or event"
            />
          </label>
        </div>
        <div className="form-grid">
          <label>
            Which companies is this sequence for?
            <select value={fitBand} onChange={(e) => setFitBand(e.target.value as FitBand)}>
              {(Object.keys(sequenceBandLabels) as FitBand[]).map((band) => (
                <option key={band} value={band}>
                  {sequenceBandLabels[band]}
                </option>
              ))}
            </select>
            <small>
              When someone emails a company, this sequence is suggested for companies in this
              fit-score band. They can still pick another.
            </small>
          </label>
          <label className="funnel-toggle">
            <span>
              <input
                type="checkbox"
                checked={stopOnReply}
                onChange={(e) => setStopOnReply(e.target.checked)}
              />
              Stop the sequence when the lead replies
            </span>
            <small>
              On: a reply received in this project’s mailbox cancels the remaining follow-ups. A
              bounce, an opt-out or a response you record always stops it.
            </small>
          </label>
        </div>
        <div className="form-grid">
          <label className="funnel-toggle">
            <span>
              <input
                type="checkbox"
                checked={skipWeekends}
                onChange={(e) => setSkipWeekends(e.target.checked)}
              />
              Skip weekends &amp; respect recipient hours
            </span>
            <small>
              On: Saturday and Sunday sends roll forward to Monday, and preferred send times adjust
              to the lead’s country time zone when known.
            </small>
          </label>
          <label className="funnel-toggle">
            <span>
              <input
                type="checkbox"
                checked={trackOpens}
                onChange={(e) => setTrackOpens(e.target.checked)}
              />
              Count opens
            </span>
            <small>
              Adds a 1×1 image to formatted emails (never plain text ones) to see when they are
              opened. {opensNote} Opening your own copy with images shown counts too. Link clicks
              follow the project setting.
            </small>
          </label>
        </div>
        <div className="funnel-steps-bar">
          <p className="muted">
            {steps.length>4 && <strong>Shorten this draft to four steps before starting. </strong>}
            Up to 4 steps: Step 1 is an email, and later steps can send email, create a call or task, or stop the sequence. Missing
            merge fields in email steps block enrollment.
          </p>
          <TipButton
            tip="Load the contact plan for this sequence."
            type="button"
            className="button secondary small"
            disabled={busy || aiBusy || rhythmBusy}
            onClick={() => void applyContactRhythm()}
          >
            {rhythmBusy ? <Spinner text="Loading rhythm…" /> : 'Start from the contact rhythm'}
          </TipButton>
        </div>
        {steps.map((step, i) => {
          const canRemove =
            steps.length > 1 &&
            (i > 0 ||
              ((steps[1]?.channel ?? 'email') === 'email' && !steps[1]?.html.includes(imageToken)));
          const conditionPicker = i > 0 && (
            <label>
              Run this step
              <select
                value={step.condition ?? ''}
                onChange={(e) =>
                  update(i, {
                    condition: e.target.value === 'if_no_reply' ? 'if_no_reply' : undefined,
                  })
                }
              >
                <option value="">Always while the sequence is active</option>
                <option value="if_no_reply">Only if there is no reply</option>
              </select>
            </label>
          );
          if (step.channel === 'stop') {
            return (
              <fieldset className="form-fieldset funnel-call-fieldset" key={i}>
                <legend className="funnel-step-legend">
                  <OctagonX size={13} aria-hidden="true" />
                  {'Step ' + (i + 1) + ' · Stop sequence'}
                </legend>
                {conditionPicker}
                <div className="funnel-schedule">
                  <label>
                    Days after the previous step
                    <input
                      type="number"
                      min={1}
                      max={90}
                      required
                      value={step.delay_days}
                      onChange={(e) => update(i, { delay_days: Number(e.target.value) })}
                    />
                  </label>
                  {canRemove && (
                    <button
                      type="button"
                      className="icon-button danger"
                      aria-label={'Remove step ' + (i + 1)}
                      onClick={() => setSteps((list) => list.filter((_, n) => n !== i))}
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
                <label>
                  Stop note (optional)
                  <input
                    maxLength={500}
                    value={step.note}
                    placeholder="e.g. No reply after final touch — closing sequence"
                    onChange={(e) => update(i, { note: e.target.value })}
                  />
                </label>
                {errorStepIndex === i && <Alert>{error}</Alert>}
              </fieldset>
            );
          }
          if (step.channel === 'task') {
            return (
              <fieldset className="form-fieldset funnel-call-fieldset" key={i}>
                <legend className="funnel-step-legend">
                  <CheckSquare size={13} aria-hidden="true" />
                  {'Step ' + (i + 1) + ' · Create a task'}
                </legend>
                {conditionPicker}
                <div className="funnel-schedule">
                  <label>
                    Days after the previous step
                    <input
                      type="number"
                      min={1}
                      max={90}
                      required
                      value={step.delay_days}
                      onChange={(e) => update(i, { delay_days: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    Due time
                    <input
                      type="time"
                      value={step.send_time || '09:00'}
                      onChange={(e) => update(i, { send_time: e.target.value })}
                    />
                  </label>
                  {canRemove && (
                    <button
                      type="button"
                      className="icon-button danger"
                      aria-label={'Remove step ' + (i + 1)}
                      onClick={() => setSteps((list) => list.filter((_, n) => n !== i))}
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
                <label>
                  Task title
                  <input
                    value={step.title}
                    required
                    minLength={3}
                    maxLength={120}
                    placeholder="e.g. Check company LinkedIn update before next touch"
                    onChange={(e) => update(i, { title: e.target.value })}
                  />
                </label>
                <label>
                  Note (optional)
                  <textarea
                    rows={2}
                    maxLength={500}
                    value={step.note}
                    placeholder="Short reminder for the owner of this company"
                    onChange={(e) => update(i, { note: e.target.value })}
                  />
                </label>
                {errorStepIndex === i && <Alert>{error}</Alert>}
              </fieldset>
            );
          }
          if (step.channel === 'call') {
            return (
              <fieldset className="form-fieldset funnel-call-fieldset" key={i}>
                <legend className="funnel-step-legend">
                  <Phone size={13} aria-hidden="true" />
                  {'Step ' + (i + 1) + ' · Call task'}
                </legend>
                {conditionPicker}
                <div className="funnel-schedule">
                  <label>
                    Days after the previous step
                    <input
                      type="number"
                      min={1}
                      max={90}
                      required
                      value={step.delay_days}
                      onChange={(e) => update(i, { delay_days: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    Due date
                    <input
                      type="date"
                      value={localDateOffset(step.delay_days)}
                      min={localDateOffset(1)}
                      onChange={(e) =>
                        update(i, { delay_days: daysFromLocalDate(e.target.value, 1) })
                      }
                    />
                  </label>
                  <label>
                    Due time
                    <input
                      type="time"
                      value={step.send_time || '09:00'}
                      onChange={(e) => update(i, { send_time: e.target.value })}
                    />
                  </label>
                  {canRemove && (
                    <button
                      type="button"
                      className="icon-button danger"
                      aria-label={'Remove step ' + (i + 1)}
                      onClick={() => setSteps((list) => list.filter((_, n) => n !== i))}
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
                <label>
                  What to do
                  <input
                    value={step.title}
                    required
                    minLength={3}
                    maxLength={120}
                    placeholder="e.g. Call to follow up on Day 1 email"
                    onChange={(e) => update(i, { title: e.target.value })}
                  />
                </label>
                <label>
                  Script hint
                  <textarea
                    rows={2}
                    maxLength={500}
                    value={step.note}
                    placeholder="Short reminder for the person making the call (optional)"
                    onChange={(e) => update(i, { note: e.target.value })}
                  />
                </label>
                <small className="funnel-call-opener-note">
                  The company’s call opener from its check also shows on the task.
                </small>
                {errorStepIndex === i && <Alert>{error}</Alert>}
              </fieldset>
            );
          }
          const companyImage = step.html.includes(imageToken);
          const hasBodyB = step.ab_enabled && !!htmlToText(step.html_b).trim();
          const step1Guard =
            i === 0
              ? (() => {
                  const plain = htmlToText(step.html);
                  const nodes = parseEmailHtml(step.html, { projectId });
                  return {
                    wordCount: countWords(plain),
                    problems: firstEmailProblems(
                      {
                        subject: step.subject,
                        text: plain,
                        html: step.html,
                        attachments: step.attachments.length,
                        inline_images: countImagesInNodes(nodes),
                        designed: false,
                      },
                      { allowMergeTags: true, rules: project },
                    ),
                  };
                })()
              : null;
          const step1BGuard =
            i === 0 && step.ab_enabled && (step.subject_b.trim() || step.html_b.trim())
              ? (() => {
                  const htmlB = step.html_b.trim() ? step.html_b : step.html;
                  const plainB = htmlToText(htmlB);
                  const nodesB = parseEmailHtml(htmlB, { projectId });
                  return {
                    wordCount: countWords(plainB),
                    problems: firstEmailProblems(
                      {
                        subject: step.subject_b.trim() || step.subject,
                        text: plainB,
                        html: htmlB,
                        attachments: step.attachments.length,
                        inline_images: countImagesInNodes(nodesB),
                        designed: false,
                      },
                      { allowMergeTags: true, rules: project },
                    ),
                  };
                })()
              : null;
          return (
            <fieldset className="form-fieldset" key={i}>
              <legend>
                {'Step ' + (i + 1) + ' · Email'}
              </legend>
              {conditionPicker}
              <label>
                To (Recipient)
                <input
                  value={step.to}
                  maxLength={200}
                  placeholder="{{contact_email}}"
                  onChange={(e) => update(i, { to: e.target.value })}
                />
                <small>
                  Default is {'{{contact_email}}'}. You can use another merge field or a fixed
                  address.
                </small>
              </label>
              <div
                className="funnel-template-picker"
                ref={templateMenu === i ? templateMenuRef : undefined}
              >
                <span className="field-label">Start from a template</span>
                <div className="funnel-template-trigger-wrap">
                  <TipButton
                    tip="Browse templates for this step."
                    type="button"
                    className="button secondary funnel-template-trigger"
                    aria-haspopup="listbox"
                    aria-expanded={templateMenu === i}
                    onClick={() => setTemplateMenu((open) => (open === i ? null : i))}
                  >
                    <span>Choose a saved or starter template…</span>
                    <ChevronDown size={15} />
                  </TipButton>
                  {templateMenu === i && (
                    <div className="funnel-template-menu" role="listbox">
                      {templates.length ? (
                        [...templates].sort(funnelTemplateOrder).map((template) => (
                          <TipButton
                            tip="Use this template for the sequence step."
                            key={template.id}
                            type="button"
                            role="option"
                            onClick={() => {
                              update(i, {
                                template_id: template.custom
                                  ? Number(String(template.id).replace('project-', ''))
                                  : undefined,
                                template_revision: template.revision,
                                subject: template.subject,
                                html: template.html || blocksToHtml(template.blocks),
                              });
                              setTemplateMenu(null);
                            }}
                          >
                            {template.name}
                          </TipButton>
                        ))
                      ) : (
                        <p className="muted">No templates available yet.</p>
                      )}
                    </div>
                  )}
                </div>
                <small>
                  Copies the template’s subject and message, images included. Review it before saving.
                </small>
              </div>
              <div className="funnel-schedule">
                <label>
                  {i === 0 ? 'Days after enrollment' : 'Days after the previous step'}
                  <input
                    type="number"
                    min={i ? 1 : 0}
                    max={90}
                    required
                    value={step.delay_days}
                    onChange={(e) => update(i, { delay_days: Number(e.target.value) })}
                  />
                </label>
                <label>
                  Send date
                  <input
                    type="date"
                    value={localDateOffset(step.delay_days)}
                    min={localDateOffset(i ? 1 : 0)}
                    onChange={(e) =>
                      update(i, { delay_days: daysFromLocalDate(e.target.value, i ? 1 : 0) })
                    }
                  />
                </label>
                <label>
                  Send time
                  <input
                    type="time"
                    value={step.send_time || '09:00'}
                    onChange={(e) => update(i, { send_time: e.target.value })}
                  />
                </label>
                {canRemove && (
                  <button
                    type="button"
                    className="icon-button danger"
                    aria-label={'Remove step ' + (i + 1)}
                    onClick={() => setSteps((list) => list.filter((_, n) => n !== i))}
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </div>
              <small className="funnel-schedule-hint">
                Sequences stay relative to each enrollment. The date is a planner for “if enrolled
                today”; the time is when the message may leave on its due day. When a lead starts this
                campaign from its Email tab, the sender picks each follow-up’s date and time.
              </small>
              <label>
                Subject
                <input
                  value={step.subject}
                  required
                  maxLength={200}
                  onChange={(e) => update(i, { subject: e.target.value })}
                />
              </label>
              <RichEmailEditor
                label={'Message ' + (i + 1)}
                value={step.html}
                onChange={(html) => update(i, { html })}
                projectId={projectId}
                mergeFields={mergeFields} dnaQuestions={dnaQuestions}
                onError={setError}
              />
              {step1Guard && (
                <FirstEmailChecklist
                  firstEmail rules={project}
                  wordCount={step1Guard.wordCount}
                  problems={step1Guard.problems}
                />
              )}
              {i > 0 && (
                <div className="funnel-ab-section">
                  <label className="funnel-ab-toggle">
                    <input
                      type="checkbox"
                      checked={companyImage}
                      disabled={!companyImage && hasBodyB}
                      onChange={(e) =>
                        update(i, {
                          html: e.target.checked
                            ? step.html + imageParagraph
                            : step.html.replaceAll(imageParagraph, '').replaceAll(imageToken, ''),
                        })
                      }
                    />
                    Attach company image
                  </label>
                  <small className="funnel-ab-hint">
                    {hasBodyB
                      ? 'Clear the Variant B message to use a company image. You can keep its subject.'
                      : 'Each company gets its own image. If it cannot be made, this email waits.'}
                  </small>
                </div>
              )}
              <div className="funnel-ab-section">
                <label className="funnel-ab-toggle">
                  <input
                    type="checkbox"
                    checked={step.ab_enabled}
                    onChange={(e) => update(i, { ab_enabled: e.target.checked })}
                  />
                  <Split size={14} aria-hidden="true" />
                  Add A/B test variant B
                </label>
                {step.ab_enabled && (
                  <div className="funnel-ab-editor">
                    <small className="funnel-ab-hint">
                      Enrolled leads split 50/50 between Variant A and Variant B. Any blank field
                      falls back to Variant A. Merge fields in both variants are validated before
                      enrollment.
                    </small>
                    <label>
                      Subject B
                      <input
                        value={step.subject_b}
                        maxLength={200}
                        placeholder="Alternative subject line for Variant B (optional)"
                        onChange={(e) => update(i, { subject_b: e.target.value })}
                      />
                    </label>
                    {companyImage && !hasBodyB ? (
                      <small className="funnel-ab-hint">
                        Variant B uses the same message and company image.
                      </small>
                    ) : (
                      <RichEmailEditor
                        label={'Message ' + (i + 1) + ' — Variant B (optional)'}
                        value={step.html_b}
                        onChange={(html_b) => update(i, { html_b })}
                        projectId={projectId}
                        mergeFields={mergeFields} dnaQuestions={dnaQuestions}
                        onError={setError}
                      />
                    )}
                    {step1BGuard && (
                      <FirstEmailChecklist
                        firstEmail rules={project}
                        wordCount={step1BGuard.wordCount}
                        problems={step1BGuard.problems}
                      />
                    )}
                  </div>
                )}
              </div>
              <div className="funnel-attachments">
                <label className="button secondary small funnel-attach">
                  <Paperclip size={14} />
                  {uploading === i ? 'Uploading…' : 'Attach files'}
                  <input
                    type="file"
                    multiple
                    hidden
                    accept={attachmentAccept}
                    disabled={uploading !== null}
                    onChange={(e) => {
                      const files = [...(e.target.files || [])];
                      e.target.value = '';
                      void attach(i, files);
                    }}
                  />
                </label>
                {step.attachments.map((file) => (
                  <span key={file.id} className="funnel-file">
                    <Paperclip size={12} />
                    {file.filename}
                    <small>{formatSize(file.size)}</small>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={'Remove ' + file.filename}
                      onClick={() =>
                        update(i, {
                          attachments: step.attachments.filter((item) => item.id !== file.id),
                        })
                      }
                    >
                      <X size={13} />
                    </button>
                  </span>
                ))}
              </div>
              {errorStepIndex === i && <Alert>{error}</Alert>}
            </fieldset>
          );
        })}
        {steps.length < 4 && steps[steps.length - 1]?.channel !== 'stop' && (
          <div className="funnel-add-step" ref={addMenuRef}>
            <TipButton
              tip="Add a follow-up for companies that have not replied."
              type="button"
              className="button secondary"
              aria-haspopup="menu"
              aria-expanded={addMenuOpen}
              onClick={() => setAddMenuOpen((open) => !open)}
            >
              <Plus size={15} />
              Add step (if no reply)
              <ChevronDown size={14} />
            </TipButton>
            {addMenuOpen && (
              <div className="funnel-add-step-menu" role="menu">
                <TipButton
                  tip="Set this step to send an email."
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setSteps((list) => {
                      const emailCount = list.filter((s) => s.channel === 'email').length;
                      const starter = starterSteps[Math.min(emailCount, starterSteps.length - 1)];
                      return [
                        ...list,
                        {
                          channel: 'email',
                          condition: list.length > 0 ? 'if_no_reply' : undefined,
                          delay_days: list.length === 0 ? 0 : 2,
                          send_time: starter.send_time || '09:00',
                          to: starter.to || '{{contact_email}}',
                          subject: starter.subject || '',
                          html: stepHtml(starter),
                          attachments: [],
                          ab_enabled: false,
                          subject_b: '',
                          html_b: '',
                          title: '',
                          note: '',
                        },
                      ];
                    });
                    setAddMenuOpen(false);
                  }}
                >
                  <Mail size={14} aria-hidden="true" />
                  Send email
                </TipButton>
                <TipButton
                  tip="Set this step to create a call reminder."
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setSteps((list) => {
                      const nextDelay = 1;
                      const nextDay = stepDayNumber([...list, { delay_days: nextDelay }], list.length);
                      return [
                        ...list,
                        {
                          channel: 'call',
                          condition: 'if_no_reply',
                          delay_days: nextDelay,
                          send_time: '09:00',
                          to: '{{contact_email}}',
                          subject: '',
                          html: '',
                          attachments: [],
                          ab_enabled: false,
                          subject_b: '',
                          html_b: '',
                          title: 'Day ' + nextDay + ' call',
                          note: '',
                        },
                      ];
                    });
                    setAddMenuOpen(false);
                  }}
                >
                  <Phone size={14} aria-hidden="true" />
                  Create a call task
                </TipButton>
                <TipButton
                  tip="Set this step to assign a task."
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setSteps((list) => [
                      ...list,
                      {
                        channel: 'task',
                        condition: 'if_no_reply',
                        delay_days: 2,
                        send_time: '09:00',
                        to: '{{contact_email}}',
                        subject: '',
                        html: '',
                        attachments: [],
                        ab_enabled: false,
                        subject_b: '',
                        html_b: '',
                        title: 'Follow-up research task',
                        note: '',
                      },
                    ]);
                    setAddMenuOpen(false);
                  }}
                >
                  <CheckSquare size={14} aria-hidden="true" />
                  Create a task
                </TipButton>
                <TipButton
                  tip="End the sequence at this step."
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setSteps((list) => [
                      ...list,
                      {
                        channel: 'stop',
                        condition: 'if_no_reply',
                        delay_days: 3,
                        send_time: '',
                        to: '{{contact_email}}',
                        subject: '',
                        html: '',
                        attachments: [],
                        ab_enabled: false,
                        subject_b: '',
                        html_b: '',
                        title: '',
                        note: 'Stopped automatically after no reply.',
                      },
                    ]);
                    setAddMenuOpen(false);
                  }}
                >
                  <OctagonX size={14} aria-hidden="true" />
                  Stop sequence
                </TipButton>
              </div>
            )}
          </div>
        )}
        {error && (isGateMessage(error) ? <GateLock message={error} /> : <Alert>{error}</Alert>)}
        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <ActionWithTip id="sequences.save">
            <button className="button primary" disabled={busy || uploading !== null}>
              {busy ? <Spinner /> : 'Save draft'}
            </button>
          </ActionWithTip>
        </div>
      </form>
    </Modal>
  );
}

export function EnrollmentPicker({
  projectId,
  funnel: preset,
  leadIds,
  onClose,
  onSaved,
}: {
  projectId: number;
  funnel?: Funnel;
  leadIds?: number[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const base = '/projects/' + projectId;
  const [people, setPeople] = useState<LeadContact[]>([]);
  const [funnels, setFunnels] = useState<Funnel[]>(preset ? [preset] : []),
    [funnelId, setFunnelId] = useState(preset?.id || 0);
  const [leads, setLeads] = useState<Lead[]>([]),
    [chosen, setChosen] = useState<number[]>(leadIds || []),
    [search, setSearch] = useState('');
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<{
    to: string;
    subject: string;
    body: string;
    /** The rendered email for a designed message; empty for a plain-text one. */
    html: string;
  } | null>(null);
  const active = funnels.find((f) => f.id === funnelId);
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      setLoading(true);
      Promise.all([
        api<{ funnels: Funnel[] }>(base + '/funnels'),
        leadIds
          ? Promise.resolve({ leads: [] })
          : api<{ leads: Lead[] }>(
              base + '/leads?status=QUALIFIED&page_size=50&search=' + encodeURIComponent(search),
            ),
      ])
        .then(([fs, ls]) => {
          if (!cancelled) {
            setFunnels(fs.funnels);
            setLeads(ls.leads);
          }
        })
        .catch((e) => {
          if (!cancelled) setError(e.message);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [base, search, leadIds]);
  return (
    <Modal title="Add qualified companies to a sequence" onClose={() => !busy && onClose()} wide>
      <div className="form-stack">
        {error && (isGateMessage(error) ? <GateLock message={error} /> : <Alert>{error}</Alert>)}
        <label>
          Sequence
          <select
            value={funnelId}
            onChange={(e) => {
              setPeople([]);
              setFunnelId(Number(e.target.value));
              setPreview(null);
            }}
          >
            <option value={0}>Choose a sequence</option>
            {funnels.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name} · {label(f.status)}
              </option>
            ))}
          </select>
        </label>
        {!loading && !funnels.length && <p>Create a sequence under Sequences first.</p>}
        {!leadIds && (
          <>
            <label>
              Find qualified leads
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search company, industry or location"
              />
            </label>
            {loading ? (
              <Spinner />
            ) : (
              <div className="funnel-candidates">
                {leads.length ? (
                  leads.map((lead) => (
                    <label className="checkbox-label" key={lead.id}>
                      <input
                        type="checkbox"
                        checked={chosen.includes(lead.id)}
                        disabled={
                          lead.stale ||
                          isLeadLocked(lead) ||
                          (chosen.length >= 100 && !chosen.includes(lead.id))
                        }
                        onChange={(e) => {
                          setPreview(null);
                          setPeople([]);
                          setChosen((list) =>
                            e.target.checked
                              ? [...list, lead.id]
                              : list.filter((id) => id !== lead.id),
                          );
                        }}
                      />
                      <span>
                        <strong>{lead.name}</strong>
                        <small>
                          {isLeadLocked(lead)
                            ? lockMessageFor(lead)
                            : lead.stale
                              ? 'Needs requalification'
                              : lead.contact_email || 'Select to choose saved contacts'}
                        </small>
                      </span>
                    </label>
                  ))
                ) : (
                  <p>No qualified leads match. Qualify leads in Lead research first.</p>
                )}
              </div>
            )}
            <small>Showing up to 50 matches. Refine the search to find more leads.</small>
          </>
        )}
        {chosen.length === 1 && active?.status === 'ACTIVE' && (
          <>
            <ContactPicker
              key={chosen[0]}
              base={base + '/leads/' + chosen[0]}
              disabled={busy}
              preselect
              selected={people}
              onChange={(rows) => {
                setPeople(rows);
                setPreview(null);
              }}
            />
            <small>
              {people.length
                ? 'Only the selected contacts will join.'
                : 'Leave contacts unchecked to use the company’s best saved address.'}
            </small>
          </>
        )}
        <p>
          {chosen.length} selected. Each needs a current qualification and email address. Existing
          enrollments are skipped. If a lead has conflicting or missing data, no new enrollments are
          saved.
        </p>
        {active?.status === 'ACTIVE' && (
          <Alert>
            This sequence is active. Enrolled companies become eligible for delivery at their
            scheduled time.
          </Alert>
        )}
        {preview && (
          <div className="funnel-preview">
            <small>To: {preview.to}</small>
            <strong>{preview.subject}</strong>
            {preview.html ? (
              <div className="preview-frame desktop">
                {/* Sandboxed with no allow-scripts: the rendered email displays, it never executes. */}
                <iframe title="Message preview" sandbox="" srcDoc={preview.html} />
              </div>
            ) : (
              <p className="preserve-text">{preview.body}</p>
            )}
            <small>
              The sender signature, copy recipient and unsubscribe footer are added at delivery.
            </small>
          </div>
        )}
        <div className="form-actions">
          <button className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <TipButton
            tip="See how the first message will look."
            className="button secondary"
            disabled={busy || !active || !chosen.length}
            onClick={async () => {
              setBusy(true);
              setError('');
              try {
                setPreview(
                  await api(base + '/funnels/' + funnelId + '/preview', {
                    method: 'POST',
                    body: json({ lead_id: chosen[0], contact_id: people[0]?.id, step: 0 }),
                  }),
                );
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Preview first email
          </TipButton>
          <ActionWithTip id="sequences.enroll">
            <button
              className="button primary"
              disabled={busy || !active || !chosen.length}
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  const result = await api<{ enrolled: number; skipped: number }>(
                    base + '/funnels/' + funnelId + '/enrollments',
                    {
                      method: 'POST',
                      body: json({
                        lead_ids: chosen,
                        contact_ids: people.length ? people.map((c) => c.id) : undefined,
                      }),
                    },
                  );
                  onSaved(
                    result.enrolled + ' enrolled; ' + result.skipped + ' already in this sequence.',
                  );
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? <Spinner /> : 'Confirm enrollment'}
            </button>
          </ActionWithTip>
        </div>
      </div>
    </Modal>
  );
}

function FunnelQueue({
  projectId,
  funnel,
  refresh,
  onChange,
}: {
  projectId: number;
  funnel: Funnel;
  refresh: number;
  onChange: () => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [rawRows, setRows] = useState<Enrollment[]>([]),
    [page, setPage] = useState(1),
    [rawTotal, setTotal] = useState(0),
    [loadedScope, setLoadedScope] = useState(''),
    [loading, setLoading] = useState(true),
    [loadError, setLoadError] = useState(''),
    [retryKey, setRetryKey] = useState(0),
    [error, setError] = useState('');
  const queueScope = `${projectId}:${funnel.id}:${page}`;
  const loaded = loadedScope === queueScope;
  const rows = loaded ? rawRows : [];
  const total = loaded ? rawTotal : 0;
  const activeReq = useRef<AbortController | null>(null);
  const prevQueueScope = useRef(queueScope);
  const [outcomeFor, setOutcomeFor] = useState<Enrollment | null>(null),
    [pauseFor, setPauseFor] = useState<Enrollment | null>(null),
    [pauseDate, setPauseDate] = useState(''),
    [pauseReason, setPauseReason] = useState(''),
    [pauseBusy, setPauseBusy] = useState(false),
    [tick, setTick] = useState(0);

  const [unconfirmed, setUnconfirmed] = useState<{ id: number; email: string }>();
  type StepPreview = { approval: string; to: string; subject: string; text: string };
  const [review, setReview] = useState<StepPreview & { row: Enrollment; scope: string }>();
  async function approveStep(row: Enrollment, approval?: string) {
    if (readOnly) return;
    const path =
      '/projects/' + projectId + '/funnels/' + funnel.id + '/enrollments/' + row.id + '/approve';
    setError('');
    try {
      setUnconfirmed(undefined);
      if (approval) {
        setReview(undefined);
        await api(path, { method: 'POST', body: json({ approval }) });
        setTick((n) => n + 1);
        return;
      }
      const preview = await api<StepPreview | { reason: string; to: string }>(path, {
        method: 'POST',
        body: json({}),
      });
      if ('reason' in preview) {
        setUnconfirmed({ id: row.id, email: preview.to });
        return setError(preview.reason);
      }
      setReview({ ...preview, row, scope: queueScope });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function pauseEnrollment(e: React.FormEvent) {
    e.preventDefault();
    if (!pauseFor || readOnly) return;
    setPauseBusy(true);
    setError('');
    try {
      await api(
        `/projects/${projectId}/funnels/${funnel.id}/enrollments/${pauseFor.id}/pause`,
        {
          method: 'POST',
          body: json({
            until: pauseDate.trim() ? pauseDate.trim() : null,
            reason: pauseReason.trim(),
          }),
        },
      );
      setPauseFor(null);
      setPauseDate('');
      setPauseReason('');
      onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPauseBusy(false);
    }
  }

  async function resumeEnrollment(row: Enrollment) {
    if (readOnly) return;
    setPauseBusy(true);
    setError('');
    try {
      await api(
        `/projects/${projectId}/funnels/${funnel.id}/enrollments/${row.id}/resume`,
        { method: 'POST' },
      );
      onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPauseBusy(false);
    }
  }
  useEffect(() => {
    const timer = setInterval(() => {
      if (!activeReq.current) setTick((n) => n + 1);
    }, 30000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (prevQueueScope.current !== queueScope) {
      prevQueueScope.current = queueScope;
      setLoadError('');
    }
    const controller = startRequest(activeReq);
    setLoading(true);
    api<{ enrollments: Enrollment[]; total: number }>(
      '/projects/' + projectId + '/funnels/' + funnel.id + '/enrollments?page=' + page,
      { signal: controller.signal },
    )
      .then((data) => {
        if (activeReq.current === controller) {
          setRows(data.enrollments);
          setTotal(data.total);
          setLoadedScope(queueScope);
          setLoadError('');
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted && activeReq.current === controller) setLoadError(e.message);
      })
      .finally(() => {
        if (endRequest(activeReq, controller)) setLoading(false);
      });
    return () => {
      controller.abort();
      endRequest(activeReq, controller);
    };
  }, [projectId, funnel.id, refresh, tick, page, retryKey, queueScope]);
  return (
    <section className="panel funnel-queue">
      <div className="section-title">
        <h2>
          Delivery queue {loaded && <span>{total}</span>}
        </h2>
        <TipButton tip="Reload the latest sequence activity." className="text-button" onClick={onChange}>
          Refresh
        </TipButton>
      </div>
      <p className="muted">
        Replies arrive in this project’s mailbox. Record a reply, conversion or stop below to cancel
        further follow-ups. The qualification decision stays unchanged.
      </p>
      {error && <Alert>{error}</Alert>}
      {loadError && rows.length > 0 && (
        <ListLoadError
          what="delivery queue"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setRetryKey((n) => n + 1);
          }}
        />
      )}
      {loading && !loaded ? (
        <Spinner text="Loading delivery queue…" />
      ) : loadError && !rows.length ? (
        <ListLoadError
          what="delivery queue"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setRetryKey((n) => n + 1);
          }}
        />
      ) : rows.length ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Lead</th>
                <th>Progress</th>
                <th>Next delivery</th>
                <th>Outcome</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <strong>{row.lead_name}</strong>
                    {funnelHasAbTest(funnel.steps) && row.variant && (
                      <span className="funnel-variant-pill">Variant {row.variant}</span>
                    )}
                    <small className="table-subtext">{row.recipient}</small>
                  </td>
                  <td>
                    {row.stop_cause === 'BOUNCED' ? (
                      <Badge value="blocked">Bounced</Badge>
                    ) : row.paused ? (
                      <Badge tone="warning">Paused</Badge>
                    ) : (
                      <Badge value={row.status} />
                    )}
                    <small className="table-subtext">
                      {row.next_step} / {funnel.steps.length} steps
                    </small>
                  </td>
                  <td>
                    {row.status === 'QUEUED' ? (
                      row.paused ? (
                        <>
                          {row.paused_until
                            ? 'Paused until ' + new Date(row.paused_until).toLocaleDateString()
                            : 'Paused indefinitely'}
                          {row.pause_reason && (
                            <small className="table-subtext">{row.pause_reason}</small>
                          )}
                        </>
                      ) : (
                        <>
                          {funnel.status === 'ACTIVE'
                            ? new Date(row.next_send_at).toLocaleString()
                            : 'Waiting for sequence to start'}
                        </>
                      )
                    ) : (
                      row.reason || '—'
                    )}
                  </td>
                  <td>
                    <div className="c4-row-actions">
                      {!readOnly && unconfirmed?.id === row.id && (
                        <ConfirmAddress
                          base={'/projects/' + projectId + '/leads/' + row.lead_id}
                          email={unconfirmed.email}
                          refresh={() => void approveStep(row)}
                        />
                      )}
                      {row.status === 'QUEUED' && !row.paused && !isNonEmailStep(funnel.steps[row.next_step]) && (
                        <button
                          type="button"
                          className="button secondary small"
                          disabled={readOnly || funnel.status !== 'ACTIVE'}
                          onClick={() => void approveStep(row)}
                        >
                          {row.approved_step === row.next_step ? 'Approved' : 'Review and approve email'}
                        </button>
                      )}
                      {row.status === 'QUEUED' &&
                        (row.paused ? (
                          <ActionWithTip id="sequences.resume_company">
                            <button
                              type="button"
                              className="button secondary small"
                              disabled={readOnly || pauseBusy}
                              title={readOnly ? readOnlyTip : 'Resume this company now'}
                              onClick={() => void resumeEnrollment(row)}
                            >
                              <Play size={12} /> Resume early
                            </button>
                          </ActionWithTip>
                        ) : (
                          <ActionWithTip id="sequences.pause_company">
                            <button
                              type="button"
                              className="button secondary small"
                              disabled={readOnly || pauseBusy}
                              title={readOnly ? readOnlyTip : 'Pause only this company'}
                              onClick={() => {
                                setPauseFor(row);
                                setPauseDate('');
                                setPauseReason('');
                              }}
                            >
                              <Pause size={12} /> Pause
                            </button>
                          </ActionWithTip>
                        ))}
                      <ActionWithTip id="company.outcome_save">
                        <button
                          className="button secondary small"
                          disabled={readOnly}
                          title={readOnly ? readOnlyTip : undefined}
                          onClick={() => setOutcomeFor(row)}
                        >
                          Record response / stop
                        </button>
                      </ActionWithTip>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">No leads enrolled yet.</p>
      )}
      {loaded ? (
        <div className="table-footer">
          <span>{total} enrollments</span>
          <button
            className="button secondary small"
            disabled={page === 1}
            onClick={() => setPage((n) => n - 1)}
          >
            Previous
          </button>
          <span>Page {page}</span>
          <button
            className="button secondary small"
            disabled={page * 50 >= total}
            onClick={() => setPage((n) => n + 1)}
          >
            Next
          </button>
        </div>
      ) : (
        page > 1 &&
        loadError && (
          <div className="table-footer">
            <button
              className="button secondary small"
              disabled={loading}
              onClick={() => setPage((n) => n - 1)}
            >
              Previous
            </button>
            <span>Page {page}</span>
          </div>
        )
      )}
      {!readOnly && review?.scope === queueScope && (
        <Modal title="Review sequence email" onClose={() => setReview(undefined)} wide>
          <div className="form-stack" style={{ overflowWrap: 'anywhere' }}>
            <p>To {review.to}</p>
            <strong>{review.subject}</strong>
            <p style={{ whiteSpace: 'pre-wrap' }}>{review.text}</p>
            <div className="form-actions">
              <button type="button" className="button secondary" onClick={() => setReview(undefined)}>
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                onClick={() => void approveStep(review.row, review.approval)}
              >
                Approve email
              </button>
            </div>
          </div>
        </Modal>
      )}
      {pauseFor && (
        <Modal
          title={'Pause sequence for ' + pauseFor.lead_name}
          onClose={() => !pauseBusy && setPauseFor(null)}
        >
          <form className="form-stack" onSubmit={(e) => void pauseEnrollment(e)}>
            <p className="muted">
              Only {pauseFor.lead_name} is paused — every other company in this sequence keeps
              running. An unsubscribe or hard bounce still stops it.
            </p>
            <label>
              Resume on date (leave blank to pause indefinitely)
              <input
                type="date"
                value={pauseDate}
                min={localDateOffset(1)}
                onChange={(e) => setPauseDate(e.target.value)}
              />
            </label>
            <label>
              Reason (optional)
              <input
                maxLength={300}
                placeholder="e.g. Prospect asked to reconnect after trade show"
                value={pauseReason}
                onChange={(e) => setPauseReason(e.target.value)}
              />
            </label>
            <div className="form-actions">
              <button
                type="button"
                className="button secondary"
                disabled={pauseBusy}
                onClick={() => setPauseFor(null)}
              >
                Cancel
              </button>
              <ActionWithTip id="sequences.pause_company">
                <button type="submit" className="button primary" disabled={pauseBusy}>
                  {pauseBusy ? 'Pausing…' : 'Pause company'}
                </button>
              </ActionWithTip>
            </div>
          </form>
        </Modal>
      )}
      {outcomeFor && (
        <Modal title={'Response from ' + outcomeFor.lead_name} onClose={() => setOutcomeFor(null)}>
          <OutreachOutcomeForm
            base={'/projects/' + projectId + '/leads/' + outcomeFor.lead_id}
            onSaved={() => {
              setOutcomeFor(null);
              onChange();
            }}
          />
        </Modal>
      )}
    </section>
  );
}

export function OutreachOutcomeForm({
  base,
  lead,
  onSaved,
}: {
  base: string;
  lead?: Lead;
  onSaved: () => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [outcome, setOutcome] = useState<OutreachOutcome>('REPLIED'),
    [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const stepErrorMatch = /^Message\s+(\d+)\s+[—-]\s+/i.exec(error);
  const errorStepIndex = stepErrorMatch ? Number(stepErrorMatch[1]) - 1 : -1;
  return (
    <div className="form-stack">
      <h3>Response & email preferences</h3>
      {lead && (
        <p>
          Current outcome: <strong>{label(lead.outreach_status || 'NOT_CONTACTED')}</strong>
        </p>
      )}
      <p className="muted">
        Record replies from this project’s mailbox here to stop further funnel emails. Unsubscribe
        also blocks individual emails, even if this address is imported again.
      </p>
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            await api(base + '/outreach-events', {
              method: 'POST',
              body: json({ outcome, notes }),
            });
            setNotes('');
            onSaved();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Outcome
          <select value={outcome} onChange={(e) => setOutcome(e.target.value as OutreachOutcome)}>
            {(['REPLIED', 'INTERESTED', 'CONVERTED', 'STOPPED', 'UNSUBSCRIBED'] as const).map(
              (value) => (
                <option key={value} value={value}>
                  {label(value)}
                </option>
              ),
            )}
          </select>
        </label>
        <label>
          Notes
          <textarea
            required
            minLength={5}
            maxLength={2000}
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="What did the recipient say?"
          />
        </label>
        {error && (isGateMessage(error) ? <GateLock message={error} /> : <Alert>{error}</Alert>)}
        <ActionWithTip id="company.outcome_save">
          <button
            className="button primary"
            disabled={readOnly || busy}
            title={readOnly ? readOnlyTip : undefined}
          >
            {busy ? <Spinner /> : 'Save outcome & stop follow-ups'}
          </button>
        </ActionWithTip>
      </form>
      {lead?.outreach_events?.map((event) => (
        <div key={event.id} className="human-review-history">
          <strong>{label(event.outcome)}</strong>
          <small>
            {event.created_by} · {date(event.created_at)}
          </small>
          <p>{event.notes}</p>
        </div>
      ))}
    </div>
  );
}
