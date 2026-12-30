#!/usr/bin/env node
/**
 * Jira sync — apply a plan through the REST API. This is the `api` route.
 *
 * The plan comes from jira-plan.mjs, which is pure. Everything here is the side-effecting
 * half: discovery, creates, updates, transitions, links, and persisting state.
 *
 * Reconciliation has a direction, and it is not symmetric. The repository wins on
 * CONTENT — summary, description, priority, points, flags — because the story file is
 * the authored artifact. Jira wins on STATUS PROGRESS, because someone dragging a card
 * forward in Jira is recording something real that the repo has not heard about yet. So
 * a transition is never applied backwards: when Jira is already ahead, the local file
 * moves to the matching folder instead.
 *
 * Nothing here may fail the caller. A disabled integration, missing configuration,
 * missing credentials or a rejected credential all warn and exit 0 — the local dashboard
 * pipeline must keep working in a repository with no Jira at all.
 *
 * Usage: node scripts/pm/jira-apply.mjs [--dry-run] [--force]
 *
 * An issue edited in Jira since the last sync is reported and not overwritten (see lib/conflicts.mjs).
 *
 * --force overwrites those too, so the repository wins, and re-sends every description even when the content
 * fingerprint is unchanged. That second effect serves one specific case: a change to the Markdown→ADF converter alters the
 * rendered output while leaving the source Markdown, and therefore the fingerprint,
 * identical — so normal change detection would never notice.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildPlan, storyFingerprint, CATEGORY_RANK, FOLDER_BY_STATUS } from './jira-plan.mjs';
import { loadConfig } from '../lib/config.mjs';
import { loadEnv } from '../lib/env.mjs';
import { createJiraClient, resolveCloudId, AtlassianError } from '../lib/atlassian.mjs';
import { markdownToAdf, resolveGitRemoteUrl, resolveGitRef } from '../lib/markdown-to-adf.mjs';
import { planTransition, writeTransition } from '../lib/transition.mjs';
import { editedInJira, recordBaseline, conflictNote } from '../lib/conflicts.mjs';
import { resolveIssueTypes, issueTypeFor, pickFields } from '../lib/jira-types.mjs';

const CWD = process.cwd();
const DRY_RUN = process.argv.includes('--dry-run');
const FORCE = process.argv.includes('--force');
const TODAY = new Date().toISOString().slice(0, 10);

const warn = (msg) => console.log(`⚠ ${msg}`);
const info = (msg) => console.log(msg);

// ============================================================================
// state persistence
// ============================================================================

/**
 * Written after EVERY successful mutation, never batched to the end of the run. A
 * failure halfway through must not lose the keys of issues already created, because the
 * next attempt would then create them a second time.
 */
function saveState(cfg, state) {
  if (DRY_RUN) return;
  const file = cfg.dirs.jiraState;
  // `lastSync` is a timestamp, so writing it on every run would dirty the file even when nothing about
  // Jira changed, and that derived state would then need a commit for no reason. Compare everything else
  // and write only when it differs.
  const stable = (s) => JSON.stringify({ ...s, lastSync: null }, null, 2);
  try {
    if (existsSync(file) && stable(JSON.parse(readFileSync(file, 'utf8'))) === stable(state)) return;
  } catch { /* an unreadable file is rewritten below */ }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...state, lastSync: new Date().toISOString() }, null, 2) + '\n');
}

// ============================================================================
// discovery
// ============================================================================

async function discoverProject(request, projectKey, issueTypeNames) {
  const project = await request('GET', `/project/${encodeURIComponent(projectKey)}`);
  const types = await request('GET', `/issuetype/project?projectId=${project.id}`);

  const epicType = types.find((t) => t.hierarchyLevel === 1);
  let issueTypes;
  try {
    issueTypes = resolveIssueTypes(types, issueTypeNames);
  } catch (e) {
    throw new AtlassianError(`project ${projectKey}: ${e.message}`);
  }
  // `storyType` stays as the name the rest of the run uses for "the default standard type".
  return { project, epicType, storyType: issueTypes.byType.story, issueTypes };
}

