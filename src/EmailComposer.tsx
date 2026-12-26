import { ConfirmAddress, useReplyReview } from './SendGate';
import { ContactPicker, useContactCampaigns } from './ContactPicker';
import { InfoTip, TipButton, TipLink } from './ui/InfoTip';
import { leadLink } from './navigation';
import { VoiceWarnings } from './VoiceWarnings';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  CircleCheck,
  Clock,
  GitBranch,
  LayoutTemplate,
  Mail,
  Monitor,
  Paperclip,
  Phone,
  RotateCcw,
  Save,
  Smartphone,
  Sparkles,
  TriangleAlert,
  Wand2,
  X,
} from 'lucide-react';
import { stepChannelLabels, stepTitle, suggestCampaign } from '../shared/funnels';
import { scheduleNextSend } from '../shared/schedule';
import type { EmailTemplate, Lead } from '../shared/types';
import type { LeadContact } from '../shared/research';
import { bounceToShow, composerMessage, groupReviews, startingMessage } from '../shared/email';
import type { Brand } from '../shared/brands';
import type { VoiceKitFlags } from '../shared/brand-voice';
import {
  recipientLocalToUtcMs,
  type ScheduledEmailItem,
  formatScheduledTime,
} from '../shared/send-later';
import {
  templatePurposeLabels,
  type EmailSnippet,
  type LibraryTemplate,
} from '../shared/template-library';
import { BrandChip } from './BrandPanel';
import { BouncedAddress } from './BouncedAddress';
import type {
  BounceNotice,
  CampaignOption,
  CampaignSuggestion,
  EmailDraftDocument,
  EmailFile,
  NextAddress,
} from '../shared/email';
import { api, ApiError, json, label } from './api';
import { ActionWithTip, Alert, Modal, Spinner } from './ui';
import { GateLock, isGateMessage, isLeadLocked, lockMessageFor } from './GateLock';
import { RichEmailEditor } from './RichEmailEditor';
import { CompanyImage } from './CompanyImage';
import { CampaignPicker } from './CampaignPicker';
import { FirstEmailChecklist } from './FirstEmailChecklist';
import {
  findPlaceholders,
  type FirstEmailProblem,
  type FirstEmailRules,
} from '../shared/first-email-guards';
import {
  attachmentAccept,
  emailFileLimits,
  fileUrl,
  formatSize,
  uploadEmailFile,
} from './emailFiles';
import { useViewAs } from './ViewAs';
import './EmailComposer.css';
import { emailText, mergeFieldsIn, parseEmailHtml } from '../shared/email-html';
import { isDnaField, mustRewrite } from '../shared/merge-fields';
import type { VideoPrefill } from '../shared/video';

/** A one-off video never loads a private draft, a sequence, or the general Sales composer. */
export function VideoEmailComposer({
  base,
  initial,
  isSales,
  onClose,
  onSent,
}: {
  base: string;
  initial: VideoPrefill;
  isSales: boolean;
  onClose: () => void;
  onSent: () => void;
}) {
  const { readOnly } = useViewAs();
  const [message, setMessage] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const projectId = Number(base.split('/leads/')[0].split('/').pop());
  const edited = !isSales && (message.subject !== initial.subject || message.html !== initial.html);
  const review = useReplyReview(base, { to: message.to, subject: message.subject, html: message.html });

  async function send() {
    if (busy || readOnly) return;
    setBusy(true);
    try {
      setError('');
      if (edited && !review.reviewed) return await review.review();
      await api(base + '/email', {
        method: 'POST', body: json(edited ? { ...message, reviewed: review.reviewed } : message),
      });
      onSent();
    } catch (e) {
      review.reset();
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Send the video"
      onClose={() => {
        if (!busy) onClose();
      }}
      wide
    >
      <div className="video-fields">
        <label>
          To
          <input value={message.to} readOnly />
        </label>
        <label>
          Subject
          <input
            value={message.subject}
            readOnly={readOnly || isSales || busy}
            onChange={(e) => setMessage({ ...message, subject: e.target.value })}
          />
        </label>
        {isSales ? (
          <p className="video-preview">{emailText(parseEmailHtml(message.html, { projectId }))}</p>
        ) : (
          <RichEmailEditor
            value={message.html}
            projectId={projectId}
            mergeFields={[]}
            readOnly={readOnly || busy}
            onChange={(html) => setMessage((m) => ({ ...m, html }))}
            onError={setError}
          />
        )}
        {edited && review.preview}
        {error && <Alert>{error}</Alert>}
        <div className="video-actions">
          <button type="button" className="button secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <TipButton
            tip="Send the prepared video reply."
            type="button"
            className="button primary"
            onClick={() => void send()}
            disabled={busy || readOnly}
          >
            {busy ? 'Working…' : edited && !review.reviewed ? 'Review changes' : 'Send the video'}
          </TipButton>
        </div>
      </div>
    </Modal>
  );
}

interface Offer {
  merge_values?: Record<string, string>;
  /** Why nobody, or not the main contact, was put in To. */
  to_note?: string;
  /** The project's services, and the one AI rated best for this company. */
  services?: string[];
  best_service?: string;
  subject: string;
  body: string;
  to: string;
  saved: {
    voice_flags?: VoiceKitFlags;
    revision: number;
    document: EmailDraftDocument | null;
    updated_at: string | null;
  };
  ai_unapproved?: boolean;
  /** The quote behind the first email IMT wrote, or why it wrote none. */
  first_email?: { quote?: string; url?: string; reason?: string } | null;
  ai_approved_at?: string | null;
  blocked_reason?: string;
  default_send_later?: {
    zone: string;
    scheduled_for: number;
    iso: string;
    local_date: string;
    local_time: string;
    offset_hours: number;
    timezone_label: string;
  };
  mailbox: {
    mailbox_id: number;
    from_email: string;
    from_name: string;
    brand_name: string;
  } | null;
  mailbox_brand?: string;
  mailbox_error?: string;
  campaigns: CampaignOption[];
  suggested: CampaignSuggestion;
  bounced: BounceNotice | null;
  /** Every saved address of this company that bounced, and the others worth trying. */
  bounces?: BounceNotice[];
  next_addresses?: NextAddress[];
  files: EmailFile[];
}
interface Doc {
  reply_to_message_id?: number;
  to: string;
  subject: string;
  preview_text: string;
  html: string;
}
interface PersonPreview {
  reviewed?: string;
  html: string;
  warnings: string[];
  missing_merge_fields: string[];
  dna_questions?: Record<string, string>;
  first_email: boolean;
  first_email_rules: FirstEmailRules;
  recipient_has_sent: boolean;
  recipient_saved?: boolean;
  recipient_values?: Record<string, string>;
  word_count: number;
  guard_problems: FirstEmailProblem[];
  subject: string;
  preview_line: string;
}
interface PreviewResponse extends PersonPreview {
  recipient_details: string;
  other_previews?: PersonPreview[];
}
interface Followup {
  date: string;
  time: string;
}
type Stage = 'loading' | 'pick' | 'edit' | 'sent';
type Device = 'desktop' | 'mobile';
interface SentResult {
  id: number;
  campaign: { funnel_name: string; funnel_status: string; followups: string[] } | null;
  campaign_error: string;
}

const hour = 3_600_000;
const pad = (value: number) => String(value).padStart(2, '0');
function localParts(ms: number): Followup {
  const d = new Date(ms);
  return {
    date: d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()),
    time: pad(d.getHours()) + ':' + pad(d.getMinutes()),
  };
}
const followupTime = (value: Followup) =>
  new Date(value.date + 'T' + (value.time || '09:00')).getTime();
type DraftAngle = 'intro' | 'follow_up' | 'meeting' | 'weak_website';
const draftAngleLabels: Record<DraftAngle, string> = {
  intro: 'Intro',
  follow_up: 'Follow-up',
  meeting: 'Meeting ask',
  weak_website: 'Weak website',
};
function defaultFollowups(campaign: CampaignOption | undefined, country: string): Followup[] {
  if (!campaign) return [];
  let previous = Date.now();
  return campaign.steps.slice(1).map((step) => {
    previous = scheduleNextSend(previous, Math.max(1, step.delay_days), step.send_time || '09:00', {
      skipWeekends: campaign.skip_weekends ?? true,
      country,
    });
    return localParts(previous);
  });
}
/** A preview frame for markup the server already sanitized; sandboxed, so nothing can run. */
const framed = (html: string) =>
  '<!doctype html><html><body style="margin:0;padding:12px 16px;font:14px/1.6 -apple-system,Segoe UI,Arial,sans-serif;color:#25352e">' +
  html +
  '</body></html>';

/**
 * One lead's email. It opens by asking which campaign the email is for (or a one-off), then
 * shows a single-screen rich-text editor with the campaign's first message, sender and
 * attachments filled in, the server-rendered preview beside it, and — for a campaign — the
 * date and time of each follow-up. The draft is saved the moment the email is opened and
 * after every change, so it is always listed under the mailbox's My drafts.
 */
