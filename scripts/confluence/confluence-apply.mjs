#!/usr/bin/env node
/**
 * Confluence sync — apply a plan through the REST API v2. This is the `api` route.
 *
 * Direction is one-way and explicit: the repository is the source of truth and Confluence
 * receives the changes. Nothing is ever read back into the repo, and nothing in the space
 * is deleted — a space routinely holds pages authored directly in Confluence that this
 * repo has no business removing, and deletion cannot be undone. Pages whose source file
 * disappeared are reported for a human decision instead.
 *
 * Nothing here may fail the caller: disabled, unconfigured, missing or rejected
 * credentials all warn and exit 0.
 *
 * Usage: node scripts/confluence/confluence-apply.mjs [--dry-run] [--force]
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildPlan } from './confluence-plan.mjs';
import { loadConfig } from '../lib/config.mjs';
import { loadEnv } from '../lib/env.mjs';
import { createConfluenceClient, resolveCloudId, AtlassianError } from '../lib/atlassian.mjs';
import { markdownToAdf, resolveGitRemoteUrl, resolveGitRef } from '../lib/markdown-to-adf.mjs';

const CWD = process.cwd();
const DRY_RUN = process.argv.includes('--dry-run');
const FORCE = process.argv.includes('--force');

const warn = (msg) => console.log(`⚠ ${msg}`);
const info = (msg) => console.log(msg);

function saveState(cfg, state) {
  if (DRY_RUN) return;
  const file = cfg.dirs.confluenceState;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...state, lastSync: new Date().toISOString() }, null, 2) + '\n');
}

function adfBody(markdown, sourceFile, title) {
  const adf = markdownToAdf(markdown || `# ${title}\n`, {
    basePath: sourceFile,
    repoRoot: CWD,
    remoteUrl: resolveGitRemoteUrl(CWD),
    ref: resolveGitRef(CWD),
  });
  // v2 wants the document as a STRING under the atlas_doc_format representation, not as
  // a nested object — passing the object silently produces an empty page.
  return { representation: 'atlas_doc_format', value: JSON.stringify(adf) };
}

async function resolveSpaceId(request, spaceKey) {
  const res = await request('GET', `/spaces?keys=${encodeURIComponent(spaceKey)}`);
  const space = res?.results?.[0];
  if (!space) throw new AtlassianError(`space "${spaceKey}" not found or not visible to this account`);
  return space.id;
}

/**
 * Confluence page titles must be unique within a space, which the docs tree does not
 * guarantee — two folders can both hold a `backlog.md`. On a title conflict, qualify the
 * title with its parent path and retry once, rather than failing the whole run over a
 * name collision the author never had to think about.
 */
function qualifiedTitle(node) {
  return node.parentPath ? `${node.title} (${node.parentPath})` : node.title;
}

const isTitleConflict = (e) =>
  e instanceof AtlassianError && /title|already exists/i.test(String(e.body || e.message));

async function run() {
  const cfg = loadConfig(CWD);
  const env = loadEnv(CWD);

  if (!cfg.confluence.enabled) return warn('Confluence sync skipped — confluence.enabled is false in docket.config.json');

  const plan = buildPlan({ cwd: CWD, cfg, env });
  if (plan.missing.length) return warn(`Confluence sync skipped — not configured: ${plan.missing.join(', ')}`);

  const missingCreds = ['ATLASSIAN_USER_NAME', 'ATLASSIAN_API_TOKEN'].filter((k) => !env[k]);
  if (missingCreds.length) return warn(`Confluence sync skipped — missing .env variable(s): ${missingCreds.join(', ')}`);

  const state = plan.state;
  state.site = plan.site;
  state.spaceKey = plan.spaceKey;

  let request, spaceId;
  try {
    request = createConfluenceClient({ site: plan.site, email: env.ATLASSIAN_USER_NAME, token: env.ATLASSIAN_API_TOKEN });
    await resolveCloudId(plan.site);
    spaceId = await resolveSpaceId(request, plan.spaceKey);
  } catch (e) {
    return warn(`Confluence sync skipped — ${e.message}`);
  }

  const counts = { created: 0, updated: 0, skipped: 0, conflicts: 0 };
  const notes = [];

  if (DRY_RUN) info(`(dry run — nothing will be written to ${plan.site})`);

  // Nodes arrive parent-first, so a child always finds its parent's page id already set.
  for (const node of plan.nodes) {
    if (node.action === 'skip' && !FORCE) {
      counts.skipped++;
      continue;
    }

    const parentId = node.parentPath
      ? state.pages[node.parentPath]?.pageId || plan.rootPageId || null
      : plan.rootPageId || null;

    const body = adfBody(node.body, node.sourceFile, node.title);

    if (DRY_RUN) {
      counts[node.action === 'create' ? 'created' : 'updated']++;
      continue;
    }

    try {
      if (node.action === 'create') {
        let created;
        try {
          created = await request('POST', '/pages', {
            spaceId,
            status: 'current',
            title: node.title,
            ...(parentId ? { parentId } : {}),
            body,
          });
        } catch (e) {
          if (!isTitleConflict(e)) throw e;
          const alt = qualifiedTitle(node);
          created = await request('POST', '/pages', {
            spaceId,
            status: 'current',
            title: alt,
            ...(parentId ? { parentId } : {}),
            body,
          });
          notes.push(`"${node.title}" collided with an existing page title — created as "${alt}"`);
          node.title = alt;
        }
        state.pages[node.path] = { pageId: created.id, version: created.version?.number ?? 1, hash: node.hash, title: node.title };
        counts.created++;
      } else {
        // v2 updates are optimistic-locked on the version number, so read the current one
        // rather than trusting the cached value — someone may have edited the page.
        const current = await request('GET', `/pages/${node.pageId}`);
        // A version other than the one Docket wrote means someone edited the page there.
        const known = state.pages[node.path]?.version;
        if (!FORCE && known && current?.version?.number && current.version.number !== known) {
          counts.conflicts++;
          notes.push(`${node.path}: the page "${node.title}" was edited in Confluence since the last sync, so it was not overwritten. Copy what you want to keep into the file, then run confluence-apply.mjs --force`);
          continue;
        }
        const next = (current?.version?.number ?? node.version ?? 1) + 1;
        const updated = await request('PUT', `/pages/${node.pageId}`, {
          id: node.pageId,
          status: 'current',
          title: node.title,
          ...(parentId ? { parentId } : {}),
          body,
          version: { number: next, message: 'Synced from the repository by Docket' },
        });
        state.pages[node.path] = { pageId: node.pageId, version: updated.version?.number ?? next, hash: node.hash, title: node.title };
        counts.updated++;
      }
      saveState(cfg, state); // after every mutation, never batched
    } catch (e) {
      notes.push(`${node.path} failed: ${e.message}`);
    }
  }

  saveState(cfg, state);

  info(
    `Confluence sync ${DRY_RUN ? '(dry run) ' : ''}— ${counts.created} created, ${counts.updated} updated, ${counts.skipped} unchanged` +
    (counts.conflicts ? `, ${counts.conflicts} left alone (edited in Confluence)` : ''));
  if (plan.orphans.length) {
    warn(`${plan.orphans.length} page(s) in Confluence no longer have a source file. Never deleted automatically — review and remove by hand if intended:`);
    plan.orphans.forEach((o) => console.log(`    - ${o.title} (was ${o.path})`));
  }
  notes.forEach((n) => warn(n));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch((e) => warn(`Confluence sync skipped — unexpected error: ${e.message}`));
}

export { run };