/**
 * The custom fields on an issue type's create screen, as a Set of field ids, or null when they cannot be
 * read. Types other than the story type may show different fields, and Jira rejects a write to a field the
 * type does not show, so each type's payload is limited to what its own screen has.
 */
async function discoverTypeFields(request, projectKey, typeId) {
  try {
    const meta = await request('GET', `/issue/createmeta?projectKeys=${encodeURIComponent(projectKey)}&issuetypeIds=${typeId}&expand=projects.issuetypes.fields`);
    const fields = meta?.projects?.[0]?.issuetypes?.[0]?.fields;
    return fields ? new Set(Object.keys(fields)) : null;
  } catch {
    return null;
  }
}

/**
 * Resolve custom fields BY NAME, never by a hardcoded customfield_NNNNN. Ids differ per
 * site, so a hardcoded one silently writes to the wrong field on any other instance.
 */
async function discoverFields(request, names) {
  const all = await request('GET', '/field');
  const byName = (wanted) => {
    const hit = all.find((f) => f.name?.toLowerCase() === String(wanted).toLowerCase());
    return hit?.id || null;
  };
  return {
    storyPoints: byName(names.storyPoints) || byName('Story point estimate') || null,
    mvp: byName(names.mvp),
    ready: byName(names.ready),
  };
}

/**
 * Select fields need option VALUES, and the labels are per-site and per-language, so
 * "Yes"/"No" cannot be assumed. Read them from createmeta and match loosely.
 *
 * createmeta only lists fields on the project's create SCREEN, while field ids resolve
 * site-wide. So a field can exist, resolve by name, and still have no discoverable
 * options here — which is not the same as being absent. In that case fall back to the
 * literal Yes/No and let the write attempt settle it, rather than dropping the value
 * silently and reporting a sync that did less than it claimed.
 */
async function discoverSelectOptions(request, projectKey, storyTypeId, fieldIds) {
  const wanted = [
    ['mvp', fieldIds.mvp],
    ['ready', fieldIds.ready],
  ].filter(([, id]) => id);
  if (!wanted.length) return { options: {}, undiscovered: [] };

  const meta = await request(
    'GET',
    `/issue/createmeta?projectKeys=${encodeURIComponent(projectKey)}&issuetypeIds=${storyTypeId}&expand=projects.issuetypes.fields`,
  );
  const fields = meta?.projects?.[0]?.issuetypes?.[0]?.fields || {};

  const options = {};
  const undiscovered = [];
  for (const [key, id] of wanted) {
    const allowed = fields[id]?.allowedValues || [];
    const yes = allowed.find((o) => /^(yes|sim|true|y)$/i.test(o.value || o.name || ''));
    const no = allowed.find((o) => /^(no|n[aã]o|false|n)$/i.test(o.value || o.name || ''));
    if (yes || no) {
      options[id] = { Yes: yes?.value ?? yes?.name ?? null, No: no?.value ?? no?.name ?? null };
    } else {
      options[id] = { Yes: 'Yes', No: 'No' }; // best effort; the write will confirm or reject
      undiscovered.push(key);
    }
  }
  return { options, undiscovered };
}

/**
 * Map each status category to a transition that reaches it, discovered from a real issue.
 * Transition NAMES are renamed by every project; the three categories are fixed by Jira.
 */
async function discoverStatusMap(request, issueKey) {
  const { transitions } = await request('GET', `/issue/${issueKey}/transitions`);
  const map = {};
  for (const t of transitions || []) {
    const category = t.to?.statusCategory?.key;
    if (category && !map[category]) map[category] = { transitionId: t.id, statusName: t.to.name };
  }
  return map;
}

async function discoverBlocksLinkType(request) {
  const { issueLinkTypes } = await request('GET', '/issueLinkType');
  const blocks = (issueLinkTypes || []).find((t) => /^blocks$/i.test(t.name)) ||
    (issueLinkTypes || []).find((t) => /block/i.test(t.name));
  return blocks?.name || null;
}

// ============================================================================
// transitions
// ============================================================================

async function currentCategory(request, issueKey) {
  const issue = await request('GET', `/issue/${issueKey}?fields=status`);
  return issue?.fields?.status?.statusCategory?.key || null;
}

