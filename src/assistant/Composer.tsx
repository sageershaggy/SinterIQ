import { useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, Info, Square } from 'lucide-react';
import { actionHelp, type ActionHelpId } from '../../shared/action-help';
import { TipButton } from '../ui/InfoTip';
import { Alert } from '../ui';
import { usePanelBridge } from './PanelStatus';
import type { Starter } from './Starters';

export const COMPOSER_ID = 'assistant-input';

/** Puts the cursor back in the Ask IMT box, for example after Edit, Send or Stop. */
export function focusComposer(root: ParentNode = document) {
  const box = root.querySelector<HTMLTextAreaElement>('#' + COMPOSER_ID);
  if (!box) return;
  box.focus({ preventScroll: true });
  const end = box.value.length;
  box.setSelectionRange(end, end);
}

export function Composer({
  draft,
  setDraft,
  questions,
  tools,
  waiting,
  loading,
  error,
  send,
  stop,
}: {
  draft: string;
  setDraft: (value: string) => void;
  questions: Pick<Starter, 'text' | 'label'>[];
  /** The + menu beside the message box. */
  tools?: ReactNode;
  waiting: boolean;
  loading?: boolean;
  error: string;
  send: () => void;
  stop?: () => void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const bridge = usePanelBridge();
  const actionTip: ActionHelpId = 'assistant.send';
  const form = (
    <form
      className="assistant-compose"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim() && !waiting && !loading) {
          send();
          box.current?.focus({ preventScroll: true });
        }
      }}
    >
      {!draft && questions.length > 0 && (
        <div className="assistant-starters" role="group" aria-label="Suggested questions">
          {questions.map(({ text, label }) => (
            <TipButton
              tip={`Put “${text}” in the message box. You send it.`}
              key={text}
              type="button"
              className="assistant-chip"
              onClick={() => {
                setDraft(text);
                box.current?.focus();
              }}
            >
              {label}
            </TipButton>
          ))}
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      <div className="assistant-compose-box">
        {tools}
        <textarea
          id={COMPOSER_ID}
          aria-label="Ask IMT"
          aria-describedby="assistant-privacy"
          placeholder="Ask or tell IMT…"
          ref={box}
          rows={1}
          maxLength={4000}
          readOnly={waiting}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            // Shift+Enter makes a new line. Enter that picks a suggestion in an input method does not send.
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
        />
        {waiting && stop ? (
          <TipButton
            tip="Stop this answer."
            className="assistant-send is-stop"
            type="button"
            aria-label="Stop generating answer"
            onClick={() => {
              stop();
              box.current?.focus({ preventScroll: true });
            }}
          >
            <Square size={14} fill="currentColor" aria-hidden="true" />
          </TipButton>
        ) : (
          <TipButton
            tip={actionHelp[actionTip]}
            className="assistant-send"
            type="submit"
            aria-label={waiting ? 'Waiting for the answer' : 'Send'}
            aria-busy={waiting || undefined}
            disabled={loading || waiting || !draft.trim()}
          >
            <ArrowUp size={20} strokeWidth={2.2} aria-hidden="true" />
          </TipButton>
        )}
      </div>
      <details
        className="assistant-privacy"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !event.currentTarget.open) return;
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.open = false;
        }}
        onBlur={(event) => {
          // Moving on to another control closes the text, so it never covers what has focus.
          const next = event.relatedTarget;
          if (next && !event.currentTarget.contains(next)) event.currentTarget.open = false;
        }}
      >
        <summary>
          <span>AI can be wrong. Nothing changes until you confirm.</span>
          <Info size={14} aria-hidden="true" />
          <span className="visually-hidden">What is sent to the AI</span>
        </summary>
        <div className="assistant-privacy-text" tabIndex={-1}>
          <strong>What is sent to the AI</strong>
          <p id="assistant-privacy" className="assistant-note">
            Answers come from your IMT data. AI can be wrong. Check before you act. What you type,
            and website quotes that may include names, are sent to the AI provider. Call prep also
            uses this company’s hand-off and last call note. Reply help uses the latest reply with
            quotes, signatures and known contact details removed. The AI receives only the number of
            tasks due. Task titles appear only in the panel. Practice uses only this company’s
            website quotes and the current practice conversation. Answer lookup uses approved
            questions, brands and tags.
          </p>
        </div>
      </details>
    </form>
  );
  // Inside the panel the composer sits in the footer, below the scrolling transcript.
  if (!bridge) return form;
  return bridge.composerSlot ? createPortal(form, bridge.composerSlot) : null;
}
