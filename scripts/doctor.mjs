#!/usr/bin/env node
/**
 * Docket doctor — probe every integration route and report what actually works.
 *
 * Trying a route should not require running a sync, and a failing sync should not
 * require guessing why. This prints one line per route per integration, distinguishing
 * "the credential expired" from "the site was never granted" from "nothing is
 * configured" — three failures that otherwise look identical from the outside.
 *
 * Read-only. Nothing is created, updated or transitioned in Jira or Confluence.
 *
 * Usage: node scripts/doctor.mjs [--json]
 */
import { loadConfig, confluenceSite, jiraSite } from './lib/config.mjs';
import { loadEnv } from './lib/env.mjs';
import { probeJira, probeConfluence, probeMcpToken, probeConnector, pickRoute, formatProbe, ROUTE_LABELS } from './lib/routes.mjs';
import { describeRemote, ghAvailable, compareUrl } from './lib/remote.mjs';
import { createBitbucketClient } from './lib/atlassian.mjs';
import { adoptionReport } from './lib/adoption.mjs';

const JSON_OUT = process.argv.includes('--json');
const CWD = process.cwd();

async function probeRepository(cfg, env) {
  const remote = describeRemote(CWD, cfg.repository.provider);

  // Route meaning depends on the host, so the labels do too. GitHub is not an Atlassian
  // product at all, which makes both MCP routes inapplicable rather than merely
  // unavailable — and makes "Atlassian API" the wrong name for what is really the gh CLI.
  if (remote.provider === 'github') {
    return {
      remote,
      labels: { connector: 'Rovo connector', 'mcp-token': 'Atlassian MCP Server', api: 'GitHub CLI (gh)' },
      probes: {
        connector: { state: 'unavailable', detail: 'not applicable — GitHub is not an Atlassian product' },
        'mcp-token': { state: 'unavailable', detail: 'not applicable — GitHub is not an Atlassian product' },
        api: ghAvailable(CWD)
          ? { state: 'ok', detail: 'installed and authenticated' }
          : { state: 'unavailable', detail: 'missing or not authenticated — run: gh auth login' },
      },
    };
  }

  if (remote.provider === 'bitbucket') {
    const accessToken = env.BITBUCKET_ACCESS_TOKEN;
    const hasAtlassian = env.ATLASSIAN_USER_NAME && env.ATLASSIAN_API_TOKEN;
    let api;
    if (!accessToken && !hasAtlassian) {
      api = { state: 'unavailable', detail: 'set BITBUCKET_ACCESS_TOKEN, or ATLASSIAN_USER_NAME and ATLASSIAN_API_TOKEN, in .env' };
    } else {
      // Actually call, rather than concluding "credentials present" from non-empty
      // variables. An Atlassian token carries per-product scopes, so one that works
      // perfectly for Jira can still be refused by Bitbucket — and reporting it as OK
      // would push the real error all the way to the first pull request attempt.
      const workspace = env.BITBUCKET_WORKSPACE || remote.owner;
      const via = accessToken ? 'Bitbucket access token' : 'Atlassian API token';
      try {
        const request = createBitbucketClient({
          accessToken,
          email: env.ATLASSIAN_USER_NAME,
          token: env.ATLASSIAN_API_TOKEN,
        });
        await request('GET', `/repositories/${workspace}/${remote.repo}`);
        api = { state: 'ok', detail: `authenticated against ${workspace}/${remote.repo} via ${via}` };
      } catch (e) {
        const body = String(e.body || '');
        api = /no Bitbucket scopes/i.test(body)
          ? { state: 'unavailable', detail: 'the Atlassian API token has no Bitbucket scopes, and scopes are fixed at creation — recreate it, or set BITBUCKET_ACCESS_TOKEN instead' }
          : { state: 'unavailable', detail: e.status ? `Bitbucket refused the ${via} (HTTP ${e.status})` : e.message };
      }
    }
    return {
      remote,
      labels: { connector: 'Rovo connector', 'mcp-token': 'Atlassian MCP Server', api: 'Bitbucket REST API' },
      probes: {
        // Bitbucket Cloud is reachable through the Rovo MCP Server only under API-token
        // auth, so the OAuth connector route can never serve it. Say that plainly rather
        // than letting the walk fail it for an unrelated-looking reason.
        connector: { state: 'unavailable', detail: 'the OAuth connector exposes no Bitbucket tools — use the token route' },
        'mcp-token': probeMcpToken(CWD),
        api,
      },
    };
  }

  const detail = remote.configured
    ? `unsupported host ${remote.host} — open pull requests manually`
    : 'no origin remote configured';
  return {
    remote,
    labels: ROUTE_LABELS,
    probes: {
      connector: { state: 'unavailable', detail },
      'mcp-token': { state: 'unavailable', detail },
      api: { state: 'unavailable', detail },
    },
  };
}

