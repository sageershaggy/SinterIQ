import { describeField } from '../shared/merge-fields';
import { TipButton } from './ui/InfoTip';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  Bold,
  Braces,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  Sparkles,
  Underline,
  Unlink,
} from 'lucide-react';
import type { EmailFile } from '../shared/email';
import type { EmailSnippet } from '../shared/template-library';
import { maxImageWidth, safeLink, sanitizeEmailHtml } from '../shared/email-html';
import { fileUrl, uploadEmailFile } from './emailFiles';
import './RichEmailEditor.css';

/**
 * A simple single-screen rich-text editor for email: bold, italic, underline, headings, lists,
 * links, images, quotes and merge fields, and nothing a mail client cannot show.
 *
 * The browser's editing surface does the typing; everything it produces is passed through the
 * shared email allowlist before it leaves this component, and the server runs the same
 * allowlist again before storing or sending. Pasted content is cleaned on the way in, and a
 * pasted or dropped picture is uploaded to the project rather than embedded.
 */
export function RichEmailEditor({
  value,
  onChange,
  projectId,
  mergeFields,
  mergeValues,
  dnaQuestions,
  snippets,
  label = 'Message',
  placeholder = 'Write your message…',
  readOnly = false,
  readOnlyTip,
  onError,
}: {
  value: string;
  onChange: (html: string) => void;
  projectId: number;
  mergeFields: string[];
  /** This company's values, so a person sees what a field will say. */
  mergeValues?: Record<string, string>;
  /** This project's DNA questions by field, so a DNA field shows its question. */
  dnaQuestions?: Record<string, string>;
  snippets?: EmailSnippet[];
  label?: string;
  placeholder?: string;
  readOnly?: boolean;
  readOnlyTip?: string;
  onError?: (message: string) => void;
}) {
  const editor = useRef<HTMLDivElement>(null);
  /** What the editor last reported or was given, so outside changes can be told apart. */
  const current = useRef<string | null>(null);
  const saved = useRef<Range | null>(null);
  const [active, setActive] = useState<Record<string, boolean>>({});
  const [linking, setLinking] = useState(false),
    [link, setLink] = useState('https://'),
    [linkError, setLinkError] = useState('');
  const [fields, setFields] = useState(false);
  const [snippetOpen, setSnippetOpen] = useState(false);
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editor.current || value === current.current) return;
    editor.current.innerHTML = value;
    current.current = value;
  }, [value]);
  useEffect(() => {
    try {
      // New lines become paragraphs, which is what the allowlist and the renderer expect.
      document.execCommand('defaultParagraphSeparator', false, 'p');
    } catch {
      /* Older engines ignore the setting; <div> is mapped to <p> by the sanitizer anyway. */
    }
    const track = () => {
      const selection = document.getSelection();
      if (!selection?.rangeCount || !editor.current?.contains(selection.anchorNode)) return;
      const block = String(document.queryCommandValue('formatBlock') || '').toLowerCase();
      setActive({
        bold: document.queryCommandState('bold'),
        italic: document.queryCommandState('italic'),
        underline: document.queryCommandState('underline'),
        insertUnorderedList: document.queryCommandState('insertUnorderedList'),
        insertOrderedList: document.queryCommandState('insertOrderedList'),
        h2: block === 'h2',
        h3: block === 'h3',
        blockquote: block === 'blockquote',
      });
    };
    document.addEventListener('selectionchange', track);
    return () => document.removeEventListener('selectionchange', track);
  }, []);

  const availableSnippets = snippets ?? [];
  const filteredSnippets =
    slashQuery === null
      ? availableSnippets
      : availableSnippets.filter((s) => {
          const q = slashQuery.toLowerCase();
          return (
            !q ||
            s.shortcut.toLowerCase().includes(q) ||
            s.title.toLowerCase().includes(q) ||
            s.body.toLowerCase().includes(q)
          );
        });

  function detectSlashTrigger() {
    if (!availableSnippets.length) {
      if (slashQuery !== null) setSlashQuery(null);
      return;
    }
    const sel = document.getSelection();
    if (!sel?.rangeCount || !sel.isCollapsed) {
      if (slashQuery !== null) setSlashQuery(null);
      return;
    }
    const node = sel.anchorNode;
    if (!node || node.nodeType !== Node.TEXT_NODE || !editor.current?.contains(node)) {
      if (slashQuery !== null) setSlashQuery(null);
      return;
    }
    const textBefore = (node.textContent || '').slice(0, sel.anchorOffset);
    const match = /(?:^|\s)\/([a-zA-Z0-9_-]{0,30})$/.exec(textBefore);
    if (match) {
      remember();
      setSlashQuery(match[1]);
      setSlashIndex(0);
    } else if (slashQuery !== null) {
      setSlashQuery(null);
    }
  }

  function insertSnippet(snippet: EmailSnippet, replaceSlash: boolean) {
    if (readOnly) return;
    restore();
    if (replaceSlash) {
      const sel = document.getSelection();
      const node = sel?.anchorNode;
      if (sel && node && node.nodeType === Node.TEXT_NODE) {
        const textBefore = (node.textContent || '').slice(0, sel.anchorOffset);
        const match = /(?:^|\s)(\/[a-zA-Z0-9_-]{0,30})$/.exec(textBefore);
        if (match) {
          const range = document.createRange();
          range.setStart(node, sel.anchorOffset - match[1].length);
          range.setEnd(node, sel.anchorOffset);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
    }
    document.execCommand('insertText', false, snippet.body);
    emit();
    setSlashQuery(null);
    setSnippetOpen(false);
  }

  function emit() {
    if (readOnly || !editor.current) return;
    const html = sanitizeEmailHtml(editor.current.innerHTML, { projectId });
    current.current = html;
    onChange(html);
    detectSlashTrigger();
  }
  function remember() {
    const selection = document.getSelection();
    if (selection?.rangeCount && editor.current?.contains(selection.anchorNode))
      saved.current = selection.getRangeAt(0).cloneRange();
  }
  function restore() {
    editor.current?.focus();
    const selection = document.getSelection();
    if (saved.current && selection) {
      selection.removeAllRanges();
      selection.addRange(saved.current);
    }
  }
  function run(command: string, argument?: string) {
    if (readOnly) return;
    editor.current?.focus();
    document.execCommand(command, false, argument);
    emit();
  }
  function block(tag: 'h2' | 'h3' | 'blockquote') {
    if (readOnly) return;
    const currentBlock = String(document.queryCommandValue('formatBlock') || '').toLowerCase();
    run('formatBlock', currentBlock === tag ? '<p>' : '<' + tag + '>');
  }
  function insertHtml(html: string) {
    if (readOnly) return;
    restore();
    document.execCommand('insertHTML', false, sanitizeEmailHtml(html, { projectId }));
    emit();
  }
  async function addImages(files: File[]) {
    if (readOnly) return;
    const images = files.filter((file) => /^image\/(png|jpeg)$/.test(file.type));
    if (!images.length) {
      onError?.('Add a PNG or JPG image.');
      return;
    }
    setUploading(true);
    try {
      for (const file of images) {
        const stored: EmailFile = await uploadEmailFile(projectId, file, 'image');
        const width = stored.width ? Math.min(stored.width, maxImageWidth) : maxImageWidth;
        const alt = stored.filename.replace(/\.[a-z]+$/i, '').replace(/"/g, '');
        insertHtml(
          '<img src="' +
            fileUrl(projectId, stored.id) +
            '" alt="' +
            alt +
            '" width="' +
            width +
            '">',
        );
      }
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setUploading(false);
    }
  }
  function applyLink() {
    if (readOnly) return;
    const href = safeLink(link);
    if (!href) {
      setLinkError('Use a full https:// address or a mailto: address.');
      return;
    }
    restore();
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed)
      document.execCommand(
        'insertHTML',
        false,
        sanitizeEmailHtml('<a href="' + href.replace(/"/g, '%22') + '">' + href + '</a>'),
      );
    else document.execCommand('createLink', false, href);
    emit();
    setLinking(false);
  }
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (readOnly) return;
    if (slashQuery !== null && filteredSnippets.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSlashIndex((i) => (i + 1) % filteredSnippets.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSlashIndex((i) => (i - 1 + filteredSnippets.length) % filteredSnippets.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        const picked = filteredSnippets[slashIndex] ?? filteredSnippets[0];
        if (picked) insertSnippet(picked, true);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setSlashQuery(null);
        return;
      }
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      remember();
      setLink('https://');
      setLinkError('');
      setLinking(true);
    }
  };
  const tool = (
    name: string,
    title: string,
    Icon: typeof Bold,
    action: () => void,
    pressed?: boolean,
  ) => (
    <button
      type="button"
      className={'rte-tool' + (pressed ? ' is-on' : '')}
      title={readOnly ? (readOnlyTip ?? 'Read-only') : title}
      aria-label={title}
      aria-pressed={pressed}
      disabled={readOnly}
      // Keep the text selection: a mousedown on a button would otherwise take the focus.
      onMouseDown={(event) => event.preventDefault()}
      onClick={action}
      key={name}
    >
      <Icon size={15} />
    </button>
  );
  return (
    <div className="rte">
      <div className="rte-toolbar" role="toolbar" aria-label={label + ' formatting'}>
        {tool('bold', 'Bold', Bold, () => run('bold'), active.bold)}
        {tool('italic', 'Italic', Italic, () => run('italic'), active.italic)}
        {tool('underline', 'Underline', Underline, () => run('underline'), active.underline)}
        <span className="rte-divider" />
        {tool('h2', 'Heading', Heading2, () => block('h2'), active.h2)}
        {tool('h3', 'Subheading', Heading3, () => block('h3'), active.h3)}
        {tool(
          'ul',
          'Bulleted list',
          List,
          () => run('insertUnorderedList'),
          active.insertUnorderedList,
        )}
        {tool(
          'ol',
          'Numbered list',
          ListOrdered,
          () => run('insertOrderedList'),
          active.insertOrderedList,
        )}
        {tool('quote', 'Quote', Quote, () => block('blockquote'), active.blockquote)}
        <span className="rte-divider" />
        {tool('link', 'Link (Ctrl+K)', Link2, () => {
          remember();
          setLink('https://');
          setLinkError('');
          setLinking(true);
        })}
        {tool('unlink', 'Remove link', Unlink, () => run('unlink'))}
        {tool('image', uploading ? 'Uploading image…' : 'Image', ImageIcon, () => {
          remember();
          fileInput.current?.click();
        })}
        {availableSnippets.length > 0 && (
          <div className="rte-snippets-wrap">
            <TipButton
              tip="Choose reusable text to insert."
              type="button"
              className="rte-tool rte-tool-wide"
              title={readOnly ? (readOnlyTip ?? 'Read-only') : 'Insert snippet (or type / in the message)'}
              aria-haspopup="menu"
              aria-expanded={!readOnly && snippetOpen}
              disabled={readOnly}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (readOnly) return;
                remember();
                setFields(false);
                setSnippetOpen((open) => !open);
              }}
            >
              <Sparkles size={14} />
              Snippet (/)
            </TipButton>
            {!readOnly && snippetOpen && (
              <div className="rte-menu rte-snippet-menu" role="menu">
                {availableSnippets.map((snippet) => (
                  <TipButton
                    tip="Insert this snippet into the message."
                    key={snippet.id}
                    type="button"
                    role="menuitem"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => insertSnippet(snippet, false)}
                  >
                    <strong>/{snippet.shortcut}</strong> — {snippet.title}
                  </TipButton>
                ))}
              </div>
            )}
          </div>
        )}
        <div className="rte-fields">
          <TipButton
            tip="Choose a field to personalize the message."
            type="button"
            className="rte-tool rte-tool-wide"
            title={readOnly ? (readOnlyTip ?? 'Read-only') : undefined}
            aria-haspopup="menu"
            aria-expanded={!readOnly && fields}
            disabled={readOnly}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (readOnly) return;
              remember();
              setFields((open) => !open);
            }}
          >
            <Braces size={15} />
            Merge field
          </TipButton>
          {!readOnly && fields && (
            <div className="rte-menu" role="menu">
              {mergeFields.map((field) => {
                const info = describeField(field, dnaQuestions);
                return (
                <TipButton
                  tip={
                    info
                      ? 'From: ' + info.from + '.'
                      : 'Insert this field at the cursor.'
                  }
                  key={field}
                  type="button"
                  role="menuitem"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    restore();
                    document.execCommand('insertText', false, '{{' + field + '}}');
                    emit();
                    setFields(false);
                  }}
                >
                  <strong>{info?.label ?? field}</strong>
                  <code>{'{{' + field + '}}'}</code>
                  {mergeValues && (
                    <span className={mergeValues[field] ? undefined : 'rte-menu-empty'}>
                      {mergeValues[field] || 'Nothing saved for this company'}
                    </span>
                  )}
                  {info && <small>{info.from}</small>}
                </TipButton>
                );
              })}
            </div>
          )}
        </div>
        <input
          ref={fileInput}
          type="file"
          accept="image/png,image/jpeg"
          hidden
          disabled={readOnly}
          onChange={(event) => {
            const files = [...(event.target.files || [])];
            event.target.value = '';
            if (readOnly) return;
            void addImages(files);
          }}
        />
      </div>
      {!readOnly && linking && (
        <div className="rte-linkbar">
          <label>
            Link address
            <input
              autoFocus
              value={link}
              maxLength={2000}
              onChange={(event) => setLink(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  applyLink();
                }
                if (event.key === 'Escape') setLinking(false);
              }}
            />
          </label>
          <TipButton tip="Insert the link into the message." type="button" className="button small primary" onClick={applyLink}>
            Add link
          </TipButton>
          <button type="button" className="text-button" onClick={() => setLinking(false)}>
            Cancel
          </button>
          {linkError && <small className="rte-error">{linkError}</small>}
        </div>
      )}
      {!readOnly && slashQuery !== null && (
        <div className="rte-slash-bar" role="listbox" aria-label="Insert snippet">
          <span className="rte-slash-hint">Snippets matching “/{slashQuery}”</span>
          {filteredSnippets.length === 0 ? (
            <span className="muted">No matching snippets</span>
          ) : (
            <div className="rte-slash-list">
              {filteredSnippets.slice(0, 6).map((snippet, idx) => (
                <TipButton
                  tip="Insert this snippet into the message."
                  key={snippet.id}
                  type="button"
                  role="option"
                  aria-selected={idx === slashIndex}
                  className={idx === slashIndex ? 'is-active' : ''}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => insertSnippet(snippet, true)}
                >
                  <code>/{snippet.shortcut}</code>
                  <span>{snippet.title}</span>
                </TipButton>
              ))}
            </div>
          )}
        </div>
      )}
      <div
        ref={editor}
        className="rte-surface"
        contentEditable={!readOnly}
        role="textbox"
        aria-multiline="true"
        aria-readonly={readOnly || undefined}
        aria-label={label}
        data-placeholder={placeholder}
        suppressContentEditableWarning
        onInput={emit}
        onBlur={remember}
        onKeyDown={keys}
        onPaste={(event) => {
          event.preventDefault();
          if (readOnly) return;
          const files = [...event.clipboardData.files];
          if (files.length) {
            remember();
            void addImages(files);
            return;
          }
          const html = event.clipboardData.getData('text/html');
          const text = event.clipboardData.getData('text/plain');
          if (html)
            document.execCommand('insertHTML', false, sanitizeEmailHtml(html, { projectId }));
          else document.execCommand('insertText', false, text);
          emit();
        }}
        onDrop={(event) => {
          if (readOnly) {
            event.preventDefault();
            return;
          }
          const files = [...event.dataTransfer.files];
          if (!files.length) return;
          event.preventDefault();
          remember();
          void addImages(files);
        }}
      />
    </div>
  );
}
