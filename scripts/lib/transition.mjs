/**
 * The one place an item's folder, stage and lifecycle dates are decided and written.
 *
 * item-transition.mjs calls it for a person or an agent, and jira-apply.mjs calls it when Jira
 * is ahead of the repository, so both follow the same rules: the step must be allowed, a real
 * `started` date is never overwritten, a stage the new folder does not allow is cleared, and every
 * change leaves a row in the item's Status History.
 */
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { setFields, appendHistoryRow, getField } from './frontmatter.mjs';
import { stageAllowed, STAGES_BY_STATUS, DEFAULT_STAGE_ON_ENTER } from './stages.mjs';
import { checkStep } from './lifecycle.mjs';

export const STATUS_LABEL = { todo: 'TODO', doing: 'DOING', done: 'DONE', archived: 'ARCHIVED' };
export const STATUSES = Object.keys(STATUS_LABEL);

const label = (status, stage) => STATUS_LABEL[status] + (stage ? ` (${stage})` : '');

/**
 * Pure planning step: given the current text and status plus the request, return the new text and
 * what changed, or throw an Error when the transition is refused.
 *
 * @param {object} p
 * @param {string} p.raw          the item file text
 * @param {string} p.fromStatus   its current folder status
 * @param {string} [p.to]         target status (default: stay)
 * @param {string} [p.stage]      stage to set
 * @param {boolean} [p.clearStage] set the stage to empty
 * @param {string} [p.reason]     required when archiving
 * @param {string} [p.note]       free text for the history row
 * @param {string} p.date         YYYY-MM-DD
 * @param {string} [p.started]    a start date to record when closing an item that never had one
 * @param {boolean} [p.approx]    record the dates as reconstructed
 * @param {string} [p.skip]       reason for skipping lifecycle steps
 * @param {boolean} [p.reopen]    allow moving backward or out of DONE / ARCHIVED
 */
export function planTransition({ raw, fromStatus, to, stage, clearStage = false, reason = '', note = '', date, started: startedOverride, approx = false, skip = '', reopen = false }) {
  const target = to ?? fromStatus;
  if (!Object.hasOwn(STATUS_LABEL, target)) throw new Error(`--to must be one of ${STATUSES.join(', ')}`);
  if (!Object.hasOwn(STATUS_LABEL, fromStatus)) throw new Error(`unknown current status "${fromStatus}"`);

  const fromStage = getField(raw, 'stage');
  const moving = target !== fromStatus;

  // Which stage the item ends up with: an explicit one, an explicit clear, the default for the folder
  // it is entering, or (when it is not moving) the one it already has.
  let targetStage;
  if (clearStage) targetStage = '';
  else if (stage) targetStage = stage;
  else if (moving) targetStage = DEFAULT_STAGE_ON_ENTER[target] ?? '';
  else targetStage = fromStage;

  if (!moving && !stage && !clearStage && !note) {
    throw new Error(`the item is already in ${label(fromStatus, fromStage)}; nothing to change (pass --stage or --note to record progress)`);
  }
  if (target === 'archived' && moving && !reason) throw new Error('archiving needs --reason: the decision not to build something is worth keeping');
  if (!stageAllowed(target, targetStage)) {
    const allowed = STAGES_BY_STATUS[target];
    throw new Error(`stage "${targetStage}" is not allowed in ${STATUS_LABEL[target]} (${allowed.length ? 'allowed: ' + allowed.join(', ') : 'this folder takes no stage'})`);
  }

  // A pure note on an item that is not changing position needs no lifecycle check.
  const step = !moving && targetStage === fromStage
    ? { ok: true, kind: 'noop' }
    : checkStep({ status: fromStatus, stage: fromStage }, { status: target, stage: targetStage }, { skip, reopen });
  if (!step.ok) throw new Error(step.error);

  const existingStarted = getField(raw, 'started');
  const existingConfidence = getField(raw, 'date_confidence') || 'approx';
  const updates = { stage: targetStage };
  const warnings = [];

  if (step.kind === 'reopen') {
    // Leaving DONE or ARCHIVED, or going back to TODO, makes the recorded interval untrue. Keep what
    // was observed and stop vouching for it. A step back that stays inside one folder changes no dates.
    const intervalBroken = fromStatus === 'done' || fromStatus === 'archived' || (moving && target === 'todo');
    if (intervalBroken) {
      updates.completed = '';
      updates.date_confidence = 'approx';
    }
    if (target === 'doing' && fromStatus !== 'doing' && !existingStarted) updates.started = date;
  } else if (target === 'doing' && fromStatus !== 'doing') {
    // A real start date is data. It is only ever stamped when there is none.
    updates.started = existingStarted || date;
    updates.completed = '';
    updates.date_confidence = existingStarted ? existingConfidence : approx ? 'approx' : 'exact';
  } else if (target === 'done' && fromStatus !== 'done') {
    if (startedOverride) updates.started = startedOverride;
    const started = startedOverride || existingStarted;
    updates.completed = date;
    // `exact` is a claim that both dates were observed. Without a real start date, or with one that
    // was itself a reconstruction, the honest value is `approx`, so it cannot feed the calibration.
    const trusted = startedOverride ? !approx : existingConfidence === 'exact' && !approx;
    updates.date_confidence = started && trusted ? 'exact' : 'approx';
    if (!started) warnings.push('no started date on this item, so date_confidence is approx and it will not feed the calibration');
  }

  const noteParts = [];
  if (step.kind === 'skip') noteParts.push(`Skipped steps: ${skip.trim()}`);
  if (step.kind === 'reopen') noteParts.push('Reopened');
  if (reason) noteParts.push(`Reason: ${reason}`);
  if (note) noteParts.push(note);
  if (!noteParts.length && moving) noteParts.push(`Moved from ${STATUS_LABEL[fromStatus]}`);

  let text = setFields(raw, updates);
  text = appendHistoryRow(text, { date, status: label(target, targetStage), note: noteParts.join('. ') });
  return { text, target, targetStage, updates, warnings, moved: moving, kind: step.kind };
}

/**
 * Write the planned text and, when the folder changed, move the file. Refuses to overwrite a file
 * that already exists at the destination: two items sharing a name is a collision to resolve, not
 * a file to clobber. Uses `git mv` so history follows, and falls back to a plain rename outside a
 * repository or for an untracked file.
 *
 * @returns {string} the destination path
 */
export function writeTransition({ cwd, from, dest, text, moved }) {
  if (moved && existsSync(dest)) throw new Error(`${dest} already exists; resolve the name collision before moving ${from}`);
  if (moved) {
    mkdirSync(dirname(dest), { recursive: true });
    const r = spawnSync('git', ['mv', from, dest], { cwd, encoding: 'utf8' });
    if (r.status !== 0) renameSync(from, dest);
  }
  writeFileSync(moved ? dest : from, text);
  return moved ? dest : from;
}
