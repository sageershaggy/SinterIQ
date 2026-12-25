import { useEffect, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  CheckCircle2,
  MailWarning,
  PhoneCall,
  Sparkles,
  UserX,
  TrendingUp,
  Layers,
  GitBranch,
} from 'lucide-react';
import type { ConversionAnalytics } from '../shared/analytics';
import type { Project } from '../shared/types';
import { api, date, label } from './api';
import { leadLink } from './navigation';
import { Badge, DataTable, ListLoadError, Spinner } from './ui';
import './ConversionDashboard.css';
import './WorkspaceLists.css';

const pct = (rate: number | null) => (rate === null ? '—' : Math.round(rate * 100) + '%');

function stepRate(curr: number, prev: number) {
  if (prev <= 0) return '—';
  return Math.round((curr / prev) * 100) + '%';
}

function hostOf(url: string) {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function ConversionDashboard({ project, refresh }: { project: Project; refresh: number }) {
  const [rawData, setData] = useState<ConversionAnalytics | null>(null);
  const [loadedProject, setLoadedProject] = useState<number | null>(null);
  const data = loadedProject === project.id ? rawData : null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    api<ConversionAnalytics>('/projects/' + project.id + '/analytics/conversion')
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setLoadedProject(project.id);
          setError('');
        }
      })
      .catch((err) => {
        if (!cancelled) setError((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, refresh, retryKey]);

  if (loading && !data) {
    return (
      <section className="panel conv-section" aria-label="Conversion analytics">
        <Spinner text="Loading conversion funnel…" />
      </section>
    );
  }

  if (error && !data) {
    return (
      <section className="panel conv-section" aria-label="Conversion analytics">
        <ListLoadError
          what="conversion analytics"
          error={error}
          onRetry={() => {
            setError('');
            setRetryKey((n) => n + 1);
          }}
        />
      </section>
    );
  }

  if (!data) return null;

  const { funnel, actions_today, by_source, by_service, top_funnels } = data;
  const stages = [
    { key: 'qualified', label: 'Qualified', value: funnel.qualified },
    { key: 'reachable', label: 'Reachable', value: funnel.reachable },
    { key: 'contacted', label: 'Contacted', value: funnel.contacted },
    { key: 'opened', label: 'Opened', value: funnel.opened },
    { key: 'replied', label: 'Replied', value: funnel.replied },
    { key: 'interested', label: 'Interested', value: funnel.interested },
    { key: 'converted', label: 'Converted', value: funnel.converted },
  ];
  const maxStage = Math.max(funnel.qualified, funnel.contacted, 1);
  const totalActions =
    actions_today.unanswered_replies.total +
    actions_today.overdue_callbacks.total +
    actions_today.uncontacted_high_fit.total +
    actions_today.missing_contacts.total;

  return (
    <div className="conv-dashboard">
      {error && (
        <ListLoadError
          what="conversion analytics"
          error={error}
          onRetry={() => {
            setError('');
            setRetryKey((n) => n + 1);
          }}
        />
      )}

      {/* 1. Horizontal Conversion Funnel Strip */}
      <section className="panel conv-section" aria-label="Conversion funnel">
        <div className="conv-section-head">
          <div className="conv-section-title">
            <TrendingUp size={18} aria-hidden="true" />
            <div>
              <h2>Conversion funnel</h2>
              <p>
                {funnel.qualified} of {funnel.total} active {funnel.total === 1 ? 'lead' : 'leads'}{' '}
                qualified · step-to-step progression
              </p>
            </div>
          </div>
          {funnel.qualified > 0 && (
            <span className="conv-overall-pill">
              End-to-end <strong>{stepRate(funnel.converted, funnel.qualified)}</strong>
            </span>
          )}
        </div>

        <ol className="conv-funnel-strip">
          {stages.map((stage, idx) => {
            const prev = idx === 0 ? funnel.total : stages[idx - 1].value;
            const rate =
              idx === 0 ? stepRate(stage.value, funnel.total) : stepRate(stage.value, prev);
            const barWidth =
              stage.value > 0
                ? Math.max(8, Math.min(100, Math.round((stage.value / maxStage) * 100)))
                : 0;
            return (
              <li
                key={stage.key}
                className={
                  'conv-stage' +
                  (stage.key === 'converted' ? ' is-converted' : '') +
                  (stage.value === 0 ? ' is-zero' : '')
                }
              >
                <div className="conv-stage-top">
                  <span className="conv-stage-label">{stage.label}</span>
                  <span
                    className="conv-stage-rate"
                    title={
                      idx === 0
                        ? 'Share of active leads qualified'
                        : 'Conversion from previous stage'
                    }
                  >
                    {rate}
                  </span>
                </div>
                <strong className="conv-stage-value">{stage.value}</strong>
                <div className="conv-stage-bar-track" aria-hidden="true">
                  <div className="conv-stage-bar-fill" style={{ width: barWidth + '%' }} />
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      {/* 2. Needs Action Today (4 interactive buckets) */}
      <section className="panel conv-section" aria-label="Needs action today">
        <div className="conv-section-head">
          <div className="conv-section-title">
            <CheckCircle2 size={18} aria-hidden="true" />
            <div>
              <h2>Needs action today</h2>
              <p>High-leverage follow-ups across active, non-archived leads</p>
            </div>
          </div>
          <span className={'conv-total-pill' + (totalActions > 0 ? ' has-items' : '')}>
            {totalActions} {totalActions === 1 ? 'item' : 'items'}
          </span>
        </div>

        <div className="conv-action-grid">
          {/* Bucket 1: Unanswered replies */}
          <div className="conv-bucket">
            <div className="conv-bucket-head">
              <span className="conv-bucket-title tone-danger">
                <MailWarning size={15} aria-hidden="true" />
                Unanswered replies
              </span>
              <span
                className={
                  'conv-bucket-count' +
                  (actions_today.unanswered_replies.total > 0 ? ' tone-danger' : '')
                }
              >
                {actions_today.unanswered_replies.total}
              </span>
            </div>
            {actions_today.unanswered_replies.items.length ? (
              <ul className="conv-bucket-list">
                {actions_today.unanswered_replies.items.map((item) => (
                  <li key={item.lead_id}>
                    <a
                      className="conv-action-link"
                      href={leadLink(project.id, item.lead_id, 'outreach', false, 'email')}
                    >
                      <div className="conv-action-main">
                        <strong>{item.lead_name}</strong>
                        <small>{item.subject || item.from_email}</small>
                      </div>
                      <div className="conv-action-meta">
                        {item.reply_category && (
                          <span className="conv-mini-tag">{label(item.reply_category)}</span>
                        )}
                        <span className="conv-action-date">{date(item.received_at)}</span>
                        <ArrowRight size={13} aria-hidden="true" />
                      </div>
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="conv-bucket-empty">All replies answered.</p>
            )}
            {actions_today.unanswered_replies.total >
              actions_today.unanswered_replies.items.length && (
              <p className="conv-bucket-more">
                Showing {actions_today.unanswered_replies.items.length} of{' '}
                {actions_today.unanswered_replies.total}
              </p>
            )}
          </div>

          {/* Bucket 2: Overdue callbacks */}
          <div className="conv-bucket">
            <div className="conv-bucket-head">
              <span className="conv-bucket-title tone-warning">
                <PhoneCall size={15} aria-hidden="true" />
                Overdue callbacks
              </span>
              <span
                className={
                  'conv-bucket-count' +
                  (actions_today.overdue_callbacks.total > 0 ? ' tone-warning' : '')
                }
              >
                {actions_today.overdue_callbacks.total}
              </span>
            </div>
            {actions_today.overdue_callbacks.items.length ? (
              <ul className="conv-bucket-list">
                {actions_today.overdue_callbacks.items.map((item) => (
                  <li key={item.lead_id}>
                    <a
                      className="conv-action-link"
                      href={leadLink(project.id, item.lead_id, 'outreach', false, 'calls')}
                    >
                      <div className="conv-action-main">
                        <strong>{item.lead_name}</strong>
                        <small>
                          {label(item.outcome)}
                          {item.assigned_to_name ? ' · ' + item.assigned_to_name : ''}
                        </small>
                      </div>
                      <div className="conv-action-meta">
                        <span className="conv-action-date">Due {item.next_action_at}</span>
                        <ArrowRight size={13} aria-hidden="true" />
                      </div>
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="conv-bucket-empty">No overdue callbacks.</p>
            )}
            {actions_today.overdue_callbacks.total >
              actions_today.overdue_callbacks.items.length && (
              <p className="conv-bucket-more">
                Showing {actions_today.overdue_callbacks.items.length} of{' '}
                {actions_today.overdue_callbacks.total}
              </p>
            )}
          </div>

          {/* Bucket 3: Uncontacted high-fit */}
          <div className="conv-bucket">
            <div className="conv-bucket-head">
              <span className="conv-bucket-title tone-brand">
                <Sparkles size={15} aria-hidden="true" />
                Uncontacted high-fit (80+)
              </span>
              <span
                className={
                  'conv-bucket-count' +
                  (actions_today.uncontacted_high_fit.total > 0 ? ' tone-brand' : '')
                }
              >
                {actions_today.uncontacted_high_fit.total}
              </span>
            </div>
            {actions_today.uncontacted_high_fit.items.length ? (
              <ul className="conv-bucket-list">
                {actions_today.uncontacted_high_fit.items.map((item) => (
                  <li key={item.lead_id}>
                    <a
                      className="conv-action-link"
                      href={leadLink(project.id, item.lead_id, 'outreach', false, 'email')}
                    >
                      <div className="conv-action-main">
                        <strong>{item.lead_name}</strong>
                        <small>
                          {item.contact_email || item.contact_phone || 'Researched contact'}
                        </small>
                      </div>
                      <div className="conv-action-meta">
                        <span className="conv-score-pill">Fit {item.score}</span>
                        <ArrowRight size={13} aria-hidden="true" />
                      </div>
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="conv-bucket-empty">No uncontacted high-fit leads waiting.</p>
            )}
            {actions_today.uncontacted_high_fit.total >
              actions_today.uncontacted_high_fit.items.length && (
              <p className="conv-bucket-more">
                Showing {actions_today.uncontacted_high_fit.items.length} of{' '}
                {actions_today.uncontacted_high_fit.total}
              </p>
            )}
          </div>

          {/* Bucket 4: Qualified missing contacts */}
          <div className="conv-bucket">
            <div className="conv-bucket-head">
              <span className="conv-bucket-title tone-info">
                <UserX size={15} aria-hidden="true" />
                Qualified missing contacts
              </span>
              <span
                className={
                  'conv-bucket-count' +
                  (actions_today.missing_contacts.total > 0 ? ' tone-info' : '')
                }
              >
                {actions_today.missing_contacts.total}
              </span>
            </div>
            {actions_today.missing_contacts.items.length ? (
              <ul className="conv-bucket-list">
                {actions_today.missing_contacts.items.map((item) => (
                  <li key={item.lead_id}>
                    <a
                      className="conv-action-link"
                      href={leadLink(project.id, item.lead_id, 'profile')}
                    >
                      <div className="conv-action-main">
                        <strong>{item.lead_name}</strong>
                        <small>{hostOf(item.website) || 'No website on file'}</small>
                      </div>
                      <div className="conv-action-meta">
                        {item.score !== null && (
                          <span className="conv-score-pill">Fit {item.score}</span>
                        )}
                        <ArrowRight size={13} aria-hidden="true" />
                      </div>
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="conv-bucket-empty">Every current qualified lead has a contact.</p>
            )}
            {actions_today.missing_contacts.total > actions_today.missing_contacts.items.length && (
              <p className="conv-bucket-more">
                Showing {actions_today.missing_contacts.items.length} of{' '}
                {actions_today.missing_contacts.total}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* 3. Source & Service Attribution */}
      <div className="conv-attribution-grid">
        <section className="panel conv-section" aria-label="Attribution by source">
          <div className="conv-section-head">
            <div className="conv-section-title">
              <BarChart3 size={18} aria-hidden="true" />
              <div>
                <h2>Source attribution</h2>
                <p>Which lead origins produce replies and wins</p>
              </div>
            </div>
          </div>
          {by_source.length ? (
            <DataTable
              label="Source attribution"
              className="workspace-list conv-table"
              head={
                <>
                  <th>Source</th>
                  <th className="num">Leads</th>
                  <th className="num">Qualified</th>
                  <th className="num">Contacted</th>
                  <th className="num">Replied</th>
                  <th className="num">Converted</th>
                </>
              }
            >
              {by_source.map((row) => (
                <tr key={row.source}>
                  <td data-label="Source">
                    <strong>{row.source}</strong>
                  </td>
                  <td data-label="Leads" className="num">
                    {row.total}
                  </td>
                  <td data-label="Qualified" className="num">
                    {row.qualified}
                  </td>
                  <td data-label="Contacted" className="num">
                    {row.contacted}
                  </td>
                  <td data-label="Replied" className="num">
                    {row.replied}
                  </td>
                  <td data-label="Converted" className="num conv-accent-num">
                    {row.converted}
                  </td>
                </tr>
              ))}
            </DataTable>
          ) : (
            <p className="conv-bucket-empty">Add leads to see source performance.</p>
          )}
        </section>

        <section className="panel conv-section" aria-label="Attribution by service">
          <div className="conv-section-head">
            <div className="conv-section-title">
              <Layers size={18} aria-hidden="true" />
              <div>
                <h2>Service attribution</h2>
                <p>Current-run service fit categories driving outreach</p>
              </div>
            </div>
          </div>
          {by_service.length ? (
            <DataTable
              label="Service attribution"
              className="workspace-list conv-table"
              head={
                <>
                  <th>Service category</th>
                  <th className="num">Qualified</th>
                  <th className="num">Contacted</th>
                  <th className="num">Replied</th>
                  <th className="num">Converted</th>
                </>
              }
            >
              {by_service.map((row) => (
                <tr key={row.category}>
                  <td data-label="Service category">
                    <strong>{row.category}</strong>
                  </td>
                  <td data-label="Qualified" className="num">
                    {row.qualified}
                  </td>
                  <td data-label="Contacted" className="num">
                    {row.contacted}
                  </td>
                  <td data-label="Replied" className="num">
                    {row.replied}
                  </td>
                  <td data-label="Converted" className="num conv-accent-num">
                    {row.converted}
                  </td>
                </tr>
              ))}
            </DataTable>
          ) : (
            <p className="conv-bucket-empty">
              Qualify leads against published service categories to see attribution.
            </p>
          )}
        </section>
      </div>

      {/* 4. Top Email Sequences */}
      {top_funnels.length > 0 && (
        <section className="panel conv-section" aria-label="Top email sequences">
          <div className="conv-section-head">
            <div className="conv-section-title">
              <GitBranch size={18} aria-hidden="true" />
              <div>
                <h2>Top email sequences</h2>
                <p>Sequence open, reply, and conversion performance</p>
              </div>
            </div>
          </div>
          <DataTable
            label="Top email sequences"
            className="workspace-list conv-table"
            head={
              <>
                <th>Sequence</th>
                <th>Status</th>
                <th className="num">Sent</th>
                <th className="num">Open rate</th>
                <th className="num">Reply rate</th>
                <th className="num">Converted</th>
              </>
            }
          >
            {top_funnels.map((f) => (
              <tr key={f.id}>
                <td data-label="Sequence">
                  <strong>{f.name}</strong>
                  {f.variants && (
                    <span className="conv-ab-inline">
                      A {pct(f.variants.A.reply_rate)} vs B {pct(f.variants.B.reply_rate)} reply
                    </span>
                  )}
                </td>
                <td data-label="Status">
                  <Badge value={f.status}>{label(f.status)}</Badge>
                </td>
                <td data-label="Sent" className="num">
                  {f.sent}
                </td>
                <td data-label="Open rate" className="num">
                  {pct(f.open_rate)}
                </td>
                <td data-label="Reply rate" className="num">
                  {pct(f.reply_rate)}
                </td>
                <td data-label="Converted" className="num conv-accent-num">
                  {f.converted}
                </td>
              </tr>
            ))}
          </DataTable>
        </section>
      )}
    </div>
  );
}
