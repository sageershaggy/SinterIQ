import { useState, type FormEvent } from 'react';
import { notFitReasons, type NotFitReason } from '../shared/qualify';
import { defaultStage, type Stage } from '../shared/stages';
import type { Lead } from '../shared/types';
import { api, json } from './api';
import { ActionWithTip, Alert, Modal, Spinner } from './ui';
import './CheckCompany.css';

/**
 * Dialog for marking a company "Not a fit" with a required reason pill (and one-line text box for
 * Other). Calls POST /projects/:projectId/leads/:leadId/check-decision.
 */
export function NotFitDialog({
  base,
  lead,
  onClose,
  onSaved,
  notify,
}: {
  /** Lead API path: /projects/:projectId/leads/:leadId */
  base: string;
  lead: Lead;
  onClose: () => void;
  onSaved: (updated: Lead) => void;
  notify: (text: string) => void;
}) {
  const [reason, setReason] = useState<NotFitReason>('No clear problem');
  const [reasonText, setReasonText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const stage: Stage = lead.stage || lead.pipeline_status || defaultStage;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (reason === 'Other' && !reasonText.trim()) {
      setError('Say why this company is not a fit.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const updated = await api<Lead>(base + '/check-decision', {
        method: 'POST',
        body: json({
          decision: 'NOT_A_FIT',
          from_stage: stage,
          reason,
          ...(reason === 'Other' ? { reason_text: reasonText.trim() } : {}),
        }),
      });
      notify(lead.name + ': not a fit');
      onSaved(updated);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={'Not a fit: ' + lead.name} onClose={onClose}>
      <form className="form-stack" onSubmit={submit}>
        <p className="check-card-copy">It leaves the lists and nobody contacts it. Choose why.</p>
        <div className="not-fit-pills" role="group" aria-label="Reason">
          {notFitReasons.map((item) => (
            <button
              key={item}
              type="button"
              className="not-fit-pill"
              aria-pressed={reason === item}
              disabled={busy}
              onClick={() => {
                setReason(item);
                setError('');
              }}
            >
              {item}
            </button>
          ))}
        </div>
        {reason === 'Other' && (
          <label>
            Why is it not a fit?
            <input
              type="text"
              value={reasonText}
              maxLength={300}
              required
              autoFocus
              placeholder="Write a short reason…"
              disabled={busy}
              onChange={(e) => setReasonText(e.target.value)}
            />
          </label>
        )}
        {error && <Alert>{error}</Alert>}
        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <ActionWithTip id="company.decision_not_fit">
            <button type="submit" className="button primary" disabled={busy}>
              {busy ? <Spinner text="Saving…" /> : 'Save'}
            </button>
          </ActionWithTip>
        </div>
      </form>
    </Modal>
  );
}
