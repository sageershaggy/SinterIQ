import { useEffect, useRef, useState } from 'react';
import { Activity, ArrowDownToLine } from 'lucide-react';
import { stageLabels, stages, type Stage } from '../shared/stages';
import {
  UTC_TIME_ZONE,
  calendarDayInTimeZone,
  emptyFacets,
  parseTimeZone,
  type ParsedTimeZone,
} from '../shared/lead-filters';
import {
  qualificationFiltersFor,
  totalCreated,
  type TeamActivityRow,
  type TeamQualificationBucket,
} from '../shared/team-activity';
import type { Project } from '../shared/types';
import { api, date } from './api';
import { leadsFilterLink } from './navigation';
import { Alert, Spinner } from './ui';
import './TeamActivity.css';

type RangePreset = 'today' | '7' | '30' | '90' | 'custom';

function browserTimeZone(): ParsedTimeZone {
  try {
    const name = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return parseTimeZone(name) ?? UTC_TIME_ZONE;
  } catch {
    return UTC_TIME_ZONE;
  }
}

function presetDates(days: 1 | 7 | 30 | 90, tz: ParsedTimeZone): { from: string; to: string } {
  const nowMs = Date.now();
  return {
    from: calendarDayInTimeZone(nowMs, tz, -(days - 1)),
    to: calendarDayInTimeZone(nowMs, tz, 0),
  };
}

