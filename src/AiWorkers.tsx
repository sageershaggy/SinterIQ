import { useEffect, useRef, useState } from 'react';
import {
  addKind,
  addKinds,
  canFallBack,
  changedLimit,
  changedName,
  kindName,
  moveFallback,
  signInLink,
  signInWarning,
  skipReason,
  usageLines,
  type AddKind,
  type SignIn,
  type View,
  type Worker,
} from '../shared/ai-workers';
import { api, ApiError, date, json, label } from './api';
import { ActionWithTip, Alert, Badge, Modal, PageHelp, Spinner } from './ui';
import './AiWorkers.css';
import { DataAudit } from './DataAudit';

const path = '/ai-workers';
const workerPath = (worker: Worker) => path + '/' + encodeURIComponent(worker.key);
const errorText = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Could not reach IMT. Try again.';

type Dialog =
  | { kind: 'delete'; worker: Worker }
  /** `note`: the provider has not confirmed the sign-in yet, so the link and code stay. */
  | ({ kind: 'sign-in'; worker: Worker; note?: string } & Partial<SignIn>);

type Change =
  | { kind: 'all'; paused: boolean }
  | { kind: 'pause'; worker: Worker }
  | { kind: 'name'; worker: Worker; name: string }
  | { kind: 'limit'; worker: Worker; limit: number }
  | { kind: 'fallbacks'; revision: number; workers: string[] }
  | { kind: 'add'; add: AddKind }
  | { kind: 'delete'; worker: Worker }
  | { kind: 'sign-in'; worker: Worker }
  | { kind: 'code'; worker: Worker; code: string; attempt: string }
  | { kind: 'check'; worker: Worker; attempt: string };

const progress = {
  all: 'Updating bulk checks…',
  pause: 'Updating worker…',
  name: 'Saving name…',
  limit: 'Saving limit…',
  fallbacks: 'Saving the order…',
  add: 'Creating a worker. This can take 30 seconds…',
  delete: 'Requesting removal…',
  'sign-in': 'Getting a sign-in link. This can take 20 seconds…',
  code: 'Signing in. This can take 40 seconds…',
  check: 'Checking the sign-in…',
};

