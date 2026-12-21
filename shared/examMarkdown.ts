/**
 * Shared Exam-Paper Markdown Blockizer & Sub-Part Normalizer (Inner Core)
 *
 * State Invariants:
 * - Never mutates fenced code blocks (```), inline code spans (`...`), or Markdown pipe tables.
 * - Normalizes HKDSE exam sub-parts (`(a)`–`(d)` and `(i)`–`(iv)`) into distinct structured `subpart` blocks whether authored inline (`(a) ... (b) ...`) or separated by single newlines.
 * - Never splits ordinary parenthetical prose or code identifiers such as `len(a)` or `(e.g., ...)`:
 *   - Inline splitting only triggers outside backticks, when preceded by whitespace (not alphanumeric), followed by whitespace, AND at least two sub-part markers appear in the same prose segment.
 *   - Line-leading sub-parts (`^\s*\(([a-d]|i{1,3}|iv)\)(?:\s+|$)`) always start a clean sub-part block, joining an immediately following prose line when the label stands alone (e.g. `(a)\nAnswer...`) while keeping code blocks/lists cleanly beneath standalone labels (e.g. `(b)\n```css`).
 * - Preserves intentional single line breaks (after sentence/colon terminators or indented unfenced code) while smoothly rejoining 74-column soft-wrapped YAML prose.
 *
 * Ownership & Boundaries:
 * - Pure TypeScript module in `shared/`; zero React, DOM, or Node I/O dependencies.
 * - Consumed by `client/src/components/MarkdownView.tsx` across all four question studios in both Static and Full-Stack modes.
 *
 * Concurrency & Performance:
 * - Linear single-pass O(N) parse over prompt/answer length; sub-millisecond per question.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not output raw HTML strings (rendering stays declarative React JSX to preserve XSS safety).
 * - Do not alter question wording or punctuation inside student prompts.
 */

export type MarkdownBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'code'; language?: string; code: string }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'paragraph'; lines: string[] }
  | { kind: 'subpart'; label: string; level: 'alpha' | 'roman'; lines: string[] };

const ALPHA_MARKERS = new Set(['(a)', '(b)', '(c)', '(d)']);
const ROMAN_MARKERS = new Set(['(i)', '(ii)', '(iii)', '(iv)']);
const LINE_START_SUBPART_RE = /^\s*(\((?:[a-d]|i{1,3}|iv)\))(?:\s+(.*)|)$/;
const INLINE_MARKER_RE = /\((?:[a-d]|i{1,3}|iv)\)/g;
const UNFENCED_CODE_START_RE = /^(?:\s{2,}\S|(?:def|for|while|if|elif|else:|return|class|import|from|SELECT|CREATE|INSERT|UPDATE|DELETE)\b)/;

function isTableSeparator(line: string): boolean {
  return /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  const cleaned = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return cleaned.split('|').map((cell) => cell.trim());
}

function isBlockBoundaryLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed === '') return true;
  if (trimmed.startsWith('```')) return true;
  if (/^(#{1,3})\s+/.test(trimmed)) return true;
  if (/^\s*[-*]\s+/.test(line)) return true;
  if (/^\s*\d+\.\s+/.test(line)) return true;
  return false;
}

function subpartLevel(label: string): 'alpha' | 'roman' {
  return ROMAN_MARKERS.has(label) ? 'roman' : 'alpha';
}

interface InlineMarkerMatch {
  index: number;
  label: string;
}

/**
 * Finds valid exam sub-part markers in a single line while skipping all inline
 * backtick code spans (`...`). Requires start-of-string or whitespace before
 * the marker (never alphanumeric like `len(a)`) and whitespace or end-of-string after.
 */
function findInlineSubpartMarkers(text: string): InlineMarkerMatch[] {
  // Build mask of backtick inline code spans
  const codeRanges: Array<[number, number]> = [];
  let inCode = false;
  let codeStart = 0;
  for (let idx = 0; idx < text.length; idx += 1) {
    if (text[idx] === '`') {
      if (!inCode) {
        inCode = true;
        codeStart = idx;
      } else {
        codeRanges.push([codeStart, idx]);
        inCode = false;
      }
    }
  }

  const isInsideCode = (pos: number): boolean =>
    codeRanges.some(([s, e]) => pos >= s && pos <= e);

  const matches: InlineMarkerMatch[] = [];
  INLINE_MARKER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_MARKER_RE.exec(text)) !== null) {
    const start = m.index;
    const label = m[0];
    const end = start + label.length;
    if (isInsideCode(start)) continue;

    // Must be at start of string or preceded by whitespace (blocks `len(a)`, `f(i)`, `a(b)`)
    const prevChar = start > 0 ? text[start - 1] ?? '' : '';
    if (start > 0 && !/\s/.test(prevChar)) continue;

    // Must be at end of string or followed by whitespace (blocks `(a))`, `(i),` inline refs)
    const nextChar = end < text.length ? text[end] ?? '' : '';
    if (end < text.length && !/\s/.test(nextChar)) continue;

    matches.push({ index: start, label });
  }

  return matches;
}

