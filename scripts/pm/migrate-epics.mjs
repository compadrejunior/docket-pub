#!/usr/bin/env node
/**
 * One-time upgrade from the epic table in docs/project/epics.md to one file per epic.
 *
 *   node scripts/pm/migrate-epics.mjs --dry-run    say what would change
 *   node scripts/pm/migrate-epics.mjs              write docs/epics/, and turn each `epic:` into `parent:`
 *
 * Nothing is written unless every item names an epic the table has. The old status column is noted in each epic's
 * body rather than carried over as an override, because status is now computed. epics.md is left in place for you
 * to delete once you have moved anything else it holds. The Jira state is keyed by epic title, so it needs no change.
 */
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../lib/config.mjs';
import { readEpicFiles } from '../lib/epics.mjs';
import { getField, splitFrontmatter } from '../lib/frontmatter.mjs';

const DRY = process.argv.includes('--dry-run');
const cfg = loadConfig(process.cwd());
const fail = (message) => { console.error(`error: ${message}`); process.exit(1); };

if (readEpicFiles(cfg.dirs.epics).length) fail(`${cfg.paths.docs}/epics already holds epic files, so there is nothing to migrate`);
if (!existsSync(cfg.dirs.epicsMd)) fail(`${cfg.paths.project}/epics.md not found`);

const epics = [];
for (const line of readFileSync(cfg.dirs.epicsMd, 'utf8').split('\n')) {
  const m = line.match(/^\|\s*\d+\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/);
  if (m) epics.push({ id: `EP-${String(epics.length + 1).padStart(3, '0')}`, title: m[1].trim(), capability: m[2].trim(), status: m[3].trim() });
}
if (!epics.length) fail('epics.md has no epic rows');
const byTitle = new Map(epics.map((e) => [e.title, e.id]));

const edits = [];
const unknown = [];
let folders = [];
try { folders = readdirSync(cfg.dirs.stories, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { /* no stories yet */ }
for (const folder of folders) {
  for (const name of readdirSync(join(cfg.dirs.stories, folder.name)).filter((n) => /\.md$/i.test(n))) {
    const path = join(cfg.dirs.stories, folder.name, name);
    const raw = readFileSync(path, 'utf8');
    const parts = splitFrontmatter(raw);
    if (!parts || getField(raw, 'parent')) continue;
    const epic = getField(raw, 'epic');
    const id = byTitle.get(epic);
    if (!id) { unknown.push(`${folder.name}/${name}: epic "${epic}"`); continue; }
    edits.push({ path, label: `${folder.name}/${name}`, id, text: parts.head + parts.fm.replace(/^epic:.*$/m, () => `parent: ${id}`) + parts.tail + parts.body });
  }
}
if (unknown.length) fail(`these items name an epic that epics.md does not list, so nothing was written:\n  - ${unknown.join('\n  - ')}`);

const slug = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'epic';
if (!DRY) mkdirSync(cfg.dirs.epics, { recursive: true });
for (const e of epics) {
  const file = `${e.id}_${slug(e.title)}.md`;
  console.log(`${DRY ? 'would write' : 'wrote'} ${cfg.paths.docs}/epics/${file}`);
  if (!DRY) {
    writeFileSync(join(cfg.dirs.epics, file), ['---', `id: ${e.id}`, 'type: epic', `title: ${JSON.stringify(e.title)}`, `capability: ${JSON.stringify(e.capability)}`, 'status_override:', 'status_reason:', '---', '', `# ${e.id} — ${e.title}`, '', `Status recorded in epics.md before the migration: ${e.status}`, ''].join('\n'));
  }
}
for (const edit of edits) {
  if (!DRY) writeFileSync(edit.path, edit.text);
  console.log(`${DRY ? 'would set' : 'set'} parent: ${edit.id} in ${edit.label}`);
}
console.log(DRY ? 'dry run: nothing written' : 'done. Now run: node scripts/pm/sync-all.mjs');
