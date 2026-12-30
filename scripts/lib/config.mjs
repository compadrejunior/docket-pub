/**
 * Single reader for `docket.config.json`.
 *
 * Before this existed, configuration lived as constants duplicated between
 * generate-dashboard.mjs and check-docs.mjs, with a comment asking whoever edited one to
 * remember the other. That is now one file read by both, so the two cannot drift.
 *
 * A missing config file is not an error: the defaults below ARE the shipped
 * configuration, so the local core runs in a repository that has no config at all.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DEFAULT_TYPES } from './item-types.mjs';
import { defaultBranch } from './remote.mjs';

export const ROUTES = ['connector', 'mcp-token', 'api'];

const DEFAULTS = {
  version: 1,
  product: { name: 'Docket', titleScrubRegex: null },
  paths: { docs: 'docs', stories: 'docs/stories', project: 'docs/project' },
  jira: {
    enabled: false,
    routes: [...ROUTES],
    site: '',
    projectKey: '',
    customFields: { storyPoints: 'Story Points', mvp: 'MVP', ready: 'Ready' },
    // The Jira issue type each Docket item type is created as. A name the project does not have falls
    // back to the Story type with a warning, so a project without Bug or Task still syncs.
    issueTypes: { story: 'Story', bug: 'Bug', task: 'Task' },
  },
  confluence: {
    enabled: false,
    routes: [...ROUTES],
    site: '',
    spaceKey: '',
    rootPageId: null,
    include: ['docs/**/*.md'],
    exclude: ['docs/project/metrics/**', 'docs/project/vendor/**'],
  },
  // An empty baseBranch means "the remote's default branch", resolved on first use (see loadConfig).
  repository: { provider: 'auto', baseBranch: '', routes: [...ROUTES] },
  // Work item types and id prefixes. Epics are not items: they are files in docs/epics with no status folder.
  items: { types: DEFAULT_TYPES },
  // Which git actions Claude takes without asking. See AUTONOMY_LEVELS.
  agent: { autonomy: 'autonomous' },
  // Branches Claude must not edit or commit on. Empty by default, so nothing is blocked
  // until a project opts in. Neither autonomy level changes what a protected branch refuses.
  branching: { protected: [] },
  // Gates are inert until a project declares at least one stack and sets enforce.
  gates: { enforce: false, stacks: [], reviewers: ['code-reviewer', 'plan-conformance-reviewer'] },
  // Dependency security is an opt-in adopter pack; `auto` prefers Dependabot, then falls back.
  security: { dependencies: { provider: 'auto', severity: 'high' } },
};

/** `autonomous`: create the item branch, commit, push it and open the pull request. `ask`: each branch and push needs a yes. Merging is never either. */
export const AUTONOMY_LEVELS = ['autonomous', 'ask'];

export const DEPENDENCY_PROVIDERS = ['auto', 'dependabot', 'custom'];
export const SEVERITIES = ['low', 'medium', 'high', 'critical'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function merge(base, override) {
  const out = { ...base };
  for (const [k, v] of Object.entries(override || {})) {
    if (v === undefined) continue;
    out[k] = isObject(v) && isObject(base[k]) ? merge(base[k], v) : v;
  }
  return out;
}

/** Reject unknown route names early — a typo would otherwise look like "route unavailable". */
function validateRoutes(routes, where, errors) {
  if (!Array.isArray(routes) || !routes.length) {
    errors.push(`${where}.routes must be a non-empty array of ${ROUTES.join(' | ')}`);
    return [...ROUTES];
  }
  const bad = routes.filter((r) => !ROUTES.includes(r));
  if (bad.length) errors.push(`${where}.routes has unknown route(s): ${bad.join(', ')}`);
  return routes.filter((r) => ROUTES.includes(r));
}

function validateItems(cfg, errors) {
  const types = cfg.items.types;
  const prefixes = new Set();
  for (const [name, t] of Object.entries(types)) {
    if (!t || typeof t.prefix !== 'string' || !/^[A-Za-z]+$/.test(t.prefix)) {
      errors.push(`items.types.${name}.prefix must be letters only, for example "US"`);
      continue;
    }
    const p = t.prefix.toUpperCase();
    if (prefixes.has(p)) errors.push(`items.types: prefix "${p}" is used by more than one type`);
    prefixes.add(p);
  }
}

function validateJira(cfg, errors) {
  const types = cfg.jira.issueTypes;
  if (!types || typeof types !== 'object' || Array.isArray(types)) { errors.push('jira.issueTypes must be an object like { "story": "Story", "bug": "Bug", "task": "Task" }'); return; }
  for (const [name, value] of Object.entries(types)) {
    if (typeof value !== 'string' || !value.trim()) errors.push(`jira.issueTypes.${name} must be the name of a Jira issue type`);
  }
}

const isStringArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x !== '');

