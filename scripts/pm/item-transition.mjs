#!/usr/bin/env node
/**
 * The only writer of an item's folder, stage and lifecycle dates.
 *
 * A transition is three edits that must happen together: move the file, stamp the frontmatter,
 * record the change in the body's Status History. Doing one without the others is what makes a
 * backlog drift, so this script does all three and then regenerates the derived views. The
 * story-start and story-done skills are thin wrappers over it, and jira-apply uses the same
 * planner when Jira is ahead, so there is one set of rules.
 *
 * The normal order is: TODO, reviewed, planned, then DOING building, code-complete, then DONE (see
 * scripts/lib/lifecycle.mjs). An item travels to DONE inside the pull request that delivers it.
 *
 *   node scripts/pm/item-transition.mjs US-003 --stage reviewed
 *   node scripts/pm/item-transition.mjs US-003 --stage planned          needs a valid plan file
 *   node scripts/pm/item-transition.mjs US-003 --to doing               starts the build; stage building
 *   node scripts/pm/item-transition.mjs US-003 --stage code-complete    needs every criterion ticked
 *   node scripts/pm/item-transition.mjs US-003 --to done
 *   node scripts/pm/item-transition.mjs US-004 --to archived --reason "Superseded by US-009"
 *   node scripts/pm/item-transition.mjs US-005 --to done --skip "one-line docs fix, no plan needed"
 *   node scripts/pm/item-transition.mjs US-001 --to doing --reopen      a correction found after DONE
 *
 * Flags:
 *   --to <todo|doing|done|archived>   target folder (default: stay where it is)
 *   --stage <name>                    set the stage; allowed values depend on the target folder
 *   --clear-stage                     remove the stage
 *   --skip <reason>                   skip lifecycle steps or their checks; the reason is recorded
 *   --reopen                          move backward or out of DONE / ARCHIVED (keeps started, clears completed)
 *   --reason <text>                   required when archiving; recorded in the Status History
 *   --note <text>                     optional note for the Status History row
 *   --date <YYYY-MM-DD>               override today's date (for tests and honest backfills)
 *   --started <YYYY-MM-DD>            with --to done: supply a start date for an item that never had one
 *   --approx                          record the dates as reconstructed, so they never feed the calibration
 *   --allow-blocked                   start an item whose dependencies are not Done
 *   --no-regenerate                   skip the dashboard regeneration
 *   --dry-run                         print what would change and write nothing
 *   --commit                          commit the item, its plan and the regenerated views, or restore them all on
 *                                     failure; refused on the base or a protected branch
 *
 * Exit codes: 0 done, 1 bad input or refused transition, 2 blocked by dependencies.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadStories, computeReady, FOLDER_STATUS } from './generate-dashboard.mjs';
import { loadConfig } from '../lib/config.mjs';
import { planTransition, writeTransition } from '../lib/transition.mjs';
import { commitRefusal, otherAuthoredChanges, planFiles, snapshotFiles } from '../lib/commit-transition.mjs';
import { getField } from '../lib/frontmatter.mjs';
import { checkPlan } from '../sdlc/check-plan.mjs';
import { checkReadiness, listCriteria } from '../sdlc/item-readiness.mjs';
import { currentBranch, itemIdFromBranch, itemIdFromPlanFile, normalizeId } from '../sdlc/gate-lib.mjs';

const STATUS_FOLDER = Object.fromEntries(Object.entries(FOLDER_STATUS).map(([folder, status]) => [status, folder]));

const localToday = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** A real calendar date in YYYY-MM-DD form: `2026-13-45` matches the shape but is not a date. */
export function isRealDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const VALUE_FLAGS = new Set(['--to', '--stage', '--reason', '--note', '--date', '--started', '--skip']);

