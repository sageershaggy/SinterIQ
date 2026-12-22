import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, MessageSquare, Pencil } from 'lucide-react';
import { assistantOption, optionText, type AssistantOption } from '../../shared/assistant-options';
import type { Lead } from '../../shared/types';
import { api } from '../api';
import { focusWithoutTip, TipButton } from '../ui/InfoTip';
import { Alert, Spinner } from '../ui';
import { focusComposer } from './Composer';
import type { PageContext } from './pageContext';
import { editQuestion } from './UserMessage';

const SHOWN = 6;

/** The server's capability text as titled lists. Lines before the first title are the intro. */
export function capabilityGroups(content: string) {
  const intro: string[] = [];
  const groups: { title: string; items: string[] }[] = [];
  for (const line of content.split(/\r?\n/)) {
    const title = /^\*\*(.+)\*\*$/.exec(line.trim())?.[1];
    if (title) groups.push({ title, items: [] });
    else if (line.startsWith('- ') && groups.length) groups.at(-1)!.items.push(line.slice(2));
    else if (line.trim()) intro.push(line.trim());
  }
  return { intro: intro.join(' '), groups };
}

/** Adds to a message the person is writing. Only an untouched sentence from the last click goes. */
export function nextDraft(draft: string, last: string, sentence: string) {
  const own = (last && draft.endsWith(last) ? draft.slice(0, -last.length) : draft).trimEnd();
  return own ? own + '\n' + sentence : sentence;
}

function CompanyPick({
  projectId,
  pick,
  close,
}: {
  projectId: number;
  pick: (id: number) => void;
  close: () => void;
}) {
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<Pick<Lead, 'id' | 'name'>[] | null>(null);
  const [error, setError] = useState('');
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError('');
    const timer = setTimeout(
      () => {
        api<{ leads: Lead[] }>(
          `/projects/${projectId}/leads?search=${encodeURIComponent(search.trim())}&page_size=6`,
          { signal },
        ).then(
          ({ leads }) => !signal.aborted && setFound(leads),
          (e) => !signal.aborted && setError(e instanceof Error ? e.message : 'Please try again.'),
        );
      },
      search ? 250 : 0,
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [projectId, search]);
  return (
    <div
      className="assistant-pick"
      role="group"
      aria-label="Choose a company"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        // Close the picker only, not the whole panel.
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <label>
        Which company?
        <input
          ref={box}
          type="search"
          placeholder="Search by name"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            // Old names must not stay clickable under a new search.
            setFound(null);
          }}
        />
      </label>
      {error ? (
        <Alert>{error}</Alert>
      ) : !found ? (
        <Spinner text="Loading companies…" />
      ) : found.length ? (
        <ul>
          {found.map(({ id, name }) => (
            <li key={id}>
              <TipButton
                tip="Use this company."
                type="button"
                className="text-button"
                onClick={() => pick(id)}
              >
                {name}
              </TipButton>
            </li>
          ))}
        </ul>
      ) : (
        <p>No companies found.</p>
      )}
      <TipButton
        tip="Close this list. Nothing changes."
        type="button"
        className="text-button"
        onClick={close}
      >
        Cancel
      </TipButton>
    </div>
  );
}

/** "What can I do?" with a button for each option. Nothing changes without a card and Confirm. */
export function CapabilityList({
  content,
  context,
  disabled,
  ask,
  draft,
  setDraft,
}: {
  content: string;
  context: Pick<PageContext, 'project_id' | 'company_id'>;
  disabled: boolean;
  /** Practice needs its own conversation: every message in it is part of the call. */
  ask: (text: string, separate?: boolean) => void;
  draft: string;
  setDraft: (value: string) => void;
}) {
  const [all, setAll] = useState<ReadonlySet<string>>(new Set());
  const [picking, setPicking] = useState<string | null>(null);
  const filled = useRef('');
  const opener = useRef<HTMLButtonElement | null>(null);
  const { intro, groups } = capabilityGroups(content);

  const companyId = context.company_id;
  useEffect(() => setPicking(null), [disabled, companyId]);

  function run(option: AssistantOption, picked?: number) {
    setPicking(null);
    if (option.ask) {
      ask(optionText(option.ask, picked), option.needs.includes('practice'));
      // The picker held the focus and is gone now.
      if (picked) requestAnimationFrame(() => focusComposer());
      return;
    }
    // The number keeps the sentence on this company if the person opens another one before sending.
    const sentence = optionText(option.fill!, picked ?? companyId);
    editQuestion(nextDraft(draft, filled.current, sentence), setDraft);
    filled.current = sentence;
  }

  return (
    <div className="assistant-answer assistant-options">
      <p>{intro}</p>
      {groups.map(({ title, items }) => {
        const starters = title === 'Try asking';
        const open = all.has(title) || items.length <= SHOWN + 1;
        return (
          <section key={title} aria-label={title}>
            <h3>{title}</h3>
            <ul>
              {(open ? items : items.slice(0, SHOWN)).map((text) => {
                const option = starters ? undefined : assistantOption(text);
                // An older answer may hold a line that has since been reworded.
                if (!option && !starters) return <li key={text}>{text}</li>;
                const needsCompany =
                  !!(option?.ask ?? option?.fill)?.includes('{company}') && companyId === null;
                const asks = starters || !!option?.ask;
                return (
                  <li key={text}>
                    <TipButton
                      tip={
                        needsCompany
                          ? 'Choose a company first. Nothing changes until you confirm.'
                          : asks
                            ? 'Ask this now. Nothing changes until you confirm.'
                            : 'Put this in the message box so you can finish it.'
                      }
                      type="button"
                      className="assistant-option"
                      disabled={disabled}
                      aria-expanded={needsCompany ? picking === text : undefined}
                      onClick={(event) => {
                        opener.current = event.currentTarget;
                        if (!option) ask(text);
                        else if (needsCompany) setPicking(picking === text ? null : text);
                        else run(option);
                      }}
                    >
                      {asks ? (
                        <MessageSquare size={14} aria-hidden="true" />
                      ) : (
                        <Pencil size={14} aria-hidden="true" />
                      )}
                      <span>{text}</span>
                    </TipButton>
                    {picking === text && option && needsCompany && !disabled && (
                      <CompanyPick
                        projectId={context.project_id}
                        pick={(id) => run(option, id)}
                        close={() => {
                          setPicking(null);
                          focusWithoutTip(opener.current);
                        }}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
            {items.length > SHOWN + 1 && (
              <TipButton
                tip={open ? 'Show only the most used.' : 'Show everything in this group.'}
                type="button"
                className="text-button assistant-options-more"
                aria-expanded={open}
                onClick={() => {
                  const next = new Set(all);
                  if (!next.delete(title)) next.add(title);
                  setAll(next);
                  setPicking(null);
                }}
              >
                {open ? (
                  <ChevronUp size={14} aria-hidden="true" />
                ) : (
                  <ChevronDown size={14} aria-hidden="true" />
                )}
                {open ? 'Show fewer' : `Show all ${items.length}`}
              </TipButton>
            )}
          </section>
        );
      })}
    </div>
  );
}
