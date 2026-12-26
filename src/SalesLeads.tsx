import { suggestionFilter, suggestionFilters } from '../shared/assistant';
import { SavedViews, StageAge } from './SavedViews';
import { viewColumns } from '../shared/saved-views';
import { PageHeader, RefreshLine, Skeleton } from './ui';
import { lastSeen, projectScope, rememberSeen, withoutChannels } from './lastSeen';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Briefcase } from 'lucide-react';
import type { Brand } from '../shared/brands';
import {
  formatMoney,
  formatShortDay,
  formatSlotInZone,
  overdueLabel,
  SALES_TABS,
  salesSteps,
  waitLabel,
  type DealOutcome,
  type SalesLeadRow,
  type SalesLeads as SalesLeadsData,
  type SalesStep,
} from '../shared/sales';
import type { Project, User } from '../shared/types';
import { initials } from './AccountMenu';
import { api, discardSeenOnError, json } from './api';
import { leadLink } from './navigation';
import {
  CallResultDialog,
  DealDialog,
  LaterDialog,
  ScheduleCallDialog,
  scheduleCallTip,
  type SalesDialogTarget,
} from './SalesDialogs';
import { pageHelp } from '../shared/page-help';
import { ActionWithTip, Alert, Empty, InfoTip, ListLoadError, PageHelp, Spinner, TipButton } from './ui';
import { useViewAs } from './ViewAs';
import { BriefButton } from './assistant/CompanyBrief';
import './BrandPanel.css';
import './SalesLeads.css';

type DialogState =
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

function parseSalesQuery(
  query: string,
  role: User['role'],
  viewAsId: number | null,
): { tab: SalesStep | null; who: string | null } {
  if (!query) return { tab: null, who: null };
  const params = new URLSearchParams(query.replace(/^\?/, ''));
  const rawTab = params.get('tab') ?? '';
  const tab = (salesSteps as readonly string[]).includes(rawTab) ? (rawTab as SalesStep) : null;
  const rawWho = params.get('who') ?? '';
  let who: string | null = null;
  if (rawWho === 'all') {
    who = 'all';
  } else if (rawWho === 'mine') {
    who = viewAsId !== null ? String(viewAsId) : 'mine';
  } else if ((role === 'admin' || viewAsId !== null) && /^[1-9]\d*$/.test(rawWho)) {
    who = rawWho;
  }
  return { tab, who };
}

