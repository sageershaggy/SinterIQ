import { TipButton } from './ui/InfoTip';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  History,
  Mail,
  Phone,
  ScanLine,
  Users,
} from 'lucide-react';
import type {
  CriterionResult,
  Decision,
  Evidence,
  Lead,
  LeadFeedback,
  NextStep,
  Project,
  Run,
  User,
} from '../shared/types';
import { fitVerdict } from '../shared/types';
import type { LeadSection, LeadTab } from './navigation';
import { api, date, json, label } from './api';
import { ActionWithTip, Alert, Badge, Empty, ExternalLink, Spinner } from './ui';
import { CheckCompany } from './CheckCompany';
import { QuickDecisionCard } from './QuickDecision';
import {
  CompanyQualificationView,
  type QualificationSectionId,
} from './CompanyTabsView';
import {
  FitBands,
  RunFindings,
  SourceLinks,
  fitBandsText,
  ruleOutcomeLabel,
} from './LeadInsight';
import { useViewAs } from './ViewAs';

const nextStepLabels: Record<NextStep, { label: string; hint: string }> = {
  CALL_READY: { label: 'Call ready', hint: 'Strong fit. Review the company’s call script before dialling.' },
  SEND_EMAIL: { label: 'Send an email', hint: 'Good fit. Open with an email before calling.' },
  REVIEW_WITH_CLIENT: {
    label: 'Review with client',
    hint: 'Partial fit or open questions. Confirm before any outreach.',
  },
  NONE: { label: 'No outreach', hint: 'Not a fit, or not qualified against current training.' },
};

export function NextStepBadge({ step }: { step: NextStep }) {
  const meta = nextStepLabels[step];
  const icon =
    step === 'CALL_READY' ? <Phone size={12} /> : step === 'SEND_EMAIL' ? <Mail size={12} /> : null;
  return (
    <span className={'next-step next-step-' + step.toLowerCase()} title={meta.hint}>
      {icon}
      {meta.label}
    </span>
  );
}

function Criteria({
  items,
  kind,
  evidence,
}: {
  items: CriterionResult[];
  kind: 'criterion' | 'exclusion';
  evidence: Evidence[];
}) {
  return (
    <div className="criteria-list">
      {items.map((item, index) => (
        <div className="criterion" key={index}>
          <div>
            <span className="criterion-number">{String(index + 1).padStart(2, '0')}</span>
            <strong>{item.criterion}</strong>
            <Badge value={item.outcome}>{ruleOutcomeLabel(item.outcome, kind)}</Badge>
          </div>
          <p>{item.evidence}</p>
          {item.outcome === 'MATCH' && item.trigger_quote && <blockquote>{item.trigger_quote}</blockquote>}
          <SourceLinks ids={item.source_ids} evidence={evidence} />
        </div>
      ))}
    </div>
  );
}

/**
 * Lead-level correction. Never rewrites the stored analysis; joins the project training library
 * so the next published version reflects the reviewer's judgment.
 */
