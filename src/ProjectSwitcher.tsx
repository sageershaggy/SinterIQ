import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, FolderOpen, Plus, Search } from 'lucide-react';
import type { Project } from '../shared/types';
import { filterProjects, nextMenuIndex } from '../shared/project-nav';
import './ProjectSwitcher.css';

/**
 * Top-right active project selector. Lets users switch projects from any view without
 * duplicating every project's navigation tree in the sidebar.
 */
export function ProjectSwitcher({
  projects,
  selected,
  admin,
  onSelect,
  onAllProjects,
  onCreateProject,
}: {
  projects: Project[];
  selected: Project | null;
  admin: boolean;
  onSelect: (project: Project) => void;
  onAllProjects: () => void;
  onCreateProject: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const menuId = useId();
  const showSearch = projects.length > 5;

  const filtered = useMemo(() => filterProjects(projects, query), [projects, query]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const items = () => [
      ...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []),
    ];
    if (showSearch) {
      searchInput.current?.focus();
    } else {
      const activeItem = root.current?.querySelector<HTMLElement>(
        '[role="menuitem"][aria-current="true"]',
      );
      (activeItem ?? items()[0])?.focus();
    }

    const onOutside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        trigger.current?.focus();
        return;
      }
      if (event.key === 'Tab') {
        setOpen(false);
        return;
      }
      const inSearch = document.activeElement === searchInput.current;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const list = items();
        if (!list.length) return;
        event.preventDefault();
        const current = inSearch ? -1 : list.indexOf(document.activeElement as HTMLElement);
        const next = nextMenuIndex(current, list.length, event.key);
        if (next >= 0) list[next]?.focus();
      } else if (!inSearch && (event.key === 'Home' || event.key === 'End')) {
        const list = items();
        if (!list.length) return;
        event.preventDefault();
        const current = list.indexOf(document.activeElement as HTMLElement);
        const next = nextMenuIndex(current, list.length, event.key);
        if (next >= 0) list[next]?.focus();
      }
    };

    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, showSearch]);

  const choose = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  const triggerText = selected ? selected.name : projects.length > 0 ? 'Select project' : 'No projects';

  return (
    <div className="project-switcher" ref={root}>
      <button
        ref={trigger}
        type="button"
        className={
          'project-switcher-trigger' +
          (selected ? ' has-project' : '') +
          (open ? ' is-open' : '')
        }
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={selected ? `Active project: ${selected.name}. Switch project` : 'Switch project'}
        onClick={() => setOpen((value) => !value)}
      >
        <span
          className={'project-switcher-dot' + (selected ? ' is-active' : '')}
          aria-hidden="true"
        />
        <span className="project-switcher-name">{triggerText}</span>
        <ChevronDown size={14} className={open ? 'is-open' : ''} aria-hidden="true" />
      </button>

      {open && (
        <div
          id={menuId}
          className="project-switcher-menu"
          role="menu"
          aria-label="Switch project"
        >
          <div className="project-switcher-header" role="none">
            <span>Projects</span>
            <span className="project-switcher-total">{projects.length}</span>
          </div>

          {showSearch && (
            <div className="project-switcher-search" role="none">
              <Search size={14} aria-hidden="true" />
              <input
                ref={searchInput}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Filter projects…"
                aria-label="Filter projects"
              />
            </div>
          )}

          <div className="project-switcher-list" role="none">
            {projects.length === 0 ? (
              <p className="project-switcher-empty" role="none">
                No projects in this workspace yet.
              </p>
            ) : filtered.length === 0 ? (
              <p className="project-switcher-empty" role="none">
                No projects match “{query.trim()}”.
              </p>
            ) : (
              filtered.map((item) => {
                const isSelected = selected?.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    aria-current={isSelected ? 'true' : undefined}
                    className={'project-switcher-item' + (isSelected ? ' is-selected' : '')}
                    onClick={choose(() => onSelect(item))}
                  >
                    <span className="project-switcher-item-main">
                      <span
                        className={'project-switcher-dot' + (isSelected ? ' is-active' : '')}
                        aria-hidden="true"
                      />
                      <span className="project-switcher-item-name">{item.name}</span>
                    </span>
                    <span className="project-switcher-item-meta">
                      <span
                        className="project-switcher-counts"
                        title={`${item.qualified_count} qualified of ${item.lead_count} leads`}
                      >
                        {item.qualified_count} / {item.lead_count}
                      </span>
                      <span className="project-switcher-check" aria-hidden="true">
                        {isSelected && <Check size={14} />}
                      </span>
                    </span>
                  </button>
                );
              })
            )}
          </div>

          <div className="project-switcher-footer" role="none">
            <button
              type="button"
              role="menuitem"
              className="project-switcher-action"
              onClick={choose(onAllProjects)}
            >
              <FolderOpen size={15} aria-hidden="true" />
              <span>All projects</span>
              <span className="project-switcher-action-count">{projects.length}</span>
            </button>
            {admin && (
              <button
                type="button"
                role="menuitem"
                className="project-switcher-action is-primary"
                onClick={choose(onCreateProject)}
              >
                <Plus size={15} aria-hidden="true" />
                <span>New project</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
