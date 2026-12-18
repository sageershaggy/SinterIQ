export function Avatar({ name }: { name?: string | null }) {
  const parts = name?.trim().split(/\s+/).filter(Boolean) ?? [];
  const initials = parts.length
    ? (parts[0][0] + (parts.length > 1 ? parts.at(-1)![0] : '')).toUpperCase()
    : '–';
  return (
    <span
      role="img"
      aria-label={name || 'Unassigned'}
      title={name || 'Unassigned'}
      className="ui-avatar"
    >
      {initials}
    </span>
  );
}
