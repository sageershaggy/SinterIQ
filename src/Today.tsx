import { AuditWeek } from './Audits';
import { ScorecardTodayLine } from './Scorecard';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { CalendarDays, Plus } from 'lucide-react';
import type { Brand } from '../shared/brands';
import {
  UTC_TIME_ZONE,
  emptyFacets,
  parseTimeZone,
  type ParsedTimeZone,
} from '../shared/lead-filters';
import {
  formatMoney,
  formatShortDay,
  formatSlotInZone,
  overdueLabel,
  waitLabel,
  type DealOutcome,
  type SalesLeadRow,
} from '../shared/sales';
import { stageLabels, type Stage } from '../shared/stages';
import type {
  BdaToday,
  ManagerToday,
  SalesToday,
  TodayData,
  TodayNoPersonRow,
  TodayTaskRow,
} from '../shared/today';
import type { Lead, Project, User } from '../shared/types';

import { api, discardSeenOnError, date, json } from './api';
import { AssignDialog } from './AssignDialog';
import { lastSeen, projectScope, rememberSeen, withoutChannels } from './lastSeen';
import { GiveToSalesDialog } from './GiveToSales';
import { InquiryDialog } from './InquiryDialog';
import { LeadDiscovery } from './LeadDiscovery';
import { analysisChanged } from './analysisActivity';
import { ImportModal } from './LeadImport';
import { leadLink, leadsFilterLink } from './navigation';
import {
  CallResultDialog,
  DealDialog,
  LaterDialog,
  ScheduleCallDialog,
  scheduleCallTip,
  type SalesDialogTarget,
} from './SalesDialogs';
import { getActionHelp } from '../shared/action-help';
import {
  StepList,
  StepItem,
  TipLink,
  ActionWithTip,
  Alert,
  Avatar,
  DataTable,
  ListLoadError,
  Menu,
  MenuItem,
  PageHeader,
  RefreshLine,
  Skeleton,
  Spinner,
} from './ui';
import { TodayWhatChanged } from './TodayWhatChanged';
import { NextAction } from './assistant/NextAction';
import { useViewAs } from './ViewAs';
import { FestiveSlot } from './festive/Festive';
import './AssignDialog.css';
import './BrandPanel.css';
import './SalesLeads.css';
import './Today.css';
import './WorkspaceLists.css';

const STRIP_STAGES: readonly Stage[] = [
  'NEW',
  'ASSIGNED',
  'QUALIFIED',
  'CONTACTED',
  'REPLIED',
  'AUDIT_SENT',
  'CALL_BOOKED',
  'PROPOSAL',
  'WON',
  'LOST',
  'LATER',
  'NOT_A_FIT',
];

const viaLabels: Record<NonNullable<Lead['created_via']>, string> = {
  import: 'Uploaded list',
  extension: 'Chrome capture',
  discovery: 'Discovery',
  manual: 'Added by hand',
  campaign: 'Campaign form',
  inquiry: 'Inquiry',
};

function browserTimeZone(): ParsedTimeZone {
  try {
    const name = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return parseTimeZone(name) ?? UTC_TIME_ZONE;
  } catch {
    return UTC_TIME_ZONE;
  }
}

function formatHeaderDate(tz: ParsedTimeZone): string {
  const now = new Date();
  try {
    const timeZone = tz.kind === 'iana' ? tz.zone : 'UTC';
    const parts = new Intl.DateTimeFormat('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone,
    }).formatToParts(now);
    const weekday = parts.find((p) => p.type === 'weekday')?.value ?? '';
    const day = parts.find((p) => p.type === 'day')?.value ?? '';
    const month = parts.find((p) => p.type === 'month')?.value ?? '';
    if (weekday && day && month) return `${weekday} ${day} ${month}`;
  } catch {
    // Fall back below.
  }
  return now.toDateString();
}

function greetingForNow(tz: ParsedTimeZone): string {
  const now = new Date();
  let hour = now.getHours();
  if (tz.kind === 'iana') {
    try {
      const h = Number(
        new Intl.DateTimeFormat('en-GB', {
          hour: '2-digit',
          hourCycle: 'h23',
          timeZone: tz.zone,
        }).format(now),
      );
      if (Number.isFinite(h)) hour = h % 24;
    } catch {
      // Keep local hour.
    }
  }
  if (hour >= 17) return 'Good evening';
  if (hour >= 12) return 'Good afternoon';
  return 'Good morning';
}

function sourceLine(
  row: Pick<TodayNoPersonRow, 'created_via' | 'industry' | 'city' | 'country'>,
): string {
  const parts: string[] = [];
  if (row.created_via && row.created_via in viaLabels) {
    parts.push(viaLabels[row.created_via]);
  }
  if (row.industry) parts.push(row.industry);
  else if (row.city || row.country) {
    parts.push([row.city, row.country].filter(Boolean).join(', '));
  }
  return parts.join(' · ') || 'New company';
}

function DayCell({
  label,
  value,
  sub,
  href,
}: {
  label: string;
  value: number;
  sub: string;
  href?: string;
}) {
  return (
    <div className="today-day-cell">
      <span className="today-day-label">{label}</span>
      <span className="today-day-value" data-zero={value === 0}>
        {value}
      </span>
      {href ? (
        <a className="today-day-sub" href={href}>
          {sub}
        </a>
      ) : (
        <span className="today-day-sub">{sub}</span>
      )}
    </div>
  );
}

