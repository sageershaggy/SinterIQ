type View = 'all' | 'mine' | 'unassigned';
export function ListViewPicker({
  value,
  onChange,
}: {
  value: View | null;
  onChange: (view: View) => void;
}) {
  return (
    <select
      className="ui-picker"
      aria-label="Company view"
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value as View)}
    >
      {value === null && (
        <option value="" disabled>
          Filtered companies
        </option>
      )}
      <option value="all">All companies</option>
      <option value="mine">Mine</option>
      <option value="unassigned">Unassigned</option>
    </select>
  );
}
