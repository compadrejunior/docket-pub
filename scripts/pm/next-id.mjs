#!/usr/bin/env node
/**
 * Print the next unused id for an item type.
 *
 *   node scripts/pm/next-id.mjs story      # US-005
 *   node scripts/pm/next-id.mjs bug        # BUG-001
 *   node scripts/pm/next-id.mjs epic       # EP-004
 *
 * "Unused" is wider than "no file in this checkout has it". An id that exists as a story or plan file on
 * another branch that has not merged yet is taken, and so is one that a branch is already named for;
 * reusing either produces two different items with the same name, which the validator then rejects at
 * merge time. So the sources are exactly these, and nothing else:
 *
 *   - the story and plan files in the working tree (by file name, and by the `id:` in a story's frontmatter)
 *   - the story and plan files in the tree of every local and remote branch
 *   - the ids that appear in branch names
 *
 * Free prose is deliberately not a source. A document that mentions `US-123` as an example, or cites an
 * item in a decision, would otherwise push every new number up for no reason.
 *
 * A git failure narrows the scan with a warning and never blocks, because the working-tree answer is still a
 * valid lower bound.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { itemTypes } from '../lib/item-types.mjs';
import { getField } from '../lib/frontmatter.mjs';

export const MAX_REFS = 300;

const idAtStart = (prefixes) => new RegExp(`^(?:${prefixes.join('|')})-\\d+(?=[_.\\s-]|$)`, 'i');
const idInName = (prefixes) => new RegExp(`(?:^|[^A-Za-z0-9])((?:${prefixes.join('|')})-\\d+)(?![0-9])`, 'gi');

/** Ids from story and plan file paths: `docs/stories/1. TODO/US-003_add_csv.md` gives `US-003`. */
export function idsFromPaths(paths, prefixes) {
  const re = idAtStart(prefixes);
  const out = new Set();
  for (const p of paths) {
    const m = String(p).split(/[\\/]/).pop().match(re);
    if (m) out.add(m[0].toUpperCase());
  }
  return out;
}

/** Ids from branch names: `feature/us-12-export` gives `US-12`. Only the name is read, never a commit message. */
export function idsFromBranchNames(names, prefixes) {
  const out = new Set();
  for (const n of names) {
    for (const m of String(n).matchAll(idInName(prefixes))) out.add(m[1].toUpperCase());
  }
  return out;
}

function listFiles(dir, out = []) {
  let entries; try { entries = readdirSync(dir); } catch { return out; }
  for (const name of entries) {
    const p = join(dir, name);
    let st; try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) listFiles(p, out);
    else if (/\.md$/i.test(name)) out.push(p);
  }
  return out;
}

/** @returns {{ used: Set<string>, notes: string[] }} */
export function collectUsedIds(cfg, prefixes) {
  const used = new Set();
  const notes = [];

  // The working tree: file names, and the frontmatter id (a file can be renamed without its id changing).
  const storyFiles = listFiles(cfg.dirs.stories);
  const planFiles = listFiles(cfg.dirs.plans);
  for (const id of idsFromPaths([...storyFiles, ...planFiles, ...listFiles(cfg.dirs.epics)], prefixes)) used.add(id);
  const known = new RegExp(`^(?:${prefixes.join('|')})-\\d+$`, 'i');
  for (const f of storyFiles) {
    try {
      const id = getField(readFileSync(f, 'utf8'), 'id');
      if (known.test(id)) used.add(id.toUpperCase());
    } catch { /* unreadable file: the file name above still counts */ }
  }

  // Every other branch.
  const refs = spawnSync('git', ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'], { cwd: cfg.dirs.root, encoding: 'utf8' });
  if (refs.status !== 0) {
    notes.push('git is unavailable, so only the working tree was scanned');
    return { used, notes };
  }
  const all = refs.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  if (all.length > MAX_REFS) notes.push(`${all.length} branches found; the first ${MAX_REFS} were read for files, and every branch name was still checked`);

  for (const id of idsFromBranchNames(all.map((r) => r.replace(/^refs\/(heads|remotes)\//, '')), prefixes)) used.add(id);

  const storiesRel = cfg.paths.stories;
  const plansRel = `${cfg.paths.docs}/plans`;
  const epicsRel = `${cfg.paths.docs}/epics`;
  for (const ref of all.slice(0, MAX_REFS)) {
    const tree = spawnSync('git', ['-c', 'core.quotepath=off', 'ls-tree', '-r', '--name-only', ref, '--', storiesRel, plansRel, epicsRel], { cwd: cfg.dirs.root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (tree.status === 0) for (const id of idsFromPaths(tree.stdout.split('\n').filter(Boolean), prefixes)) used.add(id);
  }
  return { used, notes };
}

function main() {
  const type = process.argv[2];
  const cfg = loadConfig(process.cwd());
  // Epics are not items, but their ids are handed out the same way.
  const table = { ...cfg.items.types, epic: { prefix: 'EP' } };
  const T = itemTypes(table);
  if (!type || !T.names.includes(type)) {
    console.error(`usage: node scripts/pm/next-id.mjs <${T.names.join('|')}>`);
    process.exit(1);
  }
  const prefixes = T.names.map((n) => table[n].prefix);
  const { used, notes } = collectUsedIds(cfg, prefixes);
  for (const n of notes) console.warn(`warn: ${n}`);
  console.log(T.nextId(type, used));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
