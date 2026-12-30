#!/usr/bin/env node
/**
 * Jira sync — plan computation. Pure: no network, no credentials, no MCP.
 *
 * Reads the same source of truth as the dashboard generator (story frontmatter plus the
 * canonical epic list) together with the persisted sync state, and emits a plan
 * describing exactly what must change in Jira. It never talks to Jira itself.
 *
 * That split is what lets one plan serve three executors. The `jira-sync` skill applies
 * it through MCP tools, either the Rovo connector or the repo-declared Atlassian MCP
 * Server; `jira-apply.mjs` applies the same plan through the REST API. All three write
 * the same state file, so switching routes changes only who does the writing — and the
 * plan itself stays testable with no token and no connector.
 *
 * Usage:
 *   node scripts/pm/jira-plan.mjs           # human-readable summary
 *   node scripts/pm/jira-plan.mjs --json    # machine-readable plan for an executor
 */
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadEpics, loadStories, computeReady, POINTS, PRIORITY_RANK, FOLDER_STATUS } from './generate-dashboard.mjs';
import { loadConfig, jiraSite } from '../lib/config.mjs';
import { loadEnv } from '../lib/env.mjs';
import { stripFrontmatter, stripStatusHistory } from '../lib/markdown-to-adf.mjs';

const CWD = process.cwd();

// Repo priority → Jira priority. `unset` maps to Jira's own create-screen default rather
// than inventing a fifth state that no workflow would recognize.
export const PRIORITY_MAP = { high: 'High', medium: 'Medium', low: 'Low', unset: 'Medium' };

// Folder status → Jira status CATEGORY. Categories are resolved instead of transition
// names because every project renames its workflow steps, but the three categories are
// fixed by Jira itself. Archived collapses onto done: most workflows have no fourth
// terminal state, and inventing one that does not exist fails at transition time.
export const STATUS_CATEGORY_FOR = { todo: 'new', doing: 'indeterminate', done: 'done', archived: 'done' };
export const CATEGORY_RANK = { new: 0, indeterminate: 1, done: 2 };
export const FOLDER_BY_STATUS = Object.fromEntries(
  Object.entries(FOLDER_STATUS).map(([folder, status]) => [status, folder]),
);

// ============================================================================
// state
// ============================================================================

export const EMPTY_STATE = {
  version: 1,
  site: null,
  projectKey: null,
  cloudId: null,
  lastSync: null,
  customFields: {},
  selectOptions: {},
  statusMap: {},
  epics: {},
  stories: {},
  // The Jira issue type each item was created as: { "BUG-001": { name: "Bug", id: "10004" } }. Jira cannot
  // change an issue's type through the edit API, so this is what later updates keep sending.
  types: {},
  hashes: { epics: {}, stories: {} },
  // Fingerprint of each issue's content as Jira held it after the last REST write, to notice edits made there.
  remote: {},
};

export function loadState(cfg) {
  const file = cfg.dirs.jiraState;
  if (!existsSync(file)) return structuredClone(EMPTY_STATE);
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    // A corrupt or partial state must degrade to "resend everything", never to a state
    // that looks complete. Missing hashes make every fingerprint comparison miss, which
    // is exactly the safe direction.
    return { ...structuredClone(EMPTY_STATE), ...raw, hashes: { epics: {}, stories: {}, ...(raw.hashes || {}) } };
  } catch {
    return structuredClone(EMPTY_STATE);
  }
}

// ============================================================================
// fingerprints
// ============================================================================

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

export const fingerprint = (obj) => 'sha256:' + createHash('sha256').update(stableStringify(obj)).digest('hex');

/**
 * A story's fingerprint, including the Jira key of its epic.
 *
 * The epic key belongs in the hash so a story re-sends once its epic finally exists in
 * Jira and the parent link can actually land. But that means the hash computed at plan
 * time is stale the moment the epic pass creates the epics, so the executor recomputes it
 * with the now-known key before persisting. Without that, every first sync would need a
 * second run to settle — which looks like broken idempotency and trains people to ignore
 * the "0 unchanged" signal that is supposed to mean something.
 */
