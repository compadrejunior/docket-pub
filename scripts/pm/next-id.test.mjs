import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { idsFromPaths, idsFromBranchNames } from './next-id.mjs';

const SCRIPT = resolve(import.meta.dirname, 'next-id.mjs');
const P = ['US', 'BUG', 'TK'];
const git = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); };

test('ids come from the leading id in a story or plan file name', () => {
  const ids = idsFromPaths(['docs/stories/1. TODO/US-003_add_csv.md', 'docs/plans/BUG-012_crash_plan.md', 'docs/stories/2. DOING/tk-7_chore.md', 'docs/stories/1. TODO/NOTES.md', 'docs/stories/1. TODO/not-US-9_x.md', 'C:\\work\\docs\\stories\\US-040_a.md'], P);
  assert.deepEqual([...ids].sort(), ['BUG-012', 'TK-7', 'US-003', 'US-040']);
});

test('ids come from branch names, in any common layout, and never from the middle of a word', () => {
  const ids = idsFromBranchNames(['feature/us-12-export', 'fix/BUG-3', 'origin/chore/tk-45_deps', 'main', 'focus-12', 'feature/crush-7', 'us-5'], P);
  assert.deepEqual([...ids].sort(), ['BUG-3', 'TK-45', 'US-12', 'US-5']);
});

test('a number longer than the id is read whole, not truncated', () => {
  assert.deepEqual([...idsFromBranchNames(['feature/us-123456-x'], P)], ['US-123456']);
});

// ---- end to end, in a real repository ---------------------------------------------------------------

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'docket-nextid-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@example.com');
  git(dir, 'config', 'user.name', 'tester');
  for (const f of ['1. TODO', '2. DOING', '3. DONE', '4. ARCHIVED']) mkdirSync(join(dir, 'docs', 'stories', f), { recursive: true });
  mkdirSync(join(dir, 'docs', 'plans'), { recursive: true });
  const story = (folder, name, id) => writeFileSync(join(dir, 'docs', 'stories', folder, name), `---\nid: ${id}\ntype: story\n---\n# ${id}\n`);
  story('3. DONE', 'US-001_a.md', 'US-001');
  story('1. TODO', 'US-002_b.md', 'US-002');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  const next = (type) => spawnSync(process.execPath, [SCRIPT, type], { cwd: dir, encoding: 'utf8' });
  return { dir, story, next, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('the next id follows the highest id in the working tree', () => {
  const p = project();
  try {
    assert.equal(p.next('story').stdout.trim(), 'US-003');
    assert.equal(p.next('bug').stdout.trim(), 'BUG-001');
    assert.equal(p.next('task').stdout.trim(), 'TK-001');
  } finally { p.cleanup(); }
});

test('an id that exists only as a file on another branch is taken', () => {
  const p = project();
  try {
    git(p.dir, 'switch', '-qc', 'feature/elsewhere');
    p.story('1. TODO', 'US-007_other.md', 'US-007');
    git(p.dir, 'add', '-A');
    git(p.dir, 'commit', '-qm', 'an item on another branch');
    git(p.dir, 'switch', '-q', 'main');
    assert.equal(p.next('story').stdout.trim(), 'US-008', 'US-007 lives only on feature/elsewhere');
  } finally { p.cleanup(); }
});

test('an id a branch is already named for is taken, even with no file for it yet', () => {
  const p = project();
  try {
    git(p.dir, 'branch', 'feature/us-12-export');
    assert.equal(p.next('story').stdout.trim(), 'US-013');
  } finally { p.cleanup(); }
});

test('an id mentioned only in prose does not count', () => {
  const p = project();
  try {
    writeFileSync(join(p.dir, 'docs', 'README.md'), 'An example id is US-999, and BUG-500 is another. See also TK-77.');
    mkdirSync(join(p.dir, 'docs', 'decisions'));
    writeFileSync(join(p.dir, 'docs', 'decisions', 'ADR-0001.md'), 'Related items: US-888');
    git(p.dir, 'add', '-A');
    git(p.dir, 'commit', '-qm', 'prose');
    assert.equal(p.next('story').stdout.trim(), 'US-003');
    assert.equal(p.next('bug').stdout.trim(), 'BUG-001');
  } finally { p.cleanup(); }
});

test('a plan file counts, and so does a frontmatter id that no longer matches its file name', () => {
  const p = project();
  try {
    writeFileSync(join(p.dir, 'docs', 'plans', 'US-020_x_plan.md'), '---\nitem: US-020\n---\n');
    p.story('1. TODO', 'renamed.md', 'US-030');
    assert.equal(p.next('story').stdout.trim(), 'US-031');
  } finally { p.cleanup(); }
});

test('outside a git repository it still answers from the working tree, with a warning', () => {
  const dir = mkdtempSync(join(tmpdir(), 'docket-nextid-nogit-'));
  try {
    mkdirSync(join(dir, 'docs', 'stories', '1. TODO'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'stories', '1. TODO', 'US-004_a.md'), '---\nid: US-004\n---\n');
    const r = spawnSync(process.execPath, [SCRIPT, 'story'], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), 'US-005');
    assert.match(r.stderr, /git is unavailable/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an unknown type is a usage error', () => {
  const p = project();
  try {
    const r = p.next('milestone');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /usage/);
  } finally { p.cleanup(); }
});
