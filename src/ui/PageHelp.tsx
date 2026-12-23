import { useEffect, useId, useRef, useState } from 'react';
import { BookOpen, ChevronDown, HelpCircle } from 'lucide-react';
import { useGuides } from '../GuideContext';
import { pageHelp, type PageHelpEntry, type PageHelpId } from '../../shared/page-help';
import { roleLabels, type Role } from '../../shared/roles';
import { useViewAs } from '../viewAsContext';

export interface PageHelpProps {
  id: PageHelpId;
  entry?: PageHelpEntry;
  /** Optional explicit role (defaults to the active viewer's effective role). */
  role?: Role;
  /** Compact inline styling for nested tabs, sub-views, or side panels. */
  compact?: boolean;
  /** Only for unit tests verifying expanded markup; always false in app pages. */
  defaultOpen?: boolean;
  className?: string;
}

export function PageHelp({
  id,
  entry = pageHelp[id],
  role,
  compact = false,
  defaultOpen = false,
  className,
}: PageHelpProps) {
  const { mode } = useGuides();
  const { effectiveUser } = useViewAs();
  const activeRole = role ?? effectiveUser.role;
  const [open, setOpen] = useState(defaultOpen);
  const prevId = useRef(id);
  const panelId = useId();

  // Always collapse again whenever the user switches to a different page or sub-page.
  useEffect(() => {
    if (prevId.current !== id) {
      prevId.current = id;
      setOpen(false);
    }
  }, [id]);

  const roleNote = entry.roles?.[activeRole];

  return (
    <section
      className={
        'ui-page-help' +
        (compact ? ' is-compact' : '') +
        (open ? ' is-open' : '') +
        (className ? ' ' + className : '')
      }
      data-page-help={id}
      aria-label={`Help for ${entry.title}`}
    >
      <button
        type="button"
        className="ui-page-help-toggle"
        data-readonly-allow="1"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }
        }}
      >
        <HelpCircle size={15} className="ui-page-help-icon" aria-hidden="true" />
        <span className="ui-page-help-label">How this page works</span>
        <span className="ui-page-help-preview">{entry.short}</span>
        <ChevronDown
          size={15}
          className={'ui-page-help-chevron' + (open ? ' is-open' : '')}
          aria-hidden="true"
        />
      </button>
      <div id={panelId} className="ui-page-help-body" hidden={!open}>
        {open && (
          <div className="ui-page-help-inner">
            <div className="ui-page-help-block">
              <strong>What it does</strong>
              <p>{entry.what}</p>
            </div>
            <div className="ui-page-help-block">
              <strong>How to use it</strong>
              <ol className="ui-page-help-steps">
                {entry.how.map((step, index) => (
                  <li key={index}>{step}</li>
                ))}
              </ol>
            </div>
            {roleNote && (
              <p className="ui-page-help-role" data-role-note={activeRole}>
                <strong>{roleLabels[activeRole]} note:</strong> {roleNote}
              </p>
            )}
            {entry.guide && mode !== 'off' && (
              <p className="ui-page-help-guide-wrap">
                <a
                  className="ui-page-help-guide"
                  href={entry.guide.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-readonly-allow="1"
                >
                  <BookOpen size={13} aria-hidden="true" />
                  <span>Team Guide Book: {entry.guide.label}</span>
                </a>
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
