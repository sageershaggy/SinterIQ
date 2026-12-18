import type { SavedView, ViewPage } from '../../shared/saved-views';
type View = 'all' | 'mine' | 'unassigned';
type Item = Pick<SavedView, 'id' | 'name' | 'pinned' | 'mine'>;
export function ListViewPicker<T extends string = View>({
  value,
  onChange,
  page = 'companies',
  views = [],
}: {
  value: T | null;
  onChange: (v: T) => void;
  page?: ViewPage;
  views?: Item[];
}) {
  function group(label: string, items: Item[]) {
    return (
      items.length > 0 && (
        <optgroup label={label}>
          {items.map((v) => (
            <option key={v.id} value={String(v.id)}>
              {v.name}
            </option>
          ))}
        </optgroup>
      )
    );
  }
  return (
    <select
      data-readonly-allow="1"
      className="ui-picker"
      aria-label="Company view"
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value as T)}
    >
      {value === null && (
        <option value="" disabled>
          Filtered companies
        </option>
      )}
      <option value="all">{page === 'sales' ? 'All sales leads' : 'All companies'}</option>
      <option value="mine">Mine</option>
      <option value="unassigned">Unassigned</option>
      {page === 'pipeline' && <option value="stalled">Stalled</option>}
      {group(
        'Pinned',
        views.filter((v) => v.pinned),
      )}
      {group(
        'My views',
        views.filter((v) => v.mine && !v.pinned),
      )}
      {group(
        'Shared views',
        views.filter((v) => !v.mine && !v.pinned),
      )}
    </select>
  );
}
