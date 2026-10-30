/**
 * Route resolution — how Docket decides which way to reach Atlassian.
 *
 * There are three routes, and none of them is right for everyone:
 *
 *   connector  The Atlassian connector already authorized in the user's client (Rovo).
 *              Needs nothing in the repository, so it is the fastest path for whoever
 *              already has it working. Costs: MCP tool names carry a per-user connector
 *              UUID, so they must be resolved at runtime and cannot sit in a static
 *              subagent allowlist; and authorization is granted per user AND per site,
 *              so a second site is a second grant.
 *
 *   mcp-token  Atlassian's Rovo MCP Server declared in this repo's .mcp.json and
 *              authenticated with an API token instead of an interactive consent screen.
 *              The server name comes from that file, so tool names are stable across
 *              machines and users — which removes both connector costs. Needs an org
 *              admin to have enabled API-token auth, and exposes a slightly narrower
 *              tool set than OAuth.
 *
 *   api        The REST APIs called straight from these scripts. The only route that
 *              works with no MCP client at all, which makes it the floor: CI, a headless
 *              run, or a plain terminal.
 *
 * Configuration is an ordered preference list per integration, not a single value. The
 * caller walks it and takes the first route that actually answers a probe. A
 * single-element list therefore pins one route, and its unavailability becomes a warning
 * rather than a silent switch to something the user did not ask for.
 *
 * Only the `api` route can be probed from Node. The two MCP routes live inside the agent
 * session, so this module reports what it can determine from configuration alone and
 * marks the rest `unknown` — the skill completes the check by trying to resolve tools.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createJiraClient, createConfluenceClient, AtlassianError } from './atlassian.mjs';
import { confluenceSite, jiraSite } from './config.mjs';

export const ROUTE_LABELS = {
  connector: 'Rovo connector',
  'mcp-token': 'Atlassian MCP Server',
  api: 'Atlassian API',
};

const status = (state, detail) => ({ state, detail });
const OK = (d) => status('ok', d);
const FAIL = (d) => status('unavailable', d);
const UNKNOWN = (d) => status('unknown', d);
// Distinct from `unavailable` on purpose. A route nobody opted into is not broken, and
// flagging it as a failure reads as "something here needs fixing" — which sends people
// off configuring a route they never needed.
const OPTIONAL = (d) => status('not-configured', d);

/**
 * Is the repo-declared MCP server present and is its credential exported?
 *
 * This route is OPTIONAL and, for anyone who added Atlassian through their client's
 * connector settings, redundant — it is the same Atlassian server, reached a different
 * way. It earns its keep only where no client UI exists (headless, CI) or when a team
 * wants the server to come from the repository so tool names match for everyone. So an
 * unset credential is reported as "not set up", not as a failure: nothing is broken, and
 * treating it as broken sends people to configure something they never needed.
 */
