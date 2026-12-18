import { useEffect } from 'react';
import { MessageSquare } from 'lucide-react';
import { api, json } from './api';
import { ActionWithTip, Alert, Badge, FormField, Spinner } from './ui';
import { useIntegration } from './CalendarSettings';

const account = '/account/slack',
  setup = '/settings/slack';
export function useSlackSettings(notify: (message: string) => void, readOnly: boolean) {
  const integration = useIntegration<{ saved: boolean; enabled: boolean }>(account, notify);
  useEffect(() => {
    if (!readOnly) void integration.run(async () => {});
  }, [readOnly]);
  return integration;
}

export function SlackSettings({
  manager,
  integration,
}: {
  manager: boolean;
  integration: ReturnType<typeof useSlackSettings>;
}) {
  const { data, busy, error, run } = integration;
  return (
    <section className="panel integration-panel">
      <div className="section-title">
        <h2>
          <MessageSquare size={19} />
          Slack
        </h2>
        {manager && data?.saved && <Badge tone="positive">Saved</Badge>}
      </div>
      {error && <Alert>{error}</Alert>}
      {busy && <Spinner text="Updating Slack settings" />}
      {data?.saved && (
        <>
          <label className="integration-check">
            <input
              type="checkbox"
              checked={data.enabled}
              disabled={busy}
              onChange={(e) => {
                const enabled = e.target.checked;
                void run(
                  () => api(account, { method: 'PUT', body: json({ enabled }) }),
                  'Slack preference saved.',
                );
              }}
            />
            Also send my alerts to Slack
          </label>
          <p>
            IMT uses your work email to find you in Slack. Direct messages contain only the alert
            title and a link.
          </p>
          <p>
            Type <code>/imt</code> followed by the exact company name in Slack. Only you can see the
            answer.
          </p>
        </>
      )}
      {manager && (
        <details open={data?.saved === false}>
          <summary>Workspace Slack app</summary>
          <p>
            Set the request address for <code>/imt</code> to{' '}
            <code>{location.origin}/slack/command</code>.
          </p>
          <p>
            Allow these bot permissions in Slack — <code>commands</code>, <code>users:read</code>,{' '}
            <code>users:read.email</code>, <code>im:write</code> and <code>chat:write</code>.
          </p>
          {data?.saved && (
            <p>Replacing or removing this app turns off Slack alerts for everyone.</p>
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
              }, 'Slack app saved.');
            }}
          >
            <FormField label="Bot token">
              <input required type="password" name="bot_token" autoComplete="new-password" />
            </FormField>
            <FormField label="Signing secret">
              <input required type="password" name="signing_secret" autoComplete="new-password" />
            </FormField>
            <div className="integration-actions">
              <ActionWithTip id="settings.slack_save">
                <button className="button primary" disabled={busy}>
                  {data?.saved ? 'Replace app' : 'Save app'}
                </button>
              </ActionWithTip>
              {data?.saved && (
                <ActionWithTip id="settings.slack_save">
                  <button
                    type="button"
                    disabled={busy}
                    className="button secondary"
                    onClick={() =>
                      void run(() => api(setup, { method: 'DELETE' }), 'Slack app removed.')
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