async function main() {
  let cfg;
  try {
    cfg = loadConfig(CWD);
  } catch (e) {
    console.error(`✗ ${e.message}`);
    process.exit(1);
  }
  const env = loadEnv(CWD);

  const report = { product: cfg.product.name, integrations: {} };
  const out = [];

  out.push(`Docket doctor — ${cfg.product.name}`, '');

  if (cfg.jira.enabled) {
    const probes = await probeJira(cfg, env, CWD);
    report.integrations.jira = { enabled: true, site: jiraSite(cfg, env), projectKey: cfg.jira.projectKey, routes: probes, chosen: pickRoute(cfg.jira.routes, probes) };
    out.push(formatProbe(`Jira (${jiraSite(cfg, env) || 'no site configured'})`, cfg.jira.routes, probes), '');
  } else {
    report.integrations.jira = { enabled: false };
    out.push('Jira: disabled in docket.config.json', '');
  }

  if (cfg.confluence.enabled) {
    const probes = await probeConfluence(cfg, env, CWD);
    report.integrations.confluence = { enabled: true, site: confluenceSite(cfg, env), spaceKey: cfg.confluence.spaceKey, routes: probes, chosen: pickRoute(cfg.confluence.routes, probes) };
    out.push(formatProbe(`Confluence (${confluenceSite(cfg, env) || 'no site configured'})`, cfg.confluence.routes, probes), '');
  } else {
    report.integrations.confluence = { enabled: false };
    out.push('Confluence: disabled in docket.config.json', '');
  }

  const { remote, probes: repoProbes, labels } = await probeRepository(cfg, env);
  report.integrations.repository = { remote, routes: repoProbes, chosen: pickRoute(cfg.repository.routes, repoProbes) };
  out.push(formatProbe(`Repository (${remote.configured ? `${remote.provider}: ${remote.owner}/${remote.repo}` : 'no origin remote'})`, cfg.repository.routes, repoProbes, labels));
  if (remote.configured) {
    out.push(`  branch: ${remote.branch} → base: ${cfg.repository.baseBranch}`);
    const url = compareUrl(remote, cfg.repository.baseBranch, remote.branch);
    if (url) out.push(`  manual fallback: ${url}`);
  }
  out.push('');

  // Only an adopted copy has a manifest, so the template repository itself has nothing to report here.
  const adoption = adoptionReport(CWD);
  report.template = adoption;
  if (adoption) {
    out.push(`Template: Docket ${adoption.version}`);
    for (const [label, list] of [['changed here', adoption.changed], ['missing', adoption.missing], ['waiting to be merged', adoption.pending], ['placeholder', adoption.placeholders]]) {
      for (const entry of list) out.push(`  ${label}: ${entry}`);
    }
    out.push('');
  }

  if (JSON_OUT) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  out.push(
    'Legend: ✓ reachable · ? only the agent session can confirm · – optional, not set up · ✗ configured but failing',
    'A route marked ? is still attempted. A route marked – is not a problem: it just is not in use.',
  );
  console.log(out.join('\n'));
}

main().catch((e) => {
  // The doctor diagnosing a problem is not itself a failure, but an unexpected crash is.
  console.error(`doctor: unexpected error — ${e.message}`);
  process.exit(1);
});