/**
 * Splits a joined prose segment containing >= 2 inline sub-part markers into
 * optional lead-in text plus distinct sub-part segments.
 */
function expandInlineSubparts(
  text: string,
): Array<{ kind: 'text'; text: string } | { kind: 'subpart'; label: string; text: string }> {
  const markers = findInlineSubpartMarkers(text);

  // Check if we have a legitimate sequence (at least 2 markers in the same family,
  // or a single marker strictly at index 0)
  const alphaCount = markers.filter((m) => ALPHA_MARKERS.has(m.label)).length;
  const romanCount = markers.filter((m) => ROMAN_MARKERS.has(m.label)).length;

  const validMarkers = markers.filter((m, idx) => {
    if (idx === 0 && m.index === 0) return true;
    if (ALPHA_MARKERS.has(m.label)) return alphaCount >= 2;
    if (ROMAN_MARKERS.has(m.label)) return romanCount >= 2;
    return false;
  });

  if (validMarkers.length === 0) {
    return [{ kind: 'text', text }];
  }

  const parts: Array<
    { kind: 'text'; text: string } | { kind: 'subpart'; label: string; text: string }
  > = [];

  const first = validMarkers[0]!;
  if (first.index > 0) {
    const lead = text.slice(0, first.index).trim();
    if (lead) {
      parts.push({ kind: 'text', text: lead });
    }
  }

  for (let k = 0; k < validMarkers.length; k += 1) {
    const cur = validMarkers[k]!;
    const next = validMarkers[k + 1];
    const bodyStart = cur.index + cur.label.length;
    const bodyEnd = next ? next.index : text.length;
    const body = text.slice(bodyStart, bodyEnd).trim();
    parts.push({ kind: 'subpart', label: cur.label, text: body });
  }

  return parts;
}

/**
 * Decides whether a single newline between two consecutive non-empty prose lines
 * is an intentional line break vs. a soft-wrapped YAML line continuation.
 */
