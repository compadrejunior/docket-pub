/**
 * Gate library — content-hash keyed approvals, shared by gate.mjs and the ship-gate hook.
 *
 * The idea: an expensive check (a test run, a review) only means something for the exact
 * content it ran against. So every recorded result is keyed by a fingerprint of the files the
 * stack owns, and any later edit changes the fingerprint, which turns every earlier result back
 * into "not run". Nothing has to remember to invalidate anything.
 *
 * Stack-agnostic by construction: a stack is just a name, a list of path globs, and optionally a
 * command. Nothing here knows what language or framework a project uses.
 *
 * The state file is cooperative, not tamper-proof. It stops an honest mistake (pushing
 * before the checks ran on this content), not a determined bypass.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { normalizeId } from '../lib/item-types.mjs';

export { normalizeId };

export const APPROVING = ['APPROVE', 'APPROVE_WITH_COMMENTS'];
export const VERDICTS = [...APPROVING, 'REQUEST_CHANGES', 'CONFORMS', 'DOES_NOT_CONFORM'];
/** Reviewers whose verdict is about the whole branch rather than one stack. */
export const BRANCH_SCOPED = ['plan-conformance-reviewer'];

// ---- globs -------------------------------------------------------------------------------------

/** `**` crosses directories, `*` and `?` do not. Anchored, forward slashes only. */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export const matchesAny = (path, globs) => globs.some((g) => globToRegExp(g).test(path));

// ---- git ---------------------------------------------------------------------------------------

/**
 * Run git with unquoted paths. Without `core.quotepath=off` git prints a non-ASCII name as
 * "src/caf\303\251.js", quotes included, which matches no glob and cannot be read back as a file.
 */