function validateGates(cfg, errors) {
  const g = cfg.gates;
  if (typeof g.enforce !== 'boolean') errors.push('gates.enforce must be true or false');
  if (!isStringArray(g.reviewers)) errors.push('gates.reviewers must be an array of agent names');
  if (!Array.isArray(g.stacks)) { errors.push('gates.stacks must be an array'); return; }
  const seen = new Set();
  g.stacks.forEach((s, i) => {
    const at = `gates.stacks[${i}]`;
    if (!isObject(s) || typeof s.name !== 'string' || !s.name) { errors.push(`${at}.name is required`); return; }
    if (seen.has(s.name)) errors.push(`${at}: stack name "${s.name}" is declared twice`);
    seen.add(s.name);
    if (!isStringArray(s.paths) || !s.paths.length) errors.push(`${at}.paths must be a non-empty array of globs`);
    for (const key of ['exclude', 'coverageExclude']) {
      if (s[key] !== undefined && !isStringArray(s[key])) errors.push(`${at}.${key} must be an array of globs`);
    }
    if (s.unit !== undefined && (typeof s.unit !== 'string' || !s.unit.trim())) errors.push(`${at}.unit must be a command string`);
    if (s.timeoutSeconds !== undefined && !(typeof s.timeoutSeconds === 'number' && s.timeoutSeconds > 0 && s.timeoutSeconds <= 86400)) errors.push(`${at}.timeoutSeconds must be a number of seconds, up to 86400`);
    if (s.junit !== undefined) {
      if (!(typeof s.junit === 'string' && s.junit) && !(isStringArray(s.junit) && s.junit.length)) errors.push(`${at}.junit must be a report path or glob, or a list of them`);
      else if (!s.unit) errors.push(`${at}: junit is set but unit (the command that writes the report) is not`);
    }
    // A string such as "90" would be compared as text and quietly disable the check, so reject it outright.
    if (s.coverageMin !== undefined && (typeof s.coverageMin !== 'number' || !(s.coverageMin >= 0 && s.coverageMin <= 100))) errors.push(`${at}.coverageMin must be a number from 0 to 100`);
    for (const key of ['lcov', 'lcovPrefix']) {
      if (s[key] !== undefined && typeof s[key] !== 'string') errors.push(`${at}.${key} must be a string path`);
    }
    if (s.coverageMin > 0 && !s.lcov) errors.push(`${at}: coverageMin is set but lcov (the path to the report) is not`);
  });
}

function validateAgent(cfg, errors) {
  if (!AUTONOMY_LEVELS.includes(cfg.agent.autonomy)) errors.push(`agent.autonomy must be ${AUTONOMY_LEVELS.join(' | ')}`);
}

function validateBranching(cfg, errors) {
  if (!isStringArray(cfg.branching.protected)) errors.push('branching.protected must be an array of branch names or globs');
}

/**
 * The shape every later check relies on. A block that is missing or the wrong type would otherwise surface as
 * a TypeError from some distant line, so name it here and stop before anything touches it.
 */
function validateStructure(cfg, errors) {
  const blocks = ['product', 'paths', 'jira', 'confluence', 'repository', 'items', 'agent', 'branching', 'gates', 'security'];
  for (const b of blocks) if (!isObject(cfg[b])) errors.push(`${b} must be an object`);
  if (isObject(cfg.items) && !isObject(cfg.items.types)) errors.push('items.types must be an object');
  if (isObject(cfg.jira) && !isObject(cfg.jira.customFields)) errors.push('jira.customFields must be an object');
  if (isObject(cfg.security) && !isObject(cfg.security.dependencies)) errors.push('security.dependencies must be an object');
  if (isObject(cfg.paths)) {
    for (const k of ['docs', 'stories', 'project']) if (typeof cfg.paths[k] !== 'string' || !cfg.paths[k]) errors.push(`paths.${k} must be a folder path`);
  }
  return errors.length === 0;
}

