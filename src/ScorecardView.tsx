import { Fragment, useState } from 'react';
import { BarChart3, Check, ChevronDown, ChevronRight, X } from 'lucide-react';
import {
  UTC_TIME_ZONE,
  calendarDayInTimeZone,
  parseTimeZone,
} from '../shared/lead-filters';
import {
  formatLostWithoutValue,
  formatRevenueList,
  formatRevenueMoney,
  previousCalendarDay,
  type Money,
  type RevenueDealsResponse,
  type ScorecardMonthRevenue,
} from '../shared/revenue';
import { formatShortDay, type DealOutcome } from '../shared/sales';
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
import { leadLink } from './navigation';

export interface RevenueDrawerRequest {
  title: string;
  from: string;
  to: string;
  outcome: DealOutcome;
}

const BY_OPTIONS: ReadonlyArray<{ value: ScorecardBy; label: string }> = [
  { value: 'none', label: 'All' },
  { value: 'lane', label: 'By lane' },
  { value: 'brand', label: 'By brand' },
  { value: 'channel', label: 'By channel' },
];

export function scorecardQueryUrl(projectId: number, by: ScorecardBy, weeks = 6): string {
  return `/projects/${projectId}/scorecard?weeks=${weeks}&by=${by}`;
}

function formatClosedDayInZone(iso: string, tzName: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const tz = parseTimeZone(tzName) ?? UTC_TIME_ZONE;
  return formatShortDay(calendarDayInTimeZone(ms, tz, 0));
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

function SubRowCells({ row, showRevenue }: { row: ScorecardCounts; showRevenue: boolean }) {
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
      {showRevenue && (
        <>
          <td>–</td>
          <td>–</td>
        </>
      )}
    </>
  );
}

function RevenueCell({
  items,
  unvalued = 0,
  isLost = false,
  onClick,
}: {
  items: readonly Money[];
  unvalued?: number;
  isLost?: boolean;
  onClick?: () => void;
}) {
  if (items.length === 0 && unvalued <= 0) {
    return <span className="scorecard-actual is-under">–</span>;
  }
  const primary = items[0];
  const extras = items.slice(1);
  const unvaluedText = unvalued > 0 ? formatLostWithoutValue(unvalued) : '';

  const content = (
    <>
      <span className="scorecard-rev-primary">
        {primary ? formatRevenueMoney(primary) : '–'}
      </span>
      {extras.map((item) => (
        <span key={item.currency} className="scorecard-rev-extra">
          + {formatRevenueMoney(item)}
        </span>
      ))}
      {unvaluedText && <span className="scorecard-rev-unvalued">{unvaluedText}</span>}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        className={'scorecard-rev-btn' + (isLost ? ' is-lost' : '')}
        onClick={onClick}
      >
        {content}
      </button>
    );
  }
  return <div className={'scorecard-rev-stack' + (isLost ? ' is-lost' : '')}>{content}</div>;
}

