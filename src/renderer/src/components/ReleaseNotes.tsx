import type { ReactNode } from 'react';
import { api } from '../lib/api';

interface ReleaseNotesProps {
  text: string;
  className?: string;
  /** Limits the height and scrolls the notes, for the update card. */
  compact?: boolean;
}

/**
 * A small Markdown renderer for release notes.
 *
 * The notes come from two places — GitHub's Markdown body and the bundled
 * CHANGELOG.md — and both use headings, bullets, bold text, code and links.
 * Rendering them as plain pre-wrapped text would leave the asterisks on screen,
 * so this understands just those five constructs and escapes everything else
 * through React's normal text rendering.
 */
export function ReleaseNotes({ text, className, compact = false }: ReleaseNotesProps) {
  const blocks = renderBlocks(text);
  if (blocks.length === 0) return null;
  return (
    <div className={`release-notes${compact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`}>
      {blocks}
    </div>
  );
}

function renderBlocks(text: string): ReactNode[] {
  const lines = (text ?? '').replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let list: ReactNode[] = [];
  let paragraph: string[] = [];
  let key = 0;

  const flushList = () => {
    if (list.length === 0) return;
    blocks.push(
      <ul className="release-notes-list" key={`list-${key++}`}>
        {list}
      </ul>
    );
    list = [];
  };

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    blocks.push(
      <p className="release-notes-paragraph" key={`p-${key++}`}>
        {inline(paragraph.join(' '))}
      </p>
    );
    paragraph = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();

    if (!line.trim()) {
      flushList();
      flushParagraph();
      continue;
    }
    if (/^---+$/.test(line.trim())) {
      flushList();
      flushParagraph();
      continue;
    }

    const heading = /^#{1,6}\s+(.+)$/.exec(line.trim());
    const boldHeading =
      !heading && /^\*\*([^*]+)\*\*$/.exec(line.trim()) ? line.trim().slice(2, -2) : null;
    if (heading || boldHeading) {
      flushList();
      flushParagraph();
      blocks.push(
        <h4 className="release-notes-heading" key={`h-${key++}`}>
          {heading ? heading[1] : boldHeading}
        </h4>
      );
      continue;
    }

    const bullet = /^\s*[-*+]\s+(.+)$/.exec(line) ?? /^\s*\d+\.\s+(.+)$/.exec(line);
    if (bullet) {
      flushParagraph();
      list.push(
        <li key={`li-${key++}`}>{inline(bullet[1])}</li>
      );
      continue;
    }

    flushList();
    paragraph.push(line.trim());
  }

  flushList();
  flushParagraph();
  return blocks;
}

/** Bold, inline code and links; everything else is plain text. */
function inline(value: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(value)) !== null) {
    if (match.index > lastIndex) parts.push(value.slice(lastIndex, match.index));
    const token = match[0];

    if (token.startsWith('**')) {
      parts.push(<strong key={`b-${match.index}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`')) {
      parts.push(<code key={`c-${match.index}`}>{token.slice(1, -1)}</code>);
    } else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (link && /^https?:\/\//i.test(link[2])) {
        parts.push(
          <a
            key={`a-${match.index}`}
            href={link[2]}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => {
              event.preventDefault();
              void api.app.openExternal(link[2]);
            }}
          >
            {link[1]}
          </a>
        );
      } else {
        parts.push(token);
      }
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < value.length) parts.push(value.slice(lastIndex));
  return parts;
}