const git = (args, cwd) => spawnSync('git', ['-c', 'core.quotepath=off', ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** NUL-separated git output (`-z`) as a list, so a name with a newline or odd character survives. */
const gitList = (args, cwd) => {
  const r = git(args, cwd);
  return r.status === 0 ? r.stdout.split('\0').filter(Boolean).map((p) => p.replace(/\\/g, '/')) : [];
};

export function currentBranch(cwd) {
  const r = git(['branch', '--show-current'], cwd);
  return r.status === 0 ? r.stdout.trim() : '';
}

const resolves = (cwd, ref) => git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd).status === 0;

/**
 * Resolve the base to diff against: the configured branch, then its origin twin, then the branch's
 * upstream. Returns null when none exists, which callers must treat as "cannot tell what changed"
 * and never as "nothing changed".
 */
export function resolveBase(cwd, baseBranch) {
  for (const ref of [baseBranch, baseBranch && `origin/${baseBranch}`, '@{upstream}']) {
    if (ref && resolves(cwd, ref)) return ref;
  }
  return null;
}

/**
 * Every file that differs from the base: committed changes on this branch, staged and unstaged
 * edits, and untracked files. Paths use forward slashes and are relative to the repo root.
 *
 * @returns {{ files: string[], base: string|null, baseMissing: boolean, onBase: boolean }}
 */
export function changedFiles(cwd, baseBranch) {
  const out = new Set();
  const base = resolveBase(cwd, baseBranch);
  // --no-renames lists a rename as a delete plus an add, so both the old and the new path are covered.
  if (base) for (const f of gitList(['diff', '--name-only', '-z', '--no-renames', `${base}...HEAD`], cwd)) out.add(f);
  for (const f of gitList(['diff', '--name-only', '-z', '--no-renames', 'HEAD'], cwd)) out.add(f);
  for (const f of gitList(['ls-files', '--others', '--exclude-standard', '-z'], cwd)) out.add(f);
  // The gate's own results live in .claude/state. They must never feed the fingerprint they are keyed
  // by, or recording a result would change the very hash it was recorded against.
  const files = [...out].filter((f) => !f.startsWith('.claude/state/')).sort();
  const branch = currentBranch(cwd);
  const onBase = !!baseBranch && !!branch && branch === baseBranch.replace(/^origin\//, '');
  return { files, base, baseMissing: base === null, onBase };
}

// ---- fingerprints ------------------------------------------------------------------------------

const sha = (data) => createHash('sha256').update(data).digest('hex');

/**
 * Hash the current content of the given files. A file that no longer exists hashes as deleted,
 * so removing a file also changes the fingerprint.
 */
export function fingerprint(cwd, files, readFile = (p) => readFileSync(join(cwd, p))) {
  const h = createHash('sha256');
  for (const f of [...files].sort()) {
    let digest;
    try { digest = sha(readFile(f)); } catch { digest = 'deleted'; }
    h.update(`${f}\0${digest}\n`);
  }
  return h.digest('hex').slice(0, 16);
}

/** Does this stack own this file? Its `paths` include it and its `exclude` globs (build output) do not. */
export const stackOwns = (stack, file) => matchesAny(file, stack.paths) && !matchesAny(file, stack.exclude || []);

/** Which configured stacks the change touches, with the files each one owns. */
export function touchedStacks(stacks, files) {
  const out = [];
  for (const stack of stacks) {
    const owned = files.filter((f) => stackOwns(stack, f));
    if (owned.length) out.push({ stack, files: owned });
  }
  return out;
}

// ---- state -------------------------------------------------------------------------------------

export const stateFile = (cwd) => join(cwd, '.claude', 'state', 'gates.json');

export function readState(cwd) {
  try { return JSON.parse(readFileSync(stateFile(cwd), 'utf8')); } catch { return {}; }
}

/** Write through a temporary file and rename, so a crash cannot leave half a JSON document behind. */
export function writeState(cwd, state) {
  const file = stateFile(cwd);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  renameSync(tmp, file);
}

/**
 * Read the state, let `mutate` change it, and write it back, all at once. A test run can take minutes,
 * so a copy read before it would be stale by the time it finished, and writing that copy back would
 * erase anything another run recorded meanwhile. Calling this AFTER the slow work avoids that.
 */
export function mutateState(cwd, mutate) {
  const state = readState(cwd);
  mutate(state);
  writeState(cwd, state);
  return state;
}

export const stackKey = (name, hash) => `${name}:${hash}`;
export const branchKey = (hash) => `branch:${hash}`;

export function nowIso() { return new Date().toISOString(); }

// ---- branch → item -----------------------------------------------------------------------------

/** `feature/us-12-export` → `US-12`. Permissive on purpose: branch naming is the team's call. */
export function itemIdFromBranch(branch, prefixes) {
  const m = String(branch || '').match(new RegExp(`(?:^|[^A-Za-z0-9])((?:${prefixes.join('|')})-\\d+)`, 'i'));
  return m ? m[1].toUpperCase() : null;
}

/** The item a plan file belongs to, from its name: `US-005_export_plan.md` → `US-5`. */
export function itemIdFromPlanFile(file) {
  const m = String(file || '').match(/^([A-Za-z]+-\d+)_/);
  return m ? normalizeId(m[1]) : null;
}

// ---- lcov --------------------------------------------------------------------------------------

/** Parse lcov text into file → { lines: [hit, found], branches: [hit, found] }. */
export function parseLcov(text) {
  const out = new Map();
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('SF:')) {
      cur = { lines: [0, 0], branches: [0, 0] };
      out.set(line.slice(3).replace(/\\/g, '/'), cur);
    } else if (!cur) continue;
    else if (line.startsWith('LH:')) cur.lines[0] = Number(line.slice(3));
    else if (line.startsWith('LF:')) cur.lines[1] = Number(line.slice(3));
    else if (line.startsWith('BRH:')) cur.branches[0] = Number(line.slice(4));
    else if (line.startsWith('BRF:')) cur.branches[1] = Number(line.slice(4));
    else if (line === 'end_of_record') cur = null;
  }
  return out;
}

// Files that are not source code. A coverage report cannot say anything about them, so asking it to would
// fail every change that touches a README or a config file under a stack's paths.
const NON_SOURCE = /\.(md|markdown|txt|json|ya?ml|toml|lock|ini|cfg|csv|html?|css|scss|svg|png|jpe?g|gif|ico|pdf)$/i;
const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[^/]+$/i;

/**
 * The changed files a coverage report is expected to cover: they exist (a deleted file has no coverage to
 * judge), are source rather than docs or config, are not tests, and are not excluded by `coverageExclude`.
 */
export function coverageCandidates(files, stack, exists = () => true) {
  return files.filter((f) => exists(f) && !NON_SOURCE.test(f) && !TEST_FILE.test(f) && !matchesAny(f, stack.coverageExclude || []));
}

/**
 * Check coverage for the given files. Paths are matched exactly, after stripping a leading `./`, the repository
 * root, and the stack's optional `lcovPrefix` (for a report written relative to a sub-package). A changed
 * source file the report does not mention counts as a failure: the report cannot vouch for what it never saw.
 * A suffix match is deliberately not used, because `src/a/index.js` must never be judged by another `index.js`.
 */
