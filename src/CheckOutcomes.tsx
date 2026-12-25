import { useCallback, useEffect, useRef, useState } from 'react';
import { BarChart3 } from 'lucide-react';
import type {
  CheckOutcomeRate,
  CheckOutcomeRow,
  CheckOutcomesReport,
} from '../shared/check-outcomes';
import { pageHelp } from '../shared/page-help';
import { formatRevenueList } from '../shared/revenue';
import { api, cancelRequest, endRequest, startRequest } from './api';
import { ListLoadError, PageHeader, PageHelp, Spinner, TipButton } from './ui';
import './CheckOutcomes.css';

type BreakdownTab = 'score_band' | 'training_version' | 'service' | 'source' | 'month';

const TABS: ReadonlyArray<{ id: BreakdownTab; label: string }> = [
  { id: 'score_band', label: 'Score band' },
  { id: 'training_version', label: 'Training version' },
  { id: 'service', label: 'Service' },
  { id: 'source', label: 'Source' },
  { id: 'month', label: 'Month' },
];

function RateCell({ metric, denominator }: { metric: CheckOutcomeRate; denominator: number }) {
  if (denominator === 0 || metric.rate === null) {
    return <span className="co-muted">—</span>;
  }
  return (
    <span className="co-rate">
      <strong>{metric.rate}%</strong>{' '}
      <span className="co-count">
        ({metric.count}/{denominator})
      </span>
    </span>
  );
}

export function CheckOutcomes({ projectId }: { projectId: number }) {
  const [rawReport, setReport] = useState<CheckOutcomesReport | null>(null);
  const [loadedProject, setLoadedProject] = useState<number | null>(null);
  const report = loadedProject === projectId ? rawReport : null;
  const [tab, setTab] = useState<BreakdownTab>('score_band');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const activeReq = useRef<AbortController | null>(null);

  const loadReport = useCallback(async () => {
    const controller = startRequest(activeReq);
    setLoading(true);
    setError('');
    try {
      const res = await api<CheckOutcomesReport>(
        `/projects/${projectId}/reports/check-outcomes`,
        { signal: controller.signal },
      );
      if (activeReq.current !== controller) return;
      setReport(res);
      setLoadedProject(projectId);
    } catch (e) {
      if (!controller.signal.aborted && activeReq.current === controller)
        setError((e as Error).message);
    } finally {
      if (endRequest(activeReq, controller)) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadReport();
    return () => cancelRequest(activeReq);
  }, [loadReport]);

  function currentRows(): CheckOutcomeRow[] {
    if (!report) return [];
    switch (tab) {
      case 'score_band':
        return report.by_score_band;
      case 'training_version':
        return report.by_training_version;
      case 'service':
        return report.by_service;
      case 'source':
        return report.by_source;
      case 'month':
        return report.by_month;
    }
  }

  return (
    <section className="co-page">
      <PageHeader object="Manager report" title="Do our checks find good customers?"
        meta={'See which checks, scores, services and sources turn into replies, calls and won revenue. Companies younger than 30 days count as "too new".'}
        helpId="check-outcomes" helpRole="admin" />

      {error && (
        <ListLoadError
          what="check outcomes"
          error={error}
          onRetry={() => void loadReport()}
        />
      )}

      {loading && !report ? (
        <Spinner text="Loading check outcomes…" />
      ) : report ? (
        <>
          <div className="co-summary-band" aria-label="Overall check outcomes">
            <div className="co-stat">
              <span className="co-stat-label">Checked (30+ days)</span>
              <strong className="co-stat-value">{report.summary.checked}</strong>
              {report.summary.too_few_to_tell && (
                <span className="co-pill-warn">Too few to tell</span>
              )}
            </div>
            <div className="co-stat">
              <span className="co-stat-label">Too new (&lt; 30 days)</span>
              <strong className="co-stat-value">{report.summary.too_new}</strong>
            </div>
            <div className="co-stat">
              <span className="co-stat-label">Qualified by person</span>
              <strong className="co-stat-value">
                <RateCell
                  metric={report.summary.qualified_by_person}
                  denominator={report.summary.checked}
                />
              </strong>
            </div>
            <div className="co-stat">
              <span className="co-stat-label">Positive replies</span>
              <strong className="co-stat-value">
                <RateCell
                  metric={report.summary.positive_reply}
                  denominator={report.summary.checked}
                />
              </strong>
            </div>
            <div className="co-stat">
              <span className="co-stat-label">Won</span>
              <strong className="co-stat-value">
                <RateCell metric={report.summary.won} denominator={report.summary.checked} />
              </strong>
            </div>
            <div className="co-stat">
              <span className="co-stat-label">Revenue won</span>
              <strong className="co-stat-value">
                {formatRevenueList(report.summary.revenue_won)}
              </strong>
            </div>
          </div>

          <div className="co-tabs" role="tablist" aria-label="Breakdown by">
            {TABS.map((t) => (
              <TipButton
                key={t.id}
                type="button"
                role="tab"
                tip={pageHelp[`check-outcomes:${t.id}`].short}
                aria-selected={tab === t.id}
                className={`co-tab ${tab === t.id ? 'is-active' : ''}`}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </TipButton>
            ))}
          </div>

          <div className="co-panel">
            <PageHelp id={`check-outcomes:${tab}`} role="admin" compact />
            {currentRows().length === 0 ? (
              <p className="co-muted">No checked companies in this project yet.</p>
            ) : (
              <table className="co-table">
                <thead>
                  <tr>
                    <th>{TABS.find((t) => t.id === tab)?.label}</th>
                    <th>Checked</th>
                    <th>Too new</th>
                    <th>Qualified by person</th>
                    <th>Replied</th>
                    <th>Positive reply</th>
                    <th>Call booked</th>
                    <th>Won</th>
                    <th>Revenue won</th>
                  </tr>
                </thead>
                <tbody>
                  {currentRows().map((row) => (
                    <tr key={row.key}>
                      <td data-label="Group">
                        <div className="co-group-cell">
                          <strong>{row.label}</strong>
                          {row.too_few_to_tell && (
                            <span className="co-pill-warn">Too few to tell</span>
                          )}
                        </div>
                      </td>
                      <td data-label="Checked">{row.checked}</td>
                      <td data-label="Too new">{row.too_new}</td>
                      <td data-label="Qualified by person">
                        <RateCell metric={row.qualified_by_person} denominator={row.checked} />
                      </td>
                      <td data-label="Replied">
                        <RateCell metric={row.replied} denominator={row.checked} />
                      </td>
                      <td data-label="Positive reply">
                        <RateCell metric={row.positive_reply} denominator={row.checked} />
                      </td>
                      <td data-label="Call booked">
                        <RateCell metric={row.call_booked} denominator={row.checked} />
                      </td>
                      <td data-label="Won">
                        <RateCell metric={row.won} denominator={row.checked} />
                      </td>
                      <td data-label="Revenue won">{formatRevenueList(row.revenue_won)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      ) : null}
    </section>
  );
}
