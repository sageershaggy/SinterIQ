import { useEffect, useState, type CSSProperties } from 'react';
import { Mail, Pencil, Plus, Power } from 'lucide-react';
import type { MailboxPublic } from '../shared/mailbox';
import type { Project } from '../shared/types';
import { api, json } from './api';
import { Alert, Badge, Modal, Spinner } from './ui';
import { MailboxSettings } from './MailboxSettings';
import './BrandPanel.css';
import './MailboxesSettings.css';

export function mailboxStatusBadge(mb: MailboxPublic): { value: string; label: string } {
  if (!mb.active) return { value: 'blocked', label: 'Off' };
  if (mb.incoming.enabled && mb.incoming.last_error)
    return { value: 'blocked', label: 'Needs attention' };
  if (mb.configured) return { value: 'ready', label: 'Ready' };
  return { value: 'draft', label: 'Not configured' };
}

/**
 * Workspace-wide Settings → Mailboxes panel (Manager only).
 * Lists every mailbox across every project with address, brand under the address, owner and status.
 */
export function MailboxesSettings({
  projects,
  notify,
}: {
  projects: Project[];
  notify: (message: string) => void;
}) {
  const [items, setItems] = useState<MailboxPublic[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [addingProjectId, setAddingProjectId] = useState<number | null>(null);
  const [editing, setEditing] = useState<MailboxPublic | null>(null);

  async function load() {
    setLoading(true);
    try {
      const res = await api<{ items: MailboxPublic[] }>('/mailboxes');
      setItems(res.items);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function toggleMailbox(mb: MailboxPublic) {
    setBusyId(mb.id);
    setError('');
    try {
      const updated = await api<MailboxPublic>(
        `/projects/${mb.project_id}/mailboxes/${mb.id}`,
        {
          method: 'PUT',
          body: json({ revision: mb.revision, active: !mb.active }),
        },
      );
      setItems((current) =>
        current.map((item) =>
          item.id === updated.id ? { ...updated, project_name: item.project_name } : item,
        ),
      );
      notify(updated.active ? 'Mailbox switched on.' : 'Mailbox switched off.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  const addingProject =
    addingProjectId !== null ? projects.find((p) => p.id === addingProjectId) ?? null : null;
  const editingProject =
    editing !== null ? projects.find((p) => p.id === editing.project_id) ?? null : null;

  return (
    <section className="panel mailboxes-panel" id="settings-mailboxes">
      <div className="section-title">
        <h2>
          <Mail size={20} />
          Mailboxes
          <Badge value="ready">{items.length}</Badge>
        </h2>
        <button
          type="button"
          className="button primary"
          disabled={projects.length === 0}
          onClick={() => setAddingProjectId(projects[0]?.id ?? null)}
        >
          <Plus size={15} />
          Add mailbox
        </button>
      </div>
      <p className="muted">
        Each mailbox belongs to one project and one brand. Outbound sends pick the sending BDA’s own
        mailbox for the company’s brand first, then a shared mailbox for that brand.
      </p>
      {error && <Alert>{error}</Alert>}
      {loading ? (
        <Spinner text="Loading mailboxes…" />
      ) : items.length === 0 ? (
        <p className="muted">No mailboxes connected yet. Click Add mailbox to connect one.</p>
      ) : (
        <div className="table-scroll">
          <table className="mailboxes-table">
            <thead>
              <tr>
                <th>Mailbox</th>
                <th>Owner</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((mb) => {
                const status = mailboxStatusBadge(mb);
                return (
                  <tr key={mb.id}>
                    <td>
                      <div className="mailboxes-address-cell">
                        <strong>{mb.from_email || `Mailbox #${mb.id}`}</strong>
                        <div className="mailboxes-sub">
                          <span
                            className="brand-chip"
                            style={
                              { '--brand-colour': mb.brand_colour || '#2f6f4e' } as CSSProperties
                            }
                          >
                            <span className="brand-chip-dot" aria-hidden="true" />
                            {mb.brand_name}
                          </span>
                          {mb.project_name && <span>{mb.project_name}</span>}
                        </div>
                        {mb.incoming.enabled && mb.incoming.last_error && (
                          <small className="muted">{mb.incoming.last_error}</small>
                        )}
                      </div>
                    </td>
                    <td>{mb.owner ? mb.owner.name : <span className="muted">Shared</span>}</td>
                    <td>
                      <Badge value={status.value}>{status.label}</Badge>
                    </td>
                    <td>
                      <div className="mailboxes-actions">
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => setEditing(mb)}
                        >
                          <Pencil size={14} />
                          Edit
                        </button>
                        <button
                          type="button"
                          className="text-button"
                          disabled={busyId === mb.id}
                          onClick={() => void toggleMailbox(mb)}
                        >
                          <Power size={14} />
                          {mb.active ? 'Switch off' : 'Switch on'}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {addingProject && (
        <Modal title="Add mailbox" onClose={() => setAddingProjectId(null)}>
          <div className="form-stack">
            {projects.length > 1 && (
              <label>
                Project
                <select
                  value={String(addingProject.id)}
                  onChange={(e) => setAddingProjectId(Number(e.target.value))}
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <MailboxSettings
              key={'add-' + addingProject.id}
              project={addingProject}
              mailboxId={null}
              notify={notify}
              onCancel={() => setAddingProjectId(null)}
              onSaved={() => {
                setAddingProjectId(null);
                void load();
              }}
            />
          </div>
        </Modal>
      )}

      {editing && editingProject && (
        <Modal
          title={'Edit mailbox · ' + (editing.from_email || '#' + editing.id)}
          onClose={() => setEditing(null)}
        >
          <MailboxSettings
            key={'edit-' + editing.id}
            project={editingProject}
            mailboxId={editing.id}
            notify={notify}
            onCancel={() => setEditing(null)}
            onSaved={() => void load()}
            onDeleted={() => {
              setEditing(null);
              void load();
            }}
          />
        </Modal>
      )}
    </section>
  );
}
