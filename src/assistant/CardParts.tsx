import type { ReactNode, Ref } from 'react';
import { expiryLine, useCountdown } from './cardCopy';
import { UndoButton } from './UndoButton';
import type { Action } from './ActionCard';

export function Expiry({ action }: { action: Action }) {
  const { reason, confidence, expires_at } = action;
  const now = useCountdown(expires_at);
  return (
    <>
      {(reason || confidence != null) && (
        <p className="assistant-note">
          IMT’s assessment · {reason}
          {reason && confidence != null && ' · '}
          {confidence != null && 'Confidence ' + confidence}
        </p>
      )}
      <p className="assistant-note" role="status">
        {expiryLine(expires_at, now)}
      </p>
    </>
  );
}

export function Confirmed({
  what,
  until,
  busy,
  onUndo,
  resultRef,
}: {
  what: string;
  until?: number;
  busy?: boolean;
  onUndo?: () => void;
  resultRef?: Ref<HTMLParagraphElement>;
}) {
  return (
    <div className="assistant-confirmed">
      <p tabIndex={-1} ref={resultRef} role="status">
        ✓ Confirmed · {what}
      </p>
      {until && onUndo && <UndoButton until={until} disabled={busy} onUndo={onUndo} />}
    </div>
  );
}

export function CardValue({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
