import { TipButton } from './ui/InfoTip';
import { useEffect, useState, type FormEvent } from 'react';
import { Target } from 'lucide-react';
import { formatRevenueList, revenueDealsUrl, type RevenueDealsResponse } from '../shared/revenue';
import {
  DEFAULT_SCORECARD_TARGETS,
  type ScorecardBy,
  type ScorecardResponse,
  type ScorecardTargets,
  type ScorecardWeek,
} from '../shared/scorecard';
import type { Role } from '../shared/roles';
import { api, json } from './api';
import { ActionWithTip, Alert, FormField, ListLoadError, Spinner } from './ui';
import {
  RevenueDealsDrawerView,
  ScorecardStrip,
  ScorecardTable,
  ScorecardTodayLineView,
  scorecardQueryUrl,
  type RevenueDrawerRequest,
} from './ScorecardView';
import './Scorecard.css';
import './WorkspaceLists.css';

export {
  RevenueDealsDrawerView,
  ScorecardStrip,
  ScorecardTable,
  ScorecardTodayLineView,
  scorecardQueryUrl,
  type RevenueDrawerRequest,
};

export function ProjectScorecard({
  projectId,
  userRole,
  compact = false,
  initialOpen = false,
  refresh = 0,
  onEditTargets,
}: {
  projectId: number;
  userRole: Role;
  compact?: boolean;
  initialOpen?: boolean;
  refresh?: number;
  onEditTargets?: () => void;
}) {
  const [open, setOpen] = useState(initialOpen);
  const [by, setBy] = useState<ScorecardBy>('none');
  const [rawData, setData] = useState<ScorecardResponse | null>(null);
  const [loadedScope, setLoadedScope] = useState('');
  const scope = `${projectId}:${by}`;
  const data = loadedScope === scope ? rawData : null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const [drawerReq, setDrawerReq] = useState<RevenueDrawerRequest | null>(null);
  const [drawerData, setDrawerData] = useState<RevenueDealsResponse | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState('');

  // All project roles (Manager, BDA and Sales) see revenue; target editing stays Manager-only.
  const showRevenue = Boolean(data?.month);

  useEffect(() => {
    if (initialOpen) setOpen(true);
  }, [initialOpen]);

  useEffect(() => {
    setDrawerReq(null);
    setDrawerData(null);
    setDrawerError('');
  }, [projectId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    api<ScorecardResponse>(scorecardQueryUrl(projectId, by, 6))
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setLoadedScope(scope);
          setError('');
        }
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, by, refresh, retryKey, scope]);

  useEffect(() => {
    if (!drawerReq) return;
    let cancelled = false;
    setDrawerLoading(true);
    setDrawerError('');
    setDrawerData(null);
    api<RevenueDealsResponse>(
      revenueDealsUrl(projectId, drawerReq.from, drawerReq.to, drawerReq.outcome, data?.tz),
    )
      .then((res) => {
        if (!cancelled) {
          setDrawerData(res);
          setDrawerError('');
        }
      })
      .catch((e) => {
        if (!cancelled) setDrawerError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setDrawerLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, drawerReq, data?.tz]);

  const handleOpenDeals = (req: RevenueDrawerRequest) => setDrawerReq(req);

  return (
    <div className="scorecard-wrap">
      {error && (
        <ListLoadError
          what="scorecard"
          error={error}
          onRetry={() => {
            setError('');
            setRetryKey((n) => n + 1);
          }}
        />
      )}
      {compact ? (
        <div className="crm-line scorecard-summary">
          <span>
            {data ? (
              <>
                This week · {data.weeks[0]?.total.contacts ?? 0} contacts ·{' '}
                {data.weeks[0]?.total.positive ?? 0} positive replies ·{' '}
                {data.weeks[0]?.total.calls_held ?? 0} calls · {data.weeks[0]?.total.proposals ?? 0}{' '}
                proposals
              </>
            ) : (
              'Weekly scorecard'
            )}
          </span>
          <ActionWithTip id="pipeline.open_scorecard">
            <button
              type="button"
              className="text-button"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {open ? 'Hide' : 'Open'} scorecard
            </button>
          </ActionWithTip>
        </div>
      ) : (
        <ScorecardStrip
          week={data?.weeks[0]}
          loading={!data && loading}
          targets={data?.targets ?? DEFAULT_SCORECARD_TARGETS}
          month={showRevenue ? data?.month : undefined}
          recurringNow={showRevenue ? data?.recurring_now : undefined}
          showRevenue={showRevenue}
          open={open}
          onToggle={() => setOpen((prev) => !prev)}
          onOpenDeals={handleOpenDeals}
        />
      )}
      {compact && open && data?.month && (
        <div className="crm-line crm-panel">
          <strong>Monthly revenue</strong>
          {(['WON', 'LOST'] as const).map((outcome) => {
            const title = outcome === 'WON' ? 'Added' : 'Lost';
            const month = data.month!;
            return (
              <TipButton
                tip="Inspect the deals behind this amount."
                className="text-button"
                key={outcome}
                onClick={() =>
                  handleOpenDeals({ title, from: month.start, to: month.end, outcome })
                }
              >
                {title} ·{' '}
                {formatRevenueList(outcome === 'WON' ? month.revenue_added : month.revenue_lost)}
              </TipButton>
            );
          })}
          <span>Recurring now · {formatRevenueList(data.recurring_now ?? [])}</span>
        </div>
      )}
      {open &&
        (loading && !data ? (
          <section className="panel scorecard-panel">
            <Spinner text="Loading scorecard…" />
          </section>
        ) : data ? (
          <ScorecardTable
            data={data}
            by={by}
            onChangeBy={setBy}
            isAdmin={userRole === 'admin'}
            showRevenue={showRevenue}
            onOpenDeals={handleOpenDeals}
            onEditTargets={onEditTargets}
            onClose={() => setOpen(false)}
          />
        ) : null)}
      {drawerReq && (
        <RevenueDealsDrawerView
          projectId={projectId}
          title={drawerReq.title}
          from={drawerReq.from}
          to={drawerReq.to}
          tz={data?.tz ?? 'Asia/Dubai'}
          loading={drawerLoading}
          error={drawerError}
          data={drawerData}
          onClose={() => setDrawerReq(null)}
        />
      )}
    </div>
  );
}

export function ScorecardTodayLine({
  projectId,
  refresh = 0,
}: {
  projectId: number;
  refresh?: number;
}) {
  const [week, setWeek] = useState<ScorecardWeek | null>(null);
  const [loadedProject, setLoadedProject] = useState<number | null>(null);
  const shownWeek = loadedProject !== null && loadedProject !== projectId ? null : week;

  useEffect(() => {
    let cancelled = false;
    api<ScorecardResponse>(scorecardQueryUrl(projectId, 'none', 1))
      .then((res) => {
        if (!cancelled) {
          setWeek(res.weeks[0] ?? null);
          setLoadedProject(projectId);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectId, refresh]);

  if (!shownWeek) return null;
  return <ScorecardTodayLineView projectId={projectId} week={shownWeek} />;
}

export function ScorecardTargetsSettings({ notify }: { notify: (message: string) => void }) {
  const [targets, setTargets] = useState<ScorecardTargets>(DEFAULT_SCORECARD_TARGETS);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api<ScorecardTargets>('/settings/scorecard-targets')
      .then((data) => {
        if (!cancelled) {
          setTargets(data);
          setError('');
        }
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const saved = await api<ScorecardTargets>('/settings/scorecard-targets', {
        method: 'PUT',
        body: json(targets),
      });
      setTargets(saved);
      notify('Weekly targets saved.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function updateCount(key: keyof ScorecardTargets, raw: string) {
    const parsed = Number(raw);
    setTargets((cur) => ({ ...cur, [key]: Number.isFinite(parsed) ? parsed : 0 }));
  }

  return (
    <section className="panel" aria-labelledby="scorecard-targets-heading">
      <div className="section-title">
        <h2 id="scorecard-targets-heading">
          <Target size={19} />
          Weekly targets
        </h2>
      </div>
      <p className="muted">
        Targets used on the Monday review scorecard. Bounce rate is a maximum (lower is better).
      </p>
      {error && <Alert>{error}</Alert>}
      {loading ? (
        <Spinner text="Loading targets…" />
      ) : (
        <form className="form-stack" onSubmit={(e) => void save(e)}>
          <div className="scorecard-targets-grid">
            <FormField label="New contacts">
              <input
                type="number"
                min={0}
                max={100000}
                step={1}
                required
                disabled={busy}
                value={targets.contacts}
                onChange={(e) => updateCount('contacts', e.target.value)}
              />
            </FormField>
            <FormField label="Reply rate (%)">
              <input
                type="number"
                min={0}
                max={100}
                step={0.1}
                required
                disabled={busy}
                value={targets.reply_rate}
                onChange={(e) => updateCount('reply_rate', e.target.value)}
              />
            </FormField>
            <FormField label="Positive replies">
              <input
                type="number"
                min={0}
                max={100000}
                step={1}
                required
                disabled={busy}
                value={targets.positive}
                onChange={(e) => updateCount('positive', e.target.value)}
              />
            </FormField>
            <FormField label="Audits sent">
              <input
                type="number"
                min={0}
                max={100000}
                step={1}
                required
                disabled={busy}
                value={targets.audits}
                onChange={(e) => updateCount('audits', e.target.value)}
              />
            </FormField>
            <FormField label="Calls booked">
              <input
                type="number"
                min={0}
                max={100000}
                step={1}
                required
                disabled={busy}
                value={targets.calls_booked}
                onChange={(e) => updateCount('calls_booked', e.target.value)}
              />
            </FormField>
            <FormField label="Proposals">
              <input
                type="number"
                min={0}
                max={100000}
                step={1}
                required
                disabled={busy}
                value={targets.proposals}
                onChange={(e) => updateCount('proposals', e.target.value)}
              />
            </FormField>
            <FormField label="Wins">
              <input
                type="number"
                min={0}
                max={100000}
                step={1}
                required
                disabled={busy}
                value={targets.wins}
                onChange={(e) => updateCount('wins', e.target.value)}
              />
            </FormField>
            <FormField label="Bounce rate max (%)">
              <input
                type="number"
                min={0}
                max={100}
                step={0.1}
                required
                disabled={busy}
                value={targets.bounce_rate}
                onChange={(e) => updateCount('bounce_rate', e.target.value)}
              />
            </FormField>
          </div>
          <div className="form-actions">
            <ActionWithTip id="settings.scorecard_targets_save">
              <button type="submit" className="button primary" disabled={busy}>
                {busy ? <Spinner text="Saving…" /> : 'Save targets'}
              </button>
            </ActionWithTip>
          </div>
        </form>
      )}
    </section>
  );
}
