import React, { useState } from 'react';
import { CopyIcon } from './Icons';

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[([^\]]+)\]\((https?:\/\/[^)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`')) {
      nodes.push(<code key={key++} className="inline-code">{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*')) {
      nodes.push(<em key={key++}>{token.slice(1, -1)}</em>);
    } else if (match[2] && match[3]) {
      nodes.push(
        <a key={key++} href={match[3]} target="_blank" rel="noreferrer" className="md-link">
          {match[2]}
        </a>,
      );
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className="code-block">
      <div className="code-block-header">
        <span>{lang || 'code'}</span>
        <button type="button" className="icon-text-btn" onClick={handleCopy}>
          <CopyIcon size={12} /> {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="code"><code>{code}</code></pre>
    </div>
  );
}

export const MarkdownContent = React.memo(function MarkdownContent({ text }: { text: string }) {
  const blocks: React.ReactNode[] = [];
  const lines = text.split('\n');
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    // Fenced code block
    if (line.trimStart().startsWith('```')) {
      const lang = line.trimStart().slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trimStart().startsWith('```')) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(<CodeBlock key={key++} lang={lang} code={codeLines.join('\n')} />);
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Headings
    const hMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1]!.length;
      const content = renderInline(hMatch[2]!);
      if (level === 1) blocks.push(<h3 key={key++} className="md-h1">{content}</h3>);
      else if (level === 2) blocks.push(<h4 key={key++} className="md-h2">{content}</h4>);
      else blocks.push(<h5 key={key++} className="md-h3">{content}</h5>);
      i++;
      continue;
    }

    // Bullet list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: React.ReactNode[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]!)) {
        items.push(<li key={items.length}>{renderInline(lines[i]!.replace(/^\s*[-*]\s+/, ''))}</li>);
        i++;
      }
      blocks.push(<ul key={key++} className="md-list">{items}</ul>);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: React.ReactNode[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(<li key={items.length}>{renderInline(lines[i]!.replace(/^\s*\d+\.\s+/, ''))}</li>);
        i++;
      }
      blocks.push(<ol key={key++} className="md-list">{items}</ol>);
      continue;
    }

    // Paragraph (collect contiguous plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length
      && lines[i]!.trim()
      && !lines[i]!.trimStart().startsWith('```')
      && !/^#{1,3}\s+/.test(lines[i]!)
      && !/^\s*[-*]\s+/.test(lines[i]!)
      && !/^\s*\d+\.\s+/.test(lines[i]!)
    ) {
      paraLines.push(lines[i]!);
      i++;
    }
    blocks.push(<p key={key++} className="md-p">{renderInline(paraLines.join('\n'))}</p>);
  }

  return <div className="md-body">{blocks}</div>;
});

export function DiffPreview({ path, oldString, newString }: { path?: string; oldString: string; newString: string }) {
  const oldLines = oldString.split('\n');
  const newLines = newString.split('\n');
  return (
    <div className="diff-preview">
      {path && <div className="diff-header">{path}</div>}
      <div className="diff-body">
        {oldLines.map((line, i) => (
          <div key={`o-${i}`} className="diff-line del">
            <span className="diff-sign">-</span>
            <span>{line || ' '}</span>
          </div>
        ))}
        {newLines.map((line, i) => (
          <div key={`n-${i}`} className="diff-line add">
            <span className="diff-sign">+</span>
            <span>{line || ' '}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
