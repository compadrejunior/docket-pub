import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { defaultBranch } from './remote.mjs';

const sh = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout; };

function repo(branch) {
  const dir = mkdtempSync(join(tmpdir(), 'docket-remote-'));
  sh(dir, 'init', '-q', '-b', branch);
  sh(dir, 'config', 'user.email', 't@example.com');
  sh(dir, 'config', 'user.name', 'tester');
  writeFileSync(join(dir, 'README.md'), 'readme');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-qm', 'base');
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('with no origin at all, a local master branch is still found, not assumed to be main', () => {
  const r = repo('master');
  try {
    sh(r.dir, 'switch', '-qc', 'feature/x');
    assert.equal(defaultBranch(r.dir), 'master');
  } finally { r.cleanup(); }
});

test('with no origin at all, a local main branch is found', () => {
  const r = repo('main');
  try {
    sh(r.dir, 'switch', '-qc', 'feature/x');
    assert.equal(defaultBranch(r.dir), 'main');
  } finally { r.cleanup(); }
});

test('origin/HEAD wins over a same-named local branch', () => {
  const r = repo('master');
  const remote = mkdtempSync(join(tmpdir(), 'docket-remote-origin-'));
  try {
    sh(remote, 'init', '-q', '-b', 'trunk', '--bare');
    sh(r.dir, 'remote', 'add', 'origin', remote);
    sh(r.dir, 'push', '-q', 'origin', 'master:trunk');
    sh(r.dir, 'remote', 'set-head', 'origin', 'trunk');
    sh(r.dir, 'fetch', '-q');
    assert.equal(defaultBranch(r.dir), 'trunk');
  } finally { r.cleanup(); rmSync(remote, { recursive: true, force: true }); }
});

test('a repository with none of main/master/develop, locally or remote, falls back to main', () => {
  const r = repo('trunk');
  try {
    sh(r.dir, 'switch', '-qc', 'feature/x');
    assert.equal(defaultBranch(r.dir), 'main');
  } finally { r.cleanup(); }
});
