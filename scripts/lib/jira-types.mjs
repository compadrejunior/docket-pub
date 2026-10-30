/**
 * Which Jira issue type each Docket item type becomes.
 *
 * Pure, so it can be tested without a Jira site. jira-apply.mjs reads the project's real issue types
 * and hands them here; the answer says which type id to create each item as, and what had to fall back.
 */

const norm = (s) => String(s ?? '').trim().toLowerCase();

/**
 * Resolve the configured names against the project's issue types.
 *
 * Only standard (hierarchy level 0, non-subtask) types qualify, because an epic or a sub-task cannot
 * stand in for a story. A configured name that matches nothing falls back to the story type, so the item
 * is still created, and the fallback is reported. A missing story type is a hard error: there would be
 * nothing to fall back to.
 *
 * @param {object[]} projectTypes   [{ id, name, hierarchyLevel, subtask }]
 * @param {Record<string,string>} names  config.jira.issueTypes, for example { story: 'Story', bug: 'Bug' }
 * @returns {{ byType: Record<string,{id:string,name:string,fallback:boolean}>, warnings: string[] }}
 */
export function resolveIssueTypes(projectTypes, names) {
  const standard = (projectTypes || []).filter((t) => t.hierarchyLevel === 0 && !t.subtask);
  const byName = (wanted) => standard.find((t) => norm(t.name) === norm(wanted));

  // The story type keeps the original behaviour: the configured name, then a localised "story" word,
  // then any standard type, so a project that renamed it still works.
  const story = byName(names.story) || standard.find((t) => /hist[oó]ria|story/i.test(t.name)) || standard[0];
  if (!story) throw new Error('the project exposes no usable story issue type');

  const warnings = [];
  const byType = { story: { id: story.id, name: story.name, fallback: false } };
  for (const [type, wanted] of Object.entries(names)) {
    if (type === 'story') continue;
    const found = byName(wanted);
    if (found) byType[type] = { id: found.id, name: found.name, fallback: false };
    else {
      byType[type] = { id: story.id, name: story.name, fallback: true };
      warnings.push(`the project has no "${wanted}" issue type, so ${type.toUpperCase()} items are created as ${story.name}`);
    }
  }
  return { byType, warnings };
}

/** The issue type for an item type, falling back to story for a type nobody configured. */
export const issueTypeFor = (resolved, type) => resolved.byType[type] || resolved.byType.story;

/**
 * Keep a custom field only when the issue type's create screen has it. Writing a field a type does not
 * show is rejected by Jira, and losing one flag is far better than losing the whole issue. `allowed` is a
 * Set of field ids, or null when it could not be discovered, which allows everything (the old behaviour).
 */
export function pickFields(fields, allowed) {
  if (!allowed) return { ...fields };
  return Object.fromEntries(Object.entries(fields).filter(([id]) => allowed.has(id)));
}
