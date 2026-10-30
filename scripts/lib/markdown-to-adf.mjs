/**
 * Markdown → ADF (Atlassian Document Format).
 *
 * Used for Jira issue descriptions and comments, and for Confluence page bodies. The
 * subset covered is the subset story files actually use: headings, paragraphs, bold,
 * inline code, links, blockquotes, bullet/ordered lists, fenced code blocks with a
 * language, and GFM pipe tables.
 *
 * The source .md file is NEVER rewritten by this conversion — the repository stays the
 * authored artifact and ADF is a render target.
 *
 * Relative link rewriting is provider-aware. A link like `../3. DONE/US-001.md` means
 * nothing once the text is inside Jira, so it is resolved against the repo root and
 * re-emitted as an absolute URL on the hosting provider. GitHub serves files under
 * `/blob/<ref>/` and Bitbucket under `/src/<ref>/`; getting that segment wrong yields a
 * link that 404s rather than one that visibly fails, so it is decided from the remote
 * host rather than assumed.
 */
import { execSync } from 'node:child_process';
import { resolve, relative, dirname, sep } from 'node:path';

// ============================================================================
// git remote helpers
// ============================================================================

/**
 * Absolute web URL of `origin`, or null when there is no git remote. Normalizes both
 * `git@host:owner/repo.git` and `https://host/owner/repo.git` to `https://host/owner/repo`.
 */