export function ScorecardStrip({
  week,
  targets,
  month,
  recurringNow,
  showRevenue = false,
  open,
  onToggle,
  onOpenDeals,
}: {
  week: ScorecardWeek | undefined;
  targets: ScorecardTargets;
  month?: ScorecardMonthRevenue;
  recurringNow?: Money[];
  showRevenue?: boolean;
  open: boolean;
  onToggle: () => void;
  onOpenDeals?: (req: RevenueDrawerRequest) => void;
}) {
  const total = week?.total;
  const hasRevenue = Boolean(showRevenue && month);
  const addedPrimary = month?.revenue_added[0];
  const addedExtras = month ? month.revenue_added.slice(1) : [];
  const lostCount = month?.lost_without_value ?? 0;
  const lostClickable = Boolean(
    month && onOpenDeals && (month.revenue_lost.length > 0 || lostCount > 0),
  );
  const addedClickable = Boolean(month && onOpenDeals && month.revenue_added.length > 0);

  return (
    <div className="scorecard-strip-bar">
      <section
        className={'scorecard-strip' + (hasRevenue ? ' has-revenue' : '')}
        aria-label="Weekly scorecard summary"
      >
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
        {hasRevenue && month && (
          <div className="sc-cell sc-cell-dark">
            <span className="sc-cell-label">Monthly revenue added</span>
            {addedClickable ? (
              <button
                type="button"
                className="sc-cell-rev-btn"
                onClick={() =>
                  onOpenDeals!({
                    title: 'Monthly revenue added',
                    from: month.start,
                    to: month.end,
                    outcome: 'WON',
                  })
                }
              >
                <span className="sc-cell-value">
                  {addedPrimary ? formatRevenueMoney(addedPrimary) : '–'}
                </span>
                {addedExtras.map((item) => (
                  <span key={item.currency} className="sc-cell-extra">
                    + {formatRevenueMoney(item)}
                  </span>
                ))}
              </button>
            ) : (
              <>
                <span className="sc-cell-value">
                  {addedPrimary ? formatRevenueMoney(addedPrimary) : '–'}
                </span>
                {addedExtras.map((item) => (
                  <span key={item.currency} className="sc-cell-extra">
                    + {formatRevenueMoney(item)}
                  </span>
                ))}
              </>
            )}
            {lostClickable ? (
              <button
                type="button"
                className="sc-cell-sub-btn"
                onClick={() =>
                  onOpenDeals!({
                    title: 'Lost this month',
                    from: month.start,
                    to: month.end,
                    outcome: 'LOST',
                  })
                }
              >
                Lost this month: {formatRevenueList(month.revenue_lost)}
              </button>
            ) : (
              <span className="sc-cell-sub">
                Lost this month: {formatRevenueList(month.revenue_lost)}
              </span>
            )}
            {lostCount > 0 && (
              <span className="sc-cell-sub sc-cell-sub-note">
                {formatLostWithoutValue(lostCount)}
              </span>
            )}
            <span className="sc-cell-sub">
              Recurring now: {formatRevenueList(recurringNow ?? [])}
            </span>
          </div>
        )}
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
  showRevenue = false,
  onOpenDeals,
  onEditTargets,
  onClose,
  initialExpandedStarts = [],
}: {
  data: ScorecardResponse;
  by: ScorecardBy;
  onChangeBy: (next: ScorecardBy) => void;
  isAdmin: boolean;
  showRevenue?: boolean;
  onOpenDeals?: (req: RevenueDrawerRequest) => void;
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
  const hasRevenue = Boolean(showRevenue && data.month !== undefined);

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
              {hasRevenue && (
                <>
                  <th>Revenue added</th>
                  <th>Revenue lost</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {weeks.map((week, idx) => {
              const isOpen = canSplit && Boolean(expanded[week.start]);
              const label = formatScorecardWeekStart(week.start, idx === 0);
              const shortWeekLabel = formatScorecardWeekStart(week.start, false);
              const inclusiveEnd = previousCalendarDay(week.end);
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
                    {hasRevenue && (
                      <>
                        <td className="scorecard-rev-cell">
                          <RevenueCell
                            items={week.revenue_added ?? []}
                            onClick={
                              onOpenDeals
                                ? () =>
                                    onOpenDeals({
                                      title: `Revenue added · ${shortWeekLabel}`,
                                      from: week.start,
                                      to: inclusiveEnd,
                                      outcome: 'WON',
                                    })
                                : undefined
                            }
                          />
                        </td>
                        <td className="scorecard-rev-cell">
                          <RevenueCell
                            items={week.revenue_lost ?? []}
                            unvalued={week.lost_without_value ?? 0}
                            isLost
                            onClick={
                              onOpenDeals
                                ? () =>
                                    onOpenDeals({
                                      title: `Revenue lost · ${shortWeekLabel}`,
                                      from: week.start,
                                      to: inclusiveEnd,
                                      outcome: 'LOST',
                                    })
                                : undefined
                            }
                          />
                        </td>
                      </>
                    )}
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
                        <SubRowCells row={row} showRevenue={hasRevenue} />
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

export function RevenueDealsDrawerView({
  projectId,
  title,
  from,
  to,
  tz,
  loading,
  error,
  data,
  onClose,
}: {
  projectId: number;
  title: string;
  from: string;
  to: string;
  tz: string;
  loading: boolean;
  error: string;
  data: RevenueDealsResponse | null;
  onClose: () => void;
}) {
  return (
    <div className="revenue-drawer-backdrop" onClick={onClose}>
      <aside
        className="revenue-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="revenue-drawer-head">
          <div>
            <h3>{title}</h3>
            <p className="revenue-drawer-range">
              {formatShortDay(from)} – {formatShortDay(to)} ({tz})
            </p>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Close deals drawer"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="revenue-drawer-body">
          {error && (
            <div className="alert" role="alert">
              <span>{error}</span>
            </div>
          )}
          {loading ? (
            <p className="muted">Loading deals…</p>
          ) : data ? (
            <>
              <div className="revenue-drawer-totals">
                <span className="revenue-drawer-totals-label">Total</span>
                <span className="revenue-drawer-totals-value">
                  {data.totals.length > 0 ? formatRevenueList(data.totals) : 'No value recorded'}
                </span>
              </div>
              {data.deals.length === 200 && (
                <p className="muted">Showing up to 200 deals. The total includes all matching deals.</p>
              )}
              {data.deals.length === 0 ? (
                <p className="muted">No deals in this period.</p>
              ) : (
                <table className="revenue-deals-table">
                  <thead>
                    <tr>
                      <th>Company</th>
                      <th>Plan</th>
                      <th>Monthly value</th>
                      <th>Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.deals.map((deal) => (
                      <tr key={deal.lead_id}>
                        <td>
                          <a
                            className="revenue-deal-link"
                            href={leadLink(projectId, deal.lead_id, 'overview')}
                            onClick={onClose}
                          >
                            {deal.name}
                          </a>
                          {deal.archived && <span className="revenue-archived-tag">Archived</span>}
                        </td>
                        <td>
                          <div>{deal.plan || '–'}</div>
                          {deal.lost_reason && (
                            <div className="revenue-deal-sub">{deal.lost_reason}</div>
                          )}
                        </td>
                        <td className="revenue-deal-num">
                          {deal.monthly_value !== null ? (
                            formatRevenueMoney({
                              currency: deal.currency,
                              amount: deal.monthly_value,
                            })
                          ) : (
                            <span className="muted">No value recorded</span>
                          )}
                          {deal.setup_fee !== null && deal.setup_fee > 0 && (
                            <div className="revenue-deal-sub">
                              Setup{' '}
                              {formatRevenueMoney({
                                currency: deal.currency,
                                amount: deal.setup_fee,
                              })}
                            </div>
                          )}
                        </td>
                        <td className="revenue-deal-date">
                          {formatClosedDayInZone(deal.closed_at, tz)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          ) : null}
        </div>
      </aside>
    </div>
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
