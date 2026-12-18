import { TipButton } from './ui/InfoTip';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, FolderOpen, Plus, Search } from 'lucide-react';
import type { Project } from '../shared/types';
import { filterProjects, nextMenuIndex } from '../shared/project-nav';
import './ProjectSwitcher.css';

/**
 * Active project selector. Sits at the top of the sidebar's project section and renders its
 * menu in a body portal with fixed viewport positioning so scrolling inside the sidebar never
 * clips the dropdown.
 */
export function ProjectSwitcher({
  projects,
  selected,
  admin,
  onSelect,
  onAllProjects,
  onCreateProject,
  variant = 'sidebar',
}: {
  projects: Project[];
  selected: Project | null;
  admin: boolean;
  onSelect: (project: Project) => void;
  onAllProjects: () => void;
  onCreateProject: () => void;
  variant?: 'header' | 'sidebar';
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const menuId = useId();
  const showSearch = projects.length > 5;

  const filtered = useMemo(() => filterProjects(projects, query), [projects, query]);

  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(296, vw - 24);
      const preferredLeft = variant === 'sidebar' ? rect.left : rect.right - width;
      const left = Math.max(12, Math.min(preferredLeft, vw - width - 12));
      const spaceBelow = vh - rect.bottom - 12;
      const spaceAbove = rect.top - 12;
      if (spaceBelow < 240 && spaceAbove > spaceBelow) {
        setMenuStyle({
          position: 'fixed',
          left,
          bottom: Math.max(12, vh - rect.top + 6),
          width,
          maxHeight: Math.max(180, spaceAbove - 6),
        });
      } else {
        setMenuStyle({
          position: 'fixed',
          left,
          top: rect.bottom + 6,
          width,
          maxHeight: Math.max(180, spaceBelow - 6),
        });
      }
    };
    position();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open, variant]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const items = () => [
      ...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []),
    ];
    const frame = window.requestAnimationFrame(() => {
      if (showSearch) {
        searchInput.current?.focus();
      } else {
        const activeItem = menuRef.current?.querySelector<HTMLElement>(
          '[role="menuitem"][aria-current="true"]',
        );
        (activeItem ?? items()[0])?.focus();
      }
    });

    const onOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!root.current?.contains(target) && !menuRef.current?.contains(target)) {
        setOpen(false);
      }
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
      window.cancelAnimationFrame(frame);
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, showSearch]);

  const choose = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  const triggerText = selected
    ? selected.name
    : projects.length > 0
      ? 'Select project'
      : 'No projects';

  const menu = open ? (
    <div
      ref={menuRef}
      id={menuId}
      className="project-switcher-menu"
      style={menuStyle}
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
              <TipButton
                tip="Switch to this project."
                key={item.id}
                type="button"
                role="menuitem"
                data-readonly-allow="1"
                aria-current={isSelected ? 'true' : undefined}
                className={'project-switcher-item' + (isSelected ? ' is-selected' : '')}
                onClick={choose(() => onSelect(item))}
              >
                <span className="project-switcher-item-main">
                  <span
                    className={'project-switcher-dot' + (isSelected ? ' is-active' : '')}
                    aria-hidden="true"
                  />
                  <span className="project-switcher-item-name">{item.name}{item.archived_at ? ' (Archived)' : ''}</span>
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
              </TipButton>
            );
          })
        )}
      </div>

      <div className="project-switcher-footer" role="none">
        <TipButton
          tip="Browse your accessible projects."
          type="button"
          role="menuitem"
          data-readonly-allow="1"
          className="project-switcher-action"
          onClick={choose(onAllProjects)}
        >
          <FolderOpen size={15} aria-hidden="true" />
          <span>Projects</span>
          <span className="project-switcher-action-count">{projects.length}</span>
        </TipButton>
        {admin && (
          <TipButton
            tip="Start a new workspace project."
            type="button"
            role="menuitem"
            className="project-switcher-action is-primary"
            onClick={choose(onCreateProject)}
          >
            <Plus size={15} aria-hidden="true" />
            <span>New project</span>
          </TipButton>
        )}
      </div>
    </div>
  ) : null;

  return (
    <div className={'project-switcher' + (variant === 'sidebar' ? ' is-sidebar' : '')} ref={root}>
      <TipButton
        tip="Choose the project to work in."
        ref={trigger}
        type="button"
        data-readonly-allow="1"
        className={
          'project-switcher-trigger' +
          (variant === 'sidebar' ? ' is-sidebar' : '') +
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
      </TipButton>

      {menu && createPortal(menu, document.body)}
    </div>
  );
}
