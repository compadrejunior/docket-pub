#!/usr/bin/env node
/**
 * Bring the current branch up to date with the branch it will merge into: the base branch, or its epic's integration
 * branch.
 *
 *   node scripts/pm/update-from-base.mjs
 *
 * Two branches that each move an item always conflict in the generated views, and a hand resolution of a
 * generated file is wrong by construction. So this merges the base, regenerates those files instead of
 * resolving them, and commits. A conflict in anything a person wrote aborts the merge and leaves the branch
 * as it was. Exit 1 on refusal or conflict.
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { generatedFiles } from '../lib/generated.mjs';
import { branchTarget } from '../lib/integration-branch.mjs';
import { currentBranch } from '../sdlc/gate-lib.mjs';
import { git, commitRefusal } from '../lib/commit-transition.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const cfg = loadConfig(process.cwd());
const root = cfg.dirs.root;

const fail = (message) => { console.error(`error: ${message}`); process.exit(1); };
const abort = (message) => { git(root, 'merge', '--abort'); fail(`${message}\nThe merge was aborted and the branch is as it was.`); };

// Bringing the base into an integration branch is how that branch stays mergeable, so it is allowed there.
const refusal = commitRefusal(cfg, { allowIntegration: true });
if (refusal) fail(`${refusal}, so nothing is merged into it here`);
if (git(root, 'status', '--porcelain', '--untracked-files=no').stdout.trim()) fail('there are uncommitted changes; commit them first');

const base = branchTarget(cfg, currentBranch(root)).base.replace(/^origin\//, '');
if (git(root, 'remote', 'get-url', 'origin').status === 0 && git(root, 'fetch', '-q', 'origin', base).status !== 0) {
  console.log(`warning: could not fetch "${base}" from origin, so the local copy is used`);
}
const ref = [`origin/${base}`, base].find((r) => git(root, 'rev-parse', '--verify', '--quiet', `${r}^{commit}`).status === 0);
if (!ref) fail(`base branch "${base}" not found`);
if (git(root, 'merge-base', '--is-ancestor', ref, 'HEAD').status === 0) { console.log(`already up to date with ${ref}`); process.exit(0); }

const merge = git(root, 'merge', '--no-ff', '--no-commit', ref);
if (git(root, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD').status !== 0) fail(`git merge did not start: ${(merge.stderr || merge.stdout).trim()}`);

const generated = generatedFiles(cfg);
const conflicts = git(root, 'diff', '--name-only', '--diff-filter=U').stdout.split('\n').filter(Boolean);
const authored = conflicts.filter((f) => !generated.includes(f));
if (authored.length) abort(`conflicts in files a person wrote:\n  - ${authored.join('\n  - ')}`);

const side = (stage, file) => git(root, 'show', `:${stage}:${file}`).stdout;

/** backlog.html is a hand-written page around a generated data block: merge the page, ignoring the block. */
function mergePage(file) {
  const dir = mkdtempSync(join(tmpdir(), 'docket-merge-'));
  try {
    const paths = [2, 1, 3].map((stage) => {
      const path = join(dir, String(stage));
      writeFileSync(path, side(stage, file).replace(/(<script id="csv-data" type="text\/csv">)[\s\S]*?(<\/script>)/, '$1$2'));
      return path;
    });
    const r = spawnSync('git', ['merge-file', '-p', ...paths], { encoding: 'utf8' });
    if (r.status !== 0) abort(`conflicting edits to the page itself in ${file}`);
    writeFileSync(join(root, file), r.stdout);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** snapshots.csv is history, one row per day, so both sides keep their days; this branch wins a shared one. */
function mergeSnapshots(file) {
  const [ours, theirs] = [side(2, file), side(3, file)].map((t) => t.split(/\r?\n/).filter(Boolean));
  const rows = new Map([...theirs.slice(1), ...ours.slice(1)].map((l) => [l.split(',')[0], l]));
  writeFileSync(join(root, file), [ours[0] ?? theirs[0], ...[...rows.keys()].sort().map((k) => rows.get(k))].join('\n') + '\n');
}

for (const file of conflicts) {
  if (file.endsWith('backlog.html')) mergePage(file);
  else if (file.endsWith('snapshots.csv')) mergeSnapshots(file);
  else writeFileSync(join(root, file), side(3, file) || side(2, file));
}

for (const script of ['generate-dashboard.mjs', 'check-docs.mjs']) {
  if (spawnSync(process.execPath, [join(HERE, script)], { cwd: root, stdio: 'inherit' }).status !== 0) abort(`${script} failed on the merged backlog`);
}

const present = generated.filter((f) => { try { readFileSync(join(root, f)); return true; } catch { return false; } });
git(root, 'add', '--', ...present);
const commit = git(root, 'commit', '-q', '--no-edit');
if (commit.status !== 0) abort(`git commit failed: ${(commit.stderr || commit.stdout).trim()}`);
console.log(`merged ${ref}${conflicts.length ? `; regenerated ${conflicts.join(', ')}` : ''}`);
