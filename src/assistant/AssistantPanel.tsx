import { TipButton } from '../ui/InfoTip';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { DayBrief } from '../../shared/assistant';
import { api } from '../api';
import { Alert, PageHelp, Spinner } from '../ui';
import { useViewAs } from '../ViewAs';
import { SuggestedHere } from './SuggestedHere';
import { askEvent } from './Answer';
import { Chat } from './Chat';
import type { BriefRequest } from './CompanyBrief';
import { DayBriefView } from './DayBriefView';
import { requestKey, type PageContext } from './pageContext';
import './AssistantPanel.css';

/**
 * A starter button in an answer asks its question here. While an answer is being written the
 * question waits in the box instead.
 */
export function AskBridge({
  ask,
  fill,
}: {
  ask?: (text: string) => void;
  fill: (text: string) => void;
}) {
  useEffect(() => {
    function listen(event: Event) {
      const text = (event as CustomEvent<unknown>).detail;
      if (typeof text !== 'string' || !text.trim()) return;
      if (ask) ask(text);
      else fill(text);
    }
    window.addEventListener(askEvent, listen);
    return () => window.removeEventListener(askEvent, listen);
  }, [ask, fill]);
  return null;
}

export function useAssistantOpen(
  accountId: number,
  context: PageContext | null,
  role: string,
  viewing: boolean,
) {
  const scope = JSON.stringify([accountId, context, role, viewing]);
  const [pending, setPending] = useState<{ scope: string; request: BriefRequest } | null>(null);
  const clearBrief = () => setPending(null);
  useEffect(() => {
    if (pending && pending.scope !== scope) clearBrief();
  }, [scope, pending]);
  const storageKey = `imt.assistant.open.${accountId}`;
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === '1';
    } catch {
      return false;
    }
  });
  function toggle() {
    clearBrief();
    setOpen(!open);
    try {
      localStorage.setItem(storageKey, open ? '0' : '1');
    } catch {
      // The panel still works without storage.
    }
  }
  const launcher =
    context && !viewing
      ? {
          canAskWhy: role !== 'sales',
          launch(request: BriefRequest) {
            if (!open) toggle();
            setPending({ scope, request });
          },
        }
      : null;
  return {
    open,
    toggle,
    launcher,
    brief: pending?.scope === scope ? pending.request : undefined,
    clearBrief,
  };
}

function Brief({ projectId, viewedId }: { projectId: number; viewedId: number | null }) {
  const [brief, setBrief] = useState<DayBrief | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = new URLSearchParams({
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    });
    if (viewedId !== null) query.set('person', String(viewedId));
    api<DayBrief>(`/projects/${projectId}/assistant/brief?${query}`, { signal })
      .then((result) => {
        if (!signal.aborted) setBrief(result);
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [projectId, viewedId, attempt]);

  if (failed) {
    return (
      <Alert>
        Could not load your day.{' '}
        <TipButton
          tip="Try loading the assistant again."
          type="button"
          className="text-button"
          data-readonly-allow="1"
          onClick={() => {
            setFailed(false);
            setAttempt((n) => n + 1);
          }}
        >
          Retry
        </TipButton>
      </Alert>
    );
  }
  return brief ? <DayBriefView brief={brief} /> : <Spinner text="Loading your day…" />;
}

interface PanelProps {
  brief?: BriefRequest;
  onBriefStart: () => void;
  refresh: number;
  onChanged: () => void;
  onClose: () => void;
  onRepeatList: () => void;
}

// App keys this state by project, account, role and View as, independently of the dialog.
export function AssistantPanel({
  open,
  context,
  ...props
}: PanelProps & { open: boolean; context: PageContext | null }) {
  const [draft, setDraft] = useState('');
  if (!open || !context) return null;
  return <PanelDialog {...props} context={context} draft={draft} setDraft={setDraft} />;
}

function PanelDialog({
  brief,
  onBriefStart,
  context,
  refresh,
  onChanged,
  onClose,
  onRepeatList,
  draft,
  setDraft,
}: PanelProps & {
  context: PageContext;
  draft: string;
  setDraft: (value: string) => void;
}) {
  const { realUser, viewAs } = useViewAs();
  const viewedId = viewAs?.id ?? null;
  const key = requestKey(context, realUser.id, viewedId, null);
  const panel = useRef<HTMLDialogElement>(null);
  const fromChat = useRef(false);

  useLayoutEffect(() => {
    const dialog = panel.current!;
    const narrow = window.matchMedia('(width < 900px)');
    function show() {
      dialog.close();
      if (narrow.matches) dialog.showModal();
      else dialog.show();
    }
    show();
    narrow.addEventListener('change', show);
    return () => {
      narrow.removeEventListener('change', show);
      dialog.close();
      document.getElementById('assistant-toggle')?.focus({ preventScroll: true });
    };
  }, []);

  // A modal handles Escape through cancel. The wide column also closes from the page.
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector(':modal')) {
        onClose();
      }
    }
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [onClose]);

  return (
    <dialog
      id="assistant-panel"
      ref={panel}
      className="assistant-panel"
      aria-label="Assistant"
      onKeyDown={(event) => {
        if (
          !event.currentTarget.matches(':modal') ||
          (event.target as Element).closest('dialog') !== event.currentTarget
        )
          return;
        event.stopPropagation();
        if (event.key !== 'Tab') return;
        const controls = event.currentTarget.querySelectorAll<HTMLElement>(
          'button:enabled, a[href], summary, input:enabled, textarea:enabled, select:enabled',
        );
        const visible = Array.from(controls).filter((el) => el.checkVisibility());
        const first = visible[0];
        const last = visible[visible.length - 1];
        if (document.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        const link = (event.target as HTMLElement).closest('a');
        if (
          !link ||
          event.defaultPrevented ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        fromChat.current = true;
        if (
          link.hash === window.location.hash &&
          context.company_id === null
        )
          onRepeatList();
        if (event.currentTarget.matches(':modal') && !draft) onClose();
      }}
    >
      <header>
        <h2>{viewAs ? `${viewAs.name}'s day` : 'Assistant'}</h2>
        <button
          type="button"
          className="icon-button"
          data-readonly-allow="1"
          aria-label="Close Assistant"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>
      <PageHelp id="assistant" role={viewAs?.role ?? realUser.role} compact />
      <Chat
        suggested={(ask) => (
          <>
            <AskBridge
              ask={ask && ((text) => ask({ company_id: context.company_id, text }))}
              fill={setDraft}
            />
            <SuggestedHere key={`${key}:${refresh}`} context={context} ask={ask} />
          </>
        )}
        brief={brief}
        onBriefStart={onBriefStart}
        context={context}
        accountId={realUser.id}
        viewing={!!viewAs}
        refresh={refresh}
        sales={realUser.role === 'sales'}
        canAssign={realUser.role === 'admin' && !viewAs}
        onChanged={onChanged}
        fromChat={fromChat}
        draft={draft}
        setDraft={setDraft}
      >
        {!viewAs && <h2>Start my day</h2>}
        <Brief key={`${key}:${refresh}`} projectId={context.project_id} viewedId={viewedId} />
      </Chat>
    </dialog>
  );
}