export function resolveGitRemoteUrl(cwd) {
  let raw;
  try {
    raw = execSync('git config --get remote.origin.url', { cwd, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return null;
  }
  if (!raw) return null;
  let m = raw.match(/^git@([^:]+):(.+?)(\.git)?$/);
  if (m) return `https://${m[1]}/${m[2].replace(/\.git$/, '')}`;
  m = raw.match(/^ssh:\/\/git@([^/]+)\/(.+?)(\.git)?$/);
  if (m) return `https://${m[1]}/${m[2].replace(/\.git$/, '')}`;
  m = raw.match(/^(https?:\/\/\S+?)(\.git)?$/);
  if (m) return m[1].replace(/\.git$/, '');
  return null;
}

/** Current branch name, falling back to `main` on a detached HEAD or outside git. */
export function resolveGitRef(cwd) {
  try {
    const ref = execSync('git rev-parse --abbrev-ref HEAD', { cwd, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
    return !ref || ref === 'HEAD' ? 'main' : ref;
  } catch {
    return 'main';
  }
}

/** File-browsing path segment for a remote URL. GitHub uses /blob/, Bitbucket uses /src/. */
export function fileSegmentFor(remoteUrl) {
  return /bitbucket\.org/i.test(remoteUrl || '') ? 'src' : 'blob';
}

// ============================================================================
// link resolution
// ============================================================================

/**
 * Turn a Markdown href into something that works outside the repository.
 * Absolute URLs and anchors pass through untouched. A relative path is resolved against
 * the containing file, rejected if it escapes the repo root, and re-emitted as an
 * absolute provider URL. Without a known remote there is nothing to point at, so the
 * link degrades to plain text by returning null.
 */
export function resolveLinkHref(href, opts = {}) {
  const { basePath, repoRoot, remoteUrl, ref } = opts;
  if (!href) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return href;
  if (href.startsWith('#')) return href;
  if (!basePath || !repoRoot || !remoteUrl) return null;

  const [pathPart, hash] = href.split('#');
  if (!pathPart) return href;

  const abs = resolve(dirname(resolve(repoRoot, basePath)), decodeURIComponent(pathPart));
  const rel = relative(repoRoot, abs);
  if (!rel || rel.startsWith('..')) return null; // escapes the repo — nothing safe to link to

  const encoded = rel.split(sep).map(encodeURIComponent).join('/');
  const seg = fileSegmentFor(remoteUrl);
  return `${remoteUrl}/${seg}/${ref}/${encoded}${hash ? '#' + hash : ''}`;
}

// ============================================================================
// inline parsing
// ============================================================================

// Deliberately non-nesting: one pass, no recursion into matched spans. Story bodies do
// not nest emphasis inside links, and a real inline grammar would be far more code than
// the payoff justifies here.
const INLINE = /(\*\*(.+?)\*\*)|(`([^`]+?)`)|(\[([^\]]+)\]\(([^)]+)\))/g;

function inline(text, opts) {
  const out = [];
  let last = 0;
  let m;
  INLINE.lastIndex = 0;
  while ((m = INLINE.exec(text))) {
    if (m.index > last) out.push({ type: 'text', text: text.slice(last, m.index) });
    if (m[1]) {
      out.push({ type: 'text', text: m[2], marks: [{ type: 'strong' }] });
    } else if (m[3]) {
      out.push({ type: 'text', text: m[4], marks: [{ type: 'code' }] });
    } else {
      const href = resolveLinkHref(m[7], opts);
      out.push(
        href
          ? { type: 'text', text: m[6], marks: [{ type: 'link', attrs: { href } }] }
          : { type: 'text', text: m[6] },
      );
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
  return out.filter((n) => n.text !== '');
}

const paragraph = (text, opts) => {
  const content = inline(text, opts);
  return content.length ? { type: 'paragraph', content } : null;
};

// ============================================================================
// block parsing
// ============================================================================

const isTableSeparator = (line) => /^\|?[\s:|-]+\|[\s:|-]*$/.test(line) && line.includes('-');
// A cell may contain an escaped pipe (`\|`), which the Status History writer produces for a note that
// has a pipe in it. Split only on unescaped pipes, then unescape, or one note becomes two cells.
const tableCells = (line) =>
  line
    .replace(/^\s*\|/, '')
    .replace(/(?<!\\)\|\s*$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));

function tableRow(cells, header, opts) {
  return {
    type: 'tableRow',
    content: cells.map((c) => ({
      type: header ? 'tableHeader' : 'tableCell',
      attrs: {},
      content: [paragraph(c, opts) || { type: 'paragraph', content: [] }],
    })),
  };
}

export function markdownToAdf(markdown, opts = {}) {
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
  const content = [];
  let buffer = [];

  const flush = () => {
    if (!buffer.length) return;
    const node = paragraph(buffer.join(' ').trim(), opts);
    if (node) content.push(node);
    buffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (!line.trim()) {
      flush();
      continue;
    }

    // fenced code block — content is taken verbatim, never inline-parsed
    const fence = line.match(/^\s*```+\s*(\S+)?\s*$/);
    if (fence) {
      flush();
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```+\s*$/.test(lines[i])) body.push(lines[i++]);
      content.push({
        type: 'codeBlock',
        attrs: fence[1] ? { language: fence[1] } : {},
        content: body.length ? [{ type: 'text', text: body.join('\n') }] : [],
      });
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flush();
      content.push({
        type: 'heading',
        attrs: { level: heading[1].length },
        content: inline(heading[2].trim(), opts),
      });
      continue;
    }

    // GFM table — only when the next line is the separator, so a lone pipe stays prose
    if (line.trim().startsWith('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      flush();
      const rows = [tableRow(tableCells(line.trim()), true, opts)];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(tableRow(tableCells(lines[i].trim()), false, opts));
        i++;
      }
      i--;
      content.push({ type: 'table', attrs: { isNumberColumnEnabled: false, layout: 'default' }, content: rows });
      continue;
    }

    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      flush();
      const body = [quote[1]];
      while (i + 1 < lines.length && /^\s*>\s?/.test(lines[i + 1])) {
        body.push(lines[++i].replace(/^\s*>\s?/, ''));
      }
      content.push({
        type: 'blockquote',
        content: [paragraph(body.join(' ').trim(), opts) || { type: 'paragraph', content: [] }],
      });
      continue;
    }

    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || ordered) {
      flush();
      const type = bullet ? 'bulletList' : 'orderedList';
      const re = bullet ? /^\s*[-*+]\s+(.*)$/ : /^\s*\d+[.)]\s+(.*)$/;
      const items = [];
      let cur = line.match(re)[1];
      while (i + 1 < lines.length) {
        const next = lines[i + 1];
        const m = next.match(re);
        if (m) {
          items.push(cur);
          cur = m[1];
          i++;
        } else if (next.trim() && !/^\s*(#{1,6}\s|```|>|\||[-*+]\s|\d+[.)]\s)/.test(next)) {
          cur += ' ' + next.trim(); // continuation of the current item
          i++;
        } else break;
      }
      items.push(cur);
      content.push({
        type,
        content: items.map((text) => ({
          type: 'listItem',
          content: [paragraph(text.trim(), opts) || { type: 'paragraph', content: [] }],
        })),
      });
      continue;
    }

    // horizontal rule — ADF has a rule node, and it reads better than a literal "---"
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      flush();
      content.push({ type: 'rule' });
      continue;
    }

    buffer.push(line.trim());
  }
  flush();

  // ADF rejects an empty doc, so guarantee at least one (empty) paragraph
  if (!content.length) content.push({ type: 'paragraph', content: [] });
  return { type: 'doc', version: 1, content };
}

/** Story body with its YAML frontmatter removed — the description Jira should receive. */
export function stripFrontmatter(raw) {
  return String(raw ?? '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim();
}

/**
 * Remove the `## Status History` section. That table is the item's audit trail and lives in git, where it
 * is written once per change. Sent to Jira it would put a growing table in the description and change the
 * description's fingerprint on every stage move, so every move would re-send the whole description for no
 * reader's benefit. A heading that only appears inside a code fence is an example and is left alone.
 */
export function stripStatusHistory(markdown) {
  const out = [];
  let fenced = false;
  let skipping = false;
  for (const line of String(markdown ?? '').split(/\r?\n/)) {
    const isFence = /^\s*```/.test(line);
    if (isFence) fenced = !fenced;
    if (!fenced && !isFence && line.trim() === '## Status History') { skipping = true; continue; }
    if (skipping) {
      if (!fenced && !isFence && /^#{1,2}\s/.test(line)) skipping = false; // the next section ends it
      else continue;
    }
    out.push(line);
  }
  return out.join('\n').trim();
}
