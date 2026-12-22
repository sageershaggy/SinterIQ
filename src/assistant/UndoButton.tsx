import { ActionWithTip } from '../ui';
import { undoLabel, useCountdown } from './cardCopy';

export function UndoButton({
  until,
  disabled,
  onUndo,
}: {
  until?: number;
  disabled?: boolean;
  onUndo: () => void;
}) {
  const now = useCountdown(until);
  if (!until || until <= now) return null;
  return (
    <ActionWithTip id="assistant.undo">
      <button
        type="button"
        className="button secondary small assistant-undo"
        disabled={disabled}
        onClick={onUndo}
      >
        {undoLabel(until, now)}
      </button>
    </ActionWithTip>
  );
}