function validateSecurity(cfg, errors) {
  const d = cfg.security.dependencies;
  if (!DEPENDENCY_PROVIDERS.includes(d.provider)) errors.push(`security.dependencies.provider must be ${DEPENDENCY_PROVIDERS.join(' | ')}`);
  if (!SEVERITIES.includes(d.severity)) errors.push(`security.dependencies.severity must be ${SEVERITIES.join(' | ')}`);
}

export function loadConfig(cwd = process.cwd()) {
  const file = join(cwd, 'docket.config.json');
  let raw = {};
  const errors = [];

  if (existsSync(file)) {
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      throw new Error(`docket.config.json is not valid JSON: ${e.message}`);
    }
  }
  // `null`, a list or a bare string is valid JSON but is not a configuration, and would crash the next line.
  if (!isObject(raw)) throw new Error('docket.config.json must contain a JSON object, for example {}');
  delete raw.$schema;

  const cfg = merge(DEFAULTS, raw);
  // Check the shape first and stop if it is wrong, so no validator below ever meets a null or a wrong type.
  if (!validateStructure(cfg, errors)) throw new Error('docket.config.json:\n  - ' + errors.join('\n  - '));

  cfg.jira.routes = validateRoutes(cfg.jira.routes, 'jira', errors);
  cfg.confluence.routes = validateRoutes(cfg.confluence.routes, 'confluence', errors);
  cfg.repository.routes = validateRoutes(cfg.repository.routes, 'repository', errors);
  validateItems(cfg, errors);
  validateJira(cfg, errors);
  validateGates(cfg, errors);
  validateAgent(cfg, errors);
  validateBranching(cfg, errors);
  validateSecurity(cfg, errors);

  // titleScrubRegex is stored as a string in JSON; compile it once here, and say so plainly if it is not a regex.
  cfg.product.titleScrub = null;
  if (cfg.product.titleScrubRegex) {
    try { cfg.product.titleScrub = new RegExp(cfg.product.titleScrubRegex, 'gi'); }
    catch (e) { errors.push(`product.titleScrubRegex is not a valid regular expression: ${e.message}`); }
  }
  if (errors.length) throw new Error('docket.config.json:\n  - ' + errors.join('\n  - '));

  // Absolute path helpers, so no caller has to re-join docs/... by hand.
  const p = cfg.paths;
  cfg.dirs = {
    root: resolve(cwd),
    docs: resolve(cwd, p.docs),
    stories: resolve(cwd, p.stories),
    project: resolve(cwd, p.project),
    metrics: resolve(cwd, p.project, 'metrics'),
    epics: resolve(cwd, p.docs, 'epics'),
    // Only the migration reads this: the epic table that preceded docs/epics.
    epicsMd: resolve(cwd, p.project, 'epics.md'),
    jiraState: resolve(cwd, p.project, 'jira', 'state.json'),
    confluenceState: resolve(cwd, p.project, 'confluence', 'state.json'),
    plans: resolve(cwd, p.docs, 'plans'),
    decisions: resolve(cwd, p.docs, 'decisions'),
  };

  // An unset baseBranch follows the repository. It is resolved lazily, once, so commands that never
  // need it do not pay for a git call, and an explicit value is always used exactly as written.
  if (!cfg.repository.baseBranch) {
    let resolved;
    Object.defineProperty(cfg.repository, 'baseBranch', {
      enumerable: true,
      configurable: true,
      get: () => (resolved ??= defaultBranch(cwd)),
      set: (v) => { resolved = v; },
    });
  }

  return cfg;
}

/** Confluence usually shares the Jira site, so fall back rather than asking twice. */
export function confluenceSite(cfg, env = {}) {
  return (
    cfg.confluence.site ||
    env.ATLASSIAN_CONFLUENCE_INSTANCE ||
    cfg.jira.site ||
    env.ATLASSIAN_JIRA_INSTANCE ||
    ''
  );
}

export function jiraSite(cfg, env = {}) {
  return cfg.jira.site || env.ATLASSIAN_JIRA_INSTANCE || '';
}
