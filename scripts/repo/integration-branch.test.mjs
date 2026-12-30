import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const SCRIPTS = resolve(import.meta.dirname, '..');

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'docket-integration-'));
  const sh = (...args) => { const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); };
  const node = (script, ...args) => spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { cwd: dir, encoding: 'utf8' });
  const write = (path, text) => { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), text); };
  const story = (folder) => write(`docs/stories/${folder}/US-001_a.md`, '---\nid: US-001\ntitle: A\nparent: EP-001\nsize: S\n---\n');
  write('docs/epics/EP-001_a.md', '---\nid: EP-001\ntitle: Big\nintegration_branch: epic/big\n---\n');
  write('docket.config.json', JSON.stringify({ repository: { baseBranch: 'main' }, gates: { stacks: [{ name: 'app', paths: ['src/**'] }], reviewers: [] } }));
  write('src/a.js', 'one');
  story('1. TODO');
  sh('init', '-q', '-b', 'main'); sh('config', 'user.email', 't@example.com'); sh('config', 'user.name', 't');
  sh('add', '-A'); sh('commit', '-qm', 'base');
  sh('remote', 'add', 'origin', 'https://github.com/example/example.git');
  sh('switch', '-qc', 'epic/big'); write('src/b.js', 'earlier item'); sh('add', '-A'); sh('commit', '-qm', 'earlier');
  sh('switch', '-qc', 'feature/us-1-a'); write('src/a.js', 'two'); sh('commit', '-qam', 'work');
  const pr = (...args) => node('repo/open-pr.mjs', '--title', 't', '--dry-run', ...args);
  return { dir, sh, node, write, story, pr, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('an item of the epic is compared with, and opens into, the integration branch', () => {
  const r = repo();
  try {
    const scope = r.node('sdlc/gate.mjs', 'scope');
    assert.match(scope.stdout, /base: epic\/big/);
    assert.match(scope.stdout, /changed files: 1\n/);
    assert.match(r.pr().stdout, /feature\/us-1-a → epic\/big/);
    assert.match(r.pr('--base', 'main').stderr, /merges through "epic\/big"/);
  } finally { r.cleanup(); }
});

test('a missing integration branch is unknown, never an empty change', () => {
  const r = repo();
  try {
    r.sh('branch', '-qD', 'epic/big');
    assert.match(r.node('sdlc/gate.mjs', 'scope').stdout, /none found for "epic\/big"/);
  } finally { r.cleanup(); }
});

test('the epic reaches the base branch only when none of its items is open', () => {
  const r = repo();
  try {
    r.sh('switch', '-q', 'epic/big');
    assert.match(r.pr().stderr, /still has open items: US-001/);
    rmSync(join(r.dir, 'docs/stories/1. TODO/US-001_a.md'));
    r.story('3. DONE');
    assert.match(r.pr().stdout, /epic\/big → main/);
  } finally { r.cleanup(); }
});

test('nothing is committed by a transition on the integration branch', () => {
  const r = repo();
  try {
    r.sh('switch', '-q', 'epic/big');
    assert.match(r.node('pm/item-transition.mjs', 'US-001', '--stage', 'reviewed', '--commit').stderr, /integration branch/);
  } finally { r.cleanup(); }
});