function isIntentionalLineBreak(prevLine: string, nextLine: string): boolean {
  const prevTrim = prevLine.trimEnd();
  const nextTrim = nextLine.trim();
  if (!prevTrim || !nextTrim) return true;

  // Unfenced code indentation or keywords (e.g., Python snippets in sample_answer)
  if (UNFENCED_CODE_START_RE.test(nextLine) && (prevTrim.endsWith(':') || UNFENCED_CODE_START_RE.test(prevLine))) {
    return true;
  }

  // Previous line ends with a clear sentence or step terminator and next starts a fresh clause/formula
  if (/[.:?!]$/.test(prevTrim) && /^(?:[A-Z`*_0-9(])/.test(nextTrim)) {
    return true;
  }

  return false;
}

/**
 * Joins raw prose lines within a single paragraph block:
 * - Soft-wrapped continuation lines join with a single space.
 * - Intentional line breaks remain separate lines.
 */
function foldProseLines(rawLines: string[]): string[] {
  const folded: string[] = [];
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    if (folded.length === 0) {
      folded.push(trimmed);
      continue;
    }

    const prev = folded[folded.length - 1]!;
    if (isIntentionalLineBreak(prev, raw)) {
      const keepIndent = /^\s{2,}/.test(raw) && UNFENCED_CODE_START_RE.test(raw);
      folded.push(keepIndent ? raw.trimEnd() : trimmed);
    } else {
      folded[folded.length - 1] = `${prev} ${trimmed}`;
    }
  }
  return folded;
}

function pushProseSegment(blocks: MarkdownBlock[], rawLines: string[]): void {
  const foldedLines = foldProseLines(rawLines);
  if (foldedLines.length === 0) return;

  // Expand any line containing inline sub-part markers into distinct blocks
  let pendingParagraphLines: string[] = [];
  const flushParagraph = (): void => {
    if (pendingParagraphLines.length > 0) {
      blocks.push({ kind: 'paragraph', lines: pendingParagraphLines });
      pendingParagraphLines = [];
    }
  };

  for (const line of foldedLines) {
    const expanded = expandInlineSubparts(line);
    const hasSubpart = expanded.some((p) => p.kind === 'subpart');
    if (!hasSubpart) {
      pendingParagraphLines.push(line);
      continue;
    }

    for (const seg of expanded) {
      if (seg.kind === 'text') {
        pendingParagraphLines.push(seg.text);
      } else {
        flushParagraph();
        blocks.push({
          kind: 'subpart',
          label: seg.label,
          level: subpartLevel(seg.label),
          lines: seg.text ? [seg.text] : [],
        });
      }
    }
  }
  flushParagraph();
}

export function parseExamMarkdown(content: string): MarkdownBlock[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (trimmed === '') {
      i += 1;
      continue;
    }

    // 1. Fenced code block — completely untouched
    if (trimmed.startsWith('```')) {
      const language = trimmed.slice(3).trim() || undefined;
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
        codeLines.push(lines[i] ?? '');
        i += 1;
      }
      i += 1;
      blocks.push({ kind: 'code', language, code: codeLines.join('\n') });
      continue;
    }

    // 2. Markdown pipe table — completely untouched
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? '')) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim() !== '') {
        rows.push(splitTableRow(lines[i] ?? ''));
        i += 1;
      }
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }

    // 3. Headings
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = (headingMatch[1]?.length ?? 2) as 1 | 2 | 3;
      blocks.push({ kind: 'heading', level, text: headingMatch[2] ?? '' });
      i += 1;
      continue;
    }

    // 4. Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i] ?? '')) {
        items.push((lines[i] ?? '').replace(/^\s*[-*]\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'list', ordered: false, items });
      continue;
    }

    // 5. Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i] ?? '')) {
        items.push((lines[i] ?? '').replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'list', ordered: true, items });
      continue;
    }

    // 6. Line-leading exam sub-part: `(a) ...`, `(b)`, `(i) ...`
    const subMatch = LINE_START_SUBPART_RE.exec(line);
    if (subMatch) {
      const label = subMatch[1]!;
      const firstBody = (subMatch[2] ?? '').trim();
      const bodyRawLines: string[] = firstBody ? [firstBody] : [];
      i += 1;

      // Consume continuation lines belonging to this sub-part until blank line,
      // another sub-part marker, or another block boundary (code/table/list/heading)
      while (i < lines.length) {
        const nextLine = lines[i] ?? '';
        if (isBlockBoundaryLine(nextLine)) break;
        if (LINE_START_SUBPART_RE.test(nextLine)) break;
        if (nextLine.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? '')) {
          break;
        }
        bodyRawLines.push(nextLine);
        i += 1;
      }

      const foldedBody = foldProseLines(bodyRawLines);
      // Handle rare case where an inline sub-part ALSO appears on the same line as a leading sub-part
      // e.g., `(a) Compute X. (b) Compute Y.`
      if (foldedBody.length === 1 && foldedBody[0]) {
        const combined = `${label} ${foldedBody[0]}`;
        const expanded = expandInlineSubparts(combined);
        if (expanded.filter((p) => p.kind === 'subpart').length >= 2) {
          for (const seg of expanded) {
            if (seg.kind === 'subpart') {
              blocks.push({
                kind: 'subpart',
                label: seg.label,
                level: subpartLevel(seg.label),
                lines: seg.text ? [seg.text] : [],
              });
            }
          }
          continue;
        }
      }

      blocks.push({
        kind: 'subpart',
        label,
        level: subpartLevel(label),
        lines: foldedBody,
      });
      continue;
    }

    // 7. Prose paragraph (stop before blank lines, headings, code, lists, tables, or line-leading sub-parts)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? '';
      if (isBlockBoundaryLine(cur)) break;
      if (LINE_START_SUBPART_RE.test(cur)) break;
      if (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? '')) break;
      paraLines.push(cur);
      i += 1;
    }
    pushProseSegment(blocks, paraLines);
  }

  return blocks;
}
