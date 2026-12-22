import { useEffect, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import type { AssistantMember, AssistantMembersResponse } from '../../shared/project-ai';
import { roleLabels } from '../../shared/roles';
import type { Project } from '../../shared/types';
import { api, json } from '../api';
import { Alert, Badge, EmptyState, Spinner } from '../ui';
import { AuditActivity, type ActivityPage } from './AuditActivity';
import { AuditHelp, AuditTip } from './AuditHelp';

interface ToolSettings {
  assistant_send_enabled: boolean;
  off: boolean;
  daily_limit: number;
}

interface AuditResponse extends ActivityPage {
  settings: ToolSettings;
  blocked: number[];
}

export function dailyLimit(input: string) {
  const value = Number(input);
  return /^\d+$/.test(input) && value >= 50 && value <= 5000 ? value : null;
}

export function AuditSettings() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectId, setProjectId] = useState(0);
  const [data, setData] = useState<{ members: AssistantMember[]; audit: AuditResponse } | null>(
    null,
  );
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      if (!projectId) {
        const active = (await api<Project[]>('/projects', { signal })).filter(
          (p) => !p.archived_at,
        );
        if (signal.aborted) return;
        setProjects(active);
        if (active.length) setProjectId(active[0].id);
        return;
      }
      const path = `/projects/${projectId}/assistant`;
      const [team, audit] = await Promise.all([
        api<AssistantMembersResponse>(path + '/members', { signal }),
        api<AuditResponse>(path + '/audit', { signal }),
      ]);
      if (!signal.aborted) setData({ members: team.members, audit });
    }
    load().catch((e) => {
      if (!signal.aborted) setError(e.message);
    });
    return () => controller.abort();
  }, [projectId, attempt]);

  return (
    <section className="panel assistant-audit" aria-labelledby="assistant-tools-heading">
      <div className="section-title">
        <h2 id="assistant-tools-heading">
          <SlidersHorizontal size={19} aria-hidden="true" />
          Assistant tools
        </h2>
      </div>
      <AuditHelp />
      {projects && projects.length > 0 && (
        <div>
          <div className="ui-action-tip">
            <label htmlFor="assistant-project">Project</label>
            <AuditTip text="Choose the project for both tools and activity." />
          </div>
          <select
            id="assistant-project"
            value={projectId}
            disabled={saving}
            onChange={(e) => {
              setData(null);
              setError('');
              setProjectId(Number(e.target.value));
            }}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {error ? (
        <div>
          <Alert>{error}</Alert>
          <span className="ui-action-tip">
            <button
              type="button"
              className="button secondary small"
              onClick={() => {
                setError('');
                setAttempt((n) => n + 1);
              }}
            >
              Retry
            </button>
            <AuditTip text="Try loading Assistant settings and activity again." />
          </span>
        </div>
      ) : projects?.length === 0 ? (
        <EmptyState title="No active projects." />
      ) : data ? (
        <div key={projectId} className="assistant-audit-content">
          <AuditControls
            projectId={projectId}
            members={data.members}
            initial={data.audit}
            saving={saving}
            setSaving={setSaving}
          />
          <AuditActivity projectId={projectId} members={data.members} initial={data.audit} />
        </div>
      ) : (
        <Spinner text="Loading Assistant tools…" />
      )}
    </section>
  );
}

export function AuditControls({
  projectId,
  members,
  initial,
  saving,
  setSaving,
}: {
  projectId: number;
  members: AssistantMember[];
  initial: Pick<AuditResponse, 'settings' | 'blocked'>;
  saving: boolean;
  setSaving: (saving: boolean) => void;
}) {
  const [settings, setSettings] = useState(initial.settings);
  const [blocked, setBlocked] = useState(initial.blocked);
  const [limit, setLimit] = useState(String(settings.daily_limit));
  const [feedback, setFeedback] = useState<{
    target: number | 'tools' | 'limit';
    message: string;
    error?: boolean;
  } | null>(null);
  const value = dailyLimit(limit);
  const path = `/projects/${projectId}/assistant`;

  async function save(
    change: Partial<ToolSettings> | { member: AssistantMember; blocked: boolean },
  ) {
    if (saving) return;
    setSaving(true);
    const target =
      'member' in change
        ? change.member.id
        : 'off' in change || 'assistant_send_enabled' in change
          ? 'tools'
          : 'limit';
    setFeedback({ target, message: 'Saving…' });
    try {
      if ('member' in change) {
        const { member } = change;
        const result = await api<{ blocked: boolean }>(`${path}/members/${member.id}/block`, {
          method: 'PUT',
          body: json({ blocked: change.blocked }),
        });
        setBlocked((ids) =>
          result.blocked ? [...ids, member.id] : ids.filter((id) => id !== member.id),
        );
        setFeedback({
          target,
          message: result.blocked ? 'Assistant turned off.' : 'Block removed.',
        });
      } else {
        const result = await api<ToolSettings>(path + '/tools', {
          method: 'PUT',
          body: json(change),
        });
        setSettings(result);
        if (change.daily_limit !== undefined || limit === String(settings.daily_limit)) {
          setLimit(String(result.daily_limit));
        }
        setFeedback({
          target,
          message: target === 'limit' ? 'Daily limit saved.' : 'Project switch saved.',
        });
      }
    } catch (e) {
      setFeedback({ target, error: true, message: (e as Error).message });
    } finally {
      setSaving(false);
    }
  }

  const status =
    feedback &&
    (feedback.error ? (
      <Alert>{feedback.message}</Alert>
    ) : (
      <span role="status" className="muted">
        {feedback.message}
      </span>
    ));

  return (
    <>
      <div className="ui-action-tip">
        <label className="checkbox-label">
          <input
            type="checkbox"
            role="switch"
            checked={!settings.off}
            disabled={saving}
            onChange={(e) => void save({ off: !e.target.checked })}
          />
          Enable tools for this project
        </label>
        <AuditTip text="Switch tools on or off for everyone in this project immediately." />
      </div>
      <div className="ui-action-tip">
        <label className="checkbox-label">
          <input
            type="checkbox"
            role="switch"
            checked={settings.assistant_send_enabled}
            disabled={saving}
            onChange={(e) => void save({ assistant_send_enabled: e.target.checked })}
          />
          Allow sending from Ask IMT
        </label>
        <AuditTip text="Managers and assigned BDAs can confirm emails for this project. Each queued email has ten minutes for Undo." />
      </div>
      {feedback?.target === 'tools' && status}
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (value !== null && value !== settings.daily_limit) void save({ daily_limit: value });
        }}
      >
        <div className="ui-action-tip">
          <label htmlFor="assistant-daily-limit">Daily tool limit per person</label>
          <AuditTip text="Each person can run this many tools per project day." />
        </div>
        <div className="assistant-audit-row">
          <input
            id="assistant-daily-limit"
            type="number"
            min={50}
            max={5000}
            step={1}
            required
            value={limit}
            disabled={saving}
            aria-invalid={value === null}
            aria-describedby="assistant-limit-hint"
            onChange={(e) => {
              setLimit(e.target.value);
              if (feedback?.target === 'limit') setFeedback(null);
            }}
          />
          <span className="ui-action-tip">
            <button
              className="button primary small"
              type="submit"
              disabled={saving || value === null || value === settings.daily_limit}
            >
              Save limit
            </button>
            <AuditTip text="Apply this daily limit to the selected project." />
          </span>
        </div>
        <small id="assistant-limit-hint" role={value === null ? 'alert' : undefined}>
          {value === null
            ? 'Enter a whole number from 50 to 5,000.'
            : '50 to 5,000 runs. Default is 300.'}
        </small>
      </form>
      {feedback?.target === 'limit' && status}
      <div>
        <h3>People</h3>
        <p className="muted">
          Switches save immediately. Removing a block keeps project permissions in place.
        </p>
        {members.map((member) => {
          const off = blocked.includes(member.id);
          return (
            <div key={member.id} className="assistant-audit-row assistant-audit-person">
              <span>
                {member.name} · {roleLabels[member.role]}{' '}
                {off ? (
                  <Badge tone="warning">Off</Badge>
                ) : (
                  !member.allowed && <Badge>No access</Badge>
                )}
              </span>
              <span className="ui-action-tip">
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    role="switch"
                    checked={off}
                    disabled={saving}
                    aria-label={`Turn off Assistant for ${member.name}`}
                    onChange={(e) => void save({ member, blocked: e.target.checked })}
                  />
                  Turn off Assistant
                </label>
                <AuditTip
                  text={`Block or unblock Assistant for ${member.name} in this project only.`}
                />
              </span>
              {feedback?.target === member.id && status}
            </div>
          );
        })}
      </div>
    </>
  );
}
