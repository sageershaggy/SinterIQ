import { recoveryCopy, wantsTo } from './cardCopy';
import { useLayoutEffect, useRef, useState, type Ref } from 'react';
import type { Action as ServerAction } from '../../server/assistant/actions';
import { FindCompaniesCard } from './FindCompaniesCard';
import { CardValue, Confirmed, Expiry } from './CardParts';
import { ChangeCard } from './ChangeCard';
import type { DayBrief, DayItem } from '../../shared/assistant';
import { AMBIGUOUS_WRITE_MESSAGE, api, ApiError, json } from '../api';
import { isActionExpiry } from './actionExpiry';
import { ActionWithTip } from '../ui';

interface Person {
  account_id: number;
  name: string;
  open_count: number;
}

export type Action = ServerAction & { reason?: string; confidence?: string | number };

export interface CardState {
  action: Action;
  saving?: boolean;
  blocked?: boolean;
  error?: string;
  next?: DayItem | null;
}

type Command = 'confirm' | 'cancel' | 'undo';

function singleGroup({ groups }: Action) {
  return groups.length === 1 && groups[0].companies.length === 1 ? groups[0] : null;
}

function chosenPerson(action: Action, selected?: number) {
  if (action.status === 'waiting' && singleGroup(action))
    return action.choices.find((person) => person.account_id === selected);
}

export async function saveAction(
  base: string,
  state: CardState,
  command: Command,
  selected: number | undefined,
  signal: AbortSignal,
  update: (state: CardState) => void,
  onChanged: () => void,
  onAction?: (action: Action) => void,
) {
  const { action, blocked } = state;
  const person = chosenPerson(action, selected);
  const change =
    command === 'confirm' && person && person.account_id !== action.groups[0].account_id;
  let saved: Action;
  try {
    const response = await api<{ action: Action }>(
      `${base}/actions/${encodeURIComponent(action.id)}/${command}`,
      { method: 'POST', body: json(change ? { account_id: selected } : {}) },
    );
    if (response?.action?.id !== action.id) throw new Error('Missing assignment result');
    saved = response.action;
  } catch (error) {
    if (isActionExpiry(error)) {
      const expired: Action = { ...action, status: 'expired' };
      if (!signal.aborted) update({ action: expired });
      onAction?.(expired);
      return;
    }
    if (!signal.aborted)
      update({
        action,
        blocked: blocked || (error instanceof ApiError && error.status === 409),
        error:
          error instanceof ApiError && error.message !== AMBIGUOUS_WRITE_MESSAGE
            ? error.message
            : 'Could not check the result. Please try again.',
      });
    return;
  }
  if (!signal.aborted) update({ action: saved });
  onAction?.(saved);
  // Cancel can also return an assignment already confirmed in another tab.
  if (saved.status !== 'done' && saved.status !== 'undone') return;
  // The change is made even if the person closed the panel, so the page still refreshes.
  onChanged();
  if (signal.aborted) return;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  try {
    const brief = await api<DayBrief>(`${base}/brief?tz=${encodeURIComponent(tz)}`, {
      signal,
      retry: false,
    });
    if (!signal.aborted) update({ action: saved, next: brief.top[0] ?? null });
  } catch {
    // The assignment succeeded even if the next item is unavailable.
  }
}

export type ActionProps = {
  action: Action;
  base: string;
  onChanged: () => void;
  onUpdate?: (next: Action) => void;
  onRetry?: (card: Action) => void;
  onEditRetry?: (card: Action) => void;
  busy?: boolean;
};
/** What a proposal became at its deadline. Without an answer, the card says it could not check. */
export async function checkExpired(
  base: string,
  action: Action,
  signal: AbortSignal,
): Promise<Action> {
  try {
    const { action: latest } = await api<{ action: Action }>(
      `${base}/actions/${encodeURIComponent(action.id)}`,
      { signal },
    );
    if (latest?.id === action.id) return latest;
  } catch {
    // Handled below, the same as an answer for another card.
  }
  return { ...action, status: 'expired', failure_code: 'unverified' };
}

