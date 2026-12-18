import { TipButton } from './ui/InfoTip';
import { useEffect, useState } from 'react';
import { ClipboardList } from 'lucide-react';
import type { CriteriaTemplate } from '../shared/types';
import { api } from './api';
import { Alert, EmptyState, Modal, Spinner } from './ui';
import './CriteriaTemplates.css';

/**
 * Picks one of the qualification criteria documents shipped with the app and adds it to the
 * project's source library. It lands as an ordinary training document: Train AI reads it into
 * draft rules, and publishing stays a separate, explicit step.
 */
export function CriteriaTemplatePicker({
  busy,
  error,
  onClose,
  onAdd,
}: {
  busy: boolean;
  error: string;
  onClose: () => void;
  onAdd: (template: string) => void;
}) {
  const [templates, setTemplates] = useState<CriteriaTemplate[] | null>(null),
    [loadError, setLoadError] = useState(''),
    [chosen, setChosen] = useState('');
  useEffect(() => {
    let cancelled = false;
    api<CriteriaTemplate[]>('/criteria-templates')
      .then((list) => {
        if (cancelled) return;
        setTemplates(list);
        setChosen(list[0]?.id || '');
      })
      .catch((e) => {
        if (!cancelled) setLoadError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <Modal title="Add a qualification criteria document" onClose={onClose}>
      <div className="form-stack">
        <p className="muted">
          Add a criteria document to the source library. Run Train AI to draft rules, then review
          and publish them.
        </p>
        {(loadError || error) && <Alert>{loadError || error}</Alert>}
        {!templates ? (
          !loadError && <Spinner text="Loading criteria documents…" />
        ) : !templates.length ? (
          <EmptyState title="No criteria documents are installed on this server." />
        ) : (
          <div className="criteria-template-list" role="radiogroup" aria-label="Criteria documents">
            {templates.map((template) => (
              <label
                key={template.id}
                className={'criteria-template' + (chosen === template.id ? ' is-chosen' : '')}
              >
                <input
                  type="radio"
                  name="criteria-template"
                  value={template.id}
                  checked={chosen === template.id}
                  onChange={() => setChosen(template.id)}
                />
                <span>
                  <strong>{template.title}</strong>
                  {template.summary && <small>{template.summary}</small>}
                </span>
              </label>
            ))}
          </div>
        )}
        <div className="form-actions">
          <button className="button secondary" type="button" onClick={onClose}>
            Cancel
          </button>
          <TipButton
            tip="Add these criteria to your training rules."
            className="button primary"
            type="button"
            disabled={busy || !chosen}
            onClick={() => onAdd(chosen)}
          >
            {busy ? (
              <Spinner text="Adding…" />
            ) : (
              <>
                <ClipboardList size={16} />
                Add to library
              </>
            )}
          </TipButton>
        </div>
      </div>
    </Modal>
  );
}
