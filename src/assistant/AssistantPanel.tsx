import { TipButton } from '../ui/InfoTip';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { History, Maximize2, Minimize2, Sparkles, SquarePen, X } from 'lucide-react';
import { actionHelp, type ActionHelpId } from '../../shared/action-help';
import type { DayBrief } from '../../shared/assistant';
import { api } from '../api';
import { Alert, PageHelp, Spinner } from '../ui';
import { useViewAs } from '../ViewAs';
import { SuggestedHere } from './SuggestedHere';
import { Chat } from './Chat';
import type { BriefRequest } from './CompanyBrief';
import { DayBriefView } from './DayBriefView';
import { ContextChip } from './ContextChip';
import { Greeting } from './Greeting';
import {
  PanelBridgeContext,
  PanelStatus,
  panelState,
  type PanelBridge,
  type TurnReport,
} from './PanelStatus';
import { chatDestination, requestKey, type PageContext } from './pageContext';
import './panel-tokens.css';
import './AssistantPanel.css';
import './PanelShell.css';
import './CapabilityList.css';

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

/** True while a card in the panel waits for the person's decision. */
function useWaitingCard(root: HTMLElement | null) {
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (!root) return;
    const check = () => setWaiting(!!root.querySelector('[data-state="waiting"]'));
    check();
    const observer = new MutationObserver(check);
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-state'],
    });
    return () => observer.disconnect();
  }, [root]);
  return waiting;
}

function PanelDialog({
  brief,
  onBriefStart,
  context: page,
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
  // Removing the company from the context chip asks without it until another company opens.
  const [detached, setDetached] = useState<number | null>(null);
  const isDetached = page.company_id !== null && detached === page.company_id;
  const context = useMemo(
    () => (isDetached ? { ...page, company_id: null } : page),
    [page, isDetached],
  );
  const [wide, setWide] = useState(false);
  const [turn, setTurn] = useState<TurnReport | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [body, setBody] = useState<HTMLElement | null>(null);
  const history = useRef<(() => void) | null>(null);
  const newChat = useRef<(() => void) | null>(null);
  const bridge = useMemo<PanelBridge>(
    () => ({ composerSlot: slot, report: setTurn, history, newChat }),
    [slot],
  );
  const waitingCard = useWaitingCard(body);
  const viewedId = viewAs?.id ?? null;
  const actionTip: ActionHelpId = 'assistant.new_chat';
  const key = requestKey(context, realUser.id, viewedId, null);
  const panel = useRef<HTMLDialogElement>(null);
  const fromChat = useRef<PageContext | null>(null);

  useLayoutEffect(() => {
    const dialog = panel.current!;
    const narrow = window.matchMedia('(width < 900px)');
    function show() {
      dialog.close();
      if (narrow.matches) dialog.showModal();
      else dialog.show();
      // Start on the panel itself, not on the first small button and its tip.
      dialog.focus({ preventScroll: true });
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
      className={wide ? 'assistant-panel is-wide' : 'assistant-panel'}
      aria-label="Ask IMT"
      tabIndex={-1}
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
        fromChat.current = chatDestination(link.hash, context);
        if (link.hash === window.location.hash && context.company_id === null) onRepeatList();
        if (event.currentTarget.matches(':modal') && !draft) onClose();
      }}
    >
      <PanelBridgeContext.Provider value={bridge}>
        <header className="assistant-head">
          <div className="assistant-head-row">
            <Sparkles className="assistant-mark" size={22} aria-hidden="true" />
            <div className="assistant-head-title">
              <div className="assistant-head-line">
                <h2>{viewAs ? `${viewAs.name}'s day` : 'Ask IMT'}</h2>
                {/* Only a ready chat has a status; locked, off and View as show none. */}
                {turn && (
                  <PanelStatus
                    state={panelState(turn.busy, turn.live, waitingCard, turn.connection)}
                  />
                )}
              </div>
              <ContextChip
                page={page}
                detached={isDetached}
                onDetach={
                  viewAs
                    ? undefined
                    : () => {
                        // Keep the open conversation: this is the same as following a chat link.
                        fromChat.current = { ...page, company_id: null };
                        setDetached(page.company_id);
                      }
                }
              />
            </div>
            <span className="assistant-head-tools">
              {turn && (
                <TipButton
                  tip={actionHelp[actionTip]}
                  type="button"
                  className="assistant-icon"
                  aria-label="New chat"
                  disabled={!!turn.busy}
                  onClick={() => newChat.current?.()}
                >
                  <SquarePen size={18} aria-hidden="true" />
                </TipButton>
              )}
              {turn && (
                <TipButton
                  tip="Show or hide your earlier conversations in this project."
                  type="button"
                  className="assistant-icon"
                  aria-label="Conversations"
                  aria-expanded={turn.historyOpen}
                  disabled={!!turn.busy}
                  onClick={() => history.current?.()}
                >
                  <History size={18} aria-hidden="true" />
                </TipButton>
              )}
              <TipButton
                tip={
                  wide ? 'Make Ask IMT narrow again.' : 'Give Ask IMT more room beside the page.'
                }
                type="button"
                className="assistant-icon assistant-expand"
                data-readonly-allow="1"
                aria-label={wide ? 'Narrow panel' : 'Widen panel'}
                aria-pressed={wide}
                onClick={() => setWide(!wide)}
              >
                {wide ? (
                  <Minimize2 size={18} aria-hidden="true" />
                ) : (
                  <Maximize2 size={18} aria-hidden="true" />
                )}
              </TipButton>
              <TipButton
                tip="Close Ask IMT. Your draft stays."
                type="button"
                className="assistant-icon"
                data-readonly-allow="1"
                aria-label="Close Ask IMT"
                onClick={onClose}
              >
                <X size={20} aria-hidden="true" />
              </TipButton>
            </span>
          </div>
        </header>
        <div className="assistant-body" ref={setBody}>
          <PageHelp id="assistant" role={viewAs?.role ?? realUser.role} compact />
          <Chat
            intro={!viewAs && <Greeting name={realUser.name} context={context} />}
            suggested={(ask) => (
              <SuggestedHere key={`${key}:${refresh}`} context={context} ask={ask} />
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
        </div>
        <footer className="assistant-foot" ref={setSlot} />
      </PanelBridgeContext.Provider>
    </dialog>
  );
}