// A change takes priority over a poll. Even if an aborted request finishes parsing,
// only the current request may publish a result.
export function workerRequests(ui: {
  show: (view: View) => void;
  loadError: (message: string) => void;
  busy: (message: string) => void;
  showDialog: (dialog: Dialog | null) => void;
  showLink: (link: SignIn) => void;
  showNote: (message: string) => void;
  actionError: (message: string) => void;
}) {
  let poll: AbortController | undefined;
  let action: AbortController | undefined;

  function accept(view: View) {
    ui.show(view);
    ui.loadError('');
  }

  async function refresh() {
    if (document.hidden || poll || action) return;
    const request = (poll = new AbortController());
    try {
      const view = await api<View>(path, { signal: request.signal });
      if (!request.signal.aborted) accept(view);
    } catch (error) {
      if (!request.signal.aborted) ui.loadError(errorText(error));
    } finally {
      if (poll === request) poll = undefined;
    }
  }

  function watch() {
    void refresh();
    const timer = setInterval(refresh, 5000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      poll?.abort();
      action?.abort();
      poll = action = undefined;
    };
  }

  async function change(command: Change) {
    if (action) return false;
    poll?.abort();
    poll = undefined;
    const request = (action = new AbortController());
    const { signal } = request;
    ui.busy(progress[command.kind]);
    ui.actionError('');

    async function signIn(worker: Worker) {
      ui.showDialog({ kind: 'sign-in', worker });
      ui.busy(progress['sign-in']);
      const result = await api<SignIn>(workerPath(worker) + '/sign-in', {
        method: 'POST',
        body: json({}),
        signal,
      });
      if (signal.aborted) return;
      const url = signInLink(result.url, addKind(worker));
      if (url) ui.showLink({ ...result, url });
      else ui.actionError(kindName[addKind(worker)] + ' did not return a valid sign-in link.');
    }

    try {
      if (command.kind === 'add') {
        const view = await api<View & { added: string }>(path, {
          method: 'POST',
          body: json({ kind: command.add }),
          signal,
        });
        if (signal.aborted) return false;
        accept(view);
        const worker = view.workers.find((w) => w.key === view.added);
        if (worker?.can_sign_in) await signIn(worker);
        else ui.actionError('The worker was added. Sign-in is unavailable right now.');
      } else if (command.kind === 'sign-in') {
        await signIn(command.worker);
      } else {
        const url =
          command.kind === 'all'
            ? path + '/all'
            : command.kind === 'fallbacks'
              ? path + '/fallbacks'
              : workerPath(command.worker);
        const send = (method: string, body: object, suffix = '') =>
          api<View>(url + suffix, { method, body: json(body), signal });
        let view: View;
        switch (command.kind) {
          case 'code':
            view = await send('POST', { code: command.code, attempt: command.attempt }, '/sign-in/code');
            break;
          case 'check':
            view = await send('POST', { attempt: command.attempt }, '/sign-in/check');
            break;
          case 'delete':
            view = await send('DELETE', { confirm: command.worker.id });
            break;
          case 'name':
            view = await send('PUT', { name: command.name, id: command.worker.id });
            break;
          case 'limit':
            view = await send('PUT', { limit: command.limit });
            break;
          case 'pause':
            view = await send('PUT', { paused: !command.worker.paused });
            break;
          case 'fallbacks':
            view = await send('PUT', { revision: command.revision, workers: command.workers });
            break;
          case 'all':
            view = await send('PUT', { paused: command.paused });
            break;
        }
        if (signal.aborted) return false;
        accept(view);
        ui.showDialog(null);
      }
      return !signal.aborted;
    } catch (error) {
      if (signal.aborted) return false;
      if (command.kind === 'check' && error instanceof ApiError && error.status === 409) ui.showNote(error.message);
      else ui.actionError(errorText(error));
      return false;
    } finally {
      if (action === request) {
        action = undefined;
        ui.busy('');
      }
    }
  }
  return { watch, change };
}

const tones = {
  working: 'positive',
  ready: 'positive',
  paused: 'neutral',
  finishing: 'neutral',
  limited: 'warning',
  signed_out: 'warning',
  offline: 'negative',
  removing: 'warning',
} as const;

function SignInEnd({ ends }: { ends: string | null }) {
  if (!ends) return '—';
  const warning = signInWarning(ends);
  return (
    <>
      <time dateTime={ends}>{date(ends.length === 10 ? ends + 'T00:00:00' : ends)}</time>
      {warning && <Badge tone={warning === 'Expired' ? 'negative' : 'warning'}>{warning}</Badge>}
    </>
  );
}

function WorkerUsage({ worker }: { worker: Worker }) {
  // The countdown moves on by itself. New readings come with the page's own refresh.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);
  const lines = usageLines(worker.usage, now);
  if (!lines.length)
    return (
      <p>
        {worker.state === 'offline'
          ? 'Usage cannot be read while this worker is offline.'
          : worker.state === 'signed_out'
            ? 'Usage cannot be read until someone signs in.'
            : 'No usage reading yet.' +
              (worker.kind === 'container' || worker.kind === 'computer'
                ? ' It appears after the next company this worker checks.'
                : ' IMT asks again by itself.')}
      </p>
    );
  return (
    <div className="worker-usage">
      {lines.map(({ name, used, note }) => (
        <div key={name}>
          <div className="worker-row">
            <span>{name}</span>
            {used !== null && <b>{used}% used</b>}
          </div>
          {used !== null && (
            <progress
              className={used >= 80 ? 'high' : undefined}
              aria-label={worker.name + ', ' + name + ' used'}
              max={100}
              value={used}
            />
          )}
          <p>{note}</p>
        </div>
      ))}
    </div>
  );
}

