#!/usr/bin/env node
/**
 * PreToolUse hook: refuse edits and commits while a protected branch is checked out.
 *
 * `branching.protected` in docket.config.json lists the branches (names or globs) that must not
 * receive direct work. It is empty by default, so this hook blocks nothing until a project opts in.
 *
 * This hook only ever prevents work on a branch. It never creates, switches or deletes one:
 * Docket leaves branching to the user.
 *
 * What it can and cannot see. It blocks the edit tools, and any git command that records a commit
 * (commit, merge, rebase, cherry-pick, revert, am). It does not see a file written by a shell redirect or
 * `sed -i`, or a script that commits on its own. It is a guard rail for honest mistakes, not a sandbox.
 */
import { resolve, relative, isAbsolute, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readPayload, block, guard, runsGit, ROOT } from './lib.mjs';

const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const RECORDS_COMMITS = ['commit', 'merge', 'rebase', 'cherry-pick', 'revert', 'am'];

/** Edits outside the repository (a plan file in the home directory) and local state are never blocked. */
function insideRepo(file, root) {
  const rel = relative(root, resolve(root, file));
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false;
  const norm = rel.split(sep).join('/');
  return !norm.startsWith('.claude/state/') && !norm.startsWith('.git/');
}

/** @returns {string|null} the message to block with, or null to allow */
export function decide({ tool, input, branch, protectedList, root, matches }) {
  if (!branch || !protectedList.length || !matches(branch, protectedList)) return null;
  if (EDIT_TOOLS.has(tool)) {
    const file = input?.file_path || input?.notebook_path;
    if (file && insideRepo(file, root)) {
      return `Blocked: "${branch}" is a protected branch (branching.protected in docket.config.json), so repository files are not edited on it. Work on a branch named for the item: create it when agent.autonomy is autonomous, otherwise ask the user which one.`;
    }
    return null;
  }
  if (tool === 'Bash' && runsGit(String(input?.command || ''), RECORDS_COMMITS)) {
    return `Blocked: "${branch}" is a protected branch (branching.protected in docket.config.json), so nothing is committed to it directly. Commit on a branch named for the item: create it when agent.autonomy is autonomous, otherwise ask the user which one.`;
  }
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  guard(async () => {
    const [{ loadConfig }, { currentBranch, matchesAny }] = await Promise.all([
      import('../../scripts/lib/config.mjs'),
      import('../../scripts/sdlc/gate-lib.mjs'),
    ]);
    const payload = readPayload();
    const cfg = loadConfig(ROOT);
    const msg = decide({
      tool: payload.tool_name,
      input: payload.tool_input,
      branch: currentBranch(ROOT),
      protectedList: cfg.branching.protected,
      root: ROOT,
      matches: matchesAny,
    });
    if (msg) block(msg);
  });
}
