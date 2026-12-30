#!/usr/bin/env node
/**
 * Acceptance-criteria readiness — the structural half of "is this item ready / done".
 *
 *   node scripts/sdlc/item-readiness.mjs US-003              ready to plan: criteria are well formed
 *   node scripts/sdlc/item-readiness.mjs US-003 --complete   ready to close: every criterion is also ticked
 *
 * Checks, in the story's `## Acceptance Criteria` section:
 *   - there is at least one criterion (a checkbox)
 *   - criteria and Gherkin scenarios are equal in number: a claim without a way to tell it was met
 *     is an opinion, and a scenario without a claim is dead text
 *   - nothing still reads "needs analysis" or "TBD"
 *   - with --complete, no checkbox is left unticked
 *
 * This script cannot say whether a ticked box is TRUE. That judgement, criterion by criterion
 * against the diff, belongs to the code-reviewer during the build stage.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { splitFrontmatter } from '../lib/frontmatter.mjs';

// `todo:` is matched separately because a trailing \b cannot follow a colon.
const PLACEHOLDER = /\b(needs (deeper )?analysis|tbd|to be determined)\b|\btodo:/i;

/**
 * The lines of the item's `## Acceptance Criteria` section (up to the next level-2 heading), or null without one.
 */
function criteriaSection(raw) {
  const parts = splitFrontmatter(raw);
  const lines = (parts ? parts.body : raw).split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+Acceptance Criteria\s*$/i.test(l));
  if (start === -1) return null;
  let end = lines.length;
  let inFence = false;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) inFence = !inFence;
    if (!inFence && /^##\s+/.test(lines[i])) { end = i; break; }
  }
  return lines.slice(start + 1, end);
}

/** The criteria in order, so the first checkbox is AC1. @returns {{n: number, text: string, ticked: boolean}[]} */
export function listCriteria(raw) {
  const out = [];
  let fenced = false;
  for (const l of criteriaSection(raw) || []) {
    if (/^\s*```/.test(l)) { fenced = !fenced; continue; }
    const box = !fenced && l.match(/^\s*[-*]\s+\[( |x|X)\]\s*(.*)$/);
    if (box) out.push({ n: out.length + 1, text: box[2].trim(), ticked: box[1] !== ' ' });
  }
  return out;
}

export function checkReadiness(raw, { complete = false } = {}) {
  const errors = [];
  const section = criteriaSection(raw);
  if (!section) return { errors: ['no "## Acceptance Criteria" section'], criteria: 0, scenarios: 0, ticked: 0 };

  const boxes = listCriteria(raw);
  const criteria = boxes.length;
  const ticked = boxes.filter((c) => c.ticked).length;
  let scenarios = 0;
  let fenced = false;
  for (const l of section) {
    if (/^\s*```/.test(l)) { fenced = !fenced; continue; }
    if (fenced && /^\s*Scenario( Outline)?:/i.test(l)) scenarios++;
  }

  if (criteria === 0) errors.push('the Acceptance Criteria section has no checkbox criteria');
  if (criteria !== scenarios) errors.push(`${criteria} criteria but ${scenarios} Gherkin scenario(s): each criterion needs exactly one scenario`);
  if (PLACEHOLDER.test(section.join('\n'))) errors.push('the criteria still contain a placeholder ("needs analysis", "TBD" or similar)');
  if (complete && ticked < criteria) errors.push(`${criteria - ticked} of ${criteria} criteria are not ticked`);
  return { errors, criteria, scenarios, ticked };
}

async function main() {
  const id = process.argv[2];
  const complete = process.argv.includes('--complete');
  if (!id || id.startsWith('--')) { console.error('usage: node scripts/sdlc/item-readiness.mjs <ID> [--complete]'); process.exit(1); }
  const { loadConfig } = await import('../lib/config.mjs');
  const { loadStories } = await import('../pm/generate-dashboard.mjs');
  const cfg = loadConfig(process.cwd());
  const item = loadStories().find((s) => s.id.toLowerCase() === id.toLowerCase());
  if (!item) { console.error(`error: no item with id ${id}`); process.exit(1); }
  const [folder, name] = item.file.split('/');
  const r = checkReadiness(readFileSync(join(cfg.dirs.stories, folder, name), 'utf8'), { complete });
  console.log(`${item.id}: ${r.criteria} criteria, ${r.scenarios} scenario(s), ${r.ticked} ticked`);
  for (const e of r.errors) console.error(`ERROR ${e}`);
  if (r.errors.length) process.exit(1);
  console.log(complete ? 'item-readiness: every criterion is present, covered and ticked' : 'item-readiness: criteria are well formed');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
