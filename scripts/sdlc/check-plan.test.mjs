import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPlan } from './check-plan.mjs';

const IDS = new Set(['US-001', 'US-002', 'US-003']);
const FENCE = '```';

const plan = ({ fm = {}, scope, commitments, impl, verify } = {}) => {
  const f = { item: 'US-003', stacks: '[app]', weight: 'medium', verification: '[unit]', ...fm };
  return [
    '---', ...Object.entries(f).map(([k, v]) => `${k}: ${v}`), '---', '',
    '# Plan', '',
    '## Scope', '',
    scope ?? ['| Area | Verdict | Notes |', '|---|---|---|', '| app | in scope | the export button |', '| Docs | in scope | README |', '| Tests | in scope | unit |', '| Contracts | out of scope | no API change |'].join('\n'), '',
    '## Uncovered commitments', '',
    commitments ?? 'None.', '',
    '## Implementation', '',
    impl ?? '### Layer 1 — export endpoint\n\nDo the thing.', '',
    '## Do not run', '',
    'Nothing destructive.', '',
    '## Verification criteria', '',
    verify ?? `${FENCE}bash\nnode --test\n${FENCE}`, '',
  ].join('\n');
};

const run = (raw, declaredStacks = ['app']) => checkPlan({ raw, ids: IDS, declaredStacks });

test('a well-formed plan passes with no findings', () => {
  const r = run(plan());
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
});

test('missing frontmatter, unknown item and bad weight are rejected', () => {
  assert.deepEqual(run('# no frontmatter').errors, ['no YAML frontmatter']);
  assert.ok(run(plan({ fm: { item: 'US-999' } })).errors.some((e) => /matches no story/.test(e)));
  assert.ok(run(plan({ fm: { weight: 'enormous' } })).errors.some((e) => /weight/.test(e)));
});

test('a stack the config does not declare is rejected', () => {
  const r = run(plan({ fm: { stacks: '[app, mobile]' } }));
  assert.ok(r.errors.some((e) => /stack "mobile" is not declared/.test(e)));
});

test('when no stacks are declared any stack name is accepted but still needs a Scope row', () => {
  const ok = run(plan(), []);
  assert.deepEqual(ok.errors, []);
  const noRow = run(plan({ fm: { stacks: '[app, worker]' } }), []);
  assert.ok(noRow.errors.some((e) => /no row for "worker"/.test(e)));
});

test('every required section is enforced', () => {
  const raw = plan().replace('## Do not run', '## Something else');
  assert.ok(run(raw).errors.some((e) => /missing required section "## Do not run"/.test(e)));
});

test('scope rows need a valid verdict and out-of-scope rows need a reason', () => {
  const bad = ['| Area | Verdict | Notes |', '|---|---|---|', '| app | maybe | x |', '| Docs | in scope | |', '| Tests | out of scope | |', '| Contracts | in scope | |'].join('\n');
  const errors = run(plan({ scope: bad })).errors.join('\n');
  assert.match(errors, /must say "in scope" or "out of scope", not "maybe"/);
  assert.match(errors, /"Tests" is out of scope but gives no reason/);
});

test('stacks must agree with the Scope table', () => {
  const scope = ['| Area | Verdict | Notes |', '|---|---|---|', '| app | out of scope | later |', '| Docs | in scope | x |', '| Tests | in scope | x |', '| Contracts | in scope | x |'].join('\n');
  assert.ok(run(plan({ scope })).errors.some((e) => /disagrees with the Scope table/.test(e)));
});

test('commitments need a real owner; unowned is a warning, not an error', () => {
  const table = (owner) => ['| Commitment | Owner |', '|---|---|', `| Mobile screen | ${owner} |`].join('\n');
  assert.deepEqual(run(plan({ commitments: table('US-002') })).errors, []);
  assert.ok(run(plan({ commitments: table('US-404') })).errors.some((e) => /not an existing item/.test(e)));
  const flagged = run(plan({ commitments: table('unowned') }));
  assert.deepEqual(flagged.errors, []);
  assert.equal(flagged.warnings.length, 1);
  assert.ok(run(plan({ commitments: 'we will see' })).errors.some((e) => /table of commitments and owners, or the word "None"/.test(e)));
});

test('implementation needs a Layer heading and verification needs a fenced command', () => {
  assert.ok(run(plan({ impl: 'Just do it.' })).errors.some((e) => /Layer N/.test(e)));
  assert.ok(run(plan({ verify: 'Run the tests.' })).errors.some((e) => /fenced code block/.test(e)));
});
