#!/usr/bin/env node
/**
 * Plan validator — a plan is only useful if a reviewer can check the finished work against it,
 * so the parts a reviewer relies on are required and machine-checked.
 *
 *   node scripts/sdlc/check-plan.mjs                       # every plan under docs/plans
 *   node scripts/sdlc/check-plan.mjs US-003                # one plan, by item id
 *   node scripts/sdlc/check-plan.mjs docs/plans/x_plan.md  # one plan, by path
 *
 * Fails (exit 1) when a plan:
 *   - has no frontmatter, or an `item:` that matches no story, or a bad `weight:`
 *   - names a stack in `stacks:` that docket.config.json does not declare (when it declares any)
 *   - lacks one of the required sections
 *   - has a Scope table missing a stack or a fixed row, with a verdict that is not
 *     "in scope" / "out of scope", or an out-of-scope row with no reason
 *   - disagrees with itself: `stacks:` must be exactly the stacks marked in scope
 *   - lists an Uncovered commitment whose owner is not an existing item id
 *   - lacks a Criteria map row for any of the item's criteria, or names a proof other than test, manual or deferred <ID>
 *   - has no Layer heading under Implementation, or no fenced command under Verification
 *
 * Warns when a commitment is explicitly marked `unowned`: it was promised and nobody holds it.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { splitFrontmatter, getField } from '../lib/frontmatter.mjs';

export const REQUIRED_SECTIONS = ['Scope', 'Uncovered commitments', 'Implementation', 'Do not run', 'Verification criteria'];
export const FIXED_SCOPE_ROWS = ['Docs', 'Tests', 'Contracts'];
export const WEIGHTS = ['light', 'medium', 'heavy'];
export const CRITERIA_SECTION = 'Criteria map';

const PROOF = /^(test|manual|deferred\s+([A-Za-z]+-\d+))$/i;

const asList = (v) => String(v || '').replace(/^\[|\]$/g, '').split(/[;,]/).map((s) => s.trim()).filter(Boolean);

/** Split the body into `## Heading` sections, keeping each section's raw lines. */
function sections(body) {
  const out = new Map();
  let cur = null;
  let inFence = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const h = !inFence && line.match(/^##\s+(.+?)\s*$/);
    if (h) { cur = h[1].trim(); out.set(cur, []); continue; }
    if (cur) out.get(cur).push(line);
  }
  return out;
}

/** Table rows as arrays of trimmed cells; the header and separator rows are dropped. */
function tableRows(lines) {
  const rows = lines.filter((l) => /^\s*\|/.test(l)).map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  return rows.filter((r, i) => i > 0 && !r.every((c) => /^:?-{2,}:?$/.test(c) || c === ''));
}

const criteriaRows = (lines) => tableRows(lines).map(([ac = '', layer = '', proof = '']) => ({ ac, layer, proof }));

/** The plan's choice of proof per criterion number. Rows the validator would reject are left out. */
export function criteriaMap(raw) {
  const parts = splitFrontmatter(raw);
  const out = new Map();
  for (const { ac, proof } of criteriaRows(sections(parts ? parts.body : raw).get(CRITERIA_SECTION) || [])) {
    const n = ac.match(/^AC\s*(\d+)$/i);
    const p = proof.match(PROOF);
    if (n && p) out.set(Number(n[1]), p[2] ? { proof: 'deferred', owner: p[2].toUpperCase() } : { proof: p[1].toLowerCase() });
  }
  return out;
}

/**
 * @param {object} p
 * @param {string} p.raw            the plan file text
 * @param {Set<string>} p.ids       every existing item id
 * @param {string[]} p.declaredStacks  stack names from docket.config.json gates.stacks (may be empty)
 * @param {Map<string,number>} [p.criteriaCounts]  criteria per item id, so the map can be checked for gaps
 * @param {Set<string>} [p.closed]     Done or Archived item ids, whose older plans need no criteria map
 */
