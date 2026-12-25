import { useEffect, useState, type FormEvent } from 'react';
import { BookOpen } from 'lucide-react';
import type { LibraryAnswer } from '../server/assistant/answers';
import { api, json } from './api';
import { ActionWithTip, Alert, Badge, DataTable, ListLoadError, Modal, PageHeader, Spinner } from './ui';
import './ApprovedAnswers.css';

type Brand = { id: number; name: string };
export default function ApprovedAnswers({
  projectId,
  canEdit,
}: {
  projectId: number;
  canEdit: boolean;
}) {
  const path = '/projects/' + projectId + '/approved-answers';
  const [rawRows, setRows] = useState<LibraryAnswer[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [edit, setEdit] = useState<LibraryAnswer | 'new' | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [loadedPath, setLoadedPath] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(true);
  const loaded = loadedPath === path;
  const rows = loaded ? rawRows : [];
  useEffect(() => {
    const c = new AbortController();
    setBusy(true);
    setLoadError('');
    Promise.all([
      api<LibraryAnswer[]>(path, { signal: c.signal }),
      // Kept even when the answers fail: a new answer needs a brand.
      canEdit &&
        api<Brand[]>('/brands', { signal: c.signal }).then((list) => {
          if (!c.signal.aborted) setBrands(list);
        }),
    ])
      .then(([items]) => {
        if (!c.signal.aborted) {
          setRows(items);
          setLoadedPath(path);
          setLoadError('');
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setLoadError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setBusy(false);
      });
    return () => c.abort();
  }, [path, canEdit, retry]);
  const row = edit === 'new' ? null : edit;
  const archivedBrand =
    row?.brand_archived_at && !brands.some((b) => b.id === row.brand_id)
      ? { id: row.brand_id, name: row.brand + ' (archived — retire only)' }
      : null;
  const shown = rows.filter(
    (r) =>
      (!status || status === r.status) &&
      [r.question, r.answer, r.tags, r.brand, r.owner].some((v) =>
        v.toLowerCase().includes(search.trim().toLowerCase()),
      ),
  );
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      const result = await api<LibraryAnswer>(path + (row ? '/' + row.id : ''), {
        method: row ? 'PUT' : 'POST',
        body: json({
          ...Object.fromEntries(data),
          brand_id: Number(data.get('brand_id')),
          revision: row?.revision,
        }),
      });
      // Without the list, the saved answer alone would look like all of them.
      if (!loaded) setRetry((n) => n + 1);
      else
        setRows((items) =>
          row ? items.map((r) => (r.id === row.id ? result : r)) : [result, ...items],
        );
      setEdit(null);
      setStatus('');
      setSearch('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function close() {
    if (!busy) {
      setEdit(null);
      setError('');
    }
  }
  const options = ['Draft', 'Approved', 'Retired'].map((s) => <option key={s}>{s}</option>);
  return (
    <section className="approved-answers">
      <PageHeader
        icon={<BookOpen size={20} />}
        object="Project library"
        title="Approved answers"
        meta={loaded && !(loadError && !rows.length) ? shown.length + ' of ' + rows.length + ' · Newest first' : undefined}
        helpId="answers"
        helpRole={canEdit ? 'admin' : undefined}
        actions={
          canEdit && (
            <ActionWithTip id="answers.new">
              <button
                type="button"
                className="button primary"
                disabled={busy}
                onClick={() => setEdit('new')}
              >
                New answer
              </button>
            </ActionWithTip>
          )
        }
      />
      <p>
        Ask the assistant to “Find an approved answer about…” Only approved answers can be quoted.
      </p>
      <div className="answer-filters">
        <input
          type="search"
          aria-label="Search answers"
          placeholder="Search questions, brands or tags"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="Filter by status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">All statuses</option>
          {options}
        </select>
      </div>
      {!edit && error && <Alert>{error}</Alert>}
      {loadError && (
        <ListLoadError
          what="approved answers"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setRetry((n) => n + 1);
          }}
        />
      )}
      {busy && !loaded && !edit ? (
        <Spinner />
      ) : !loaded || (loadError && !shown.length) ? null : (
        <DataTable
          label="Answer library"
          head={
            <>
              <th>Question and answer</th>
              <th>Brand</th>
              <th>Tags</th>
              <th>Owner</th>
              <th>Status</th>
              {canEdit && <th>Actions</th>}
            </>
          }
          empty={
            !shown.length && (
              <p>{rows.length ? 'No answers match these filters.' : 'No answers yet.'}</p>
            )
          }
        >
          {shown.map((r) => (
            <tr key={r.id}>
              <td data-label="Question and answer">
                <details>
                  <summary>
                    #{r.id} · {r.question}
                  </summary>
                  <p>{r.answer}</p>
                </details>
              </td>
              <td data-label="Brand">
                {r.brand}
                {r.brand_archived_at && (
                  <>
                    {' '}
                    <Badge tone="neutral">Archived</Badge>
                  </>
                )}
              </td>
              <td data-label="Tags">{r.tags || '—'}</td>
              <td data-label="Owner">{r.owner}</td>
              <td data-label="Status">
                <Badge
                  tone={
                    r.status === 'Approved' && !r.brand_archived_at
                      ? 'positive'
                      : r.status === 'Draft' || (r.status === 'Approved' && r.brand_archived_at)
                        ? 'warning'
                        : 'neutral'
                  }
                >
                  {r.status}
                </Badge>
                {r.brand_archived_at && r.status === 'Approved' && (
                  <small> Brand archived · not quoted in chat</small>
                )}
              </td>
              {canEdit && (
                <td data-label="Actions">
                  <ActionWithTip id="answers.edit">
                    <button
                      type="button"
                      className="text-button"
                      aria-label={'Edit answer ' + r.id}
                      onClick={() => setEdit(r)}
                    >
                      Edit
                    </button>
                  </ActionWithTip>
                </td>
              )}
            </tr>
          ))}
        </DataTable>
      )}
      {edit && canEdit && (
        <Modal title={row ? 'Edit answer #' + row.id : 'New answer'} onClose={close}>
          <form className="form-stack answer-edit" onSubmit={save}>
            {error && <Alert>{error}</Alert>}
            <label>
              Question
              <input name="question" defaultValue={row?.question} required maxLength={300} />
            </label>
            <label>
              Answer
              <textarea
                name="answer"
                rows={5}
                defaultValue={row?.answer}
                required
                maxLength={4000}
              />
            </label>
            <label>
              Brand
              <select name="brand_id" defaultValue={row?.brand_id ?? ''} required>
                <option value="">Choose a brand</option>
                {archivedBrand && <option value={archivedBrand.id}>{archivedBrand.name}</option>}
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Tags
              <input
                name="tags"
                placeholder="Shipping, returns"
                defaultValue={row?.tags}
                maxLength={200}
              />
            </label>
            <label>
              Status
              <select name="status" defaultValue={row?.status ?? 'Draft'}>
                {options}
              </select>
            </label>
            <small>
              Owner · {row?.owner ?? 'You'}. Saving as Approved makes this answer available to the
              assistant.
              {archivedBrand &&
                ' This brand is archived: keep it only when retiring, or choose an active brand.'}
            </small>
            <ActionWithTip id="answers.save">
              <button className="button primary" type="submit" disabled={busy}>
                Save answer
              </button>
            </ActionWithTip>
          </form>
        </Modal>
      )}
    </section>
  );
}
