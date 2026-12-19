import React, { useMemo } from 'react';

const SQL_KEYWORDS = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'JOIN',
  'INNER',
  'LEFT',
  'RIGHT',
  'OUTER',
  'CROSS',
  'ON',
  'AS',
  'AND',
  'OR',
  'NOT',
  'IN',
  'IS',
  'NULL',
  'LIKE',
  'BETWEEN',
  'GROUP',
  'BY',
  'HAVING',
  'ORDER',
  'ASC',
  'DESC',
  'LIMIT',
  'OFFSET',
  'DISTINCT',
  'UNION',
  'ALL',
  'CREATE',
  'VIEW',
  'TABLE',
  'INSERT',
  'INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'COUNT',
  'SUM',
  'AVG',
  'MIN',
  'MAX',
  'EXISTS',
  'WITH',
  'RECURSIVE',
]);

function highlightSql(source: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(--[^\n]*|'[^']*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(source)) !== null) {
    if (match.index > last) {
      nodes.push(source.slice(last, match.index));
    }
    const tok = match[0];
    if (tok.startsWith('--')) {
      nodes.push(
        <span key={key++} className="tok-cmt">
          {tok}
        </span>,
      );
    } else if (tok.startsWith("'")) {
      nodes.push(
        <span key={key++} className="tok-str">
          {tok}
        </span>,
      );
    } else if (/^\d/.test(tok)) {
      nodes.push(
        <span key={key++} className="tok-num">
          {tok}
        </span>,
      );
    } else if (SQL_KEYWORDS.has(tok.toUpperCase())) {
      nodes.push(
        <span key={key++} className="tok-kw">
          {tok}
        </span>,
      );
    } else {
      nodes.push(tok);
    }
    last = match.index + tok.length;
  }

  if (last < source.length) {
    nodes.push(source.slice(last));
  }
  if (source.endsWith('\n') || source.length === 0) {
    nodes.push('\n');
  }
  return nodes;
}

export interface SqlEditorProps {
  value: string;
  onChange: (next: string) => void;
  onRunShortcut: () => void;
  placeholder?: string;
}

export const SqlEditor: React.FC<SqlEditorProps> = ({
  value,
  onChange,
  onRunShortcut,
  placeholder = '-- Write your SQLite query here (Ctrl/Cmd + Enter to run)',
}) => {
  const lineCount = Math.max(6, value.split('\n').length);
  const highlighted = useMemo(() => highlightSql(value), [value]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      onRunShortcut();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const next = `${value.slice(0, start)}  ${value.slice(end)}`;
      onChange(next);
      requestAnimationFrame(() => {
        target.selectionStart = start + 2;
        target.selectionEnd = start + 2;
      });
    }
  };

  return (
    <div className="sql-editor-shell">
      <div className="sql-editor-inner">
        <div className="sql-gutter" aria-hidden="true">
          {Array.from({ length: lineCount }, (_, idx) => (
            <div key={idx}>{idx + 1}</div>
          ))}
        </div>
        <div className="sql-code-stage">
          <pre className="sql-highlight-layer" aria-hidden="true">
            {value.length === 0 ? <span className="tok-cmt">{placeholder}</span> : highlighted}
          </pre>
          <textarea
            className="sql-textarea"
            aria-label="SQL Query Editor"
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
          />
        </div>
      </div>
    </div>
  );
};
