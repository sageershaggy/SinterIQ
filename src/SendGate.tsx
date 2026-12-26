import { useEffect, useState } from 'react';
import type { Lead } from '../shared/types';
import { api, json } from './api';
import { Alert } from './ui';

export function ConfirmAddress({
  base,
  email,
  refresh,
}: {
  base: string;
  email: string;
  refresh: () => void;
}) {
  const [error, setError] = useState('');
  async function confirm() {
    const note = window.prompt('How did you confirm ' + email + '?');
    if (note === null) return;
    if (!note.trim()) return setError('Describe how you confirmed this address.');
    try {
      await api(base + '/send-gate', {
        method: 'POST',
        body: json({ action: 'address', email, note }),
      });
      setError('');
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <>
      <button type="button" className="button secondary small" onClick={confirm}>
        I confirmed this address
      </button>{' '}
      {email}
      {error && <Alert>{error}</Alert>}
    </>
  );
}

export function CompanySendChecks({
  base,
  lead,
  manager,
  market,
  refresh,
}: {
  base: string;
  lead: Lead;
  manager: boolean;
  market: boolean;
  refresh: () => void;
}) {
  const [pending, setPending] = useState<{ id: number; started_at: number }[]>([]);
  const [error, setError] = useState('');
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!manager) return;
    let active = true;
    api<{ pending: typeof pending }>(base + '/send-gate')
      .then((data) => {
        if (active) setPending(data.pending);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [manager, base, round]);
  async function save(input: object, prompt?: string) {
    const note = prompt ? window.prompt(prompt) : undefined;
    if (note === null) return;
    if (prompt && !note?.trim()) return setError('A reason is required.');
    try {
      await api(base + '/send-gate', { method: 'POST', body: json({ ...input, note }) });
      setError('');
      setRound((r) => r + 1);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <>
      {market && (
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={!!lead.country_checked_at}
            disabled={!lead.country}
            onChange={(e) =>
              void save({ action: 'country', country: lead.country, checked: e.target.checked })
            }
          />
          Country checked ({lead.country || 'save a country first'})
        </label>
      )}
      {manager && (
        <button
          type="button"
          className="button secondary small"
          onClick={() =>
            void save(
              { action: 'exception', enabled: !lead.market_score_exception },
              'Why change the market and score exception for this company?',
            )
          }
        >
          {lead.market_score_exception ? 'Revoke' : 'Allow'} market and score exception
        </button>
      )}
      {manager &&
        pending.map((item) => (
          <div key={item.id}>
            Uncertain delivery #{item.id} on {new Date(item.started_at).toLocaleString()}
            {[true, false].map((sent) => (
              <button
                type="button"
                key={String(sent)}
                className="button secondary small"
                onClick={() =>
                  void save(
                    { action: 'resolve', id: item.id, sent },
                    'What proves the email was ' +
                      (sent ? 'sent?' : 'not sent? A missing Sent copy is not proof.'),
                  )
                }
              >
                Record as {sent ? 'sent' : 'not sent'}
              </button>
            ))}
          </div>
        ))}
      {error && <Alert>{error}</Alert>}
    </>
  );
}
