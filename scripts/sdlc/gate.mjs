#!/usr/bin/env node
/**
 * Gates — record and check content-keyed approvals before a change ships.
 *
 *   node scripts/sdlc/gate.mjs scope                     branch, base and the stacks the change touches
 *   node scripts/sdlc/gate.mjs unit [--stack <name>]     run each touched stack's command, record PASS/FAIL
 *   node scripts/sdlc/gate.mjs record-verdict --reviewer <name> --verdict <VERDICT> [--stack <name>]
 *   node scripts/sdlc/gate.mjs status                    what is recorded for the current content
 *   node scripts/sdlc/gate.mjs verify                    exit 2 when the change may not ship
 *
 * Configure stacks in docket.config.json (see docs/integrations/gates.md):
 *
 *   "gates": { "enforce": true,
 *              "stacks": [{ "name": "app", "paths": ["src/**"], "exclude": ["src/**\/generated/**"],
 *                           "unit": "npm test", "timeoutSeconds": 900, "coverageMin": 90, "lcov": "coverage/lcov.info" }],
 *              "reviewers": ["code-reviewer", "plan-conformance-reviewer"] }
 *
 * With `enforce: false` (the default) `verify` reports what is unmet and exits 0, so a project
 * can adopt the gates, watch them, and only then make them binding. With `enforce: true`, a change
 * whose base branch cannot be found also fails: "unknown what changed" is never treated as "nothing".
 */
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { itemTypes } from '../lib/item-types.mjs';
import {
  VERDICTS, BRANCH_SCOPED, changedFiles, currentBranch, fingerprint, touchedStacks, readState, mutateState,
  stackKey, branchKey, nowIso, itemIdFromBranch, parseLcov, checkCoverage, coverageCandidates, verifyShip, normalizeId, itemIdFromPlanFile,
} from './gate-lib.mjs';
import { runBounded } from './run-bounded.mjs';

const DEFAULT_TIMEOUT_SECONDS = 900;

function readPlanFiles(dir) {
  try { return readdirSync(dir).filter((f) => /_plan\.md$/i.test(f)); } catch { return []; }
}

/** Gather everything verify/status/record need about the current content. */
export function snapshot(cwd, cfg) {
  const { files, base, baseMissing, onBase } = changedFiles(cwd, cfg.repository.baseBranch);
  const touched = touchedStacks(cfg.gates.stacks, files);
  const hashes = {};
  for (const stack of cfg.gates.stacks) hashes[stack.name] = fingerprint(cwd, touched.find((t) => t.stack.name === stack.name)?.files || []);
  const branch = currentBranch(cwd);
  const prefixes = itemTypes(cfg.items.types).names.map((n) => cfg.items.types[n].prefix);
  const itemId = itemIdFromBranch(branch, prefixes);
  // Match on the normalised id, so a branch named us-5-x finds the plan US-005_x_plan.md.
  const wanted = normalizeId(itemId);
  const planFiles = wanted ? readPlanFiles(cfg.dirs.plans).filter((f) => itemIdFromPlanFile(f) === wanted).map((f) => `${cfg.paths.docs}/plans/${f}`) : [];
  // The branch hash covers the files the stacks own plus the plan, so editing either invalidates the
  // verdict. It deliberately ignores everything else, such as the regenerated dashboards, which change
  // every day without the work changing.
  const branchHash = fingerprint(cwd, [...touched.flatMap((t) => t.files), ...planFiles]);
  return { files, base, baseMissing, onBase, hashes, branch, itemId, planExists: planFiles.length > 0, branchHash, touched };
}

function flag(argv, name) {
  const i = argv.indexOf(name);
  return i === -1 ? null : argv[i + 1] ?? null;
}

function cmdScope(cwd, cfg) {
  const s = snapshot(cwd, cfg);
  console.log(`branch: ${s.branch || '(detached)'}   base: ${s.base ?? `(none found for "${cfg.repository.baseBranch}": only uncommitted changes are visible)`}`);
  console.log(`changed files: ${s.files.length}`);
  if (!cfg.gates.stacks.length) console.log('no stacks configured (gates.stacks is empty)');
  for (const { stack, files } of s.touched) console.log(`  ${stack.name}: ${files.length} file(s), fingerprint ${s.hashes[stack.name]}`);
  if (s.itemId) console.log(`item: ${s.itemId}${s.planExists ? ' (has a plan)' : ' (no plan)'}`);
  else if (cfg.gates.stacks.length) console.log('item: none (the branch name carries no item id, so plan conformance is not checked)');
  if (s.onBase) console.log(`warning: you are on the base branch "${cfg.repository.baseBranch}"`);
}

