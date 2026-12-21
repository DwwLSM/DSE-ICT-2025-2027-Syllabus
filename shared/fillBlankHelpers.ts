/**
 * Fill-in-the-Blank Placeholder Parser & Formatter (Shared Inner Core)
 *
 * State Invariants:
 * - Handles both canonical v3 parenthesized blank IDs (`id: "(1)"` matching `___(1)___`) and legacy bare IDs (`id: "1"` matching `___(1)___` or `___1___`).
 * - Never renders doubled parentheses (`((1))`) for badges or inline placeholder labels.
 * - Preserves every non-placeholder character verbatim when splitting code or prompt text.
 *
 * Ownership & Boundaries:
 * - Pure stateless string helpers imported by `server/content/validator.ts`, `client/src/components/MarkdownView.tsx`, and `client/src/components/FillInBlankWorkspace.tsx`.
 *
 * Concurrency & Performance:
 * - Single linear regex pass over prompt/code text.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not mutate question data or execute React/DOM code here.
 */

export interface BlankTokenSegmentText {
  kind: 'text';
  value: string;
}

export interface BlankTokenSegmentPlaceholder {
  kind: 'blank';
  raw: string;
  blankId: string;
  badge: string;
}

export type BlankTokenSegment = BlankTokenSegmentText | BlankTokenSegmentPlaceholder;

/** Matches tokens like `___(1)___`, `___(a)___`, `___1___`, `___blank_1___` */
const BLANK_TOKEN_RE = /___(\([^_\r\n)]+\)|[^_\s\r\n][^_\r\n]*?)___/g;

export function stripOuterParens(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('(') && trimmed.endsWith(')') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/** Formats a blank ID cleanly as `(1)` without ever producing `((1))`. */
export function formatBlankBadge(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) return '(?)';
  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    return trimmed;
  }
  return `(${trimmed})`;
}

/**
 * Resolves a placeholder's inner text (e.g. `"(1)"` or `"1"`) against the declared
 * `blanks[]` specs, returning the exact canonical `spec.id` if matched.
 */
export function resolveBlankIdFromToken(
  tokenInner: string,
  blanks: ReadonlyArray<{ id: string }>,
): string | null {
  const trimmed = tokenInner.trim();
  const bare = stripOuterParens(trimmed);

  for (const b of blanks) {
    if (b.id === trimmed) return b.id;
  }
  for (const b of blanks) {
    if (stripOuterParens(b.id) === bare) return b.id;
  }
  return null;
}

/** Checks whether a blank ID's placeholder token (`___(1)___` or `___1___`) exists in text. */
export function blankPlaceholderExistsInText(blankId: string, haystack: string): boolean {
  const trimmed = blankId.trim();
  if (!trimmed) return false;
  if (haystack.includes(`___${trimmed}___`)) return true;
  const badge = formatBlankBadge(trimmed);
  if (haystack.includes(`___${badge}___`)) return true;
  const bare = stripOuterParens(trimmed);
  return haystack.includes(`___${bare}___`);
}

/**
 * Splits a code or prose string into text segments and matched blank placeholder tokens.
 * Unmatched `___...___` tokens remain plain text so arbitrary underscores aren't broken.
 */
export function splitBlankPlaceholders(
  text: string,
  blanks: ReadonlyArray<{ id: string }>,
): BlankTokenSegment[] {
  if (!text || blanks.length === 0) {
    return text ? [{ kind: 'text', value: text }] : [];
  }

  const segments: BlankTokenSegment[] = [];
  BLANK_TOKEN_RE.lastIndex = 0;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = BLANK_TOKEN_RE.exec(text)) !== null) {
    const inner = match[1] ?? '';
    const matchedId = resolveBlankIdFromToken(inner, blanks);
    if (!matchedId) {
      continue;
    }

    if (match.index > lastIdx) {
      segments.push({ kind: 'text', value: text.slice(lastIdx, match.index) });
    }
    segments.push({
      kind: 'blank',
      raw: match[0],
      blankId: matchedId,
      badge: formatBlankBadge(matchedId),
    });
    lastIdx = match.index + match[0].length;
  }

  if (lastIdx < text.length) {
    segments.push({ kind: 'text', value: text.slice(lastIdx) });
  }
  return segments;
}