export function parseArgs(argv) {
  const out = { id: null, to: null, stage: null, clearStage: false, reason: '', note: '', date: null, started: null, skip: '', approx: false, reopen: false, allowBlocked: false, regenerate: true, dryRun: false, commit: false };
  const rest = [...argv];
  const keys = { '--to': 'to', '--stage': 'stage', '--reason': 'reason', '--note': 'note', '--date': 'date', '--started': 'started', '--skip': 'skip' };
  while (rest.length) {
    const a = rest.shift();
    if (VALUE_FLAGS.has(a)) {
      // A flag that swallows the next flag (`--reason --note x`) is always a mistake.
      if (!rest.length || rest[0] === '' || String(rest[0]).startsWith('--')) {
        throw new Error(a === '--stage' ? '--stage needs a value (use --clear-stage to remove a stage)' : `${a} needs a value`);
      }
      out[keys[a]] = rest.shift();
    }
    else if (a === '--clear-stage') out.clearStage = true;
    else if (a === '--approx') out.approx = true;
    else if (a === '--reopen') out.reopen = true;
    else if (a === '--allow-blocked') out.allowBlocked = true;
    else if (a === '--no-regenerate') out.regenerate = false;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--commit') out.commit = true;
    else if (a.startsWith('--')) throw new Error(`unknown flag ${a}`);
    else if (!out.id) out.id = a;
    else throw new Error(`unexpected argument "${a}"`);
  }
  if (out.stage && out.clearStage) throw new Error('--stage and --clear-stage cannot be used together');
  return out;
}

/**
 * Checks that depend on other files, run before a stage is recorded. They are not part of the
 * pure planner because they read the plan and the item. Returns the problems found.
 */
export function stagePreconditions({ targetStage, itemId, raw, cfg, ids, readdir = readdirSync, fileExists = existsSync, readFile = readFileSync }) {
  const problems = [];
  if (targetStage === 'planned') {
    const wanted = normalizeId(itemId);
    const dir = cfg.dirs.plans;
    const files = fileExists(dir) ? readdir(dir).filter((f) => /_plan\.md$/i.test(f) && itemIdFromPlanFile(f) === wanted) : [];
    if (!files.length) problems.push(`no plan found: write docs/plans/${itemId}_<slug>_plan.md from the plan template first`);
    for (const f of files) {
      // An item with no criteria at all is for item-readiness to report, not for every row of the map.
      const count = listCriteria(raw).length;
      const criteriaCounts = new Map(count ? [[itemId, count]] : []);
      const { errors } = checkPlan({ raw: readFile(join(dir, f), 'utf8'), ids, declaredStacks: cfg.gates.stacks.map((s) => s.name), criteriaCounts });
      for (const e of errors) problems.push(`${f}: ${e}`);
    }
  }
  if (targetStage === 'code-complete') {
    for (const e of checkReadiness(raw, { complete: true }).errors) problems.push(`acceptance criteria: ${e}`);
  }
  return problems;
}

