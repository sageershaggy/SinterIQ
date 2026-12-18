import type { ReactNode } from 'react';
import { CompanyBrief } from './CompanyBrief';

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
  function flush() {
    if (!lines.length) return;
    blocks.push(
      <Tag key={blocks.length}>
        {Tag === 'p'
          ? bold(lines.join('\n'))
          : lines.map((line, i) => <li key={i}>{bold(line)}</li>)}
      </Tag>,
    );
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
