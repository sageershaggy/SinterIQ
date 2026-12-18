import type { ReactNode } from 'react';
import { AlertCircle } from 'lucide-react';

export function Alert({ children }: { children: ReactNode }) {
  return (
    <div className="alert" role="alert">
      <AlertCircle size={18} />
      <span>{children}</span>
    </div>
  );
}
