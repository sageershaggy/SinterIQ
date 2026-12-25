import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  weekdayLabels,
  type BestSendTimeCell,
  type EmailMetrics,
  type EmailPerformanceReport,
} from '../shared/email-reports';
import { stepChannelLabels, type FunnelStepChannel } from '../shared/funnels';
import { api, cancelRequest, endRequest, startRequest } from './api';
import { ActionWithTip, Badge, DataTable, EmptyState, ListLoadError, PageHelp, Spinner } from './ui';
import './C4EmailTools.css';

function fmtPct(rate: number | null): string {
  if (rate === null) return '—';
  return `${Math.round(rate * 1000) / 10}%`;
}

function fmtHour(h: number): string {
  return `${String(h).padStart(2, '0')}:00`;
}

function MetricHeads() {
  return (
    <>
      <th>Sent</th>
      <th>Human replies</th>
      <th>Positive</th>
      <th>Calls booked</th>
      <th>Hand-offs</th>
      <th>Bounces</th>
      <th>Unsubscribes</th>
      <th>Clicks</th>
      <th>Opens (approx.)</th>
    </>
  );
}

/** Opens and clicks name their own total: only emails sent with counting on can show them. */
function counted(count: number, total: number, rate: number | null) {
  return total ? `${count} of ${total} (${fmtPct(rate)})` : '—';
}

function MetricCells({ row }: { row: EmailMetrics }) {
  return (
    <>
      <td data-label="Sent">{row.sent}</td>
      <td data-label="Human replies">
        {row.human_replies} ({fmtPct(row.reply_rate)})
      </td>
      <td data-label="Positive">
        {row.positive_replies} ({fmtPct(row.positive_rate)})
      </td>
      <td data-label="Calls booked">{row.calls_booked}</td>
      <td data-label="Hand-offs">{row.handoffs}</td>
      <td data-label="Bounces">
        {row.bounces} ({fmtPct(row.bounce_rate)})
      </td>
      <td data-label="Unsubscribes">
        {row.unsubscribes} ({fmtPct(row.unsubscribe_rate)})
      </td>
      <td data-label="Clicks">{counted(row.clicks, row.tracked_clicks, row.click_rate)}</td>
      <td data-label="Opens (approx.)" className="muted">
        {counted(row.opens, row.tracked_opens, row.open_rate)}
      </td>
    </>
  );
}

