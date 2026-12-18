import { TipButton } from './ui/InfoTip';
import { useState } from 'react';
import { ArrowRight, FolderOpen, History, Plus, Search, Trash2, X } from 'lucide-react';
import type { Project, User } from '../shared/types';
import { ActionWithTip, Badge, DataTable, Empty, Menu, MenuItem } from './ui';
import './ProjectLibrary.css';
import './WorkspaceLists.css';

/** "Novista Leads" → NL; a one-word name keeps its first two letters (Acme → AC). */
const monogram = (name: string) => {
  const words = name.split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : name.trim().slice(0, 2)).toUpperCase();
};

export function ProjectLibrary({
  projects,
  user,
  onOpen,
  onCreate,
  onDelete,
}: {
  projects: Project[];
  user: User;
  onOpen: (project: Project) => void;
  onCreate: () => void;
  onDelete: (project: Project) => void;
}) {
  const [query, setQuery] = useState('');
  const admin = user.role === 'admin';
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = projects.filter((p) => {
    const haystack = (p.name + ' ' + p.description).toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
  return (
    <section className="plib" aria-labelledby="plib-title">
      <div className="plib-toolbar">
        <h2 id="plib-title">
          Project library <span>{projects.length}</span>
        </h2>
        {projects.length > 0 && (
          <label className="plib-search">
            <Search size={15} aria-hidden="true" />
            <span className="visually-hidden">Search projects</span>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search projects"
              maxLength={120}
            />
            {query && (
              <button
                type="button"
                className="plib-search-clear"
                aria-label="Clear the search"
                onClick={() => setQuery('')}
              >
                <X size={14} />
              </button>
            )}
          </label>
        )}
      </div>
      {projects.length === 0 ? (
        <Empty
          icon={<FolderOpen size={26} />}
          title={admin ? 'No projects yet' : 'No projects are assigned to you'}
          action={
            admin ? (
              <ActionWithTip id="project.new">
                <button className="button primary" onClick={onCreate}>
                  <Plus size={16} />
                  Create your first project
                </button>
              </ActionWithTip>
            ) : undefined
          }
        >
          {admin
            ? 'Create a project, add its training sources, then assign researchers to it in Workspace settings.'
            : 'An administrator assigns projects to your account in Workspace settings.'}
        </Empty>
      ) : shown.length === 0 ? (
        <div className="plib-no-match" role="status">
          <p>
            No project matches “{query.trim()}”. Search looks at project names and descriptions.
          </p>
          <TipButton tip="Return to the complete project list." type="button" className="text-button" onClick={() => setQuery('')}>
            Show all projects
          </TipButton>
        </div>
      ) : (
        <>
          {words.length > 0 && (
            <p className="plib-count" role="status">
              {shown.length} of {projects.length} projects
            </p>
          )}
          <DataTable
            className="workspace-list plib-list"
            label="Project library"
            head={
              <>
                <th>Project</th>
                <th>Leads</th>
                <th>Sources</th>
                <th>Training</th>
                <th>Status</th>
                <th>Actions</th>
              </>
            }
          >
            {shown.map((p) => (
              <ProjectRow
                key={p.id}
                project={p}
                onOpen={() => onOpen(p)}
                onDelete={admin && !p.archived_at ? () => onDelete(p) : undefined}
              />
            ))}
          </DataTable>
        </>
      )}
    </section>
  );
}

function ProjectRow({
  project: p,
  onOpen,
  onDelete,
}: {
  project: Project;
  onOpen: () => void;
  onDelete?: () => void;
}) {
  const ready = p.revision === p.trained_revision;
  const training = p.active_version ? 'v' + p.active_version : '—';
  return (
    <tr>
      <td data-label="Project">
        <div className="plib-project">
          <span
            className={'plib-monogram' + (p.is_starter ? ' is-starter' : '')}
            aria-hidden="true"
          >
            {monogram(p.name)}
          </span>
          <div>
            <TipButton tip="Open this project to continue working." type="button" className="text-button" onClick={onOpen} title={p.name}>
              {p.name}
            </TipButton>
            {p.archived_at && <Badge value="draft">Archived project</Badge>}
            {p.description ? (
              <p className="plib-desc" title={p.description}>
                {p.description}
              </p>
            ) : (
              <p className="plib-desc is-empty">
                No description yet. Add the research objective in Project settings.
              </p>
            )}
            {p.preserved_lead_count > 0 && (
              <p className="plib-preserved">
                <History size={14} aria-hidden="true" />
                Existing research · {p.preserved_contact_count.toLocaleString()} saved contacts
              </p>
            )}
          </div>
        </div>
      </td>
      <td data-label="Leads">{p.lead_count.toLocaleString()}</td>
      <td data-label="Sources">{p.source_count.toLocaleString()}</td>
      <td data-label="Training">{training}</td>
      <td data-label="Status">
        <div>
          <Badge value={ready ? 'ready' : 'draft'}>
            {ready ? 'Ready for research' : 'Training draft'}
          </Badge>
          <small>{ready ? 'Training published' : 'Training not yet published'}</small>
        </div>
      </td>
      <td data-label="Actions">
        <div className="plib-actions">
          <ActionWithTip id="project.open">
            <button type="button" className="plib-open" onClick={onOpen}>
              Open project
              <ArrowRight size={15} aria-hidden="true" />
              <span className="visually-hidden">: {p.name}</span>
            </button>
          </ActionWithTip>
          {onDelete && (
            <Menu label={'More actions for ' + p.name}>
              <MenuItem tip="project.open">
                <button type="button" onClick={onOpen}>
                  <ArrowRight size={15} /> Open project
                </button>
              </MenuItem>
              <MenuItem tip="project.delete">
                <button type="button" className="danger" onClick={onDelete}>
                  <Trash2 size={15} /> Delete project…
                </button>
              </MenuItem>
            </Menu>
          )}
        </div>
      </td>
    </tr>
  );
}