/**
 * Apply a transition only when it moves the issue FORWARD. Returns `{ jiraAhead: true }`
 * when Jira already sits past the desired category, which the caller answers by advancing
 * the local file rather than by dragging Jira backwards.
 */
async function transitionTo(request, issueKey, desiredCategory, statusMap, { allowRegress = false } = {}) {
  const current = await currentCategory(request, issueKey);
  if (!current || current === desiredCategory) return { changed: false };

  if (!allowRegress && CATEGORY_RANK[current] > CATEGORY_RANK[desiredCategory]) {
    return { changed: false, jiraAhead: true, current };
  }

  let target = statusMap[desiredCategory];
  if (!target) {
    // The map was discovered from one issue, and workflows are position-dependent, so
    // re-read from THIS issue before giving up.
    const fresh = await discoverStatusMap(request, issueKey);
    target = fresh[desiredCategory];
  }
  if (!target) return { changed: false, unreachable: true };

  await request('POST', `/issue/${issueKey}/transitions`, { transition: { id: target.transitionId } });
  return { changed: true, statusName: target.statusName };
}

// ============================================================================
// advancing a local story to match Jira
// ============================================================================

/**
 * Move a story file into the folder matching Jira's status. This goes through the same planner as
 * scripts/pm/item-transition.mjs, so it follows the same rules: a real `started` date is kept rather than
 * overwritten, a stage the new folder does not allow is cleared, the Status History records the move, and
 * the file is never overwritten.
 *
 * The confidence is `approx`, not `exact`: the real transition happened in Jira on a date we do not know,
 * and letting a guessed date into the cycle-time calibration would corrupt the very estimates the
 * calibration exists to make honest. Jira being ahead is the one case that may skip lifecycle steps, and
 * the history says so.
 *
 * @returns {{from: string, to: string} | null}
 */
export function advanceLocalStory(cfg, story, targetStatus, { dryRun = DRY_RUN, date = TODAY } = {}) {
  const folder = FOLDER_BY_STATUS[targetStatus];
  if (!folder) return null;

  const from = join(cfg.dirs.stories, story.file);
  if (!existsSync(from)) return null;

  const name = story.file.split('/').pop();
  const dest = join(cfg.dirs.stories, folder, name);
  if (from === dest) return null;

  const plan = planTransition({
    raw: readFileSync(from, 'utf8'),
    fromStatus: story.statusKey,
    to: targetStatus,
    date,
    approx: true,
    skip: 'Jira is ahead of the repository',
    note: 'Moved by Jira sync',
  });
  if (!dryRun) writeTransition({ cwd: cfg.dirs.root, from, dest, text: plan.text, moved: plan.moved });
  return { from: story.file, to: `${folder}/${name}` };
}

// ============================================================================
// payloads
// ============================================================================

function adfFor(markdown, file) {
  const remoteUrl = resolveGitRemoteUrl(CWD);
  const ref = resolveGitRef(CWD);
  return markdownToAdf(markdown, {
    basePath: file ? join('docs', 'stories', file) : null,
    repoRoot: CWD,
    remoteUrl,
    ref,
  });
}

/**
 * @param {Set<string>|null} allowedFields  custom field ids this issue type's create screen shows, or null
 *   when unrestricted. Used for types other than the story type, whose screens may differ.
 */
function storyPayload({ plan, story, projectId, issueTypeId, epicKey, fields, selectOptions, allowedFields = null }) {
  const f = {
    project: { id: projectId },
    issuetype: { id: issueTypeId },
    summary: story.fields.summary,
    description: adfFor(story.fields.description, story.file),
    priority: { name: story.fields.priority },
  };
  if (epicKey) f.parent = { key: epicKey };

  const custom = {};
  if (fields.storyPoints) custom[fields.storyPoints] = story.fields.storyPoints;
  for (const [key, id] of [['mvp', fields.mvp], ['ready', fields.ready]]) {
    const value = story.fields[key];
    if (!id || !value) continue;
    const label = selectOptions[id]?.[value];
    if (label) custom[id] = { value: label };
  }
  return Object.assign(f, pickFields(custom, allowedFields));
}

