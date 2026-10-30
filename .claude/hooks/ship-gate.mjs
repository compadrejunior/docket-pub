#!/usr/bin/env node
/**
 * PreToolUse hook on Bash: before `git push`, `gh pr create` or the open-pr script, check that the
 * recorded gates cover the current content.
 *
 * The hook only recognises the command and relays the answer. The policy lives in
 * scripts/sdlc/gate-lib.mjs, where it is tested, and `gate.mjs verify` runs the same check by hand.
 * With `gates.enforce: false` (the default) an unmet requirement is a warning for Claude, not a block.
 *
 * open-pr.mjs runs `gh pr create` inside Node, where no hook can see it, so it calls the same check
 * itself. The hook recognising it too just gives the answer earlier.
 */
import { pathToFileURL } from 'node:url';
import { readPayload, block, addContext, guard, runsGit, runsGhPrCreate, runsNodeScript, ROOT } from './lib.mjs';

export const isShipCommand = (command) => {
  const c = String(command || '');
  return runsGit(c, ['push']) || runsGhPrCreate(c) || runsNodeScript(c, 'open-pr.mjs');
};

/** @returns {{action:'allow'|'warn'|'block', text?:string}} */
export function decide({ result }) {
  const notes = (result.warnings || []).map((w) => `- ${w}`);
  if (result.ok) return notes.length ? { action: 'warn', text: `Gate warnings:\n${notes.join('\n')}` } : { action: 'allow' };
  const lines = result.reasons.map((r) => `- ${r}`).join('\n');
  const extra = notes.length ? `\nAlso:\n${notes.join('\n')}` : '';
  if (result.enforce) return { action: 'block', text: `Blocked: this change may not ship yet.\n${lines}${extra}\nRun the missing gates (node scripts/sdlc/gate.mjs status shows which) and retry.` };
  return { action: 'warn', text: `Gates are not enforced in this project (gates.enforce is false), but these requirements are unmet:\n${lines}${extra}\nTell the user before pushing.` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  guard(async () => {
    const payload = readPayload();
    if (payload.tool_name !== 'Bash' || !isShipCommand(payload.tool_input?.command)) return;
    const [{ loadConfig }, { runVerify }] = await Promise.all([
      import('../../scripts/lib/config.mjs'),
      import('../../scripts/sdlc/gate.mjs'),
    ]);
    const verdict = decide({ result: runVerify(ROOT, loadConfig(ROOT)) });
    if (verdict.action === 'block') block(verdict.text);
    if (verdict.action === 'warn') addContext('PreToolUse', verdict.text);
  });
}
