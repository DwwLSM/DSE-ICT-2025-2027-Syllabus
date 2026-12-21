import React, { useMemo } from 'react';
import { parseExamMarkdown } from '../../../shared/examMarkdown.js';

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(text.slice(lastIdx, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={key++}>{renderInline(token.slice(2, -2))}</strong>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(<em key={key++}>{renderInline(token.slice(1, -1))}</em>);
    }
    lastIdx = match.index + token.length;
  }

  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }
  return nodes;
}

function renderLines(lines: readonly string[]): React.ReactNode {
  return lines.map((line, idx) => (
    <React.Fragment key={idx}>
      {idx > 0 && <br />}
      {renderInline(line)}
    </React.Fragment>
  ));
}

export const MarkdownView: React.FC<{ content: string; className?: string }> = ({
  content,
  className = '',
}) => {
  const blocks = useMemo(() => parseExamMarkdown(content), [content]);

  return (
    <div className={`md-content ${className}`.trim()}>
      {blocks.map((block, idx) => {
        switch (block.kind) {
          case 'heading':
            if (block.level === 1) return <h1 key={idx}>{renderInline(block.text)}</h1>;
            if (block.level === 2) return <h2 key={idx}>{renderInline(block.text)}</h2>;
            return <h3 key={idx}>{renderInline(block.text)}</h3>;

          case 'code':
            return (
              <pre key={idx}>
                <code>{block.code}</code>
              </pre>
            );

          case 'table':
            return (
              <div key={idx} className="md-table-wrap">
                <table>
                  <thead>
                    <tr>
                      {block.headers.map((h, hIdx) => (
                        <th key={hIdx}>{renderInline(h)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr key={rIdx}>
                        {block.headers.map((_, cIdx) => (
                          <td key={cIdx}>{renderInline(row[cIdx] ?? '')}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );

          case 'list':
            return block.ordered ? (
              <ol key={idx}>
                {block.items.map((item, iIdx) => (
                  <li key={iIdx}>{renderInline(item)}</li>
                ))}
              </ol>
            ) : (
              <ul key={idx}>
                {block.items.map((item, iIdx) => (
                  <li key={iIdx}>{renderInline(item)}</li>
                ))}
              </ul>
            );

          case 'subpart':
            return (
              <div
                key={idx}
                className={`md-subpart ${block.level === 'roman' ? 'md-subpart-roman' : ''} ${
                  block.lines.length === 0 ? 'md-subpart-header-only' : ''
                }`.trim()}
                data-subpart={block.label}
              >
                <span className="md-subpart-label">{block.label}</span>
                {block.lines.length > 0 && (
                  <div className="md-subpart-body">{renderLines(block.lines)}</div>
                )}
              </div>
            );

          case 'paragraph':
            return <p key={idx}>{renderLines(block.lines)}</p>;
        }
      })}
    </div>
  );
};