export default function SalesLeads({
  project,
  user,
  query = '',
  refresh,
  onChange: reload,
  notify,
}: {
  project: Project;
  user: User;
  query?: string;
  refresh: number;
  onChange: () => void;
  notify: (message: string) => void;
}) {
  const { viewAs, readOnly, readOnlyTip } = useViewAs();
  const mineWho = viewAs ? String(viewAs.id) : 'mine';
  const initialQuery = parseSalesQuery(query, user.role, viewAs?.id ?? null);
  const [focus, setFocus] = useState(() =>
    suggestionFilter('sales', new URLSearchParams(query).get('focus')),
  );
  const focusQuery = focus ? 'focus=' + focus : '';
  const [shown, setShown] = useState(viewColumns.sales);
  const [sort, setSort] = useState('updated');
  const [who, setWho] = useState<string>(initialQuery.who ?? 'all');
  const [tab, setTab] = useState<SalesStep>(focus ? 'call' : initialQuery.tab ?? 'new');
  const [rawData, setData] = useState<SalesLeadsData | null>(null);
  const [loadedScope, setLoadedScope] = useState('');
  const [loadedPeopleScope, setLoadedPeopleScope] = useState('');
  const [brands, setBrands] = useState<Brand[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busyKey, setBusyKey] = useState('');
  const [dialog, setDialog] = useState<DialogState>(null);

  const viewer = projectScope(project, 'sales') + `${user.id}:${user.role}:${viewAs?.id ?? 'self'}`;
  const peopleScope = viewer + ':' + project.id;
  const salesUrl = `/projects/${project.id}/sales?who=${who}&sort=${sort}${focusQuery ? '&' + focusQuery : ''}`;
  const salesScope = viewer + ':' + salesUrl;
  const sameScope = loadedScope === salesScope;
  const rowsLocked = !sameScope || loading || !!loadError;
  const data = rowsLocked ? lastSeen<SalesLeadsData>(salesScope) : rawData;
  const salesPeople = data?.sales_people ?? (loadedPeopleScope === peopleScope ? rawData?.sales_people : null) ?? [];

  useEffect(() => {
    setDialog(null);
    setError('');
  }, [salesScope]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    setLoadedScope((previous) => previous === salesScope ? previous : '');
    api<SalesLeadsData>(salesUrl)
      .then((res) => {
        if (!cancelled) {
          rememberSeen(salesScope, { ...res, rows: res.rows.map(withoutChannels) });
          setData(res);
          setLoadedScope(salesScope);
          setLoadedPeopleScope(peopleScope);
          setLoadError('');
        }
      })
      .catch((e) => {
        if (cancelled) return;
        if (discardSeenOnError(viewer + ':', e)) {
          setData(null);
          setDialog(null);
          setLoadedScope('');
        }
        setLoadError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [salesUrl, refresh, retry, salesScope, peopleScope]);

  useEffect(() => {
    let cancelled = false;
    api<Brand[]>('/brands')
      .then((list) => {
        if (!cancelled) setBrands(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const tabRows = useMemo(
    () => (data?.rows ?? []).filter((row) => row.step === tab),
    [data, tab],
  );

  // A refresh drops archived companies from the list and can move one to Later.
  const bookingRow = dialog?.kind === 'schedule'
    ? data?.rows.find((row) =>
        row.lead_id === dialog.row.lead_id && row.open_call?.id === dialog.row.open_call?.id)
    : undefined;

  function changeTab(next: SalesStep) {
    if (next !== 'call') setFocus(undefined);
    setTab(next);
  }

  async function takeLead(row: SalesLeadRow) {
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

  async function changeOwner(row: SalesLeadRow, nextOwnerId: number | null) {
    setBusyKey('owner-' + row.lead_id);
    setError('');
    try {
      await api(`/projects/${project.id}/leads/${row.lead_id}/sales/owner`, {
        method: 'PUT',
        body: json({
          account_id: nextOwnerId,
          updated_at: row.updated_at,
        }),
      });
      const targetName =
        nextOwnerId !== null
          ? data?.sales_people.find((p) => p.id === nextOwnerId)?.name ?? 'Sales'
          : 'No one';
      notify(`${row.name}: owner set to ${targetName}.`);
      reload();
    } catch (e) {
      setError((e as Error).message);
      reload();
    } finally {
      setBusyKey('');
    }
  }

  function renderSubline(row: SalesLeadRow): string {
    if (row.step === 'call' && row.open_call && data) {
      const slot = formatSlotInZone(row.open_call.scheduled_at, data.working_hours.time_zone, Date.now());
      return `Call ${slot} · ${row.note}`;
    }
    if (row.step === 'closed') {
      if (row.deal?.outcome === 'WON' && row.deal.monthly_value !== null) {
        return `${row.deal.plan} · ${formatMoney(row.deal.monthly_value, row.deal.currency)}/mo · ${row.note}`;
      }
      if (row.lost_reason) {
        return `Lost · ${row.lost_reason} · ${row.note}`;
      }
    }
    return row.note;
  }

  function renderRowActions(row: SalesLeadRow) {
    if (!data) return null;
    const ownedByOther =
      user.role === 'sales' && row.owner !== null && row.owner.id !== user.id;
    const disabledReason = readOnly
      ? readOnlyTip
      : ownedByOther
        ? `${row.owner!.name} has this company.`
        : undefined;
    const disabled = rowsLocked || readOnly || Boolean(busyKey) || ownedByOther;

    const scheduleTip = scheduleCallTip(Boolean(project.archived_at), row.later_on, data.today, row.stage);
    switch (row.step) {
      case 'new':
        return (
          <>
            <ActionWithTip id="sales.schedule_call">
              <button
                type="button"
                className="button secondary small"
                disabled={disabled || Boolean(scheduleTip)}
                title={disabledReason ?? scheduleTip}
                onClick={() => setDialog({ kind: 'schedule', row })}
              >
                Schedule call
              </button>
            </ActionWithTip>
            {user.role === 'sales' && (
              <ActionWithTip id="sales.take">
                <button
                  type="button"
                  className="button primary small"
                  disabled={disabled}
                  title={disabledReason}
                  onClick={() => void takeLead(row)}
                >
                  {busyKey === 'take-' + row.lead_id ? <Spinner text="Taking…" /> : 'Take'}
                </button>
              </ActionWithTip>
            )}
          </>
        );
      case 'schedule':
        return (
          <>
            <ActionWithTip id="sales.set_later">
              <button
                type="button"
                className="button secondary small"
                disabled={disabled}
                title={disabledReason}
                onClick={() => setDialog({ kind: 'later', row })}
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
                onClick={() => setDialog({ kind: 'schedule', row })}
              >
                Schedule call
              </button>
            </ActionWithTip>
          </>
        );
      case 'call':
        return (
          <>
            {row.open_call && !readOnly && !project.archived_at && (
              <ActionWithTip id="calls.invite">
                <a
                  className="button secondary small"
                  aria-disabled={rowsLocked}
                  href={rowsLocked ? undefined : `/api/projects/${project.id}/sales/calls/${row.open_call.id}/invite.ics`}
                  download={`call-${row.open_call.id}.ics`}
                >
                  Add to calendar
                </a>
              </ActionWithTip>
            )}
            <ActionWithTip id="sales.move_call">
              <button
                type="button"
                className="button secondary small"
                disabled={disabled || Boolean(scheduleTip)}
                title={disabledReason ?? scheduleTip}
                onClick={() => setDialog({ kind: 'schedule', row })}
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
                  onClick={() => setDialog({ kind: 'result', row, callId: row.open_call!.id })}
                >
                  Call result
                </button>
              </ActionWithTip>
            )}
          </>
        );
      case 'offer':
        return (
          <>
            <ActionWithTip id="sales.set_later">
              <button
                type="button"
                className="button secondary small"
                disabled={disabled}
                title={disabledReason}
                onClick={() => setDialog({ kind: 'later', row })}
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
                onClick={() => setDialog({ kind: 'deal', row, outcome: 'LOST' })}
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
                onClick={() => setDialog({ kind: 'deal', row, outcome: 'WON' })}
              >
                Won
              </button>
            </ActionWithTip>
          </>
        );
      case 'later':
        return (
          <ActionWithTip id="sales.schedule_call">
            <button
              type="button"
              className="button secondary small"
              disabled={disabled || Boolean(scheduleTip)}
              title={disabledReason ?? scheduleTip}
              onClick={() => setDialog({ kind: 'schedule', row })}
            >
              Schedule call
            </button>
          </ActionWithTip>
        );
      default:
        return (
          <ActionWithTip id="sales.record_deal">
            <button
              type="button"
              className="button secondary small"
              disabled={disabled}
              title={disabledReason}
              onClick={() => setDialog({ kind: 'deal', row })}
            >
              Open deal
            </button>
          </ActionWithTip>
        );
    }
  }

  return (
    <div className="sales-page">
      {focus && (
        <div className="crm-line" role="status">
          <strong>{suggestionFilters.sales[focus]}</strong>
          <ActionWithTip id="assistant.clear_filter">
            <button className="text-button" type="button" onClick={() => setFocus(undefined)}>Clear filter</button>
          </ActionWithTip>
        </div>
      )}
      <PageHeader
        object="Sales leads"
        icon={<Briefcase size={19} />}
        helpId="sales"
        helpRole={user.role}
        title="Sales leads"
        meta={<>
          {data && <span>{data.open_count} open</span>}
          <SavedViews
            project={project}
            user={user}
            page="sales"
            current={{
              filters: { who: who === mineWho ? 'mine' : who, tab, ...(focus && { focus }) },
              columns: shown,
              sort,
            }}
            onColumns={setShown}
            builtin={
              focus ? null : who === mineWho
                ? 'mine'
                : who === 'none'
                  ? 'unassigned'
                  : who === 'all'
                    ? 'all'
                    : null
            }
            onBuiltin={(v) => {
              setFocus(undefined);
              setWho(v === 'mine' ? mineWho : v === 'unassigned' ? 'none' : 'all');
              setSort('updated');
              setTab(v === 'mine' ? 'schedule' : 'new');
            }}
            onApply={(v) => {
              const w = String(v.filters.who ?? 'all');
              setWho(w === 'mine' ? mineWho : user.role !== 'admin' && /^\d/.test(w) ? 'all' : w);
              const savedFocus = suggestionFilter('sales', v.filters.focus);
              setFocus(savedFocus);
              setTab(savedFocus ? 'call' : (v.filters.tab || 'new') as SalesStep);
              setShown(v.columns);
              setSort(v.sort);
            }}
          />
        </>}
        actions={
          <select
            aria-label="Sort sales leads"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
          >
            <option value="updated">Sales step order</option>
            <option value="name_asc">Company A to Z</option>
            <option value="name_desc">Company Z to A</option>
          </select>
        }
      />
      <div className="crm-line">
        {who !== 'all' && (
          <button className="lead-chip" onClick={() => setWho('all')}>
            {who === mineWho
              ? 'Mine'
              : who === 'none'
                ? 'Unassigned'
                : (salesPeople.find((p) => String(p.id) === who)?.name ?? 'Selected person')}{' '}
            ×
          </button>
        )}
        {tab !== 'new' && (
          <button className="lead-chip" onClick={() => changeTab('new')}>
            {SALES_TABS.find(([id]) => id === tab)?.[1]} ×
          </button>
        )}
      </div>
      {error && <Alert>{error}</Alert>}

      <div className="sales-tabs" role="tablist" aria-label="Sales steps">
        {SALES_TABS.map(([key, tabLabel]) => (
          <TipButton
            key={key}
            type="button"
            role="tab"
            className="sales-tab"
            aria-selected={tab === key}
            tip={pageHelp[`sales:${key}`].short}
            onClick={() => changeTab(key)}
          >
            {tabLabel}
            {data && <span className="sales-tab-count">{data.counts[key] ?? 0}</span>}
          </TipButton>
        ))}
      </div>
      <PageHelp id={`sales:${tab}`} role={user.role} compact />

      <div className="inline-notice" role="status"><strong>Next step</strong>
      <span>{({
       new:'Read the handoff note and take ownership when you can follow up.',
       schedule:'Confirm the time zone and book a call within working hours.',
       call:'Review the handoff, then record the call result and next action.',
       offer:'Review the proposed terms and record the outcome when confirmed.',
       later:'Check the return date before scheduling another call.',
       closed:'Review the deal value or loss reason in the company history.'
      })[tab]}</span></div>
      <section className="sales-list-panel">
        {loadError && (
          <ListLoadError what="Sales leads" error={loadError} onRetry={() => setRetry((n) => n + 1)} />
        )}
        <RefreshLine active={loading && !!data} />
        {!data && !loadError ? (
          <Skeleton text="Loading Sales leads…" />
        ) : tabRows.length === 0 ? loadError ? null : (
          <Empty icon={<Briefcase size={24} />} title="Nothing here now">
            {tab === 'new'
              ? 'When business development marks a company as interested, it shows up here.'
              : 'Leads move here when you mark them.'}
          </Empty>
        ) : (
          tabRows.map((row) => {
            const contactMeta = [row.contact_name, row.contact_phone, 'from ' + row.given_by]
              .filter(Boolean)
              .join(' · ');
            return (
              <div className="sales-row" key={row.lead_id}>
                <div className="sales-row-main">
                  <div className="sales-row-top">
                    {shown.includes('wait') && row.step === 'new' && data && (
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
                    {row.step === 'later' && row.later_on && (
                      <span className="sales-chip">Call again {formatShortDay(row.later_on)}</span>
                    )}
                    {row.step === 'closed' && (
                      <span
                        className={
                          'sales-chip ' + (row.stage === 'WON' ? 'is-ok' : 'is-bad')
                        }
                      >
                        {row.stage === 'WON' ? 'Won' : 'Lost'}
                      </span>
                    )}
                    <a
                      className="sales-company-link"
                      href={leadLink(project.id, row.lead_id, 'profile')}
                    >
                      {row.name}
                    </a>
                    <StageAge entered={row.entered_at} />
                    {shown.includes('brand') && row.brand_name && (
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
                  {row.open_call && <BriefButton id={row.lead_id} booked />}
                </div>

                <div
                  className="sales-owner"
                  hidden={!shown.includes('owner')}
                  style={!shown.includes('owner') ? { display: 'none' } : undefined}
                >
                  {user.role === 'admin' && data ? (
                    <>
                      <select
                        className="sales-owner-select"
                        aria-label={'Sales owner for ' + row.name}
                        value={row.owner ? String(row.owner.id) : ''}
                        disabled={rowsLocked || readOnly || Boolean(busyKey)}
                        title={readOnly ? readOnlyTip : undefined}
                        onChange={(e) => {
                          const val = e.target.value ? Number(e.target.value) : null;
                          void changeOwner(row, val);
                        }}
                      >
                        <option value="">No one yet</option>
                        {data.sales_people.map((person) => (
                          <option key={person.id} value={String(person.id)}>
                            {person.name}
                          </option>
                        ))}
                      </select>
                      <InfoTip id="sales.assign" />
                    </>
                  ) : row.owner ? (
                    <>
                      <span className="user-avatar">{initials(row.owner.name)}</span>
                      <span>{row.owner.name}</span>
                    </>
                  ) : (
                    <span className="muted">No one yet</span>
                  )}
                </div>

                <div className="sales-row-actions">{renderRowActions(row)}</div>
              </div>
            );
          })
        )}
      </section>

      {bookingRow && data && !readOnly &&
        (user.role !== 'sales' || !bookingRow.owner || bookingRow.owner.id === user.id) &&
        !scheduleCallTip(Boolean(project.archived_at), bookingRow.later_on, data.today, bookingRow.stage) && (
        <ScheduleCallDialog
          projectId={project.id}
          target={rowToTarget(bookingRow)}
          user={user}
          workingHours={data.working_hours}
          salesPeople={data.sales_people}
          busyIsos={data.busy_isos}
          onClose={() => setDialog(null)}
          onSaved={(_sales, toast) => {
            setDialog(null);
            notify(toast);
            reload();
          }}
        />
      )}

      {dialog?.kind === 'result' && data && (
        <CallResultDialog
          projectId={project.id}
          target={rowToTarget(dialog.row)}
          callId={dialog.callId}
          today={data.today}
          workingHours={data.working_hours}
          currencies={data.currencies}
          brands={brands}
          busyIsos={data.busy_isos}
          onClose={() => setDialog(null)}
          onSaved={(_sales, toast) => {
            setDialog(null);
            notify(toast);
            reload();
          }}
        />
      )}

      {dialog?.kind === 'deal' && data && (
        <DealDialog
          projectId={project.id}
          target={rowToTarget(dialog.row)}
          initialOutcome={dialog.outcome}
          currencies={data.currencies}
          brands={brands}
          onClose={() => setDialog(null)}
          onSaved={(_sales, toast) => {
            setDialog(null);
            notify(toast);
            reload();
          }}
        />
      )}

      {dialog?.kind === 'later' && data && (
        <LaterDialog
          projectId={project.id}
          target={rowToTarget(dialog.row)}
          today={data.today}
          onClose={() => setDialog(null)}
          onSaved={(_sales, toast) => {
            setDialog(null);
            notify(toast);
            reload();
          }}
        />
      )}
    </div>
  );
}
