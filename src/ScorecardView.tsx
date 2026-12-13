import { Fragment, useState } from 'react';
import { BarChart3, Check, ChevronDown, ChevronRight } from 'lucide-react';
import {
  formatScorecardRate,
  formatScorecardWeekStart,
  isBounceWarning,
  isFallbackRowKey,
  isTargetMet,
  type ScorecardBy,
  type ScorecardCounts,
  type ScorecardResponse,
  type ScorecardTargets,
  type ScorecardWeek,
} from '../shared/scorecard';

const BY_OPTIONS: ReadonlyArray<{ value: ScorecardBy; label: string }> = [
  { value: 'none', label: 'All' },
  { value: 'lane', label: 'By lane' },
  { value: 'brand', label: 'By brand' },
  { value: 'channel', label: 'By channel' },
];

export function scorecardQueryUrl(projectId: number, by: ScorecardBy, weeks = 6): string {
  return `/projects/${projectId}/scorecard?weeks=${weeks}&by=${by}`;
}

function MetricCell({
  value,
  target,
  isRate = false,
  lowerIsBetter = false,
}: {
  value: number | null;
  target: number;
  isRate?: boolean;
  lowerIsBetter?: boolean;
}) {
  if (isRate && value === null) {
    return <span className="scorecard-actual is-under">–</span>;
  }
  const text = isRate ? formatScorecardRate(value) : String(value ?? 0);
  if (lowerIsBetter && isBounceWarning(value, target)) {
    return <span className="scorecard-warn-chip">{text}</span>;
  }
  const met = isTargetMet(value, target, lowerIsBetter);
  return (
    <span className={'scorecard-actual ' + (met ? 'is-met' : 'is-under')}>
      {met && <Check size={13} aria-hidden="true" />}
      {text}
    </span>
  );
}

function SubRowCells({ row }: { row: ScorecardCounts }) {
  return (
    <>
      <td>{row.contacts}</td>
      <td>{formatScorecardRate(row.reply_rate)}</td>
      <td>{row.positive}</td>
      <td>{row.audits}</td>
      <td>{row.calls_booked}</td>
      <td>{row.proposals}</td>
      <td>{row.wins}</td>
      <td>{formatScorecardRate(row.bounce_rate)}</td>
    </>
  );
}

export function ScorecardStrip({
  week,
  targets,
  open,
  onToggle,
}: {
  week: ScorecardWeek | undefined;
  targets: ScorecardTargets;
  open: boolean;
  onToggle: () => void;
}) {
  const total = week?.total;
  return (
    <div className="scorecard-strip-bar">
      <section className="scorecard-strip" aria-label="Weekly scorecard summary">
        <div className="sc-cell">
          <span className="sc-cell-label">Contacts this week</span>
          <span className="sc-cell-value">{total?.contacts ?? 0}</span>
          <span className="sc-cell-sub">Target {targets.contacts}</span>
        </div>
        <div className="sc-cell">
          <span className="sc-cell-label">Positive replies</span>
          <span className="sc-cell-value">{total?.positive ?? 0}</span>
          <span className="sc-cell-sub">Target {targets.positive}</span>
        </div>
        <div className="sc-cell">
          <span className="sc-cell-label">Calls held</span>
          <span className="sc-cell-value">{total?.calls_held ?? 0}</span>
          <span className="sc-cell-sub">Target {targets.calls_booked}</span>
        </div>
        <div className="sc-cell">
          <span className="sc-cell-label">Proposals out</span>
          <span className="sc-cell-value">{total?.proposals ?? 0}</span>
          <span className="sc-cell-sub">Target {targets.proposals}</span>
        </div>
      </section>
      <div className="scorecard-strip-actions">
        <button
          type="button"
          className="button secondary"
          aria-expanded={open}
          onClick={onToggle}
        >
          <BarChart3 size={15} aria-hidden="true" />
          {open ? 'Hide scorecard' : 'Open scorecard'}
        </button>
      </div>
    </div>
  );
}

