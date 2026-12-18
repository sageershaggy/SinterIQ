import { TipButton } from './ui/InfoTip';
import { useEffect, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import { escapeHtml, maxImageWidth } from '../shared/email-html';
import { api } from './api';
import { fileUrl } from './emailFiles';
import { Alert } from './ui';
import './CompanyImage.css';

interface Picture {
  file_id: number;
  stale?: boolean;
  facts: {
    headline: string;
    weak_text: string;
    weak_source: string;
    weak_date: string;
    offer_name: string;
    brand_name: string;
  };
}

export function CompanyImage({
  base,
  projectId,
  html,
  disabled,
  canInsert,
  onInsert,
}: {
  base: string;
  projectId: number;
  html: string;
  disabled: boolean;
  canInsert: boolean;
  onInsert: (markup: string) => void;
}) {
  const [picture, setPicture] = useState<Picture | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const endpoint = base + '/image';

  useEffect(() => {
    const abort = new AbortController();
    api<{ current: Picture | null }>(endpoint, { signal: abort.signal })
      .then(({ current }) => setPicture(current))
      .catch((e: Error) => {
        if (!abort.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!abort.signal.aborted) setBusy(false);
      });
    return () => abort.abort();
  }, [endpoint]);

  async function make() {
    setBusy(true);
    setError('');
    try {
      setPicture(await api<Picture>(endpoint, { method: 'POST' }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const src = picture ? fileUrl(projectId, picture.file_id) : '';
  const inserted = !!src && html.includes('src="' + src + '"');
  const unchanged = !!picture && !picture.stale;
  const facts = picture?.facts;
  return (
    <section className="company-image" aria-label="Company image" aria-busy={busy}>
      <div className="company-image-actions">
        <TipButton
          tip="Generate an image for this company."
          type="button"
          className="button secondary small"
          disabled={busy || disabled || unchanged}
          title={unchanged ? 'Nothing has changed' : undefined}
          onClick={() => void make()}
        >
          <ImagePlus size={14} aria-hidden="true" />
          Make company image
        </TipButton>
        {facts && (
          <TipButton
            tip="Place the company image in your draft."
            type="button"
            className="button secondary small"
            disabled={busy || disabled || !canInsert || !unchanged || inserted}
            onClick={() =>
              onInsert(
                '<p><img src="' +
                  src +
                  '" alt="' +
                  escapeHtml(facts.headline) +
                  '" width="' +
                  maxImageWidth +
                  '"></p>',
              )
            }
          >
            Insert company image
          </TipButton>
        )}
        {!canInsert && <small className="muted">Send the first email first.</small>}
      </div>
      {error && <Alert>{error}</Alert>}
      {facts && (
        <>
          {picture?.stale && (
            <small role="status">
              The facts or brand changed. Make a new image before inserting it.
            </small>
          )}
          {inserted && <small role="status">This image is in the message.</small>}
          <img src={src} alt={facts.headline} width={560} height={315} />
          <details>
            <summary>Facts shown</summary>
            <blockquote>{facts.weak_text}</blockquote>
            <small>{[facts.weak_source, facts.weak_date].filter(Boolean).join(' · ')}</small>
            <p>
              {facts.offer_name} · {facts.brand_name}
            </p>
          </details>
        </>
      )}
    </section>
  );
}
