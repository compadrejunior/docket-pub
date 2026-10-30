import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const SCRIPT = resolve(import.meta.dirname, 'open-pr.mjs');
const git = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); };

/** A repo on a feature branch with one committed change under a configured stack, and a GitHub-looking origin. */
function repo(gates) {
  const dir = mkdtempSync(join(tmpdir(), 'docket-openpr-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@example.com');
  git(dir, 'config', 'user.name', 'tester');
  git(dir, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'a.js'), 'one');
  writeFileSync(join(dir, 'docket.config.json'), JSON.stringify({ repository: { baseBranch: 'main' }, gates }));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  git(dir, 'switch', '-qc', 'feature/us-1-x');
  writeFileSync(join(dir, 'src', 'a.js'), 'two');
  git(dir, 'commit', '-qam', 'change');
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const STACKS = [{ name: 'app', paths: ['src/**'], unit: 'node -e "process.exit(0)"' }];

/**
 * The script must never reach a real `gh pr create` from a test. These tests point gh at an empty
 * config directory and strip every token variable, so `gh auth status` fails and the script prints
 * the manual comparison URL instead. Each test that gets past the gate asserts that is what happened.
 */
const isolatedEnv = (ghDir) => {
  const env = { ...process.env, GH_CONFIG_DIR: ghDir };
  for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete env[k];
  return env;
};
const run = (dir, ...extra) => {
  const ghDir = mkdtempSync(join(tmpdir(), 'docket-gh-empty-'));
  try {
    return spawnSync(process.execPath, [SCRIPT, '--title', 't', '--base', 'main', '--head', 'feature/us-1-x', ...extra], { cwd: dir, encoding: 'utf8', env: isolatedEnv(ghDir) });
  } finally { rmSync(ghDir, { recursive: true, force: true }); }
};

test('with enforcement on, an unmet gate stops the pull request before anything is opened', () => {
  const r = repo({ enforce: true, stacks: STACKS, reviewers: ['code-reviewer'] });
  try {
    const out = run(r.dir);
    assert.equal(out.status, 1);
    assert.match(out.stderr, /the gates are not satisfied, so no pull request was opened/);
    assert.match(out.stderr, /unit gate is "not run"/);
  } finally { r.cleanup(); }
});

test('with enforcement off, the same unmet gate only warns and the script carries on', () => {
  const r = repo({ enforce: false, stacks: STACKS, reviewers: ['code-reviewer'] });
  try {
    const out = run(r.dir);
    assert.doesNotMatch(out.stderr, /no pull request was opened/);
    assert.match(out.stdout, /gates are not enforced here/);
    assert.match(out.stdout, /gh CLI missing or not authenticated/, 'the test must never reach a real gh pr create');
    assert.equal(out.status, 0);
  } finally { r.cleanup(); }
});

test('a dry run is never gated, because it opens nothing', () => {
  const r = repo({ enforce: true, stacks: STACKS, reviewers: ['code-reviewer'] });
  try {
    const out = run(r.dir, '--dry-run');
    assert.equal(out.status, 0);
    assert.match(out.stdout, /dry run/);
  } finally { r.cleanup(); }
});

test('with no stacks configured there is nothing to enforce', () => {
  const r = repo({ enforce: true, stacks: [], reviewers: [] });
  try {
    const out = run(r.dir);
    assert.doesNotMatch(out.stderr, /gates are not satisfied/);
    assert.match(out.stdout, /gh CLI missing or not authenticated/, 'the test must never reach a real gh pr create');
    assert.equal(out.status, 0);
  } finally { r.cleanup(); }
});
