import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  globToRegExp, matchesAny, fingerprint, touchedStacks, itemIdFromBranch, parseLcov, checkCoverage, verifyShip, stackKey, branchKey,
  normalizeId, itemIdFromPlanFile,
} from './gate-lib.mjs';

test('globs: ** crosses directories, * does not', () => {
  assert.ok(globToRegExp('src/**').test('src/a/b/c.js'));
  assert.ok(globToRegExp('src/**/*.js').test('src/x.js'));
  assert.ok(globToRegExp('src/*.js').test('src/x.js'));
  assert.ok(!globToRegExp('src/*.js').test('src/a/x.js'));
  assert.ok(!globToRegExp('src/**').test('lib/x.js'));
  assert.ok(globToRegExp('a.b').test('a.b') && !globToRegExp('a.b').test('aXb'));
  assert.ok(matchesAny('docs/x.md', ['src/**', 'docs/**']));
});

test('a stack owns only the files its globs match', () => {
  const stacks = [{ name: 'app', paths: ['src/**'] }, { name: 'infra', paths: ['infra/**'] }];
  const t = touchedStacks(stacks, ['src/a.js', 'README.md']);
  assert.equal(t.length, 1);
  assert.equal(t[0].stack.name, 'app');
  assert.deepEqual(t[0].files, ['src/a.js']);
});

test('fingerprint changes when content changes, a file is added, or a file is deleted', () => {
  const fs = { 'a.js': 'one', 'b.js': 'two' };
  const read = (p) => { if (!(p in fs)) throw new Error('gone'); return fs[p]; };
  const base = fingerprint('', ['a.js', 'b.js'], read);
  assert.equal(base, fingerprint('', ['b.js', 'a.js'], read), 'order must not matter');
  fs['a.js'] = 'one!';
  const edited = fingerprint('', ['a.js', 'b.js'], read);
  assert.notEqual(base, edited);
  assert.notEqual(edited, fingerprint('', ['a.js', 'b.js', 'c.js'], read), 'a new file changes it');
  delete fs['b.js'];
  assert.notEqual(edited, fingerprint('', ['a.js', 'b.js'], read), 'a deleted file changes it');
});

test('itemIdFromBranch is permissive about branch naming', () => {
  const p = ['US', 'BUG', 'TK'];
  assert.equal(itemIdFromBranch('feature/us-12-export', p), 'US-12');
  assert.equal(itemIdFromBranch('bug/BUG-007_crash', p), 'BUG-007');
  assert.equal(itemIdFromBranch('US-3', p), 'US-3');
  assert.equal(itemIdFromBranch('main', p), null);
  assert.equal(itemIdFromBranch('focus-12', p), null, 'a prefix inside a longer word is not an id');
});

test('git-derived file lists never include the gate state directory', async () => {
  // changedFiles shells out to git, so exercise it against this very repository: whatever it returns
  // must not contain .claude/state, even when that directory holds untracked files.
  const { changedFiles } = await import('./gate-lib.mjs');
  const { files } = changedFiles(process.cwd(), 'master');
  assert.ok(files.every((f) => !f.startsWith('.claude/state/')));
});

test('ids compare by prefix and number, not padding, so a branch finds its plan', () => {
  assert.equal(normalizeId('US-005'), 'US-5');
  assert.equal(normalizeId('us-5'), 'US-5');
  assert.equal(normalizeId('US-0005'), 'US-5');
  assert.equal(normalizeId('BUG-12'), 'BUG-12');
  assert.equal(normalizeId('nonsense'), null);
  assert.equal(itemIdFromPlanFile('US-005_csv_export_plan.md'), 'US-5');
  assert.equal(itemIdFromPlanFile('README.md'), null);
  assert.equal(normalizeId(itemIdFromBranch('feature/us-5-export', ['US'])), itemIdFromPlanFile('US-005_x_plan.md'));
});

