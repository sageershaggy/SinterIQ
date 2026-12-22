import {
  BadgeCheck,
  BarChart3,
  Building2,
  ChevronRight,
  Compass,
  FileQuestion,
  Inbox,
  LayoutGrid,
  Phone,
  SearchCheck,
  Sun,
  type LucideIcon,
} from 'lucide-react';
import { TipButton } from '../ui/InfoTip';
import type { PageContext } from './pageContext';

export interface Starter {
  text: string;
  /** A short label for the row of buttons above the message box. */
  label: string;
  icon: LucideIcon;
}

const everything: Starter = { text: 'What can I do?', label: 'What can I do?', icon: LayoutGrid };
const scorecard: Starter = {
  text: 'How is this week’s scorecard?',
  label: 'Scorecard',
  icon: BarChart3,
};

/** Questions that fit the open page. A new chat lists them all. */
export function starters(
  { company_id, view }: Pick<PageContext, 'company_id' | 'view'>,
  sales = false,
): Starter[] {
  if (company_id !== null)
    return [
      { text: 'What is next for this company?', label: 'What is next?', icon: Compass },
      { text: 'What did the check find?', label: 'Check result', icon: SearchCheck },
      { text: 'What proof is missing?', label: 'Missing proof', icon: FileQuestion },
      everything,
    ];
  if (['leads', 'pipeline', 'review'].includes(view))
    return [
      { text: 'Which companies are assigned to me?', label: 'My companies', icon: Building2 },
      { text: 'Which companies are qualified?', label: 'Qualified', icon: BadgeCheck },
      scorecard,
      everything,
    ];
  return [
    { text: 'What should I do first today?', label: 'First today', icon: Sun },
    scorecard,
    // Sales has no Inbox.
    ...(sales
      ? []
      : [{ text: 'Which replies are waiting in the inbox?', label: 'Replies', icon: Inbox }]),
    { text: 'Which companies have calls due?', label: 'Calls due', icon: Phone },
    everything,
  ];
}

/** A few short next questions for an open conversation, without the one just asked. */
export function followUps(
  context: Pick<PageContext, 'company_id' | 'view'>,
  asked: string | undefined,
  sales = false,
): Starter[] {
  const plain = (text = '') => text.trim().toLowerCase().replace(/[’']/g, '');
  const rest = starters(context, sales).filter(
    (starter) => starter !== everything && plain(starter.text) !== plain(asked),
  );
  return plain(asked) === plain(everything.text)
    ? rest.slice(0, 3)
    : [...rest.slice(0, 2), everything];
}

export function StarterRows({
  items,
  disabled,
  draft = '',
  pick,
}: {
  items: Starter[];
  disabled?: boolean;
  /** What is in the message box. A question must not replace the person's own words. */
  draft?: string;
  pick: (text: string) => void;
}) {
  const typed = !!draft.trim() && !items.some((item) => item.text === draft);
  return (
    <ul className="assistant-starter-rows" aria-label="Suggested questions">
      {items.map(({ text, icon: Icon }) => (
        <li key={text}>
          <TipButton
            tip={
              typed
                ? 'Send or clear your message first.'
                : 'Put this question in the message box. You send it.'
            }
            type="button"
            className="assistant-starter-row"
            disabled={disabled || typed}
            onClick={() => pick(text)}
          >
            <Icon size={20} strokeWidth={1.8} aria-hidden="true" />
            <span>{text}</span>
            <ChevronRight size={18} aria-hidden="true" />
          </TipButton>
        </li>
      ))}
    </ul>
  );
}
