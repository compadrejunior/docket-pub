/**
 * Which files the template owns in an adopting repository, and how to tell whether someone changed one.
 *
 * `.claude/docket-manifest.json` records the hash of every managed file as the template last wrote it. A file that
 * still matches is the template's to update; one that does not has been made the team's own.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const TEMPLATE_VERSION = '2.0.0';
export const MANIFEST = '.claude/docket-manifest.json';

const DIRS = ['.claude/agents', '.claude/hooks', '.claude/rules', '.claude/skills', 'scripts', 'docs/integrations', 'docs/assets', 'docs/project/vendor'];
const FILES = ['CLAUDE.md', '.mcp.json', '.env.example', '.github/workflows/docs-check.yml', 'docs/LOCATIONS.md', 'docs/UPGRADING.md', 'docs/browse.html', 'docs/index.html', 'docs/viewer.html', 'docs/project/backlog.md', 'docs/project/backlog.html', 'docs/project/SDLC.md', 'docs/project/story.html'];

function walk(dir, out = []) {
  let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.isDirectory()) walk(join(dir, e.name), out);
    else if (!e.name.endsWith('.template-new') && e.name !== '.DS_Store') out.push(join(dir, e.name));
  }
  return out;
}

/** The managed paths present under `root`, with forward slashes. */
export const managedFiles = (root) => [
  ...DIRS.flatMap((d) => walk(join(root, d)).map((f) => relative(root, f).split(sep).join('/'))),
  ...FILES.filter((f) => existsSync(join(root, f))),
].sort();

/** Line endings and the generated data inside backlog.html are not edits. */
export function contentHash(path, text) {
  let t = String(text).replace(/\r\n/g, '\n');
  if (path.endsWith('backlog.html')) t = t.replace(/(<script id="csv" type="text\/plain">)[\s\S]*?(<\/script>)/, '$1$2');
  return createHash('sha256').update(t).digest('hex').slice(0, 16);
}

export function readManifest(root) {
  try { return JSON.parse(readFileSync(join(root, MANIFEST), 'utf8')); } catch { return null; }
}

/** What has moved away from the template in an adopted repository; null when this repository was never adopted. */
export function adoptionReport(root) {
  const manifest = readManifest(root);
  if (!manifest) return null;
  const changed = [];
  const missing = [];
  for (const [path, hash] of Object.entries(manifest.files || {})) {
    if (!existsSync(join(root, path))) missing.push(path);
    else if (contentHash(path, readFileSync(join(root, path), 'utf8')) !== hash) changed.push(path);
  }
  const pending = [...managedFiles(root), ...['.claude/settings.json']].filter((p) => existsSync(join(root, `${p}.template-new`))).map((p) => `${p}.template-new`);
  const placeholders = [];
  try {
    if (JSON.parse(readFileSync(join(root, 'docket.config.json'), 'utf8')).product?.name === 'Docket') placeholders.push('docket.config.json still has product.name "Docket"');
  } catch { /* the config loader reports a broken file */ }
  for (const file of walk(join(root, 'docs', 'epics'))) {
    if (/Seed epic\. Replace/.test(readFileSync(file, 'utf8'))) placeholders.push(`${relative(root, file).split(sep).join('/')} is still a seed epic`);
  }
  return { version: manifest.version, changed, missing, pending, placeholders };
}
