import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { capabilityStatus, validateEpics } from '../lib/epics.mjs';

const of = (...statuses) => capabilityStatus(statuses.map((status) => ({ status })));

test('an epic status is what its stories add up to, ignoring archived ones', () => {
  assert.equal(of(), 'No stories');
  assert.equal(of('archived'), 'No stories');
  assert.equal(of('done', 'done', 'archived'), 'Shipped');
  assert.equal(of('done', 'doing', 'todo'), 'In progress');
  assert.equal(of('done', 'todo'), 'Partial');
  assert.equal(of('todo', 'todo'), 'Not built');
});

test('duplicate titles and an override without a reason are errors', () => {
  const epic = (file, id, title, extra = {}) => ({ file, id, title, hasFrontmatter: true, override: '', reason: '', ...extra });
  assert.deepEqual(validateEpics([epic('a.md', 'EP-001', 'A'), epic('b.md', 'EP-002', 'B')]), []);
  const errors = validateEpics([epic('a.md', 'EP-001', 'A', { override: 'Shipped' }), epic('b.md', 'EP-001', 'A')]).join('\n');
  for (const expected of [/needs a status_reason/, /id "EP-001" is already used/, /title "A" is already used/]) assert.match(errors, expected);
});

function legacy(epic = 'Core Workflow') {
  const dir = mkdtempSync(join(tmpdir(), 'docket-epics-'));
  mkdirSync(join(dir, 'docs', 'stories', '1. TODO'), { recursive: true });
  mkdirSync(join(dir, 'docs', 'project'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'project', 'epics.md'), '| # | Epic | Capability | Status |\n|---|---|---|---|\n| 1 | Onboarding | Getting in | Done |\n| 2 | Core Workflow | The "main" thing | In progress |\n');
  const story = join(dir, 'docs', 'stories', '1. TODO', 'US-001_a.md');
  writeFileSync(story, `---\nid: US-001\ntitle: A\nepic: ${epic}\nsize: S\npriority: low\nmvp: no\n---\n\nbody epic: untouched\n`);
  const run = (script, ...args) => spawnSync(process.execPath, [resolve(import.meta.dirname, script), ...args], { cwd: dir, encoding: 'utf8' });
  return { dir, story, run, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('migration writes one file per epic, rewrites only the frontmatter line and leaves a valid backlog', () => {
  const p = legacy();
  try {
    assert.match(p.run('generate-dashboard.mjs').stderr, /migrate-epics/);
    assert.equal(p.run('migrate-epics.mjs', '--dry-run').status, 0);
    assert.equal(existsSync(join(p.dir, 'docs', 'epics')), false);
    const r = p.run('migrate-epics.mjs');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(readdirSync(join(p.dir, 'docs', 'epics')).sort(), ['EP-001_onboarding.md', 'EP-002_core_workflow.md']);
    const story = readFileSync(p.story, 'utf8');
    assert.match(story, /^parent: EP-002$/m);
    assert.match(story, /body epic: untouched/);
    assert.match(readFileSync(join(p.dir, 'docs', 'epics', 'EP-002_core_workflow.md'), 'utf8'), /Status recorded in epics\.md before the migration: In progress/);
    const gen = p.run('generate-dashboard.mjs');
    assert.equal(gen.status, 0, gen.stderr);
    assert.equal(p.run('check-docs.mjs').status, 0);
    assert.match(readFileSync(join(p.dir, 'docs', 'project', 'DASHBOARD.md'), 'utf8'), /\| Core Workflow \| Not built \|/);
    assert.equal(p.run('next-id.mjs', 'epic').stdout.trim(), 'EP-003');
    assert.match(p.run('migrate-epics.mjs').stderr, /nothing to migrate/);
  } finally { p.cleanup(); }
});

test('migration writes nothing when a story names an unknown epic', () => {
  const p = legacy('Nowhere');
  try {
    const r = p.run('migrate-epics.mjs');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /US-001_a\.md: epic "Nowhere"/);
    assert.equal(existsSync(join(p.dir, 'docs', 'epics')), false);
  } finally { p.cleanup(); }
});
