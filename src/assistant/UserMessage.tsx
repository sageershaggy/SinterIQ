import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { Check, Copy, Pencil } from 'lucide-react';
import { TipButton } from '../ui/InfoTip';
import { focusComposer } from './Composer';

/** Puts an earlier question back in the composer so it can be changed and asked again. */
export function editQuestion(text: string, setDraft: (value: string) => void) {
  setDraft(text);
  // The composer re-renders with the text first, then takes the cursor at its end.
  requestAnimationFrame(() => focusComposer());
}

export function UserMessage({
  content,
  setDraft,
  disabled,
  children,
}: {
  content: string;
  setDraft: (value: string) => void;
  disabled?: boolean;
  /** A status line under the question, e.g. "That didn't go through. Retry". */
  children?: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <div className="assistant-turn-person">
      <p className="assistant-question">
        <span className="visually-hidden">You: </span>
        {content}
      </p>
      {children && <p className="assistant-question-status">{children}</p>}
      <div className="assistant-question-tools">
        <TipButton
          tip="Copy this question."
          type="button"
          className="assistant-tool"
          aria-label={copied ? 'Copied' : 'Copy question'}
          onClick={() => {
            void navigator.clipboard?.writeText(content).then(
              () => setCopied(true),
              () => {},
            );
          }}
        >
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          <span aria-hidden="true">{copied ? 'Copied' : 'Copy'}</span>
        </TipButton>
        <TipButton
          tip="Put this question back in the box to change it and ask again."
          type="button"
          className="assistant-tool"
          aria-label="Edit question"
          disabled={disabled}
          onClick={() => editQuestion(content, setDraft)}
        >
          <Pencil size={14} aria-hidden="true" />
          <span aria-hidden="true">Edit</span>
        </TipButton>
      </div>
    </div>
  );
}