async function runUnit(cwd, cfg, only) {
  const s = snapshot(cwd, cfg);
  if (only && !cfg.gates.stacks.some((st) => st.name === only)) { console.error(`error: no stack named "${only}"`); return 1; }
  const touched = s.touched.filter(({ stack }) => !only || stack.name === only);
  if (!touched.length) { console.log('nothing to run: the change touches no configured stack'); return 0; }
  let failed = 0;
  const results = [];
  for (const { stack, files } of touched) {
    if (!stack.unit) { console.log(`${stack.name}: no "unit" command configured, skipped`); continue; }
    console.log(`${stack.name}: running \`${stack.unit}\``);
    const logDir = join(cwd, '.claude', 'state', 'gates', 'logs');
    mkdirSync(logDir, { recursive: true });
    const log = join(logDir, `${stack.name}-unit.log`);
    const timeout = stack.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
    const r = await runBounded(stack.unit, { cwd, timeoutMs: timeout * 1000, logFile: log });

    const failures = [];
    if (r.timedOut) failures.push(`command timed out after ${timeout} seconds`);
    else if (r.status !== 0) failures.push(`command exited ${r.status}`);
    if (stack.coverageMin > 0) {
      const lcovPath = stack.lcov ? join(cwd, stack.lcov) : null;
      if (!lcovPath || !existsSync(lcovPath)) failures.push(`coverageMin is set but no lcov report was found at "${stack.lcov ?? '(lcov not configured)'}"`);
      else {
        const wanted = coverageCandidates(files, stack, (f) => existsSync(join(cwd, f)));
        failures.push(...checkCoverage(parseLcov(readFileSync(lcovPath, 'utf8')), wanted, stack.coverageMin, { cwd, prefix: stack.lcovPrefix || '' }));
      }
    }
    // The fingerprint is recomputed AFTER the command, because a test run can write files (reports, caches)
    // that a stack owns; recording against the pre-run hash would leave the PASS keyed to content that is gone.
    const after = snapshot(cwd, cfg);
    results.push({ stack, status: failures.length ? 'FAIL' : 'PASS', failures, log: log.replace(cwd, '').replace(/^[\\/]/, ''), hash: after.hashes[stack.name] });
    console.log(`${stack.name}: unit ${failures.length ? 'FAIL' : 'PASS'}${failures.length ? '\n  - ' + failures.join('\n  - ') : ''}`);
    if (failures.length) failed++;
  }
  // Read and write the state only now, so results recorded by a run that overlapped this one are kept.
  mutateState(cwd, (state) => {
    for (const x of results) {
      const key = stackKey(x.stack.name, x.hash);
      state[key] = { ...(state[key] || {}), unit: { status: x.status, date: nowIso(), failures: x.failures, log: x.log } };
    }
  });
  return failed ? 1 : 0;
}

function recordVerdict(cwd, cfg, argv) {
  const reviewer = flag(argv, '--reviewer');
  const verdict = flag(argv, '--verdict');
  const only = flag(argv, '--stack');
  if (!reviewer || !verdict) { console.error('usage: gate.mjs record-verdict --reviewer <name> --verdict <VERDICT> [--stack <name>]'); return 1; }
  if (!VERDICTS.includes(verdict)) { console.error(`error: verdict must be one of ${VERDICTS.join(', ')}`); return 1; }
  const s = snapshot(cwd, cfg);
  const entry = { verdict, date: nowIso() };

  if (BRANCH_SCOPED.includes(reviewer)) {
    mutateState(cwd, (state) => {
      const key = branchKey(s.branchHash);
      state[key] = { ...(state[key] || {}), verdicts: { ...(state[key]?.verdicts || {}), [reviewer]: entry } };
    });
    console.log(`recorded ${reviewer}: ${verdict} for the branch (fingerprint ${s.branchHash})`);
    return 0;
  }
  const targets = s.touched.filter(({ stack }) => !only || stack.name === only);
  if (!targets.length) { console.error('error: the change touches no configured stack, so there is nothing to attach the verdict to'); return 1; }
  mutateState(cwd, (state) => {
    for (const { stack } of targets) {
      const key = stackKey(stack.name, s.hashes[stack.name]);
      state[key] = { ...(state[key] || {}), verdicts: { ...(state[key]?.verdicts || {}), [reviewer]: entry } };
    }
  });
  for (const { stack } of targets) console.log(`recorded ${reviewer}: ${verdict} for ${stack.name} (fingerprint ${s.hashes[stack.name]})`);
  return 0;
}

/** The verification result for the current content, plus whether it is binding. Used by the hooks and open-pr. */
export function runVerify(cwd, cfg) {
  const s = snapshot(cwd, cfg);
  const result = verifyShip({
    cfg, state: readState(cwd), files: s.files, hashes: s.hashes, branchHash: s.branchHash,
    itemId: s.itemId, planExists: s.planExists, baseMissing: s.baseMissing, onBase: s.onBase, base: s.base,
  });
  return { ...result, enforce: cfg.gates.enforce };
}

function cmdStatus(cwd, cfg) {
  const r = runVerify(cwd, cfg);
  if (r.note) console.log(r.note);
  for (const row of r.rows) console.log(`  ${row.scope.padEnd(12)} ${row.check.padEnd(28)} ${row.status}`);
  for (const w of r.warnings) console.log(`warning: ${w}`);
  console.log(r.ok ? 'ready to ship' : `not ready: ${r.reasons.length} requirement(s) unmet`);
  for (const x of r.reasons) console.log(`  - ${x}`);
  console.log(`enforce: ${r.enforce ? 'on' : 'off (verify warns but does not block)'}`);
  return 0;
}

function cmdVerify(cwd, cfg) {
  const r = runVerify(cwd, cfg);
  for (const w of r.warnings) console.warn(`gates warning: ${w}`);
  if (r.ok) { console.log(r.note ? `gates: ${r.note}` : 'gates: all requirements met for the current content'); return 0; }
  const lines = r.reasons.map((x) => `  - ${x}`).join('\n');
  if (r.enforce) { console.error(`gates: this change may not ship yet:\n${lines}`); return 2; }
  console.warn(`gates: unmet requirements (enforce is off, so this only warns):\n${lines}`);
  return 0;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const cwd = process.cwd();
  const cfg = loadConfig(cwd);
  let code;
  switch (cmd) {
    case 'scope': cmdScope(cwd, cfg); code = 0; break;
    case 'unit': code = await runUnit(cwd, cfg, flag(rest, '--stack')); break;
    case 'record-verdict': code = recordVerdict(cwd, cfg, rest); break;
    case 'status': code = cmdStatus(cwd, cfg); break;
    case 'verify': code = cmdVerify(cwd, cfg); break;
    default:
      console.error('usage: node scripts/sdlc/gate.mjs <scope|unit|record-verdict|status|verify>');
      code = 1;
  }
  process.exit(code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
