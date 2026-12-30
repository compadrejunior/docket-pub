#!/usr/bin/env node
/**
 * Open a pull request on whichever provider hosts `origin`.
 *
 * GitHub goes through the `gh` CLI, which is already authenticated and handles the API
 * details. Bitbucket goes through its REST API, authenticated with the same Atlassian
 * account email and API token the Jira and Confluence syncs use — so enabling Bitbucket
 * introduces no second secret.
 *
 * When neither path is usable this prints the provider's comparison URL and exits 0. That
 * is a partial success, not a failure: the user can still open the pull request in one
 * click, and failing the run would help nobody.
 *
 * This script never pushes and never creates a branch. Whoever calls it does that, under the
 * rules of `agent.autonomy`. The branch must already be pushed.
 *
 * It checks the gates itself before opening anything. The ship-gate hook can only see a command typed
 * in a shell, and this script runs `gh` from inside Node, where no hook can see it. With
 * `gates.enforce: true` an unmet gate stops the pull request; otherwise it only warns.
 *
 * Usage:
 *   node scripts/repo/open-pr.mjs --title "..." --body-file <path> [--base <branch>] [--head <branch>] [--dry-run]
 *   (--base defaults to the integration branch of the head item's epic when it has one, else to
 *   repository.baseBranch, or the remote's default branch when that is unset)
 */
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { loadEnv } from '../lib/env.mjs';
import { describeRemote, compareUrl, ghAvailable } from '../lib/remote.mjs';
import { createBitbucketClient } from '../lib/atlassian.mjs';
import { runVerify } from '../sdlc/gate.mjs';
import { branchTarget } from '../lib/integration-branch.mjs';

const CWD = process.cwd();

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const DRY_RUN = process.argv.includes('--dry-run');

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

async function main() {
  const cfg = loadConfig(CWD);
  const env = loadEnv(CWD);
  const remote = describeRemote(CWD, cfg.repository.provider);

  if (!remote.configured) fail('no `origin` remote — nothing to open a pull request against');

  const head = arg('head', remote.branch);
  const target = branchTarget(cfg, head);
  const base = arg('base', target.base);
  const title = arg('title');
  const bodyFile = arg('body-file');

  if (!title) fail('--title is required');
  if (head === base) fail(`--head and --base are both "${base}" — nothing to compare`);

  if (target.role === 'item' && base !== target.base) fail(`${head} belongs to ${target.epic.id}, which merges through "${target.base}", not "${base}"`);
  if (target.role === 'integration') {
    if (head !== remote.branch) fail(`check out "${head}" first, so its items can be read`);
    const { loadStories } = await import('../pm/generate-dashboard.mjs');
    const open = loadStories().filter((s) => s.parent === target.epic.id && (s.status === 'todo' || s.status === 'doing')).map((s) => s.id);
    if (open.length) fail(`"${head}" holds ${target.epic.id}, which still has open items: ${open.join(', ')}`);
  }

  let body = '';
  if (bodyFile) {
    if (!existsSync(bodyFile)) fail(`body file not found: ${bodyFile}`);
    body = readFileSync(bodyFile, 'utf8');
  }

  const fallback = compareUrl(remote, base, head);

  if (DRY_RUN) {
    console.log(`(dry run) ${remote.provider}: would open "${title}"  ${head} → ${base}`);
    if (fallback) console.log(`  manual URL: ${fallback}`);
    return;
  }

  // A dry run opens nothing, so it is never gated. Anything that would open a pull request is.
  const gate = runVerify(CWD, cfg);
  for (const w of gate.warnings || []) console.log(`⚠ gates: ${w}`);
  if (!gate.ok) {
    const lines = gate.reasons.map((r) => `  - ${r}`).join('\n');
    if (gate.enforce) fail(`the gates are not satisfied, so no pull request was opened:\n${lines}\nRun node scripts/sdlc/gate.mjs status to see what is missing.`);
    console.log(`⚠ gates are not enforced here (gates.enforce is false), but these requirements are unmet:\n${lines}`);
  }

  if (remote.provider === 'github') {
    if (!ghAvailable(CWD)) {
      console.log('⚠ gh CLI missing or not authenticated — open the pull request manually:');
      console.log(`  ${fallback}`);
      return;
    }
    const out = execFileSync('gh', ['pr', 'create', '--title', title, '--body', body, '--base', base, '--head', head], {
      cwd: CWD,
      encoding: 'utf8',
    });
    console.log(`✓ pull request opened: ${out.trim()}`);
    return;
  }

  if (remote.provider === 'bitbucket') {
    const workspace = env.BITBUCKET_WORKSPACE || remote.owner;
    const accessToken = env.BITBUCKET_ACCESS_TOKEN;
    if (!accessToken && !(env.ATLASSIAN_USER_NAME && env.ATLASSIAN_API_TOKEN)) {
      console.log('⚠ no Bitbucket credential — set BITBUCKET_ACCESS_TOKEN, or ATLASSIAN_USER_NAME and');
      console.log('  ATLASSIAN_API_TOKEN (with Bitbucket scopes). Open the pull request manually:');
      console.log(`  ${fallback}`);
      return;
    }
    const request = createBitbucketClient({
      accessToken,
      email: env.ATLASSIAN_USER_NAME,
      token: env.ATLASSIAN_API_TOKEN,
    });
    const res = await request('POST', `/repositories/${workspace}/${remote.repo}/pullrequests`, {
      title,
      description: body,
      source: { branch: { name: head } },
      destination: { branch: { name: base } },
      close_source_branch: false,
    });
    console.log(`✓ pull request opened: ${res.links?.html?.href || `#${res.id}`}`);
    return;
  }

  console.log(`⚠ ${remote.host} is not a provider this script can drive — open the pull request manually:`);
  if (fallback) console.log(`  ${fallback}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => fail(e.message));
}
