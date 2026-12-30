#!/usr/bin/env node
/**
 * Acceptance traceability — which test proves which criterion, and did it pass?
 *
 *   node scripts/sdlc/ac-trace.mjs US-003      print the table for the current content (exit 1 on a gap)
 *
 * A test claims a criterion by naming it, `[US-003 AC2]`, anywhere in its name or class name; AC2 is the second
 * checkbox in the item. The unit gate reads each stack's JUnit reports (`gates.stacks[].junit`) right after its
 * test run and records the claims with the result, keyed by content, so a report left over from another run
 * cannot prove anything. The plan's "Criteria map" says which criteria are proved by hand or deferred.
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { globToRegExp, itemIdFromPlanFile, normalizeId } from './gate-lib.mjs';
import { listCriteria } from './item-readiness.mjs';
import { getField } from '../lib/frontmatter.mjs';
import { criteriaMap } from './check-plan.mjs';

const TAG = /\[\s*([A-Za-z]+-\d+)\s+AC\s*(\d+)\s*\]/gi;
const SKIP_DIRS = new Set(['.git', 'node_modules']);

const unescapeXml = (s) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, e) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[e]));
const attribute = (attrs, name) => {
  const m = attrs.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
  return m ? unescapeXml(m[1] ?? m[2]) : '';
};

/** The criterion claims in a JUnit XML report. @returns {{item: string, ac: number, status: 'passed'|'failed'|'skipped'}[]} */
export function parseJunit(xml) {
  // Comments and CDATA hold captured output, which may quote markup that is not part of the report.
  const text = xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  const out = [];
  for (const m of text.matchAll(/<testcase\b((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/>|>([\s\S]*?)<\/testcase\s*>)/g)) {
    const [, attrs, , body = ''] = m;
    const status = /<(failure|error)\b/.test(body) ? 'failed' : /<skipped\b/.test(body) ? 'skipped' : 'passed';
    const names = `${attribute(attrs, 'classname')} ${attribute(attrs, 'name')}`;
    for (const t of names.matchAll(TAG)) out.push({ item: normalizeId(t[1]), ac: Number(t[2]), status });
  }
  return out;
}

const stamp = (file) => { const s = statSync(file); return `${s.mtimeMs}:${s.ctimeMs}:${s.size}`; };

/**
 * Files under `cwd` matching any of the globs, each with a stamp that changes when the file is written. Comparing
 * the stamps from before and after a run tells which reports that run wrote, without trusting the clock.
 * @returns {Map<string,string>}
 */
export function findReports(cwd, globs) {
  const found = new Set();
  for (const glob of globs) {
    const segments = glob.split('/');
    const firstWild = segments.findIndex((s) => /[*?{]/.test(s));
    const re = globToRegExp(glob);
    const walk = (dir) => {
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = join(dir, e.name);
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(full); }
        else if (re.test(relative(cwd, full).split(sep).join('/'))) found.add(full);
      }
    };
    if (firstWild === -1) { if (existsSync(join(cwd, glob))) found.add(join(cwd, glob)); }
    else walk(join(cwd, ...segments.slice(0, firstWild)));
  }
  return new Map([...found].sort().map((f) => [f, stamp(f)]));
}

export const junitGlobs = (stack) => [stack.junit].flat().filter(Boolean);

/**
 * One row per criterion. A failure anywhere wins over a pass, and a pass over a skip.
 * @param {{n:number,text:string}[]} criteria
 * @param {Map<number,{proof:string, owner?:string}>} proofs   from the plan; a criterion it omits needs a test
 * @param {{item:string,ac:number,status:string}[]} claims
 */
export function traceCriteria({ itemId, criteria, proofs = new Map(), claims }) {
  const mine = claims.filter((c) => c.item === normalizeId(itemId));
  const rows = criteria.map(({ n, text }) => {
    const p = proofs.get(n) || { proof: 'test' };
    const statuses = mine.filter((c) => c.ac === n).map((c) => c.status);
    const tested = ['failed', 'passed', 'skipped'].find((s) => statuses.includes(s)) || 'missing';
    // A tagged test that fails still counts against a criterion the plan meant to prove by hand.
    const result = tested === 'failed' ? 'failed' : p.proof === 'manual' ? 'manual' : p.proof === 'deferred' ? `deferred to ${p.owner}` : tested;
    return { ac: n, text, proof: p.proof, result, ok: !['failed', 'skipped', 'missing'].includes(result) };
  });
  const unknown = [...new Set(mine.filter((c) => c.ac < 1 || c.ac > criteria.length).map((c) => c.ac))];
  return { rows, unknown };
}

export function formatTrace(rows) {
  const cell = (s) => String(s).replace(/\|/g, '\\|');
  return ['| AC | Criterion | Proof | Result |', '|---|---|---|---|', ...rows.map((r) => `| AC${r.ac} | ${cell(r.text)} | ${r.proof} | ${r.result} |`)].join('\n');
}

function firstFile(dir, itemId, pattern) {
  let names;
  try { names = readdirSync(dir); } catch { return null; }
  const name = names.find((f) => pattern.test(f) && itemIdFromPlanFile(f) === normalizeId(itemId));
  return name ? join(dir, name) : null;
}

/** The item's criteria and the plan's proof choices, or null when no item file carries the id. */
export function loadItemCriteria(cfg, itemId) {
  let folders;
  try { folders = readdirSync(cfg.dirs.stories, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { return null; }
  const item = folders.map((f) => firstFile(join(cfg.dirs.stories, f.name), itemId, /\.md$/i)).find(Boolean);
  if (!item) return null;
  const plan = firstFile(cfg.dirs.plans, itemId, /_plan\.md$/i);
  const raw = readFileSync(item, 'utf8');
  // The id as the item writes it, so messages say US-001 even when the branch says us-1.
  return { id: getField(raw, 'id') || itemId, criteria: listCriteria(raw), proofs: plan ? criteriaMap(readFileSync(plan, 'utf8')) : new Map() };
}

async function main() {
  const id = process.argv[2];
  if (!id) { console.error('usage: node scripts/sdlc/ac-trace.mjs <ID>'); process.exit(1); }
  const [{ loadConfig }, { acceptanceTrace }] = await Promise.all([import('../lib/config.mjs'), import('./gate.mjs')]);
  const cfg = loadConfig(process.cwd());
  const trace = acceptanceTrace(process.cwd(), cfg, id);
  if (trace.note) { console.log(`ac-trace: ${trace.note}`); return; }
  console.log(formatTrace(trace.rows));
  for (const w of trace.warnings) console.warn(`warning: ${w}`);
  if (trace.rows.some((r) => !r.ok)) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
