import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mdToHtml, splitFrontmatter, escapeHtml } from '../docs/assets/doc-render.mjs';

test('frontmatter is split off and parsed', () => {
  const { meta, body } = splitFrontmatter('---\nid: US-001\ntitle: "Add export"\n---\n# Hi\n');
  assert.deepEqual(meta, [['id', 'US-001'], ['title', 'Add export']]);
  assert.equal(body, '# Hi\n');
  assert.deepEqual(splitFrontmatter('# no frontmatter').meta, []);
});

test('headings, paragraphs, emphasis and code render', () => {
  const html = mdToHtml('# Title\n\nSome **bold** and *italic* and `code`.\n\n## Next');
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<h2>Next<\/h2>/);
});

test('a hard-wrapped paragraph is rejoined into one paragraph', () => {
  assert.equal(mdToHtml('one line\nsecond line'), '<p>one line second line</p>');
});

test('lists, task items and tables render', () => {
  assert.match(mdToHtml('- a\n- b'), /<ul><li>a<\/li><li>b<\/li><\/ul>/);
  assert.match(mdToHtml('1. a\n2. b'), /<ol><li>a<\/li><li>b<\/li><\/ol>/);
  assert.match(mdToHtml('- [x] done\n- [ ] open'), /<input type="checkbox" disabled checked> done/);
  const table = mdToHtml('| A | B |\n|---|---|\n| 1 | 2 |');
  assert.match(table, /<th>A<\/th>/);
  assert.match(table, /<td>2<\/td>/);
});

test('fenced code is escaped and its contents are not formatted', () => {
  const html = mdToHtml('```js\nconst a = "<b>" && **x**;\n```');
  assert.match(html, /<pre><code class="lang-js">/);
  assert.ok(html.includes('&lt;b&gt;'));
  assert.ok(!html.includes('<strong>'));
});

test('raw HTML in a document is escaped, not executed', () => {
  const html = mdToHtml('<script>alert(1)</script>\n\n[x](javascript:alert(1)) [y](data:text/html,hi) [ok](https://example.com?a=1&b=2)');
  assert.ok(!html.includes('<script>'));
  assert.ok(!/href="javascript:/i.test(html));
  assert.ok(!/href="data:/i.test(html));
  assert.ok(html.includes('href="https://example.com?a=1&amp;b=2"'), 'a query string is escaped once, not twice');
});

test('a link rewriter is applied to every link', () => {
  const html = mdToHtml('[doc](a/b.md)', { linkFor: (h) => 'viewer.html?f=' + h });
  assert.match(html, /href="viewer\.html\?f=a\/b\.md"/);
});

test('escapeHtml covers the characters that matter', () => {
  assert.equal(escapeHtml('<a href="x">&</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;');
});
