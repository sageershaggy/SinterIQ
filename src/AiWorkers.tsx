import { useEffect, useRef, useState } from 'react';
import {
  changedLimit,
  signInLink,
  signInWarning,
  usageLines,
  type View,
  type Worker,
} from '../shared/ai-workers';
import { api, ApiError, date, json, label } from './api';
import { ActionWithTip, Alert, Badge, Modal, PageHelp, Spinner } from './ui';
import './AiWorkers.css';

const path = '/ai-workers';
const workerPath = (worker: Worker) => path + '/' + encodeURIComponent(worker.key);
const errorText = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Could not reach IMT. Try again.';

type Dialog =
  { kind: 'delete'; worker: Worker } | { kind: 'sign-in'; worker: Worker; url?: string; attempt?: string };

type Change =
  | { kind: 'all'; paused: boolean }
  | { kind: 'pause'; worker: Worker }
  | { kind: 'limit'; worker: Worker; limit: number }
  | { kind: 'add' }
  | { kind: 'delete'; worker: Worker }
  | { kind: 'sign-in'; worker: Worker }
  | { kind: 'code'; worker: Worker; code: string; attempt: string };

const progress = {
  all: 'Updating bulk checks…',
  pause: 'Updating worker…',
  limit: 'Saving limit…',
  add: 'Creating a Claude worker. This can take 30 seconds…',
  delete: 'Requesting removal…',
  'sign-in': 'Getting a sign-in link. This can take 20 seconds…',
  code: 'Signing in. This can take 40 seconds…',
};

// A change takes priority over a poll. Even if an aborted request finishes parsing,
// only the current request may publish a result.
export function workerRequests(ui: {
  show: (view: View) => void;
  loadError: (message: string) => void;
  busy: (message: string) => void;
  showDialog: (dialog: Dialog | null) => void;
  showLink: (url: string, attempt: string) => void;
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
      const result = await api<{ url: string; attempt: string }>(workerPath(worker) + '/sign-in', {
        method: 'POST',
        body: json({}),
        signal,
      });
      if (signal.aborted) return;
      const url = signInLink(result.url);
      if (url) ui.showLink(url, result.attempt);
      else ui.actionError('Claude did not return a valid sign-in link.');
    }

    try {
      if (command.kind === 'add') {
        const view = await api<View & { added: string }>(path, {
          method: 'POST',
          body: json({}),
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
        const url = command.kind === 'all' ? path + '/all' : workerPath(command.worker);
        const send = (method: string, body: object, suffix = '') =>
          api<View>(url + suffix, { method, body: json(body), signal });
        let view: View;
        switch (command.kind) {
          case 'code':
            view = await send('POST', { code: command.code, attempt: command.attempt }, '/sign-in/code');
            break;
          case 'delete':
            view = await send('DELETE', { confirm: command.worker.id });
            break;
          case 'limit':
            view = await send('PUT', { limit: command.limit });
            break;
          case 'pause':
            view = await send('PUT', { paused: !command.worker.paused });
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
      if (!signal.aborted) ui.actionError(errorText(error));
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
  const [draft, setDraft] = useState<string>();
  const value = draft ?? String(worker.limit);
  const limit = changedLimit(value, worker);
  const removing = worker.state === 'removing';
  return (
    <article className="worker-card" aria-label={worker.name}>
      <div className="worker-row">
        <h3>{worker.name}</h3>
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
      <p>Pausing only affects bulk company checks. Chat, DNA, drafts and single checks continue.</p>
      {view.all_paused && (
        <p>All workers are paused. Use Resume all to pause or resume them one by one again.</p>
      )}
      {view.workers.map((worker) => (
        <WorkerCard key={worker.id} worker={worker} allPaused={view.all_paused} {...controls} />
      ))}
      <div className="worker-row worker-add">
        <div>
          <h3>Claude workers</h3>
          <p>IMT creates a container on the server, then asks you to sign in to Claude.</p>
          {adding && <Spinner text={progress.add} />}
          {!view.can_add && <p id="worker-add-note">{view.add_note}</p>}
        </div>
        <ActionWithTip id="settings.worker_add">
          <button
            className="button primary"
            type="button"
            disabled={busy || !view.can_add}
            aria-describedby={!view.can_add ? 'worker-add-note' : undefined}
            onClick={() => change({ kind: 'add' })}
          >
            Add Claude worker
          </button>
        </ActionWithTip>
      </div>
    </>
  );
}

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
  const current = view.workers.find((item) => item.id === worker.id);
  const available =
    current &&
    current.state !== 'removing' &&
    (dialog.kind === 'delete' ? current.can_delete : current.can_sign_in);
  function dismiss() {
    if (input.current) input.current.value = '';
    close();
  }
  return (
    <Modal
      title={dialog.kind === 'delete' ? 'Delete ' + worker.name + '?' : 'Sign in to ' + worker.name}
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
                    Open the Claude sign-in link
                  </a>
                </ActionWithTip>
              ) : (
                'Open the Claude sign-in link.'
              )}
            </li>
            <li>Approve access in Claude.</li>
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
          </ol>
        )}
        {busy && <Spinner text={busy} />}
        {error && <Alert>{error}</Alert>}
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
            <ActionWithTip id="settings.worker_submit">
              <button type="submit" className="button primary" disabled={!!busy || !dialog.url}>
                Sign in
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
      showLink: (url, attempt) =>
        setDialog((current) =>
          current?.kind === 'sign-in' ? { ...current, url, attempt } : current,
        ),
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
