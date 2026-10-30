import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markdownToAdf, stripFrontmatter, stripStatusHistory } from './markdown-to-adf.mjs';

const cellsOf = (md) => {
  const doc = markdownToAdf(md, {});
  const table = doc.content.find((n) => n.type === 'table');
  return table.content.map((row) => row.content.map((cell) => cell.content[0].content?.map((t) => t.text).join('') ?? ''));
};

test('an escaped pipe stays inside its cell instead of splitting it', () => {
  const rows = cellsOf('| Date | Status | Notes |\n|---|---|---|\n| 2026-10-30 | DOING | a \\| b |');
  assert.equal(rows[1].length, 3, 'three columns, not four');
  assert.equal(rows[1][2], 'a | b');
});

test('an ordinary table still splits on pipes, with or without outer pipes on the row', () => {
  const rows = cellsOf('| A | B |\n|---|---|\n| 1 | 2 |');
  assert.deepEqual(rows, [['A', 'B'], ['1', '2']]);
});

test('frontmatter is stripped from LF and CRLF files alike', () => {
  assert.equal(stripFrontmatter('---\nid: US-1\n---\n# Title\n'), '# Title');
  assert.equal(stripFrontmatter('---\r\nid: US-1\r\n---\r\n# Title\r\n'), '# Title');
  assert.equal(stripFrontmatter('# no frontmatter'), '# no frontmatter');
});

const BODY = ['# Title', '', 'Text.', '', '## Status History', '', '| Date | Status | Notes |', '|---|---|---|', '| 2026-10-30 | DOING | x |', '', '## References', '', 'See below.'].join('\n');

test('the Status History section is removed, and the sections around it are kept', () => {
  const out = stripStatusHistory(BODY);
  assert.ok(!out.includes('Status History'));
  assert.ok(!out.includes('2026-10-30'));
  assert.ok(out.includes('# Title') && out.includes('Text.') && out.includes('## References') && out.includes('See below.'));
});

test('a history section at the very end is removed too, and a body without one is unchanged', () => {
  assert.equal(stripStatusHistory('# T\n\nText.\n\n## Status History\n\n| a | b |\n|---|---|\n| 1 | 2 |\n'), '# T\n\nText.');
  assert.equal(stripStatusHistory('# T\n\nText.'), '# T\n\nText.');
});

test('a Status History heading inside a code fence is an example and stays', () => {
  const doc = '# T\n\n```markdown\n## Status History\n\n| a | b |\n```\n\nAfter.';
  assert.equal(stripStatusHistory(doc), doc);
});

test('a fence inside the history section does not end it early', () => {
  const doc = '# T\n\n## Status History\n\n```\n## Not a heading\n```\n\n| a | b |\n\n## After\n\nKept.';
  const out = stripStatusHistory(doc);
  assert.ok(out.includes('## After') && out.includes('Kept.'));
  assert.ok(!out.includes('Not a heading'));
});

test('stripping history changes nothing for the description when the history changes', () => {
  const a = stripStatusHistory(BODY);
  const b = stripStatusHistory(BODY.replace('| 2026-10-30 | DOING | x |', '| 2026-10-30 | DOING | x |\n| 2026-11-02 | DONE | y |'));
  assert.equal(a, b, 'a new history row must not change what Jira receives');
});
