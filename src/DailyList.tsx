import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarCheck } from 'lucide-react';
import {
  dailyListStatusLabels,
  dailyListStatuses,
  type DailyListData,
  type DailyListStatus,
} from '../shared/daily-list';
import { formatShortDay } from '../shared/sales';
import type { Project, User } from '../shared/types';
import { api, cancelRequest, endRequest, startRequest } from './api';
import { leadLink } from './navigation';
import {
  ActionWithTip,
  Badge,
  DataTable,
  EmptyState,
  InfoTip,
  ListLoadError,
  PageHeader,
  RefreshLine,
  Skeleton,
  TipButton,
} from './ui';
import './WorkspaceLists.css';

const tones: Record<DailyListStatus, 'neutral' | 'positive' | 'warning'> = {
  not_started: 'neutral',
  in_progress: 'positive',
  needs_repair: 'warning',
};

const statusTips: Record<DailyListStatus, string> = {
  not_started: 'Nobody has done anything on these companies since their hand-out day.',
  in_progress: 'Someone has worked on these companies since their hand-out day.',
  needs_repair: 'The latest company check no longer stands, or the website has moved.',
};

function dayLabel(day: string, data: Pick<DailyListData, 'today' | 'yesterday'>) {
  if (day === data.today) return 'Today';
  if (day === data.yesterday) return 'Yesterday';
  return formatShortDay(day);
}

/**
 * Daily list: what the daily share handed out on one day, and how far each company has got.
 * Read-only. A Manager can look at one person; everyone else sees only their own companies.
 */
export function DailyList({
  project,
  user,
  refresh,
}: {
  project: Project;
  /** The person whose view is shown (the viewed person in View as). */
  user: User;
  refresh?: number;
}) {
  const manager = user.role === 'admin';
  const [day, setDay] = useState<string | null>(null);
  const [person, setPerson] = useState('all');
  const [status, setStatus] = useState<DailyListStatus | null>(null);
  const [data, setData] = useState<DailyListData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const active = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    const controller = startRequest(active);
    setLoading(true);
    setError('');
    const params = new URLSearchParams();
    if (day) params.set('day', day);
    // In View as a Manager reads the viewed person's companies, as that person would.
    params.set('person', manager ? person : String(user.id));
    try {
      const next = await api<DailyListData>(
        `/projects/${project.id}/daily-list?${params.toString()}`,
        { signal: controller.signal },
      );
      if (active.current !== controller) return;
      setData(next);
    } catch (e) {
      if (!controller.signal.aborted && active.current === controller)
        setError((e as Error).message);
    } finally {
      if (endRequest(active, controller)) setLoading(false);
    }
  }, [project.id, day, person, manager, user.id]);

  useEffect(() => {
    void load();
    return () => cancelRequest(active);
  }, [load, refresh, retry]);

  const rows = data ? data.rows.filter((row) => !status || row.status === status) : [];
  const chosen = data?.day ?? null;

  return (
    <div className="crm-panel">
      <PageHeader
        icon={<CalendarCheck size={20} />}
        object={project.name}
        title="Daily list"
        helpId="daily-list"
        helpRole={user.role}
        meta={
          data && chosen
            ? `${dayLabel(chosen, data)} · ${data.rows.length} ${data.rows.length === 1 ? 'company' : 'companies'}`
            : undefined
        }
        actions={
          manager ? (
            <ActionWithTip id="daily_list.person">
              <select
                aria-label="Handed to"
                value={person}
                onChange={(e) => {
                  setPerson(e.target.value);
                  setStatus(null);
                }}
              >
                <option value="all">Everyone</option>
                {(data?.people ?? []).map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.name}
                  </option>
                ))}
              </select>
            </ActionWithTip>
          ) : undefined
        }
      />

      {data && data.days.length > 0 && (
        <div className="chip-row" role="group" aria-label="Day">
          {data.days.map((d) => (
            <TipButton
              key={d}
              type="button"
              className={'chip' + (d === chosen ? ' is-on' : '')}
              aria-pressed={d === chosen}
              tip={d}
              onClick={() => {
                setDay(d);
                setStatus(null);
              }}
            >
              {dayLabel(d, data)}
            </TipButton>
          ))}
          <InfoTip id="daily_list.day" />
        </div>
      )}

      {data && chosen && data.rows.length > 0 && (
        <div className="chip-row" role="group" aria-label="Status">
          {dailyListStatuses.map((s) => (
            <TipButton
              key={s}
              type="button"
              className={'chip' + (status === s ? ' is-on' : '')}
              aria-pressed={status === s}
              tip={statusTips[s]}
              onClick={() => setStatus(status === s ? null : s)}
            >
              {dailyListStatusLabels[s]} <strong>{data.counts[s]}</strong>
            </TipButton>
          ))}
          <InfoTip id="daily_list.status" />
        </div>
      )}

      {error && (
        <ListLoadError what="the daily list" error={error} onRetry={() => setRetry((n) => n + 1)} />
      )}
      <RefreshLine active={loading && !!data} />

      {!data ? (
        !error && <Skeleton text="Loading the daily list…" />
      ) : !chosen ? (
        <EmptyState icon={<CalendarCheck size={26} />} title="Nothing handed out yet">
          Companies appear here once the daily share gives them out.
        </EmptyState>
      ) : data.rows.length === 0 ? (
        <EmptyState icon={<CalendarCheck size={26} />} title="No companies on this day">
          Choose another day above.
        </EmptyState>
      ) : rows.length === 0 ? (
        <p className="muted">
          No companies with this status.{' '}
          <TipButton
            type="button"
            className="text-button"
            tip="Show every company handed out on this day."
            onClick={() => setStatus(null)}
          >
            Show all
          </TipButton>
        </p>
      ) : (
        <DataTable
          label="Daily list"
          className="workspace-list"
          head={
            <>
              <th>Company</th>
              <th>Country</th>
              <th>Score</th>
              <th>Handed to</th>
              <th>Status</th>
            </>
          }
        >
          {rows.map((row) => (
            <tr key={row.lead_id}>
              <td data-label="Company">
                <a href={leadLink(project.id, row.lead_id)}>{row.name}</a>
              </td>
              <td data-label="Country">{row.country || '–'}</td>
              <td data-label="Score">{row.score ?? '–'}</td>
              <td data-label="Handed to">{row.handed_to}</td>
              <td data-label="Status">
                <Badge tone={tones[row.status]}>{dailyListStatusLabels[row.status]}</Badge>
              </td>
            </tr>
          ))}
        </DataTable>
      )}
    </div>
  );
}