function InterestedBand({
  today,
  month,
  target,
}: {
  today: number;
  month: number;
  target: number;
}) {
  return (
    <section className="today-hero-band" aria-label="Interested companies today">
      <div className="today-hero-left">
        <div className="today-hero-title">Interested companies today</div>
        <p className="today-hero-def">Companies handed to Sales. Daily target of {target}.</p>
      </div>
      <div className="today-hero-tally">
        <span className="today-hero-number" data-zero={today === 0}>
          {today}
        </span>
        <span className="today-hero-sub">
          of {target} · {month} this month
        </span>
      </div>
    </section>
  );
}

function NumLink({ value, href }: { value: number; href?: string | null }) {
  if (!href || value === 0) {
    return <span className={value === 0 ? 'muted' : undefined}>{value}</span>;
  }
  return <a href={href}>{value}</a>;
}

type SalesDialogState =
  | { kind: 'schedule'; row: SalesLeadRow }
  | { kind: 'result'; row: SalesLeadRow; callId: number }
  | { kind: 'deal'; row: SalesLeadRow; outcome?: DealOutcome }
  | { kind: 'later'; row: SalesLeadRow }
  | null;

function rowToTarget(row: SalesLeadRow): SalesDialogTarget {
  return {
    leadId: row.lead_id,
    companyName: row.name,
    contactName: row.contact_name,
    contactRole: row.contact_role,
    contactPhone: row.contact_phone,
    ownerId: row.owner?.id ?? null,
    openCallId: row.open_call?.id ?? null,
    opportunity_updated_at: row.opportunity_updated_at,
    deal: row.deal,
    lostReason: row.lost_reason,
  };
}