function formatLastSeen(value: string | null): string {
  if (!value) return 'Never';
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return 'Never';
  const mins = Math.floor((Date.now() - ms) / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return mins + 'm ago';
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + 'h ago';
  return date(value);
}

const qualificationLabels: Array<{ key: TeamQualificationBucket; label: string }> = [
  { key: 'QUALIFIED', label: 'Qualified' },
  { key: 'NEEDS_REVIEW', label: 'Needs review' },
  { key: 'NOT_TARGET', label: 'Not a target' },
  { key: 'UNREVIEWED', label: 'Unreviewed' },
];

export function TeamActivity({ projects, query = '' }: { projects: Project[]; query?: string }) {
  const viewerTz = browserTimeZone();
  const initial = presetDates(30, viewerTz);
  const panelRef = useRef<HTMLElement | null>(null);
  const [preset, setPreset] = useState<RangePreset>('30');
  const [customFrom, setCustomFrom] = useState(initial.from);
  const [customTo, setCustomTo] = useState(initial.to);
  const [projectId, setProjectId] = useState('');
  const [highlightPersonId, setHighlightPersonId] = useState<number | null>(null);
  const [rows, setRows] = useState<TeamActivityRow[]>();
  const [error, setError] = useState('');

  useEffect(() => {
    if (!query) return;
    const params = new URLSearchParams(query.replace(/^\?/, ''));
    const activity = params.get('activity');
    const rawPerson = params.get('person') ?? '';
    const rawProject = params.get('project') ?? '';
    if (activity === 'today') {
      setPreset('today');
      if (/^[1-9]\d*$/.test(rawProject)) {
        setProjectId(rawProject);
      }
      if (/^[1-9]\d*$/.test(rawPerson)) {
        setHighlightPersonId(Number(rawPerson));
      } else {
        setHighlightPersonId(null);
      }
      requestAnimationFrame(() => {
        panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }, [query]);

  const range =
    preset === 'custom'
      ? { from: customFrom, to: customTo }
      : preset === 'today'
        ? presetDates(1, viewerTz)
        : presetDates(Number(preset) as 7 | 30 | 90, viewerTz);
  const invalidCustom =
    preset === 'custom' && Boolean(range.from && range.to && range.from > range.to);

  const queryParams = new URLSearchParams();
  if (range.from) queryParams.set('from', range.from);
  if (range.to) queryParams.set('to', range.to);
  if (projectId) queryParams.set('project_id', projectId);
  queryParams.set('tz', viewerTz.raw);
  const queryString = queryParams.toString();

  useEffect(() => {
    if (invalidCustom) {
      setError('The end date cannot be earlier than the start date.');
      return;
    }
    let active = true;
    setRows(undefined);
    setError('');
    void api<TeamActivityRow[]>('/admin/team-activity' + (queryString ? '?' + queryString : ''))
      .then((data) => {
        if (active) setRows(data);
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [queryString, invalidCustom]);

  // Lead-list drill-down links require a target project: use the selected project, or the only project.
  const targetProjectId = projectId
    ? Number(projectId)
    : projects.length === 1
      ? projects[0].id
      : null;

  const creatorHref = (accountId: number) =>
    targetProjectId === null
      ? null
      : leadsFilterLink(
          targetProjectId,
          {
            ...emptyFacets,
            creator: [String(accountId)],
            ...(range.from || range.to
              ? { added: 'CUSTOM' as const, added_from: range.from, added_to: range.to }
              : {}),
            tz: viewerTz.raw,
          },
          viewerTz.raw,
        );

  const ownedHref = (accountId: number) =>
    targetProjectId === null
      ? null
      : leadsFilterLink(
          targetProjectId,
          { ...emptyFacets, assignee: [String(accountId)], tz: viewerTz.raw },
          viewerTz.raw,
        );

  const statusHref = (accountId: number, stage: Stage) =>
    targetProjectId === null
      ? null
      : leadsFilterLink(
          targetProjectId,
          {
            ...emptyFacets,
            assignee: [String(accountId)],
            lead_status: [stage],
            tz: viewerTz.raw,
          },
          viewerTz.raw,
        );

  const qualificationHref = (accountId: number, bucket: TeamQualificationBucket) =>
    targetProjectId === null
      ? null
      : leadsFilterLink(
          targetProjectId,
          {
            ...emptyFacets,
            assignee: [String(accountId)],
            qualification: qualificationFiltersFor(bucket),
            tz: viewerTz.raw,
          },
          viewerTz.raw,
        );

  const renderCount = (count: number, href: string | null, label?: string) => {
    if (!href || count === 0) {
      return <span className={count === 0 ? 'muted' : undefined}>{count}</span>;
    }
    return (
      <a className="team-activity-link" href={href} title={label}>
        {count}
      </a>
    );
  };

  const csvHref = '/api/admin/team-activity.csv' + (queryString ? '?' + queryString : '');

  return (
    <section className="panel team-panel" ref={panelRef}>
      <div className="section-title">
        <h2>
          <Activity size={19} />
          Team activity
        </h2>
        <a
          className="button secondary"
          href={invalidCustom ? undefined : csvHref}
          download
          aria-disabled={invalidCustom || undefined}
          onClick={(e) => {
            if (invalidCustom) e.preventDefault();
          }}
        >
          <ArrowDownToLine size={14} />
          Export CSV
        </a>
      </div>
      <p className="muted">
        Created leads, captures, calls, sent emails, checks, hand-offs and stage changes reflect the
        chosen date range. Owned leads, stage and qualification show current ownership.
      </p>
      <div className="team-activity-controls">
        <label>
          Range
          <select
            value={preset}
            onChange={(e) => {
              const next = e.target.value as RangePreset;
              if (next === 'custom' && preset !== 'custom') {
                const current =
                  preset === 'today'
                    ? presetDates(1, viewerTz)
                    : presetDates(Number(preset) as 7 | 30 | 90, viewerTz);
                setCustomFrom(current.from);
                setCustomTo(current.to);
              }
              setPreset(next);
            }}
          >
            <option value="today">Today</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
            <option value="custom">Custom range</option>
          </select>
        </label>
        {preset === 'custom' && (
          <>
            <label>
              From
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
              />
            </label>
            <label>
              To
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
              />
            </label>
          </>
        )}
        <label>
          Project
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">All projects</option>
            {projects.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {targetProjectId === null && projects.length > 1 && (
        <p className="muted">Select a project to open filtered lead lists from the counts.</p>
      )}
      {error ? (
        <Alert>{error}</Alert>
      ) : !rows ? (
        <Spinner text="Loading team activity" />
      ) : rows.length === 0 ? (
        <p className="muted">No team accounts found.</p>
      ) : (
        <div className="table-scroll">
          <table className="team-table team-activity-table">
            <thead>
              <tr>
                <th scope="col">Member</th>
                <th scope="col">Created</th>
                <th scope="col">Captures</th>
                <th scope="col">Owned</th>
                <th scope="col">Stage</th>
                <th scope="col">Qualification</th>
                <th scope="col">Calls</th>
                <th scope="col">Emails sent</th>
                <th scope="col">Checked</th>
                <th scope="col">Given to Sales</th>
                <th scope="col">Stage changes</th>
                <th scope="col">Last active</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const createdTotal = totalCreated(row.created);
                const cHref = creatorHref(row.account_id);
                const oHref = ownedHref(row.account_id);
                const activeStatuses = stages.filter(
                  (stage) => (row.owned_by_status[stage] ?? 0) > 0,
                );
                return (
                  <tr
                    key={row.account_id}
                    className={
                      highlightPersonId === row.account_id ? 'team-activity-highlighted' : undefined
                    }
                  >
                    <th scope="row">
                      <strong>{row.name}</strong>
                    </th>
                    <td className="team-activity-num">
                      <div>
                        {renderCount(createdTotal, cHref, 'Open leads created by ' + row.name)}
                      </div>
                      <div className="team-activity-breakdown">
                        <span>
                          Manual {renderCount(row.created.manual, cHref)}
                        </span>
                        <span>
                          Import {renderCount(row.created.import, cHref)}
                        </span>
                        <span>
                          Extension {renderCount(row.created.extension, cHref)}
                        </span>
                        <span>
                          Discovery {renderCount(row.created.discovery, cHref)}
                        </span>
                        <span>
                          Inquiry {renderCount(row.created.inquiry, cHref)}
                        </span>
                      </div>
                    </td>
                    <td className="team-activity-num">
                      <div className="team-activity-breakdown">
                        <span>Saved {row.captures.saved}</span>
                        <span>Duplicate {row.captures.duplicate}</span>
                        <span>Refused {row.captures.refused}</span>
                      </div>
                    </td>
                    <td className="team-activity-num">
                      {renderCount(row.owned, oHref, 'Open leads owned by ' + row.name)}
                    </td>
                    <td>
                      {activeStatuses.length === 0 ? (
                        <span className="muted">None</span>
                      ) : (
                        <div className="team-activity-breakdown">
                          {activeStatuses.map((stage) => {
                            const count = row.owned_by_status[stage] ?? 0;
                            const href = statusHref(row.account_id, stage);
                            return (
                              <span className="team-activity-chip" key={stage}>
                                {stageLabels[stage]}{' '}
                                {href ? (
                                  <a href={href}>{count}</a>
                                ) : (
                                  <strong>{count}</strong>
                                )}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </td>
                    <td>
                      <div className="team-activity-breakdown">
                        {qualificationLabels.map(({ key, label }) => {
                          const count = row.qualification[key];
                          const href = qualificationHref(row.account_id, key);
                          return (
                            <span className="team-activity-chip" key={key}>
                              {label} {renderCount(count, href)}
                            </span>
                          );
                        })}
                      </div>
                    </td>
                    <td className="team-activity-num">{row.calls}</td>
                    <td className="team-activity-num">{row.emails_sent}</td>
                    <td className="team-activity-num">{row.checked}</td>
                    <td className="team-activity-num">{row.given_to_sales}</td>
                    <td className="team-activity-num">{row.status_changes}</td>
                    <td
                      title={
                        row.last_seen_at ? new Date(row.last_seen_at).toLocaleString() : undefined
                      }
                    >
                      {formatLastSeen(row.last_seen_at)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
