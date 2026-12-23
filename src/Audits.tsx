import { TipButton } from './ui/InfoTip';
import { ActionWithTip, Badge, FormField } from './ui';
import { CalendarCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useViewAs } from './ViewAs';
import { api } from './api';
import { isAtOrAfterReplied, type Stage } from '../shared/stages';

type Usage = { used: number; cap: number; week_start: string; stage_enabled: boolean };
type RecordResult = {
  usage: Usage;
  stage_enabled: boolean;
  audit: null | { id: number; status: 'RESERVED' | 'SENT'; sent_by: string; sent_at: string };
};
type Settings = { weekly_cap: number; stage_enabled: boolean };

export function useAuditWeek() {
  const [week, setWeek] = useState<Usage>();
  useEffect(() => {
    let active = true;
    api<Usage>('/audits/week?summary=1').then(
      (v) => {
        if (active) setWeek(v);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, []);
  return week;
}
export function AuditWeek() {
  const week = useAuditWeek();
  return week ? (
    <p>
      Audits this week ({week.week_start}) ·{' '}
      <Badge>
        {week.used} of {week.cap}
      </Badge>
    </p>
  ) : null;
}
export function CompanyAudit({
  base,
  stage,
  admin,
  changed,
}: {
  base: string;
  stage: Stage;
  admin: boolean;
  changed: () => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [data, setData] = useState<RecordResult>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [form, setForm] = useState(false);
  const url = base + '/audit';
  useEffect(() => {
    if (!isAtOrAfterReplied(stage)) return;
    let active = true;
    api<RecordResult>(url).then(
      (v) => {
        if (active) setData(v);
      },
      (e) => {
        if (active) setError(e.message);
      },
    );
    return () => {
      active = false;
    };
  }, [url, stage]);
  if (!isAtOrAfterReplied(stage) || data?.stage_enabled === false) return null;
  async function save() {
    const voiding = !!data?.audit;
    if (
      voiding &&
      !window.confirm('Void this audit and release its slot? The company stage will stay the same.')
    )
      return;
    setBusy(true);
    setError('');
    try {
      await api(url + (voiding ? '/void' : ''), {
        method: 'POST',
        body: JSON.stringify(voiding ? { audit_id: data?.audit?.id } : { note }),
      });
      setForm(false);
      setNote('');
      changed();
      setData(await api<RecordResult>(url));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {data && (
        <section className="company-audit" aria-label="Company audit">
          <strong>
            {data.usage.used} of {data.usage.cap} audits this week
          </strong>{' '}
          {data.audit ? (
            data.audit.status === 'RESERVED' ? (
              <span>Delivery pending</span>
            ) : (
              <>
                <span>Recorded by {data.audit.sent_by}</span>
                {admin && (
                  <TipButton
                    tip="Mark this audit as void in the company history."
                    className="text-button"
                    disabled={busy || readOnly}
                    title={readOnly ? readOnlyTip : undefined}
                    onClick={save}
                  >
                    Void audit
                  </TipButton>
                )}
              </>
            )
          ) : data.usage.used >= data.usage.cap ? (
            <span>
              {data.usage.cap ? 'The next audit can go out on Monday.' : 'Audits are switched off.'}
            </span>
          ) : form ? (
            <form
              className="form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <FormField label="How was the audit delivered? (optional)">
                <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
              </FormField>
              <ActionWithTip id="company.audit_record">
                <button
                  className="button primary"
                  disabled={busy || readOnly}
                  title={readOnly ? readOnlyTip : undefined}
                >
                  Confirm audit delivered
                </button>
              </ActionWithTip>
              <button
                className="button secondary"
                type="button"
                disabled={busy}
                onClick={() => setForm(false)}
              >
                Cancel
              </button>
            </form>
          ) : (
            <ActionWithTip id="company.audit_record">
              <button
                className="text-button"
                disabled={readOnly}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => setForm(true)}
              >
                Record audit sent
              </button>
            </ActionWithTip>
          )}
        </section>
      )}
    </>
  );
}
export function AuditSettings() {
  const { readOnly, readOnlyTip } = useViewAs();
  const [value, setValue] = useState<Settings>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Settings>('/settings/audits').then(setValue, (e) => setMessage(e.message));
  }, []);
  return (
    <section className="panel" aria-label="Weekly audits">
      <div className="section-title">
        <h2>
          <CalendarCheck size={20} />
          Weekly audits
        </h2>
      </div>
      {value && (
        <form
          className="form-stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await api('/settings/audits', {
                method: 'PUT',
                body: JSON.stringify({
                  weekly_cap: value.weekly_cap,
                  stage_enabled: value.stage_enabled,
                }),
              });
              setMessage('Audit settings saved.');
            } catch (e) {
              setMessage((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <FormField label="Audits per week">
            <input
              required
              disabled={busy || readOnly}
              type="number"
              min="0"
              max="100"
              value={value.weekly_cap}
              onChange={(e) => setValue({ ...value, weekly_cap: Number(e.target.value) })}
            />
          </FormField>
          <small className="muted">
            Shared across projects. The week starts on Monday. Set the limit to zero to switch off
            audits.
          </small>
          <label className="checkbox-label">
            <input
              disabled={busy || readOnly}
              type="checkbox"
              checked={value.stage_enabled}
              onChange={(e) => setValue({ ...value, stage_enabled: e.target.checked })}
            />{' '}
            Use the Audit sent stage
          </label>
          <div>
            <ActionWithTip id="settings.audit_cap_save">
              <button
                className="button primary"
                disabled={busy || readOnly}
                title={readOnly ? readOnlyTip : undefined}
              >
                Save audit settings
              </button>
            </ActionWithTip>
          </div>
        </form>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
