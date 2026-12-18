import { LoaderCircle } from 'lucide-react';
export function Spinner({ text = 'Loading…' }: { text?: string }) {
  return (
    <span className="loading ui-spinner" role="status">
      <LoaderCircle size={16} className="spin" aria-hidden="true" />
      {text}
    </span>
  );
}
