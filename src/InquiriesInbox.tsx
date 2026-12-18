import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, AlertTriangle, Inbox, RotateCcw } from 'lucide-react';
import { api } from './api';
import {
  inquiryGroupKeys,
  inquiryGroupLabels,
  type InquiriesInboxResponse,
  type InquiryGroupKey,
  type InquiryItem,
} from '../shared/inbound-escalation';
import { stageLabels } from '../shared/stages';
import type { User } from '../shared/types';
import './InquiriesInbox.css';

interface InquiriesInboxProps {
  projectId: number;
  user: User;
  readOnly?: boolean;
  onOpenLead?: (leadId: number) => void;
}

export function InquiriesInbox({ projectId, user, readOnly = false, onOpenLead }: InquiriesInboxProps) {
  const isManager = user.role === 'admin';
  const [data, setData] = useState<InquiriesInboxResponse | null>(null);
  const [activeGroup, setActiveGroup] = useState<InquiryGroupKey>('overdue');
  const [loading, setLoading] = useState(true);
  const [escalating, setEscalating] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api<InquiriesInboxResponse>(`/projects/${projectId}/inquiries`);
      setData(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function runEscalationCheck() {
    setEscalating(true);
    setError('');
    setNotice('');
    try {
      const res = await api<{ checked: number; escalated: number }>(
        `/projects/${projectId}/inquiries/escalate`,
        { method: 'POST', body: '{}' },
      );
      setNotice(
        res.escalated > 0
          ? `Notified Managers about ${res.escalated} overdue ${res.escalated === 1 ? 'inquiry' : 'inquiries'}.`
          : 'No new overdue inquiries to escalate.',
      );
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setEscalating(false);
    }
  }

  const items: InquiryItem[] = data ? data.groups[activeGroup] : [];

  return (
    <section className="ii-page" aria-label="Inquiries inbox">
      <header className="ii-header">
        <div>
          <span className="ii-kicker">They came to us</span>
          <h2>Inquiries inbox</h2>
          <p className="ii-subtitle">
            Inbound leads grouped by what needs action next. Companies waiting over 4 working hours
            notify Managers once.
          </p>
        </div>
        <div className="ii-actions">
          {isManager && !readOnly && (
            <button
              type="button"
              className="ii-btn ii-btn--primary"
              disabled={escalating}
              onClick={runEscalationCheck}
            >
              <AlertTriangle size={14} />
              {escalating ? 'Checking...' : 'Check overdue now'}
            </button>
          )}
          <button type="button" className="ii-btn" disabled={loading} onClick={load}>
            <RefreshCw size={14} />
            Refresh
          </button>
        </div>
      </header>

      {error && (
        <div className="ii-alert ii-alert--error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="ii-alert ii-alert--ok" role="status">
          {notice}
        </div>
      )}

      <div className="ii-tabs" role="tablist" aria-label="Inquiry groups">
        {inquiryGroupKeys.map((key) => {
          const count = data?.counts[key] ?? 0;
          const active = activeGroup === key;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={active}
              className={`ii-tab ${active ? 'ii-tab--active' : ''} ${key === 'overdue' && count > 0 ? 'ii-tab--warn' : ''}`}
              onClick={() => setActiveGroup(key)}
            >
              <span>{inquiryGroupLabels[key]}</span>
              <span className="ii-tab-count">{count}</span>
            </button>
          );
        })}
      </div>

      {loading && !data ? (
        <p className="ii-empty">Loading inquiries...</p>
      ) : items.length === 0 ? (
        <div className="ii-empty">
          <Inbox size={20} />
          <p>No companies in {inquiryGroupLabels[activeGroup]} right now.</p>
        </div>
      ) : (
        <div className="ii-table-wrap">
          <table className="ii-table">
            <thead>
              <tr>
                <th>Company</th>
                <th>Owner</th>
                <th>Stage</th>
                <th>Waiting</th>
                <th>Latest message</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.lead_id}>
                  <td>
                    <div className="ii-company-cell">
                      {onOpenLead ? (
                        <button
                          type="button"
                          className="ii-link"
                          onClick={() => onOpenLead(item.lead_id)}
                        >
                          {item.name}
                        </button>
                      ) : (
                        <strong>{item.name}</strong>
                      )}
                      {item.contacted_again && (
                        <span className="ii-badge ii-badge--repeat">
                          <RotateCcw size={11} />
                          Contacted us again
                          {item.contacted_again_count > 1 ? ` (${item.contacted_again_count})` : ''}
                        </span>
                      )}
                      {item.overdue && (
                        <span className="ii-badge ii-badge--overdue">
                          Overdue{item.escalated_at ? ' · Managers notified' : ''}
                        </span>
                      )}
                    </div>
                    {item.country && <div className="ii-meta">{item.country}</div>}
                  </td>
                  <td>{item.assigned_to_name || <span className="ii-muted">Unassigned</span>}</td>
                  <td>{stageLabels[item.stage] ?? item.stage}</td>
                  <td>{item.wait_label || <span className="ii-muted">—</span>}</td>
                  <td>
                    {item.latest_intake ? (
                      <div className="ii-detail">
                        {item.latest_intake.campaign_name && (
                          <span className="ii-campaign">{item.latest_intake.campaign_name}: </span>
                        )}
                        {item.latest_intake.detail || 'No message written'}
                      </div>
                    ) : (
                      <span className="ii-muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
