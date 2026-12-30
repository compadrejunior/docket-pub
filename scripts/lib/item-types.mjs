/**
 * Work item types and their id prefixes — the one place that vocabulary is written down.
 *
 * Docket tracks three kinds of item. All of them live in the same status folders and share
 * the same frontmatter; only the id prefix and the `type:` value differ. The validator
 * rejects an id whose prefix contradicts its `type`, so an item can never be filed as one
 * kind and numbered as another.
 *
 * Epics are not items. They are files in docs/epics with no status folder (see lib/epics.mjs).
 *
 * Projects can rename or extend the table through `items.types` in docket.config.json.
 */

export const DEFAULT_TYPES = {
  story: { prefix: 'US', label: 'Story' },
  bug: { prefix: 'BUG', label: 'Bug' },
  task: { prefix: 'TK', label: 'Task' },
};

/** A missing `type:` means story, so every file that predates the field stays valid. */
export const DEFAULT_TYPE = 'story';

/**
 * `US-005`, `us-5` and `US-0005` are the same item: compare the prefix and the number, not the padding.
 * Returns the canonical `US-5` form, or null when the text is not an id.
 */
export function normalizeId(id) {
  const m = String(id || '').match(/^([A-Za-z]+)-0*(\d+)$/);
  return m ? `${m[1].toUpperCase()}-${Number(m[2])}` : null;
}

/** Build the lookup helpers for a (possibly project-customised) type table. */
export function itemTypes(table = DEFAULT_TYPES) {
  const names = Object.keys(table);
  const byPrefix = new Map(names.map((n) => [table[n].prefix.toUpperCase(), n]));

  /** `BUG-012` → `BUG`, or null when the id has no recognisable prefix. */
  const prefixOf = (id) => {
    const m = String(id || '').match(/^([A-Za-z]+)-\d+/);
    return m ? m[1].toUpperCase() : null;
  };

  /** The type an id's prefix implies, or null when the prefix is unknown. */
  const typeOfId = (id) => byPrefix.get(prefixOf(id)) ?? null;

  /**
   * Check one item. Returns a message when the pair is inconsistent, else null.
   * `type` is whatever the frontmatter said (already defaulted by the caller).
   */
  const checkIdType = (id, type) => {
    if (!names.includes(type)) return `type "${type}" is not one of ${names.join(' / ')}`;
    const implied = typeOfId(id);
    if (!implied) return `id "${id}" has a prefix that matches no item type (${[...byPrefix.keys()].join(', ')})`;
    if (implied !== type) return `id "${id}" is a ${implied} id but the item says type: ${type}`;
    return null;
  };

  /**
   * The next unused id for a type. `usedIds` should be every id ever seen, including ids
   * that only appear in other branches or in prose, so numbers are never reused.
   */
  const nextId = (type, usedIds) => {
    const prefix = table[type]?.prefix;
    if (!prefix) throw new Error(`unknown item type "${type}"`);
    let max = 0;
    for (const id of usedIds) {
      const m = String(id).match(new RegExp(`^${prefix}-(\\d+)$`, 'i'));
      if (m) max = Math.max(max, Number(m[1]));
    }
    return `${prefix}-${String(max + 1).padStart(3, '0')}`;
  };

  return { names, prefixOf, typeOfId, checkIdType, nextId };
}
