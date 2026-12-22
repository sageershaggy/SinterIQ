import { useEffect, useState } from 'react';

export function UndoButton({
  until,
  disabled,
  onUndo,
}: {
  until?: number;
  disabled?: boolean;
  onUndo: () => void;
}) {
  const [expired, setExpired] = useState<number>();
  useEffect(() => {
    if (!until) return;
    const timer = window.setTimeout(() => setExpired(until), until - Date.now());
    return () => window.clearTimeout(timer);
  }, [until]);
  if (!until || expired === until || until <= Date.now()) return null;
  return (
    <button type="button" className="button secondary small assistant-undo" disabled={disabled} onClick={onUndo}>
      Undo
    </button>
  );
}
