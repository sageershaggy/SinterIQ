import { ProjectChip } from './ProjectBadge';
import { TipButton } from './ui/InfoTip';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUpRight,
  Bell,
  BookOpen,
  CheckCheck,
  FileUp,
  Globe,
  Mail,
  PhoneCall,
  ScanLine,
  Sparkles,
  UserPlus,
} from 'lucide-react';
import type { NotificationFeed, NotificationItem } from '../shared/notifications';
import { api, cancelRequest, date, endRequest, json, startRequest } from './api';
import { leadLink, type LeadSection, type LeadTab } from './navigation';
import { Alert, Badge, EmptyState, ListLoadError, Spinner } from './ui';
import { useViewAs } from './ViewAs';
import './Notifications.css';

/** Where a lead notification opens. */
const leadTarget = (kind: string): { tab: LeadTab; section?: LeadSection } =>
  kind === 'qualification'
    ? { tab: 'qualification', section: 'reasoning' }
    : kind === 'assignment' || kind === 'call'
      ? { tab: 'outreach', section: 'calls' }
      : kind === 'email' || kind === 'outcome'
        ? { tab: 'outreach', section: 'email' }
        : { tab: 'profile' };
/** Project updates open the screen they are about. */
function href(item: NotificationItem) {
  if (item.scope === 'lead' && item.lead_id) {
    const target = leadTarget(item.kind);
    return leadLink(item.project_id, item.lead_id, target.tab, false, target.section);
  }
  if (item.kind === 'qualification_budget') return '#settings?section=ai-cost';
  if (item.kind === 'worker_stuck') return '#settings?section=ai-workers';
  if (item.kind === 'sending_check') return '#settings?section=mailboxes';
  if (item.kind === 'daily_share_empty') return `#projects/${item.project_id}/assign-rules`;
  const view = item.kind.startsWith('training')
    ? 'training'
    : item.kind === 'leads_imported' || item.kind === 'qualification_job'
      ? 'leads'
      : item.kind === 'campaign_cap'
        ? 'campaigns'
        : item.kind === 'mailbox_paused'
          ? 'mailbox'
          : 'overview';
  return `#projects/${item.project_id}/${view}`;
}
function icon(kind: string): ReactNode {
  if (kind === 'training_draft') return <Sparkles size={15} />;
  if (kind.startsWith('training')) return <BookOpen size={15} />;
  if (kind === 'leads_imported') return <FileUp size={15} />;
  if (kind === 'research') return <Globe size={15} />;
  if (kind === 'email' || kind === 'outcome') return <Mail size={15} />;
  if (kind === 'assignment' || kind === 'call') return <PhoneCall size={15} />;
  if (kind === 'created') return <UserPlus size={15} />;
  return <ScanLine size={15} />;
}

export function Notifications({ refresh }: { refresh: number }) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [items, setItems] = useState<NotificationItem[]>([]),
    [unread, setUnread] = useState(0),
    [loaded, setLoaded] = useState(false),
    [loadError, setLoadError] = useState('');
  const [open, setOpen] = useState(false),
    [error, setError] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const activeReq = useRef<AbortController | null>(null);
  async function load(force = false) {
    if (activeReq.current && !force) return;
    const controller = startRequest(activeReq);
    try {
      const result = await api<NotificationFeed>('/notifications', { signal: controller.signal });
      if (!controller.signal.aborted && activeReq.current === controller) {
        setItems(result.items);
        setUnread(result.unread);
        setLoaded(true);
        setLoadError('');
      }
    } catch (e) {
      if (!controller.signal.aborted && activeReq.current === controller) {
        setLoadError((e as Error).message);
      }
    } finally {
      endRequest(activeReq, controller);
    }
  }
  useEffect(() => {
    void load(true);
    const timer = setInterval(() => {
      if (!document.hidden) void load(false);
    }, 30000);
    return () => {
      clearInterval(timer);
      cancelRequest(activeReq);
    };
  }, [refresh]);
  useEffect(() => {
    if (!open) return;
    void load();
    const outside = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        root.current?.querySelector('button')?.focus();
      }
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  async function post(url: string, body: object = {}) {
    setError('');
    try {
      await api(url, { method: 'POST', body: json(body) });
      await load(true);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  /** Reading a row reads every identical notification it stands for. */
  const markRead = (item: NotificationItem) =>
    post(
      item.scope === 'project'
        ? `/notifications/project/${item.id}/read`
        : `/notifications/${item.id}/read`,
    );
  /** Up to the newest row of each kind on screen, so anything arriving meanwhile stays new. */
  function markAll() {
    const newest = (scope: NotificationItem['scope']) =>
      Math.max(0, ...items.filter((item) => item.scope === scope).map((item) => item.id));
    const lead = newest('lead'),
      project = newest('project');
    void post('/notifications/read', {
      ...(lead ? { through_id: lead } : {}),
      ...(project ? { through_project_id: project } : {}),
    });
  }
  return (
    <div className="notifications" ref={root}>
      <button
        className="icon-button notification-bell"
        aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
        aria-expanded={open}
        aria-controls="notifications-panel"
        onClick={() => setOpen(!open)}
      >
        <Bell size={19} />
        {unread > 0 && <span className="notification-count">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <section
          id="notifications-panel"
          className="notification-panel"
          aria-label="Recent notifications"
        >
          <div className="section-title">
            <h3>
              Updates{' '}
              {loaded && <Badge tone={unread ? 'warning' : 'neutral'}>{unread} unread</Badge>}
            </h3>
            <TipButton
              tip="Mark all your notifications as read."
              className="text-button"
              disabled={readOnly || !unread || !items.length}
              title={readOnly ? readOnlyTip : undefined}
              onClick={markAll}
            >
              <CheckCheck size={15} />
              Mark all read
            </TipButton>
          </div>
          {error && <Alert>{error}</Alert>}
          {loadError && (
            <ListLoadError
              what="notifications"
              error={loadError}
              onRetry={() => void load(true)}
            />
          )}
          {!loaded && !loadError ? (
            <Spinner text="Loading updates…" />
          ) : !items.length && !loadError ? (
            <EmptyState title="No updates yet">
              Training, imports, research, assignments and email updates will appear here.
            </EmptyState>
          ) : null}
          <div className="notification-list">
            {items.map((item) => (
              <a
                key={item.scope + item.id}
                className={'notification-item ' + (item.unread ? 'is-unread' : '')}
                href={href(item)}
                onClick={() => {
                  if (!readOnly) void markRead(item);
                  setOpen(false);
                }}
              >
                <span className="notification-dot" />
                <span className="notification-icon" aria-hidden="true">
                  {icon(item.kind)}
                </span>
                <div>
                  <strong>
                    {item.title}
                    {item.count > 1 && (
                      <span
                        className="notification-repeat"
                        title={`${item.count} identical updates since ${date(item.first_at)}`}
                      >
                        ×{item.count}
                      </span>
                    )}
                  </strong>
                  <small>
                    {item.kind === 'sending_check' ? 'Workspace' : <ProjectChip id={item.project_id} name={item.project_name} />} · {date(item.created_at)}
                    {item.count > 1 && item.unread > 0 && item.unread < item.count
                      ? ` · ${item.unread} new`
                      : ''}
                  </small>
                </div>
                <ArrowUpRight size={16} />
              </a>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