export function ActionCard(props: ActionProps) {
  const { action, base, onRetry, onEditRetry, onUpdate, busy } = props;
  const [expired, setExpired] = useState<Action>();
  // The card re-renders on every keystroke in the composer. Only the card itself restarts this.
  const current = useRef({ action, onUpdate });
  current.current = { action, onUpdate };
  const { id, expires_at, status: saved } = action;
  useLayoutEffect(() => {
    if (!expires_at || saved !== 'waiting') return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    // Another tab may have confirmed it, so the server decides what this card became.
    async function expire() {
      const latest = await checkExpired(base, current.current.action, signal);
      if (signal.aborted) return;
      if (latest.status === 'waiting') timer = window.setTimeout(expire, 30_000);
      else if (current.current.onUpdate) current.current.onUpdate(latest);
      else setExpired(latest);
    }
    timer = window.setTimeout(expire, Math.max(0, expires_at - Date.now()));
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [id, expires_at, saved, base]);
  const shown = expired?.id === action.id && action.status === 'waiting' ? expired : action;
  const { status } = shown;
  if (status === 'expired' || status === 'failed') {
    const copy = recoveryCopy(shown, status);
    return (
      <section className="assistant-action assistant-recovery" data-state={status}>
        <strong className="assistant-card-title">{copy.title}</strong>
        <p role="status">
          {copy.reason} {copy.outcome}
        </p>
        {onRetry && (action.retry_thread_id || action.original) && (
          <div className="assistant-row">
            <ActionWithTip id="assistant.retry_card">
              <button
                type="button"
                className="button primary small"
                disabled={busy}
                onClick={() => onRetry(action)}
              >
                {copy.expired ? 'Prepare updated proposal' : 'Try again'}
              </button>
            </ActionWithTip>
            {!copy.expired && onEditRetry && (
              <ActionWithTip id="assistant.edit_retry">
                <button
                  type="button"
                  className="button secondary small"
                  disabled={busy}
                  onClick={() => onEditRetry(action)}
                >
                  Edit and retry
                </button>
              </ActionWithTip>
            )}
          </div>
        )}
      </section>
    );
  }
  if (action.company) return <FindCompaniesCard {...props} />;
  return action.change ? <ChangeCard {...props} /> : <AssignmentCard {...props} />;
}

function AssignmentCard({ action, base, onChanged, onUpdate }: ActionProps) {
  const [selected, choose] = useState<number>();
  const [result, update] = useState<CardState>();
  const pending = useRef<AbortController | null>(null);
  const resultRef = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  const finished = !!result && !result.saving;
  useLayoutEffect(() => {
    if (finished) resultRef.current?.focus();
  }, [finished]);

  // A newly loaded thread can include a decision made in another tab.
  const state: CardState =
    action.status === 'waiting' || (action.status === 'done' && result?.action.status === 'undone')
      ? (result ?? { action })
      : { ...result, action };

  function save(command: Command) {
    if (state.saving || (command === 'confirm' && state.blocked)) return;
    const controller = new AbortController();
    pending.current = controller;
    update({ ...state, saving: true, error: undefined });
    void saveAction(
      base,
      state,
      command,
      selected,
      controller.signal,
      (next) => {
        update(next);
        if (next.blocked && command === 'confirm' && onUpdate)
          void api<{ action: Action }>(base + '/actions/' + action.id, {
            signal: controller.signal,
          })
            .then(({ action: latest }) => {
              if (!controller.signal.aborted && latest.status !== 'waiting') onUpdate(latest);
            })
            .catch(() => {
              /* Keep the conflict visible if the card cannot be refreshed. */
            });
      },
      onChanged,
      onUpdate,
    );
  }

  return (
    <ActionView {...state} resultRef={resultRef} selected={selected} choose={choose} save={save} />
  );
}

export function ActionView({
  action,
  selected,
  saving,
  error,
  blocked,
  next,
  resultRef,
  choose,
  save,
}: CardState & {
  resultRef?: Ref<HTMLParagraphElement>;
  selected?: number;
  choose: (id: number) => void;
  save: (command: Command) => void;
}) {
  const { groups, choices, status, left_out } = action;
  const companies = groups.flatMap((group) => group.companies);
  const skipped = companies.filter((company) => company.skip).length;
  const waiting = status === 'waiting';
  const single = singleGroup(action);
  const person = chosenPerson(action, selected) ?? single;

  function label({ name, open_count: n }: Person) {
    return `${name} (${n} open ${n === 1 ? 'company' : 'companies'})`;
  }

  const role = action.kind === 'sales' ? 'Sales' : 'BDA';
  if (status === 'done') {
    const what =
      single && !skipped
        ? `${single.companies[0].name} to ${single.name}`
        : `${role} assignment for ${companies.length - skipped} of ${companies.length}`;
    return (
      <section className="assistant-action" data-state="done" aria-label="Assignment">
        <Confirmed
          what={what}
          resultRef={resultRef}
          until={action.undo_until}
          busy={saving || blocked}
          onUndo={() => save('undo')}
        />
        {!!skipped && (
          <details className="assistant-note">
            <summary>
              Assigned {companies.length - skipped} of {companies.length}. Skipped {skipped}.
            </summary>
            {companies
              .filter((c) => c.skip)
              .map((c) => (
                <p key={c.id}>
                  {c.name} (Skipped. {c.skip})
                </p>
              ))}
          </details>
        )}
        {error && <p role="alert">{error}</p>}
        {next === null && <p className="assistant-note">Nothing else is waiting.</p>}
        {next && (
          <p className="assistant-note">
            Next · {next.href ? <a href={next.href}>{next.title}</a> : next.title}
          </p>
        )}
      </section>
    );
  }
  return (
    <section className="assistant-action" data-state={status} aria-label="Assignment">
      <strong className="assistant-card-title">
        {waiting
          ? wantsTo(
              `Assign ${companies.length === 1 ? 'a company' : companies.length + ' companies'} to ${role === 'BDA' ? 'business development' : role}`,
            )
          : role + ' assignment'}
      </strong>
      {action.selection && <p className="assistant-note">{action.selection}</p>}
      <dl className="assistant-values">
        {single && person ? (
          <CardValue label={waiting ? 'Currently unassigned' : 'Assignment'}>
            {waiting && 'Give '}
            {single.companies[0].name}
            {action.selection && ' #' + single.companies[0].id} to {label(person)}
          </CardValue>
        ) : (
          groups.map((group) => (
            <CardValue key={group.account_id} label={label(group)}>
              <ul>
                {group.companies.map((company) => (
                  <li key={company.id}>
                    {company.name}
                    {action.selection && ' #' + company.id}
                    {company.skip && <strong> (Skipped. {company.skip})</strong>}
                  </li>
                ))}
              </ul>
            </CardValue>
          ))
        )}
      </dl>
      {left_out > 0 && (
        <p>
          {left_out} more {left_out === 1 ? 'is' : 'are'} left out.
        </p>
      )}
      {waiting && single && person && choices.some((p) => p.account_id !== single.account_id) && (
        <label>
          Someone else
          <select
            disabled={saving || blocked}
            value={person.account_id}
            onChange={(event) => choose(Number(event.target.value))}
          >
            {!choices.some((p) => p.account_id === single.account_id) && (
              <option disabled value={single.account_id}>
                {label(single)}
              </option>
            )}
            {choices.map((p) => (
              <option key={p.account_id} value={p.account_id}>
                {label(p)}
              </option>
            ))}
          </select>
        </label>
      )}
      {waiting && <Expiry action={action} />}
      {waiting && (
        <div className="assistant-row">
          <ActionWithTip id="assistant.confirm">
            <button
              type="button"
              className="button primary small assistant-confirm"
              disabled={saving || blocked}
              onClick={() => save('confirm')}
            >
              Confirm
            </button>
          </ActionWithTip>
          <ActionWithTip id="assistant.cancel_card">
            <button
              type="button"
              className="button secondary small assistant-decline"
              disabled={saving}
              onClick={() => save('cancel')}
            >
              Decline
            </button>
          </ActionWithTip>
        </div>
      )}
      {(error || !waiting) && (
        <p ref={resultRef} tabIndex={-1} role="status">
          {error ||
            (status === 'undone' ? 'Undone' : status === 'expired' ? 'Expired' : 'Cancelled')}
        </p>
      )}
    </section>
  );
}
