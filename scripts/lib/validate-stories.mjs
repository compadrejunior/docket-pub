/**
 * The rules a set of stories must satisfy, as a pure function.
 *
 * check-docs.mjs reads the files, hands them here, and prints the result. Keeping the rules free of
 * file access is what lets every one of them be tested with a few lines of text.
 */
import { itemTypes, normalizeId } from './item-types.mjs';
import { stageAllowed, STAGES_BY_STATUS } from './stages.mjs';

export const SIZES = new Set(['S', 'M', 'L', 'XL']);
export const PRIORITIES = new Set(['high', 'medium', 'low', 'unset']);
export const MVPS = new Set(['yes', 'no', '']);

const norm = (s) => String(s ?? '').replace(/[*`_]/g, '').trim().toLowerCase();

// Words people use for each status, so `| Status | In progress |` is recognised as a restatement of DOING.
const STATUS_WORDS = {
  todo: ['todo', 'to do', 'backlog', 'open', 'not started'],
  doing: ['doing', 'in progress', 'in-progress', 'started', 'wip'],
  done: ['done', 'complete', 'completed', 'finished', 'shipped'],
  archived: ['archived', 'cancelled', 'canceled', 'wontfix', "won't do"],
};

/**
 * A body row `| Field | Value |` restates frontmatter when the field is one frontmatter owns AND the value
 * is the one frontmatter holds. A row such as `| Type | Regression |` in a bug report says something
 * frontmatter does not, so it is allowed. Dependency rows are always restatements: they are derived.
 */
const RESTATEMENTS = [
  [/^status$/, (s, v) => STATUS_WORDS[s.status]?.includes(v)],
  [/^stage$/, (s, v) => !!s.stage && v === norm(s.stage)],
  [/^type$/, (s, v) => v === norm(s.type)],
  [/^priority$/, (s, v) => v === norm(s.priority)],
  [/^(epic|parent)$/, (s, v) => v === norm(s.epic) || v === norm(s.parent)],
  [/^size$/, (s, v) => v === norm(s.size)],
  [/^task id$/, (s, v) => v === norm(s.id)],
  [/^(depends on|depends_on|depended by|dependent of|parent\s*\/?\s*depends on)$/, () => true],
];

const ROW = /^\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|\s*$/;

/** The first body row that restates frontmatter, as { field, value } — or null. */
export function findRestatement(story, body) {
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].trim().match(ROW);
    if (!m) continue;
    // A header row is followed by a |---|---| separator; legitimate tables often have a "Status" column.
    if (/^\|[\s:|-]+\|\s*$/.test((lines[i + 1] || '').trim())) continue;
    const field = norm(m[1]);
    const rule = RESTATEMENTS.find(([re]) => re.test(field));
    if (rule && rule[1](story, norm(m[2]))) return { field: m[1].replace(/[*`]/g, '').trim(), value: m[2] };
  }
  return null;
}

/**
 * @param {object} p
 * @param {object[]} p.stories    parsed stories (id, type, stage, status, epic, size, ... file)
 * @param {Map} p.epicsMeta       canonical epics
 * @param {object} p.itemTypeTable  config.items.types
 * @param {Map<string,string>} [p.bodies]  file -> body text (for the restatement check)
 * @returns {{errors: string[], warnings: string[]}}
 */