// ============================================================================
// main
// ============================================================================

async function run() {
  const cfg = loadConfig(CWD);
  const env = loadEnv(CWD);

  if (!cfg.jira.enabled) return warn('Jira sync skipped — jira.enabled is false in docket.config.json');

  const plan = buildPlan({ cwd: CWD, cfg, env });
  if (plan.missing.length) return warn(`Jira sync skipped — not configured: ${plan.missing.join(', ')}`);

  const missingCreds = ['ATLASSIAN_USER_NAME', 'ATLASSIAN_API_TOKEN'].filter((k) => !env[k]);
  if (missingCreds.length) return warn(`Jira sync skipped — missing .env variable(s): ${missingCreds.join(', ')}`);

  let request;
  try {
    request = createJiraClient({ site: plan.site, email: env.ATLASSIAN_USER_NAME, token: env.ATLASSIAN_API_TOKEN });
    plan.state.cloudId = await resolveCloudId(plan.site);
  } catch (e) {
    return warn(`Jira sync skipped — could not reach ${plan.site}: ${e.message}`);
  }

  const state = plan.state;
  state.site = plan.site;
  state.projectKey = plan.projectKey;

  let meta;
  try {
    meta = await discoverProject(request, plan.projectKey, plan.issueTypes);
  } catch (e) {
    return warn(`Jira sync skipped — ${e.message}`);
  }
  state.types ||= {};

  // A type nobody uses needs no warning. One that falls back to the story type is reported once, up front.
  const usedTypes = new Set(plan.stories.map((s) => s.type));
  for (const [type, t] of Object.entries(meta.issueTypes.byType)) {
    if (t.fallback && usedTypes.has(type)) warn(`the project has no "${plan.issueTypes[type]}" issue type, so ${type.toUpperCase()} items are created as ${meta.storyType.name}`);
  }
  // Other types may show different custom fields on their create screens, so read each one's own.
  const typeFields = new Map();
  for (const type of usedTypes) {
    const t = issueTypeFor(meta.issueTypes, type);
    if (t.id === meta.storyType.id || typeFields.has(t.id)) continue;
    typeFields.set(t.id, await discoverTypeFields(request, plan.projectKey, t.id));
  }

  const fieldIds = await discoverFields(request, plan.customFieldNames);
  state.customFields = fieldIds;
  if (!fieldIds.storyPoints) warn(`custom field "${plan.customFieldNames.storyPoints}" not found — story points will be skipped`);
  if (!fieldIds.mvp) warn(`custom field "${plan.customFieldNames.mvp}" not found — the MVP flag will be skipped`);
  if (!fieldIds.ready) warn(`custom field "${plan.customFieldNames.ready}" not found — the Ready flag will be skipped`);

  const { options: selectOptions, undiscovered } = await discoverSelectOptions(request, plan.projectKey, meta.storyType.id, fieldIds);
  state.selectOptions = selectOptions;
  if (undiscovered.length) {
    warn(
      `${undiscovered.join(' and ')} exist on the site but are not on ${plan.projectKey}'s create screen, ` +
      'so their options could not be read — Yes/No will be attempted literally and may be rejected. ' +
      'Add the field(s) to the project\'s screen to make this reliable.',
    );
  }

  const blocksLinkType = await discoverBlocksLinkType(request);
  const counts = { created: 0, updated: 0, skipped: 0, transitioned: 0, linked: 0, advanced: 0, conflicts: 0 };
  const notes = [];

  if (DRY_RUN) info(`(dry run — nothing will be written to ${plan.site})`);

  // ---- epics first: a story's parent field needs the epic key to already exist ----
  for (const epic of plan.epics) {
    if (epic.action === 'skip' && !FORCE) { counts.skipped++; continue; }

    const payload = {
      project: { id: meta.project.id },
      issuetype: { id: meta.epicType?.id },
      summary: epic.fields.summary,
      description: adfFor(epic.fields.description, null),
      priority: { name: epic.fields.priority },
    };
    if (!meta.epicType) { notes.push(`epic "${epic.name}" skipped — the project has no epic issue type`); continue; }

    let conflict = false;
    try {
      conflict = !FORCE && epic.action !== 'create' && await editedInJira(request, state, epic.issueKey);
      if (conflict) {
        counts.conflicts++;
        notes.push(conflictNote(`epic "${epic.name}"`, epic.issueKey));
      } else if (epic.action === 'create') {
        if (!DRY_RUN) {
          const created = await request('POST', '/issue', { fields: payload });
          epic.issueKey = created.key;
          state.epics[epic.name] = created.key;
        } else {
          // Record a placeholder so the story pass sees the parent link it would really
          // have. Without this the dry run warns about missing epic keys that a real run
          // never produces, and a dry run that cries wolf teaches people to ignore it.
          state.epics[epic.name] = `${plan.projectKey}-DRY`;
        }
        counts.created++;
      } else {
        if (!DRY_RUN) await request('PUT', `/issue/${epic.issueKey}`, { fields: payload });
        counts.updated++;
      }
      // A conflicting item keeps its old hash, so it stays pending and is reported again next time.
      if (!conflict) {
        state.hashes.epics[epic.name] = epic.contentHash;
        if (!DRY_RUN) await recordBaseline(request, state, epic.action === 'create' ? state.epics[epic.name] : epic.issueKey);
      }
      saveState(cfg, state);
    } catch (e) {
      notes.push(`epic "${epic.name}" failed: ${e.message}`);
      continue;
    }

    if (epic.issueKey && !DRY_RUN) {
      if (!Object.keys(state.statusMap).length) {
        state.statusMap = await discoverStatusMap(request, epic.issueKey);
        saveState(cfg, state);
      }
      // An epic's status is derived, so there is no human-entered value to protect —
      // unlike a story, it may be moved backwards to match its stories.
      const t = await transitionTo(request, epic.issueKey, epic.statusCategory, state.statusMap, { allowRegress: true });
      if (t.changed) counts.transitioned++;
    }
  }

  // ---- stories ----
  for (const story of plan.stories) {
    const epicKey = state.epics[story.fields.epic] || null;
    if (!epicKey) notes.push(`${story.id}: epic "${story.fields.epic}" has no Jira key yet — created without a parent`);

    // The plan hashed this story before the epic pass ran, so its epic key was unknown.
    // Re-hash against the key we actually used, or the next run would see a difference
    // that is not a change and re-send every story exactly once.
    story.contentHash = storyFingerprint(story.fields, epicKey);
    if (story.action === 'update' && state.hashes.stories[story.id] === story.contentHash) {
      story.action = 'skip';
    }

    if (story.action !== 'skip' || FORCE) {
      // A new issue gets the type its item asks for. An existing one keeps the type it was created as:
      // Jira does not change an issue's type through the edit API, and sending a different one is rejected.
      // An issue with no record predates item types, so it was created as the story type.
      const planned = issueTypeFor(meta.issueTypes, story.type);
      const chosen = story.action === 'create' ? planned : (state.types[story.id] || meta.storyType);
      if (story.action !== 'create' && chosen.name !== planned.name) {
        notes.push(`${story.id}: is a ${story.type} here but its Jira issue is a ${chosen.name}. Jira does not change an issue's type through the API, so change it in Jira if that is intended`);
      }
      let payload = storyPayload({ plan, story, projectId: meta.project.id, issueTypeId: chosen.id, epicKey, fields: fieldIds, selectOptions, allowedFields: typeFields.get(chosen.id) ?? null });

      const send = async () => {
        if (story.action === 'create') {
          const created = await request('POST', '/issue', { fields: payload });
          story.issueKey = created.key;
          state.stories[story.id] = created.key;
          state.types[story.id] = { name: planned.name, id: planned.id };
          counts.created++;
        } else {
          await request('PUT', `/issue/${story.issueKey}`, { fields: payload });
          counts.updated++;
        }
      };

      try {
        const conflict = !FORCE && story.action !== 'create' && await editedInJira(request, state, story.issueKey);
        if (conflict) {
          counts.conflicts++;
          notes.push(conflictNote(story.id, story.issueKey));
        } else {
          if (!DRY_RUN) await send();
          else counts[story.action === 'create' ? 'created' : 'updated']++;
          state.hashes.stories[story.id] = story.contentHash;
          if (!DRY_RUN) await recordBaseline(request, state, story.issueKey);
        }
        saveState(cfg, state);
      } catch (e) {
        // A custom field that exists on the site but is not on this project's screen gets
        // rejected by id. Strip every custom field and retry once: losing the flags is a
        // far better outcome than losing the issue, and which field was at fault is not
        // worth a binary search against a live tracker.
        const custom = [fieldIds.storyPoints, fieldIds.mvp, fieldIds.ready].filter((id) => id && id in payload);
        if (custom.length && /customfield|cannot be set|does not exist|not on the appropriate screen/i.test(e.body || e.message)) {
          custom.forEach((id) => delete payload[id]);
          try {
            if (!DRY_RUN) await send();
            state.hashes.stories[story.id] = story.contentHash;
            if (!DRY_RUN) await recordBaseline(request, state, story.issueKey);
            saveState(cfg, state);
            notes.push(
              `${story.id}: the project rejected the custom fields (story points, MVP, Ready) — ` +
              'the issue was created without them',
            );
          } catch (e2) {
            notes.push(`${story.id} failed: ${e2.message}`);
            continue;
          }
        } else {
          notes.push(`${story.id} failed: ${e.message}`);
          continue;
        }
      }
    } else {
      counts.skipped++;
    }

    if (!story.issueKey || DRY_RUN) continue;

    const t = await transitionTo(request, story.issueKey, story.statusCategory, state.statusMap);
    if (t.changed) counts.transitioned++;
    if (t.jiraAhead) {
      // Jira is past where the repo thinks this story is. Believe Jira about progress.
      const target = t.current === 'done' ? 'done' : 'doing';
      let moved = null;
      try {
        moved = advanceLocalStory(cfg, story, target);
      } catch (e) {
        notes.push(`${story.id}: Jira is ahead, but the local file was not moved: ${e.message}`);
      }
      if (moved) {
        counts.advanced++;
        notes.push(`${story.id}: Jira is ahead — moved locally to ${moved.to} with date_confidence: approx and a note in its Status History`);
      }
    }
    if (t.unreachable) notes.push(`${story.id}: no transition reaches the ${story.statusCategory} category`);
  }

  // ---- links last: createIssueLink needs both endpoints to exist ----
  if (blocksLinkType) {
    for (const story of plan.stories) {
      if (!story.issueKey || DRY_RUN) continue;
      for (const dep of story.links.add) {
        const depKey = state.stories[dep];
        if (!depKey) { notes.push(`${story.id}: dependency ${dep} has no Jira key — link skipped`); continue; }
        try {
          await request('POST', '/issueLink', {
            type: { name: blocksLinkType },
            inwardIssue: { key: depKey },   // the blocker
            outwardIssue: { key: story.issueKey }, // the blocked
          });
          state.stories[`${story.id}::links`] = [...(state.stories[`${story.id}::links`] || []), dep];
          saveState(cfg, state);
          counts.linked++;
        } catch (e) {
          notes.push(`${story.id}: could not link to ${dep}: ${e.message}`);
        }
      }
    }
  } else {
    notes.push('no "Blocks" issue link type on this site — dependency links skipped');
  }

  saveState(cfg, state);

  info(
    `Jira sync ${DRY_RUN ? '(dry run) ' : ''}— ${counts.created} created, ${counts.updated} updated, ` +
    `${counts.skipped} unchanged, ${counts.transitioned} transitioned, ${counts.linked} linked` +
    (counts.advanced ? `, ${counts.advanced} advanced locally` : '') +
    (counts.conflicts ? `, ${counts.conflicts} left alone (edited in Jira)` : ''),
  );
  notes.forEach((n) => warn(n));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch((e) => {
    // Even an unexpected failure must not break the caller's pipeline.
    warn(`Jira sync skipped — unexpected error: ${e.message}`);
  });
}

export { run };
