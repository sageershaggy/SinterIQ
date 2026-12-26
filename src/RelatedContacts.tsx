import { useState, type ReactNode } from 'react';
import { BUYING_ROLES, type LeadContact } from '../shared/research';
import { api, json, label } from './api';
import { ActionWithTip, Alert, Badge, DataTable, Modal, RelatedList } from './ui';

export function RelatedContacts({
  base,
  contacts,
  locked,
  loading,
  loadError,
  onRetry,
  onSaved,
  children,
}: {
  base?: string;
  contacts: LeadContact[];
  locked: boolean;
  loading?: boolean;
  loadError?: string;
  onRetry?: () => void;
  onSaved: (msg: string) => void;
  children?: ReactNode;
}) {
  const [editor, setEditor] = useState<LeadContact | 'new'>(),
    [all, setAll] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const selected = editor === 'new' ? undefined : editor;
  const restricted = locked || selected?.locked;
  const head = (
    <>
      <th>Name</th>
      <th>Title</th>
      <th>Buying role</th>
      <th>Email</th>
      <th>Phone</th>
      <th>Source</th>
      {base && <th>Actions</th>}
    </>
  );
  const rows = contacts.map((c) => (
    <tr key={c.id}>
      <td>{c.name}</td>
      <td data-label="Title">{c.role || '—'}</td>
      <td data-label="Buying role">{c.buying_role || '—'}</td>
      <td data-label="Email">{locked || c.locked ? 'Locked' : c.email || '—'}</td>
      <td data-label="Phone">{locked || c.locked ? 'Locked' : c.phone || '—'}</td>
      <td data-label="Source">
        {new Set(Object.values(c.field_sources ?? {})).size > 1 ? (
          Object.entries(c.field_sources ?? {}).map(([field, source]) => (
            <small key={field}>{label(field)} ({label(source)})</small>
          ))
        ) : <Badge>{label(c.source_kind ?? 'website')}</Badge>}
        {c.added_by_label && <small>{c.added_by_label}</small>}
      </td>
      {base && (
        <td>
          <ActionWithTip id="company.contact_save">
            <button
              className="text-button"
              aria-label={'Edit ' + c.name}
              onClick={() => {
                setError('');
                setEditor(c);
              }}
            >
              Edit
            </button>
          </ActionWithTip>
        </td>
      )}
    </tr>
  ));
  return (
    <>
      <RelatedList
        title="Contacts"
        head={head}
        rows={rows}
        loading={loading}
        loadError={loadError}
        onRetry={onRetry}
        onAll={() => setAll(true)}
        newTip="company.contact_new"
        onNew={
          base
            ? () => {
                setError('');
                setEditor('new');
              }
            : undefined
        }
      />
      {all && (
        <Modal wide title="All contacts" onClose={() => setAll(false)}>
          <DataTable label="All contacts" head={head}>
            {rows}
          </DataTable>
          {children}
        </Modal>
      )}
      {base && editor && (
        <Modal
          title={selected ? 'Edit contact' : 'New contact'}
          onClose={() => {
            if (!busy) setEditor(undefined);
          }}
        >
          <form
            key={selected?.id ?? 'new'}
            className="crm-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const values = Object.fromEntries(new FormData(e.currentTarget));
              // Left as they were: somebody else may have changed them meanwhile.
              for (const field of ['email', 'phone'] as const)
                if (selected && values[field] === selected[field]) delete values[field];
              setError('');
              setBusy(true);
              try {
                const result = await api<{ duplicate?: boolean }>(
                  base + '/contacts' + (selected ? '/' + selected.id : ''),
                  {
                    method: selected ? 'PATCH' : 'POST',
                    body: json({
                      ...values,
                      buying_role: values.buying_role || null,
                      ...(selected && !restricted ? { contacts_visible: true } : {}),
                    }),
                  },
                );
                setEditor(undefined);
                onSaved(
                  result.duplicate
                    ? 'This name already exists. Check the contact details.'
                    : 'Contact saved.',
                );
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              Name
              <input
                name="name"
                required
                minLength={2}
                maxLength={120}
                defaultValue={selected?.name}
              />
            </label>
            <label>
              Title
              <input name="role" maxLength={120} defaultValue={selected?.role} />
            </label>
            <label>
              Buying role
              <select name="buying_role" defaultValue={selected?.buying_role ?? ''}>
                <option value="">Unknown</option>
                {BUYING_ROLES.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            {restricted ? (
              <p>Email and phone stay locked until the company is qualified.</p>
            ) : (
              <>
                <label>
                  Email
                  <input type="email" name="email" maxLength={200} defaultValue={selected?.email} />
                </label>
                {selected?.email && (
                  <small>Changing the email stops queued sequences for this person.</small>
                )}
                <label>
                  Phone
                  <input type="tel" name="phone" maxLength={60} defaultValue={selected?.phone} />
                </label>
              </>
            )}
            {error && <Alert>{error}</Alert>}
            <div className="crm-line">
              <ActionWithTip id="company.contact_save">
                <button className="button primary" disabled={busy}>
                  Save
                </button>
              </ActionWithTip>
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() => setEditor(undefined)}
              >
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
