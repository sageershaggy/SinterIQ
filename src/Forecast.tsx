import { useState, useEffect } from 'react';
import { allowedStageMoves, type Stage } from '../shared/stages';
import type { Role } from '../shared/roles';
import type { Money } from '../shared/revenue';
import { emptyFacets } from '../shared/lead-filters';
import { leadsFilterLink } from './navigation';
import { api } from './api';
import { DataTable, Alert, Badge } from './ui';
export function boardMoves(lead: Parameters<typeof allowedStageMoves>[0], from: Stage, role: Role) {
  if (from === 'NOT_A_FIT' && role !== 'admin') return [];
  return allowedStageMoves(lead, from, role).filter((s) => s !== from);
}
export function BoardDeal({
  expected_value,
  expected_currency,
  expected_close_date,
  today,
  stalled,
}: {
  expected_value?: number | null;
  expected_currency?: string | null;
  expected_close_date?: string | null;
  today: string;
  stalled?: boolean;
}) {
  return (
    <div className="crm-line board-deal">
      {expected_value != null && (
        <strong>
          {expected_currency} {expected_value.toLocaleString()}/mo
        </strong>
      )}
      {expected_close_date && (
        <time
          className={expected_close_date < today ? 'past-due' : ''}
          dateTime={expected_close_date}
        >
          Close {expected_close_date}
        </time>
      )}
      {stalled && <Badge tone="warning">Stalled</Badge>}
    </div>
  );
}
type Month = {
  month: string;
  targets: Money[];
  weighted: Money[];
  unweighted: Money[];
  won: Money[];
  no_confidence: Money[];
  no_date?: Money[];
  no_date_count?: number;
};
const fields = ['targets', 'won', 'unweighted', 'weighted', 'no_confidence'] as const;
export function ForecastTable({ months }: { months: Month[] }) {
  return (
    <>
      <DataTable
        label="Monthly recurring revenue"
        head={
          <>
            <th>Month</th>
            <th>Currency</th>
            <th>Target</th>
            <th>Won</th>
            <th>Expected</th>
            <th>Weighted</th>
            <th>No confidence</th>
          </>
        }
      >
        {months.flatMap((m) => {
          const currencies = [...new Set(fields.flatMap((f) => m[f].map((v) => v.currency)))];
          return (currencies.length ? currencies : ['—']).map((code) => (
            <tr key={m.month + code}>
              <td>{m.month}</td>
              <td data-label="Currency">{code}</td>
              {fields.map((f, i) => (
                <td
                  key={f}
                  data-label={['Target', 'Won', 'Expected', 'Weighted', 'No confidence'][i]}
                >
                  {m[f].find((v) => v.currency === code)?.amount.toLocaleString() ??
                    (f === 'targets' ? '—' : '0')}
                </td>
              ))}
            </tr>
          ));
        })}
      </DataTable>
      <p className="muted">
        Each open deal counts separately. Likely 70% · Possible 40% · Long shot 10%. Deals without
        confidence count only toward the unweighted amount.
      </p>
      {!!months[0]?.no_date_count && (
        <p>
          No date · {months[0].no_date_count} deals outside the forecast ·{' '}
          {months[0].no_date?.map((v) => v.currency + ' ' + v.amount.toLocaleString()).join(' · ')}
        </p>
      )}
    </>
  );
}
type Summary = {
  months: Month[];
  moved: Record<string, number>;
  monday: string;
  today: string;
  tz: string;
};
export function PipelineSummary({
  projectId,
  refresh,
  help,
}: {
  projectId: number;
  refresh: number;
  help?: React.ReactNode;
}) {
  const [summary, setSummary] = useState<Summary>(),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    api<Summary>('/projects/' + projectId + '/pipeline-summary')
      .then((data) => {
        if (live) {
          setSummary(data);
          setError('');
        }
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [projectId, refresh]);
  if (error)
    return (
      <>
        <Alert>{error}</Alert>
        {help}
      </>
    );
  if (!summary) return help ?? null;
  return (
    <section className="crm-panel">
      <div className="crm-line">
        <strong>What moved since Monday</strong>
        {(
          [
            ['offers', 'New offers', 'PROPOSAL'],
            ['pushed', 'Close dates pushed', null],
          ] as const
        ).map(([key, title, status]) => (
          <a
            key={key}
            className="text-button"
            href={leadsFilterLink(projectId, {
              ...emptyFacets,
              entered_from: summary.monday,
              entered_to: summary.today,
              tz: summary.tz,
              ...(status ? { lead_status: [status] } : { pushed: ['yes'] }),
            })}
          >
            {title} · {summary.moved[key]}
          </a>
        ))}
        <span>Deals won · {summary.moved.won}</span>
        <span>Deals lost · {summary.moved.lost}</span>
        {help}
      </div>
      <details>
        <summary>Forecast · Monthly revenue for this month and next</summary>
        <ForecastTable months={summary.months} />
      </details>
    </section>
  );
}
