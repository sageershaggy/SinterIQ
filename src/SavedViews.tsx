import { TipButton } from './ui/InfoTip';
import { useEffect, useState } from 'react';
import {
  viewColumns,
  type ViewPage,
  type Filters,
  type SavedView,
  type ViewSettings,
} from '../shared/saved-views';
import type { User, Project } from '../shared/types';
import { api, json, label } from './api';
import { useViewAs } from './ViewAs';
import { Alert, ListViewPicker, Menu, MenuItem, Modal, Badge, daysInStage } from './ui';
import { facetParams, parseFacetParams, type LeadFacets } from '../shared/lead-filters';

export function StageAge({ entered }: { entered?: string }) {
  const n = entered ? daysInStage(entered) : null;
  return n === null ? null : (
    <small className="table-subtext">
      {n} {n === 1 ? 'day' : 'days'} in stage
    </small>
  );
}
export function viewFilters(facets: LeadFacets) {
  const filters: Filters = {};
  for (const [key, value] of facetParams(facets)) {
    if (key === 'sort') continue;
    if (Array.isArray(facets[key as keyof LeadFacets]))
      filters[key] = [...((filters[key] as string[]) ?? []), value];
    else filters[key] = value;
  }
  return filters;
}
export function viewFacets({ filters, sort }: ViewSettings) {
  const params = new URLSearchParams({ sort });
  for (const [key, values] of Object.entries(filters))
    for (const v of [values].flat()) params.append(key, v);
  return parseFacetParams(params.toString());
}
function signature({ filters, columns, sort }: ViewSettings) {
  return JSON.stringify([
    Object.entries(filters).sort(([a], [b]) => a.localeCompare(b)),
    columns,
    sort,
  ]);
}
export function SavedViews({
  page,
  project,
  user,
  current,
  onApply,
  builtin,
  onBuiltin,
  onColumns,
}: {
  page: ViewPage;
  project: Project;
  user: User;
  current: ViewSettings;
  onApply: (v: ViewSettings) => void;
  builtin: string | null;
  onBuiltin: (key: string) => void;
  onColumns: (cols: string[]) => void;
}) {
  const url = '/projects/' + project.id + '/saved-views';
  const [views, setViews] = useState<SavedView[]>([]),
    [selected, setSelected] = useState<number>(),
    [dialog, setDialog] = useState(''),
    [name, setName] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const { readOnly } = useViewAs();
  const active = views.find((v) => v.id === selected);
  const editable = active && (active.mine || user.role === 'admin');
  const dirty = active && signature(active) !== signature(current);
  useEffect(() => {
    let live = true;
    setViews([]);
    setSelected(undefined);
    api<SavedView[]>(url + '?page=' + page)
      .then((v) => {
        if (live) setViews(v);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [url, page]);
  async function save(action: string) {
    setError('');
    setBusy(true);
    try {
      const id = url + '/' + active?.id;
      if (action === 'Delete') {
        await api(id, { method: 'DELETE' });
        setViews(views.filter((v) => v !== active));
        setSelected(undefined);
      } else if (action === 'Pin' && active) {
        await api(id + '/pin', { method: 'PUT', body: json({ pinned: !active.pinned }) });
        setViews(views.map((v) => (v === active ? { ...v, pinned: !v.pinned } : v)));
      } else {
        const create = action === 'Save as new view';
        const body = create
          ? { ...current, name, page }
          : action === 'Rename'
            ? { name }
            : action === 'Save'
              ? current
              : { shared: !active?.shared };
        const result = await api<SavedView>(create ? url : id, {
          method: create ? 'POST' : 'PATCH',
          body: json(body),
        });
        setViews([...views.filter((v) => v.id !== result.id), result]);
        setSelected(result.id);
      }
      setDialog('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function ask(action: string) {
    setError('');
    setName(action === 'Rename' ? (active?.name ?? '') : '');
    setDialog(action);
  }
  const available = viewColumns[page];
  return (
    <div className="crm-line">
      <ListViewPicker<string>
        page={page}
        value={active ? String(active.id) : builtin}
        views={views}
        onChange={(key) => {
          const v = views.find((item) => String(item.id) === key);
          setSelected(v?.id);
          setError('');
          if (v) onApply(v);
          else {
            onColumns(available);
            onBuiltin(key);
          }
        }}
      />
      {!readOnly && !project.archived_at && (
        <Menu tip="views.actions" label="View actions" disabled={busy}>
          <MenuItem tip="views.create">
            <button onClick={() => ask('Save as new view')}>Save as new view</button>
          </MenuItem>
          <MenuItem tip="views.columns">
            <button onClick={() => ask('Columns')}>Columns</button>
          </MenuItem>
          {active && (
            <MenuItem tip="views.pin">
              <button onClick={() => void save('Pin')}>{active.pinned ? 'Unpin' : 'Pin'}</button>
            </MenuItem>
          )}
          {active?.mine && (
            <MenuItem tip="views.save">
              <button disabled={!dirty} onClick={() => void save('Save')}>
                Save
              </button>
            </MenuItem>
          )}
          {active?.mine && (
            <MenuItem tip="views.rename">
              <button onClick={() => ask('Rename')}>Rename</button>
            </MenuItem>
          )}
          {editable && (
            <MenuItem tip="views.share">
              <button onClick={() => void save('Share')}>
                {active.shared ? 'Stop sharing' : 'Share with project'}
              </button>
            </MenuItem>
          )}
          {editable && (
            <MenuItem tip="views.delete">
              <button onClick={() => ask('Delete')}>Delete</button>
            </MenuItem>
          )}
        </Menu>
      )}
      {dirty && <Badge>Unsaved changes</Badge>}
      {error && !dialog && <Alert>{error}</Alert>}
      {dialog && (
        <Modal title={dialog} onClose={() => setDialog('')}>
          {dialog === 'Columns' ? (
            <>
              {available.map((col) => (
                <label className="crm-line" key={col}>
                  <input
                    type="checkbox"
                    checked={current.columns.includes(col)}
                    onChange={(e) =>
                      onColumns(
                        e.target.checked
                          ? [...current.columns, col]
                          : current.columns.filter((c) => c !== col),
                      )
                    }
                  />
                  {label(col)}
                </label>
              ))}
              <button className="button primary" onClick={() => setDialog('')}>
                Done
              </button>
            </>
          ) : (
            <form
              className="crm-form"
              onSubmit={(e) => {
                e.preventDefault();
                void save(dialog);
              }}
            >
              {dialog === 'Delete' ? (
                <p>Delete “{active?.name}” for everyone?</p>
              ) : (
                <label>
                  View name
                  <input
                    required
                    maxLength={60}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
              )}
              {error && <Alert>{error}</Alert>}
              <TipButton
                tip="Confirm the change to this saved view."
                disabled={busy}
                className="button primary"
              >
                {dialog === 'Delete' ? 'Delete' : 'Save'}
              </TipButton>
            </form>
          )}
        </Modal>
      )}
    </div>
  );
}