function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`error: ${e.message}`); process.exit(1); }
  if (!args.id) {
    console.error('usage: node scripts/pm/item-transition.mjs <ID> [--to todo|doing|done|archived] [--stage <name>] [--skip <reason>] [--reopen] [--reason <text>] [--note <text>]');
    process.exit(1);
  }

  const cfg = loadConfig(process.cwd());
  const stories = loadStories();
  const matches = stories.filter((s) => s.id.toLowerCase() === args.id.toLowerCase());
  if (!matches.length) { console.error(`error: no item with id ${args.id}`); process.exit(1); }
  if (matches.length > 1) { console.error(`error: ${args.id} has ${matches.length} files (${matches.map((m) => m.file).join(', ')}); resolve that before transitioning`); process.exit(1); }
  const item = matches[0];
  const date = args.date || localToday();
  if (!isRealDate(date)) { console.error('error: --date must be a real date in YYYY-MM-DD form'); process.exit(1); }
  if (args.started && !isRealDate(args.started)) { console.error('error: --started must be a real date in YYYY-MM-DD form'); process.exit(1); }
  if (args.started && args.to !== 'done') { console.error('error: --started only applies with --to done'); process.exit(1); }

  if (args.to === 'doing' && item.status === 'todo' && !args.allowBlocked) {
    const ready = computeReady(stories).get(item.id);
    if (!ready) {
      const status = new Map(stories.map((s) => [s.id.toLowerCase(), s.status]));
      const blockers = item.depends_on.filter((d) => status.get(d.toLowerCase()) !== 'done');
      console.error(`blocked: ${item.id} depends on ${blockers.join(', ')} which ${blockers.length === 1 ? 'is' : 'are'} not Done. Pass --allow-blocked to start anyway.`);
      process.exit(2);
    }
  }

  const [folder, name] = item.file.split('/');
  const from = join(cfg.dirs.stories, folder, name);
  const raw = readFileSync(from, 'utf8');

  // Plan first: it decides the target stage and whether the step is allowed at all.
  let plan;
  const request = { raw, fromStatus: item.status, to: args.to, stage: args.stage, clearStage: args.clearStage, reason: args.reason, note: args.note, date, started: args.started, approx: args.approx, skip: args.skip, reopen: args.reopen };
  try { plan = planTransition(request); } catch (e) { console.error(`error: ${e.message}`); process.exit(1); }

  // Checks that need other files. A recorded --skip is the only way past them.
  const problems = stagePreconditions({ targetStage: plan.targetStage, itemId: item.id, raw, cfg, ids: new Set(stories.map((s) => s.id)) });
  if (problems.length && plan.targetStage !== getField(raw, 'stage')) {
    if (!args.skip) {
      console.error(`error: ${item.id} cannot be recorded as "${plan.targetStage}" yet:\n  - ${problems.join('\n  - ')}\nFix that, or pass --skip "<reason>" to record the shortcut.`);
      process.exit(1);
    }
    try { plan = planTransition({ ...request, note: [args.note, `Skipped checks: ${args.skip}`].filter(Boolean).join('. ') }); } catch (e) { console.error(`error: ${e.message}`); process.exit(1); }
  }

  if (plan.target === 'doing' && item.status !== 'doing') {
    const id = itemIdFromBranch(currentBranch(cfg.dirs.root), Object.values(cfg.items.types).map((t) => t.prefix));
    if (!id || normalizeId(id) !== normalizeId(item.id)) plan.warnings.push(`the current branch name does not contain ${item.id}, so plan conformance cannot be checked for this branch; name the branch after the item`);
  }

  const destFolder = STATUS_FOLDER[plan.target];
  const dest = join(cfg.dirs.stories, destFolder, name);
  console.log(`${item.id}: ${folder} → ${destFolder}${plan.targetStage ? ` [stage: ${plan.targetStage}]` : ''}${plan.kind === 'skip' ? '  (skipped steps recorded)' : ''}${plan.kind === 'reopen' ? '  (reopened)' : ''}`);
  for (const w of plan.warnings) console.warn(`warn: ${w}`);
  if (args.dryRun) { console.log('dry run: nothing written'); return; }

  let saved = null;
  if (args.commit) {
    const plans = planFiles(cfg, item.id);
    const refusal = commitRefusal(cfg);
    if (refusal) { console.error(`error: ${refusal}, so --commit is refused and nothing was written`); process.exit(1); }
    const others = otherAuthoredChanges(cfg, [from, dest]);
    if (others.length) { console.error(`error: --commit is refused while other items or the epic list have uncommitted changes, because the regenerated views would include them:\n  - ${others.join('\n  - ')}`); process.exit(1); }
    saved = snapshotFiles(cfg, [from, dest, ...plans]);
  }
  const undo = () => { if (saved) { saved.restore(); console.error('the files were put back as they were'); } };

  try { writeTransition({ cwd: cfg.dirs.root, from, dest, text: plan.text, moved: plan.moved }); }
  catch (e) { console.error(`error: ${e.message}`); undo(); process.exit(1); }

  if (args.regenerate) {
    const gen = join(dirname(fileURLToPath(import.meta.url)), 'generate-dashboard.mjs');
    const r = spawnSync(process.execPath, [gen], { cwd: cfg.dirs.root, stdio: 'inherit' });
    if (r.status !== 0) { console.error(saved ? 'error: regeneration failed' : 'error: the file was moved but regeneration failed; run generate-dashboard.mjs'); undo(); process.exit(1); }
  }
  if (saved) {
    const label = (plan.targetStage || plan.target).replace('-', ' ');
    try { saved.commit(`docs(${item.id.toLowerCase()}): ${label}`); }
    catch (e) { console.error(`error: ${e.message}`); undo(); process.exit(1); }
    console.log(`committed: docs(${item.id.toLowerCase()}): ${label}`);
  }
  console.log('next: node scripts/pm/sync-all.mjs   (validates and syncs the enabled integrations)');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