export const storyFingerprint = (fields, epicJiraKey) => fingerprint({ ...fields, epicJiraKey: epicJiraKey || null });

// ============================================================================
// plan
// ============================================================================

function epicFields(name, meta, stories) {
  return { summary: name, description: meta.capability, priority: epicPriority(stories) };
}

function epicPriority(stories) {
  if (!stories.length) return PRIORITY_MAP.unset;
  const best = stories.reduce((a, s) => Math.min(a, PRIORITY_RANK[s.priority] ?? 3), 3);
  return PRIORITY_MAP[Object.keys(PRIORITY_RANK).find((k) => PRIORITY_RANK[k] === best) || 'unset'];
}

/**
 * An epic's status is derived from its stories, never authored: in progress when any
 * story is, done when all are, and to do otherwise. Authoring it separately would give
 * the epic a status that could contradict the stories underneath it.
 */
export function deriveEpicStatus(stories) {
  const active = stories.filter((s) => s.status !== 'archived');
  if (!active.length) return 'todo';
  if (active.some((s) => s.status === 'doing')) return 'doing';
  if (active.every((s) => s.status === 'done')) return 'done';
  return 'todo';
}

function storyDescription(story, cwd) {
  const file = join(cwd, 'docs', 'stories', story.file);
  if (!existsSync(file)) return '';
  // The Status History table is the audit trail and lives in git; Jira gets the story itself.
  return stripStatusHistory(stripFrontmatter(readFileSync(file, 'utf8')));
}

export function buildPlan({ cwd = CWD, cfg, env } = {}) {
  cfg = cfg || loadConfig(cwd);
  env = env || loadEnv(cwd);

  const state = loadState(cfg);
  const epicsMeta = loadEpics();
  const stories = loadStories();
  const ready = computeReady(stories);

  const site = jiraSite(cfg, env);
  const projectKey = cfg.jira.projectKey || env.ATLASSIAN_JIRA_PROJECT_KEY || '';

  // The state is keyed by epic title. Follow the id across a rename, so the renamed epic keeps its Jira issue.
  state.epicIds ||= {};
  for (const [name, { id }] of epicsMeta) {
    const old = state.epicIds[id];
    if (old && old !== name && state.epics[old] && !state.epics[name]) {
      state.epics[name] = state.epics[old];
      delete state.epics[old];
      delete state.hashes.epics[old];
    }
    state.epicIds[id] = name;
  }

  // Stories grouped by epic, so an epic's priority and status can be derived from them.
  const byEpic = new Map([...epicsMeta.keys()].map((e) => [e, []]));
  for (const s of stories) if (byEpic.has(s.epic)) byEpic.get(s.epic).push(s);

  const epicPlan = [];
  for (const [name, meta] of epicsMeta) {
    const owned = byEpic.get(name) || [];
    const fields = epicFields(name, meta, owned);
    const hash = fingerprint(fields);
    const issueKey = state.epics[name] || null;
    const statusKey = deriveEpicStatus(owned);
    const unchanged = issueKey && state.hashes.epics[name] === hash;
    epicPlan.push({
      name,
      issueKey,
      action: !issueKey ? 'create' : unchanged ? 'skip' : 'update',
      fields,
      contentHash: hash,
      statusKey,
      statusCategory: STATUS_CATEGORY_FOR[statusKey],
    });
  }

  const storyPlan = [];
  for (const s of stories) {
    const description = storyDescription(s, cwd);
    const fields = {
      summary: `${s.id} ${s.title}`,
      description,
      priority: PRIORITY_MAP[s.priority] ?? PRIORITY_MAP.unset,
      storyPoints: POINTS[s.size] ?? POINTS.M,
      mvp: s.mvp === 'yes' ? 'Yes' : s.mvp === 'no' ? 'No' : null,
      ready: ready.get(s.id) ? 'Yes' : 'No',
      epic: s.epic,
    };
    // The epic's Jira key is part of the fingerprint on purpose: a story whose epic was
    // only just created in Jira must re-send so its parent link actually lands.
    const hash = storyFingerprint(fields, state.epics[s.epic] || null);
    const issueKey = state.stories[s.id] || null;
    const unchanged = issueKey && state.hashes.stories[s.id] === hash;

    const knownLinks = (state.stories[`${s.id}::links`] || []).slice();
    storyPlan.push({
      id: s.id,
      // Deliberately not part of `fields`: the type is not content, and putting it in the fingerprint
      // would re-send every existing issue once. A type change on an existing issue only warns.
      type: s.type,
      file: s.file,
      issueKey,
      action: !issueKey ? 'create' : unchanged ? 'skip' : 'update',
      fields,
      contentHash: hash,
      statusKey: s.status,
      statusCategory: STATUS_CATEGORY_FOR[s.status],
      folder: FOLDER_BY_STATUS[s.status],
      links: {
        // `depends_on` entry D blocks this story: D is the inward (blocking) issue and
        // this story is the outward (blocked) one.
        add: s.depends_on.filter((d) => !knownLinks.includes(d)),
        known: knownLinks,
      },
    });
  }

  const missing = [];
  if (!site) missing.push('jira.site (or ATLASSIAN_JIRA_INSTANCE)');
  if (!projectKey) missing.push('jira.projectKey (or ATLASSIAN_JIRA_PROJECT_KEY)');

  return {
    enabled: cfg.jira.enabled,
    routes: cfg.jira.routes,
    site,
    projectKey,
    missing,
    // A first run has no field ids and no status map, so the executor must bootstrap
    // before it can write anything meaningful.
    bootstrapRequired: !Object.keys(state.customFields).length || !Object.keys(state.statusMap).length,
    customFieldNames: cfg.jira.customFields,
    issueTypes: cfg.jira.issueTypes,
    state,
    epics: epicPlan,
    stories: storyPlan,
  };
}

