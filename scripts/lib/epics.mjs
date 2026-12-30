/**
 * Epics are one file each, docs/epics/EP-001_<slug>.md, and have no status folder: what state an epic is in
 * follows from its stories, so there is nothing to move and nothing to keep in step by hand.
 *
 * A story names its epic by id (`parent: EP-001`). The views and the Jira state use the epic's title, which is why
 * titles have to be unique.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getField, splitFrontmatter } from './frontmatter.mjs';

export const EPIC_ID = /^EP-\d+$/i;
export const DERIVED_STATUSES = ['Shipped', 'In progress', 'Partial', 'Not built', 'No stories'];

const number = (id) => Number(String(id).match(/\d+/)?.[0] ?? 0);

/** Every epic file, in id order. A missing folder is an empty list. */
export function readEpicFiles(dir) {
  let names; try { names = readdirSync(dir); } catch { return []; }
  return names.filter((n) => /\.md$/i.test(n) && !/^readme\.md$/i.test(n)).map((name) => {
    const raw = readFileSync(join(dir, name), 'utf8');
    return {
      file: name,
      hasFrontmatter: !!splitFrontmatter(raw),
      id: getField(raw, 'id').toUpperCase(),
      title: getField(raw, 'title'),
      capability: getField(raw, 'capability'),
      override: getField(raw, 'status_override'),
      reason: getField(raw, 'status_reason'),
      integrationBranch: getField(raw, 'integration_branch'),
    };
  }).sort((a, b) => number(a.id) - number(b.id) || a.file.localeCompare(b.file));
}

export function validateEpics(epics) {
  const errors = [];
  const seen = { id: new Map(), title: new Map(), integrationBranch: new Map() };
  for (const e of epics) {
    const at = `epics/${e.file}`;
    if (!e.hasFrontmatter) { errors.push(`${at}: no YAML frontmatter`); continue; }
    if (!EPIC_ID.test(e.id)) errors.push(`${at}: id "${e.id}" is not of the form EP-001`);
    if (!e.title) errors.push(`${at}: missing "title:"`);
    if (e.override && !e.reason) errors.push(`${at}: status_override needs a status_reason`);
    if (e.integrationBranch && !/^(?!-)[\w./-]+$/.test(e.integrationBranch)) errors.push(`${at}: integration_branch "${e.integrationBranch}" is not a branch name`);
    for (const key of ['id', 'title', 'integrationBranch']) {
      if (!e[key]) continue;
      if (seen[key].has(e[key])) errors.push(`${at}: ${key === 'integrationBranch' ? 'integration_branch' : key} "${e[key]}" is already used by epics/${seen[key].get(e[key])}`);
      else seen[key].set(e[key], e.file);
    }
  }
  return errors;
}

/** The status an epic's stories add up to. Archived stories were never going to be built, so they do not count. */
export function capabilityStatus(stories) {
  const active = stories.filter((s) => s.status !== 'archived');
  if (!active.length) return 'No stories';
  if (active.every((s) => s.status === 'done')) return 'Shipped';
  if (active.some((s) => s.status === 'doing')) return 'In progress';
  return active.some((s) => s.status === 'done') ? 'Partial' : 'Not built';
}
