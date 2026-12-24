import { lazy, Suspense, useState } from 'react';
import type { Lead } from '../../shared/types';
import type { VideoPrefill } from '../../shared/video';
import { datedCallOutcomes } from '../../shared/calls';
import { textToHtml } from '../../shared/email-html';
import { ActionWithTip, Alert, Modal } from '../ui';
import { AMBIGUOUS_WRITE_MESSAGE, api, ApiError, json } from '../api';
import { isActionExpiry } from './actionExpiry';
const EmailComposer = lazy(async () => ({
  default: (await import('../EmailComposer')).EmailComposer,
}));
const VideoEmailComposer = lazy(async () => ({
  default: (await import('../EmailComposer')).VideoEmailComposer,
}));
import { CardValue, Confirmed, Expiry } from './CardParts';
import { wantsTo } from './cardCopy';
import type { Action } from './ActionCard';
import { NBA_REFRESH_EVENT } from '../../shared/nba';

export function composerDraft(request: { subject: string; body: string; reply_id?: number }) {
  return {
    subject: request.subject,
    html: textToHtml(request.body),
    reply_to_message_id: request.reply_id,
  };
}

type Props = import('./ActionCard').ActionProps;
export function ChangeCard({ action, base, onChanged, onUpdate }: Props) {
  const [saved, setSaved] = useState<Action>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [undoBlocked, setUndoBlocked] = useState(false);
  const [lead, setLead] = useState<Lead>();
  const [video, setVideo] = useState<VideoPrefill>();
  const current =
    action.status === 'waiting' || (action.status === 'done' && saved?.status === 'undone')
      ? (saved ?? action)
      : action;
  const { title, rows, request: r } = current.change!;
  const waiting = current.status === 'waiting';
  const skipped = rows.filter((row) => row.skip);
  const editable = ['handoff', 'call', 'later', 'stage'].includes(r.kind);
  const writingRequests =
    r.kind === 'sequence_draft' && !r.based_on_sequence_id
      ? Math.ceil(r.steps.filter((s) => s.channel === 'email').length / 4)
      : 0;
  const company = base.replace(/\/assistant$/, '') + '/leads/' + rows[0].id;
  function close() {
    setLead(undefined);
    setVideo(undefined);
  }
  async function settle(verb: 'confirm' | 'cancel' | 'undo', fields: Record<string, string> = {}) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const { action: result } = await api<{ action: Action }>(
        base + '/actions/' + current.id + '/' + verb,
        { method: 'POST', body: json(fields) },
      );
      setSaved(result);
      onUpdate?.(result);
      if (result.status === 'done' || result.status === 'undone')
        window.dispatchEvent(new Event(NBA_REFRESH_EVENT));
      if (result.status === 'undone') onChanged();
      if (result.status === 'done') {
        if (r.kind !== 'draft') onChanged();
        else if (verb === 'confirm') {
          if (r.video) setVideo(await api<VideoPrefill>(company + '/video/prefill'));
          else setLead(await api<Lead>(company));
        }
      }
    } catch (e) {
      if (isActionExpiry(e)) {
        const expired: Action = { ...current, status: 'expired' };
        setSaved(expired);
        onUpdate?.(expired);
        return;
      }
      if (
        verb === 'confirm' &&
        e instanceof ApiError &&
        ([409, 502, 403, 429].includes(e.status) || e.message === AMBIGUOUS_WRITE_MESSAGE) &&
        onUpdate
      ) {
        try {
          const latest = await api<{ action: Action }>(base + '/actions/' + current.id);
          onUpdate(latest.action);
        } catch {
          /* Keep the original error if access has changed. */
        }
      }
      if (verb === 'undo' && e instanceof ApiError && [403, 404, 409].includes(e.status))
        setUndoBlocked(true);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="assistant-action" data-state={current.status} aria-label={title}>
      {current.status === 'done' ? (
        <Confirmed
          what={title}
          until={undoBlocked ? undefined : current.undo_until}
          busy={busy}
          onUndo={() => void settle('undo')}
        />
      ) : (
        <strong className="assistant-card-title">{waiting ? wantsTo(title) : title}</strong>
      )}
      {current.status === 'done' && !!skipped.length && (
        <details className="assistant-note">
          <summary>
            Changed {rows.length - skipped.length} of {rows.length}. Skipped {skipped.length}.
          </summary>
          {skipped.map((row) => (
            <p key={row.id}>
              {row.name} (Skipped. {row.skip})
            </p>
          ))}
        </details>
      )}
      {error && <Alert>{error}</Alert>}
      {current.change?.href && (
        <p>
          <a href={current.change.href}>Open draft</a>
        </p>
      )}
      {current.status !== 'done' && (
        <>
          {r.kind === 'sequence_draft' && (
            <>
              {r.audience && <p>Audience · {r.audience}</p>}
              <ol>
                {r.steps.map((s, i) => (
                  <li key={i}>
                    {s.channel} after {s.wait_days} days ·{' '}
                    {r.based_on_sequence_id ? 'Keep existing content' : s.brief}
                  </li>
                ))}
              </ol>
              {waiting && writingRequests > 0 && (
                <p>
                  Confirm uses {writingRequests} AI writing{' '}
                  {writingRequests === 1 ? 'request' : 'requests'}.
                </p>
              )}
              {r.steps.length > 4 && (
                <p>Shorten this draft to four steps in the editor before starting.</p>
              )}
            </>
          )}
          {action.selection && <p>{action.selection}</p>}
          {r.kind === 'training' && (
            <p>
              Must-have flags do not change scores. Publish separately in{' '}
              <a href={'#' + base.replace(/^\//, '').replace(/assistant$/, 'training')}>Training</a>
              .
            </p>
          )}
          {r.kind === 'archive' && (
            <p>This cannot be undone. Active sequences for this company stop.</p>
          )}
          {r.kind === 'task_delete' && <p>This cannot be undone.</p>}
          {r.category && (
            <p className="assistant-note">
              IMT suggests · {r.category.toLowerCase().replaceAll('_', ' ')}
            </p>
          )}
          <dl className="assistant-values">
            {rows.map((row) => (
              <CardValue key={row.id} label={row.name + (row.id > 0 ? ' #' + row.id : '')}>
                {row.mail && (
                  <>
                    To · {row.mail.to || 'Recipient unavailable'}
                    <br />
                    From · {row.mail.from}
                    <br />
                    Brand · {row.mail.brand}
                    <br />
                    {waiting ? 'Earliest send' : 'Send time'} ·{' '}
                    {new Date(row.mail.scheduled_for).toLocaleString(undefined, {
                      timeZone: row.mail.zone,
                    })}{' '}
                    ({row.mail.zone})<br />
                    <details>
                      <summary>Sender footer</summary>
                      <p className="assistant-draft">{row.mail.footer}</p>
                    </details>
                  </>
                )}
                {!row.mail && (row.skip ? 'Skip — ' + row.skip : row.before + ' → ' + row.after)}
              </CardValue>
            ))}
          </dl>
          {r.kind === 'email_send' && (
            <>
              <strong>Subject · {r.subject}</strong>
              <p className="assistant-draft">{r.body}</p>
              <p>IMT adds the sender footer and unsubscribe instructions. No attachments.</p>
              {waiting && (
                <p>
                  Confirm queues each email at least ten minutes from now during recipient working
                  hours. Undo cancels queued mail for ten minutes.
                </p>
              )}
            </>
          )}
          {r.kind === 'draft' && !r.video && <p className="assistant-draft">{r.body}</p>}
          {r.kind === 'task_create' && (
            <p>{r.due_at ? 'Due ' + new Date(r.due_at).toLocaleString() : 'No due date'}</p>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const fields: Record<string, string> = {};
              new FormData(e.currentTarget).forEach((value, key) => {
                fields[key] = String(value);
              });
              void settle('confirm', fields);
            }}
          >
            <fieldset key={current.status} disabled={busy || !waiting}>
              {r.kind === 'booked_result' && (
                <>
                  <p>This cannot be undone.</p>
                  {r.note && <p>{r.note}</p>}
                  {r.result === 'LATER' && (
                    <label>
                      Return on
                      <input required type="date" name="later_on" />
                    </label>
                  )}
                  {r.result === 'NO_ANSWER' && (
                    <label>
                      Next call with time zone
                      <input required name="next_slot" placeholder="2026-12-23T10:00:00Z" />
                    </label>
                  )}
                  {r.result === 'LOST' && (
                    <label>
                      Reason lost
                      <textarea required maxLength={300} name="lost_reason" />
                    </label>
                  )}
                  {r.result === 'WON' && (
                    <>
                      <label>
                        Plan
                        <input required name="plan" maxLength={120} />
                      </label>
                      <label>
                        Currency
                        <input required name="currency" maxLength={10} />
                      </label>
                      <label>
                        Monthly value
                        <input required name="monthly_value" type="number" min={0} />
                      </label>
                      <label>
                        Setup fee
                        <input name="setup_fee" type="number" min={0} />
                      </label>
                      <label>
                        Minimum term in months
                        <input name="minimum_term_months" type="number" min={1} max={60} />
                      </label>
                    </>
                  )}
                </>
              )}
              {r.kind === 'handoff' && (
                <label>
                  Note for Sales
                  <textarea required maxLength={4000} defaultValue={r.note} name="note" />
                </label>
              )}
              {r.kind === 'call' && (
                <>
                  <label>
                    Call notes
                    <textarea maxLength={4000} defaultValue={r.notes} name="notes" />
                  </label>
                  {datedCallOutcomes.includes(r.outcome) && (
                    <label>
                      Next action date
                      <input type="date" name="next_action_at" defaultValue={r.next_action_at} />
                    </label>
                  )}
                </>
              )}
              {r.kind === 'stage' && (
                <label>
                  {r.reason ? 'Reason suggested by IMT' : 'Reason'}
                  {r.to === 'NOT_A_FIT' ? ' (required)' : ''}
                  <textarea
                    maxLength={200}
                    required={r.to === 'NOT_A_FIT'}
                    name="reason"
                    defaultValue={r.reason}
                  />
                </label>
              )}
              {r.kind === 'later' && (
                <label>
                  Return on
                  <input required type="date" name="later_on" defaultValue={r.later_on} />
                </label>
              )}
              {waiting && <Expiry action={current} />}
              {waiting && (
                <div className="assistant-row">
                  <ActionWithTip id="assistant.confirm">
                    <button
                      type="submit"
                      className="button primary small assistant-confirm"
                      disabled={
                        rows.every((row) => row.skip) ||
                        rows.some((row) => row.mail && !row.mail.to)
                      }
                    >
                      {r.kind === 'draft'
                        ? 'Confirm and open composer'
                        : r.kind === 'email_send'
                          ? 'Confirm and schedule'
                          : 'Confirm'}
                    </button>
                  </ActionWithTip>
                  {editable && (
                    <ActionWithTip id="assistant.edit_card">
                      <button
                        type="button"
                        className="button secondary small"
                        onClick={(e) =>
                          e.currentTarget.form
                            ?.querySelector<HTMLElement>('textarea, input')
                            ?.focus()
                        }
                      >
                        Edit
                      </button>
                    </ActionWithTip>
                  )}
                  <ActionWithTip id="assistant.cancel_card">
                    <button
                      type="button"
                      className="button secondary small assistant-decline"
                      onClick={() => void settle('cancel')}
                    >
                      Decline
                    </button>
                  </ActionWithTip>
                </div>
              )}
            </fieldset>
          </form>
          {!waiting && <p role="status">{current.status === 'undone' ? 'Undone' : 'Cancelled'}</p>}
        </>
      )}
      <Suspense fallback={<p>Opening composer...</p>}>
        {lead && r.kind === 'draft' && (
          <Modal wide title={'Email ' + lead.name} onClose={close}>
            <EmailComposer
              base={company}
              lead={lead}
              assistantDraft={composerDraft(r)}
              onSent={onChanged}
              onCampaign={close}
            />
          </Modal>
        )}
        {video && (
          <VideoEmailComposer
            base={company}
            initial={{ ...video, ...(r.reply_id ? { reply_to_message_id: r.reply_id } : {}) }}
            isSales
            onClose={close}
            onSent={() => {
              close();
              onChanged();
            }}
          />
        )}
      </Suspense>
    </section>
  );
}
