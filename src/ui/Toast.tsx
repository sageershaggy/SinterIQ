import type { ReactNode } from 'react';
import { Check, X } from 'lucide-react';

export function Toast({ children, onDismiss }: { children: ReactNode; onDismiss: () => void }) {
  return (
    <div className="toast ui-toast" role="status">
      <Check size={18} aria-hidden="true" />
      {children}
      <button type="button" aria-label="Dismiss notification" onClick={onDismiss}>
        <X size={16} />
      </button>
    </div>
  );
}