export function checkCoverage(lcov, files, min, { cwd = '', prefix = '' } = {}) {
  const failures = [];
  const root = cwd.replace(/\\/g, '/').replace(/\/$/, '');
  const clean = (p) => {
    let k = p.replace(/\\/g, '/').replace(/^\.\//, '');
    if (root && k.toLowerCase().startsWith(root.toLowerCase() + '/')) k = k.slice(root.length + 1);
    return prefix && !k.startsWith(prefix) ? prefix + k : k;
  };
  const index = new Map([...lcov].map(([k, v]) => [clean(k), v]));
  for (const f of files) {
    const rec = index.get(f);
    if (!rec) { failures.push(`${f}: not in the coverage report`); continue; }
    const pct = (hit, found) => (found === 0 ? 100 : (hit / found) * 100);
    const lp = pct(...rec.lines);
    const bp = pct(...rec.branches);
    if (lp < min) failures.push(`${f}: line coverage ${lp.toFixed(1)}% is below ${min}%`);
    if (bp < min) failures.push(`${f}: branch coverage ${bp.toFixed(1)}% is below ${min}%`);
  }
  return failures;
}

// ---- verification ------------------------------------------------------------------------------

/**
 * Decide whether the current content may ship. Pure: takes the state and the facts, returns the
 * reasons it may not, plus warnings that do not block. An empty `stacks` config means there is nothing
 * to enforce.
 *
 * @returns {{ ok: boolean, reasons: string[], warnings: string[], rows: object[], note?: string }}
 */
export function verifyShip({ cfg, state, files, hashes, branchHash, itemId, planExists, baseMissing = false, onBase = false, base = null }) {
  const reasons = [];
  const warnings = [];
  const rows = [];
  const stacks = cfg.gates.stacks;
  if (!stacks.length) return { ok: true, reasons, warnings, rows, note: 'no gate stacks are configured (gates.stacks is empty), so nothing is enforced' };

  // Without a base we cannot tell what the branch changed. That is "unknown", never "nothing", so it must
  // not read as a pass: a committed change would otherwise slip through looking like an empty diff.
  if (baseMissing) {
    reasons.push(`cannot tell what this branch changed: the base branch "${cfg.repository.baseBranch}" (and origin/${cfg.repository.baseBranch}, and the upstream) could not be found. Fetch it, or set repository.baseBranch in docket.config.json`);
    return { ok: false, reasons, warnings, rows };
  }
  if (onBase) warnings.push(`you are on the base branch "${cfg.repository.baseBranch}", so committed work is not compared against anything; switch to your feature branch before shipping`);

  const touched = touchedStacks(stacks, files);
  if (!touched.length) return { ok: reasons.length === 0, reasons, warnings, rows, note: 'the change touches no configured stack' };

  const stackReviewers = cfg.gates.reviewers.filter((r) => !BRANCH_SCOPED.includes(r));
  for (const { stack } of touched) {
    const entry = state[stackKey(stack.name, hashes[stack.name])] || {};
    const unit = entry.unit?.status || 'not run';
    rows.push({ scope: stack.name, check: 'unit', status: unit });
    if (stack.unit && unit !== 'PASS') reasons.push(`${stack.name}: unit gate is "${unit}" for the current content (run: node scripts/sdlc/gate.mjs unit)`);
    for (const reviewer of stackReviewers) {
      const verdict = entry.verdicts?.[reviewer]?.verdict || 'not run';
      rows.push({ scope: stack.name, check: reviewer, status: verdict });
      if (!APPROVING.includes(verdict)) reasons.push(`${stack.name}: ${reviewer} verdict is "${verdict}" for the current content`);
    }
  }

  const wantsConformance = cfg.gates.reviewers.some((r) => BRANCH_SCOPED.includes(r));
  if (wantsConformance && !itemId) {
    warnings.push('the branch name carries no item id, so plan conformance was not checked; name the branch after its item (for example feature/us-12-export)');
  } else if (wantsConformance && itemId && planExists) {
    const verdict = state[branchKey(branchHash)]?.verdicts?.['plan-conformance-reviewer']?.verdict || 'not run';
    rows.push({ scope: 'branch', check: 'plan-conformance-reviewer', status: verdict });
    if (verdict !== 'CONFORMS') reasons.push(`branch: plan-conformance-reviewer verdict is "${verdict}" for the current content (item ${itemId} has a plan)`);
  }
  return { ok: reasons.length === 0, reasons, warnings, rows };
}
