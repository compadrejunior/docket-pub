/**
 * The lifecycle order, written down once.
 *
 * An item moves through a fixed sequence of positions. Each position is a folder plus an optional
 * stage, and each has a rank:
 *
 *   0  TODO, no stage       a new item
 *   1  TODO, reviewed       its criteria are settled
 *   2  TODO, planned        a plan is approved
 *   3  DOING, building      the first code is being written (an unstaged DOING counts as this)
 *   4  DOING, code-complete the work and its checks are finished
 *   5  DONE                 delivered inside its pull request
 *
 * Moving to the next rank is the normal path. Moving further than one rank needs `--skip "<reason>"`,
 * so a shortcut is a recorded decision. Moving to a lower rank, or out of DONE or ARCHIVED, needs
 * `--reopen`, because it invalidates dates that were real. Archiving is allowed from TODO and DOING
 * as an ordinary move and is governed by its own reason requirement.
 *
 * This module is pure so the order can be tested without touching a file.
 */

const RANK = { 'todo:': 0, 'todo:reviewed': 1, 'todo:planned': 2, 'doing:': 3, 'doing:building': 3, 'doing:code-complete': 4, 'done:': 5 };

export const rankOf = (status, stage = '') => {
  if (status === 'archived') return null;
  return RANK[`${status}:${stage || ''}`] ?? null;
};

const label = (status, stage) => `${status.toUpperCase()}${stage ? ` (${stage})` : ''}`;

/**
 * Judge one step.
 *
 * @param {{status:string, stage?:string}} from
 * @param {{status:string, stage?:string}} to
 * @param {{skip?:string, reopen?:boolean}} flags
 * @returns {{ok:true, kind:'noop'|'forward'|'restage'|'skip'|'reopen'|'archive'} | {ok:false, error:string}}
 */
export function checkStep(from, to, { skip = '', reopen = false } = {}) {
  const f = { status: from.status, stage: from.stage || '' };
  const t = { status: to.status, stage: to.stage || '' };

  if (f.status === t.status && f.stage === t.stage) return { ok: true, kind: 'noop' };

  // Archiving a live item is an ordinary move; getting anything back out of DONE or ARCHIVED is a reopen.
  if (t.status === 'archived') {
    if (f.status === 'todo' || f.status === 'doing') return { ok: true, kind: 'archive' };
    if (reopen) return { ok: true, kind: 'reopen' };
    return { ok: false, error: `${label(f.status, f.stage)} cannot be archived directly. An item that was ${f.status === 'done' ? 'delivered' : 'archived'} needs --reopen if that is really what you mean.` };
  }
  if (f.status === 'archived') {
    return reopen
      ? { ok: true, kind: 'reopen' }
      : { ok: false, error: 'an archived item cannot move without --reopen; the decision not to build it was recorded on purpose.' };
  }

  const from_ = rankOf(f.status, f.stage);
  const to_ = rankOf(t.status, t.stage);
  if (from_ === null || to_ === null) return { ok: false, error: `unknown position ${label(t.status, t.stage)}` };

  if (to_ < from_) {
    return reopen
      ? { ok: true, kind: 'reopen' }
      : { ok: false, error: `moving back from ${label(f.status, f.stage)} to ${label(t.status, t.stage)} needs --reopen, because it makes recorded dates untrue. Real data is not rewritten silently.` };
  }
  if (to_ === from_) return { ok: true, kind: 'restage' };
  if (to_ === from_ + 1) return { ok: true, kind: 'forward' };

  const reason = String(skip || '').trim();
  if (!reason) {
    return { ok: false, error: `${label(f.status, f.stage)} to ${label(t.status, t.stage)} skips ${to_ - from_ - 1} step(s) of the lifecycle. Do those steps, or pass --skip "<reason>" so the shortcut is on the record.` };
  }
  return { ok: true, kind: 'skip' };
}

/** The next normal position after this one, for messages and guides. */
export function nextPosition(status, stage = '') {
  const order = [['todo', ''], ['todo', 'reviewed'], ['todo', 'planned'], ['doing', 'building'], ['doing', 'code-complete'], ['done', '']];
  const i = rankOf(status, stage);
  return i === null || i >= order.length - 1 ? null : { status: order[i + 1][0], stage: order[i + 1][1] };
}