export default function Today({
  project,
  user,
  refresh,
  onChange: reload,
  notify,
}: {
  project: Project;
  user: User;
  refresh: number;
  onChange: () => void;
  notify: (message: string) => void;
}) {
  const { viewAs, readOnly, readOnlyTip } = useViewAs();
  const viewerTz = useMemo(() => browserTimeZone(), []);
  const personParam = viewAs ? `&person=${viewAs.id}` : '';
  const url = `/projects/${project.id}/today?tz=${encodeURIComponent(viewerTz.raw)}${personParam}`;
  const todayScope = projectScope(project, 'today') + `${user.id}:${viewAs?.id ?? ''}:${url}`;
  const [data, setData] = useState<TodayData | null>(null);
  const [loadedScope, setLoadedScope] = useState(todayScope);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const stale = loading || !!loadError || loadedScope !== todayScope;
  const view = stale ? lastSeen<TodayData>(todayScope) : data;
  const rowsLocked = readOnly || stale;
  const [retryKey, setRetryKey] = useState(0);
  const [error, setError] = useState('');

  // Manager "Add companies" menu & modals.

  const [importing, setImporting] = useState(false);
  const [inquiring, setInquiring] = useState(false);
  const [discovering, setDiscovering] = useState(false);

  // Manager "Assign" dialog.
  const [assigning, setAssigning] = useState<{ ids: number[]; leadName?: string } | null>(null);

  // BDA "Give to Sales" dialog.
  const [handoffLead, setHandoffLead] = useState<Lead | null>(null);
  const [loadingHandoffId, setLoadingHandoffId] = useState<number | null>(null);

  // Sales dialogs & take state.
  const [brands, setBrands] = useState<Brand[]>([]);
  const [salesDialog, setSalesDialog] = useState<SalesDialogState>(null);
  const [busyKey, setBusyKey] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    api<TodayData>(url)
      .then((res) => {
        if (!cancelled) {
          rememberSeen(todayScope, res.kind === 'sales' ? {
            ...res,
            new_leads: res.new_leads.map(withoutChannels),
            calls_today: res.calls_today.map(withoutChannels),
            to_schedule: res.to_schedule.map(withoutChannels),
            offers_waiting: res.offers_waiting.map(withoutChannels),
          } : res);
          setData(res);
          setLoadedScope(todayScope);
          setLoadError('');
        }
      })
      .catch((e) => {
        if (cancelled) return;
        if (discardSeenOnError(todayScope, e)) {
          setData(null);
          setSalesDialog(null);
          setHandoffLead(null);
        }
        setLoadError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [todayScope, url, refresh, retryKey]);

  useEffect(() => {
    if (view?.kind !== 'sales') return;
    let cancelled = false;
    api<Brand[]>('/brands')
      .then((list) => {
        if (!cancelled) setBrands(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [view?.kind]);

  async function openGiveToSales(row: TodayTaskRow) {
    setLoadingHandoffId(row.lead_id);
    setError('');
    try {
      const lead = await api<Lead>(`/projects/${project.id}/leads/${row.lead_id}`);
      setHandoffLead(lead);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingHandoffId(null);
    }
  }

  async function takeSalesLead(row: SalesLeadRow) {
    setBusyKey('take-' + row.lead_id);
    setError('');
    try {
      await api(`/projects/${project.id}/leads/${row.lead_id}/sales/take`, {
        method: 'POST',
        body: json({}),
      });
      notify(`You have ${row.name}. Next: schedule the call.`);
      reload();
    } catch (e) {
      setError((e as Error).message);
      reload();
    } finally {
      setBusyKey('');
    }
  }

  const root = '#projects/' + project.id + '/';
  const unassigned = view?.unassigned_count ?? 0;
  const companyCount = unassigned === 1 ? '1 company' : unassigned + ' companies';
  const counts = [
    ...(user.role !== 'sales'
      ? [
          {
            label: 'Reply waiting',
            title: 'Reply to waiting messages',
            reason: 'Someone has written back and is waiting for a response.',
            page: 'Inbox',
            value: view?.replies_waiting ?? project.inbox_waiting_count,
            href: root + 'inbox',
          },
        ]
      : []),
    {
      label: 'Calls due today',
      title: 'Make today’s calls',
      reason: 'You have calls due today or overdue.',
      page: 'Calls',
      value:
        view?.kind === 'sales'
          ? view.calls_due_today_count
          : view?.kind === 'bda'
            ? view.calls_due
            : project.calls_due_count,
      href: root + 'calls',
    },
    {
      label: 'Tasks due today',
      title: 'Review your tasks',
      reason: 'You have tasks due today or overdue.',
      page: 'My tasks',
      value: view?.due_tasks?.total,
      href: root + 'tasks',
    },
    {
      label: 'Without an owner',
      title: user.role === 'sales' ? 'Review unassigned companies' : 'Give ' + companyCount + ' an owner',
      reason: companyCount + (unassigned === 1
        ? ' has nobody looking after it.'
        : ' have nobody looking after them.'),
      page: 'Companies',
      value: view?.unassigned_count,
      href: leadsFilterLink(project.id, { ...emptyFacets, assignee: ['none'] }, viewerTz.raw),
    },
  ];
  const pending = counts.find((item) => item.value);
  const headerDate = formatHeaderDate(viewerTz);
  const greeting = `${greetingForNow(viewerTz)}, ${view?.person.name ?? user.name}`;

  return (
    <div className="today-page">
      <PageHeader
        icon={<CalendarDays size={20} />}
        object={project.name}
        title={greeting}
        helpId="today"
        helpRole={user.role}
        meta={
          <>
            {headerDate}
            <FestiveSlot place="today" name={view?.person.name ?? user.name} />
          </>
        }
        actions={
          <>
            {view?.kind === 'manager' && (
              <Menu
                tip="companies.add_menu"
                label="Add companies"
                disabled={readOnly}
                title={readOnly ? readOnlyTip : undefined}
                trigger={
                  <>
                    <Plus size={16} /> Add companies
                  </>
                }
              >
                <MenuItem tip="today.add_upload">
                  <button type="button" onClick={() => setImporting(true)}>
                    <strong>Upload a database</strong>
                    <small>A list with email and phone</small>
                  </button>
                </MenuItem>
                <MenuItem tip="today.add_inquiry">
                  <button type="button" onClick={() => setInquiring(true)}>
                    <strong>Add an inquiry</strong>
                    <small>Phone call, email or by hand</small>
                  </button>
                </MenuItem>
                <MenuItem tip="today.add_one">
                  <a href={`#projects/${project.id}/leads`}>
                    <strong>Add one company</strong>
                    <small>Open Lead research to enter one</small>
                  </a>
                </MenuItem>
                <MenuItem tip="today.add_discover">
                  <button type="button" onClick={() => setDiscovering(true)}>
                    <strong>Find online</strong>
                    <small>Search by country and industry</small>
                  </button>
                </MenuItem>
              </Menu>
            )}
            {view?.kind === 'sales' && (
              <ActionWithTip id="today.sales_all">
                <a className="button secondary" href={`#projects/${project.id}/sales`}>
                  All Sales leads
                </a>
              </ActionWithTip>
            )}
          </>
        }
      />

      <RefreshLine active={!!view && loading} />
      {!project.archived_at && (
        <NextAction
          projectId={project.id}
          record={{ type: 'page', view: 'today' }}
          refreshKey={refresh}
          todayLayout={{
            counts: (
              <StepList>
                {counts.map((item) => (
                  <StepItem key={item.label} state={item === pending ? 'current' : undefined}>
                    <TipLink href={item.href} tip={getActionHelp('today.queue')}>
                      {item.label}
                      <span data-zero={!item.value}>
                        {item.value !== undefined ? item.value : view ? 0 : '–'}
                      </span>
                    </TipLink>
                  </StepItem>
                ))}
              </StepList>
            ),
            pendingTitle: pending?.title,
            pendingReason: pending?.reason,
            emptyAction: (
              <ActionWithTip id="today.queue">
                <a
                  className="button primary"
                  href={pending?.href ?? root + (user.role === 'sales' ? 'sales' : 'leads')}
                >
                  {pending
                    ? 'Open ' + pending.page
                    : user.role === 'sales'
                      ? 'Open Sales leads'
                      : 'Open Companies'}
                </a>
              </ActionWithTip>
            ),
            due: view?.due_tasks?.rows.length
              ? view.due_tasks.rows.map((task) => (
                  <div className="nba-row" key={task.id}>
                    <div className="nba-text">
                      <strong>{task.title}</strong>
                      <p>{[task.lead_name, date(task.due_at)].filter(Boolean).join(' · ')}</p>
                    </div>
                    <TipLink
                      className="button secondary small"
                      href={root + 'tasks'}
                      tip={getActionHelp('today.task')}
                      aria-label={'Open task ' + task.title}
                    >
                      Open
                    </TipLink>
                  </div>
                ))
              : null,
            week: <ScorecardTodayLine projectId={project.id} refresh={refresh} />,
          }}
        />
      )}
      {project.archived_at && <ScorecardTodayLine projectId={project.id} refresh={refresh} />}
      {error && <Alert>{error}</Alert>}
      {loadError && (
        <ListLoadError
          what="today"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setRetryKey((n) => n + 1);
          }}
        />
      )}

      {loading && !view ? (
        <Skeleton text="Loading today…" />
      ) : view?.kind === 'manager' ? (
        <ManagerView
          project={project}
          data={view}
          tz={viewerTz.raw}
          rowsLocked={rowsLocked}
          onAssign={(ids, leadName) => setAssigning({ ids, leadName })}
        />
      ) : view?.kind === 'bda' ? (
        <BdaView
          project={project}
          data={view}
          tz={viewerTz.raw}
          viewAsId={viewAs?.id ?? null}
          readOnly={rowsLocked}
          readOnlyTip={readOnly ? readOnlyTip : ''}
          loadingHandoffId={loadingHandoffId}
          onGiveToSales={(row) => void openGiveToSales(row)}
        />
      ) : view?.kind === 'sales' ? (
        <SalesView
          project={project}
          user={user}
          data={view}
          viewAsId={viewAs?.id ?? null}
          readOnly={rowsLocked}
          readOnlyTip={readOnly ? readOnlyTip : ''}
          busyKey={busyKey}
          onTake={(row) => void takeSalesLead(row)}
          onDialog={setSalesDialog}
        />
      ) : null}

      <div className="today-week">
        <AuditWeek />
      </div>
      {view && <TodayWhatChanged projectId={project.id} kind={view.kind} refreshKey={refresh} />}

      {assigning && (
        <AssignDialog
          projectId={project.id}
          leadIds={assigning.ids}
          leadName={assigning.leadName}
          onClose={() => setAssigning(null)}
          onAssigned={(toast) => {
            setAssigning(null);
            notify(toast);
            reload();
          }}
        />
      )}

      {handoffLead && (
        <GiveToSalesDialog
          projectId={project.id}
          lead={handoffLead}
          origin={null}
          onClose={() => setHandoffLead(null)}
          onGiven={(_handoff, toast) => {
            setHandoffLead(null);
            notify(toast);
            reload();
          }}
        />
      )}

      {importing && (
        <ImportModal
          projectId={project.id}
          isAdmin={user.role === 'admin'}
          onClose={() => setImporting(false)}
          onImported={(message) => {
            notify(message);
            reload();
          }}
        />
      )}

      {inquiring && (
        <InquiryDialog
          projectId={project.id}
          user={user}
          onClose={() => setInquiring(false)}
          onSaved={(lead) => {
            setInquiring(false);
            notify(lead.name + ' added');
            reload();
          }}
        />
      )}

      {discovering && (
        <LeadDiscovery
          project={project}
          onClose={() => setDiscovering(false)}
          onImported={(message, startedJob) => {
            if (startedJob) analysisChanged();
            notify(message);
            reload();
          }}
        />
      )}

      {view?.kind === 'sales' && salesDialog && (
        <SalesTodayDialogs
          projectId={project.id}
          archived={Boolean(project.archived_at)}
          readOnly={readOnly}
          user={user}
          data={view}
          brands={brands}
          dialog={salesDialog}
          onClose={() => setSalesDialog(null)}
          onSaved={(toast) => {
            setSalesDialog(null);
            notify(toast);
            reload();
          }}
        />
      )}
    </div>
  );
}

function ManagerView({
  project,
  data,
  tz,
  rowsLocked,
  onAssign,
}: {
  project: Project;
  data: ManagerToday;
  tz: string;
  rowsLocked: boolean;
  onAssign: (ids: number[], leadName?: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const activityHref = (accountId: number) =>
    `#settings?activity=today&person=${accountId}&project=${project.id}`;

  const stageLink = (stage: Stage) =>
    leadsFilterLink(project.id, { ...emptyFacets, lead_status: [stage] }, tz);

  return (
    <>
      <section className="panel today-flow-strip" aria-label="Companies at each stage">
        {STRIP_STAGES.map((stage) => (
          <a
            key={stage}
            href={stageLink(stage)}
            className={
              'today-strip-btn' +
              (stage === 'NEW' && data.no_person.total > 0 ? ' is-needs-you' : '') +
              (data.strip[stage] ? '' : ' is-zero')
            }
          >
            <b>{data.strip[stage] ?? 0}</b>
            <span>{stageLabels[stage]}</span>
          </a>
        ))}
      </section>

      <InterestedBand
        today={data.interested_today}
        month={data.interested_month}
        target={data.interested_target}
      />

      <div className="today-stack">
        <section className="panel" aria-labelledby="today-no-person-heading">
          <div className="today-panel-head">
            <h2 id="today-no-person-heading">No person yet</h2>
            {data.no_person.rows.length > 0 && (
              <ActionWithTip id="today.assign_all">
                <button
                  type="button"
                  className="button primary small"
                  disabled={rowsLocked}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => onAssign(data.no_person.rows.map((r) => r.lead_id))}
                >
                  {data.no_person.rows.length < data.no_person.total
                    ? 'Assign first'
                    : 'Assign all'}{' '}
                  {data.no_person.rows.length}
                </button>
              </ActionWithTip>
            )}
          </div>
          {data.no_person.rows.length === 0 ? (
            <p className="today-empty-line">Every company has a person.</p>
          ) : (
            <ul className="no-person-list">
              {data.no_person.rows.map((row) => (
                <li key={row.lead_id} className="no-person-row">
                  <div className="no-person-info">
                    <a
                      className="no-person-link"
                      href={leadLink(project.id, row.lead_id, 'profile')}
                    >
                      {row.name}
                    </a>
                    <span className="no-person-source">{sourceLine(row)}</span>
                  </div>
                  <ActionWithTip id="today.assign_one">
                    <button
                      type="button"
                      className="button small secondary"
                      disabled={rowsLocked}
                      title={readOnly ? readOnlyTip : undefined}
                      onClick={() => onAssign([row.lead_id], row.name)}
                    >
                      Assign
                    </button>
                  </ActionWithTip>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel" aria-labelledby="today-bda-heading">
          <div className="today-panel-head">
            <h2 id="today-bda-heading">Business development today</h2>
          </div>
          {data.bda.length === 0 ? (
            <p className="today-empty-line">No business development members in this project.</p>
          ) : (
            <DataTable
              label="Business development today"
              className="workspace-list today-team-table"
              head={
                <>
                  <th scope="col">Person</th>
                  <th scope="col">Emails</th>
                  <th scope="col">Calls</th>
                  <th scope="col">Checked</th>
                  <th scope="col">To check</th>
                  <th scope="col">Given to Sales</th>
                </>
              }
            >
              {data.bda.map((row) => {
                const personLink = activityHref(row.account_id);
                const toCheckLink = leadsFilterLink(
                  project.id,
                  {
                    ...emptyFacets,
                    assignee: [String(row.account_id)],
                    lead_status: ['ASSIGNED'],
                  },
                  tz,
                );
                const checkedLink = leadsFilterLink(
                  project.id,
                  {
                    ...emptyFacets,
                    assignee: [String(row.account_id)],
                    lead_status: ['QUALIFIED', 'NOT_A_FIT'],
                  },
                  tz,
                );
                const givenLink = leadsFilterLink(
                  project.id,
                  {
                    ...emptyFacets,
                    assignee: [String(row.account_id)],
                    lead_status: [
                      'REPLIED',
                      'AUDIT_SENT',
                      'CALL_BOOKED',
                      'PROPOSAL',
                      'WON',
                      'LOST',
                      'LATER',
                    ],
                  },
                  tz,
                );
                return (
                  <tr key={row.account_id}>
                    <th scope="row">
                      <a className="today-person-link" href={personLink}>
                        <Avatar name={row.name} />
                        <span>{row.name}</span>
                      </a>
                    </th>
                    <td data-label="Emails" className="today-num">
                      <NumLink value={row.emails} href={personLink} />
                    </td>
                    <td data-label="Calls" className="today-num">
                      <NumLink value={row.calls} href={`#projects/${project.id}/calls`} />
                    </td>
                    <td data-label="Checked" className="today-num">
                      <NumLink value={row.checked} href={checkedLink} />
                    </td>
                    <td data-label="To check" className="today-num">
                      <NumLink value={row.to_check} href={toCheckLink} />
                    </td>
                    <td data-label="Given to Sales" className="today-num">
                      <NumLink value={row.given_to_sales} href={givenLink} />
                    </td>
                  </tr>
                );
              })}
            </DataTable>
          )}
        </section>

        <section className="panel" aria-labelledby="today-sales-heading">
          <div className="today-panel-head">
            <h2 id="today-sales-heading">Sales today</h2>
            <a className="today-panel-link" href={`#projects/${project.id}/sales?tab=new`}>
              {data.sales_waiting} {data.sales_waiting === 1 ? 'lead' : 'leads'} waiting
            </a>
          </div>
          {data.sales.length === 0 ? (
            <p className="today-empty-line">No Sales members in this project.</p>
          ) : (
            <DataTable
              label="Sales today"
              className="workspace-list today-team-table"
              head={
                <>
                  <th scope="col">Person</th>
                  <th scope="col">Calls made</th>
                  <th scope="col">To schedule</th>
                  <th scope="col">Booked</th>
                  <th scope="col">Offers</th>
                  <th scope="col" title="This month">
                    Won
                  </th>
                </>
              }
            >
              {data.sales.map((row) => {
                const personLink = activityHref(row.account_id);
                return (
                  <tr key={row.account_id}>
                    <th scope="row">
                      <a className="today-person-link" href={personLink}>
                        <Avatar name={row.name} />
                        <span>{row.name}</span>
                      </a>
                    </th>
                    <td data-label="Calls made" className="today-num">
                      <NumLink value={row.calls_made} href={`#projects/${project.id}/calls`} />
                    </td>
                    <td data-label="To schedule" className="today-num">
                      <NumLink
                        value={row.to_schedule}
                        href={`#projects/${project.id}/sales?tab=schedule&who=${row.account_id}`}
                      />
                    </td>
                    <td data-label="Booked" className="today-num">
                      <NumLink
                        value={row.booked}
                        href={`#projects/${project.id}/sales?tab=call&who=${row.account_id}`}
                      />
                    </td>
                    <td data-label="Offers" className="today-num">
                      <NumLink
                        value={row.offers}
                        href={`#projects/${project.id}/sales?tab=offer&who=${row.account_id}`}
                      />
                    </td>
                    <td data-label="Won" className="today-num">
                      <NumLink
                        value={row.won}
                        href={`#projects/${project.id}/sales?tab=closed&who=${row.account_id}`}
                      />
                    </td>
                  </tr>
                );
              })}
            </DataTable>
          )}
        </section>
      </div>
    </>
  );
}

function BdaView({
  project,
  data,
  tz,
  viewAsId,
  readOnly,
  readOnlyTip,
  loadingHandoffId,
  onGiveToSales,
}: {
  project: Project;
  data: BdaToday;
  tz: string;
  viewAsId: number | null;
  readOnly: boolean;
  readOnlyTip: string;
  loadingHandoffId: number | null;
  onGiveToSales: (row: TodayTaskRow) => void;
}) {
  const meAssignee = viewAsId !== null ? String(viewAsId) : 'me';
  const waitingHref = leadsFilterLink(
    project.id,
    { ...emptyFacets, assignee: [meAssignee], lead_status: ['ASSIGNED'] },
    tz,
  );
  const readyHref = leadsFilterLink(
    project.id,
    { ...emptyFacets, assignee: [meAssignee], lead_status: ['QUALIFIED'] },
    tz,
  );

  return (
    <>
      <section className="today-day-grid" aria-label="My day">
        <DayCell label="Emails today" value={data.emails_today} sub="Sent today" />
        <DayCell
          label="Calls today"
          value={data.calls_today}
          sub={`${data.calls_due} more due`}
          href={`#projects/${project.id}/calls`}
        />
        <DayCell
          label="Companies checked"
          value={data.checked_today}
          sub={`${data.waiting_check} waiting for a check`}
          href={waitingHref}
        />
        <DayCell
          label="Ready for first email"
          value={data.ready_first_email}
          sub="Qualified, not contacted"
          href={readyHref}
        />
      </section>

      <InterestedBand
        today={data.interested_today}
        month={data.interested_month}
        target={data.interested_target}
      />

      <section className="panel" aria-labelledby="today-my-tasks-heading">
        <div className="today-panel-head">
          <h2 id="today-my-tasks-heading">My tasks</h2>
        </div>

        {data.tasks.give_to_sales.rows.length > 0 && (
          <div className="today-task-group">
            <div className="today-task-group-head">
              <span className="today-task-group-title">Interested: give to Sales</span>
              <span className="today-count-chip">{data.tasks.give_to_sales.total}</span>
            </div>
            <div className="today-task-list">
              {data.tasks.give_to_sales.rows.map((row) => (
                <div className="today-task-row" key={row.lead_id}>
                  <div className="today-task-main">
                    <div className="today-task-top">
                      <span className="today-chip is-interested">Interested</span>
                      <a
                        className="today-company-link"
                        href={leadLink(project.id, row.lead_id, 'profile')}
                      >
                        {row.name}
                      </a>
                    </div>
                    <span className="today-task-sub">
                      {stageLabels[row.stage]}
                      {row.industry ? ' · ' + row.industry : ''}
                    </span>
                  </div>
                  <ActionWithTip id="company.give_to_sales">
                    <button
                      type="button"
                      className="button secondary small"
                      disabled={readOnly || loadingHandoffId === row.lead_id}
                      title={readOnly ? readOnlyTip : undefined}
                      onClick={() => onGiveToSales(row)}
                    >
                      {loadingHandoffId === row.lead_id ? (
                        <Spinner text="Opening…" />
                      ) : (
                        'Give to Sales'
                      )}
                    </button>
                  </ActionWithTip>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="today-task-group">
          <div className="today-task-group-head">
            <span className="today-task-group-title">Check these companies</span>
            <span className="today-count-chip">{data.tasks.check.total}</span>
          </div>
          {data.tasks.check.rows.length === 0 ? (
            <p className="today-empty-line">Nothing to check.</p>
          ) : (
            <div className="today-task-list">
              {data.tasks.check.rows.map((row) => {
                const sub =
                  row.has_check && row.score !== null
                    ? `Score ${row.score}. Qualify, mark as not a fit, or request research.`
                    : [row.industry, row.city || row.country].filter(Boolean).join(', ') ||
                      'Waiting for a check';
                return (
                  <div className="today-task-row" key={row.lead_id}>
                    <div className="today-task-main">
                      <div className="today-task-top">
                        {row.created_via && row.created_via in viaLabels && (
                          <span className="today-chip">{viaLabels[row.created_via]}</span>
                        )}
                        <a
                          className="today-company-link"
                          href={leadLink(project.id, row.lead_id, 'profile')}
                        >
                          {row.name}
                        </a>
                      </div>
                      <span className="today-task-sub">{sub}</span>
                    </div>
                    <ActionWithTip id="today.check_company">
                      <a
                        className="button secondary small"
                        href={leadLink(project.id, row.lead_id, 'profile')}
                      >
                        {row.next_action_label}
                      </a>
                    </ActionWithTip>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="today-task-group">
          <div className="today-task-group-head">
            <span className="today-task-group-title">Ready for first email</span>
            <span className="today-count-chip">{data.tasks.ready.total}</span>
          </div>
          {data.tasks.ready.rows.length === 0 ? (
            <p className="today-empty-line">Nobody is ready. Check a company first.</p>
          ) : (
            <div className="today-task-list">
              {data.tasks.ready.rows.map((row) => (
                <div className="today-task-row" key={row.lead_id}>
                  <div className="today-task-main">
                    <div className="today-task-top">
                      {row.brand && (
                        <span
                          className="brand-chip"
                          style={{ '--brand-colour': row.brand.colour } as CSSProperties}
                        >
                          <span className="brand-chip-dot" aria-hidden="true" />
                          {row.brand.name}
                        </span>
                      )}
                      <a
                        className="today-company-link"
                        href={leadLink(project.id, row.lead_id, 'profile')}
                      >
                        {row.name}
                      </a>
                    </div>
                    <span className="today-task-sub">
                      {[
                        row.score !== null ? `Score ${row.score}` : '',
                        row.industry,
                        row.city || row.country,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Qualified, not contacted'}
                    </span>
                  </div>
                  <ActionWithTip id="company.email">
                    <a
                      className="button secondary small"
                      href={leadLink(project.id, row.lead_id, 'outreach', false, 'email')}
                    >
                      {row.next_action_label}
                    </a>
                  </ActionWithTip>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </>
  );
}

export function SalesView({
  project,
  user,
  data,
  viewAsId,
  readOnly,
  readOnlyTip,
  busyKey,
  onTake,
  onDialog,
}: {
  project: Project;
  user: User;
  data: SalesToday;
  viewAsId: number | null;
  readOnly: boolean;
  readOnlyTip: string;
  busyKey: string;
  onTake: (row: SalesLeadRow) => void;
  onDialog: (dialog: SalesDialogState) => void;
}) {
  const mineWho = viewAsId !== null ? String(viewAsId) : 'mine';
  const renderSubline = (row: SalesLeadRow): string => {
    if (row.open_call && row.step === 'call') {
      const slot = formatSlotInZone(
        row.open_call.scheduled_at,
        data.working_hours.time_zone,
        Date.now(),
      );
      return `Call ${slot} · ${row.note}`;
    }
    if (row.step === 'closed') {
      if (row.deal?.outcome === 'WON' && row.deal.monthly_value !== null) {
        return `${row.deal.plan} · ${formatMoney(row.deal.monthly_value, row.deal.currency)}/mo · ${row.note}`;
      }
      if (row.lost_reason) return `Lost · ${row.lost_reason} · ${row.note}`;
    }
    return row.note;
  };

  const renderActions = (row: SalesLeadRow, mode: 'new' | 'call' | 'schedule' | 'offer') => {
    const ownedByOther = user.role === 'sales' && row.owner !== null && row.owner.id !== user.id;
    const disabledReason = readOnly
      ? readOnlyTip
      : ownedByOther
        ? `${row.owner!.name} has this company.`
        : undefined;
    const disabled = readOnly || Boolean(busyKey) || ownedByOther;
    const scheduleTip = scheduleCallTip(
      Boolean(project.archived_at),
      row.later_on,
      data.sales_today_day,
      row.stage,
    );

    if (mode === 'new') {
      return (
        <>
          <ActionWithTip id="sales.schedule_call">
            <button
              type="button"
              className="button secondary small"
              disabled={disabled || Boolean(scheduleTip)}
              title={disabledReason ?? scheduleTip}
              onClick={() => onDialog({ kind: 'schedule', row })}
            >
              Schedule call
            </button>
          </ActionWithTip>
          {user.role === 'sales' && (
            <ActionWithTip id="today.take_handoff">
              <button
                type="button"
                className="button primary small"
                disabled={disabled}
                title={disabledReason}
                onClick={() => onTake(row)}
              >
                {busyKey === 'take-' + row.lead_id ? <Spinner text="Taking…" /> : 'Take'}
              </button>
            </ActionWithTip>
          )}
        </>
      );
    }
    if (mode === 'call') {
      return (
        <>
          <ActionWithTip id="sales.move_call">
            <button
              type="button"
              className="button secondary small"
              disabled={disabled || Boolean(scheduleTip)}
              title={disabledReason ?? scheduleTip}
              onClick={() => onDialog({ kind: 'schedule', row })}
            >
              Move call
            </button>
          </ActionWithTip>
          {row.open_call && (
            <ActionWithTip id="sales.call_result">
              <button
                type="button"
                className="button primary small"
                disabled={disabled}
                title={disabledReason}
                onClick={() => onDialog({ kind: 'result', row, callId: row.open_call!.id })}
              >
                Call result
              </button>
            </ActionWithTip>
          )}
        </>
      );
    }
    if (mode === 'schedule') {
      return (
        <>
          <ActionWithTip id="sales.set_later">
            <button
              type="button"
              className="button secondary small"
              disabled={disabled}
              title={disabledReason}
              onClick={() => onDialog({ kind: 'later', row })}
            >
              Later
            </button>
          </ActionWithTip>
          <ActionWithTip id="sales.schedule_call">
            <button
              type="button"
              className="button primary small"
              disabled={disabled || Boolean(scheduleTip)}
              title={disabledReason ?? scheduleTip}
              onClick={() => onDialog({ kind: 'schedule', row })}
            >
              Schedule call
            </button>
          </ActionWithTip>
        </>
      );
    }
    return (
      <>
        <ActionWithTip id="sales.set_later">
          <button
            type="button"
            className="button secondary small"
            disabled={disabled}
            title={disabledReason}
            onClick={() => onDialog({ kind: 'later', row })}
          >
            Later
          </button>
        </ActionWithTip>
        <ActionWithTip id="sales.record_deal">
          <button
            type="button"
            className="button secondary small"
            disabled={disabled}
            title={disabledReason}
            onClick={() => onDialog({ kind: 'deal', row, outcome: 'LOST' })}
          >
            Lost
          </button>
        </ActionWithTip>
        <ActionWithTip id="sales.record_deal">
          <button
            type="button"
            className="button primary small"
            disabled={disabled}
            title={disabledReason}
            onClick={() => onDialog({ kind: 'deal', row, outcome: 'WON' })}
          >
            Won
          </button>
        </ActionWithTip>
      </>
    );
  };

  const renderBlock = (
    title: string,
    rows: SalesLeadRow[],
    emptyText: string,
    mode: 'new' | 'call' | 'schedule' | 'offer',
  ) => (
    <section className="panel">
      <div className="today-panel-head">
        <h2>{title}</h2>
        <span className="today-count-chip">{rows.length}</span>
      </div>
      {rows.length === 0 ? (
        <p className="today-empty-line">{emptyText}</p>
      ) : (
        <div className="today-sales-block-rows">
          {rows.map((row) => {
            const contactMeta = [row.contact_name, row.contact_phone, 'from ' + row.given_by]
              .filter(Boolean)
              .join(' · ');
            return (
              <div className="sales-row" key={row.lead_id}>
                <div className="sales-row-main">
                  <div className="sales-row-top">
                    {mode === 'new' && (
                      <span
                        className={
                          'sales-chip' +
                          (row.wait_state === 'overdue'
                            ? ' is-overdue'
                            : row.wait_state === 'nearly'
                              ? ' is-warn'
                              : '')
                        }
                      >
                        {row.wait_state === 'overdue'
                          ? overdueLabel(data.working_hours.answer_within_minutes)
                          : 'Waiting ' + waitLabel(row.waiting_minutes)}
                      </span>
                    )}
                    {row.later_on && row.step === 'later' && (
                      <span className="sales-chip">Call again {formatShortDay(row.later_on)}</span>
                    )}
                    <a
                      className="sales-company-link"
                      href={leadLink(project.id, row.lead_id, 'profile')}
                    >
                      {row.name}
                    </a>
                    {row.brand_name && (
                      <span
                        className="brand-chip"
                        style={{ '--brand-colour': row.brand_colour } as CSSProperties}
                      >
                        <span className="brand-chip-dot" aria-hidden="true" />
                        {row.brand_name}
                      </span>
                    )}
                  </div>
                  <span className="sales-row-note">{renderSubline(row)}</span>
                  <span className="sales-row-meta">{contactMeta}</span>
                </div>
                <div className="sales-row-actions">{renderActions(row, mode)}</div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );

  return (
    <>
      <section className="today-day-grid" aria-label="My day">
        <DayCell
          label="New leads"
          value={data.new_leads_count}
          sub="Answer within 2 working hours"
          href={`#projects/${project.id}/sales?tab=new`}
        />
        <DayCell
          label="Calls to schedule"
          value={data.to_schedule_count}
          sub="Pick a time"
          href={`#projects/${project.id}/sales?tab=schedule&who=${mineWho}`}
        />
        <DayCell
          label="Calls due today"
          value={data.calls_due_today_count}
          sub={`${data.calls_made_today} ${data.calls_made_today === 1 ? 'call' : 'calls'} made so far`}
          href={`#projects/${project.id}/calls`}
        />
        <DayCell
          label="Offers waiting"
          value={data.offers_waiting_count}
          sub="Mark won, lost or later"
          href={`#projects/${project.id}/sales?tab=offer&who=${mineWho}`}
        />
      </section>

      <div className="today-stack">
        {renderBlock(
          'New leads: take one',
          data.new_leads,
          'No new leads. Business development sends them here.',
          'new',
        )}
        {renderBlock('Calls today', data.calls_today, 'No calls left today.', 'call')}
        {renderBlock('Calls to schedule', data.to_schedule, 'Nothing to schedule.', 'schedule')}
        {renderBlock(
          'Offers waiting for an answer',
          data.offers_waiting,
          'No open offers.',
          'offer',
        )}
      </div>
    </>
  );
}

export function SalesTodayDialogs({
  projectId,
  archived,
  readOnly,
  user,
  data,
  brands,
  dialog,
  onClose,
  onSaved,
}: {
  projectId: number;
  archived: boolean;
  readOnly: boolean;
  user: User;
  data: SalesToday;
  brands: Brand[];
  dialog: NonNullable<SalesDialogState>;
  onClose: () => void;
  onSaved: (toast: string) => void;
}) {
  const busyIsos = useMemo(
    () => data.calls_today.filter((r) => r.open_call).map((r) => r.open_call!.scheduled_at),
    [data.calls_today],
  );

  if (dialog.kind === 'schedule') {
    const liveRow = [
      ...data.new_leads,
      ...data.calls_today,
      ...data.to_schedule,
      ...data.offers_waiting,
    ].find(
      (row) => row.lead_id === dialog.row.lead_id && row.open_call?.id === dialog.row.open_call?.id,
    );
    if (
      !liveRow ||
      readOnly ||
      (user.role === 'sales' && liveRow.owner !== null && liveRow.owner.id !== user.id) ||
      scheduleCallTip(archived, liveRow.later_on, data.sales_today_day, liveRow.stage)
    ) {
      return null;
    }
    return (
      <ScheduleCallDialog
        projectId={projectId}
        target={rowToTarget(liveRow)}
        user={user}
        workingHours={data.working_hours}
        salesPeople={data.sales_people}
        busyIsos={busyIsos}
        onClose={onClose}
        onSaved={(_sales, toast) => onSaved(toast)}
      />
    );
  }
  if (dialog.kind === 'result') {
    return (
      <CallResultDialog
        projectId={projectId}
        target={rowToTarget(dialog.row)}
        callId={dialog.callId}
        today={data.sales_today_day}
        workingHours={data.working_hours}
        currencies={data.currencies}
        brands={brands}
        busyIsos={busyIsos}
        onClose={onClose}
        onSaved={(_sales, toast) => onSaved(toast)}
      />
    );
  }
  if (dialog.kind === 'deal') {
    return (
      <DealDialog
        projectId={projectId}
        target={rowToTarget(dialog.row)}
        initialOutcome={dialog.outcome}
        currencies={data.currencies}
        brands={brands}
        onClose={onClose}
        onSaved={(_sales, toast) => onSaved(toast)}
      />
    );
  }
  return (
    <LaterDialog
      projectId={projectId}
      target={rowToTarget(dialog.row)}
      today={data.sales_today_day}
      onClose={onClose}
      onSaved={(_sales, toast) => onSaved(toast)}
    />
  );
}
