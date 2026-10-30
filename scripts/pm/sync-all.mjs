#!/usr/bin/env node
/**
 * One command for "I changed the backlog, make everything agree".
 *
 *   node scripts/pm/sync-all.mjs                  regenerate, validate, then sync what is enabled
 *   node scripts/pm/sync-all.mjs --no-jira        skip Jira
 *   node scripts/pm/sync-all.mjs --no-confluence  skip Confluence
 *   node scripts/pm/sync-all.mjs --headless       there is no agent client (CI, a plain terminal)
 *   node scripts/pm/sync-all.mjs --dry-run        plan and report, apply nothing
 *
 * Order is fixed: generate, validate, Jira, Confluence. The first two are the local core and
 * are the only steps that can fail the run (exit 1). Every integration warns and exits 0 when
 * it is disabled, unconfigured, unreachable or refused, so the core works with all of them off.
 *
 * Route priority is the one in docket.config.json (default: Rovo connector, then the
 * repo-declared Atlassian MCP Server, then the REST API). A script can only run the REST route:
 * the other two execute inside an agent client. So, walking the list in order:
 *   - a client route that could answer is a HAND-OFF. The plan is shown, nothing is applied, and
 *     the line "sync-all: <product> needs the client route" tells the calling skill to run
 *     jira-sync or confluence-sync in the session. Falling past it to REST would silently
 *     override the user's stated preference.
 *   - with --headless there is no client, so the client routes are skipped as unavailable and
 *     the walk lands on the REST route, which this script applies itself.
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { loadEnv } from '../lib/env.mjs';
import { probeJira, probeConfluence, ROUTE_LABELS } from '../lib/routes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, '..');
const CLIENT_ROUTES = new Set(['connector', 'mcp-token']);

/**
 * Walk the preference list and say who should execute the sync.
 * Pure, so the priority rule can be tested without a network or a client.
 *
 * @param {string[]} routes   ordered preference list from the config
 * @param {boolean} headless  true when no agent client exists
 * @param {object} probes     route → { state } from probeJira / probeConfluence
 * @returns {{route: string, executor: 'client'|'script'} | null}
 */
export function chooseRoute({ routes, headless, probes }) {
  for (const route of routes) {
    const state = probes[route]?.state;
    if (CLIENT_ROUTES.has(route)) {
      if (headless) continue; // no client to run it in
      if (state === 'not-configured' || state === 'unavailable') continue;
      return { route, executor: 'client' }; // `unknown` or `ok`: only the session can settle it
    }
    if (state === 'ok') return { route, executor: 'script' };
  }
  return null;
}

const run = (script, args = [], opts = {}) =>
  spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { cwd: process.cwd(), stdio: 'inherit', ...opts });

async function syncProduct({ name, key, enabled, cfg, env, headless, dryRun, probe, planScript, applyScript }) {
  if (!enabled) { console.log(`${name}: disabled, skipped`); return; }
  let probes;
  try { probes = await probe(cfg, env); } catch (e) { console.log(`⚠ ${name}: could not probe routes (${e.message}); skipped`); return; }
  const choice = chooseRoute({ routes: cfg[key].routes, headless, probes });
  if (!choice) { console.log(`⚠ ${name}: no route is available, skipped (run: node scripts/doctor.mjs)`); return; }
  const label = ROUTE_LABELS[choice.route] || choice.route;

  if (choice.executor === 'client') {
    console.log(`${name}: first available route is ${label}, which runs in the agent client. Plan:`);
    run(planScript);
    console.log(`sync-all: ${name.toLowerCase()} needs the client route (${choice.route}): invoke the ${key}-sync skill to apply it`);
    return;
  }
  console.log(`${name}: syncing through ${label}`);
  const r = run(applyScript, dryRun ? ['--dry-run'] : []);
  // The apply scripts never fail the caller; a non-zero code here means the script itself crashed.
  if (r.status !== 0) console.log(`⚠ ${name}: the sync script exited ${r.status}; the local files are unaffected`);
}

async function main() {
  const argv = process.argv.slice(2);
  const flags = new Set(argv);
  const cfg = loadConfig(process.cwd());
  const env = loadEnv(process.cwd());
  const headless = flags.has('--headless') || !!process.env.CI || !!process.env.DOCKET_HEADLESS;
  const dryRun = flags.has('--dry-run');

  // ---- the local core: the only steps allowed to fail the run ----
  for (const script of ['pm/generate-dashboard.mjs', 'pm/check-docs.mjs']) {
    const r = run(script);
    if (r.status !== 0) { console.error(`\nsync-all: ${script} failed, so nothing was synced. Fix the reported problem and run it again.`); process.exit(1); }
  }

  // ---- integrations: always warn and continue ----
  await syncProduct({
    name: 'Jira', key: 'jira', enabled: cfg.jira.enabled && !flags.has('--no-jira'), cfg, env, headless, dryRun,
    probe: (c, e) => probeJira(c, e), planScript: 'pm/jira-plan.mjs', applyScript: 'pm/jira-apply.mjs',
  });
  await syncProduct({
    name: 'Confluence', key: 'confluence', enabled: cfg.confluence.enabled && !flags.has('--no-confluence'), cfg, env, headless, dryRun,
    probe: (c, e) => probeConfluence(c, e), planScript: 'confluence/confluence-plan.mjs', applyScript: 'confluence/confluence-apply.mjs',
  });
  console.log('sync-all: done');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