type Controls = {
  busy: boolean;
  change: ReturnType<typeof workerRequests>['change'];
  confirmDelete: (worker: Worker) => void;
};

function WorkerCard({
  worker,
  allPaused,
  busy,
  change,
  confirmDelete,
}: Controls & { worker: Worker; allPaused: boolean }) {
  const [nameDraft, setNameDraft] = useState<string>();
  const savedName = worker.name === worker.usual_name ? '' : worker.name;
  const nameValue = nameDraft ?? savedName;
  const nextName = changedName(nameValue, worker);
  const [draft, setDraft] = useState<string>();
  const value = draft ?? String(worker.limit);
  const limit = changedLimit(value, worker);
  const removing = worker.state === 'removing';
  return (
    <article className="worker-card" aria-label={worker.name}>
      <div className="worker-row">
        <h3>
          {worker.name}
          {worker.usual_name !== worker.name && (
            <>
              {' '}
              <small className="worker-usual">({worker.usual_name})</small>
            </>
          )}
        </h3>
        <Badge tone={tones[worker.state]}>
          {worker.state === 'limited' ? 'At its limit' : label(worker.state)}
        </Badge>
        <strong>
          Checking {worker.active} of {worker.limit}
        </strong>
      </div>
      <dl className="worker-row">
        <div>
          <dt>Done today</dt>
          <dd>{worker.done_today}</dd>
        </div>
        <div>
          <dt>Failed today</dt>
          <dd>{worker.failed_today}</dd>
        </div>
        <div>
          <dt>Sign-in ends</dt>
          <dd>
            <SignInEnd ends={worker.sign_in_ends} />
          </dd>
        </div>
      </dl>
      <WorkerUsage worker={worker} />
      {!removing && (
        <div className="worker-row worker-controls">
          <form
            className="worker-row"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!busy && nextName !== null && (await change({ kind: 'name', worker, name: nextName })))
                setNameDraft(undefined);
            }}
          >
            <ActionWithTip id="settings.worker_name">
              <label>
                Name
                <input
                  type="text"
                  maxLength={40}
                  placeholder={worker.usual_name}
                  value={nameValue}
                  readOnly={busy}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onBlur={() => {
                    if (nameValue === savedName) setNameDraft(undefined);
                  }}
                />
                <small>Only your team sees it</small>
              </label>
            </ActionWithTip>
            <ActionWithTip id="settings.worker_name_save">
              <button className="button secondary" type="submit" disabled={busy || nextName === null}>
                Save
              </button>
            </ActionWithTip>
          </form>
          <form
            className="worker-row"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!busy && limit !== null && (await change({ kind: 'limit', worker, limit })))
                setDraft(undefined);
            }}
          >
            <ActionWithTip id="settings.worker_limit">
              <label>
                Companies at a time
                <input
                  type="number"
                  required
                  min={1}
                  max={worker.max}
                  step={1}
                  value={value}
                  readOnly={busy}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => {
                    if (Number(value) === worker.limit) setDraft(undefined);
                  }}
                />
                <small>1 to {worker.max}</small>
              </label>
            </ActionWithTip>
            <ActionWithTip id="settings.worker_save">
              <button className="button secondary" type="submit" disabled={busy || limit === null}>
                Save
              </button>
            </ActionWithTip>
          </form>
          <div className="worker-row">
            <ActionWithTip id={worker.paused ? 'settings.worker_resume' : 'settings.worker_pause'}>
              <button
                className="button secondary"
                type="button"
                disabled={busy || allPaused}
                onClick={() => change({ kind: 'pause', worker })}
              >
                {worker.paused ? 'Resume' : 'Pause'}
              </button>
            </ActionWithTip>
            {worker.can_sign_in && (
              <ActionWithTip id="settings.worker_sign_in">
                <button
                  className="button secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => change({ kind: 'sign-in', worker })}
                >
                  {worker.state === 'signed_out' ? 'Sign in' : 'Sign in again'}
                </button>
              </ActionWithTip>
            )}
            {worker.can_delete && (
              <ActionWithTip id="settings.worker_delete">
                <button
                  className="button danger"
                  type="button"
                  disabled={busy}
                  onClick={() => confirmDelete(worker)}
                >
                  Delete
                </button>
              </ActionWithTip>
            )}
          </div>
        </div>
      )}
    </article>
  );
}

