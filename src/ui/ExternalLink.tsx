import { ArrowUpRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { safeHref } from '../api';

export function ExternalLink({ url, children }: { url: string; children?: ReactNode }) {
  const href = safeHref(url);
  return href ? (
    <a className="external-link" href={href} target="_blank" rel="noreferrer">
      {children || new URL(href).hostname.replace(/^www\./, '')}
      <ArrowUpRight size={13} />
    </a>
  ) : (
    <span className="muted">No website</span>
  );
}
