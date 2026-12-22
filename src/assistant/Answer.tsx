import type { ReactNode } from 'react';
import { TipButton } from '../ui/InfoTip';
import { CompanyBrief } from './CompanyBrief';

/** A starter button asks its question through the panel (AssistantPanel listens). */
export const askEvent = 'imt-assistant-ask';
export function askAssistant(text: string) {
  window.dispatchEvent(new CustomEvent(askEvent, { detail: text }));
}

function bold(text: string) {
  return text
    .split(/\*\*([^*\n]+)\*\*/)
    .map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));
}

// Only format text. Links come separately from the server, never from the answer.
export function Answer({
  skill,
  content,
  links,
}: {
  skill?: string;
  content: string;
  links: { label: string; href: string }[];
}) {
  const blocks: ReactNode[] = [];
  let lines: string[] = [];
  let Tag: 'p' | 'ul' | 'ol' = 'p';
  // Only the server-built capability answer turns its "Try asking" list into buttons.
  let starters = false;
  function flush() {
    if (!lines.length) return;
    const asks = starters && Tag === 'ul';
    blocks.push(
      <Tag key={blocks.length} className={asks ? 'assistant-starters' : undefined}>
        {Tag === 'p'
          ? bold(lines.join('\n'))
          : lines.map((line, i) => (
              <li key={i}>
                {asks ? (
                  <TipButton
                    tip="Ask the assistant this question."
                    type="button"
                    className="text-button"
                    onClick={() => askAssistant(line)}
                  >
                    {line}
                  </TipButton>
                ) : (
                  bold(line)
                )}
              </li>
            ))}
      </Tag>,
    );
    if (Tag === 'p') starters = skill === 'capabilities' && lines.join('\n') === '**Try asking**';
    lines = [];
  }

  for (const line of content.split(/\r?\n/)) {
    const item = /^\s*([-*+]|\d+\.)\s+(.+)$/.exec(line);
    const tag = !item ? 'p' : item[1].endsWith('.') ? 'ol' : 'ul';
    if (!line.trim() || Tag !== tag) flush();
    Tag = tag;
    if (line.trim()) lines.push(item ? item[2] : line);
  }
  flush();
  return (
    <div className="assistant-answer">
      {skill === 'prepare-call' || skill === 'why-now' ? (
        <CompanyBrief content={content} />
      ) : (
        blocks
      )}
      {links.map(({ href, label }, i) => (
        <a key={i} href={href}>
          {label}
        </a>
      ))}
    </div>
  );
}
