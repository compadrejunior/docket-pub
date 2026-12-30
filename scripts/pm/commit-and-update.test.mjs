import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const item = (id) => `---\nid: ${id}\ntitle: "T ${id}"\nparent: EP-001\nsize: S\npriority: medium\nmvp: no\nstarted:\ncompleted:\ndate_confidence: approx\n---\n\n# ${id}\n`;

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'docket-commit-'));
  const sh = (...args) => { const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout; };
  const node = (script, ...args) => spawnSync(process.execPath, [resolve(import.meta.dirname, script), ...args], { cwd: dir, encoding: 'utf8' });
  for (const f of ['1. TODO', '2. DOING', '3. DONE', '4. ARCHIVED']) mkdirSync(join(dir, 'docs', 'stories', f), { recursive: true });
  mkdirSync(join(dir, 'docs', 'project'), { recursive: true });
  mkdirSync(join(dir, 'docs', 'epics'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'epics', 'EP-001_a.md'), '---\nid: EP-001\ntitle: Reporting\n---\n');
  writeFileSync(join(dir, 'docs', 'stories', '1. TODO', 'US-001_a.md'), item('US-001'));
  writeFileSync(join(dir, 'docs', 'stories', '1. TODO', 'US-002_b.md'), item('US-002'));
  assert.equal(node('generate-dashboard.mjs').status, 0);
  sh('init', '-q', '-b', 'main'); sh('config', 'user.email', 't@example.com'); sh('config', 'user.name', 't');
  sh('add', '-A'); sh('commit', '-qm', 'base');
  return { dir, sh, node, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const review = (r, id, ...extra) => r.node('item-transition.mjs', id, '--stage', 'reviewed', '--commit', ...extra);

test('--commit records the item and the views, and nothing else that was lying around', () => {
  const r = repo();
  try {
    r.sh('switch', '-qc', 'feature/us-1-a');
    writeFileSync(join(r.dir, 'notes.txt'), 'mine');
    r.sh('add', 'notes.txt');
    const out = review(r, 'US-001');
    assert.equal(out.status, 0, out.stderr);
    assert.equal(r.sh('log', '-1', '--format=%s').trim(), 'docs(us-001): reviewed');
    assert.doesNotMatch(r.sh('show', '--name-only', '--format=', 'HEAD'), /notes\.txt/);
    assert.equal(r.sh('status', '--porcelain').trim(), 'A  notes.txt');
  } finally { r.cleanup(); }
});

test('--commit of a move records both sides and leaves nothing staged', () => {
  const r = repo();
  try {
    r.sh('switch', '-qc', 'feature/us-1-a');
    const out = r.node('item-transition.mjs', 'US-001', '--to', 'doing', '--skip', 'test', '--commit');
    assert.equal(out.status, 0, out.stderr);
    assert.equal(r.sh('status', '--porcelain').trim(), '');
    const changed = r.sh('show', '--no-renames', '--name-status', '--format=', 'HEAD');
    assert.match(changed, /D\t"?docs\/stories\/1\. TODO\/US-001_a\.md/);
    assert.match(changed, /A\t"?docs\/stories\/2\. DOING\/US-001_a\.md/);
  } finally { r.cleanup(); }
});

test('--commit is refused on the base branch and beside another uncommitted item', () => {
  const r = repo();
  try {
    assert.match(review(r, 'US-001').stderr, /is the base branch/);
    r.sh('switch', '-qc', 'feature/us-1-a');
    writeFileSync(join(r.dir, 'docs', 'stories', '1. TODO', 'US-002_b.md'), item('US-002') + 'draft\n');
    assert.match(review(r, 'US-001').stderr, /other items[\s\S]*US-002_b\.md/);
    assert.equal(r.sh('status', '--porcelain').trim(), 'M "docs/stories/1. TODO/US-002_b.md"');
  } finally { r.cleanup(); }
});

test('a commit that fails puts every file back', { skip: process.platform === 'win32' }, () => {
  const r = repo();
  try {
    r.sh('switch', '-qc', 'feature/us-1-a');
    const hook = join(r.dir, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\nexit 1\n'); chmodSync(hook, 0o755);
    const out = r.node('item-transition.mjs', 'US-001', '--to', 'doing', '--skip', 'test', '--commit');
    assert.equal(out.status, 1);
    assert.match(out.stderr, /put back/);
    assert.ok(existsSync(join(r.dir, 'docs', 'stories', '1. TODO', 'US-001_a.md')));
    assert.equal(r.sh('status', '--porcelain').trim(), '');
  } finally { r.cleanup(); }
});

test('update-from-base regenerates the views two branches both changed', () => {
  const r = repo();
  try {
    r.sh('switch', '-qc', 'feature/us-1-a');
    assert.equal(review(r, 'US-001').status, 0);
    r.sh('switch', '-q', 'main'); r.sh('switch', '-qc', 'other');
    assert.equal(review(r, 'US-002').status, 0);
    r.sh('switch', '-q', 'main'); r.sh('merge', '-q', '--ff-only', 'other');
    r.sh('switch', '-q', 'feature/us-1-a');
    const out = r.node('update-from-base.mjs');
    assert.equal(out.status, 0, out.stderr + out.stdout);
    assert.match(out.stdout, /regenerated .*backlog\.csv/);
    const csv = readFileSync(join(r.dir, 'docs', 'project', 'metrics', 'backlog.csv'), 'utf8');
    assert.doesNotMatch(csv, /<<<<<<<|>>>>>>>/);
    assert.equal(r.sh('status', '--porcelain').trim(), '');
    assert.match(r.node('update-from-base.mjs').stdout, /already up to date/);
  } finally { r.cleanup(); }
});

test('update-from-base aborts on a conflict in something a person wrote', () => {
  const r = repo();
  try {
    const file = join(r.dir, 'docs', 'stories', '1. TODO', 'US-001_a.md');
    r.sh('switch', '-qc', 'feature/us-1-a');
    writeFileSync(file, item('US-001') + 'ours\n'); r.sh('commit', '-qam', 'ours');
    r.sh('switch', '-q', 'main');
    writeFileSync(file, item('US-001') + 'theirs\n'); r.sh('commit', '-qam', 'theirs');
    r.sh('switch', '-q', 'feature/us-1-a');
    const head = r.sh('rev-parse', 'HEAD');
    const out = r.node('update-from-base.mjs');
    assert.equal(out.status, 1);
    assert.match(out.stderr, /a person wrote[\s\S]*US-001_a\.md/);
    assert.equal(r.sh('rev-parse', 'HEAD'), head);
    assert.equal(r.sh('status', '--porcelain').trim(), '');
  } finally { r.cleanup(); }
});