function FeedbackSection({
  base,
  runId,
  feedback,
  onSaved,
}: {
  base: string;
  runId: number | null;
  feedback: LeadFeedback[];
  onSaved: () => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [verdict, setVerdict] = useState<'CORRECT' | 'INCORRECT'>('INCORRECT');
  const [expected, setExpected] = useState<Decision>('NOT_A_TARGET');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  return (
    <div className="feedback-tab">
      <p className="muted">
        Tell the project what this analysis got right or wrong. Corrections become part of the
        training library and are applied when an administrator publishes the next training version.
        The stored analysis and the lead&apos;s decision are never rewritten.
      </p>
      {error && <Alert>{error}</Alert>}
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (readOnly) return;
          setBusy(true);
          setError('');
          try {
            await api(base + '/feedback', {
              method: 'POST',
              body: json({
                run_id: runId,
                verdict,
                expected_decision: verdict === 'INCORRECT' ? expected : null,
                notes,
              }),
            });
            setNotes('');
            onSaved();
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          This qualification was
          <select disabled={readOnly} title={readOnly ? readOnlyTip : undefined} value={verdict} onChange={(e) => setVerdict(e.target.value as typeof verdict)}>
            <option value="INCORRECT">Wrong — the training needs to change</option>
            <option value="CORRECT">Right — reinforce this reasoning</option>
          </select>
        </label>
        {verdict === 'INCORRECT' && (
          <label>
            It should have been
            <select disabled={readOnly} title={readOnly ? readOnlyTip : undefined} value={expected} onChange={(e) => setExpected(e.target.value as Decision)}>
              <option value="NOT_A_TARGET">Not a fit</option>
              <option value="QUALIFIED">Qualified</option>
              <option value="NEEDS_REVIEW">Needs review</option>
            </select>
          </label>
        )}
        <label>
          What the training should learn
          <textarea
            disabled={readOnly}
            title={readOnly ? readOnlyTip : undefined}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={4}
            minLength={15}
            maxLength={4000}
            required
            placeholder="Explain the rule or distinction that was missed, so future research applies it."
          />
          <small>At least 15 characters. Describe the rule, not just this one company.</small>
        </label>
        <div className="form-actions">
          <ActionWithTip id="company.feedback_save">
            <button
              className="button primary"
              disabled={readOnly || busy}
              title={readOnly ? readOnlyTip : undefined}
            >
              {busy ? <Spinner text="Saving…" /> : 'Add to training library'}
            </button>
          </ActionWithTip>
        </div>
      </form>
      <h3>Feedback on this lead</h3>
      {feedback.length ? (
        feedback.map((item) => (
          <div className="human-review-history" key={item.id}>
            <div>
              <Badge value={item.verdict === 'CORRECT' ? 'QUALIFIED' : 'NEEDS_REVIEW'}>
                {item.verdict === 'CORRECT' ? 'Confirmed' : 'Corrected'}
              </Badge>
              <small>
                {item.created_by} · {date(item.created_at)} ·{' '}
                {item.applied_version
                  ? 'applied in training v' + item.applied_version
                  : 'awaiting the next published training version'}
              </small>
            </div>
            {item.expected_decision && (
              <p>
                <strong>Should have been:</strong> {label(item.expected_decision)}
              </p>
            )}
            <p>{item.notes}</p>
          </div>
        ))
      ) : (
        <p className="muted">No feedback recorded for this lead yet.</p>
      )}
    </div>
  );
}

function toQualificationSection(
  section: LeadSection | undefined,
  isSales: boolean,
): QualificationSectionId | null {
  if (section === 'reasoning' || section === 'evidence' || section === 'history') return section;
  if (section === 'feedback' && !isSales) return 'feedback';
  return null;
}

/**
 * Qualification tab: Quick decision on top, followed by collapsible sections for
 * Reasoning, Evidence, History, and (for non-Sales) Training feedback.
 */
export function CompanyQualification({
  project,
  base,
  lead,
  user,
  ready,
  readOnly,
  readOnlyTip,
  section,
  run,
  runId,
  onSelectRun,
  onEraseContact,
  onQualify,
  onTraining,
  onTab,
  onLeadPatch,
  onChanged,
  notify,
}: {
  project: Project;
  base: string;
  lead: Lead;
  user: User;
  ready: boolean;
  readOnly: boolean;
  readOnlyTip: string;
  section?: LeadSection;
  run: Run | undefined;
  runId: number | null;
  onSelectRun: (id: number | null) => void;
  onEraseContact: () => void;
  onQualify: () => void;
  onTraining: () => void;
  onTab: (tab: LeadTab, section?: LeadSection) => void;
  onLeadPatch: (patch: Partial<Lead>) => void;
  onChanged: () => void;
  notify: (text: string) => void;
}) {
  const isSales = user.role === 'sales';
  const [openSections, setOpenSections] = useState<Record<QualificationSectionId, boolean>>(() => {
    const initial = toQualificationSection(section, isSales);
    return {
      reasoning: true,
      evidence: initial === 'evidence',
      history: initial === 'history',
      feedback: initial === 'feedback',
    };
  });
  const reasoningRef = useRef<HTMLElement | null>(null);
  const evidenceRef = useRef<HTMLElement | null>(null);
  const historyRef = useRef<HTMLElement | null>(null);
  const feedbackRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const target = toQualificationSection(section, isSales);
    if (!target || target==='reasoning') return;
    setOpenSections((current) => ({ ...current, [target]: true }));
    const timer = setTimeout(() => {
      const ref =
        target === 'evidence'
          ? evidenceRef
          : target === 'history'
            ? historyRef
            : target === 'feedback'
              ? feedbackRef
              : reasoningRef;
      ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
    return () => clearTimeout(timer);
  }, [section, isSales]);

  function toggleSection(id: QualificationSectionId) {
    setOpenSections((current) => ({ ...current, [id]: !current[id] }));
  }

  const emptyRun = (
    <Empty icon={<ScanLine size={28} />} title="Ready for a closer look">
      {ready
        ? 'Run qualification to see the fit score, evidence, rule-by-rule assessment and research gaps.'
        : 'Publish project training, then return to qualify this lead.'}
    </Empty>
  );

  const top = (
    <>
      {(!run || run.id===lead.latest_run_id) && <CheckCompany
        projectId={project.id}
        onInspect={(target) => {
          setOpenSections((current) => ({ ...current, [target]: true }));
          const ref = target === 'evidence' ? evidenceRef : historyRef;
          requestAnimationFrame(() => ref.current?.scrollIntoView({ block: 'start' }));
        }}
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
      />}
      {!isSales && (<details open={!run}><summary>Quick screening · Does not change the stage</summary>
        <QuickDecisionCard
          base={base}
          lead={lead}
          ready={ready}
          onQualify={onQualify}
          onDecided={onChanged}
          notify={notify}
        /></details>
      )}
      {run && runId===lead.latest_run_id && !lead.stale && !lead.outreach_hold && lead.result_changed_after_retraining && !isSales && (
        <RetrainingReview key={run.id} run={run} base={base} disabled={readOnly} onChanged={onChanged} />
      )}
      {run && runId !== lead.latest_run_id && (
        <div className="inline-notice">
          <History size={17} />
          <span>You are viewing an earlier analysis.</span>
          <TipButton
            tip="Switch to the newest check for this company."
            type="button"
            className="text-button"
            data-readonly-allow="1"
            onClick={() => onSelectRun(lead.latest_run_id)}
          >
            View latest
          </TipButton>
        </div>
      )}
    </>
  );

  const reasoningBody = !run ? (
    emptyRun
  ) : (
    <div className="result-content">
      <div className={'result-metrics' + (isSales ? ' is-three' : '')}>
        <div>
          <small>AI RECOMMENDATION</small>
          <Badge value={run.id === lead.latest_run_id ? fitVerdict(run.result.decision, run.result.score) : run.result.decision} />
        </div>
        <div title={fitBandsText}>
          <small>FIT SCORE</small>
          <strong>
            {run.result.score}
            <span>/100</span>
          </strong>
        </div>
        <div>
          <small>CONFIDENCE</small>
          <strong>
            {run.result.confidence}
            <span>%</span>
          </strong>
        </div>
        {!isSales && (
          <div>
            <small>TRAINING</small>
            <strong>v{run.training_version}</strong>
          </div>
        )}
      </div>
      <FitBands
        review={run.result.decision === 'NEEDS_REVIEW'}
        inline
        score={run.id === lead.latest_run_id && !lead.stale ? run.result.score : null}
      />
      <section className="reasoning-summary">
        <span className="eyebrow">WHY THIS RECOMMENDATION</span>
        {run.result.score === 0 && run.result.exclusions.some((rule) => rule.outcome === 'MATCH') ? (
          <div className="gaps-box">
            <strong>Why the score is zero</strong>
            <p>The following exclusions overrode {run.result.criteria.filter((rule) => rule.outcome === 'MATCH').length} of {run.result.criteria.length} positive matches.</p>
            <ul>
              {run.result.exclusions.filter((rule) => rule.outcome === 'MATCH').map((rule, i) => (
                <li key={i}>{rule.criterion} <SourceLinks ids={rule.source_ids} evidence={run.evidence} /></li>
              ))}
            </ul>
          </div>
        ) : run.result.score === 0 && (
          <p>No positive criteria were verified. Check the evidence gaps below.</p>
        )}
        {run.result.decision === 'NEEDS_REVIEW' && (
          <p><strong>Review needed.</strong> Check the evidence before making a decision.</p>
        )}
        <p>{run.result.summary}</p>
        <small>
          {run.created_by} · {date(run.created_at)} · {run.model}
        </small>
      </section>
      <RunFindings run={run} />
      {(lead.next_step !== 'NONE' || run.result.outreach?.call_script) && (
        <section className="outreach-box">
          <div className="outreach-heading">
            <NextStepBadge step={lead.next_step} />
            <small>
              Fit {run.result.score}/100 · {nextStepLabels[lead.next_step].hint}
            </small>
          </div>
          {lead.contact_name && (
            <p className="outreach-contact">
              <Users size={15} />
              <span>
                <strong>{lead.contact_name}</strong>
                {lead.contact_role && <small> · {lead.contact_role}</small>}
              </span>
              {!isSales && (
                <TipButton
                  tip="Remove the primary contact and company contact details."
                  type="button"
                  className="text-button"
                  disabled={readOnly}
                  onClick={onEraseContact}
                  title={readOnly ? readOnlyTip : 'Remove the primary contact and company contact details'}
                >
                  Remove contact
                </TipButton>
              )}
            </p>
          )}
          {run.result.outreach?.why_qualified && (
            <>
              <h3>Why this lead qualifies</h3>
              <p>{run.result.outreach.why_qualified}</p>
            </>
          )}
          {run.result.outreach?.call_script && (
            <>
              <h3>Call opener</h3>
              <blockquote className="call-script">{run.result.outreach.call_script}</blockquote>
              <small className="fine-print">
                Read this as a starting point and verify every claim against the Evidence section
                before contacting anyone.
              </small>
            </>
          )}
        </section>
      )}
      <h3>Qualification criteria</h3>
      <p className="rule-legend">
        Every approved rule is evaluated as Meets, Does not meet or Unable to verify. Unable to
        verify is used only after research could not settle it, and Meets needs a web source or
        your lead list.
      </p>
      <Criteria items={run.result.criteria} kind="criterion" evidence={run.evidence} />
      <h3>Exclusion checks</h3>
      {run.result.exclusions.length ? (
        <Criteria items={run.result.exclusions} kind="exclusion" evidence={run.evidence} />
      ) : (
        <p className="muted">
          {isSales
            ? 'No exclusion checks recorded.'
            : 'No exclusion rules defined in this training version.'}
        </p>
      )}
      {run.result.gaps.length > 0 && (
        <section className="gaps-box">
          <h3>Evidence gaps</h3>
          <ul>
            {run.result.gaps.map((gap, i) => (
              <li key={i}>{gap}</li>
            ))}
          </ul>
        </section>
      )}
      {run.result.next_steps.length > 0 && (
        <>
          <h3>Next research steps</h3>
          <ul className="next-steps">
            {run.result.next_steps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ul>
        </>
      )}

    </div>
  );

  const evidenceBody = !run ? (
    emptyRun
  ) : (
    <div className="evidence-list">
      <p className="muted">
        These are the exact source excerpts supplied to this analysis. Source IDs connect them to
        the reasoning.
      </p>
      {run.evidence.map((item) => (
        <details key={item.id}>
          <summary>
            <span className="evidence-id">{item.id}</span>
            {item.title}
          </summary>
          <div className="evidence-content">
            {item.url && <ExternalLink url={item.url} />}
            <small>Captured {date(item.captured_at)}</small>
            <pre>{item.content}</pre>
          </div>
        </details>
      ))}
    </div>
  );

  const historyBody = !run ? (
    emptyRun
  ) : (
    <div className="history-list">
      <h3>Qualification runs</h3>
      {lead.runs?.map((item) => (
        <TipButton
          tip="Inspect the evidence from this check."
          type="button"
          className={'run-history ' + (item.id === runId ? 'selected' : '')}
          key={item.id}
          data-readonly-allow="1"
          onClick={() => {
            onSelectRun(item.id);
            setOpenSections((current) => ({ ...current, reasoning: true }));
            setTimeout(() => {
              reasoningRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }, 50);
          }}
        >
          <span>
            <strong>
              {isSales
                ? 'Qualification check'
                : `Training v${item.training_version} · lead revision ${item.lead_revision}`}
            </strong>
            <small>
              {date(item.created_at)} · {item.created_by} · {item.model}
            </small>
          </span>
          <Badge value={item.id === lead.latest_run_id ? fitVerdict(item.result.decision, item.result.score) : item.result.decision} />
          <ArrowRight size={16} />
        </TipButton>
      ))}
      <h3>Decision history</h3>
      {lead.reviews?.length ? (
        lead.reviews.map((item) => (
          <div className="human-review-history" key={item.id}>
            <div>
              <Badge value={item.decision} />
              <small>
                {item.created_by} · {date(item.created_at)} · analysis #{item.run_id}
              </small>
            </div>
            <p>{item.notes}</p>
          </div>
        ))
      ) : (
        <p className="muted">No human reviews yet.</p>
      )}
    </div>
  );

  return (
    <CompanyQualificationView
      isSales={isSales}
      top={top}
      openSections={openSections}
      onToggleSection={toggleSection}
      reasoning={reasoningBody}
      evidence={evidenceBody}
      history={historyBody}
      feedback={
        !isSales ? (
          <FeedbackSection
            base={base}
            runId={runId}
            feedback={lead.feedback || []}
            onSaved={() => {
              onChanged();
              notify(
                'Feedback saved to the training library. Publish a new training version to apply it.',
              );
            }}
          />
        ) : undefined
      }
      sectionRefs={{
        reasoning: reasoningRef,
        evidence: evidenceRef,
        history: historyRef,
        feedback: feedbackRef,
      }}
    />
  );
}

function RetrainingReview({run,base,disabled,onChanged}:{run:Run;base:string;disabled:boolean;onChanged:()=>void}){
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 return <form className="human-review-form" onSubmit={async e=>{
 e.preventDefault();
 const data=new FormData(e.currentTarget);
 setBusy(true);setError('');
 try{await api(base+'/review',{method:'POST',body:json({run_id:run.id,decision:data.get('decision'),notes:data.get('notes')})});onChanged()}
 catch(err){setError((err as Error).message)}finally{setBusy(false)}
 }}>
 <h3>Review the changed result</h3>
 <fieldset disabled={disabled||busy}>
 {(['QUALIFIED','NOT_A_TARGET','NEEDS_REVIEW'] as const).map(value=><label key={value}><input type="radio" required name="decision" value={value}/> {label(value)}</label>)}
 <label>Reason for this review<textarea name="notes" required minLength={15} maxLength={6000} placeholder="Explain the evidence in at least 15 characters."/></label>
 {error&&<Alert>{error}</Alert>}<TipButton tip="Record your review of the company." className="button primary">Save review</TipButton>
 </fieldset></form>
}
