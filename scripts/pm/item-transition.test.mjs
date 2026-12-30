import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, isRealDate, stagePreconditions } from './item-transition.mjs';

test('parseArgs reads flags and rejects unknown ones', () => {
  const a = parseArgs(['US-001', '--to', 'doing', '--allow-blocked', '--no-regenerate', '--skip', 'tiny fix']);
  assert.equal(a.id, 'US-001');
  assert.equal(a.to, 'doing');
  assert.equal(a.allowBlocked, true);
  assert.equal(a.regenerate, false);
  assert.equal(a.skip, 'tiny fix');
  assert.throws(() => parseArgs(['US-001', '--nope']), /unknown flag/);
  assert.throws(() => parseArgs(['US-001', 'US-002']), /unexpected argument/);
});

test('a value flag with no value, or one that swallows the next flag, is an error', () => {
  assert.throws(() => parseArgs(['US-001', '--to']), /--to needs a value/);
  assert.throws(() => parseArgs(['US-001', '--reason', '--note', 'x']), /--reason needs a value/);
  assert.throws(() => parseArgs(['US-001', '--stage', '']), /--stage needs a value.*--clear-stage/, 'an empty stage must use --clear-stage');
});

test('--stage and --clear-stage are mutually exclusive', () => {
  assert.throws(() => parseArgs(['US-001', '--stage', 'reviewed', '--clear-stage']), /cannot be used together/);
  assert.equal(parseArgs(['US-001', '--clear-stage']).clearStage, true);
});

test('dates must exist on the calendar', () => {
  assert.equal(isRealDate('2026-10-30'), true);
  assert.equal(isRealDate('2028-02-29'), true);
  assert.equal(isRealDate('2026-02-29'), false);
  assert.equal(isRealDate('2026-13-45'), false);
  assert.equal(isRealDate('2026-1-5'), false);
  assert.equal(isRealDate(''), false);
});

const cfg = { dirs: { plans: '/plans' }, gates: { stacks: [] } };
const goodPlan = ['---', 'item: US-005', 'stacks: []', 'weight: light', 'verification: [unit]', '---', '', '## Scope', '', '| Area | Verdict | Notes |', '|---|---|---|', '| Docs | in scope | x |', '| Tests | in scope | x |', '| Contracts | out of scope | none |', '', '## Uncovered commitments', '', 'None.', '', '## Criteria map', '', '| AC | Layer | Proof |', '|---|---|---|', '| AC1 | 1 | test |', '', '## Implementation', '', '### Layer 1 — it', '', 'Do it.', '', '## Do not run', '', 'Nothing.', '', '## Verification criteria', '', '```bash', 'node --test', '```', ''].join('\n');
const ids = new Set(['US-005']);

test('planned needs a plan file for this item, matched on the number and not the padding', () => {
  const none = stagePreconditions({ targetStage: 'planned', itemId: 'US-005', raw: '', cfg, ids, fileExists: () => true, readdir: () => ['US-009_other_plan.md'], readFile: () => goodPlan });
  assert.match(none[0], /no plan found/);
  const ok = stagePreconditions({ targetStage: 'planned', itemId: 'US-005', raw: '', cfg, ids, fileExists: () => true, readdir: () => ['US-5_x_plan.md'], readFile: () => goodPlan });
  assert.deepEqual(ok, []);
});

test('planned reports what is wrong with an invalid plan', () => {
  const bad = stagePreconditions({ targetStage: 'planned', itemId: 'US-005', raw: '', cfg, ids, fileExists: () => true, readdir: () => ['US-005_x_plan.md'], readFile: () => goodPlan.replace('## Do not run', '## Other') });
  assert.ok(bad.some((p) => /missing required section "## Do not run"/.test(p)));
  const missingDir = stagePreconditions({ targetStage: 'planned', itemId: 'US-005', raw: '', cfg, ids, fileExists: () => false });
  assert.match(missingDir[0], /no plan found/);
});

test('code-complete needs every criterion ticked and covered', () => {
  const item = (box) => ['---', 'id: US-005', '---', '', '## Acceptance Criteria', '', `- [${box}] works`, '', '  ```gherkin', '  Scenario: works', '    Given a', '  ```', ''].join('\n');
  assert.match(stagePreconditions({ targetStage: 'code-complete', itemId: 'US-005', raw: item(' '), cfg, ids })[0], /not ticked/);
  assert.deepEqual(stagePreconditions({ targetStage: 'code-complete', itemId: 'US-005', raw: item('x'), cfg, ids }), []);
});

test('other stages have no file preconditions', () => {
  for (const s of ['reviewed', 'building', '']) assert.deepEqual(stagePreconditions({ targetStage: s, itemId: 'US-005', raw: '', cfg, ids }), []);
});
