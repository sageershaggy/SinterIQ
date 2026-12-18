import { useEffect, useRef, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { api, json } from './api';
import { ActionWithTip, Alert, Badge, FormField, PageHelp, Spinner } from './ui';
import './CalendarSettings.css';

interface Calendar {
  saved: boolean;
  provider?: 'google' | 'microsoft';
  connected?: boolean;
  revoked?: boolean;
  failures?: {
    call_id: number;
    project_id: number;
    lead_id: number;
    scheduled_at: string;
    message: string;
  }[];
}
export function useIntegration<T>(url: string, notify: (message: string) => void) {
  const [data, setData] = useState<T>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(action: () => Promise<unknown>, message?: string) {
    setBusy(true);
    setError('');
    try {
      await action();
      setData(await api<T>(url));
      if (message) notify(message);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }
  return { data, busy, error, run };
}

const account = '/account/calendar';
const setup = '/settings/calendar';
export function useCalendarSettings(
  notify: (message: string) => void,
  query: string,
  readOnly: boolean,
) {
  const integration = useIntegration<Calendar>(account, notify);
  const { run } = integration;
  const started = useRef(false);
  useEffect(() => {
    if (readOnly || started.current) return;
    started.current = true;
    const params = new URLSearchParams(query);
    if (
      params.get('section') === 'calendar' &&
      (params.has('code') || params.has('state') || params.has('cancelled'))
    ) {
      history.replaceState(null, '', '#settings?section=calendar');
      const code = params.get('code'),
        state = params.get('state');
      if (code && state) {
        void run(
          () => api(account + '/callback', { method: 'POST', body: json({ code, state }) }),
          'Calendar connected.',
        );
        return;
      }
      notify('Calendar connection cancelled.');
    }
    void run(async () => {});
  }, [readOnly]);
  return integration;
}

export function CalendarSettings({
  manager,
  integration,
}: {
  manager: boolean;
  integration: ReturnType<typeof useCalendarSettings>;
}) {
  const { data, busy, error, run } = integration;
  const provider = data?.provider === 'microsoft' ? 'Microsoft' : 'Google';
  return (
    <section className="panel integration-panel">
      <div className="section-title">
        <h2>
          <CalendarDays size={19} />
          Calendar
        </h2>
        {manager && data?.saved && <Badge tone="positive">Saved</Badge>}
      </div>
      <PageHelp id="settings:integrations" role={manager ? 'admin' : undefined} compact />
      {error && <Alert>{error}</Alert>}
      {busy && <Spinner text="Updating calendar settings" />}
      {data?.saved && (
        <>
          <p>
            Send new Sales calls to your {provider} calendar. IMT shares the company name, time and
            a link. Move or cancel the call in IMT to update the event.
          </p>
          {data.revoked && <Alert>Calendar access expired. Connect again to sync new calls.</Alert>}
          {data.connected ? (
            <ActionWithTip id="settings.calendar_connect">
              <button
                className="button secondary"
                disabled={busy}
                onClick={() =>
                  void run(() => api(account, { method: 'DELETE' }), 'Calendar disconnected.')
                }
              >
                Disconnect
              </button>
            </ActionWithTip>
          ) : (
            <ActionWithTip id="settings.calendar_connect">
              <button
                className="button primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const { url } = await api<{ url: string }>(account + '/connect', {
                      method: 'POST',
                    });
                    window.location.assign(url);
                  })
                }
              >
                Connect my {provider} calendar
              </button>
            </ActionWithTip>
          )}
          {data.failures?.map((f) => (
            <p key={f.call_id}>
              <Badge tone="warning">{f.message}</Badge>{' '}
              <a href={'#projects/' + f.project_id + '/leads/' + f.lead_id}>
                Call #{f.call_id} · {new Date(f.scheduled_at).toLocaleString()}
              </a>
            </p>
          ))}
        </>
      )}
      {manager && (
        <details open={data?.saved === false}>
          <summary>Workspace calendar app</summary>
          <p>Register this return address in the app you use for IMT.</p>
          <code>{location.origin}/calendar/return</code>
          {data?.saved && (
            <p>
              Replacing or removing this app disconnects everyone and clears pending calendar
              updates. Existing events stay on their calendars.
            </p>
          )}
          <form
            className="form-stack"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget,
                body = json(Object.fromEntries(new FormData(form)));
              void run(async () => {
                await api(setup, { method: 'PUT', body });
                form.reset();
              }, 'Calendar app saved.');
            }}
          >
            <FormField label="Provider">
              <select
                key={data?.provider}
                name="provider"
                defaultValue={data?.provider ?? 'google'}
              >
                <option value="google">Google</option>
                <option value="microsoft">Microsoft</option>
              </select>
            </FormField>
            <FormField label="Client ID">
              <input required name="client_id" autoComplete="off" />
            </FormField>
            <FormField label="Client secret">
              <input required type="password" name="client_secret" autoComplete="new-password" />
            </FormField>
            <div className="integration-actions">
              <ActionWithTip id="settings.calendar_app_save">
                <button disabled={busy} className="button primary">
                  {data?.saved ? 'Replace app' : 'Save app'}
                </button>
              </ActionWithTip>
              {data?.saved && (
                <ActionWithTip id="settings.calendar_app_save">
                  <button
                    type="button"
                    className="button secondary"
                    disabled={busy}
                    onClick={() =>
                      void run(() => api(setup, { method: 'DELETE' }), 'Calendar app removed.')
                    }
                  >
                    Remove app
                  </button>
                </ActionWithTip>
              )}
            </div>
          </form>
        </details>
      )}
    </section>
  );
}
