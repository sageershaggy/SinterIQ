import { TipButton } from './ui/InfoTip';
import { ActionWithTip, Alert, Badge, DataTable, EmptyState, ListLoadError, PageHeader, PageHelp, Spinner, Tabs } from './ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, AlertTriangle, Inbox, RotateCcw } from 'lucide-react';
import { pageHelp } from '../shared/page-help';
import { api, cancelRequest, endRequest, startRequest } from './api';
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
import './WorkspaceLists.css';

interface InquiriesInboxProps {
  projectId: number;
  user: User;
  readOnly?: boolean;
  onOpenLead?: (leadId: number) => void;
}

export function InquiriesInbox({
  projectId,
  user,
  readOnly = false,
  onOpenLead,
}: InquiriesInboxProps) {
  const isManager = user.role === 'admin';
  const [rawData, setData] = useState<InquiriesInboxResponse | null>(null);
  const [loadedProject, setLoadedProject] = useState<number | null>(null);
  const data = loadedProject === projectId ? rawData : null;
  const [activeGroup, setActiveGroup] = useState<InquiryGroupKey>('overdue');
  const [loading, setLoading] = useState(true);
  const [escalating, setEscalating] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const activeReq = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    const controller = startRequest(activeReq);
    setLoading(true);
    setLoadError('');
    try {
      const res = await api<InquiriesInboxResponse>(`/projects/${projectId}/inquiries`, {
        signal: controller.signal,
      });
      if (activeReq.current !== controller) return;
      setData(res);
      setLoadedProject(projectId);
    } catch (err) {
      if (!controller.signal.aborted && activeReq.current === controller)
        setLoadError((err as Error).message);
    } finally {
      if (endRequest(activeReq, controller)) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
    return () => cancelRequest(activeReq);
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
      <PageHeader
        icon={<Inbox size={20} />}
        object="They came to us"
        title="Inquiries inbox"
        helpId="inquiries"
        helpRole={user.role}
        meta="Managers are notified once when a company waits over 4 working hours."
        actions={
          <>
            {isManager && !readOnly && (
              <ActionWithTip id="inquiries.check_overdue">
                <button
                  type="button"
                  className="button primary"
                  disabled={escalating}
                  onClick={runEscalationCheck}
                >
                  <AlertTriangle size={14} />
                  {escalating ? 'Checking...' : 'Check overdue now'}
                </button>
              </ActionWithTip>
            )}
            <ActionWithTip id="inquiries.refresh">
              <button type="button" className="button secondary" disabled={loading} onClick={load}>
                <RefreshCw size={14} />
                Refresh
              </button>
            </ActionWithTip>
          </>
        }
      />

      {error && <Alert>{error}</Alert>}
      {loadError && data && (
        <ListLoadError what="inquiries" error={loadError} onRetry={() => void load()} />
      )}
      {notice && (
        <div className="ii-alert ii-alert--ok" role="status">
          {notice}
        </div>
      )}

      <Tabs
        label="Inquiry groups"
        value={activeGroup}
        onChange={(id) => setActiveGroup(id as InquiryGroupKey)}
        tabs={inquiryGroupKeys.map((key) => ({
          id: key,
          label: data
            ? inquiryGroupLabels[key] + ' (' + data.counts[key] + ')'
            : inquiryGroupLabels[key],
          hint: pageHelp[`inquiries:${key}`].short,
          content:
            key !== activeGroup ? null : (
              <>
                <PageHelp id={`inquiries:${key}`} role={user.role} compact />
                {loading && !data ? (
                  <Spinner text="Loading inquiries..." />
                ) : loadError && !data ? (
                  <ListLoadError what="inquiries" error={loadError} onRetry={() => void load()} />
                ) : items.length === 0 ? (
                  <EmptyState
                    icon={<Inbox size={20} />}
                    title={`No companies in ${inquiryGroupLabels[activeGroup]} right now.`}
                  />
                ) : (
                  <DataTable
                    label="Inquiries"
                    className="workspace-list ii-table-wrap ii-table"
                    head={
                      <>
                        <th>Company</th>
                        <th>Owner</th>
                        <th>Stage</th>
                        <th>Waiting</th>
                        <th>Latest message</th>
                      </>
                    }
                  >
                    {items.map((item) => (
                      <tr key={item.lead_id}>
                        <td data-label="Company">
                          <div className="ii-company-cell">
                            {onOpenLead ? (
                              <TipButton
                                tip="Open this company to review its inquiry."
                                type="button"
                                className="ii-link"
                                onClick={() => onOpenLead(item.lead_id)}
                              >
                                {item.name}
                              </TipButton>
                            ) : (
                              <strong>{item.name}</strong>
                            )}
                            {item.contacted_again && (
                              <Badge tone="warning">
                                <RotateCcw size={11} />
                                Contacted us again
                                {item.contacted_again_count > 1
                                  ? ` (${item.contacted_again_count})`
                                  : ''}
                              </Badge>
                            )}
                            {item.overdue && (
                              <Badge tone="negative">
                                Overdue{item.escalated_at ? ' · Managers notified' : ''}
                              </Badge>
                            )}
                          </div>
                          {item.country && <div className="ii-meta">{item.country}</div>}
                        </td>
                        <td data-label="Owner">
                          {item.assigned_to_name || <span className="ii-muted">Unassigned</span>}
                        </td>
                        <td data-label="Stage">{stageLabels[item.stage] ?? item.stage}</td>
                        <td data-label="Waiting">
                          {item.wait_label || <span className="ii-muted">Not set</span>}
                        </td>
                        <td data-label="Latest message">
                          {item.latest_intake ? (
                            <div className="ii-detail">
                              {item.latest_intake.campaign_name && (
                                <span className="ii-campaign">
                                  {item.latest_intake.campaign_name}:{' '}
                                </span>
                              )}
                              {item.latest_intake.detail || 'No message written'}
                            </div>
                          ) : (
                            <span className="ii-muted">Not set</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </DataTable>
                )}
              </>
            ),
        }))}
      />
    </section>
  );
}