export function EmailReports({ projectId }: { projectId: number }) {
  const [rawReport, setReport] = useState<EmailPerformanceReport | null>(null);
  const [loadedProject, setLoadedProject] = useState<number | null>(null);
  const report = loadedProject === projectId ? rawReport : null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const activeReq = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    const controller = startRequest(activeReq);
    setLoading(true);
    setError('');
    try {
      const data = await api<EmailPerformanceReport>(
        `/projects/${projectId}/reports/email-performance`,
        { signal: controller.signal },
      );
      if (activeReq.current !== controller) return;
      setReport(data);
      setLoadedProject(projectId);
      setError('');
    } catch (e) {
      if (!controller.signal.aborted && activeReq.current === controller)
        setError((e as Error).message);
    } finally {
      if (endRequest(activeReq, controller)) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
    return () => cancelRequest(activeReq);
  }, [load]);

  const cellLookup = useMemo(() => {
    const map = new Map<string, BestSendTimeCell>();
    for (const c of report?.best_send_times ?? []) {
      map.set(`${c.weekday}:${c.hour}`, c);
    }
    return map;
  }, [report]);

  const activeHours = useMemo(() => {
    const set = new Set<number>();
    for (const c of report?.best_send_times ?? []) set.add(c.hour);
    if (!set.size) return [8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
    return [...set].sort((a, b) => a - b);
  }, [report]);

  return (
    <div className="c4-section">
      <PageHelp id="funnels:reports" compact />
      <div className="c4-toolbar">
        <p className="c4-note-secondary">{report?.opens_note ?? ''}</p>
        <ActionWithTip id="sequences.reports_refresh">
          <button
            type="button"
            className="button secondary small"
            disabled={loading}
            onClick={() => void load()}
          >
            <RefreshCw size={13} /> Refresh
          </button>
        </ActionWithTip>
      </div>

      {error && (
        <ListLoadError
          what="email performance"
          error={error}
          onRetry={() => void load()}
        />
      )}

      {loading && !report ? (
        <Spinner text="Calculating email performance…" />
      ) : report ? (
        <>

      {report.overall.sent > 0 && (
        <section className="panel" aria-label="All emails">
          <h3 style={{ marginTop: 0 }}>All emails</h3>
          <DataTable label="All email performance" head={<MetricHeads />}>
            <tr>
              <MetricCells row={report.overall} />
            </tr>
          </DataTable>
        </section>
      )}

      <section className="panel" aria-label="Results by template revision">
        <h3 style={{ marginTop: 0 }}>Results by template revision</h3>
        {report.by_template_revision.length === 0 ? (
          <EmptyState title="No template sends recorded yet">
            Send emails using approved templates from the composer to compare revisions here.
          </EmptyState>
        ) : (
          <DataTable
            label="Template revision performance"
            head={
              <>
                <th>Template</th>
                <th>Rev</th>
                <MetricHeads />
              </>
            }
          >
            {report.by_template_revision.map((row) => (
              <tr key={`${row.template_id}-${row.template_revision}`}>
                <td data-label="Template">
                  <strong>{row.template_name}</strong>
                </td>
                <td data-label="Rev">v{row.template_revision}</td>
                <MetricCells row={row} />
              </tr>
            ))}
          </DataTable>
        )}
      </section>

      <section className="panel" aria-label="Results by sequence step">
        <h3 style={{ marginTop: 0 }}>Results by sequence step</h3>
        {report.by_sequence_step.length === 0 ? (
          <EmptyState title="No sequences yet">
            Sequence step metrics appear once sequences are created and emails go out.
          </EmptyState>
        ) : (
          <DataTable
            label="Sequence step performance"
            head={
              <>
                <th>Sequence</th>
                <th>Step</th>
                <MetricHeads />
              </>
            }
          >
            {report.by_sequence_step.map((row) => (
              <tr key={`${row.funnel_id}-${row.step}`}>
                <td data-label="Sequence">
                  <strong>{row.funnel_name}</strong>
                </td>
                <td data-label="Step">
                  Step {row.step_number} ·{' '}
                  {stepChannelLabels[row.channel as FunnelStepChannel] ?? row.channel}
                  <div className="muted" style={{ fontSize: 11 }}>
                    {row.label}
                  </div>
                </td>
                <MetricCells row={row} />
              </tr>
            ))}
          </DataTable>
        )}
      </section>

      <section className="panel" aria-label="Best send times">
        <h3 style={{ marginTop: 0 }}>Best send times (recipient time zone)</h3>
        <p className="c4-note-secondary" style={{ marginBottom: 10 }}>
          Reply rate by weekday and hour in the estimated local time zone for each recipient’s
          country. Only slots with at least {report.min_sample} sends show a rate; smaller slots are
          marked “too few”.
        </p>

        {report.top_send_times.length > 0 && (
          <div className="c4-top-slots" style={{ marginBottom: 12 }}>
            {report.top_send_times.map((slot) => (
              <div className="c4-slot-chip" key={`${slot.weekday}-${slot.hour}`}>
                <strong>
                  {slot.weekday_label} {fmtHour(slot.hour)}
                </strong>
                <Badge tone="positive">{fmtPct(slot.reply_rate)}</Badge>
                <span className="muted">({slot.sent} sent)</span>
              </div>
            ))}
          </div>
        )}

        {report.best_send_times.length === 0 ? (
          <EmptyState title="No outreach sends yet">
            Send at least {report.min_sample} outreach emails in a weekday/hour slot to see
            reply-rate comparisons.
          </EmptyState>
        ) : (
          <div className="c4-heatmap-wrap">
            <table className="c4-heatmap" aria-label="Reply rate by weekday and hour">
              <thead>
                <tr>
                  <th>Day</th>
                  {activeHours.map((h) => (
                    <th key={h}>{fmtHour(h)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[1, 2, 3, 4, 5, 6, 7].map((day) => (
                  <tr key={day}>
                    <th>{weekdayLabels[day]}</th>
                    {activeHours.map((hour) => {
                      const cell = cellLookup.get(`${day}:${hour}`);
                      if (!cell) return <td key={hour}>—</td>;
                      if (cell.too_few) {
                        return (
                          <td
                            key={hour}
                            className="c4-cell-too-few"
                            title={`${cell.sent} sent (minimum ${report.min_sample} required)`}
                          >
                            too few
                          </td>
                        );
                      }
                      const pct = cell.reply_rate ?? 0;
                      const cls =
                        pct >= 0.15 ? 'c4-cell-good' : pct >= 0.05 ? 'c4-cell-mid' : 'c4-cell-low';
                      return (
                        <td
                          key={hour}
                          className={cls}
                          title={`${cell.replies}/${cell.sent} human replies (${fmtPct(cell.reply_rate)})`}
                        >
                          {fmtPct(cell.reply_rate)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
        </>
      ) : null}
    </div>
  );
}
