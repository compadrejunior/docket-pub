/**
 * An epic may set `integration_branch:` so that its items merge there and reach the base branch together, in one
 * pull request, once all of them are done. That makes the branch an item is compared against, and opens its pull
 * request into, depend on the item. This is the one place that answers it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readEpicFiles } from './epics.mjs';
import { getField } from './frontmatter.mjs';
import { itemTypes, normalizeId } from './item-types.mjs';
import { itemIdFromBranch, itemIdFromPlanFile } from '../sdlc/gate-lib.mjs';

function epicOfItem(cfg, itemId) {
  let folders; try { folders = readdirSync(cfg.dirs.stories, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { return ''; }
  for (const folder of folders) {
    const dir = join(cfg.dirs.stories, folder.name);
    const name = readdirSync(dir).find((f) => /\.md$/i.test(f) && itemIdFromPlanFile(f) === normalizeId(itemId));
    if (name) return getField(readFileSync(join(dir, name), 'utf8'), 'parent').toUpperCase();
  }
  return '';
}

/**
 * @returns {{base: string, epic: object|null, role: 'item'|'integration'|null}}
 *   `role` is "item" for an item branch whose epic has an integration branch (base is that branch), "integration"
 *   for such a branch itself (base is the configured base branch), and null for everything else.
 */
export function branchTarget(cfg, branch) {
  const plain = { base: cfg.repository.baseBranch, epic: null, role: null };
  if (!branch) return plain;
  const epics = readEpicFiles(cfg.dirs.epics).filter((e) => e.integrationBranch);
  if (!epics.length) return plain;
  const own = epics.find((e) => e.integrationBranch === branch);
  if (own) return { ...plain, epic: own, role: 'integration' };
  const itemId = itemIdFromBranch(branch, itemTypes(cfg.items.types).names.map((n) => cfg.items.types[n].prefix));
  const parent = itemId && epicOfItem(cfg, itemId);
  const epic = parent && epics.find((e) => e.id === parent);
  return epic ? { base: epic.integrationBranch, epic, role: 'item' } : plain;
}
