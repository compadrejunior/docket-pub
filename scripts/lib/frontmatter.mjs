/**
 * Minimal, line-preserving frontmatter editing.
 *
 * Docket frontmatter is flat `key: value` lines, and the stories are hand-written, so these
 * helpers change only the lines they are asked to change. They never reserialise the block,
 * which keeps comments, ordering and the file's line endings exactly as the author left them.
 */

/** CRLF files stay CRLF; everything else is written with LF. */
export const detectEol = (raw) => (raw.includes('\r\n') ? '\r\n' : '\n');

/** Split into { head, fm, body }, where `head` is the opening fence and `fm` the block between fences. */
export function splitFrontmatter(raw) {
  const eol = detectEol(raw);
  const open = raw.indexOf('---');
  if (open === -1 || raw.slice(0, open).trim() !== '') return null;
  const close = raw.indexOf(`${eol}---`, open + 3);
  if (close === -1) return null;
  const afterClose = close + eol.length + 3;
  return {
    eol,
    head: raw.slice(0, open + 3),
    fm: raw.slice(open + 3, close),
    tail: raw.slice(close, afterClose),
    body: raw.slice(afterClose),
  };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Read one scalar value from raw text, or '' when the key is absent or empty. */
export function getField(raw, key) {
  const parts = splitFrontmatter(raw);
  if (!parts) return '';
  const m = parts.fm.match(new RegExp(`^${escapeRe(key)}:[ \\t]*(.*)$`, 'm'));
  if (!m) return '';
  let v = m[1].trim();
  if (v.startsWith('"') && v.endsWith('"')) { try { v = JSON.parse(v); } catch { /* keep as written */ } }
  return v;
}

/**
 * Set scalar fields, replacing a key's line when it exists and appending the line at the end of
 * the block when it does not. `updates` maps key → string ('' writes an empty value).
 */
export function setFields(raw, updates) {
  const parts = splitFrontmatter(raw);
  if (!parts) throw new Error('file has no YAML frontmatter');
  let fm = parts.fm;
  for (const [key, value] of Object.entries(updates)) {
    const line = value === '' ? `${key}:` : `${key}: ${value}`;
    const re = new RegExp(`^${escapeRe(key)}:[ \\t]*.*$`, 'm');
    if (re.test(fm)) fm = fm.replace(re, () => line);
    else fm = fm.replace(/\s*$/, '') + parts.eol + line;
  }
  return parts.head + fm + parts.tail + parts.body;
}

const HISTORY_HEADING = '## Status History';
const TABLE_HEAD = ['| Date | Status | Notes |', '|---|---|---|'];
const isFence = (line) => /^\s*```/.test(line);

/**
 * Append one row to the `## Status History` table, creating the section at the end of the body
 * when the story does not have one yet.
 *
 * Cell text has pipes escaped and newlines flattened so a note can never break the table. A heading
 * that only appears inside a fenced code block is an example, not the section, and is ignored. When
 * the section exists but has prose before its table, the row goes into the first table after the
 * heading; when it has no table at all, one is created directly under the heading.
 */
export function appendHistoryRow(raw, { date, status, note = '' }) {
  const eol = detectEol(raw);
  const cell = (s) => String(s ?? '').replace(/\\?\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
  const row = `| ${cell(date)} | ${cell(status)} | ${cell(note)} |`;
  const lines = raw.split(eol);

  let fenced = false;
  let at = -1;
  for (let i = 0; i < lines.length; i++) {
    if (isFence(lines[i])) fenced = !fenced;
    else if (!fenced && lines[i].trim() === HISTORY_HEADING) { at = i; break; }
  }

  if (at === -1) {
    const trimmed = raw.replace(/\s*$/, '');
    return [trimmed, '', HISTORY_HEADING, '', ...TABLE_HEAD, row, ''].join(eol);
  }

  // The first table after the heading, up to the next heading, outside any code fence.
  let first = -1;
  let last = -1;
  fenced = false;
  for (let i = at + 1; i < lines.length; i++) {
    if (isFence(lines[i])) { fenced = !fenced; continue; }
    if (fenced) continue;
    if (/^#{1,6}\s/.test(lines[i])) break;
    if (/^\s*\|/.test(lines[i])) { if (first === -1) first = i; last = i; }
    else if (first !== -1) break; // the table has ended
  }

  if (first === -1) lines.splice(at + 1, 0, '', ...TABLE_HEAD, row);
  else lines.splice(last + 1, 0, row);
  return lines.join(eol);
}
