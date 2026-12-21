import { describe, expect, it } from 'vitest';
import { parseExamMarkdown } from '../shared/examMarkdown.js';

describe('Shared Exam Markdown Normalizer (shared/examMarkdown.ts)', () => {
  it('splits inline (a), (b), (c) prompts and sample answers into distinct sub-part blocks', () => {
    const prompt =
      "Two 16-bit signed integers stored in two's complement hexadecimal form are `0x5A30` and `0x42D0`. (a) Compute their 16-bit binary/hexadecimal sum `0x5A30 + 0x42D0`. (b) Convert both operands and the 16-bit result to signed decimal integers. (c) State with a reason whether signed overflow occurs.";

    const blocks = parseExamMarkdown(prompt);
    expect(blocks).toHaveLength(4);
    expect(blocks[0]).toEqual({
      kind: 'paragraph',
      lines: [
        "Two 16-bit signed integers stored in two's complement hexadecimal form are `0x5A30` and `0x42D0`.",
      ],
    });
    expect(blocks[1]).toMatchObject({ kind: 'subpart', label: '(a)', level: 'alpha' });
    expect(blocks[2]).toMatchObject({ kind: 'subpart', label: '(b)', level: 'alpha' });
    expect(blocks[3]).toMatchObject({ kind: 'subpart', label: '(c)', level: 'alpha' });

    const sampleAnswer =
      '(a) `=B2*VLOOKUP(A2, $E$2:$F$11, 2, FALSE)` (b) `=SUMIF($A$2:$A$101, G1, $B$2:$B$101)` (c) `FALSE` requires an exact match.';
    const ansBlocks = parseExamMarkdown(sampleAnswer);
    expect(ansBlocks.map((b) => (b.kind === 'subpart' ? b.label : b.kind))).toEqual([
      '(a)',
      '(b)',
      '(c)',
    ]);
  });

  it('splits inline Roman numeral sub-parts (i) and (ii) cleanly', () => {
    const prompt =
      'A multimedia project contains: (i) one uncompressed image of resolution `1920 x 1080`; and (ii) one uncompressed stereo audio clip.';
    const blocks = parseExamMarkdown(prompt);
    expect(blocks.map((b) => (b.kind === 'subpart' ? `${b.level}:${b.label}` : b.kind))).toEqual([
      'paragraph',
      'roman:(i)',
      'roman:(ii)',
    ]);
  });

  it('renders single-newline separated sub-parts as distinct blocks and handles standalone labels before code blocks', () => {
    const prompt =
      'A news site uses flexbox.\n(a) State the CSS declaration for box sizing.\n(b) Write a CSS `@media` query rule.';
    const blocks = parseExamMarkdown(prompt);
    expect(blocks).toHaveLength(3);
    expect(blocks[0]?.kind).toBe('paragraph');
    expect(blocks[1]).toMatchObject({ kind: 'subpart', label: '(a)', level: 'alpha' });
    expect(blocks[2]).toMatchObject({ kind: 'subpart', label: '(b)', level: 'alpha' });

    const sampleWithCode =
      '(a) `box-sizing: border-box;`\n(b)\n```css\n@media (max-width: 767px) {\n  .card { width: 100%; }\n}\n```';
    const codeBlocks = parseExamMarkdown(sampleWithCode);
    expect(codeBlocks.map((b) => b.kind)).toEqual(['subpart', 'subpart', 'code']);
    expect(codeBlocks[1]).toEqual({ kind: 'subpart', label: '(b)', level: 'alpha', lines: [] });
    expect(codeBlocks[2]).toMatchObject({
      kind: 'code',
      language: 'css',
      code: '@media (max-width: 767px) {\n  .card { width: 100%; }\n}',
    });
  });

  it('joins standalone (a) label with immediately following prose line and joins soft-wrapped YAML lines smoothly', () => {
    const standaloneProse = '(a)\n`=SUMIF(B2:B101,"Drink",E2:E101)`\n\n(b)\nPivot table.';
    const standaloneBlocks = parseExamMarkdown(standaloneProse);
    expect(standaloneBlocks).toEqual([
      { kind: 'subpart', label: '(a)', level: 'alpha', lines: ['`=SUMIF(B2:B101,"Drink",E2:E101)`'] },
      { kind: 'subpart', label: '(b)', level: 'alpha', lines: ['Pivot table.'] },
    ]);

    const wrappedNested = [
      'A school deploys a web app for room',
      'booking on its campus network.',
      '',
      '(a) State the role of each of the following:',
      '    (i) **DNS server**',
      '    (ii) **DHCP server**',
      '(b) Give **one** reason why Ethernet should be',
      '    used instead of Wi-Fi.',
    ].join('\n');

    const nestedBlocks = parseExamMarkdown(wrappedNested);
    expect(nestedBlocks[0]).toEqual({
      kind: 'paragraph',
      lines: ['A school deploys a web app for room booking on its campus network.'],
    });
    expect(nestedBlocks[1]).toMatchObject({ kind: 'subpart', label: '(a)', level: 'alpha' });
    expect(nestedBlocks[2]).toMatchObject({ kind: 'subpart', label: '(i)', level: 'roman' });
    expect(nestedBlocks[3]).toMatchObject({ kind: 'subpart', label: '(ii)', level: 'roman' });
    expect(nestedBlocks[4]).toEqual({
      kind: 'subpart',
      label: '(b)',
      level: 'alpha',
      lines: ['Give **one** reason why Ethernet should be used instead of Wi-Fi.'],
    });
  });

  it('preserves intentional single-newline calculation breaks while never mutating code blocks, inline code, tables, or len(a)', () => {
    const protectedText = [
      'Loop runs up to len(a) while checking (e.g., `foo(a) + bar(b)`).',
      'Add `-43` and `-29`:',
      '`11010101 + 11100011 = 1 10111000`.',
      '',
      '```sql',
      'SELECT (a) FROM t WHERE (b) = 1;',
      '```',
      '',
      '| Part | Detail |',
      '| --- | --- |',
      '| (a) | Keep table intact (b) |',
    ].join('\n');

    const blocks = parseExamMarkdown(protectedText);
    expect(blocks.map((b) => b.kind)).toEqual(['paragraph', 'code', 'table']);
    expect(blocks[0]).toEqual({
      kind: 'paragraph',
      lines: [
        'Loop runs up to len(a) while checking (e.g., `foo(a) + bar(b)`).',
        'Add `-43` and `-29`:',
        '`11010101 + 11100011 = 1 10111000`.',
      ],
    });
    expect(blocks[1]).toEqual({
      kind: 'code',
      language: 'sql',
      code: 'SELECT (a) FROM t WHERE (b) = 1;',
    });
    expect(blocks[2]).toEqual({
      kind: 'table',
      headers: ['Part', 'Detail'],
      rows: [['(a)', 'Keep table intact (b)']],
    });
  });
});
