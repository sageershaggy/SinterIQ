import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, Square } from 'lucide-react';
import { TipButton } from '../ui/InfoTip';
import { ActionWithTip, Alert } from '../ui';
import { usePanelBridge } from './PanelStatus';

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
  waiting,
  loading,
  error,
  send,
  stop,
}: {
  draft: string;
  setDraft: (value: string) => void;
  questions: string[];
  waiting: boolean;
  loading?: boolean;
  error: string;
  send: () => void;
  stop?: () => void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const bridge = usePanelBridge();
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
          {questions.map((question) => (
            <TipButton
              tip="Place this question in the editor for review."
              key={question}
              type="button"
              className="assistant-chip"
              onClick={() => {
                setDraft(question);
                box.current?.focus();
              }}
            >
              {question}
            </TipButton>
          ))}
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      <div className="assistant-compose-box">
        <textarea
          id={COMPOSER_ID}
          aria-label="Ask IMT"
          aria-describedby="assistant-privacy"
          placeholder="Ask or tell IMT…"
          ref={box}
          rows={2}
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
        <div className="assistant-compose-bar">
          <span className="assistant-compose-hint" aria-hidden="true">
            Enter to send · Shift+Enter for a new line
          </span>
          <ActionWithTip id="assistant.send" className="assistant-compose-actions">
            {waiting && stop ? (
              <button
                className="assistant-send is-stop"
                type="button"
                aria-label="Stop generating answer"
                onClick={() => {
                  stop();
                  box.current?.focus({ preventScroll: true });
                }}
              >
                <Square size={12} fill="currentColor" aria-hidden="true" />
              </button>
            ) : (
              <button
                className="assistant-send"
                type="submit"
                aria-label={waiting ? 'Waiting for the answer' : 'Send'}
                aria-busy={waiting || undefined}
                disabled={loading || waiting || !draft.trim()}
              >
                <ArrowUp size={16} strokeWidth={2.2} aria-hidden="true" />
              </button>
            )}
          </ActionWithTip>
        </div>
      </div>
      <div className="assistant-foot-line">
        <span>Answers from: IMT data</span>
        <span>Nothing changes until you confirm. AI can be wrong.</span>
      </div>
      <details className="assistant-privacy">
        <summary>What is sent to the AI</summary>
        <p id="assistant-privacy" className="assistant-note">
          AI can be wrong. Check before you act. What you type, and website quotes that may include
          names, are sent to the AI provider. Call prep also uses this company’s hand-off and last
          call note. Reply help uses the latest reply with quotes, signatures and known contact
          details removed. The AI receives only the number of tasks due. Task titles appear only
          in the panel. Practice uses only this company’s
          website quotes and the current practice conversation. Answer lookup uses approved questions,
          brands and tags.
        </p>
      </details>
    </form>
  );
  // Inside the panel the composer sits in the footer, below the scrolling transcript.
  if (!bridge) return form;
  return bridge.composerSlot ? createPortal(form, bridge.composerSlot) : null;
}