export function validateStories({ stories, epicsMeta, itemTypeTable, bodies = new Map() }) {
  const errors = [];
  const warnings = [];
  const T = itemTypes(itemTypeTable);
  const byId = new Map();
  for (const s of stories) {
    const key = normalizeId(s.id) || s.id;
    if (!byId.has(key)) byId.set(key, []);
    byId.get(key).push(s);
  }
  const idExists = (id) => byId.has(normalizeId(id) || id);

  for (const s of stories) {
    const at = s.file;
    if (!s.id) errors.push(`${at}: missing "id:" in frontmatter`);
    if (!s.title) errors.push(`${at}: missing "title:" in frontmatter`);
    if (!s.epic && s.legacyEpic) errors.push(`${at}: "epic:" was replaced by "parent:"; run node scripts/pm/migrate-epics.mjs`);
    else if (!s.epic) errors.push(`${at}: missing "parent:" in frontmatter`);
    else if (!epicsMeta.has(s.epic)) errors.push(`${at}: parent "${s.epic}" is not an epic in docs/epics`);
    if (s.id) {
      const problem = T.checkIdType(s.id, s.type);
      if (problem) errors.push(`${at}: ${problem}`);
    }
    if (!stageAllowed(s.status, s.stage)) {
      const allowed = STAGES_BY_STATUS[s.status] || [];
      errors.push(`${at}: stage "${s.stage}" is not allowed in ${s.status.toUpperCase()} (${allowed.length ? 'allowed: ' + allowed.join(', ') : 'this folder takes no stage'}) — move the file with scripts/pm/item-transition.mjs`);
    }
    if (!SIZES.has(s.size)) errors.push(`${at}: size "${s.size}" is not one of S/M/L/XL`);
    if (!PRIORITIES.has(s.priority)) errors.push(`${at}: priority "${s.priority}" is not high/medium/low/unset`);
    if (!MVPS.has(s.mvp)) errors.push(`${at}: mvp "${s.mvp}" is not yes/no (or empty)`);
    if (s.completed && s.status !== 'done') {
      warnings.push(`${at}: completed date is set but the story is still in the ${s.status.toUpperCase()} folder — move it to 3. DONE so dependency blocking stays accurate`);
    }
    // Historical stories legitimately have no dates (date_confidence: approx). Only flag a story that
    // CLAIMS exact dates but is missing one — that is a real inconsistency, not a backfill gap.
    if (s.date_confidence === 'exact') {
      if (s.status === 'done' && !s.completed) warnings.push(`${at}: date_confidence is "exact" but "completed:" is empty`);
      if ((s.status === 'done' || s.status === 'doing') && !s.started) warnings.push(`${at}: date_confidence is "exact" but "started:" is empty`);
    }
    for (const dep of s.depends_on) {
      if (normalizeId(dep) && normalizeId(dep) === normalizeId(s.id)) errors.push(`${at}: depends on itself`);
      else if (!idExists(dep)) errors.push(`${at}: depends_on "${dep}" — no story with that id exists`);
    }
    if (bodies.has(s.file)) {
      const hit = findRestatement(s, bodies.get(s.file));
      if (hit) errors.push(`${at}: body re-declares "${hit.field}: ${hit.value}" — that belongs in frontmatter only (it drifts)`);
    }
  }

  // An id names exactly one item. Two files with the same id, even in one folder, are a collision (the
  // usual cause is two branches that each took the next number), and the dashboard would silently merge them.
  for (const list of byId.values()) {
    if (list.length > 1) errors.push(`id ${list[0].id}: ${list.length} files share it (${list.map((s) => s.file).join(', ')}). Give one of them a new id from scripts/pm/next-id.mjs.`);
  }

  // Dependency cycles: A needs B needs A can never be built.
  const graph = new Map([...byId.entries()].map(([key, list]) => [key, list.flatMap((s) => s.depends_on.map((d) => normalizeId(d) || d))]));
  const WHITE = 0, GREY = 1, BLACK = 2;
  const color = new Map([...graph.keys()].map((id) => [id, WHITE]));
  const stack = [];
  const visit = (id) => {
    color.set(id, GREY);
    stack.push(id);
    for (const dep of graph.get(id) || []) {
      if (!graph.has(dep)) continue;
      if (color.get(dep) === GREY) errors.push(`dependency cycle: ${[...stack.slice(stack.indexOf(dep)), dep].join(' → ')}`);
      else if (color.get(dep) === WHITE) visit(dep);
    }
    stack.pop();
    color.set(id, BLACK);
  };
  for (const id of graph.keys()) if (color.get(id) === WHITE) visit(id);

  return { errors, warnings, uniqueIds: byId.size };
}
