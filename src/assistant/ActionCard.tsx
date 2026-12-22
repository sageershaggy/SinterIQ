import { cardFailureReason } from '../../shared/assistant';
import { useLayoutEffect, useRef, useState, type Ref } from 'react';
import type { Action as ServerAction } from '../../server/assistant/actions';
import { FindCompaniesCard } from './FindCompaniesCard';
import { UndoButton } from './UndoButton';
import { ChangeCard } from './ChangeCard';
import type { DayBrief, DayItem } from '../../shared/assistant';
import { api, ApiError, json } from '../api';
import { isActionExpiry } from './actionExpiry';
import { ActionWithTip } from '../ui';

interface Person {
  account_id: number;
  name: string;
  open_count: number;
}

export type Action = ServerAction;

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
          error instanceof ApiError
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
    const brief = await api<DayBrief>(`${base}/brief?tz=${encodeURIComponent(tz)}`, { signal });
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
  busy?: boolean;
};
export function ActionCard(props: ActionProps) {
  const { action, onRetry } = props;
  const [expired, setExpired] = useState(false);
  useLayoutEffect(() => {
    if (!action.expires_at || action.status !== 'waiting') return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, action.expires_at - Date.now()));
    return () => clearTimeout(timer);
  }, [action.status, action.expires_at]);
  const status = expired && action.status === 'waiting' ? 'expired' : action.status;
  if ((status === 'expired' || status === 'failed') && onRetry && action.retry_thread_id)
    return (
      <section className="assistant-action" role="status">
        <strong>
          {action.change?.title ??
            (action.company
              ? action.company.kind === 'fill_details'
                ? 'Company research'
                : 'Company search'
              : 'Assignment')}
        </strong>
        <p>{cardFailureReason(status === 'expired' ? 'expired' : action.failure_code)}</p>
        <button
          type="button"
          className="button small"
          disabled={props.busy}
          onClick={() => onRetry(action)}
        >
          {status === 'expired' ? 'Prepare updated proposal' : 'Try again'}
        </button>
      </section>
    );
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
        if (!next.error) onUpdate?.(next.action);
        else if (next.blocked && command === 'confirm')
          onUpdate?.({ ...action, status: 'failed', failure_code: 'stale' });
      },
      onChanged,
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

  return (
    <section className="assistant-action" data-state={status} aria-label="Assignment">
      <strong>{action.kind === 'sales' ? 'Sales' : 'BDA'} assignment</strong>
      {action.selection && <p>{action.selection}</p>}
      {waiting && <p className="assistant-note">Currently unassigned</p>}
      {!single &&
        groups.map((group) => (
          <div key={group.account_id}>
            <strong>{label(group)}</strong>
            <ul>
              {group.companies.map((company) => (
                <li key={company.id}>
                  {company.name}
                  {action.selection && ' #' + company.id}
                  {company.skip && <strong> (Skipped. {company.skip})</strong>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      {left_out > 0 && (
        <p>
          {left_out} more {left_out === 1 ? 'is' : 'are'} left out.
        </p>
      )}
      {single && person && (
        <p>
          {waiting && 'Give '}
          {single.companies[0].name}
          {action.selection && ' #' + single.companies[0].id} to {label(person)}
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
              Cancel
            </button>
          </ActionWithTip>
        </div>
      )}
      {status === 'done' && (
        <UndoButton
          until={action.undo_until}
          disabled={saving || blocked}
          onUndo={() => save('undo')}
        />
      )}
      {(error || !waiting) && (
        <p ref={resultRef} tabIndex={-1} role="status">
          {error ||
            (status === 'undone'
              ? 'Undone'
              : status === 'done'
                ? skipped
                  ? `Assigned ${companies.length - skipped} of ${companies.length}. Skipped ${skipped}.`
                  : 'Done'
                : status === 'expired'
                  ? 'Expired'
                  : 'Cancelled')}
        </p>
      )}
      {next === null && <p>Nothing else is waiting.</p>}
      {next && !next.href && <p>Next &middot; {next.title}</p>}
      {next && next.href && (
        <p>
          <strong>Next</strong> <a href={next.href}>{next.title}</a>
        </p>
      )}
    </section>
  );
}
