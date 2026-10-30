#!/usr/bin/env node
/**
 * Confluence sync — plan computation. Pure: no network, no credentials, no MCP.
 *
 * Walks the docs tree and builds the page hierarchy that should exist in the space, then
 * diffs it against the persisted state. Same split as the Jira sync, for the same reason:
 * one plan, three interchangeable executors, and a planner that can be tested with no
 * credentials at all.
 *
 * Mapping rules, which are the whole design:
 *   - a folder becomes a container page
 *   - a Markdown file becomes a child page of its folder's page
 *   - a folder's README.md becomes the CONTENT of that folder's own page rather than a
 *     redundant child, because a folder page with a lone "README" child underneath reads
 *     as a mistake to anyone browsing the space
 *
 * Usage:
 *   node scripts/confluence/confluence-plan.mjs           # human-readable summary
 *   node scripts/confluence/confluence-plan.mjs --json    # machine-readable plan
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, dirname, basename, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig, confluenceSite } from '../lib/config.mjs';
import { loadEnv } from '../lib/env.mjs';
import { stripFrontmatter } from '../lib/markdown-to-adf.mjs';

const CWD = process.cwd();

export const EMPTY_STATE = {
  version: 1,
  site: null,
  spaceKey: null,
  rootPageId: null,
  lastSync: null,
  pages: {}, // repo path (posix) -> { pageId, version, hash, title }
};

export function loadState(cfg) {
  const file = cfg.dirs.confluenceState;
  if (!existsSync(file)) return structuredClone(EMPTY_STATE);
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    return { ...structuredClone(EMPTY_STATE), ...raw, pages: raw.pages || {} };
  } catch {
    return structuredClone(EMPTY_STATE); // corrupt state degrades to "resend everything"
  }
}

const posix = (p) => p.split(sep).join('/');
export const fingerprint = (text) => 'sha256:' + createHash('sha256').update(text).digest('hex');

/**
 * Page body for a Markdown file: its content with the YAML frontmatter removed.
 *
 * Frontmatter is authored metadata for the generator, not prose. Published verbatim it
 * collapses into an unreadable run-on paragraph at the top of every story page, and it
 * duplicates — badly — what the dashboard already renders properly. The Jira sync strips
 * it for the same reason.
 */
function pageBody(absolutePath) {
  return stripFrontmatter(readFileSync(absolutePath, 'utf8'));
}

// ============================================================================
// glob matching — enough for include/exclude patterns, without a dependency
// ============================================================================

/** Translate a glob to a regex. `**` crosses separators, `*` does not. */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        const slash = glob[i + 2] === '/';
        re += slash ? '(?:.*/)?' : '.*';
        i += slash ? 2 : 1;
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

const matchesAny = (path, patterns) => patterns.some((p) => globToRegExp(p).test(path));

// ============================================================================
// tree walk
// ============================================================================

/** Human page title from a file or folder name: strip the extension, keep the rest. */
export function titleFor(name) {
  return basename(name).replace(/\.md$/i, '');
}

function walk(dir, root, acc) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      acc.dirs.push(posix(relative(root, full)));
      walk(full, root, acc);
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      acc.files.push(posix(relative(root, full)));
    }
  }
  return acc;
}

