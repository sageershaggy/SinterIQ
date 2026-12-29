import { useEffect, useState } from 'react';
import type { FlowPlan, FlowUsageReport, FlowUsageRow } from '../shared/flow-usage';
import { api, json } from './api';
import { ActionWithTip, Alert, ListLoadError, PageHelp, Spinner } from './ui';

const path = '/settings/flow-usage';

function Meter({
  title,
  used,
  limit,
  warning,
  detail,
  needsRate = false,
}: {
  title: string;
  used: number;
  limit: number | null;
  warning: boolean;
  detail: string;
  needsRate?: boolean;
}) {
  return (
    <div className={warning ? 'flow-meter warning' : 'flow-meter'}>
      <h3>{title}</h3>
      <strong>
        {used.toLocaleString()} /{' '}
        {needsRate ? 'Set the rate' : (limit?.toLocaleString() ?? 'Set the limit')}
      </strong>
      {limit !== null && (
        <>
          <span className="flow-meter-balance">
            {used.toLocaleString()} used · {Math.max(limit - used, 0).toLocaleString()} left
          </span>
          <progress aria-label={title} max={limit} value={Math.min(used, limit)} />
          {warning && (
            <b>{used >= limit ? 'Limit reached' : 'At least 80% used'} · Uploads stay available</b>
          )}
        </>
      )}
      <span>{detail}</span>
    </div>
  );
}

function Breakdown({
  title,
  heading,
  rows,
}: {
  title: string;
  heading: string;
  rows: FlowUsageRow[];
}) {
  return (
    <div>
      <h3>{title}</h3>
      {rows.length === 0 ? (
        <p className="muted">No uploads in this period.</p>
      ) : (
        <div className="table-scroll" tabIndex={0}>
          <table aria-label={title}>
            <thead>
              <tr>
                <th>{heading}</th>
                <th>Clips</th>
                <th>Flow credits</th>
                <th>Voice this period</th>
                <th>Voice today</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <th scope="row">{row.label}</th>
                  <td>{row.clips}</td>
                  <td>{row.credits ?? 'Set the rate'}</td>
                  <td>{row.voice_period}</td>
                  <td>{row.voice_today}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function FlowUsageDetails({
  report,
  busy,
  save,
}: {
  report: FlowUsageReport;
  busy: boolean;
  save: (plan: FlowPlan) => void;
}) {
  const { plan, totals, remaining } = report;
  const nextReset = new Date(report.next_voice_reset).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Dubai',
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <>
      <p className="muted">
        Estimated from kit uploads across all projects, including replacements. IMT can’t read your
        Google balances.
      </p>
      <div className="form-grid">
        <Meter
          title={totals.credits === null ? 'Flow clips this month' : 'Flow credits this month'}
          needsRate={totals.credits === null}
          used={totals.credits ?? totals.clips}
          limit={totals.credits === null ? null : plan.monthly_credits}
          warning={remaining.flow.warning}
          detail={`Renews ${report.renewal} at 00:00 Dubai time · ${report.days_left} ${report.days_left === 1 ? 'day' : 'days'} left`}
        />
        <Meter
          title="Voice requests today"
          used={totals.voice_today}
          limit={plan.daily_requests}
          warning={remaining.voice.warning}
          detail={`Next reset at ${nextReset} Dubai time (${plan.reset_time} Pacific)`}
        />
      </div>
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          const limit = (key: string) => (values.get(key) === '' ? null : Number(values.get(key)));
          save({
            monthly_credits: limit('monthly_credits'),
            s1_credits: limit('s1_credits'),
            s4_credits: limit('s4_credits'),
            renewal_day: Number(values.get('renewal_day')),
            daily_requests: limit('daily_requests'),
            reset_time: String(values.get('reset_time')),
          });
        }}
      >
        <h3>Plan limits</h3>
        <p className="muted">
          Leave unknown limits or rates blank. Enter both rates to see credits. Each rate applies to
          unpriced clips of that length and future uploads.
        </p>
        <div className="form-grid">
          <ActionWithTip id="flow.allowance" label="About monthly credits">
            <label>
              Monthly Flow credits
              <input
                type="number"
                name="monthly_credits"
                min="1"
                max="1000000000"
                placeholder="Set the limit"
                defaultValue={plan.monthly_credits ?? ''}
              />
            </label>
          </ActionWithTip>
          <ActionWithTip id="flow.renewal" label="About renewal day">
            <label>
              Renewal day of month (Dubai time)
              <input
                type="number"
                name="renewal_day"
                min="1"
                max="31"
                required
                defaultValue={plan.renewal_day}
              />
            </label>
          </ActionWithTip>
          {(['s1_credits', 's4_credits'] as const).map((key) => (
            <ActionWithTip key={key} id="flow.rate" label="About credits per clip">
              <label>
                Credits per {key === 's1_credits' ? '6-second clip (S1)' : '8-second clip (S4)'}
                <input
                  type="number"
                  name={key}
                  min="1"
                  max="1000000000"
                  placeholder="Set the rate"
                  defaultValue={plan[key] ?? ''}
                />
              </label>
            </ActionWithTip>
          ))}
          <ActionWithTip id="flow.daily" label="About daily voice requests">
            <label>
              AI Studio voice requests per day
              <input
                type="number"
                name="daily_requests"
                min="1"
                max="1000000000"
                placeholder="Set the limit"
                defaultValue={plan.daily_requests ?? ''}
              />
            </label>
          </ActionWithTip>
          <ActionWithTip id="flow.reset" label="About voice reset time">
            <label>
              Voice reset time (Pacific)
              <input type="time" name="reset_time" required defaultValue={plan.reset_time} />
            </label>
          </ActionWithTip>
        </div>
        <div>
          <ActionWithTip id="flow.save">
            <button className="button primary" type="submit" disabled={busy}>
              {busy ? 'Saving…' : 'Save limits'}
            </button>
          </ActionWithTip>
        </div>
      </form>
      <p className="muted">
        Flow period since {report.period_start} · Voice today counts requests since the daily reset.
      </p>
      <Breakdown title="By kit" heading="Project · Company" rows={report.kits} />
      <Breakdown title="By person" heading="Uploader" rows={report.people} />
    </>
  );
}

export function FlowUsage({ notify }: { notify: (message: string) => void }) {
  const [report, setReport] = useState<FlowUsageReport>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void api<FlowUsageReport>(path, { signal: controller.signal })
      .then(setReport)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [attempt]);
  async function save(plan: FlowPlan) {
    setBusy(true);
    setError('');
    try {
      setReport(await api<FlowUsageReport>(path, { method: 'PUT', body: json(plan) }));
      notify('Flow usage limits saved.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="panel flow-usage form-stack"
      id="settings-flow-usage"
      aria-label="Flow usage"
    >
      <h2>Flow usage</h2>
      <PageHelp id="settings:flow-usage" role="admin" compact />
      {error &&
        (report ? (
          <Alert>{error}</Alert>
        ) : (
          <ListLoadError what="Flow usage" error={error} onRetry={() => retry((n) => n + 1)} />
        ))}
      {!report && !error && <Spinner text="Loading Flow usage…" />}
      {report && <FlowUsageDetails report={report} busy={busy} save={save} />}
    </section>
  );
}
