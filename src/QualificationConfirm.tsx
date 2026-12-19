import { useEffect, useState, type ReactNode } from 'react';
import { formatUsd } from '../shared/ai-cost';
import {
  maxJobLeadIds,
  type QualificationEstimate,
  type QualificationJobState,
} from '../shared/qualification-jobs';
import { analysisChanged } from './analysisActivity';
import { api, ApiError, json } from './api';
import { ActionWithTip, Alert, Modal, Spinner } from './ui';
import { useViewAs } from './viewAsContext';
import './QualificationJob.css';

export function QualificationCost({
  count,
  estimate,
}: {
  count: number;
  estimate: Omit<QualificationEstimate, 'count' | 'confirmation_token'>;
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
            Price not set.{' '}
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

/** A changed count must have its own estimate before the user can confirm it. */
export function QualificationConfirm({
  projectId,
  count,
  title,
  label,
  children,
  onClose,
  onConfirm,
  projectWide = false,
  signalIds,
}: {
  projectId: number;
  count: number;
  title: string;
  label: string;
  children?: ReactNode;
  onClose: () => void;
  onConfirm: (token: string) => void | Promise<void>;
  signalIds?: number[];
  projectWide?: boolean;
}) {
  const { readOnly, effectiveUser } = useViewAs();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [quote, setQuote] = useState<{ url: string; data: QualificationEstimate }>();
  const query = signalIds ? 'signal_ids=' + signalIds.join(',') : 'count=' + count;
  const url = '/projects/' + projectId + '/qualification-jobs/estimate?' + query;
  const estimate = quote?.url === url ? quote.data : undefined;
  useEffect(() => setError(''), [url]);
  useEffect(() => {
    let current = true;
    setQuote(undefined);
    if (count)
      api<QualificationEstimate>(url)
        .then((data) => {
          if (current) setQuote({ url, data });
        })
        .catch((e) => {
          if (current) setError(e.message);
        });
    return () => {
      current = false;
    };
  }, [url, count, refresh]);

  if (readOnly || effectiveUser.role === 'sales') return null;
  const cap = estimate?.batch_limit ?? (projectWide ? null : maxJobLeadIds);
  const companies = estimate?.count ?? count;
  const over = cap !== null && companies > cap;
  const disabled = busy || !companies || !estimate || estimate.remaining_usd === 0 || over;
  async function submit() {
    if (disabled || !estimate) return;
    setBusy(true);
    setError('');
    try {
      await onConfirm(estimate.confirmation_token);
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setRefresh((n) => n + 1);
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal title={title} onClose={() => !busy && onClose()}>
      <div className="form-stack">
        <fieldset disabled={busy} className="qualification-choices">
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
        {error && <Alert>{error}</Alert>}
        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <ActionWithTip id="companies.confirm_qualification">
            <button type="button" className="button primary" disabled={disabled} onClick={submit}>
              {busy ? <Spinner text="Starting…" /> : label}
            </button>
          </ActionWithTip>
        </div>
      </div>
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
      onConfirm={async (confirmation_token) => {
        const { job } = await api<QualificationJobState>(
          '/projects/' + projectId + '/qualification-jobs',
          {
            method: 'POST',
            body: json({ scope: 'ids', lead_ids: ids, confirmation_token }),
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