export function ScorecardTable({
  data,
  by,
  onChangeBy,
  isAdmin,
  onEditTargets,
  onClose,
  initialExpandedStarts = [],
}: {
  data: ScorecardResponse;
  by: ScorecardBy;
  onChangeBy: (next: ScorecardBy) => void;
  isAdmin: boolean;
  onEditTargets?: () => void;
  onClose?: () => void;
  initialExpandedStarts?: string[];
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(initialExpandedStarts.map((s) => [s, true])),
  );

  function toggleWeek(start: string) {
    setExpanded((prev) => ({ ...prev, [start]: !prev[start] }));
  }

  function handleByChange(next: ScorecardBy) {
    onChangeBy(next);
    if (next !== 'none' && data.weeks[0]) {
      setExpanded((prev) => ({ ...prev, [data.weeks[0].start]: true }));
    }
  }

  const { targets, weeks } = data;
  const canSplit = by !== 'none';

  return (
    <section className="panel scorecard-panel" aria-label="Monday review scorecard">
      <div className="scorecard-panel-head">
        <div>
          <h2>Monday review scorecard</h2>
          <p className="scorecard-panel-sub">
            Last {weeks.length} weeks against weekly targets ({data.tz})
          </p>
        </div>
        <div className="scorecard-panel-controls">
          <div className="scorecard-segmented" role="group" aria-label="Scorecard breakdown">
            {BY_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={by === opt.value}
                onClick={() => handleByChange(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {isAdmin && (
            <button
              type="button"
              className="button secondary"
              onClick={onEditTargets}
            >
              Edit targets
            </button>
          )}
          {onClose && (
            <button type="button" className="text-button" onClick={onClose}>
              Close
            </button>
          )}
        </div>
      </div>

      <div className="table-scroll">
        <table className="scorecard-table">
          <thead>
            <tr>
              <th>Week</th>
              <th>New contacts</th>
              <th>Reply rate</th>
              <th>Positive replies</th>
              <th>Audits sent</th>
              <th>Calls booked</th>
              <th>Proposals</th>
              <th>Wins</th>
              <th>Bounce rate</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map((week, idx) => {
              const isOpen = canSplit && Boolean(expanded[week.start]);
              const label = formatScorecardWeekStart(week.start, idx === 0);
              return (
                <Fragment key={week.start}>
                  <tr>
                    <td className="scorecard-week-cell">
                      {canSplit ? (
                        <button
                          type="button"
                          className="scorecard-week-toggle"
                          aria-expanded={isOpen}
                          onClick={() => toggleWeek(week.start)}
                        >
                          {isOpen ? (
                            <ChevronDown size={14} aria-hidden="true" />
                          ) : (
                            <ChevronRight size={14} aria-hidden="true" />
                          )}
                          <span>{label}</span>
                        </button>
                      ) : (
                        label
                      )}
                    </td>
                    <td>
                      <MetricCell value={week.total.contacts} target={targets.contacts} />
                    </td>
                    <td>
                      <MetricCell
                        value={week.total.reply_rate}
                        target={targets.reply_rate}
                        isRate
                      />
                    </td>
                    <td>
                      <MetricCell value={week.total.positive} target={targets.positive} />
                    </td>
                    <td>
                      <MetricCell value={week.total.audits} target={targets.audits} />
                    </td>
                    <td>
                      <MetricCell value={week.total.calls_booked} target={targets.calls_booked} />
                    </td>
                    <td>
                      <MetricCell value={week.total.proposals} target={targets.proposals} />
                    </td>
                    <td>
                      <MetricCell value={week.total.wins} target={targets.wins} />
                    </td>
                    <td>
                      <MetricCell
                        value={week.total.bounce_rate}
                        target={targets.bounce_rate}
                        isRate
                        lowerIsBetter
                      />
                    </td>
                  </tr>
                  {isOpen &&
                    week.rows.map((row) => (
                      <tr
                        key={week.start + ':' + row.key}
                        className={
                          'scorecard-subrow' + (isFallbackRowKey(row.key) ? ' is-muted' : '')
                        }
                      >
                        <td>{row.key}</td>
                        <SubRowCells row={row} />
                      </tr>
                    ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function ScorecardTodayLineView({
  projectId,
  week,
}: {
  projectId: number;
  week: ScorecardWeek;
}) {
  const { contacts, reply_rate, positive } = week.total;
  const replyText = formatScorecardRate(reply_rate);
  return (
    <div className="scorecard-today-line" aria-label="This week scorecard">
      <span>
        This week: {contacts} contacts, {replyText} replies, {positive} positive
      </span>
      <a
        className="scorecard-today-link"
        href={`#projects/${projectId}/leads?scorecard=open`}
      >
        Open scorecard
      </a>
    </div>
  );
}