export function checkPlan({ raw, ids, declaredStacks = [], criteriaCounts = new Map(), closed = new Set() }) {
  const errors = [];
  const warnings = [];
  const parts = splitFrontmatter(raw);
  if (!parts) return { errors: ['no YAML frontmatter'], warnings };

  const item = getField(raw, 'item');
  const weight = getField(raw, 'weight').toLowerCase();
  const stacks = asList(getField(raw, 'stacks'));

  if (!item) errors.push('frontmatter is missing "item:"');
  else if (!ids.has(item)) errors.push(`item "${item}" matches no story`);
  if (!WEIGHTS.includes(weight)) errors.push(`weight "${weight}" is not one of ${WEIGHTS.join(' / ')}`);
  if (declaredStacks.length) {
    for (const s of stacks) if (!declaredStacks.includes(s)) errors.push(`stack "${s}" is not declared in docket.config.json gates.stacks (${declaredStacks.join(', ')})`);
  }

  const secs = sections(parts.body);
  for (const name of REQUIRED_SECTIONS) {
    if (!secs.has(name)) errors.push(`missing required section "## ${name}"`);
  }

  // ---- Scope ----
  if (secs.has('Scope')) {
    const rows = tableRows(secs.get('Scope'));
    const byArea = new Map(rows.map((r) => [r[0], r]));
    const required = [...new Set([...declaredStacks, ...stacks])].concat(FIXED_SCOPE_ROWS);
    for (const area of required) {
      const row = byArea.get(area);
      if (!row) { errors.push(`Scope table has no row for "${area}"`); continue; }
      const verdict = (row[1] || '').toLowerCase();
      if (verdict !== 'in scope' && verdict !== 'out of scope') {
        errors.push(`Scope row "${area}" must say "in scope" or "out of scope", not "${row[1] ?? ''}"`);
      } else if (verdict === 'out of scope' && !(row[2] || '').trim()) {
        errors.push(`Scope row "${area}" is out of scope but gives no reason`);
      }
    }
    // `stacks:` must be exactly the stack rows marked in scope.
    const stackNames = [...new Set([...declaredStacks, ...stacks])];
    const inScope = stackNames.filter((s) => (byArea.get(s)?.[1] || '').toLowerCase() === 'in scope').sort();
    if (inScope.join() !== [...stacks].sort().join()) {
      errors.push(`stacks: [${stacks.join(', ')}] disagrees with the Scope table, which marks [${inScope.join(', ')}] in scope`);
    }
  }

  // ---- Uncovered commitments ----
  if (secs.has('Uncovered commitments')) {
    const lines = secs.get('Uncovered commitments');
    const text = lines.join(' ').trim();
    const rows = tableRows(lines);
    if (!rows.length && !/\bnone\b/i.test(text)) errors.push('Uncovered commitments must be a table of commitments and owners, or the word "None"');
    for (const [commitment, owner = ''] of rows) {
      if (/^unowned$/i.test(owner)) warnings.push(`commitment "${commitment}" is marked unowned: it was promised and no item holds it`);
      else if (!ids.has(owner)) errors.push(`commitment "${commitment}" names owner "${owner}", which is not an existing item (use an id, or "unowned" to flag it)`);
    }
  }

  // ---- Criteria map ----
  if (!secs.has(CRITERIA_SECTION)) {
    if (!closed.has(item)) errors.push(`missing required section "## ${CRITERIA_SECTION}"`);
  } else {
    const seen = new Set();
    for (const { ac, layer, proof } of criteriaRows(secs.get(CRITERIA_SECTION))) {
      const n = ac.match(/^AC\s*(\d+)$/i);
      if (!n) { errors.push(`Criteria map row "${ac}" must start with AC and a number`); continue; }
      if (seen.has(Number(n[1]))) errors.push(`Criteria map lists AC${n[1]} twice`);
      seen.add(Number(n[1]));
      const p = proof.match(PROOF);
      if (!p) errors.push(`Criteria map AC${n[1]}: proof must be "test", "manual" or "deferred <ID>", not "${proof}"`);
      else if (p[2] && !ids.has(p[2].toUpperCase())) errors.push(`Criteria map AC${n[1]} is deferred to "${p[2]}", which is not an existing item`);
      else if (!p[2] && !layer) errors.push(`Criteria map AC${n[1]} names no layer`);
    }
    if (criteriaCounts.has(item) && !closed.has(item)) {
      const count = criteriaCounts.get(item);
      for (let n = 1; n <= count; n++) if (!seen.has(n)) errors.push(`Criteria map has no row for AC${n}`);
      for (const n of seen) if (n < 1 || n > count) errors.push(`Criteria map lists AC${n}, but ${item} has ${count} criteria`);
    }
  }

  // ---- Implementation / Verification ----
  if (secs.has('Implementation') && !secs.get('Implementation').some((l) => /^###\s+Layer\s+\d+/i.test(l))) {
    errors.push('Implementation needs at least one "### Layer N" heading (vertical slices that each build, test and commit alone)');
  }
  if (secs.has('Verification criteria') && !/```/.test(secs.get('Verification criteria').join('\n'))) {
    errors.push('Verification criteria needs a fenced code block with the commands to run');
  }

  return { errors, warnings };
}

// ---------------------------------------------------------------------------------------------

async function main() {
  const { loadConfig } = await import('../lib/config.mjs');
  const { loadStories } = await import('../pm/generate-dashboard.mjs');
  const cfg = loadConfig(process.cwd());
  const stories = loadStories();
  const ids = new Set(stories.map((s) => s.id));
  const closed = new Set(stories.filter((s) => s.status === 'done' || s.status === 'archived').map((s) => s.id));
  const { listCriteria } = await import('./item-readiness.mjs');
  const criteriaCounts = new Map(stories.map((s) => [s.id, listCriteria(readFileSync(join(cfg.dirs.stories, ...s.file.split('/')), 'utf8')).length]));
  const declaredStacks = cfg.gates.stacks.map((s) => s.name);

  const arg = process.argv[2];
  let files;
  if (arg && existsSync(arg)) files = [arg];
  else if (!existsSync(cfg.dirs.plans)) files = [];
  else {
    files = readdirSync(cfg.dirs.plans).filter((f) => /_plan\.md$/i.test(f)).map((f) => join(cfg.dirs.plans, f));
    if (arg) files = files.filter((f) => basename(f).toLowerCase().startsWith(arg.toLowerCase() + '_'));
    if (arg && !files.length) { console.error(`error: no plan found for "${arg}"`); process.exit(1); }
  }

  let failed = 0;
  for (const f of files) {
    const { errors, warnings } = checkPlan({ raw: readFileSync(f, 'utf8'), ids, declaredStacks, criteriaCounts, closed });
    for (const w of warnings) console.warn(`warn  ${basename(f)}: ${w}`);
    for (const e of errors) console.error(`ERROR ${basename(f)}: ${e}`);
    if (errors.length) failed++;
  }
  if (failed) { console.error(`\ncheck-plan FAILED — ${failed} of ${files.length} plan(s) invalid.`); process.exit(1); }
  console.log(`check-plan passed — ${files.length} plan(s).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
