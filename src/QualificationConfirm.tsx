import { useEffect, useState, type ReactNode } from 'react';
import { formatUsd } from '../shared/ai-cost';
import {
  maxJobLeadIds,
  missingQualificationPrice,
  qualificationJobBusy,
  type QualificationEstimate,
  type QualificationConfirmation,
  type QualificationJobState,
} from '../shared/qualification-jobs';
import { analysisChanged } from './analysisActivity';
import { api, ApiError, json } from './api';
import { ActionWithTip, Alert, InfoTip, Modal, Spinner } from './ui';
import { useViewAs } from './viewAsContext';
import './QualificationJob.css';

export function QualificationCost({
  count,
  estimate,
}: {
  count: number;
  estimate: Omit<QualificationEstimate, 'count' | 'confirmation_token' | 'code_required'>;
}) {
  const { model, tokens, cost_usd, remaining_usd } = estimate;
  return (
    <div className="qualification-cost" aria-live="polite">
      <strong>
        Check {count.toLocaleString()} {count === 1 ? 'company' : 'companies'} with AI.
      </strong>
      <p>
        About {tokens.toLocaleString()} tokens
        {cost_usd !== null && ', about ' + formatUsd(cost_usd)} on {model}.
        {cost_usd === null && (
          <>
            {' '}
            {count > 1 || remaining_usd !== null ? missingQualificationPrice(model) : 'Price not set.'}{' '}
            <ActionWithTip id="companies.qualification_prices">
              <a href="#settings?section=ai-cost" target="_blank" rel="noopener">
                Model prices (Manager)
              </a>
            </ActionWithTip>
          </>
        )}
      </p>
      <p>
        Monthly qualification budget remaining —{' '}
        {remaining_usd === null ? 'No limit' : formatUsd(remaining_usd)}
      </p>
      {remaining_usd === 0 ? (
        <Alert>Monthly qualification limit reached.</Alert>
      ) : (
        remaining_usd !== null &&
        cost_usd !== null &&
        cost_usd > remaining_usd && (
          <p>The estimate exceeds the remaining budget. Checks stop when the budget runs out.</p>
        )
      )}
    </div>
  );
}

export function QualificationCodeStep({
  code,
  onChange,
  onResend,
  busy,
}: {
  code: string;
  onChange: (value: string) => void;
  onResend: () => void;
  busy: boolean;
}) {
  const [waiting, setWaiting] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setWaiting(false), 60_000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="form-stack">
      <p>Check your account email for a six-digit code. It expires in 10 minutes.</p>
      <div>
        <label htmlFor="qualification-code">Verification code</label>{' '}
        <InfoTip id="companies.qualification_code" label="About verification codes" />
        <input
          id="qualification-code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          required
          maxLength={6}
          pattern="[0-9]{6}"
          disabled={busy}
          value={code}
          onChange={(event) => onChange(event.target.value.replace(/\D/g, ''))}
        />
      </div>
      <div>
        <button
          type="button"
          className="button secondary"
          disabled={busy || waiting}
          onClick={onResend}
        >
          {waiting ? 'Resend available after 60 seconds' : 'Resend code'}
        </button>
      </div>
    </div>
  );
}

export function shouldRefreshEstimate(error: unknown) {
  return error instanceof ApiError && error.status === 409 && error.message !== qualificationJobBusy;
}

