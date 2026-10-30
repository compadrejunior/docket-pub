/**
 * The `stage` vocabulary: which sub-states exist inside each status folder.
 *
 * Status is still the folder, and only four folders exist. A stage is optional metadata for
 * the part of the lifecycle the folder cannot express: a story whose plan is approved is still
 * in `1. TODO`, and one under construction is in `2. DOING`. Stage is written only by
 * scripts/pm/item-transition.mjs, so it cannot drift from the folder; the validator rejects a
 * stage that the folder does not allow.
 *
 * There is deliberately no "in review" stage. An item travels to DONE inside the pull request that
 * delivers it, so the review period is a pull request state, not a state of the item on the base
 * branch, and a stage that never reaches the base branch would only be dead vocabulary.
 */

export const STAGES_BY_STATUS = {
  todo: ['reviewed', 'planned'],
  doing: ['building', 'code-complete'],
  done: [],
  archived: [],
};

export const ALL_STAGES = Object.values(STAGES_BY_STATUS).flat();

/** The stage an item gets when it enters a folder without one being named. */
export const DEFAULT_STAGE_ON_ENTER = { todo: '', doing: 'building', done: '', archived: '' };

/** Empty is always allowed: an item with no stage has simply not been through that step. */
export function stageAllowed(status, stage) {
  if (!stage) return true;
  return (STAGES_BY_STATUS[status] || []).includes(stage);
}

/** The stage to stamp when an item enters a folder: entering DONE or ARCHIVED clears it. */
export function stageOnEnter(status, requested = '') {
  return stageAllowed(status, requested) ? requested : '';
}
