import { useContext, useEffect, useState } from 'react';
import { BriefLauncher } from './CompanyBrief';
import { api } from '../api';
import { ActionWithTip, Alert, Badge } from '../ui';
import type { Project } from '../../shared/types';

export function CoachDocument({ id, disabled }: { id: number; disabled: boolean }) {
  const launcher = useContext(BriefLauncher);
  if (!launcher) return null;
  return (
    <ActionWithTip id="training.coach_doc">
      <button
        type="button"
        className="text-button"
        disabled={disabled}
        aria-controls="assistant-panel"
        title="Send the text of this document and the saved draft rules to the AI coach"
        onClick={() =>
          launcher.launch({ company_id: null, text: 'Build training from source #' + id })
        }
      >
        Draft rules from this document with AI
      </button>
    </ActionWithTip>
  );
}

export function Coach({
  project,
  manager,
  disabled,
}: {
  project: Project;
  manager: boolean;
  disabled: boolean;
}) {
  const launcher = useContext(BriefLauncher);
  const [request, setRequest] = useState('');
  const [flags, setFlags] = useState<number[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    api<number[]>('/projects/' + project.id + '/training/must-have', { signal: c.signal })
      .then((ids) => {
        if (!c.signal.aborted) {
          setFailed(false);
          setFlags(ids);
        }
      })
      .catch(() => {
        if (!c.signal.aborted) setFailed(true);
      });
    return () => c.abort();
  }, [project.id, project.revision]);
  return (
    <>
      {failed && <Alert>Could not load must-have flags.</Alert>}
      {!!flags.length && (
        <div>
          <Badge tone="warning">Must have</Badge> For review only. Each criterion still counts
          equally.
          <ul>
            {flags.map((n) => (
              <li key={n}>
                #{n} · {project.rubric.criteria[n - 1]}
              </li>
            ))}
          </ul>
        </div>
      )}
      {manager && launcher && (
        <details className="panel">
          <summary>Training coach</summary>
          <p>
            Review the saved rules, describe your ideal customer or choose a document in the source
            library. The assistant receives the rules and any document you select.
          </p>
          {disabled && <p>Finish saving your edits before asking the coach.</p>}
          <ActionWithTip id="training.coach_review">
            <button
              className="button small"
              type="button"
              disabled={disabled || !project.rubric.criteria.length}
              onClick={() => launcher.launch({ company_id: null, text: 'Review my training rules' })}
            >
              Review saved rules
            </button>
          </ActionWithTip>
          <label>
            Describe your customer or a change to a rule
            <textarea
              rows={3}
              maxLength={3900}
              value={request}
              placeholder="Find distributors that list rotary pumps. Mark this as a must have."
              onChange={(e) => setRequest(e.target.value)}
            />
          </label>
          <ActionWithTip id="training.coach_propose">
            <button
              className="button small"
              type="button"
              disabled={disabled || !request.trim()}
              onClick={() =>
                launcher.launch({
                  company_id: null,
                  text: 'Draft training rules from this description: ' + request,
                })
              }
            >
              Propose draft rules
            </button>
          </ActionWithTip>
        </details>
      )}
    </>
  );
}