/** Only allow confirmation of the selection that produced this estimate. */
export function QualificationConfirm({
  projectId,
  count,
  title,
  label,
  children,
  onClose,
  onConfirm,
  projectWide = false,
  selection,
}: {
  projectId: number;
  count: number;
  title: string;
  label: string;
  children?: ReactNode;
  onClose: () => void;
  selection:
    | { scope: string; lead_ids?: number[]; include_qualified?: boolean }
    | { signal_ids: number[] }
    | { leads: unknown[] };
  onConfirm: (confirmation: QualificationConfirmation) => void | Promise<void>;
  projectWide?: boolean;
}) {
  const { readOnly, effectiveUser } = useViewAs();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(0);
  const [code, setCode] = useState('');
  const [sending, setSending] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [quote, setQuote] = useState<{ key: string; data: QualificationEstimate }>();
  const url = '/projects/' + projectId + '/qualification-jobs/estimate';
  const body = json({ selection });
  const key = url + body;
  const estimate = quote?.key === key ? quote.data : undefined;
  const enabled = !!count && !readOnly && effectiveUser.role !== 'sales';
  useEffect(() => setError(''), [key]);
  useEffect(() => {
    let current = true;
    setQuote(undefined);
    setSent(0);
    setCode('');
    if (enabled)
      api<QualificationEstimate>(url, { method: 'POST', body })
        .then((data) => {
          if (current) setQuote({ key, data });
        })
        .catch((e) => {
          if (current) setError(e.message);
        });
    return () => {
      current = false;
    };
  }, [url, body, key, enabled, refresh]);

  if (readOnly || effectiveUser.role === 'sales') return null;
  const cap = estimate?.batch_limit ?? (projectWide ? null : maxJobLeadIds);
  const companies = estimate?.count ?? count;
  const over = cap !== null && companies > cap;
  const unpriced = estimate?.cost_usd === null && (companies > 1 || estimate.remaining_usd !== null);
  const disabled = busy || !companies || !estimate || estimate.remaining_usd === 0 || over || unpriced;
  const entering = !!sent && !!estimate?.code_required;
  async function submit(resend = false) {
    if (disabled || !estimate || (entering && !resend && code.length !== 6)) return;
    setBusy(true);
    setError('');
    const { confirmation_token } = estimate;
    try {
      if (estimate.code_required && (!entering || resend)) {
        setSending(true);
        await api('/projects/' + projectId + '/qualification-jobs/code', {
          method: 'POST',
          body: json({ confirmation_token, selection }),
        });
        setCode('');
        setSent((n) => n + 1);
        return;
      }
      await onConfirm({ confirmation_token, verification_code: entering ? code : undefined });
      onClose();
    } catch (e) {
      if (shouldRefreshEstimate(e)) setRefresh((n) => n + 1);
      setError((e as Error).message);
    } finally {
      setSending(false);
      setBusy(false);
    }
  }
  return (
    <Modal title={title} onClose={() => !busy && onClose()}>
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={busy || entering} className="qualification-choices">
          {children}
        </fieldset>
        {estimate ? (
          <QualificationCost count={companies} estimate={estimate} />
        ) : (
          count > 0 && !error && <Spinner text="Estimating cost…" />
        )}
        {over && (
          <Alert>
            Choose up to {cap} companies per run.
            {estimate?.batch_limit && ' Ask a Manager to run a larger batch.'}
          </Alert>
        )}
        {entering ? (
          <QualificationCodeStep
            key={sent}
            busy={busy}
            code={code}
            onChange={setCode}
            onResend={() => void submit(true)}
          />
        ) : (
          estimate?.code_required && (
            <p>
              We will email you a verification code before starting these checks.{' '}
              <InfoTip id="companies.qualification_code" label="About verification codes" />
            </p>
          )
        )}
        {error && <Alert>{error}</Alert>}
        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <ActionWithTip id="companies.confirm_qualification">
            <button
              type="submit"
              className="button primary"
              disabled={disabled || (entering && code.length !== 6)}
            >
              {sending ? (
                <Spinner text="Sending code..." />
              ) : busy ? (
                <Spinner text="Starting…" />
              ) : entering ? (
                'Verify and start checks'
              ) : (
                label
              )}
            </button>
          </ActionWithTip>
        </div>
      </form>
    </Modal>
  );
}

export function SelectedQualification({
  projectId,
  ids,
  onClose,
  onStarted,
}: {
  projectId: number;
  ids: number[];
  onClose: () => void;
  onStarted: (message: string) => void;
}) {
  return (
    <QualificationConfirm
      title="Run AI qualification"
      label="Start checks"
      projectId={projectId}
      count={ids.length}
      onClose={onClose}
      selection={{ scope: 'ids', lead_ids: ids }}
      onConfirm={async (confirmation) => {
        const { job } = await api<QualificationJobState>(
          '/projects/' + projectId + '/qualification-jobs',
          {
            method: 'POST',
            body: json({ scope: 'ids', lead_ids: ids, ...confirmation }),
          },
        );
        analysisChanged();
        const total = job?.total ?? ids.length;
        onStarted(
          'Started qualification for ' + total + (total === 1 ? ' company.' : ' companies.'),
        );
      }}
    >
      <p>
        Checks run on the server, one company at a time. Use Analysis running to follow progress or
        stop after the current company. Archived companies are skipped.
      </p>
    </QualificationConfirm>
  );
}
