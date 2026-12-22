import { createContext, useContext, useState } from 'react';
import { Copy } from 'lucide-react';
import { ActionWithTip, MenuItem } from '../ui';

export interface BriefRequest {
  company_id: number | null;
  text: string;
}
export const BriefLauncher = createContext<{
  launch: (request: BriefRequest) => void;
  canAskWhy: boolean;
} | null>(null);

export function BriefButton({
  id,
  stage,
  booked = false,
  inMenu = false,
}: {
  id: number;
  stage?: string;
  booked?: boolean;
  inMenu?: boolean;
}) {
  const launcher = useContext(BriefLauncher);
  if (!launcher) return null;
  const call = booked || stage === 'CALL_BOOKED';
  if (!call && (!launcher.canAskWhy || !['NEW', 'ASSIGNED', 'QUALIFIED'].includes(stage ?? '')))
    return null;
  const text = call ? 'Prepare for this call' : 'Why contact this company now?';
  const tipId = call ? 'company.brief_call' : 'company.brief_why';
  const btn = (
    <button
      type="button"
      className="button small"
      aria-controls="assistant-panel"
      title={
        call
          ? 'Ask AI using this company’s facts, hand-off and last call note'
          : 'Ask AI using this company’s check and recent activity'
      }
      onClick={() => launcher.launch({ company_id: id, text })}
    >
      {text}
    </button>
  );
  return inMenu ? <MenuItem tip={tipId}>{btn}</MenuItem> : <ActionWithTip id={tipId}>{btn}</ActionWithTip>;
}

/** Plain words for the brief's source tags; the stored answer keeps the exact tags. */
export function briefSourceLabel(source: string) {
  if (/^Check #\d+(?: rule \d+)?$/.test(source) || source === 'Check score')
    return 'Qualification check';
  if (/^DNA #\d+$/.test(source)) return 'Website';
  if (/^Website change #\d+$/.test(source)) return 'Website change';
  if (source === 'Company flow') return 'Next step';
  return source;
}

export function CompanyBrief({ content }: { content: string }) {
  const [status, setStatus] = useState('');
  const sections = content.split(/\n\n/).flatMap((block) => {
    const [heading, ...items] = block.split('\n');
    if (!heading.startsWith('## ')) return [];
    const lines = items.flatMap((item) => {
      const match = /^- (.+) \[([^\[\]]+)\]$/.exec(item);
      return match ? [{ text: match[1], source: briefSourceLabel(match[2]) }] : [];
    });
    return lines.length ? [{ title: heading.slice(3), lines }] : [];
  });
  async function copy() {
    const text = sections
      .map(({ title, lines }) =>
        [title, ...lines.map((row) => '- ' + row.text + ' [' + row.source + ']')].join('\n'),
      )
      .join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      setStatus('Copied');
    } catch {
      setStatus('Select the brief and copy it manually.');
    }
  }
  return (
    <article className="assistant-company-brief">
      <div className="assistant-row">
        <ActionWithTip id="assistant.copy_brief">
          <button type="button" className="text-button" onClick={copy}>
            <Copy size={14} /> Copy brief
          </button>
        </ActionWithTip>
        <span role="status">{status}</span>
      </div>
      {sections.map(({ title, lines }) => (
        <section key={title}>
          <h3>{title}</h3>
          <ul>
            {lines.map(({ text, source }, i) => (
              <li key={i}>
                {text} <small>[{source}]</small>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </article>
  );
}
