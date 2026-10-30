/**
 * Dependency-free Markdown renderer for the docs hub.
 *
 * It covers what Docket's own documents use: headings, paragraphs, bullet and numbered lists,
 * fenced code, tables, blockquotes, rules, links, emphasis and inline code. It is not a full
 * CommonMark engine and does not try to be; anything it does not recognise renders as text.
 *
 * Safe by construction: every piece of text is escaped before markup is added, and link targets
 * are limited to http(s), mailto and relative paths, so a document cannot inject script.
 */

export function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Split leading YAML frontmatter from the body. Returns { meta: [[key, value]], body }. */
export function splitFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: [], body: text };
  const meta = [];
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) meta.push([kv[1], kv[2].replace(/^"(.*)"$/, '$1')]);
  }
  return { meta, body: text.slice(m[0].length) };
}

/** A link may be relative, or carry http(s) or mailto. Any other scheme (javascript:, data:, ...) becomes '#'. */
const safeHref = (href) => {
  const h = String(href).trim();
  const scheme = h.match(/^([A-Za-z][A-Za-z0-9+.-]*):/);
  if (scheme) return /^(https?|mailto)$/i.test(scheme[1]) ? h : '#';
  return h;
};

/** Inline formatting. Code spans are lifted out first so their contents are never reformatted. */
function inline(raw, linkFor) {
  const codes = [];
  let s = escapeHtml(raw).replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, src) => `<img alt="${alt}" src="${safeHref(src)}">`);
  // `href` comes out of text that was escaped above, so it cannot break out of the attribute;
  // escaping it again here would turn every `&` in a query string into `&amp;amp;`.
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, href) => `<a href="${linkFor ? linkFor(safeHref(href)) : safeHref(href)}">${text}</a>`);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\w)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
const isSeparator = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line) && line.includes('-');

/**
 * Render Markdown to HTML. `linkFor(href)` may rewrite link targets, which the viewer uses to
 * route relative .md links back through itself.
 */
export function mdToHtml(md, { linkFor } = {}) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (/^\s*```/.test(line)) {
      const lang = line.trim().slice(3).trim();
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(`<pre><code${lang ? ` class="lang-${escapeHtml(lang)}"` : ''}>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }

    const h = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) { out.push(`<h${h[1].length}>${inline(h[2], linkFor)}</h${h[1].length}>`); i++; continue; }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }

    if (/^\s*\|/.test(line) && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(`<div class="table-wrap"><table><thead><tr>${head.map((c) => `<th>${inline(c, linkFor)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c, linkFor)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }

    if (/^\s*>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${mdToHtml(body.join('\n'), { linkFor })}</blockquote>`);
      continue;
    }

    const li = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (li) {
      const ordered = /\d/.test(li[2]);
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        if (m && /\d/.test(m[2]) === ordered && m[1].length <= li[1].length + 1) {
          items.push([m[3]]);
          i++;
        } else if (items.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*```/.test(lines[i])) {
          items[items.length - 1].push(lines[i++].trim()); // wrapped continuation of the item above
        } else break;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map((it) => `<li>${inline(it.join(' '), linkFor).replace(/^\[( |x)\]\s*/i, (_, c) => `<input type="checkbox" disabled${c.toLowerCase() === 'x' ? ' checked' : ''}> `)}</li>`).join('')}</${tag}>`);
      continue;
    }

    if (line.trim() === '') { i++; continue; }

    const para = [];
    while (i < lines.length && lines[i].trim() !== '' && !/^\s*(```|#{1,6}\s|>|\|)/.test(lines[i]) && !/^(\s*)([-*+]|\d+[.)])\s+/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) { para.push(lines[i++]); }
    out.push(`<p>${inline(para.join(' '), linkFor)}</p>`);
  }
  return out.join('\n');
}