const LCOV =['SF:src/a.js', 'LF:10', 'LH:10', 'BRF:4', 'BRH:4', 'end_of_record', 'SF:src/b.js', 'LF:10', 'LH:5', 'BRF:0', 'BRH:0', 'end_of_record'].join('\n');

test('coverage: below the minimum fails, a file missing from the report fails, no branches is 100%', () => {
  const lcov = parseLcov(LCOV);
  assert.deepEqual(checkCoverage(lcov, ['src/a.js'], 90), []);
  assert.match(checkCoverage(lcov, ['src/b.js'], 90)[0], /line coverage 50\.0% is below 90%/);
  assert.match(checkCoverage(lcov, ['src/c.js'], 90)[0], /not in the coverage report/);
});

const CFG = (extra = {}) => ({ gates: { enforce: true, stacks: [{ name: 'app', paths: ['src/**'], unit: 'npm test' }], reviewers: ['code-reviewer', 'plan-conformance-reviewer'], ...extra } });
const ctx = (state, extra = {}) => ({ cfg: CFG(), state, files: ['src/a.js'], hashes: { app: 'H1' }, branchHash: 'B1', itemId: null, planExists: false, ...extra });
const approved = { [stackKey('app', 'H1')]: { unit: { status: 'PASS' }, verdicts: { 'code-reviewer': { verdict: 'APPROVE' } } } };

test('verify: nothing configured, or nothing touched, enforces nothing', () => {
  assert.equal(verifyShip({ ...ctx({}), cfg: CFG({ stacks: [] }) }).ok, true);
  assert.equal(verifyShip(ctx({}, { files: ['README.md'] })).ok, true);
});

test('verify: an unrecorded change is blocked with reasons for the unit gate and the reviewer', () => {
  const r = verifyShip(ctx({}));
  assert.equal(r.ok, false);
  assert.equal(r.reasons.length, 2);
  assert.match(r.reasons.join('\n'), /unit gate is "not run"/);
  assert.match(r.reasons.join('\n'), /code-reviewer verdict is "not run"/);
});

test('verify: PASS plus an approving verdict on the current content is ready', () => {
  assert.equal(verifyShip(ctx(approved)).ok, true);
  const withComments = { [stackKey('app', 'H1')]: { unit: { status: 'PASS' }, verdicts: { 'code-reviewer': { verdict: 'APPROVE_WITH_COMMENTS' } } } };
  assert.equal(verifyShip(ctx(withComments)).ok, true);
});

test('verify: an edit changes the hash, so earlier approvals no longer count', () => {
  const r = verifyShip({ ...ctx(approved), hashes: { app: 'H2' } });
  assert.equal(r.ok, false);
  assert.match(r.reasons[0], /"not run"/);
});

test('verify: REQUEST_CHANGES and a failing unit gate both block', () => {
  const bad = { [stackKey('app', 'H1')]: { unit: { status: 'FAIL' }, verdicts: { 'code-reviewer': { verdict: 'REQUEST_CHANGES' } } } };
  assert.equal(verifyShip(ctx(bad)).reasons.length, 2);
});

test('verify: a branch with a plan also needs CONFORMS on the current branch content', () => {
  const withPlan = ctx(approved, { itemId: 'US-3', planExists: true });
  assert.match(verifyShip(withPlan).reasons.join('\n'), /plan-conformance-reviewer verdict is "not run"/);
  const ok = { ...approved, [branchKey('B1')]: { verdicts: { 'plan-conformance-reviewer': { verdict: 'CONFORMS' } } } };
  assert.equal(verifyShip(ctx(ok, { itemId: 'US-3', planExists: true })).ok, true);
  const noPlan = ctx(approved, { itemId: 'US-3', planExists: false });
  assert.equal(verifyShip(noPlan).ok, true, 'no plan, nothing to conform to');
});

test('verify: a stack with no unit command does not demand a unit gate', () => {
  const cfg = { gates: { enforce: true, stacks: [{ name: 'app', paths: ['src/**'] }], reviewers: [] } };
  assert.equal(verifyShip({ ...ctx({}), cfg }).ok, true);
});
