import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  changedFiles, resolveBase, fingerprint, verifyShip, touchedStacks, mutateState, readState, parseLcov, checkCoverage, coverageCandidates, stackOwns,
} from './gate-lib.mjs';

const sh = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout; };

/** A repository with one commit on `main` and a feature branch checked out. */
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'docket-gate-'));
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 't@example.com');
  sh(dir, 'config', 'user.name', 'tester');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'a.js'), 'one');
  writeFileSync(join(dir, 'README.md'), 'readme');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-qm', 'base');
  sh(dir, 'switch', '-qc', 'feature/us-1-x');
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a committed change on the branch is seen against the base', () => {
  const r = repo();
  try {
    writeFileSync(join(r.dir, 'src', 'a.js'), 'two');
    sh(r.dir, 'commit', '-qam', 'change');
    const c = changedFiles(r.dir, 'main');
    assert.deepEqual(c.files, ['src/a.js']);
    assert.equal(c.base, 'main');
    assert.equal(c.baseMissing, false);
  } finally { r.cleanup(); }
});

test('a missing base is reported, never read as "nothing changed", and the gate fails closed on it', () => {
  const r = repo();
  try {
    writeFileSync(join(r.dir, 'src', 'a.js'), 'two');
    sh(r.dir, 'commit', '-qam', 'change');
    const c = changedFiles(r.dir, 'develop');
    assert.equal(c.baseMissing, true);
    assert.deepEqual(c.files, [], 'the committed change is invisible, which is exactly why the caller must not trust this');
    const cfg = { repository: { baseBranch: 'develop' }, gates: { stacks: [{ name: 'app', paths: ['src/**'], unit: 'x' }], reviewers: [] } };
    const v = verifyShip({ cfg, state: {}, files: c.files, hashes: { app: 'h' }, branchHash: 'b', itemId: null, planExists: false, baseMissing: true });
    assert.equal(v.ok, false);
    assert.match(v.reasons[0], /cannot tell what this branch changed/);
    assert.match(v.reasons[0], /"develop"/);
  } finally { r.cleanup(); }
});

test('the upstream is the last fallback for a base that does not exist locally', () => {
  const r = repo();
  const remote = mkdtempSync(join(tmpdir(), 'docket-gate-remote-'));
  try {
    sh(remote, 'init', '-q', '--bare');
    sh(r.dir, 'remote', 'add', 'origin', remote);
    sh(r.dir, 'push', '-q', '-u', 'origin', 'feature/us-1-x');
    assert.equal(resolveBase(r.dir, 'develop'), '@{upstream}');
    assert.equal(resolveBase(r.dir, 'main'), 'main', 'the configured branch wins when it exists');
  } finally { r.cleanup(); rmSync(remote, { recursive: true, force: true }); }
});

test('non-ASCII file names are listed unquoted, match their stack, and change the fingerprint when edited', () => {
  const r = repo();
  try {
    writeFileSync(join(r.dir, 'src', 'café.js'), 'v1');
    sh(r.dir, 'add', '-A');
    sh(r.dir, 'commit', '-qm', 'accent');
    const first = changedFiles(r.dir, 'main').files;
    assert.deepEqual(first, ['src/café.js']);
    const stacks = [{ name: 'app', paths: ['src/**'] }];
    assert.equal(touchedStacks(stacks, first).length, 1, 'the name must match src/**');
    const before = fingerprint(r.dir, first);
    writeFileSync(join(r.dir, 'src', 'café.js'), 'v2');
    assert.notEqual(before, fingerprint(r.dir, changedFiles(r.dir, 'main').files), 'an edit must change the fingerprint');
  } finally { r.cleanup(); }
});

test('a rename lists both the old and the new path', () => {
  const r = repo();
  try {
    sh(r.dir, 'mv', 'src/a.js', 'src/b.js');
    sh(r.dir, 'commit', '-qm', 'rename');
    assert.deepEqual(changedFiles(r.dir, 'main').files, ['src/a.js', 'src/b.js']);
  } finally { r.cleanup(); }
});

test('untracked files count, and the gate state directory never does', () => {
  const r = repo();
  try {
    writeFileSync(join(r.dir, 'src', 'new.js'), 'x');
    mkdirSync(join(r.dir, '.claude', 'state'), { recursive: true });
    writeFileSync(join(r.dir, '.claude', 'state', 'gates.json'), '{}');
    assert.deepEqual(changedFiles(r.dir, 'main').files, ['src/new.js']);
  } finally { r.cleanup(); }
});