export function EmailComposer({
  assistantDraft,
  base,
  lead,
  brands,
  onSent,
  onCampaign,
  onOpenCheck,
  onChangeBrand,
}: {
  base: string;
  lead: Lead;
  brands?: Brand[];
  onSent: () => void;
  onCampaign: () => void;
  onOpenCheck?: () => void;
  onChangeBrand?: () => void;
  assistantDraft?: { subject: string; html: string; reply_to_message_id?: number };
  /** Kept for callers of the earlier composer; the campaign question always comes first now. */
  startEditing?: boolean;
}) {
  const { readOnly, readOnlyTip, viewAs } = useViewAs();
  const locked = isLeadLocked(lead);
  const projectBase = base.split('/leads/')[0];
  const projectId = Number(projectBase.split('/').pop());
  const [stage, setStage] = useState<Stage>('loading');
  const [offer, setOffer] = useState<Offer | null>(null);
  const [templates, setTemplates] = useState<EmailTemplate[]>([]);
  const [libraryTemplates, setLibraryTemplates] = useState<LibraryTemplate[]>([]);
  const [snippets, setSnippets] = useState<EmailSnippet[]>([]);
  const [starterId, setStarterId] = useState<string>();
  const [selectedTemplate, setSelectedTemplate] = useState<{
    id: number;
    revision: number;
    name: string;
  } | null>(null);
  const [mergeFields, setMergeFields] = useState<string[]>([]);
  const [dnaQuestions, setDnaQuestions] = useState<Record<string, string>>({});
  const [checkingFields, setCheckingFields] = useState(false);
  const [fillingFields, setFillingFields] = useState(false);
  const [ignoredRewrite, setIgnoredRewrite] = useState(false);
  const [suggestionFromHumanize, setSuggestionFromHumanize] = useState(false);
  /** The wording a suggestion replaced, until it is put back or the next one is used. */
  const [replaced, setReplaced] = useState<{
    before: Pick<EmailDraftDocument, 'subject' | 'preview_text' | 'html'>;
    unapproved: boolean;
    used: string;
  } | null>(null);
  const [aiUnapproved, setAiUnapproved] = useState(false);
  const [voiceFlags, setVoiceFlags] = useState<VoiceKitFlags>();
  const [approvingAi, setApprovingAi] = useState(false);
  const [leadScheduled, setLeadScheduled] = useState<ScheduledEmailItem[]>([]);
  const [people, setPeople] = useState<Pick<LeadContact, 'id' | 'email'>[]>([]);
  // A new email starts with everyone ticked. Once someone chooses, their choice stands.
  const [tickAll, setTickAll] = useState(false);
  const [previewId, setPreviewId] = useState<number>();
  const previewIndex = Math.max(
    0,
    people.findIndex((person) => person.id === previewId),
  );
  const previewPerson = people[previewIndex];
  // The offer judged the draft's address. One chosen after a bounce brings its own answer.
  const replacement = offer?.next_addresses?.find(
    (address) => address.campaigns && address.email.toLowerCase() === doc.to.trim().toLowerCase(),
  );
  const contactCampaigns = useContactCampaigns(
    base,
    people,
    replacement?.campaigns ?? offer?.campaigns ?? [],
  );
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleDate, setScheduleDate] = useState('');
  const [scheduleTime, setScheduleTime] = useState('09:00');
  const [scheduling, setScheduling] = useState(false);
  const [scheduledItem, setScheduledItem] = useState<ScheduledEmailItem | null>(null);
  const [templatePurpose, setTemplatePurpose] = useState<
    'first_email' | 'follow_up' | 'reply' | 'meeting'
  >('first_email');
  const [templateAvailability, setTemplateAvailability] = useState<'project' | 'me'>('project');
  const [campaignId, setCampaignId] = useState<number | null>(null);
  const [doc, setDoc] = useState<Doc>({
    to: lead.contact_email,
    subject: '',
    preview_text: '',
    html: '',
  });
  const [attachments, setAttachments] = useState<EmailFile[]>([]);
  const [customDates, setCustomDates] = useState(false);
  const [followups, setFollowups] = useState<Followup[]>([]);
  const [error, setError] = useState(''),
    [sendError, setSendError] = useState('');
  const [saveState, setSaveState] = useState(''),
    [conflict, setConflict] = useState(false);
  const revision = useRef(0),
    savedJson = useRef(''),
    seedJson = useRef('');
  const [previewResult, setPreviewResult] = useState<PreviewResponse>();
  const [previewPending, setPreviewPending] = useState(false);
  const [previewRound, setPreviewRound] = useState(0);
  const [previewError, setPreviewError] = useState('');
  const previews = previewResult ? [previewResult, ...(previewResult.other_previews ?? [])] : [];
  const shown = previews[previewIndex];
  const [loadedPreview, setLoadedPreview] = useState<PersonPreview>();
  const [approved, setApproved] = useState<Record<number, string>>({});
  const group = people.length > 1;
  const reviewed = group ? groupReviews(people, previews, approved) : shown?.reviewed && [shown.reviewed];
  const approvedShown = group && !!shown?.reviewed && approved[previewPerson.id] === shown.reviewed;
  const preview = shown?.html ?? '';
  const seenRecipient = previewResult?.recipient_details;
  const warnings = shown?.warnings ?? [];
  // Fields that hold words need their sentence checked. One without a value is reported as missing.
  const latestDoc = useRef(doc);
  useEffect(() => {
    latestDoc.current = doc;
  }, [doc]);
  const rewriteFields = mergeFieldsIn(doc.subject, doc.preview_text, doc.html).filter(mustRewrite);
  const unchecked = rewriteFields.length > 0;
  const rewriteFieldList = rewriteFields.map((f) => '{{' + f + '}}').join(', ');
  useEffect(() => {
    if (!unchecked) setIgnoredRewrite(false);
  }, [unchecked]);
  const missing = [...new Set(previews.flatMap((item) => item.missing_merge_fields ?? []))];
  const emailRules = shown?.first_email_rules;
  const firstEmail = shown?.first_email ?? null;
  const imageRecipient = shown?.recipient_has_sent ? (previewPerson?.email ?? doc.to) : '';
  const wordCount = shown?.word_count ?? 0;
  const guardProblems = shown?.guard_problems ?? [];
  const [device, setDevice] = useState<Device>('desktop');
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false),
    [sent, setSent] = useState<SentResult | null>(null);
  const [improving, setImproving] = useState(false),
    [draftingAi, setDraftingAi] = useState(false),
    [angle, setAngle] = useState<DraftAngle>('intro'),
    [suggestion, setSuggestion] = useState<{
      subject: string;
      preview_text?: string;
      /** Lines Fix and humanize had to leave as they were. */
      kept?: number;
      html: string;
      notes: string;
      warning?: string;
      voice_flags?: VoiceKitFlags;
    } | null>(null);
  const [service, setService] = useState(''),
    [prompt, setPrompt] = useState(''),
    [promptOpen, setPromptOpen] = useState(false);
  /** The email with this company's details swapped for fields, ready to save as a template. */
  const [reusable, setReusable] = useState<{
    subject: string;
    preview_text: string;
    html: string;
    kept: number;
  } | null>(null);
  const [makingReusable, setMakingReusable] = useState(false),
    [keepPrompt, setKeepPrompt] = useState(true),
    [templateError, setTemplateError] = useState('');
  const [templateMenu, setTemplateMenu] = useState(false),
    [templateDialog, setTemplateDialog] = useState(false),
    [templateName, setTemplateName] = useState('');
  const [preserveDraft, setPreserveDraft] = useState(false);
  const [reload, setReload] = useState(0);
  const attachInput = useRef<HTMLInputElement>(null),
    templateRef = useRef<HTMLDivElement>(null),
    toInputRef = useRef<HTMLInputElement>(null),
    subjectInputRef = useRef<HTMLInputElement>(null),
    followupsRef = useRef<HTMLElement>(null);
  useEffect(() => {
    // The template menu closes on an outside click or Escape, like every other menu.
    if (!templateMenu) return;
    const away = (event: MouseEvent) => {
      if (!templateRef.current?.contains(event.target as Node)) setTemplateMenu(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTemplateMenu(false);
    };
    window.document.addEventListener('mousedown', away);
    window.document.addEventListener('keydown', key);
    return () => {
      window.document.removeEventListener('mousedown', away);
      window.document.removeEventListener('keydown', key);
    };
  }, [templateMenu]);
  const campaign = contactCampaigns.find((item) => item.id === campaignId);

  /** The campaign's defaults: its first message, its files and its follow-up times. */
  async function seed(id: number | null, source: Offer, library: EmailTemplate[], to = source.to) {
    const chosen = source.campaigns.find((item) => item.id === id);
    const support = library.find((template) => template.id === 'support');
    const next: Doc = startingMessage(chosen, support, { to });
    const ids = chosen?.steps[0]?.attachment_ids || [];
    const files = ids.length
      ? await api<EmailFile[]>(projectBase + '/email/files?ids=' + ids.join(','))
      : [];
    setDoc(next);
    setAttachments(files);
    setFollowups(defaultFollowups(chosen, lead.country));
    setCampaignId(id);
    seedJson.current = JSON.stringify([next, files.map((file) => file.id)]);
  }
  useEffect(() => {
    if (locked || viewAs) return;
    let cancelled = false;
    setStage('loading');
    setPeople([]);
    setApproved({});
    setTickAll(false);
    Promise.all([
      api<{
        templates: LibraryTemplate[];
        starters: EmailTemplate[];
        merge_fields: string[];
        dna_questions?: Record<string, string>;
      }>(projectBase + '/templates?composer=1'),
      api<{ snippets: EmailSnippet[] }>(projectBase + '/snippets').catch(() => ({ snippets: [] })),
      api<{ items: ScheduledEmailItem[] }>(
        projectBase + '/outbox?status=SCHEDULED&lead_id=' + lead.id,
      ).catch(() => ({ items: [] })),
      api<Offer>(
        base +
          '/email/draft' +
          (assistantDraft && !reload
            ? '?reply_to_message_id=' + (assistantDraft.reply_to_message_id ?? '')
            : ''),
      ),
    ])
      .then(async ([library, snippetRes, outboxRes, loaded]) => {
        if (cancelled) return;
        setLibraryTemplates(library.templates || []);
        setTemplates(library.starters || []);
        setSnippets(snippetRes.snippets || []);
        setLeadScheduled(outboxRes.items || []);
        setMergeFields(library.merge_fields || []);
        setDnaQuestions(library.dna_questions || {});
        setOffer(loaded);
        setService(
          loaded.best_service && loaded.services?.includes(loaded.best_service)
            ? loaded.best_service
            : '',
        );
        if (loaded.default_send_later) {
          setScheduleDate(loaded.default_send_later.local_date);
          setScheduleTime(loaded.default_send_later.local_time);
        }
        revision.current = loaded.saved.revision;
        const saved = loaded.saved.document;
        if (readOnly) {
          setStage('edit');
          return;
        }
        if (assistantDraft && !reload) {
          const initial = {
            ...assistantDraft,
            to: assistantDraft.reply_to_message_id ? lead.contact_email : loaded.to,
            preview_text: '',
          };
          setDoc(initial);
          setAiUnapproved(true);
          setVoiceFlags(undefined);
          setStarterId(undefined);
          setSelectedTemplate(null);
          // Preserve an existing private draft unless the person deliberately replaces it.
          if (saved) {
            setPreserveDraft(true);
            setSaveState('Your earlier draft is still saved.');
          }
          setStage('edit');
          return;
        }
        setAiUnapproved(Boolean(loaded.ai_unapproved));
        setVoiceFlags(loaded.saved.voice_flags);
        setStarterId(undefined);
        setSelectedTemplate(
          saved?.template_id && saved.template_revision
            ? {
                id: saved.template_id,
                revision: saved.template_revision,
                name:
                  library.templates.find((t) => t.id === saved.template_id)?.name ||
                  'Saved template',
              }
            : null,
        );
        if (saved) {
          const restored: Doc = {
            reply_to_message_id: saved.reply_to_message_id,
            to: saved.to,
            subject: saved.subject,
            preview_text: saved.preview_text,
            html: saved.html || '',
          };
          const id = saved.funnel_id ?? null;
          setDoc(restored);
          setPeople(
            saved.contacts ?? (saved.contact_id ? [{ id: saved.contact_id, email: saved.to }] : []),
          );
          setCampaignId(id);
          setAttachments(loaded.files);
          const chosen = loaded.campaigns.find((item) => item.id === id);
          setCustomDates(!!saved.followups?.length);
          const times = (saved.followups || []).map((value) => Date.parse(value));
          setFollowups(
            chosen && times.length === chosen.steps.length - 1 && times.every(Number.isFinite)
              ? times.map(localParts)
              : defaultFollowups(chosen, lead.country),
          );
          seedJson.current = JSON.stringify([restored, loaded.files.map((file) => file.id)]);
          setSaveState('Draft restored');
          setStage('edit');
        } else {
          // Opening the email creates its draft at once, pre-filled for the suggested campaign.
          await seed(loaded.suggested.funnel_id, loaded, library.starters || []);
          if (!cancelled) {
            setTickAll(true);
            setStage('pick');
          }
        }
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [base, reload, locked, readOnly, viewAs]);

  const followupIso = campaign
    ? followups.map((value) => {
        const time = followupTime(value);
        return Number.isFinite(time) ? new Date(time).toISOString() : '';
      })
    : [];
  const draftDocument = {
    ...doc,
    contact_id: people.length === 1 ? people[0].id : undefined,
    contacts: people.length > 1 ? people.map(({ id, email }) => ({ id, email })) : undefined,
    template_id: selectedTemplate?.id,
    template_revision: selectedTemplate?.revision,
    funnel_id: campaignId,
    attachment_ids: attachments.map((file) => file.id),
    followups: customDates ? followupIso : [],
  } satisfies EmailDraftDocument;
  const documentJson = JSON.stringify(draftDocument);
  const outgoingMessage = {
    ...composerMessage(draftDocument, draftDocument.attachment_ids, !preserveDraft),
    template_id: draftDocument.template_id,
    template_revision: draftDocument.template_revision,
  };
  /** Saves run one after another, so each one carries the revision the last one returned. */
  const saving = useRef<Promise<void>>(Promise.resolve());
  function save(body: string) {
    if (readOnly) return Promise.resolve();
    saving.current = saving.current.then(async () => {
      if (body === savedJson.current) return;
      setSaveState('Saving…');
      try {
        const result = await api<{
          revision: number;
          updated_at: string;
          ai_unapproved: boolean;
          voice_flags?: VoiceKitFlags;
        }>(base + '/email/draft', {
          method: 'PUT',
          body: json({ ...JSON.parse(body), revision: revision.current }),
        });
        revision.current = result.revision;
        setAiUnapproved(result.ai_unapproved);
        setVoiceFlags(result.voice_flags);
        savedJson.current = body;
        setSaveState(
          'Draft saved ' +
            new Date(result.updated_at).toLocaleTimeString([], { timeStyle: 'short' }),
        );
      } catch (e) {
        const message = (e as Error).message;
        if (/another tab/.test(message)) setConflict(true);
        setSaveState('Not saved');
        setError(message);
      }
    });
  }
  // Autosave: the draft is created the moment the email opens, then follows every change a
  // moment after typing stops. Never writes while viewing as someone else.
  useEffect(() => {
    if (preserveDraft || readOnly || stage === 'loading' || stage === 'sent' || conflict || !offer)
      return;
    if (documentJson === savedJson.current) return;
    const timer = setTimeout(() => save(documentJson), savedJson.current ? 900 : 0);
    return () => clearTimeout(timer);
  }, [readOnly, documentJson, stage, conflict, offer, preserveDraft]);

  const previewRequest = json({
    ...doc,
    contact_id: draftDocument.contact_id,
    contacts: draftDocument.contacts,
    attachment_ids: draftDocument.attachment_ids,
  });
  // Resolve every selected person together. Switching the displayed person keeps the same proof.
  useEffect(() => {
    if (readOnly || stage !== 'edit') return;
    let cancelled = false;
    setPreviewPending(true);
    setPreviewError('');
    setPreviewResult(undefined);
    const timer = setTimeout(() => {
      api<PreviewResponse>(base + '/email/preview', { method: 'POST', body: previewRequest })
        .then((result) => {
          if (cancelled) return;
          setPreviewResult(result);
          const current = [result, ...(result.other_previews ?? [])];
          setApproved((prior) => {
            const retained: Record<number, string> = {};
            people.forEach(({ id }, i) => {
              if (prior[id] && prior[id] === current[i]?.reviewed) retained[id] = prior[id];
            });
            return retained;
          });
        })
        .catch((e) => {
          if (!cancelled) setPreviewError((e as Error).message);
        })
        .finally(() => {
          if (!cancelled) setPreviewPending(false);
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [previewRequest, stage, base, readOnly, previewRound]);

  const touched = JSON.stringify([doc, attachments.map((file) => file.id)]) !== seedJson.current;
  function selectPeople(rows: Pick<LeadContact, 'id' | 'email'>[]) {
    setTickAll(false);
    setPreviewId(undefined);
    const next = { ...doc, to: rows[0]?.email.trim() ?? offer?.to ?? '' };
    if (!touched) seedJson.current = JSON.stringify([next, draftDocument.attachment_ids]);
    setPeople(rows);
    setDoc(next);
    scheduleRequest.current = null;
  }
  /** Puts a saved address where the bounced one was. The message and the others chosen stay. */
  function replaceBounced(address: NextAddress) {
    const { email, contact_id } = address;
    const same = (value: string) => value.trim().toLowerCase() === email.toLowerCase();
    if (contact_id !== null) {
      const chosen = { id: contact_id, email };
      const others = people.filter((person) => !same(person.email));
      const swapped = others.map((person) =>
        person.email.trim().toLowerCase() === bouncedHere?.recipient ? chosen : person,
      );
      return selectPeople(swapped.includes(chosen) ? swapped : [chosen]);
    }
    // The company's own record has no contact to select, so it is written straight into To.
    setTickAll(false);
    setPeople([]);
    setPreviewId(undefined);
    const next = { ...doc, to: email };
    if (!touched) seedJson.current = JSON.stringify([next, draftDocument.attachment_ids]);
    setDoc(next);
    scheduleRequest.current = null;
  }
  async function chooseCampaign(id: number | null) {
    if (!offer) return;
    setCustomDates(false);
    // Until someone writes anything, the campaign's own first message follows the choice.
    if (!touched) await seed(id, offer, templates, doc.to);
    else {
      setCampaignId(id);
      setFollowups(
        defaultFollowups(
          offer.campaigns.find((item) => item.id === id),
          lead.country,
        ),
      );
    }
  }
  function openTemplate(template: EmailTemplate | LibraryTemplate) {
    const { subject, preview_text, html } = template;
    const message = { subject, preview_text, html: html || '' };
    const saved = 'ai_prompt' in template ? template : null;
    const own = saved?.ai_prompt ?? '';
    // A template written for one service keeps offering that service.
    const forService =
      saved?.service && offer?.services?.includes(saved.service) ? saved.service : service;
    setService(forService);
    setPrompt(own);
    setPromptOpen(Boolean(own));
    setSuggestion(null);
    setDoc((current) => ({ ...current, ...message }));
    latestDoc.current = { ...latestDoc.current, ...message };
    if (readOnly) return;
    if (own) void improve(own, message, forService);
    else if (mergeFieldsIn(subject, preview_text, message.html).some(mustRewrite))
      void humanize(message, forService);
  }
  function applyTemplate(template: EmailTemplate) {
    setTemplateMenu(false);
    if (touched && !window.confirm('Replace the current message with “' + template.name + '”?'))
      return;
    setSelectedTemplate(null);
    setStarterId(template.id);
    openTemplate(template);
  }
  function applyLibraryTemplate(template: LibraryTemplate) {
    setTemplateMenu(false);
    if (touched && !window.confirm('Replace the current message with “' + template.name + '”?'))
      return;
    setStarterId(undefined);
    setSelectedTemplate({ id: template.id, revision: template.revision, name: template.name });
    openTemplate(template);
  }
  async function approveAiDraft() {
    if (approvingAi || readOnly || preserveDraft || previewPending) return;
    // The last preview failed to load, so there is nothing to approve yet: load it again.
    if (!seenRecipient) return setPreviewRound((round) => round + 1);
    setApprovingAi(true);
    setError('');
    try {
      save(documentJson);
      await saving.current;
      if (savedJson.current !== documentJson) return;
      await api(base + '/email/draft/approve', {
        method: 'POST',
        body: json({ revision: revision.current, recipient_details: seenRecipient }),
      });
      setAiUnapproved(false);
      setSaveState('AI draft approved');
    } catch (e) {
      // Show the current details, so what is approved next is what was read.
      setPreviewRound((round) => round + 1);
      setError((e as Error).message);
    } finally {
      setApprovingAi(false);
    }
  }
  const scheduleRequest = useRef<string | null>(null);
  async function scheduleSend(next = false) {
    if (scheduling || readOnly || preserveDraft || !offer || laterLock || !reviewed) return;
    setScheduling(true);
    setSendError('');
    try {
      const zone = offer.default_send_later?.zone ?? 'UTC';
      const utcMs = next ? 0 : recipientLocalToUtcMs(scheduleDate, scheduleTime, zone);
      if (utcMs === null) {
        setSendError('Choose a valid date and time.');
        return;
      }
      save(documentJson);
      await saving.current;
      if (savedJson.current !== documentJson) return;
      const created = await api<ScheduledEmailItem>(base + '/email/schedule', {
        method: 'POST',
        body: json({
          ...outgoingMessage,
          reviewed,
          request_id: (scheduleRequest.current ??= crypto.randomUUID()),
          draft_revision: revision.current || undefined,
          scheduled_for: next ? 'next' : new Date(utcMs).toISOString(),
          contacts: draftDocument.contacts,
          ...(campaign
            ? { funnel_id: campaign.id, followups: customDates ? followupIso : [] }
            : {}),
        }),
      });
      revision.current = 0;
      savedJson.current = documentJson;
      scheduleRequest.current = null;
      setScheduleOpen(false);
      setScheduledItem(created);
      setLeadScheduled((items) => [created, ...items]);
      onSent();
    } catch (e) {
      // A contact or signature may have changed since the last preview.
      if (group && e instanceof ApiError && e.status === 409) setPreviewRound((n) => n + 1);
      setSendError((e as Error).message);
    } finally {
      setScheduling(false);
    }
  }
  async function attach(files: File[]) {
    setError('');
    const total = attachments.reduce((sum, file) => sum + file.size, 0);
    if (attachments.length + files.length > emailFileLimits.count) {
      setError('Attach at most ' + emailFileLimits.count + ' files to one email.');
      return;
    }
    if (total + files.reduce((sum, file) => sum + file.size, 0) > emailFileLimits.perMessage) {
      setError('One email can carry 20 MB of files. Remove a file or send it separately.');
      return;
    }
    setUploading(true);
    try {
      for (const file of files) {
        const stored = await uploadEmailFile(projectId, file, 'attachment');
        setAttachments((current) => [...current, stored]);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  }
  /** With an instruction, AI rewrites the email the way the person asked. */
  async function improve(
    instruction = '',
    message: Pick<Doc, 'subject' | 'preview_text' | 'html'> = doc,
    forService = service,
  ) {
    const { subject, html } = message;
    setImproving(true);
    setError('');
    try {
      const result = await api<NonNullable<typeof suggestion>>(base + '/email/improve', {
        method: 'POST',
        body: json({ subject, html, instruction, service: forService }),
      });
      const now = latestDoc.current;
      // Someone kept writing meanwhile, and this answer would undo their words.
      if (now.subject === subject && now.html === html) {
        setSuggestionFromHumanize(false);
        setSuggestion(result);
      } else setError('The email changed while AI was reading it. Ask AI again.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setImproving(false);
    }
  }
  /** Reads `message` rather than the editor when a template has just been chosen. */
  async function humanize(
    message: Pick<Doc, 'subject' | 'preview_text' | 'html'> = doc,
    forService = service,
  ) {
    const { subject, preview_text, html } = message;
    setCheckingFields(true);
    setError('');
    try {
      const checked = await api<NonNullable<typeof suggestion>>(base + '/email/check-fields', {
        method: 'POST',
        body: json({ subject, preview_text, html, service: forService }),
      });
      const now = latestDoc.current;
      // Someone kept writing meanwhile, and this answer would undo their words.
      if (now.subject === subject && now.preview_text === preview_text && now.html === html) {
        setSuggestionFromHumanize(true);
        setSuggestion(checked);
      } else setError('The email changed while AI was reading it. Click Fix and humanize again.');
    } catch (e) {
      setIgnoredRewrite(true);
      setError((e as Error).message);
    } finally {
      setCheckingFields(false);
    }
  }
  /** Fills worded merge fields directly from the company record without rewriting or calling AI. */
  async function fillFieldsWithoutAi() {
    const { subject, preview_text, html } = doc;
    setFillingFields(true);
    setError('');
    try {
      const filled = await api<{
        subject: string;
        preview_text?: string;
        html: string;
      }>(base + '/email/check-fields', {
        method: 'POST',
        body: json({ subject, preview_text, html, service, without_ai: true }),
      });
      const now = latestDoc.current;
      if (now.subject === subject && now.preview_text === preview_text && now.html === html) {
        setReplaced({
          before: { subject, preview_text, html },
          unapproved: aiUnapproved,
          used: filled.html,
        });
        setDoc((current) => ({
          ...current,
          subject: filled.subject,
          preview_text: filled.preview_text ?? current.preview_text,
          html: filled.html,
        }));
        setIgnoredRewrite(false);
      } else {
        setError('The email changed while fields were being filled. Try again.');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setFillingFields(false);
    }
  }
  /** Prepares a version of this email that suits other companies. Nothing is saved yet. */
  async function makeReusable() {
    setMakingReusable(true);
    setTemplateError('');
    try {
      const { subject, preview_text, html } = doc;
      setReusable(
        await api(base + '/email/as-template', {
          method: 'POST',
          body: json({ subject, preview_text, html }),
        }),
      );
    } catch (e) {
      setTemplateError((e as Error).message);
    } finally {
      setMakingReusable(false);
    }
  }
  async function draftWithAi() {
    setDraftingAi(true);
    setError('');
    try {
      setSuggestionFromHumanize(false);
      setSuggestion(
        await api(base + '/email/draft-ai', {
          method: 'POST',
          body: json({
            angle,
            service,
            template_id: selectedTemplate ? 'project:' + selectedTemplate.id : starterId,
            template_revision: selectedTemplate?.revision,
          }),
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDraftingAi(false);
    }
  }
  const followupProblem = (() => {
    if (!campaign) return '';
    let previous = Date.now();
    for (const [index, value] of followups.entries()) {
      const time = followupTime(value);
      if (!Number.isFinite(time)) return 'Choose a date and time for message ' + (index + 2) + '.';
      if (time - previous < 12 * hour)
        return 'Message ' + (index + 2) + ' must be at least 12 hours after the message before it.';
      previous = time;
    }
    return '';
  })();
  const recipientKeys = [doc.to, ...people.map((person) => person.email)].map((email) =>
    email.trim().toLowerCase(),
  );
  const bouncedHere = bounceToShow(offer, recipientKeys, !!doc.reply_to_message_id);
  const blocked = campaign?.blocked || '';
  const size = attachments.reduce((sum, file) => sum + file.size, 0);
  useEffect(() => {
    setSendError('');
  }, [doc.subject, doc.preview_text, doc.html, doc.to, people]);

  async function send() {
    setSending(true);
    setError('');
    setSendError('');
    try {
      const result = await api<SentResult>(base + '/email', {
        method: 'POST',
        body: json({
          ...outgoingMessage,
          reviewed: previewResult?.reviewed,
          ...(campaign ? { funnel_id: campaign.id, followups: followupIso } : {}),
        }),
      });
      revision.current = 0;
      savedJson.current = documentJson;
      setSent(result);
      setStage('sent');
      onSent();
    } catch (e) {
      const msg = (e as Error).message;
      setSendError(msg);
      if (/reached today's limit/i.test(msg)) {
        setOffer((current) =>
          current ? { ...current, mailbox: null, mailbox_error: msg } : current,
        );
      }
    } finally {
      setSending(false);
    }
  }
  const grouped = useMemo(() => {
    const custom = templates.filter((template) => template.custom);
    const sequence = templates.filter(
      (template) => !template.custom && template.id.startsWith('follow-up-'),
    );
    const starters = templates.filter(
      (template) => !template.custom && !template.id.startsWith('follow-up-'),
    );
    return [
      { name: 'Saved in this project', items: custom },
      { name: 'Sequence: 2nd, 3rd and last email', items: sequence },
      { name: 'Starters', items: starters },
    ].filter((group) => group.items.length);
  }, [templates]);

  if (locked) return <GateLock message={lockMessageFor(lead)} onOpenCheck={onOpenCheck} />;
  if (viewAs) return <p className="muted">{readOnlyTip}</p>;
  if (stage === 'loading')
    return error ? (
      isGateMessage(error) ? (
        <GateLock message={error} onOpenCheck={onOpenCheck} />
      ) : (
        <Alert>{error}</Alert>
      )
    ) : (
      <Spinner text="Opening the email…" />
    );
  if (!offer) return null;
  if (readOnly) {
    const draft = offer.saved.document;
    return (
      <section className="composer" title={readOnlyTip}>
        <p className="muted">{readOnlyTip}</p>
        {draft && (
          <>
            <strong>{draft.subject}</strong>
            <p className="preserve-text">
              {emailText(parseEmailHtml(draft.html || '', { projectId }))}
            </p>
          </>
        )}
      </section>
    );
  }
  const brandLabel =
    offer.mailbox?.brand_name ||
    offer.mailbox_brand ||
    brands?.find((b) => b.id === (lead.brand_id ?? lead.brand?.in_use))?.name ||
    'this brand';
  const mailboxError = offer.mailbox
    ? ''
    : !offer.mailbox_error ||
        /^(This project has no mailbox|There is no mailbox|No mailbox for )/.test(
          offer.mailbox_error,
        )
      ? 'Ask a Manager to connect or resume a mailbox for ' + brandLabel + ' in this project.'
      : offer.mailbox_error;
  const from = offer.mailbox
    ? 'Sending as ' +
      (offer.mailbox.from_name
        ? offer.mailbox.from_name + ' <' + offer.mailbox.from_email + '>'
        : '<' + offer.mailbox.from_email + '>') +
      ' (' +
      offer.mailbox.brand_name +
      ')'
    : mailboxError;

  if (scheduledItem)
    return (
      <div className="composer composer-sent" role="status">
        <Clock size={22} />
        <div>
          <strong>
            {people.length > 1
              ? people.length + ' separate emails scheduled. First recipient'
              : 'Email scheduled for'}{' '}
            {scheduledItem.to_email}.
          </strong>
          <p>
            Scheduled for <strong>{formatScheduledTime(scheduledItem)}</strong> (
            {scheduledItem.recipient_tz_label}). Every sending rule will be checked again before it
            leaves the mailbox. You can edit, reschedule, or cancel it in Outbox.
          </p>
        </div>
        <TipButton
          tip="Start a new message for this company."
          className="button secondary"
          onClick={() => {
            setScheduledItem(null);
            savedJson.current = '';
            setConflict(false);
            setReload((n) => n + 1);
          }}
        >
          Write another email
        </TipButton>
      </div>
    );

  if (stage === 'sent' && sent)
    return (
      <div className="composer composer-sent" role="status">
        <CircleCheck size={22} />
        <div>
          <strong>Email sent to {doc.to}.</strong>
          {sent.campaign ? (
            <>
              <p>
                {lead.name} is now in <strong>{sent.campaign.funnel_name}</strong>.{' '}
                {sent.campaign.followups.length
                  ? 'Follow-ups: ' +
                    sent.campaign.followups
                      .map((value, index) => {
                        const kind =
                          stepChannelLabels[campaign?.steps[index + 1]?.channel ?? 'email'];
                        return (
                          'step ' +
                          (index + 2) +
                          ' (' +
                          kind +
                          ') on ' +
                          new Date(value).toLocaleString([], {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })
                        );
                      })
                      .join(', ') +
                    '.'
                  : 'This sequence has no follow-ups.'}{' '}
                {sent.campaign.funnel_status !== 'ACTIVE' &&
                  'They wait until a Manager starts this sequence.'}
              </p>
              <TipButton
                tip="Review this company’s sequence and progress."
                className="text-button"
                onClick={onCampaign}
              >
                See the sequence on this company
              </TipButton>
            </>
          ) : (
            <p>It is logged in this lead’s email history.</p>
          )}
          {sent.campaign_error && <Alert>{sent.campaign_error}</Alert>}
        </div>
        <TipButton
          tip="Start a new message for this company."
          className="button secondary"
          onClick={() => {
            setSent(null);
            savedJson.current = '';
            setConflict(false);
            setReload((n) => n + 1);
          }}
        >
          Write another email
        </TipButton>
      </div>
    );

  const bouncedNotice = bouncedHere && (
    <BouncedAddress
      bounce={bouncedHere}
      options={offer.next_addresses ?? []}
      projectId={projectId}
      leadId={lead.id}
      reply={!!doc.reply_to_message_id}
      disabled={readOnly || sending || scheduling}
      disabledReason={readOnly ? readOnlyTip : undefined}
      onChoose={replaceBounced}
    />
  );
  const toNote = !bouncedHere &&
    !doc.reply_to_message_id &&
    !!offer.to_note &&
    doc.to === offer.to && (
      <p className="fine-print" role="status" style={{ gridColumn: '1 / -1' }}>
        {offer.to_note}
      </p>
    );
  if (stage === 'pick')
    return (
      <div className="composer">
        {bouncedNotice}
        {toNote}
        {error &&
          (isGateMessage(error) ? (
            <GateLock message={error} onOpenCheck={onOpenCheck} />
          ) : (
            <Alert>{error}</Alert>
          ))}
        <ContactPicker
          key={base}
          base={base}
          disabled={readOnly}
          preselect={tickAll}
          first={doc.to}
          selected={people}
          onChange={selectPeople}
        />
        <CampaignPicker
          campaigns={contactCampaigns}
          suggested={
            people.length || replacement ? suggestCampaign(lead, contactCampaigns) : offer.suggested
          }
          selected={campaignId}
          score={lead.stale ? null : lead.score}
          readOnly={readOnly}
          onSelect={(id) => void chooseCampaign(id)}
          onContinue={() => setStage('edit')}
        />
        <p className="fine-print compose-autosave">
          {saveState || 'Saving your draft…'} Drafts are private to you and listed under the
          mailbox’s My drafts.
        </p>
      </div>
    );

  type SendLockFix = {
    label: string;
    tip: string;
    href?: string;
    onClick?: () => void;
  };
  type SendLock = {
    reason: string;
    fix?: SendLockFix;
  };
  const recipientLabelFor = (index: number) => {
    const rv = previews[index]?.recipient_values;
    const name = rv?.contact_name?.trim() || '';
    const email =
      rv?.contact_email?.trim() ||
      people[index]?.email?.trim() ||
      (index === 0 ? doc.to.trim() : '');
    return name && email ? `${name} (${email})` : email || name;
  };
  const missingIndices = previews.flatMap((item, idx) =>
    item.missing_merge_fields?.length ? [idx] : [],
  );
  const missingLock = ((): SendLock | null => {
    if (!missing.length) return null;
    const field = missing[0];
    const singleIdx =
      previews.length > 1 && missingIndices.length === 1
        ? missingIndices[0]
        : previews.length === 1 && /^contact_/.test(field)
          ? 0
          : -1;
    const who = singleIdx >= 0 ? recipientLabelFor(singleIdx) : '';
    const reason = (who ? `For ${who}: ` : '') + `Fill in {{${field}}} before sending.`;
    const fix: SendLockFix = isDnaField(field)
      ? {
          label: 'Open Company DNA',
          tip: 'Open Company DNA to run or check answers for this company.',
          href: leadLink(projectId, lead.id, 'profile', false, 'dna'),
        }
      : /^contact_/.test(field)
        ? {
            label: 'Open contacts',
            tip: 'Open company contacts to fill in missing contact details.',
            href: leadLink(projectId, lead.id, 'profile', false, 'contacts'),
          }
        : field === 'booking_link'
          ? {
              label: 'Open mailboxes',
              tip: 'Open project mailbox settings to set a booking link.',
              href: '#projects/' + projectId + '/mailbox',
            }
          : {
              label: 'Open company profile',
              tip: 'Open the company profile to fill in missing company details.',
              href: leadLink(projectId, lead.id, 'profile'),
            };
    return { reason, fix };
  })();
  const guardIndices = previews.flatMap((item, idx) =>
    (item.guard_problems ?? []).some((p) => p.severity === 'error') ? [idx] : [],
  );
  const guardLock = ((): SendLock | null => {
    if (!guardIndices.length) return null;
    const idx = guardIndices[0];
    const guardError = (previews[idx]?.guard_problems ?? []).find((p) => p.severity === 'error');
    if (!guardError) return null;
    const who =
      previews.length > 1 && guardIndices.length === 1
        ? recipientLabelFor(idx)
        : guardError.code === 'MAIL_DOMAIN'
          ? recipientLabelFor(idx)
          : '';
    const rawMsg = guardError.message || 'Resolve the email checks before sending.';
    const email = people[idx]?.email?.trim() || doc.to.trim();
    const reason =
      who && (!email || !rawMsg.toLowerCase().includes(email.toLowerCase()))
        ? `For ${who}: ${rawMsg}`
        : rawMsg;
    const fix: SendLockFix | undefined =
      guardError.code === 'ATTACHMENT' && attachments.length > 0
        ? {
            label: 'Remove attachments',
            tip: 'Remove attached files from this first email.',
            onClick: () => setAttachments([]),
          }
        : guardError.code === 'MAIL_DOMAIN' && previews.length < 2
          ? {
              label: 'Change recipient',
              tip: 'Move focus to the To field to choose a working email address.',
              onClick: () => toInputRef.current?.focus(),
            }
          : guardError.code === 'PLACEHOLDER' &&
              findPlaceholders(doc.subject, { allowMergeTags: true }).length > 0
            ? {
                label: 'Go to subject',
                tip: 'Move focus to the subject field to fill in the placeholder.',
                onClick: () => subjectInputRef.current?.focus(),
              }
            : previews.length > 1 &&
                guardIndices.length === 1 &&
                people[idx] &&
                people[idx].id !== previewPerson?.id
              ? {
                  label: 'Preview ' + people[idx].email,
                  tip: 'Switch the preview to this recipient.',
                  onClick: () => setPreviewId(people[idx].id),
                }
              : undefined;
    return { reason, fix };
  })();
  const sharedLock: SendLock | null =
    (lead.outreach_hold
      ? {
          reason: 'Review the new check before sending or scheduling email.',
          fix: onOpenCheck
            ? {
                label: 'Open check',
                tip: 'Open the qualification check to review this company.',
                onClick: onOpenCheck,
              }
            : {
                label: 'Open check',
                tip: 'Open the qualification check to review this company.',
                href: leadLink(projectId, lead.id, 'qualification', false, 'reasoning'),
              },
        }
      : null) ||
    (preserveDraft
      ? {
          reason: 'Replace the saved draft before sending this one.',
          fix: {
            label: 'Replace saved draft',
            tip: 'Replace your earlier saved draft with this message.',
            onClick: () => setPreserveDraft(false),
          },
        }
      : null) ||
    (!doc.to.trim()
      ? {
          reason: 'No recipient email. Add a contact or choose one for To.',
          fix: {
            label: 'Open contacts',
            tip: 'Open company contacts to add or choose a recipient.',
            href: leadLink(projectId, lead.id, 'profile', false, 'contacts'),
          },
        }
      : null) ||
    (mailboxError
      ? {
          reason: mailboxError,
          fix: {
            label: 'Open mailboxes',
            tip: 'Open project mailboxes to connect or resume a sender.',
            href: '#projects/' + projectId + '/mailbox',
          },
        }
      : null) ||
    (bouncedHere
      ? {
          reason: `${bouncedHere.recipient} bounced. Choose another recipient.`,
          fix: offer.next_addresses?.length
            ? {
                label: 'Use ' + offer.next_addresses[0].email,
                tip: 'Put this saved address in To instead of the bounced one.',
                onClick: () => replaceBounced(offer.next_addresses![0]),
              }
            : {
                label: 'Open contacts',
                tip: 'Open company contacts to add another email address.',
                href: leadLink(projectId, lead.id, 'profile', false, 'contacts'),
              },
        }
      : null) ||
    (!doc.subject.trim()
      ? {
          reason: 'Add a subject.',
          fix: {
            label: 'Go to subject',
            tip: 'Move focus to the email subject field.',
            onClick: () => subjectInputRef.current?.focus(),
          },
        }
      : null) ||
    (blocked
      ? {
          reason:
            campaign?.blocked_recipient && !blocked.includes(campaign.blocked_recipient)
              ? `For ${campaign.blocked_recipient}: ${blocked}`
              : blocked,
          fix: /not running/i.test(blocked)
            ? {
                label: 'Open Sequences',
                tip: 'Open Sequences so a Manager can start this sequence.',
                href: '#projects/' + projectId + '/funnels',
              }
            : {
                label: 'Send as one-off email',
                tip: 'Switch to a single message without sequence follow-ups.',
                onClick: () => void chooseCampaign(null),
              },
        }
      : null) ||
    (followupProblem
      ? {
          reason: followupProblem,
          fix: {
            label: 'Go to follow-up dates',
            tip: 'Move to the follow-up schedule to adjust dates and times.',
            onClick: () =>
              (followupsRef.current?.querySelector('input') as HTMLElement | null)?.focus?.(),
          },
        }
      : null) ||
    (previewPending ? { reason: 'Checking the email preview…' } : null) ||
    missingLock ||
    (unchecked
      ? {
          reason: ignoredRewrite
            ? `Use Fix and humanize or Fill the fields without AI for ${rewriteFieldList} before sending.`
            : `Click Fix and humanize for ${rewriteFieldList} before sending.`,
          fix: ignoredRewrite
            ? {
                label: 'Fill the fields without AI',
                tip: 'Fill in the company merge fields directly without using AI.',
                onClick: () => void fillFieldsWithoutAi(),
              }
            : {
                label: 'Fix and humanize',
                tip: 'Fill in these fields and ask AI to smooth the wording for your review.',
                onClick: () => void humanize(),
              },
        }
      : null) ||
    guardLock ||
    (warnings.includes('The message is empty.') ? { reason: 'Write the message first.' } : null) ||
    (!preview || previews.some((item) => !item.reviewed)
      ? {
          reason: 'Check the message and wait for a preview before sending.',
          fix: previewError
            ? {
                label: 'Reload preview',
                tip: 'Reload the email preview and pre-send checks.',
                onClick: () => setPreviewRound((n) => n + 1),
              }
            : undefined,
        }
      : null);
  const sendOnlyLock: SendLock | null = sending ? { reason: 'Sending email…' } : null;
  const laterOnlyLock: SendLock | null =
    (scheduling ? { reason: 'Scheduling email…' } : null) ||
    (group && !reviewed
      ? { reason: 'Preview and approve the current email for each recipient before queuing.' }
      : null) ||
    (aiUnapproved
      ? {
          reason:
            people.length > 1
              ? 'Review and approve this AI draft before queuing.'
              : 'Review and approve this AI draft to use Send later.',
          fix: {
            label: seenRecipient || previewPending ? 'Approve AI draft' : 'Reload preview',
            tip: 'Confirm you reviewed this AI-written email so it can be scheduled.',
            onClick: () => void approveAiDraft(),
          },
        }
      : null) ||
    (shown?.recipient_saved === false && doc.to.trim()
      ? {
          reason: `Save ${doc.to.trim()} as a contact on this company to use Send later.`,
          fix: {
            label: 'Open contacts',
            tip: 'Open company contacts to save this email address first.',
            href: leadLink(projectId, lead.id, 'profile', false, 'contacts'),
          },
        }
      : null);
  const sendLock = sharedLock || sendOnlyLock;
  const laterLock = sharedLock || laterOnlyLock;
  const primaryLock = people.length > 1 ? laterLock : sendLock;
  const primaryReasonText = primaryLock ? 'Cannot send yet: ' + primaryLock.reason : '';
  const onlyLaterLocked = !primaryLock && Boolean(laterLock);
  const laterTitle = laterLock === laterOnlyLock ? 'Cannot send later yet:' : 'Cannot send yet:';
  const laterReasonText = laterLock ? laterTitle + ' ' + laterLock.reason : '';
  const lockNotices: SendLock[] =
    primaryLock && laterLock && primaryLock.reason === laterLock.reason
      ? [primaryLock]
      : [primaryLock, laterLock].filter((item): item is SendLock => item !== null);
  const mustFixWarnings = warnings.filter(
    (w) =>
      w.startsWith('Unresolved merge field') ||
      w.startsWith('Placeholder left in the message:') ||
      w === 'The message is empty.',
  );
  const goodToKnowWarnings = warnings.filter((w) => !mustFixWarnings.includes(w));

  return (
    <div className="composer compose">
      {preserveDraft && (
        <p>
          Another draft is saved.{' '}
          <TipButton
            tip="Replace the current message with the proposed draft."
            className="text-button"
            type="button"
            disabled={readOnly}
            title={readOnly ? readOnlyTip : undefined}
            onClick={() => setPreserveDraft(false)}
          >
            Replace it with this draft
          </TipButton>
        </p>
      )}
      {error &&
        (isGateMessage(error) ? (
          <GateLock message={error} onOpenCheck={onOpenCheck} />
        ) : (
          <Alert>{error}</Alert>
        ))}
      <div className="compose-bar">
        <div className="compose-campaign">
          {campaign ? <GitBranch size={17} /> : <Mail size={17} />}
          <span>
            <small>STEP 2 OF 2 · {campaign ? 'SEQUENCE' : 'ONE-OFF'}</small>
            <strong>
              {campaign ? campaign.name + ' · step 1 of ' + campaign.steps.length : 'One-off email'}
            </strong>
          </span>
          <TipButton
            tip="Choose a sequence or a one-off message."
            type="button"
            className="text-button"
            disabled={readOnly || !!doc.reply_to_message_id}
            title={readOnly ? readOnlyTip : undefined}
            onClick={() => setStage('pick')}
          >
            Change
          </TipButton>
        </div>
        <span className="compose-save" role="status">
          {saveState}
        </span>
        <div className="compose-bar-actions">
          <div className="compose-templates" ref={templateRef}>
            <ActionWithTip id="company.email_template">
              <button
                type="button"
                className="button secondary small"
                aria-haspopup="menu"
                aria-expanded={!readOnly && templateMenu}
                disabled={readOnly}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => setTemplateMenu((open) => !open)}
              >
                <LayoutTemplate size={14} />
                Templates
                <ChevronDown size={13} />
              </button>
            </ActionWithTip>
            {!readOnly && templateMenu && (
              <div className="compose-template-menu" role="menu">
                {libraryTemplates.length > 0 && (
                  <div role="group" aria-label="Approved library templates">
                    <span className="compose-template-group">Approved templates</span>
                    {libraryTemplates.map((template) => {
                      const blocking =
                        firstEmail === true && template.first_email_blocked
                          ? (template.first_email_problems ?? [])
                              .filter((p) => p.severity === 'error')
                              .map((p) => p.message)
                          : [];
                      return (
                        <TipButton
                          tip="Use this template for the current email."
                          key={'lib-' + template.id}
                          type="button"
                          role="menuitem"
                          onClick={() => applyLibraryTemplate(template)}
                        >
                          <div className="compose-tpl-title-row">
                            <strong>{template.name}</strong>
                            <span className="compose-tpl-meta">
                              {templatePurposeLabels[template.purpose]} · v{template.revision}
                            </span>
                          </div>
                          {template.description && <small>{template.description}</small>}
                          {blocking.length > 0 && (
                            <small className="compose-tpl-block-note">
                              Blocked for first email: {blocking.join(' ')}
                            </small>
                          )}
                        </TipButton>
                      );
                    })}
                  </div>
                )}
                {grouped.map((group) => (
                  <div key={group.name} role="group" aria-label={group.name}>
                    <span className="compose-template-group">{group.name}</span>
                    {group.items.map((template) => (
                      <TipButton
                        tip="Use this template for the current email."
                        key={template.id}
                        type="button"
                        role="menuitem"
                        onClick={() => applyTemplate(template)}
                      >
                        <strong>{template.name}</strong>
                        <small>{template.description}</small>
                      </TipButton>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
          <ActionWithTip id="sequences.template_save">
            <button
              type="button"
              className="button secondary small"
              disabled={readOnly || !doc.subject.trim() || !doc.html}
              title={readOnly ? readOnlyTip : undefined}
              onClick={() => {
                setTemplateName('');
                setReusable(null);
                setTemplateError('');
                setKeepPrompt(true);
                setTemplateDialog(true);
              }}
            >
              Save as template
            </button>
          </ActionWithTip>
        </div>
      </div>
      {offer.blocked_reason && (
        <Alert>Your scheduled email was returned to drafts: {offer.blocked_reason}</Alert>
      )}
      <VoiceWarnings flags={voiceFlags} />
      {offer.first_email?.reason && !aiUnapproved && (
        <p className="muted">IMT did not write a first email. {offer.first_email.reason}</p>
      )}
      {aiUnapproved && (
        <div className="compose-ai-approval-bar" role="status">
          <span>
            <Sparkles size={14} /> This draft was generated by AI. Review it and approve before
            scheduling it to send later.
            {offer.first_email?.quote && doc.html === offer.saved.document?.html && (
              <>
                {' '}
                Their own words behind it: “{offer.first_email.quote}”{' '}
                {offer.first_email.url && (
                  <a href={offer.first_email.url} target="_blank" rel="noreferrer">
                    Open the page
                  </a>
                )}
              </>
            )}
          </span>
          <ActionWithTip id="company.email_approve_ai">
            <button
              type="button"
              className="button primary small"
              disabled={
                readOnly || preserveDraft || approvingAi || previewPending || !!lead.outreach_hold
              }
              onClick={() => void approveAiDraft()}
            >
              <CheckCircle2 size={14} />
              {approvingAi
                ? 'Approving…'
                : seenRecipient || previewPending
                  ? 'Approve AI draft'
                  : 'Reload preview'}
            </button>
          </ActionWithTip>
        </div>
      )}
      {leadScheduled.length > 0 && (
        <div className="compose-scheduled-bar" role="status">
          <span>
            <Clock size={14} /> {leadScheduled.length} scheduled{' '}
            {leadScheduled.length === 1 ? 'email' : 'emails'} in Outbox — next at{' '}
            <strong>{formatScheduledTime(leadScheduled[0])}</strong> (
            {leadScheduled[0].recipient_tz_label})
          </span>
          <TipButton
            tip="Cancel delivery of the scheduled message."
            type="button"
            className="text-button"
            disabled={readOnly}
            onClick={async () => {
              try {
                await api(projectBase + '/outbox/' + leadScheduled[0].id + '/cancel', {
                  method: 'POST',
                  body: json({ restore_draft: false }),
                });
                setLeadScheduled((items) => items.slice(1));
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            Cancel scheduled
          </TipButton>
        </div>
      )}
      {bouncedNotice}
      {campaign && blocked && (
        <Alert>
          {blocked}{' '}
          <TipButton
            tip="Switch to a single message without sequence follow-ups."
            type="button"
            className="text-button"
            disabled={readOnly}
            title={readOnly ? readOnlyTip : undefined}
            onClick={() => void chooseCampaign(null)}
          >
            Send as a one-off email instead
          </TipButton>
        </Alert>
      )}
      {conflict && (
        <Alert>
          This draft changed in another tab, so it is no longer being saved here.{' '}
          <TipButton
            tip="Load the most recently saved copy of this email."
            type="button"
            className="text-button"
            onClick={() => {
              setConflict(false);
              setError('');
              savedJson.current = '';
              setReload((n) => n + 1);
            }}
          >
            Load the latest draft
          </TipButton>
        </Alert>
      )}
      <div className="composer-grid">
        <div className="composer-edit">
          <div className="compose-fields">
            <div className="compose-from">
              <span>From</span>
              <strong>{from}</strong>
              {brands && brands.length > 0 && (
                <div className="compose-from-brand">
                  <BrandChip lead={lead} brands={brands} />
                  {!lead.brand_fixed_at && onChangeBrand && (
                    <TipButton
                      tip="Choose the brand for this company."
                      type="button"
                      className="text-button"
                      disabled={readOnly}
                      title={readOnly ? readOnlyTip : undefined}
                      onClick={onChangeBrand}
                    >
                      Change brand
                    </TipButton>
                  )}
                </div>
              )}
            </div>
            <label>
              To
              <input
                ref={toInputRef}
                type="email"
                value={doc.to}
                maxLength={200}
                disabled={readOnly}
                placeholder="Recipient email"
                onChange={(e) => {
                  const to = e.target.value;
                  setTickAll(false);
                  setPeople([]);
                  setDoc((current) => ({ ...current, to }));
                }}
              />
            </label>
            {toNote}
            {!doc.reply_to_message_id && (
              <ContactPicker
                key={base}
                base={base}
                disabled={readOnly || scheduling || sending}
                preselect={tickAll}
                first={doc.to}
                selected={people}
                onChange={selectPeople}
              />
            )}
            {people.length > 1 && (
              <small>
                To shows the first recipient. Each selected contact gets a separate email.
              </small>
            )}
            <label>
              Subject
              <input
                ref={subjectInputRef}
                value={doc.subject}
                maxLength={200}
                required
                disabled={readOnly}
                onChange={(e) => setDoc((current) => ({ ...current, subject: e.target.value }))}
              />
            </label>
            <label>
              Preview text
              <input
                value={doc.preview_text}
                maxLength={200}
                disabled={readOnly}
                placeholder="The line an inbox shows after the subject"
                onChange={(e) =>
                  setDoc((current) => ({ ...current, preview_text: e.target.value }))
                }
              />
            </label>
          </div>
          <RichEmailEditor
            value={doc.html}
            onChange={(html) => setDoc((current) => ({ ...current, html }))}
            projectId={projectId}
            mergeFields={mergeFields}
            dnaQuestions={dnaQuestions}
            mergeValues={{ ...offer?.merge_values, ...shown?.recipient_values }}
            snippets={snippets}
            readOnly={readOnly}
            readOnlyTip={readOnlyTip}
            onError={setError}
          />
          {firstEmail !== null && (
            <FirstEmailChecklist
              firstEmail={firstEmail}
              rules={emailRules}
              wordCount={wordCount}
              problems={guardProblems}
              missingMergeFields={missing}
            />
          )}
          {!readOnly && previews.map((item, i) =>
            item.guard_problems?.some((p) => p.code === 'ADDRESS') && (
              <ConfirmAddress
                key={i}
                base={base}
                email={people[i]?.email || doc.to}
                refresh={() => setPreviewRound((r) => r + 1)}
              />
            ),
          )}
          <CompanyImage
            key={base}
            base={base}
            projectId={projectId}
            html={doc.html}
            disabled={readOnly || sending || conflict}
            canInsert={firstEmail === false && !!doc.to && imageRecipient === doc.to}
            onInsert={(markup) =>
              setDoc((current) => ({ ...current, html: current.html + markup }))
            }
          />
          <div className="compose-attachments">
            <TipButton
              tip="Upload a file to attach to this message."
              type="button"
              className="button secondary small"
              disabled={readOnly || uploading || attachments.length >= emailFileLimits.count}
              title={readOnly ? readOnlyTip : undefined}
              onClick={() => attachInput.current?.click()}
            >
              <Paperclip size={14} />
              {uploading ? 'Uploading…' : 'Attach files'}
            </TipButton>
            <input
              ref={attachInput}
              type="file"
              multiple
              hidden
              disabled={readOnly}
              accept={attachmentAccept}
              onChange={(e) => {
                const files = [...(e.target.files || [])];
                e.target.value = '';
                if (readOnly) return;
                void attach(files);
              }}
            />
            <small className="muted">
              PDF, Word, Excel, PowerPoint, CSV, text or images · up to 10 MB each, 20 MB in total
              {attachments.length ? ' · ' + formatSize(size) + ' attached' : ''}
            </small>
            {attachments.length > 0 && (
              <ul className="compose-files">
                {attachments.map((file) => (
                  <li key={file.id}>
                    <Paperclip size={13} />
                    <a href={fileUrl(projectId, file.id)} target="_blank" rel="noreferrer">
                      {file.filename}
                    </a>
                    <small>{formatSize(file.size)}</small>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={'Remove ' + file.filename}
                      disabled={readOnly}
                      title={readOnly ? readOnlyTip : undefined}
                      onClick={() =>
                        setAttachments((current) => current.filter((item) => item.id !== file.id))
                      }
                    >
                      <X size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {replaced && !suggestion && doc.html === replaced.used && (
            <p className="muted" role="status">
              The new version is in your email.{' '}
              <TipButton
                tip="Put back the wording you had before."
                type="button"
                className="text-button"
                disabled={readOnly}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => {
                  setDoc((current) => ({ ...current, ...replaced.before }));
                  setAiUnapproved(replaced.unapproved);
                  setReplaced(null);
                }}
              >
                Undo
              </TipButton>
            </p>
          )}
          {unchecked && !suggestion && (
            <div className="ai-suggestion" role="status">
              <p>
                This email uses {rewriteFieldList}, which hold notes written for your team. Fix and
                humanize fills them in and rewrites the wording so it sounds natural. You read the
                result before it is used.
              </p>
              <div className="form-actions">
                <ActionWithTip id="company.email_check_fields">
                  <button
                    type="button"
                    className="button primary"
                    disabled={
                      readOnly || checkingFields || fillingFields || improving || draftingAi
                    }
                    title={readOnly ? readOnlyTip : undefined}
                    onClick={() => void humanize()}
                  >
                    {checkingFields ? <Spinner text="Reading it through…" /> : 'Fix and humanize'}
                  </button>
                </ActionWithTip>
                {ignoredRewrite && (
                  <ActionWithTip id="company.email_fill_fields">
                    <button
                      type="button"
                      className="button secondary"
                      disabled={
                        readOnly || fillingFields || checkingFields || improving || draftingAi
                      }
                      title={readOnly ? readOnlyTip : undefined}
                      onClick={() => void fillFieldsWithoutAi()}
                    >
                      {fillingFields ? (
                        <Spinner text="Filling fields…" />
                      ) : (
                        'Fill the fields without AI'
                      )}
                    </button>
                  </ActionWithTip>
                )}
              </div>
            </div>
          )}
          {suggestion && (
            <section className="ai-suggestion" aria-label="AI suggestion">
              <div className="ai-suggestion-head">
                <Sparkles size={15} />
                <strong>
                  {suggestion.kept === undefined ? 'Suggested rewrite' : 'Fixed and humanized'}
                </strong>
                <small>Nothing changes unless you use it.</small>
              </div>
              <p className="ai-subject">
                <small>Subject</small>
                {suggestion.subject}
              </p>
              <iframe title="Suggested rewrite" sandbox="" srcDoc={framed(suggestion.html)} />
              {suggestion.warning && <Alert>{suggestion.warning}</Alert>}
              <VoiceWarnings flags={suggestion.voice_flags} />
              {suggestion.notes && <p className="muted">{suggestion.notes}</p>}
              <div className="form-actions">
                <TipButton
                  tip="Dismiss the suggestion and keep your text."
                  type="button"
                  className="button secondary"
                  onClick={() => {
                    if (suggestionFromHumanize || unchecked) setIgnoredRewrite(true);
                    setSuggestion(null);
                  }}
                >
                  Ignore
                </TipButton>
                <TipButton
                  tip="Replace the current text with this suggestion."
                  type="button"
                  className="button primary"
                  disabled={readOnly}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => {
                    setReplaced({
                      before: {
                        subject: doc.subject,
                        preview_text: doc.preview_text,
                        html: doc.html,
                      },
                      unapproved: aiUnapproved,
                      used: suggestion.html,
                    });
                    setDoc((current) => ({
                      ...current,
                      subject: suggestion.subject,
                      html: suggestion.html,
                      ...(suggestion.preview_text !== undefined && {
                        preview_text: suggestion.preview_text,
                      }),
                    }));
                    setVoiceFlags(suggestion.voice_flags);
                    setAiUnapproved(true);
                    setSuggestion(null);
                  }}
                >
                  Use this version
                </TipButton>
              </div>
            </section>
          )}
        </div>
        <div className="composer-preview">
          <div className="compose-preview-head">
            <span className="eyebrow">PREVIEW</span>
            <div className="device-toggle">
              <button
                type="button"
                className={device === 'desktop' ? 'is-on' : ''}
                aria-label="Desktop preview"
                onClick={() => setDevice('desktop')}
              >
                <Monitor size={15} />
              </button>
              <button
                type="button"
                className={device === 'mobile' ? 'is-on' : ''}
                aria-label="Mobile preview"
                onClick={() => setDevice('mobile')}
              >
                <Smartphone size={15} />
              </button>
            </div>
          </div>
          {group && (
            <div className="form-actions">
              <button
                type="button"
                className="button secondary"
                disabled={!previewIndex}
                onClick={() => setPreviewId(people[previewIndex - 1].id)}
              >
                Previous
              </button>
              <span aria-live="polite">
                {previewIndex + 1} of {people.length} · {previewPerson.email}
              </span>
              <button
                type="button"
                className="button secondary"
                disabled={previewIndex === people.length - 1}
                onClick={() => setPreviewId(people[previewIndex + 1].id)}
              >
                Next
              </button>
            </div>
          )}
          {missing.length > 0 && (
            <Alert>
              Fill these fields or edit the message before sending:{' '}
              {missing.map((field) => '{{' + field + '}}').join(', ')}.
            </Alert>
          )}
          {(mustFixWarnings.length > 0 || goodToKnowWarnings.length > 0) && (
            <div className="checks-box">
              <strong>
                <TriangleAlert size={15} />
                Before you send
              </strong>
              {mustFixWarnings.length > 0 && (
                <div className="checks-section is-blocking">
                  <span className="checks-section-title">Must fix</span>
                  <ul>
                    {mustFixWarnings.map((warning, i) => (
                      <li key={i} className="compose-guard-item">
                        {warning}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {goodToKnowWarnings.length > 0 && (
                <div className="checks-section is-advisory">
                  <span className="checks-section-title">Good to know</span>
                  <ul>
                    {goodToKnowWarnings.map((warning, i) => (
                      <li key={i}>{warning}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
          {previewError && (
            <Alert>
              {previewError}{' '}
              {!aiUnapproved && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => setPreviewRound((n) => n + 1)}
                >
                  Reload preview
                </button>
              )}
            </Alert>
          )}
          {shown?.subject && (
            <p className="ai-subject">
              <small>Subject</small>
              {shown.subject}
            </p>
          )}
          {shown?.preview_line && (
            <p className="ai-subject">
              <small>Inbox preview</small>
              {shown.preview_line}
            </p>
          )}
          <div className={'preview-frame ' + device}>
            {/* Sandboxed with no allow-scripts: the preview renders, it never executes. */}
            <iframe
              key={group ? shown?.reviewed : undefined}
              title="Email preview"
              sandbox=""
              srcDoc={preview}
              onLoad={() => setLoadedPreview(shown)}
            />
          </div>
          {group && !readOnly && (
            <button
              type="button"
              className="button secondary"
              disabled={!!sharedLock || loadedPreview !== shown || approvedShown}
              onClick={() => {
                const hash = shown?.reviewed;
                if (hash && loadedPreview === shown)
                  setApproved((prior) => ({ ...prior, [previewPerson.id]: hash }));
              }}
            >
              {approvedShown ? 'Approved' : 'Approve email'} for {previewPerson.email}
            </button>
          )}
        </div>
      </div>
      {campaign && (
        <section ref={followupsRef} className="compose-followups" aria-label="Follow-ups">
          <div className="compose-followups-head">
            <CalendarClock size={17} />
            <div>
              <strong>After you send, {campaign.name} continues on its own</strong>
              <small>
                Set only the date and time of each follow-up. The messages come from the sequence
                {campaign.stop_on_reply ? ' and stop as soon as the company replies' : ''}.
                {campaign.status !== 'ACTIVE' &&
                  ' This sequence is ' +
                    label(campaign.status).toLowerCase() +
                    ', so follow-ups wait until a Manager starts it.'}
              </small>
            </div>
          </div>
          {campaign.steps.length > 1 ? (
            <ol className="compose-followup-list">
              {campaign.steps.slice(1).map((step, index) => {
                const call = step.channel === 'call';
                return (
                  <li key={index}>
                    <span>
                      <strong>
                        {call && <Phone size={12} aria-hidden="true" />} Step {index + 2} ·{' '}
                        {stepChannelLabels[step.channel ?? 'email']}
                      </strong>
                      <small>{stepTitle(step)}</small>
                    </span>
                    <label>
                      Date
                      <input
                        type="date"
                        value={followups[index]?.date || ''}
                        disabled={readOnly}
                        onChange={(e) => {
                          setCustomDates(true);
                          setFollowups((list) =>
                            list.map((item, n) =>
                              n === index ? { ...item, date: e.target.value } : item,
                            ),
                          );
                        }}
                      />
                    </label>
                    <label>
                      Time
                      <input
                        type="time"
                        value={followups[index]?.time || ''}
                        disabled={readOnly}
                        onChange={(e) => {
                          setCustomDates(true);
                          setFollowups((list) =>
                            list.map((item, n) =>
                              n === index ? { ...item, time: e.target.value } : item,
                            ),
                          );
                        }}
                      />
                    </label>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="muted">This sequence has a single message, so nothing follows.</p>
          )}
          {followupProblem && <p className="compose-followup-problem">{followupProblem}</p>}
        </section>
      )}
      {sendError &&
        (isGateMessage(sendError) ? (
          <GateLock message={sendError} onOpenCheck={onOpenCheck} />
        ) : (
          <div className="compose-guard-block" role="alert">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>{sendError}</span>
          </div>
        ))}
      <details
        className="compose-prompt"
        open={promptOpen}
        onToggle={(event) => setPromptOpen(event.currentTarget.open)}
      >
        <summary>Tell AI how to write this email</summary>
        <div className="form-stack">
          {Boolean(offer.services?.length) && (
            <label>
              Service to offer <InfoTip id="company.email_service" />
              <select
                value={service}
                disabled={readOnly || improving || draftingAi || checkingFields}
                onChange={(e) => setService(e.target.value)}
              >
                <option value="">Any service</option>
                {offer.services?.map((name) => (
                  <option key={name} value={name}>
                    {name}
                    {name === offer.best_service ? ' (best fit)' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Your prompt
            <textarea
              rows={3}
              maxLength={1000}
              value={prompt}
              disabled={readOnly}
              placeholder="Example: Open with what their website lacks for someone who wants to book, then offer one idea. Keep it under 90 words."
              onChange={(e) => setPrompt(e.target.value)}
            />
          </label>
          <ActionWithTip id="company.email_prompt">
            <button
              type="button"
              className="button secondary"
              disabled={
                readOnly || improving || draftingAi || checkingFields || !doc.html || !prompt.trim()
              }
              title={readOnly ? readOnlyTip : undefined}
              onClick={() => void improve(prompt.trim())}
            >
              {improving ? <Spinner text="Rewriting…" /> : 'Rewrite with my prompt'}
            </button>
          </ActionWithTip>
        </div>
      </details>
      {lockNotices.map((notice, idx) => (
        <div key={idx} className="inline-notice compose-lock-notice" role="status">
          <TriangleAlert size={17} aria-hidden="true" />
          <span>
            <strong>
              {onlyLaterLocked || (idx === 1 && notice === laterLock)
                ? laterTitle
                : 'Cannot send yet:'}
            </strong>{' '}
            {notice.reason}
          </span>
          {notice.fix &&
            (notice.fix.href ? (
              <TipLink tip={notice.fix.tip} className="text-button" href={notice.fix.href}>
                {notice.fix.label}
              </TipLink>
            ) : (
              <TipButton
                tip={notice.fix.tip}
                type="button"
                className="text-button"
                onClick={notice.fix.onClick}
              >
                {notice.fix.label}
              </TipButton>
            ))}
        </div>
      ))}
      <div className="compose-actions">
        <div className="compose-ai-draft-group">
          <select
            aria-label="AI draft angle"
            className="compose-ai-angle"
            value={angle}
            disabled={readOnly || draftingAi || improving}
            onChange={(e) => setAngle(e.target.value as DraftAngle)}
          >
            {(Object.keys(draftAngleLabels) as DraftAngle[]).map((key) => (
              <option key={key} value={key}>
                {draftAngleLabels[key]}
              </option>
            ))}
          </select>
          <ActionWithTip id="company.email_ai_draft">
            <button
              type="button"
              className="button secondary"
              disabled={readOnly || draftingAi || improving}
              onClick={() => void draftWithAi()}
              title={
                readOnly
                  ? readOnlyTip
                  : 'Drafts a fresh evidence-backed email for your review. Nothing is sent or saved until you accept it.'
              }
            >
              {draftingAi ? (
                <Spinner text="Drafting…" />
              ) : (
                <>
                  <Wand2 size={15} />
                  Draft with AI
                </>
              )}
            </button>
          </ActionWithTip>
        </div>
        {!unchecked && (
          <ActionWithTip id="company.email_check_fields">
            <button
              type="button"
              className="button secondary"
              disabled={readOnly || checkingFields || improving || draftingAi || !doc.html}
              title={readOnly ? readOnlyTip : undefined}
              onClick={() => void humanize()}
            >
              {checkingFields ? <Spinner text="Reading it through…" /> : 'Fix and humanize'}
            </button>
          </ActionWithTip>
        )}
        <ActionWithTip id="company.email_ai_draft">
          <button
            type="button"
            className="button secondary"
            disabled={readOnly || improving || draftingAi || !doc.html}
            onClick={() => void improve()}
            title={
              readOnly
                ? readOnlyTip
                : 'Suggests a clearer subject and message. Nothing is sent or saved until you accept it.'
            }
          >
            {improving ? (
              <Spinner text="Thinking…" />
            ) : (
              <>
                <Sparkles size={15} />
                Improve with AI
              </>
            )}
          </button>
        </ActionWithTip>
        <TipButton
          tip="Return to the beginning of email preparation."
          type="button"
          className="text-button"
          disabled={readOnly || preserveDraft}
          title={readOnly ? readOnlyTip : undefined}
          onClick={async () => {
            if (!window.confirm('Discard this draft and start again?')) return;
            try {
              await api(base + '/email/draft', { method: 'DELETE' });
              savedJson.current = '';
              revision.current = 0;
              setReload((n) => n + 1);
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          <RotateCcw size={13} />
          Start over
        </TipButton>
        <span className="compose-actions-gap" />
        <ActionWithTip id="company.email_save_draft">
          <button
            type="button"
            className="button secondary"
            disabled={readOnly || preserveDraft || conflict}
            title={readOnly ? readOnlyTip : 'Save this draft now'}
            onClick={() => {
              savedJson.current = '';
              save(documentJson);
            }}
          >
            <Save size={14} />
            Save draft
          </button>
        </ActionWithTip>
        <ActionWithTip id="company.email_send_later" reason={laterReasonText || undefined}>
          <button
            type="button"
            className="button secondary"
            title={laterReasonText || 'Schedule this email in the recipient’s working hours'}
            disabled={Boolean(laterLock)}
            onClick={() => {
              setSendError('');
              setScheduleOpen(true);
            }}
          >
            <Clock size={15} />
            Send later
          </button>
        </ActionWithTip>
        <ActionWithTip
          id={people.length > 1 ? 'company.email_contacts' : 'company.email_send'}
          reason={primaryReasonText || undefined}
        >
          <button
            type="button"
            className="button primary"
            title={primaryReasonText || undefined}
            disabled={Boolean(primaryLock)}
            onClick={() => (people.length > 1 ? void scheduleSend(true) : void send())}
          >
            {sending ? (
              <Spinner text="Sending…" />
            ) : (
              <>
                <Mail size={15} />
                {people.length > 1
                  ? 'Queue ' + people.length + ' for next working slot'
                  : campaign
                    ? 'Send & start sequence'
                    : 'Send email'}
              </>
            )}
          </button>
        </ActionWithTip>
      </div>
      {!readOnly && !lead.outreach_hold && scheduleOpen && (
        <Modal title="Schedule email" onClose={() => !scheduling && setScheduleOpen(false)}>
          <form
            className="form-stack"
            onSubmit={(e) => {
              e.preventDefault();
              void scheduleSend();
            }}
          >
            <p className="muted">
              Choose a working day and hour in the recipient’s time zone (
              <strong>{offer.default_send_later?.timezone_label || 'UTC'}</strong>). Default is next
              working day at 09:00. Every sending gate is checked again at send time.
            </p>
            {campaign && !customDates && (
              <p>
                Follow-up dates will be calculated from this opening email using the sequence
                delays.
              </p>
            )}
            <div className="compose-schedule-fields">
              <label>
                Date (recipient time)
                <input
                  type="date"
                  required
                  value={scheduleDate}
                  onChange={(e) => setScheduleDate(e.target.value)}
                />
              </label>
              <label>
                Time (recipient time)
                <input
                  type="time"
                  required
                  value={scheduleTime}
                  onChange={(e) => setScheduleTime(e.target.value)}
                />
              </label>
            </div>
            {sendError && <Alert>{sendError}</Alert>}
            <div className="form-actions">
              <button
                type="button"
                className="button secondary"
                disabled={scheduling}
                onClick={() => setScheduleOpen(false)}
              >
                Cancel
              </button>
              <ActionWithTip id="company.email_send_later">
                <button
                  type="submit"
                  className="button primary"
                  disabled={!!laterLock || !scheduleDate || !scheduleTime}
                >
                  {scheduling ? 'Scheduling…' : 'Schedule email'}
                </button>
              </ActionWithTip>
            </div>
          </form>
        </Modal>
      )}
      {!readOnly && templateDialog && (
        <Modal title="Save as draft template" onClose={() => setTemplateDialog(false)}>
          <form
            className="form-stack"
            onSubmit={async (e) => {
              e.preventDefault();
              setTemplateError('');
              try {
                const { subject, preview_text, html } = reusable ?? doc;
                await api<LibraryTemplate>(projectBase + '/templates', {
                  method: 'POST',
                  body: json({
                    name: templateName,
                    purpose: templatePurpose,
                    availability: templateAvailability,
                    brand_id: lead.brand_id ?? null,
                    description: 'Saved from composer',
                    subject,
                    preview_text,
                    html,
                    service,
                    ai_prompt: keepPrompt ? prompt.trim() : '',
                  }),
                });
                setSaveState('Template saved as draft');
                setTemplateDialog(false);
              } catch (e) {
                setTemplateError((e as Error).message);
              }
            }}
          >
            <p className="muted">
              Templates start as Drafts. A Manager approves project templates before they appear in
              the composer picker for the whole team.
            </p>
            <label>
              Template name
              <input
                autoFocus
                required
                value={templateName}
                maxLength={100}
                onChange={(e) => setTemplateName(e.target.value)}
              />
            </label>
            {templateError && <Alert>{templateError}</Alert>}
            {reusable ? (
              <>
                <p className="muted">
                  This is what will be saved.{' '}
                  {reusable.kept > 0
                    ? `AI left ${reusable.kept} ${reusable.kept === 1 ? 'line' : 'lines'} as written, so check for details about this company.`
                    : 'Check that no details about this company are left.'}
                </p>
                <p className="ai-subject">
                  <small>Subject</small>
                  {reusable.subject}
                </p>
                <iframe title="Template to save" sandbox="" srcDoc={framed(reusable.html)} />
                <TipButton
                  tip="Save the email exactly as it is written now instead."
                  type="button"
                  className="text-button"
                  onClick={() => setReusable(null)}
                >
                  Keep my original wording
                </TipButton>
              </>
            ) : (
              <ActionWithTip id="company.email_as_template">
                <button
                  type="button"
                  className="button secondary"
                  disabled={makingReusable}
                  onClick={() => void makeReusable()}
                >
                  {makingReusable ? (
                    <Spinner text="Finding this company’s details…" />
                  ) : (
                    'Swap company details for merge fields'
                  )}
                </button>
              </ActionWithTip>
            )}
            {prompt.trim() && (
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={keepPrompt}
                  onChange={(e) => setKeepPrompt(e.target.checked)}
                />
                <span>
                  Keep my prompt with this template. AI follows it each time someone opens the
                  template.
                </span>
              </label>
            )}
            <div className="compose-schedule-fields">
              <label>
                Purpose
                <select
                  value={templatePurpose}
                  onChange={(e) =>
                    setTemplatePurpose(
                      e.target.value as 'first_email' | 'follow_up' | 'reply' | 'meeting',
                    )
                  }
                >
                  <option value="first_email">First email</option>
                  <option value="follow_up">Follow-up</option>
                  <option value="reply">Reply</option>
                  <option value="meeting">Meeting</option>
                </select>
              </label>
              <label>
                Availability
                <select
                  value={templateAvailability}
                  onChange={(e) => setTemplateAvailability(e.target.value as 'project' | 'me')}
                >
                  <option value="project">Whole project</option>
                  <option value="me">Only me</option>
                </select>
              </label>
            </div>
            <div className="form-actions">
              <button
                type="button"
                className="button secondary"
                onClick={() => setTemplateDialog(false)}
              >
                Cancel
              </button>
              <TipButton
                tip="Store this draft as a reusable template."
                className="button primary"
                disabled={makingReusable || !templateName.trim()}
              >
                Save draft template
              </TipButton>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
