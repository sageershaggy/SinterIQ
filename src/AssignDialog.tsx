import { TipButton } from './ui/InfoTip';
import { useEffect, useState } from 'react';
import type { Assignee } from '../shared/types';
import { api, json } from './api';
import { ActionWithTip, Alert, Modal, Spinner } from './ui';
import './AssignDialog.css';

type AssignChoice = 'even' | number | null;

interface AssignResponse {
  assigned: number;
  by_person: Array<{ account_id: number; name: string; count: number }>;
}

/**
 * Manager assignment dialog: choice cards for Share evenly (when more than one company is
 * selected), each BDA on the project with their waiting-for-a-check load, and Decide later.
 */
export function AssignDialog({
  projectId,
  leadIds,
  leadName,
  currentAssigneeId,
  onClose,
  onAssigned,
}: {
  projectId: number;
  leadIds: number[];
  leadName?: string;
  currentAssigneeId?: number | null;
  onClose: () => void;
  onAssigned: (toast: string) => void;
}) {
  const many = leadIds.length > 1;
  const [people, setPeople] = useState<Assignee[] | null>(null);
  const [choice, setChoice] = useState<AssignChoice>(many ? 'even' : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setError('');
    api<Assignee[]>('/projects/' + projectId + '/assignees')
      .then((list) => {
        if (cancelled) return;
        setPeople(list);
        if (many) {
          setChoice('even');
        } else {
          const bdas = list.filter((p) => p.role === 'researcher');
          if (currentAssigneeId && bdas.some((p) => p.id === currentAssigneeId)) {
            setChoice(currentAssigneeId);
          } else if (bdas.length > 0) {
            setChoice(bdas[0].id);
          } else {
            setChoice(null);
          }
        }
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, many, currentAssigneeId]);

  const bdas = (people ?? []).filter((p) => p.role === 'researcher');
  const title =
    leadIds.length === 1
      ? leadName
        ? 'Assign ' + leadName
        : 'Assign 1 company'
      : 'Assign ' + leadIds.length + ' companies';

  async function submit() {
    setBusy(true);
    setError('');
    try {
      const payload =
        choice === 'even'
          ? { ids: leadIds, mode: 'even' as const }
          : { ids: leadIds, account_id: choice };
      const res = await api<AssignResponse>('/projects/' + projectId + '/leads/assign', {
        method: 'POST',
        body: json(payload),
      });
      const toast =
        choice === null || res.by_person.length === 0
          ? 'Left without a person'
          : res.by_person.map((item) => item.name + ': ' + item.count).join(', ');
      onAssigned(toast);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={title} onClose={onClose}>
      <div className="form-stack">
        {error && <Alert>{error}</Alert>}
        {!people ? (
          !error && <Spinner text="Loading the team…" />
        ) : (
          <div className="assign-pick-grid" role="group" aria-label="Choose who gets these companies">
            {many && (
              <TipButton
                tip="Share companies among active BDAs, starting with the fewest waiting for a check."
                type="button"
                className="assign-pick-card"
                aria-pressed={choice === 'even'}
                disabled={busy}
                onClick={() => setChoice('even')}
              >
                <strong>Share evenly</strong>
                <span>Everyone in business development gets the same number</span>
              </TipButton>
            )}
            {bdas.map((person) => (
              <TipButton
                tip="Choose this person to handle the selected companies."
                key={person.id}
                type="button"
                className="assign-pick-card"
                aria-pressed={choice === person.id}
                disabled={busy}
                onClick={() => setChoice(person.id)}
              >
                <strong>{person.name}</strong>
                <span>{person.open_count} waiting for a check now</span>
              </TipButton>
            ))}
            <TipButton
              tip="Leave these companies unassigned for now."
              type="button"
              className="assign-pick-card"
              aria-pressed={choice === null}
              disabled={busy}
              onClick={() => setChoice(null)}
            >
              <strong>Decide later</strong>
              <span>Goes to the &ldquo;No person yet&rdquo; list</span>
            </TipButton>
          </div>
        )}
        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <ActionWithTip id="companies.assign_confirm">
            <button
              type="button"
              className="button primary"
              disabled={busy || !people}
              onClick={() => void submit()}
            >
              {busy ? <Spinner text="Assigning…" /> : 'Assign'}
            </button>
          </ActionWithTip>
        </div>
      </div>
    </Modal>
  );
}