test('being on the base branch is flagged', () => {
  const r = repo();
  try {
    sh(r.dir, 'switch', '-q', 'main');
    assert.equal(changedFiles(r.dir, 'main').onBase, true);
    sh(r.dir, 'switch', '-q', 'feature/us-1-x');
    assert.equal(changedFiles(r.dir, 'main').onBase, false);
  } finally { r.cleanup(); }
});

// ---- pure pieces ---------------------------------------------------------------------------------

test('a stack ignores files its exclude globs name, so build output cannot invalidate a result', () => {
  const stack = { name: 'app', paths: ['src/**'], exclude: ['src/**/generated/**', 'src/**/*.snap'] };
  assert.equal(stackOwns(stack, 'src/a.js'), true);
  assert.equal(stackOwns(stack, 'src/x/generated/api.js'), false);
  assert.equal(stackOwns(stack, 'src/x/a.snap'), false);
  assert.equal(touchedStacks([stack], ['src/x/generated/api.js']).length, 0);
});

test('coverage candidates skip deleted files, docs, config, tests and excluded paths', () => {
  const stack = { coverageExclude: ['src/vendor/**'] };
  const exists = (f) => f !== 'src/gone.js';
  const files = ['src/a.js', 'src/gone.js', 'src/README.md', 'src/config.json', 'src/a.test.js', 'test/b.js', 'src/vendor/x.js'];
  assert.deepEqual(coverageCandidates(files, stack, exists), ['src/a.js']);
});

test('coverage matches paths exactly: another index.js can never stand in', () => {
  const lcov = parseLcov(['SF:src/other/index.js', 'LF:10', 'LH:1', 'end_of_record', 'SF:src/a/index.js', 'LF:10', 'LH:10', 'end_of_record'].join('\n'));
  assert.deepEqual(checkCoverage(lcov, ['src/a/index.js'], 90), []);
  const only = parseLcov(['SF:src/other/index.js', 'LF:10', 'LH:10', 'end_of_record'].join('\n'));
  assert.match(checkCoverage(only, ['src/a/index.js'], 90)[0], /not in the coverage report/);
});

test('coverage paths are normalised: leading ./, absolute repo root and a package prefix', () => {
  const lcov = parseLcov(['SF:./src/a.js', 'LF:2', 'LH:2', 'end_of_record', 'SF:C:\\work\\repo\\src\\b.js', 'LF:2', 'LH:2', 'end_of_record', 'SF:c.js', 'LF:2', 'LH:2', 'end_of_record'].join('\n'));
  assert.deepEqual(checkCoverage(lcov, ['src/a.js', 'src/b.js'], 90, { cwd: 'C:/work/repo' }), []);
  assert.deepEqual(checkCoverage(lcov, ['pkg/c.js'], 90, { prefix: 'pkg/' }), []);
});

test('state written through mutateState keeps what another run recorded in the meantime', () => {
  const dir = mkdtempSync(join(tmpdir(), 'docket-state-'));
  try {
    mutateState(dir, (s) => { s['a:1'] = { unit: { status: 'PASS' } }; });
    // A second run read nothing before the slow work, so it merges rather than overwrites.
    mutateState(dir, (s) => { s['b:2'] = { unit: { status: 'PASS' } }; });
    assert.deepEqual(Object.keys(readState(dir)).sort(), ['a:1', 'b:2']);
    const leftovers = readdirSync(join(dir, '.claude', 'state')).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(leftovers, [], 'the temporary file must be renamed away');
    assert.ok(existsSync(join(dir, '.claude', 'state', 'gates.json')));
    assert.equal(JSON.parse(readFileSync(join(dir, '.claude', 'state', 'gates.json'), 'utf8'))['a:1'].unit.status, 'PASS');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const CFG = (extra = {}) => ({ repository: { baseBranch: 'main' }, gates: { enforce: true, stacks: [{ name: 'app', paths: ['src/**'], unit: 'x' }], reviewers: ['code-reviewer', 'plan-conformance-reviewer'], ...extra } });

test('verify warns when the branch name has no item id, and when you are on the base branch', () => {
  const base = { cfg: CFG(), state: {}, files: ['src/a.js'], hashes: { app: 'h' }, branchHash: 'b', itemId: null, planExists: false };
  const v = verifyShip(base);
  assert.ok(v.warnings.some((w) => /no item id|carries no item id/.test(w)));
  assert.ok(verifyShip({ ...base, onBase: true }).warnings.some((w) => /on the base branch "main"/.test(w)));
  assert.equal(verifyShip({ ...base, itemId: 'US-1', planExists: false }).warnings.length, 0);
});
