/**
 * The git half of `item-transition.mjs --commit`: commit the moved item and the regenerated views and nothing
 * else, or put every file back the way it was.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join, relative, sep, dirname } from 'node:path';
import { generatedFiles } from './generated.mjs';
import { branchTarget } from './integration-branch.mjs';
import { matchesAny, currentBranch, itemIdFromPlanFile, normalizeId } from '../sdlc/gate-lib.mjs';

export const git = (cwd, ...args) => spawnSync('git', ['-c', 'core.quotepath=off', ...args], { cwd, encoding: 'utf8' });
const rel = (cfg, path) => relative(cfg.dirs.root, path).split(sep).join('/');

/** Why this branch must not receive a commit from a script, or null when it may. */
export function commitRefusal(cfg, { allowIntegration = false } = {}) {
  const branch = currentBranch(cfg.dirs.root);
  if (!branch) return 'no branch is checked out';
  if (branch === cfg.repository.baseBranch.replace(/^origin\//, '')) return `"${branch}" is the base branch`;
  if (!allowIntegration && branchTarget(cfg, branch).role === 'integration') return `"${branch}" is an epic's integration branch`;
  if (cfg.branching.protected.length && matchesAny(branch, cfg.branching.protected)) return `"${branch}" is a protected branch`;
  return null;
}

/** Uncommitted changes to other items or epics, which would leak into the regenerated views. */
export function otherAuthoredChanges(cfg, itemPaths) {
  const own = new Set(itemPaths.map((p) => rel(cfg, p)));
  const r = git(cfg.dirs.root, 'status', '--porcelain', '-z', '--untracked-files=all', '--no-renames', '--', rel(cfg, cfg.dirs.stories), rel(cfg, cfg.dirs.epics));
  return r.stdout.split('\0').filter(Boolean).map((line) => line.slice(3)).filter((p) => !own.has(p));
}

/** The plan written for this item, which the planned stage commits along with it. */
export function planFiles(cfg, itemId) {
  try {
    return readdirSync(cfg.dirs.plans).filter((f) => /_plan\.md$/i.test(f) && itemIdFromPlanFile(f) === normalizeId(itemId)).map((f) => join(cfg.dirs.plans, f));
  } catch { return []; }
}

/** Remember the current content of the files a transition may touch, so a failure can put them back. */
export function snapshotFiles(cfg, paths) {
  const all = [...new Set([...paths, ...generatedFiles(cfg).map((f) => join(cfg.dirs.root, f))])];
  const before = new Map(all.map((p) => [p, existsSync(p) ? readFileSync(p) : null]));
  return {
    restore() {
      for (const [path, content] of before) {
        if (content === null) rmSync(path, { force: true });
        else { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); }
      }
      // Unstages what the move and the commit attempt staged.
      for (const path of before.keys()) git(cfg.dirs.root, 'reset', '-q', '--', rel(cfg, path));
    },
    commit(message) {
      const tracked = (p) => git(cfg.dirs.root, 'ls-files', '--error-unmatch', '--', rel(cfg, p)).status === 0;
      // The old side of a move is gone from disk and from the index, but HEAD still has it: leave it out of this list
      // and its deletion stays staged instead of being committed. A path that was never tracked must stay out.
      const inHead = (p) => git(cfg.dirs.root, 'cat-file', '-e', `HEAD:${rel(cfg, p)}`).status === 0;
      const wanted = all.filter((p) => git(cfg.dirs.root, 'check-ignore', '-q', '--', rel(cfg, p)).status !== 0);
      const stageable = wanted.filter((p) => existsSync(p) || tracked(p)).map((p) => rel(cfg, p));
      const add = git(cfg.dirs.root, 'add', '-A', '--', ...stageable);
      if (add.status !== 0) throw new Error(`git add failed: ${add.stderr.trim()}`);
      const known = wanted.filter((p) => existsSync(p) || tracked(p) || inHead(p)).map((p) => rel(cfg, p));
      // Naming the paths keeps anything else the user had staged out of this commit.
      const commit = git(cfg.dirs.root, 'commit', '-q', '-m', message, '--', ...known);
      if (commit.status !== 0) throw new Error(`git commit failed: ${(commit.stderr || commit.stdout).trim()}`);
    },
  };
}
