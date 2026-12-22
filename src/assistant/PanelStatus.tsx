import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { LiveTurn } from './Chat';

export type PanelTone = 'rest' | 'busy' | 'waiting' | 'offline' | 'back';
export interface PanelState {
  text: string;
  tone: PanelTone;
}

// Short subjects for the header slot. The slot is a fixed width, so these stay brief.
const LOOKUP_SUBJECTS: Readonly<Record<string, string>> = {
  get_company: 'company',
  get_my_day: 'your day',
  find_companies: 'companies',
  get_pipeline: 'pipeline',
  get_scorecard: 'scorecard',
  get_campaign_results: 'campaigns',
  get_sequence_results: 'sequences',
  get_revenue: 'revenue',
};

export const READY: PanelState = { text: 'Ready', tone: 'rest' };

type Connection = 'online' | 'offline' | 'back';
export function useConnection() {
  const [connection, setConnection] = useState<Connection>(() =>
    globalThis.navigator?.onLine === false ? 'offline' : 'online',
  );
  const timer = useRef<number | undefined>(undefined);
  function recovered() {
    if (navigator.onLine === false) return;
    window.clearTimeout(timer.current);
    setConnection('back');
    timer.current = window.setTimeout(() => setConnection('online'), 3000);
  }
  useEffect(() => {
    function offline() {
      window.clearTimeout(timer.current);
      setConnection('offline');
    }
    window.addEventListener('offline', offline);
    window.addEventListener('online', recovered);
    return () => {
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', recovered);
      window.clearTimeout(timer.current);
    };
  }, []);
  return { connection, recovered };
}

/** What the header slot says, from the real turn events Chat already has. */
export function panelState(
  busy: 'sending' | 'loading' | null,
  live: Pick<LiveTurn, 'phase' | 'steps'> | null,
  waitingCard: boolean,
  connection: Connection = 'online',
): PanelState {
  if (connection === 'offline' || live?.phase === 'queued')
    return { text: `Offline · ${live?.phase === 'queued' ? 1 : 0} waiting`, tone: 'offline' };
  if (connection === 'back' && live?.phase !== 'reconnecting')
    return { text: 'Back online', tone: 'back' };
  if (busy === 'sending' && live) {
    if (live.phase === 'reconnecting') return { text: 'Reconnecting', tone: 'waiting' };
    if (live.phase === 'answering') return { text: 'Writing', tone: 'busy' };
    const running = [...live.steps].reverse().find((step) => step.state === 'running');
    if (running) {
      if (running.tool.startsWith('propose_')) return { text: 'Preparing a change', tone: 'busy' };
      const subject = Object.hasOwn(LOOKUP_SUBJECTS, running.tool)
        ? LOOKUP_SUBJECTS[running.tool]
        : null;
      return { text: subject ? `Looking up ${subject}` : 'Looking things up', tone: 'busy' };
    }
    return { text: 'Thinking', tone: 'busy' };
  }
  if (busy === 'sending') return { text: 'Thinking', tone: 'busy' };
  if (waitingCard) return { text: 'Waiting for you', tone: 'waiting' };
  return READY;
}

export function PanelStatus({ state }: { state: PanelState }) {
  return (
    <span className={`assistant-status is-${state.tone}`} role="status" title={state.text}>
      <span className="assistant-status-dot" aria-hidden="true" />
      <span className="assistant-status-text">{state.text}</span>
    </span>
  );
}

/** What a conversation tells the panel frame around it. */
export interface TurnReport {
  busy: 'sending' | 'loading' | null;
  live: Pick<LiveTurn, 'phase' | 'steps'> | null;
  historyOpen: boolean;
  connection: Connection;
}

export interface PanelBridge {
  /** Where the composer sits: the panel footer. Null until the footer mounts. */
  composerSlot: HTMLElement | null;
  report: (turn: TurnReport | null) => void;
  /** The conversation's own history toggle, kept current on each render. */
  history: { current: (() => void) | null };
  /** Starts a new chat, kept current on each render. */
  newChat: { current: (() => void) | null };
}

export const PanelBridgeContext = createContext<PanelBridge | null>(null);

export function usePanelBridge() {
  return useContext(PanelBridgeContext);
}

/**
 * Tells the panel header what the conversation is doing, or null while chat is not available.
 * A no-op outside the panel.
 */
export function useReportTurn(
  turn: TurnReport | null,
  toggleHistory: () => void,
  startNew: () => void,
) {
  const bridge = usePanelBridge();
  const toggle = useRef(toggleHistory);
  toggle.current = toggleHistory;
  const fresh = useRef(startNew);
  fresh.current = startNew;
  const report = bridge?.report;
  const history = bridge?.history;
  const newChat = bridge?.newChat;
  const key = JSON.stringify(
    turn && [
      turn.busy,
      turn.live?.phase ?? null,
      turn.live?.steps.map((step) => [step.tool, step.state]) ?? null,
      turn.historyOpen,
      turn.connection,
    ],
  );
  useEffect(() => {
    report?.(turn);
    // The key carries everything the header reads from the turn.
  }, [report, key]);
  useEffect(() => {
    if (!history || !newChat || !report) return;
    history.current = () => toggle.current();
    newChat.current = () => fresh.current();
    return () => {
      history.current = null;
      newChat.current = null;
      report(null);
    };
  }, [history, newChat, report]);
}
