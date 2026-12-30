#!/usr/bin/env node
/**
 * Docket docs validator — enforces that story frontmatter is the single source of truth.
 *
 * The rules themselves live in scripts/lib/validate-stories.mjs, where they are tested without any
 * file access. This script reads the files, runs them, and checks that the generated files are fresh.
 *
 * Fails (exit 1) when:
 *   - a story has no frontmatter, or is missing id / title / epic / size
 *   - `parent:` names no epic in docs/epics, or an epic file is invalid or a title or id is used twice
 *   - `size:` is not S/M/L/XL, or `priority:` is not high/medium/low/unset, or `mvp:` is not yes/no/empty
 *   - the id prefix contradicts `type:` (US- story, BUG- bug, TK- task)
 *   - `stage:` is not one the folder allows (for example `building` in TODO)
 *   - `depends_on:` names a story that does not exist, or the story depends on itself
 *   - the dependency graph has a cycle (A → B → A can never be built)
 *   - two story files share an id, in any folders (usually two branches that took the same number)
 *   - a story BODY re-declares metadata that frontmatter owns, with the same value
 *   - docs/project/metrics/backlog.csv (or backlog.html's inline copy) is stale
 *
 * Usage: node scripts/pm/check-docs.mjs
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadStories, loadEpics, backlogCsvText, injectCsvIntoHtml, FOLDER_STATUS } from './generate-dashboard.mjs';
import { loadConfig } from '../lib/config.mjs';
import { validateStories } from '../lib/validate-stories.mjs';
import { capabilityStatus } from '../lib/epics.mjs';

const CWD = process.cwd();
const CONFIG = loadConfig(CWD);
const STORIES = CONFIG.dirs.stories;
const BACKLOG_CSV = join(CONFIG.dirs.metrics, 'backlog.csv');
const BACKLOG_HTML = join(CONFIG.dirs.project, 'backlog.html');
const FOLDERS = Object.keys(FOLDER_STATUS);

const epicsMeta = loadEpics();
const stories = loadStories();

/** The text after a story's frontmatter. */
const bodyOf = (raw) => raw.slice(raw.indexOf('\n---', 3) + 4);

// ---- read every body, and spot files that have no frontmatter at all ----
const bodies = new Map();
const extraErrors = [];
for (const folder of FOLDERS) {
  let names; try { names = readdirSync(join(STORIES, folder)); } catch { continue; }
  for (const name of names) {
    if (!name.toLowerCase().endsWith('.md')) continue;
    const rel = `${folder}/${name}`;
    if (!stories.some((s) => s.file === rel)) {
      // A file with no frontmatter is invisible to every generated view.
      extraErrors.push(`${rel}: no YAML frontmatter — invisible to the dashboard and the backlog`);
      continue;
    }
    bodies.set(rel, bodyOf(readFileSync(join(STORIES, folder, name), 'utf8')));
  }
}

const { errors, warnings, uniqueIds } = validateStories({ stories, epicsMeta, itemTypeTable: CONFIG.items.types, bodies });
errors.push(...extraErrors);
// An override that disagrees with the stories is allowed, but it should not be forgotten.
for (const [title, epic] of epicsMeta) {
  const computed = capabilityStatus(stories.filter((s) => s.type === 'story' && s.epic === title));
  if (epic.override && epic.override !== computed) warnings.push(`epics/${epic.file}: status_override "${epic.override}" differs from "${computed}", which its stories add up to (reason: ${epic.reason})`);
}

// ---- backlog.csv (and the copy inlined in backlog.html) must match what the generator would emit ----
const norm = (s) => s.replace(/\r\n/g, '\n');
const expectedCsv = backlogCsvText({ stories, epicsMeta });

if (!existsSync(BACKLOG_CSV)) {
  errors.push('docs/project/metrics/backlog.csv is missing — run: node scripts/pm/generate-dashboard.mjs');
} else if (norm(expectedCsv) !== norm(readFileSync(BACKLOG_CSV, 'utf8'))) {
  errors.push('docs/project/metrics/backlog.csv is STALE (or was hand-edited) — run: node scripts/pm/generate-dashboard.mjs');
}

if (existsSync(BACKLOG_HTML)) {
  const html = norm(readFileSync(BACKLOG_HTML, 'utf8'));
  const expectedHtml = injectCsvIntoHtml(html, expectedCsv);
  if (expectedHtml === null) {
    errors.push('docs/project/backlog.html: inline <script id="csv"> block not found — the offline fallback is broken');
  } else if (expectedHtml !== html) {
    errors.push('docs/project/backlog.html: its inline CSV copy is STALE — run: node scripts/pm/generate-dashboard.mjs');
  }
}

// ---- report ----
for (const w of warnings) console.warn(`warn  ${w}`);
for (const e of errors) console.error(`ERROR ${e}`);

if (errors.length) {
  console.error(`\ndocs:check FAILED — ${errors.length} error(s), ${warnings.length} warning(s) across ${stories.length} stories.`);
  process.exit(1);
}
console.log(`docs:check passed — ${stories.length} stories, ${uniqueIds} unique ids, ${warnings.length} warning(s).`);
