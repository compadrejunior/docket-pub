/**
 * Has someone edited a Jira issue since Docket last wrote it? The repository wins on content, but that rule is for
 * content the repository changed, not a licence to erase an edit nobody has seen. So after each write the sync keeps
 * a fingerprint of what Jira then holds, and compares it before writing again.
 */
import { createHash } from 'node:crypto';

// Jira returns object keys in no promised order.
const stable = (v) => (Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v);

export const remoteFingerprint = (issue) => createHash('sha256')
  .update(JSON.stringify(stable([issue?.fields?.summary ?? '', issue?.fields?.description ?? null, issue?.fields?.priority?.name ?? ''])))
  .digest('hex').slice(0, 16);

const read = (request, key) => request('GET', `/issue/${key}?fields=summary,description,priority`);

/** False without a baseline, so issues synced before baselines existed are written as before and gain one. */
export async function editedInJira(request, state, key) {
  const baseline = state.remote?.[key];
  return Boolean(baseline) && remoteFingerprint(await read(request, key)) !== baseline;
}

/** Call after a write. A baseline that cannot be read is dropped rather than left stale. */
export async function recordBaseline(request, state, key) {
  state.remote ||= {};
  // The client routes note the issue's `updated` time instead; this write makes that note out of date.
  if (state.updated) delete state.updated[key];
  try { state.remote[key] = remoteFingerprint(await read(request, key)); }
  catch { delete state.remote[key]; }
}

export const conflictNote = (label, key) => `${label}: ${key} was edited in Jira since the last sync, so its content was not overwritten. Copy what you want to keep into the repository, then run jira-apply.mjs --force to make the repository win`;