export function probeMcpToken(cwd = process.cwd()) {
  const file = join(cwd, '.mcp.json');
  if (!existsSync(file)) return OPTIONAL('.mcp.json not present — this route is not in use');

  let cfg;
  try {
    cfg = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    return FAIL(`.mcp.json is not valid JSON: ${e.message}`);
  }
  const servers = cfg.mcpServers || {};
  const name = Object.keys(servers).find((n) => /atlassian/i.test(n));
  if (!name) return OPTIONAL('.mcp.json declares no Atlassian server — this route is not in use');

  const header = servers[name]?.headers?.Authorization || '';
  const varName = (header.match(/\$\{([A-Z0-9_]+)/) || [])[1];
  if (!varName) return OK(`server "${name}" declared with a literal credential`);
  if (!process.env[varName]) {
    return OPTIONAL(
      `not set up — optional, and only needed for headless/CI runs. To enable: node scripts/mcp-credential.mjs`,
    );
  }

  const shape = inspectBasicCredential(process.env[varName]);
  if (!shape.ok) return FAIL(`${varName} is exported but malformed — ${shape.detail}`);
  return OK(`server "${name}" declared, ${varName} exported for ${shape.user}`);
}

/**
 * Sanity-check a base64 `email:token` credential.
 *
 * Worth doing because the obvious way to build this value is a shell pipeline, and a
 * shell pipeline is exactly where it goes wrong: a format string that the shell did not
 * expand, a trailing newline, or CRLF all produce a value that looks fine, encodes
 * cleanly, and then fails authentication with a bare 401 that says nothing about the
 * cause. Checking the decoded shape turns an afternoon into a sentence.
 */
export function inspectBasicCredential(value) {
  let decoded;
  try {
    decoded = Buffer.from(value, 'base64').toString('utf8');
  } catch {
    return { ok: false, detail: 'it is not valid base64' };
  }

  const colon = decoded.indexOf(':');
  if (colon === -1) return { ok: false, detail: 'it does not decode to "email:token"' };

  const user = decoded.slice(0, colon);
  const token = decoded.slice(colon + 1);

  if (/[\x00-\x1f]/.test(decoded)) return { ok: false, detail: 'it contains a newline or control character' };
  if (user !== user.trim() || /\s/.test(user)) {
    return { ok: false, detail: `the account part is "${user}" — it has stray characters, so the shell command that built it did not expand as intended` };
  }
  if (!user.includes('@')) return { ok: false, detail: `the account part "${user}" is not an email address` };
  if (!token.trim()) return { ok: false, detail: 'the token part is empty' };

  return { ok: true, user, tokenLength: token.length };
}

/** The connector can only be checked from inside the agent session. */
export function probeConnector() {
  return UNKNOWN('resolve the connector tools in-session to confirm the site is granted');
}

async function probeApi({ site, product, env, read }) {
  if (!site) return FAIL('no site configured');
  const missing = ['ATLASSIAN_USER_NAME', 'ATLASSIAN_API_TOKEN'].filter((k) => !env[k]);
  if (missing.length) return FAIL(`missing ${missing.join(' and ')} in .env`);

  const make = product === 'jira' ? createJiraClient : createConfluenceClient;
  try {
    const request = make({ site, email: env.ATLASSIAN_USER_NAME, token: env.ATLASSIAN_API_TOKEN });
    await read(request);
    return OK(`authenticated against ${site}`);
  } catch (e) {
    if (e instanceof AtlassianError) {
      return FAIL(e.status ? `${site} rejected the credentials (HTTP ${e.status})` : e.message);
    }
    return FAIL(e.message);
  }
}

/** Probe every route for Jira. Read-only: nothing is created, updated or transitioned. */
export async function probeJira(cfg, env, cwd = process.cwd()) {
  const site = jiraSite(cfg, env);
  const key = cfg.jira.projectKey || env.ATLASSIAN_JIRA_PROJECT_KEY;
  return {
    connector: probeConnector(),
    'mcp-token': probeMcpToken(cwd),
    api: await probeApi({
      site,
      product: 'jira',
      env,
      read: (request) => (key ? request('GET', `/project/${key}`) : request('GET', '/myself')),
    }),
  };
}

/** Probe every route for Confluence. Read-only. */
export async function probeConfluence(cfg, env, cwd = process.cwd()) {
  const site = confluenceSite(cfg, env);
  const spaceKey = cfg.confluence.spaceKey || env.ATLASSIAN_CONFLUENCE_SPACE_KEY;
  return {
    connector: probeConnector(),
    'mcp-token': probeMcpToken(cwd),
    api: await probeApi({
      site,
      product: 'confluence',
      env,
      read: (request) =>
        request('GET', spaceKey ? `/spaces?keys=${encodeURIComponent(spaceKey)}` : '/spaces?limit=1'),
    }),
  };
}

/**
 * Walk a preference list and return the first route whose probe says `ok`, treating
 * `unknown` as worth attempting since only the session can settle it.
 * Returns null when nothing is usable — callers warn and exit 0.
 */
export function pickRoute(routes, probes) {
  for (const route of routes) {
    const p = probes[route];
    if (p && (p.state === 'ok' || p.state === 'unknown')) return route;
  }
  return null;
}

/**
 * Render one integration's probe results as aligned console lines.
 * `labels` overrides the route display names, which the repository integration needs:
 * on a GitHub remote the `api` route is the `gh` CLI, and calling it "Atlassian API"
 * would be actively wrong.
 */
export function formatProbe(name, routes, probes, labels = ROUTE_LABELS) {
  const mark = { ok: '✓', unknown: '?', unavailable: '✗', 'not-configured': '–' };
  const width = Math.max(...routes.map((r) => (labels[r] || r).length));
  const lines = [`${name}:`];
  for (const route of routes) {
    const p = probes[route] || UNKNOWN('not probed');
    lines.push(`  ${mark[p.state]} ${(labels[route] || route).padEnd(width)}  ${p.detail}`);
  }
  const chosen = pickRoute(routes, probes);
  lines.push(
    chosen
      ? `  → would use: ${labels[chosen] || chosen}`
      : '  → no route available — the sync would warn and skip',
  );
  return lines.join('\n');
}
