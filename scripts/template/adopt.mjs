#!/usr/bin/env node
/**
 * Put Docket into an existing repository, or upgrade the copy that is there.
 *
 *   node <docket checkout>/scripts/template/adopt.mjs <target repository> [--dry-run]
 *
 * A file the team has not touched is updated. A file the team has edited, or had before Docket arrived, is left
 * alone and the new version is written next to it as <name>.template-new for someone to merge. Items, epics,
 * plans, decisions and docket.config.json are the team's and are never overwritten; .claude/settings.json and
 * .gitignore are merged by adding what is missing.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEMPLATE_VERSION, MANIFEST, managedFiles, contentHash, readManifest } from '../lib/adoption.mjs';

const SOURCE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DRY = process.argv.includes('--dry-run');
const targetArg = process.argv.slice(2).find((a) => !a.startsWith('--'));
const fail = (message) => { console.error(`error: ${message}`); process.exit(1); };

if (!targetArg) fail('usage: node scripts/template/adopt.mjs <target repository> [--dry-run]');
const target = resolve(targetArg);
if (!existsSync(target)) fail(`${target} does not exist`);
if (target === SOURCE) fail('the target is the template itself; run this from a Docket checkout against another repository');

const read = (root, path) => readFileSync(join(root, path), 'utf8');
const has = (path) => existsSync(join(target, path));
const done = { added: [], updated: [], merged: [], kept: [] };
function write(path, text) {
  if (DRY) return;
  mkdirSync(dirname(join(target, path)), { recursive: true });
  writeFileSync(join(target, path), text);
}

const config = has('docket.config.json') ? JSON.parse(read(target, 'docket.config.json')) : null;
if (config?.paths?.docs && config.paths.docs !== 'docs') fail(`this repository keeps its documents in "${config.paths.docs}"; adopt.mjs only handles the default "docs"`);

// Without a manifest, a file that is exactly as v1.0.0 shipped it is still recognisably untouched.
let previous = readManifest(target)?.files;
if (!previous) previous = JSON.parse(read(SOURCE, 'scripts/template/v1.0.0-hashes.json'));

const files = {};
for (const path of managedFiles(SOURCE)) {
  const next = read(SOURCE, path);
  const nextHash = contentHash(path, next);
  const offer = `${path}.template-new`;
  if (!has(path)) { write(path, next); done.added.push(path); files[path] = nextHash; continue; }
  const currentHash = contentHash(path, read(target, path));
  if (currentHash === nextHash) files[path] = nextHash;
  else if (currentHash === previous[path]) { write(path, next); done.updated.push(path); files[path] = nextHash; }
  else {
    write(offer, next);
    done.kept.push(path);
    if (previous[path]) files[path] = previous[path];
    continue;
  }
  if (!DRY) rmSync(join(target, offer), { force: true });
}

// ---- files copied once and then owned by the team ----
for (const path of ['docket.config.json', 'docs/decisions/README.md', 'docs/decisions/ADR-0000-template.md']) {
  if (has(path)) continue;
  // The template's decision register lists Docket's own records, which are not copied.
  const text = path.endsWith('decisions/README.md') ? read(SOURCE, path).replace(/^\| \[ADR-\d{4}\][^\n]*\n/gm, '') : read(SOURCE, path);
  write(path, text);
  done.added.push(path);
}
for (const folder of ['1. TODO', '2. DOING', '3. DONE', '4. ARCHIVED']) {
  if (!has(`docs/stories/${folder}`)) { write(`docs/stories/${folder}/.gitkeep`, ''); done.added.push(`docs/stories/${folder}/`); }
}
// The generator needs one epic to run. A repository still on the old table gets its epics from the migration instead.
const epics = has('docs/epics') ? readdirSync(join(target, 'docs/epics')).filter((f) => f.endsWith('.md')) : [];
if (!epics.length && !has('docs/project/epics.md')) {
  write('docs/epics/EP-001_general.md', '---\nid: EP-001\ntype: epic\ntitle: "General"\ncapability: "Replace with a business capability"\nstatus_override:\nstatus_reason:\n---\n\n# EP-001 — General\n\nSeed epic. Replace it with one of your own.\n');
  done.added.push('docs/epics/EP-001_general.md');
}

// ---- merged files ----
if (!has('.gitignore')) { write('.gitignore', read(SOURCE, '.gitignore')); done.added.push('.gitignore'); }
else {
  const current = read(target, '.gitignore');
  const known = new Set(current.split(/\r?\n/));
  const missing = read(SOURCE, '.gitignore').split(/\r?\n/).filter((l) => l && !l.startsWith('#') && !known.has(l));
  if (missing.length) { write('.gitignore', `${current.replace(/\s*$/, '')}\n\n# Added by Docket\n${missing.join('\n')}\n`); done.merged.push('.gitignore'); }
}

const SETTINGS = '.claude/settings.json';
const ours = JSON.parse(read(SOURCE, SETTINGS));
if (!has(SETTINGS)) { write(SETTINGS, read(SOURCE, SETTINGS)); done.added.push(SETTINGS); }
else {
  let theirs;
  try { theirs = JSON.parse(read(target, SETTINGS)); } catch { theirs = null; }
  if (!theirs) { write(`${SETTINGS}.template-new`, read(SOURCE, SETTINGS)); done.kept.push(SETTINGS); }
  else {
    const before = JSON.stringify(theirs);
    theirs.permissions ||= {};
    theirs.permissions.allow = [...new Set([...(theirs.permissions.allow || []), ...(ours.permissions?.allow || [])])];
    theirs.hooks ||= {};
    for (const [event, groups] of Object.entries(ours.hooks || {})) {
      const present = JSON.stringify(theirs.hooks[event] || []);
      const missing = groups.filter((g) => !g.hooks.every((h) => present.includes(JSON.stringify(h.command))));
      if (missing.length) theirs.hooks[event] = [...(theirs.hooks[event] || []), ...missing];
    }
    if (JSON.stringify(theirs) !== before) { write(SETTINGS, JSON.stringify(theirs, null, 2) + '\n'); done.merged.push(SETTINGS); }
  }
}

write(MANIFEST, JSON.stringify({ version: TEMPLATE_VERSION, files }, null, 2) + '\n');

console.log(`${DRY ? 'dry run: nothing written. ' : ''}${done.added.length} added, ${done.updated.length} updated, ${done.merged.length} merged, ${done.kept.length} left as they are`);
for (const [label, list] of [['updated', done.updated], ['merged', done.merged], ['yours, new version in .template-new', done.kept]]) {
  if (list.length) console.log(`\n${label}:\n  ${list.join('\n  ')}`);
}
if (config && !config.agent) console.log('\nnote: agent.autonomy is not set, so it is "autonomous": Claude creates and pushes item branches and opens pull requests without asking. Set it to "ask" in docket.config.json to keep being asked.');
if (has('docs/project/epics.md')) console.log('\nnext: node scripts/pm/migrate-epics.mjs, then delete docs/project/epics.md (see docs/UPGRADING.md)');