export function buildPlan({ cwd = CWD, cfg, env } = {}) {
  cfg = cfg || loadConfig(cwd);
  env = env || loadEnv(cwd);

  const state = loadState(cfg);
  const site = confluenceSite(cfg, env);
  const spaceKey = cfg.confluence.spaceKey || env.ATLASSIAN_CONFLUENCE_SPACE_KEY || '';

  const docsRoot = cfg.dirs.docs;
  const { files, dirs } = existsSync(docsRoot)
    ? walk(docsRoot, cfg.dirs.root, { files: [], dirs: [] })
    : { files: [], dirs: [] };

  const include = cfg.confluence.include;
  const exclude = cfg.confluence.exclude;
  const selected = files.filter((f) => matchesAny(f, include) && !matchesAny(f, exclude));

  // A folder earns a page only when it holds selected content, directly or below. An
  // empty container page in the space is noise nobody asked for.
  const neededDirs = new Set();
  for (const f of selected) {
    let d = dirname(f);
    while (d && d !== '.' && !neededDirs.has(d)) {
      neededDirs.add(d);
      d = dirname(d);
    }
  }

  // README.md is absorbed into its folder's page instead of becoming a child.
  const readmeFor = new Map();
  for (const f of selected) {
    if (/^readme\.md$/i.test(basename(f))) readmeFor.set(dirname(f), f);
  }

  const nodes = [];

  for (const dir of [...neededDirs].sort()) {
    const readme = readmeFor.get(dir);
    const body = readme ? pageBody(join(cfg.dirs.root, readme)) : '';
    nodes.push({
      kind: 'folder',
      path: dir,
      sourceFile: readme || null,
      title: titleFor(dir),
      parentPath: dirname(dir) === '.' ? null : dirname(dir),
      body,
      hash: fingerprint(body || `folder:${dir}`),
    });
  }

  for (const file of selected) {
    if (readmeFor.get(dirname(file)) === file) continue; // absorbed above
    const body = pageBody(join(cfg.dirs.root, file));
    nodes.push({
      kind: 'page',
      path: file,
      sourceFile: file,
      title: titleFor(file),
      parentPath: dirname(file) === '.' ? null : dirname(file),
      body,
      hash: fingerprint(body),
    });
  }

  // Parents before children: a create needs its parent's page id to already exist.
  nodes.sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path));

  const actions = nodes.map((n) => {
    const known = state.pages[n.path];
    return {
      ...n,
      pageId: known?.pageId || null,
      version: known?.version || null,
      action: !known ? 'create' : known.hash === n.hash ? 'skip' : 'update',
    };
  });

  // Pages the state knows about that no longer have a source file. Reported, never
  // deleted: deletion is irreversible and the space may hold content authored directly
  // in Confluence that this repo has no business removing.
  const livePaths = new Set(nodes.map((n) => n.path));
  const orphans = Object.entries(state.pages)
    .filter(([path]) => !livePaths.has(path))
    .map(([path, meta]) => ({ path, pageId: meta.pageId, title: meta.title }));

  const missing = [];
  if (!site) missing.push('confluence.site (or ATLASSIAN_CONFLUENCE_INSTANCE)');
  if (!spaceKey) missing.push('confluence.spaceKey (or ATLASSIAN_CONFLUENCE_SPACE_KEY)');

  return {
    enabled: cfg.confluence.enabled,
    routes: cfg.confluence.routes,
    site,
    spaceKey,
    rootPageId: cfg.confluence.rootPageId,
    missing,
    state,
    nodes: actions,
    orphans,
  };
}

// ============================================================================
// CLI
// ============================================================================

function main() {
  const asJson = process.argv.includes('--json');
  const cfg = loadConfig(CWD);

  if (!cfg.confluence.enabled) {
    const msg = 'Confluence sync skipped — confluence.enabled is false in docket.config.json';
    if (asJson) console.log(JSON.stringify({ enabled: false, reason: msg }, null, 2));
    else console.log(`⚠ ${msg}`);
    return; // exit 0 — a disabled integration is a choice, not a failure
  }

  const plan = buildPlan({ cwd: CWD, cfg });

  if (asJson) {
    console.log(JSON.stringify(plan, null, 2));
    return;
  }
  if (plan.missing.length) {
    console.log(`⚠ Confluence sync skipped — not configured: ${plan.missing.join(', ')}`);
    return;
  }

  const tally = plan.nodes.reduce((a, n) => ((a[n.action] = (a[n.action] || 0) + 1), a), {});
  console.log(`Confluence plan for space ${plan.spaceKey} on ${plan.site}`);
  console.log(`  pages: ${plan.nodes.length} — ${JSON.stringify(tally)}`);
  console.log(`  folders: ${plan.nodes.filter((n) => n.kind === 'folder').length}`);
  if (plan.orphans.length) {
    console.log(`  orphaned in Confluence (reported, never auto-deleted): ${plan.orphans.length}`);
    plan.orphans.forEach((o) => console.log(`    - ${o.title} (${o.path})`));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
