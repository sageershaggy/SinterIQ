import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Building2, CornerDownLeft, Search, X } from 'lucide-react';
import { filterNavItems, filterProjects, type View } from '../shared/project-nav';
import type { Role } from '../shared/roles';
import { stageLabels } from '../shared/stages';
import type { Lead, Project } from '../shared/types';
import { api } from './api';
import { ProjectBadge } from './ProjectBadge';
import { parsePlainFilters } from '../shared/plain-filters';
import { visibleFocusable } from './ui/Drawer';
import { trapFocus } from './ui/keyboard';
import './CommandPalette.css';

interface PaletteEntry {
  project?: Project;
  key: string;
  group: 'Companies' | 'Pages' | 'Projects';
  label: string;
  sub?: string;
  badge?: string;
  chips?: string[];
  run: () => void;
}

/**
 * Global search and jump palette (Ctrl K / Cmd K). Searches companies in the active project,
 * pages visible to the current role, and accessible projects. Read-only navigation only.
 */
export function CommandPalette({
  open,
  onClose,
  role,
  projects,
  activeProject,
  onNavigate,
  onSwitchProject,
  onOpenLead,
  onRepeatList,
}: {
  open: boolean;
  onClose: () => void;
  role: Role;
  projects: Project[];
  activeProject: Project | null;
  onNavigate: (view: View) => void;
  onSwitchProject: (project: Project) => void;
  onOpenLead: (projectId: number, leadId: number) => void;
  onRepeatList?: (query: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [companies, setCompanies] = useState<Lead[]>([]);
  const [searching, setSearching] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const listboxId = useId();

  useEffect(() => {
    if (!open) {
      setQuery('');
      setCompanies([]);
      setSearching(false);
      setActiveIndex(0);
      return;
    }
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (returnFocusRef.current && document.body.contains(returnFocusRef.current)) {
        returnFocusRef.current.focus();
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open || !activeProject) {
      setCompanies([]);
      setSearching(false);
      return;
    }
    const q = query.trim();
    if (!q) {
      setCompanies([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      api<{ leads: Lead[] }>(
        `/projects/${activeProject.id}/leads?search=${encodeURIComponent(q)}&page_size=7`,
      )
        .then((res) => {
          if (!cancelled) setCompanies(res.leads ?? []);
        })
        .catch(() => {
          if (!cancelled) setCompanies([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 160);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, activeProject?.id, query]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const out: PaletteEntry[] = [];
    if (activeProject && query.trim()) {
      const parsed = parsePlainFilters(query, Date.now(), undefined, role);
      if (parsed.chips.length) {
        out.push({
          key: 'filters',
          group: 'Companies',
          label: 'Show filtered companies',
          chips: parsed.chips,
          sub: parsed.unknown.length ? 'Not understood: ' + parsed.unknown.join(' ') : undefined,
          run: () => {
            const hash = '#projects/' + activeProject.id + '/leads?' + parsed.query;
            if (window.location.hash === hash) onRepeatList?.(parsed.query);
            else window.location.hash = hash;
          },
        });
      }
    }
    if (activeProject && companies.length > 0) {
      for (const lead of companies) {
        const sub = [lead.industry, lead.city || lead.country].filter(Boolean).join(' · ');
        out.push({
          key: `company-${lead.id}`,
          group: 'Companies',
          label: lead.name,
          sub: sub || activeProject.name,
          badge: lead.stage ? stageLabels[lead.stage] : undefined,
          run: () => onOpenLead(activeProject.id, lead.id),
        });
      }
    }

    const navMatches = filterNavItems(role, query).filter(
      (item) =>
        activeProject !== null ||
        item.id === 'projects' ||
        item.id === 'settings' ||
        item.id === 'today',
    );
    for (const item of navMatches) {
      out.push({
        key: `page-${item.id}`,
        group: 'Pages',
        label: item.label,
        sub:
          item.group === 'workspace'
            ? 'Workspace'
            : activeProject
              ? `${activeProject.name} · ${item.groupLabel}`
              : item.groupLabel,
        run: () => onNavigate(item.id),
      });
    }

    if (projects.length > 1) {
      for (const project of filterProjects(projects, query)) {
        out.push({
          key: `project-${project.id}`,
          group: 'Projects',
          project,
          label: project.name,
          sub: `${project.qualified_count} qualified of ${project.lead_count} leads`,
          badge: activeProject?.id === project.id ? 'Active' : undefined,
          run: () => onSwitchProject(project),
        });
      }
    }

    return out;
  }, [
    activeProject,
    companies,
    onNavigate,
    onOpenLead,
    onSwitchProject,
    onRepeatList,
    projects,
    query,
    role,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, entries.length]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } else if (event.key === 'Tab') {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const controls = visibleFocusable(dialog);
        if (trapFocus(controls, document.activeElement, event.shiftKey)) {
          event.preventDefault();
        }
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveIndex((cur) => (entries.length ? (cur + 1) % entries.length : 0));
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIndex((cur) => (entries.length ? (cur - 1 + entries.length) % entries.length : 0));
      } else if (event.key === 'Enter' && document.activeElement === inputRef.current) {
        if (entries[activeIndex]) {
          event.preventDefault();
          const chosen = entries[activeIndex];
          onClose();
          chosen.run();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [open, entries, activeIndex, onClose]);

  if (!open) return null;

  const groups: Array<{
    label: PaletteEntry['group'];
    items: Array<{ entry: PaletteEntry; index: number }>;
  }> = [];
  entries.forEach((entry, index) => {
    let bucket = groups.find((g) => g.label === entry.group);
    if (!bucket) {
      bucket = { label: entry.group, items: [] };
      groups.push(bucket);
    }
    bucket.items.push({ entry, index });
  });

  const modal = (
    <div
      className="palette-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="palette-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Search or jump to"
      >
        <div className="palette-input-row">
          <Search size={17} aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-expanded={true}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={
              entries[activeIndex] ? `${listboxId}-opt-${activeIndex}` : undefined
            }
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={
              activeProject
                ? `Search or filter companies in ${activeProject.name}, pages or projects…`
                : 'Search pages or projects…'
            }
            aria-label="Search companies, pages or projects"
          />
          {query && (
            <button
              type="button"
              className="icon-button"
              data-readonly-allow="1"
              aria-label="Clear search"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
            >
              <X size={15} />
            </button>
          )}
          <kbd className="palette-kbd">Esc</kbd>
        </div>

        <div id={listboxId} className="palette-results" role="listbox" aria-label="Search results">
          {searching && (
            <div className="palette-status" role="status">
              Searching companies…
            </div>
          )}
          {groups.length === 0 && !searching ? (
            <div className="palette-empty">No matching companies, pages or projects.</div>
          ) : (
            groups.map((group) => {
              const groupLabelId = `${listboxId}-grp-${group.label}`;
              return (
                <div
                  key={group.label}
                  className="palette-group"
                  role="group"
                  aria-labelledby={groupLabelId}
                >
                  <div id={groupLabelId} className="palette-group-label">
                    {group.label}
                  </div>
                  {group.items.map(({ entry, index }) => {
                    const selected = index === activeIndex;
                    return (
                      <button
                        key={entry.key}
                        id={`${listboxId}-opt-${index}`}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        data-readonly-allow="1"
                        className={'palette-item' + (selected ? ' is-active' : '')}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => {
                          onClose();
                          entry.run();
                        }}
                      >
                        <span className="palette-item-icon" aria-hidden="true">
                          {entry.group === 'Companies' ? (
                            <Building2 size={15} />
                          ) : entry.project ? (
                            <ProjectBadge project={entry.project} />
                          ) : (
                            <CornerDownLeft size={14} />
                          )}
                        </span>
                        <span className="palette-item-text">
                          <strong>{entry.label}</strong>
                          {entry.chips && (
                            <span className="palette-filters">
                              {entry.chips.map((chip) => (
                                <span key={chip}>{chip}</span>
                              ))}
                            </span>
                          )}
                          {entry.sub && <small>{entry.sub}</small>}
                        </span>
                        {entry.badge && <span className="palette-item-badge">{entry.badge}</span>}
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        <div className="palette-footer">
          <span>Arrow keys to move · Enter to open</span>
          <span>Esc to close</span>
        </div>
      </div>
    </div>
  );

  return typeof document === 'undefined' ? modal : createPortal(modal, document.body);
}
