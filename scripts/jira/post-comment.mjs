#!/usr/bin/env node
/**
 * Post a Markdown comment to a Jira issue through the REST API.
 *
 * Separate from the sync on purpose: the sync is idempotent and derives everything from
 * the repository, whereas a comment is a one-off human statement that must never be
 * re-sent automatically. Nothing here reads or writes sync state.
 *
 * Usage: node scripts/jira/post-comment.mjs <ISSUE-KEY|STORY-ID> <path-to-markdown> [--dry-run]
 *
 * A story id (US-003) is resolved to its issue key through docs/project/jira/state.json,
 * so callers do not have to know the Jira key.
 */
import { readFileSync, existsSync } from 'node:fs';
import { loadConfig, jiraSite } from '../lib/config.mjs';
import { loadEnv } from '../lib/env.mjs';
import { createJiraClient } from '../lib/atlassian.mjs';
import { markdownToAdf, resolveGitRemoteUrl, resolveGitRef } from '../lib/markdown-to-adf.mjs';
import { loadState } from '../pm/jira-plan.mjs';

const CWD = process.cwd();
const DRY_RUN = process.argv.includes('--dry-run');
const [target, mdPath] = process.argv.slice(2).filter((a) => !a.startsWith('--'));

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

async function main() {
  if (!target || !mdPath) {
    fail('usage: node scripts/jira/post-comment.mjs <ISSUE-KEY|STORY-ID> <path-to-markdown> [--dry-run]');
  }
  if (!existsSync(mdPath)) fail(`file not found: ${mdPath}`);

  const cfg = loadConfig(CWD);
  const env = loadEnv(CWD);
  const site = jiraSite(cfg, env);

  let issueKey = target;
  if (/^[A-Za-z]+-\d+$/.test(target) && !target.startsWith(cfg.jira.projectKey + '-')) {
    const mapped = loadState(cfg).stories[target];
    if (mapped) issueKey = mapped;
  }

  const body = markdownToAdf(readFileSync(mdPath, 'utf8'), {
    basePath: mdPath,
    repoRoot: CWD,
    remoteUrl: resolveGitRemoteUrl(CWD),
    ref: resolveGitRef(CWD),
  });

  // The dry run only renders, so it deliberately runs before the credential check —
  // inspecting the converted document is exactly what you want to do before you have
  // credentials, not after.
  if (DRY_RUN) {
    console.log(`(dry run) would comment on ${issueKey}:`);
    console.log(JSON.stringify(body, null, 2));
    return;
  }

  // Unlike the sync, this is an explicit user action, so a missing prerequisite is a real
  // error rather than something to warn about and skip.
  if (!site) fail('no Jira site configured (jira.site or ATLASSIAN_JIRA_INSTANCE)');
  const missing = ['ATLASSIAN_USER_NAME', 'ATLASSIAN_API_TOKEN'].filter((k) => !env[k]);
  if (missing.length) fail(`missing .env variable(s): ${missing.join(', ')}`);

  const request = createJiraClient({ site, email: env.ATLASSIAN_USER_NAME, token: env.ATLASSIAN_API_TOKEN });
  const res = await request('POST', `/issue/${issueKey}/comment`, { body });
  console.log(`✓ comment posted to ${issueKey}: id ${res.id}`);
  console.log(`  https://${site}/browse/${issueKey}?focusedCommentId=${res.id}`);
}

main().catch((e) => fail(e.message));
