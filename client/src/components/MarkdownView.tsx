import React, { useMemo } from 'react';
import { parseExamMarkdown } from '../../../shared/examMarkdown.js';

type TextSegmentRenderer = (text: string) => React.ReactNode;

function renderInline(text: string, renderTextSegment?: TextSegmentRenderer): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      const plain = text.slice(lastIdx, match.index);
      nodes.push(
        renderTextSegment ? (
          <React.Fragment key={key++}>{renderTextSegment(plain)}</React.Fragment>
        ) : (
          plain
        ),
      );
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={key++}>{renderInline(token.slice(2, -2), renderTextSegment)}</strong>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(<em key={key++}>{renderInline(token.slice(1, -1), renderTextSegment)}</em>);
    }
    lastIdx = match.index + token.length;
  }

  if (lastIdx < text.length) {
    const tail = text.slice(lastIdx);
    nodes.push(
      renderTextSegment ? (
        <React.Fragment key={key++}>{renderTextSegment(tail)}</React.Fragment>
      ) : (
        tail
      ),
    );
  }
  return nodes;
}

function renderLines(
  lines: readonly string[],
  renderTextSegment?: TextSegmentRenderer,
): React.ReactNode {
  return lines.map((line, idx) => (
    <React.Fragment key={idx}>
      {idx > 0 && <br />}
      {renderInline(line, renderTextSegment)}
    </React.Fragment>
  ));
}

export const MarkdownView: React.FC<{
  content: string;
  className?: string;
  renderTextSegment?: TextSegmentRenderer;
}> = ({ content, className = '', renderTextSegment }) => {
  const blocks = useMemo(() => parseExamMarkdown(content), [content]);

  return (
    <div className={`md-content ${className}`.trim()}>
      {blocks.map((block, idx) => {
        switch (block.kind) {
          case 'heading':
            if (block.level === 1) return <h1 key={idx}>{renderInline(block.text, renderTextSegment)}</h1>;
            if (block.level === 2) return <h2 key={idx}>{renderInline(block.text, renderTextSegment)}</h2>;
            return <h3 key={idx}>{renderInline(block.text, renderTextSegment)}</h3>;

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
                        <th key={hIdx}>{renderInline(h, renderTextSegment)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr key={rIdx}>
                        {block.headers.map((_, cIdx) => (
                          <td key={cIdx}>{renderInline(row[cIdx] ?? '', renderTextSegment)}</td>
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
                  <li key={iIdx}>{renderInline(item, renderTextSegment)}</li>
                ))}
              </ol>
            ) : (
              <ul key={idx}>
                {block.items.map((item, iIdx) => (
                  <li key={iIdx}>{renderInline(item, renderTextSegment)}</li>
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
                  <div className="md-subpart-body">{renderLines(block.lines, renderTextSegment)}</div>
                )}
              </div>
            );

          case 'paragraph':
            return <p key={idx}>{renderLines(block.lines, renderTextSegment)}</p>;
        }
      })}
    </div>
  );
};