// ============================================================================
// CLI
// ============================================================================

function tally(items) {
  return items.reduce((acc, i) => ((acc[i.action] = (acc[i.action] || 0) + 1), acc), {});
}

function main() {
  const asJson = process.argv.includes('--json');
  const cfg = loadConfig(CWD);

  if (!cfg.jira.enabled) {
    const msg = 'Jira sync skipped — jira.enabled is false in docket.config.json';
    if (asJson) console.log(JSON.stringify({ enabled: false, reason: msg }, null, 2));
    else console.log(`⚠ ${msg}`);
    return; // exit 0: a disabled integration is a choice, not a failure
  }

  const plan = buildPlan({ cwd: CWD, cfg });

  if (asJson) {
    console.log(JSON.stringify(plan, null, 2));
    return;
  }

  if (plan.missing.length) {
    console.log(`⚠ Jira sync skipped — not configured: ${plan.missing.join(', ')}`);
    return;
  }

  console.log(`Jira plan for ${plan.projectKey} on ${plan.site}`);
  if (plan.bootstrapRequired) console.log('  bootstrap required — custom fields and status map are not resolved yet');
  console.log(`  epics:   ${plan.epics.length} — ${JSON.stringify(tally(plan.epics))}`);
  console.log(`  items:   ${plan.stories.length} — ${JSON.stringify(tally(plan.stories))}`);
  const byType = plan.stories.reduce((acc, s) => ((acc[s.type] = (acc[s.type] || 0) + 1), acc), {});
  console.log(`  by type: ${Object.entries(byType).map(([t, n]) => `${n} ${t} (as ${plan.issueTypes[t] || plan.issueTypes.story})`).join(', ') || 'none'}`);
  const links = plan.stories.reduce((n, s) => n + s.links.add.length, 0);
  console.log(`  links to add: ${links}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