const openKey = 'imt-worker-groups';
function openGroups(): Partial<Record<AddKind, boolean>> {
  try {
    return JSON.parse(localStorage.getItem(openKey) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

/** All workers of one provider. The server lists the main one first. Without workers nothing shows. */
function WorkerGroup({
  kind,
  workers,
  allPaused,
  ...controls
}: Controls & { kind: AddKind; workers: Worker[]; allPaused: boolean }) {
  const [open, setOpen] = useState(() => openGroups()[kind] ?? kind === 'agy');
  // A worker that was just added is shown, not left inside a closed group.
  const [known, setKnown] = useState(workers.length);
  if (workers.length !== known) {
    setKnown(workers.length);
    if (workers.length > known) setOpen(true);
  }
  if (!workers.length) return null;
  const on = workers.filter((worker) => !worker.paused && !allPaused);
  const sum = (list: Worker[], field: 'active' | 'limit') => list.reduce((n, worker) => n + worker[field], 0);
  const attention = on.filter((worker) => ['signed_out', 'offline', 'limited'].includes(worker.state)).length;
  return (
    <details
      className="worker-group"
      open={open}
      onToggle={(event) => {
        const now = event.currentTarget.open;
        if (now === open) return;
        setOpen(now);
        try {
          localStorage.setItem(openKey, JSON.stringify({ ...openGroups(), [kind]: now }));
        } catch {
          // Without storage the group opens as usual next time.
        }
      }}
    >
      <summary>
        <h3>{kindName[kind]}</h3>
        <span>{workers.length === 1 ? '1 worker' : workers.length + ' workers'}</span>
        {!on.length && <Badge tone="neutral">Paused</Badge>}
        {attention > 0 && (
          <Badge tone="warning">{attention === 1 ? '1 needs a look' : attention + ' need a look'}</Badge>
        )}
        <strong>
          Checking {sum(workers, 'active')}{on.length > 0 && ' of ' + sum(on, 'limit')}
        </strong>
      </summary>
      {workers.map((worker) => (
        <WorkerCard key={worker.id} worker={worker} allPaused={allPaused} {...controls} />
      ))}
    </details>
  );
}

/** The order in which other workers take daily work when agy is full or fails. */
export function Fallbacks({
  view,
  busy,
  change,
}: Pick<Controls, 'busy' | 'change'> & { view: View }) {
  const saved = view.fallbacks;
  // The page refreshes every few seconds. An order being edited stays as it is until it is saved.
  const [draft, setDraft] = useState<{ revision: number; workers: string[] }>();
  const [said, setSaid] = useState('');
  /** What to focus after the rows change: the first that is there and switched on. */
  const focus = useRef<string[]>([]);
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    const wanted = focus.current;
    focus.current = [];
    for (const selector of wanted) {
      const found = section.current?.querySelector<HTMLButtonElement>(selector);
      if (found && !found.disabled) return found.focus();
    }
  });
  const list = draft?.workers ?? saved.workers;
  const choices = view.workers.filter((worker) => canFallBack(worker) && worker.state !== 'removing');
  const unused = choices.filter((worker) => !list.includes(worker.key));
  const main = view.workers.filter((worker) =>
    worker.kind === 'agy' && (worker.key === 'agy' || !list.includes(worker.key)));
  const firstAgy = view.workers.find((worker) => worker.key === 'agy')?.name ?? 'agy';
  const names = main.map((worker) => worker.name);
  const shared = names.slice(0, -1).join(', ') + ' and ' + names.at(-1) + ' share the daily work. ';
  const daily = names.length > 1
    ? shared + 'When they are full or fail'
    : firstAgy + ' does the daily work. When ' + firstAgy + ' is full or fails';
  const nameOf = (key: string) => view.workers.find((worker) => worker.key === key)?.name ?? key;
  const optionLabel = (one: Worker) =>
    one.usual_name !== one.name ? one.name + ' (' + one.usual_name + ')' : one.name;
  const changed = !!draft && draft.workers.join() !== saved.workers.join();
  const outdated = changed && draft.revision !== saved.revision;
  const edit = (workers: string[], message: string) => {
    // Back to the saved order: nothing is being edited, so a newer order shows at once.
    setDraft(workers.join() === saved.workers.join()
      ? undefined
      : { revision: draft && changed ? draft.revision : saved.revision, workers });
    setSaid(message);
  };
  function move(index: number, by: -1 | 1) {
    // At the end of the list one button switches off, so the focus goes to its neighbour.
    const ways = by < 0 ? ['up', 'down'] : ['down', 'up'];
    focus.current = ways.map((way) => '[data-row="' + list[index] + '"] [data-move="' + way + '"]');
    edit(moveFallback(list, index, by), nameOf(list[index]) + ' is now fallback ' + (index + by + 1) + '.');
  }
  return (
    <section className="worker-fallbacks" aria-labelledby="fallbacks-title" ref={section}>
      <h3 id="fallbacks-title">When agy can’t answer</h3>
      <p>
        {list.length
          ? daily + ', the work goes at once to the first worker below with a free place, so several can work side by side. When all are full, it waits for the first free place.'
          : (names.length > 1 ? shared : '') + 'No fallback is chosen, so daily work waits for ' + (names.length > 1 ? 'one of them' : firstAgy) + '.'}
      </p>
      <p>
        Flow kits use Codex when agy Claude’s weekly allowance runs out and return to agy when it
        renews. This works even with an empty list. Managers can turn it off in Project settings.
      </p>
      {list.length > 0 && (
        <ol>
          {list.map((key, index) => {
            const worker = view.workers.find((one) => one.key === key);
            const reason = skipReason(worker, view.all_paused);
            const place = 'Fallback ' + (index + 1);
            return (
              <li key={key} data-row={key} className="worker-row">
                <ActionWithTip id="settings.fallback_worker">
                  <label>
                    {place}
                    <select
                      value={key}
                      disabled={busy}
                      onChange={(event) => {
                        const next = event.target.value;
                        focus.current = ['[data-row="' + next + '"] select'];
                        edit(
                          list.map((one) => (one === key ? next : one)),
                          place + ' is now ' + nameOf(next) + '.',
                        );
                      }}
                    >
                      {(worker ? choices.filter((one) => one.key === key || !list.includes(one.key)) : unused).map(
                        (one) => (
                          <option key={one.key} value={one.key}>
                            {optionLabel(one)}
                          </option>
                        ),
                      )}
                      {!choices.some((one) => one.key === key) && (
                        <option value={key}>{worker ? optionLabel(worker) : nameOf(key)}</option>
                      )}
                    </select>
                  </label>
                </ActionWithTip>
                <ActionWithTip id="settings.fallback_up">
                  <button
                    type="button"
                    className="button secondary"
                    data-move="up"
                    aria-label={'Move ' + nameOf(key) + ' up'}
                    disabled={busy || !index}
                    onClick={() => move(index, -1)}
                  >
                    Up
                  </button>
                </ActionWithTip>
                <ActionWithTip id="settings.fallback_down">
                  <button
                    type="button"
                    className="button secondary"
                    data-move="down"
                    aria-label={'Move ' + nameOf(key) + ' down'}
                    disabled={busy || index === list.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    Down
                  </button>
                </ActionWithTip>
                <ActionWithTip id="settings.fallback_remove">
                  <button
                    type="button"
                    className="button secondary"
                    aria-label={'Remove ' + nameOf(key) + ' from the list'}
                    disabled={busy}
                    onClick={() => {
                      focus.current = ['[data-add]'];
                      edit(
                        list.filter((one) => one !== key),
                        nameOf(key) + ' is off the list.',
                      );
                    }}
                  >
                    Remove
                  </button>
                </ActionWithTip>
                {reason && (
                  <span className="worker-skipped">
                    <Badge tone="warning">{reason}. Skipped for now.</Badge>
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
      <div className="worker-row">
        <ActionWithTip id="settings.fallback_add">
          <button
            type="button"
            className="button secondary"
            data-add
            disabled={busy || !unused.length}
            onClick={() =>
              edit([...list, unused[0].key], unused[0].name + ' is fallback ' + (list.length + 1) + '.')
            }
          >
            Add fallback
          </button>
        </ActionWithTip>
        {changed && (
          <>
            <ActionWithTip id="settings.fallback_save">
              <button
                type="button"
                className="button primary"
                disabled={busy || outdated}
                onClick={async () => {
                  if (await change({ kind: 'fallbacks', ...draft })) {
                    setDraft(undefined);
                    setSaid('The order is saved.');
                  }
                }}
              >
                Save order
              </button>
            </ActionWithTip>
            <ActionWithTip id="settings.fallback_undo">
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => {
                  setDraft(undefined);
                  setSaid('Your changes are undone.');
                }}
              >
                Undo changes
              </button>
            </ActionWithTip>
            <span>Not saved yet</span>
          </>
        )}
      </div>
      {outdated && (
        <Alert>The saved order changed while you were editing. Undo your changes to see it.</Alert>
      )}
      {!choices.length && <p>Add a worker below to have a fallback.</p>}
      <p>
        Codex can do all daily work, but a long video plan may run out of time there. Claude helps with
        company checks, research and Company DNA only, and is skipped for the rest. Bulk imports keep to the workers attached to them. Ask IMT chat
        uses only an engine that passed the chat test, so never Claude.
      </p>
      <span className="visually-hidden" role="status">
        {said}
      </span>
    </section>
  );
}

const whatItDoes: Record<AddKind, string> = {
  agy: 'It shares the daily work with agy as soon as it is signed in. To use it only as a fallback, add it to the list above.',
  codex: 'It works only where you put it: on the list above, or in a bulk import.',
  claude: 'It works only where you put it: on the list above, or in a bulk import. It does company checks, research and Company DNA.',
};

function AddWorker({
  view,
  busy,
  adding,
  change,
}: Pick<Controls, 'busy' | 'change'> & { view: View; adding: boolean }) {
  const [kind, setKind] = useState<AddKind>('agy');
  const refused = view.add[kind];
  return (
    <div className="worker-add">
      <h3>Add a worker</h3>
      <div className="worker-row">
        <ActionWithTip id="settings.worker_kind">
          <label>
            Kind of worker
            <select value={kind} disabled={busy} onChange={(event) => setKind(event.target.value as AddKind)}>
              {addKinds.map((one) => (
                <option key={one} value={one}>
                  {kindName[one]}
                </option>
              ))}
            </select>
          </label>
        </ActionWithTip>
        <ActionWithTip id="settings.worker_add">
          <button
            className="button primary"
            type="button"
            disabled={busy || !!refused}
            aria-describedby={refused ? 'worker-add-note' : undefined}
            onClick={() => change({ kind: 'add', add: kind })}
          >
            Add worker
          </button>
        </ActionWithTip>
      </div>
      {refused && <p id="worker-add-note">{refused}</p>}
      <p>IMT creates the worker on the server, then asks you to sign in. {whatItDoes[kind]}</p>
      <p>
        A second worker on the same Google, ChatGPT or Claude account, or on the same family plan,
        shares that account’s limit. It adds places, not more usage.
      </p>
      {adding && <Spinner text={progress.add} />}
    </div>
  );
}

export function WorkerList({
  view,
  adding,
  ...controls
}: Controls & { view: View; adding: boolean }) {
  const { busy, change } = controls;
  const active = view.workers.reduce((sum, worker) => sum + worker.active, 0);
  return (
    <>
      <div className="worker-row worker-overview">
        <dl className="worker-row" aria-live="polite">
          <div>
            <dt>Waiting for bulk checks</dt>
            <dd>{view.waiting}</dd>
          </div>
          <div>
            <dt>Being checked now</dt>
            <dd>{active}</dd>
          </div>
        </dl>
        <ActionWithTip id={view.all_paused ? 'settings.workers_resume' : 'settings.workers_pause'}>
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={() => change({ kind: 'all', paused: !view.all_paused })}
          >
            {view.all_paused ? 'Resume all' : 'Pause all'}
          </button>
        </ActionWithTip>
      </div>
      <p>
        A pause stops new checks of many companies, and a paused fallback is skipped. Chat, DNA, drafts
        and single checks continue on agy.
      </p>
      {view.all_paused && (
        <p>All workers are paused. Use Resume all to pause or resume them one by one again.</p>
      )}
      <Fallbacks view={view} busy={busy} change={change} />
      <div className="worker-groups">
        {addKinds.map((kind) => (
          <WorkerGroup
            key={kind}
            kind={kind}
            workers={view.workers.filter((worker) => addKind(worker) === kind)}
            allPaused={view.all_paused}
            {...controls}
          />
        ))}
      </div>
      <AddWorker view={view} busy={busy} adding={adding} change={change} />
    </>
  );
}

const providers: Record<AddKind, { site: string; account: string }> = {
  agy: { site: 'Google', account: 'Approve access with the Google account this worker should use. If no code appears, copy the full address of the page you land on.' },
  codex: { site: 'OpenAI', account: '' },
  claude: { site: 'Claude', account: 'Approve access in Claude.' },
};

export function WorkerDialog({
  dialog,
  view,
  busy,
  error,
  change,
  close,
}: {
  dialog: Dialog;
  view: View;
  busy: string;
  error: string;
  change: Controls['change'];
  close: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { worker } = dialog;
  const kind = addKind(worker);
  const { site, account } = providers[kind];
  const current = view.workers.find((item) => item.id === worker.id);
  const shown = current ?? worker;
  const available =
    current &&
    current.state !== 'removing' &&
    (dialog.kind === 'delete'
      ? current.can_delete
      : // The worker may hear of the sign-in first. The person still has to check it here.
        current.can_sign_in || (!!dialog.user_code && current.state !== 'offline'));
  function dismiss() {
    if (input.current) input.current.value = '';
    close();
  }
  return (
    <Modal
      title={dialog.kind === 'delete' ? 'Delete ' + shown.name + '?' : 'Sign in to ' + shown.name}
      onClose={dismiss}
    >
      <form
        className="form-stack"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || !available) return;
          if (dialog.kind === 'delete') {
            void change({ kind: 'delete', worker });
          } else if (dialog.user_code && dialog.attempt && !error) {
            void change({ kind: 'check', worker, attempt: dialog.attempt });
          } else if (dialog.url && !error && input.current) {
            const code = input.current.value.trim();
            input.current.value = '';
            if (code && dialog.attempt)
              void change({ kind: 'code', worker, code, attempt: dialog.attempt });
          }
        }}
      >
        {!available ? (
          <Alert>This action is no longer available for this worker.</Alert>
        ) : dialog.kind === 'delete' ? (
          <p>
            IMT pauses this worker and lets it finish checking companies already in progress. Then
            IMT removes the container and its sign-in. All company data stays in IMT.
          </p>
        ) : (
          <ol className="worker-steps">
            <li>
              {dialog.url && !error ? (
                <ActionWithTip id="settings.worker_link">
                  <a href={dialog.url} target="_blank" rel="noopener noreferrer">
                    Open the {site} sign-in link
                  </a>
                </ActionWithTip>
              ) : (
                'Open the ' + site + ' sign-in link.'
              )}
            </li>
            {kind === 'codex' ? (
              <>
                <li>
                  Sign in with the ChatGPT account this worker should use, then type this code there.
                  Only use a code you asked for here.
                  <strong className="worker-code">
                    {dialog.user_code && !error ? dialog.user_code : 'Waiting for the code…'}
                  </strong>
                </li>
                <li>Come back here and select Check sign-in.</li>
              </>
            ) : (
              <>
                <li>{account}</li>
                <li>
                  <ActionWithTip id="settings.worker_code">
                    <label>
                      Paste the code here
                      <input
                        ref={input}
                        type="password"
                        autoComplete="off"
                        required
                        pattern=".*\S.*"
                        onInvalid={(event) => {
                          event.currentTarget.value = '';
                        }}
                        disabled={!!busy || !!error || !dialog.url}
                      />
                    </label>
                  </ActionWithTip>
                </li>
              </>
            )}
          </ol>
        )}
        {busy && <Spinner text={busy} />}
        {error && <Alert>{error}</Alert>}
        {!error && !busy && dialog.kind === 'sign-in' && dialog.note && <p role="status">{dialog.note}</p>}
        <div className="form-actions">
          <ActionWithTip id="settings.worker_close">
            <button type="button" className="button secondary" onClick={dismiss}>
              Close
            </button>
          </ActionWithTip>
          {!available ? null : dialog.kind === 'delete' ? (
            <ActionWithTip id="settings.worker_confirm">
              <button type="submit" className="button danger" disabled={!!busy}>
                Delete
              </button>
            </ActionWithTip>
          ) : error ? (
            <ActionWithTip id="settings.worker_retry">
              <button
                type="button"
                className="button primary"
                disabled={!!busy}
                onClick={() => change({ kind: 'sign-in', worker })}
              >
                Get a new link
              </button>
            </ActionWithTip>
          ) : (
            <ActionWithTip id={kind === 'codex' ? 'settings.worker_check' : 'settings.worker_submit'}>
              <button type="submit" className="button primary" disabled={!!busy || !dialog.url}>
                {kind === 'codex' ? 'Check sign-in' : 'Sign in'}
              </button>
            </ActionWithTip>
          )}
        </div>
      </form>
    </Modal>
  );
}

export function AiWorkers() {
  const [view, setView] = useState<View>();
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [requests] = useState(() =>
    workerRequests({
      show: setView,
      loadError: setLoadError,
      busy: setBusy,
      showDialog: setDialog,
      showLink: (link) =>
        setDialog((current) => (current?.kind === 'sign-in' ? { ...current, ...link } : current)),
      showNote: (note) =>
        setDialog((current) => (current?.kind === 'sign-in' ? { ...current, note } : current)),
      actionError: setError,
    }),
  );
  useEffect(requests.watch, [requests]);
  return (
    <section className="panel ai-workers" id="settings-ai-workers" aria-labelledby="workers-title">
      <div className="section-title">
        <h2 id="workers-title">AI workers</h2>
      </div>
      <PageHelp id="settings:ai-workers" role="admin" compact />
      <DataAudit view={view} />
      {loadError && <Alert>{loadError}</Alert>}
      {!view && !loadError && <Spinner text="Loading AI workers…" />}
      {!dialog && busy && busy !== progress.add && <Spinner text={busy} />}
      {!dialog && error && <Alert>{error}</Alert>}
      {view && (
        <WorkerList
          view={view}
          busy={!!busy}
          adding={busy === progress.add}
          change={requests.change}
          confirmDelete={(worker) => {
            setError('');
            setDialog({ kind: 'delete', worker });
          }}
        />
      )}
      {dialog && view && (
        <WorkerDialog
          dialog={dialog}
          view={view}
          busy={busy}
          error={error}
          change={requests.change}
          close={() => {
            setDialog(null);
            setError('');
          }}
        />
      )}
    </section>
  );
}
