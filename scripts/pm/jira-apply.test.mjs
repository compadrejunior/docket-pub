import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { advanceLocalStory } from './jira-apply.mjs';
import { getField } from '../lib/frontmatter.mjs';

const story = (fields = {}) => {
  const f = { id: 'US-001', title: 'A story', parent: 'EP-001', size: 'S', priority: 'medium', mvp: 'no', started: '', completed: '', date_confidence: 'approx', ...fields };
  return ['---', ...Object.entries(f).map(([k, v]) => (v === '' ? `${k}:` : `${k}: ${v}`)), '---', '', '# A story', ''].join('\n');
};

function project(folder, name, text) {
  const dir = mkdtempSync(join(tmpdir(), 'docket-jira-'));
  for (const f of ['1. TODO', '2. DOING', '3. DONE', '4. ARCHIVED']) mkdirSync(join(dir, 'docs', 'stories', f), { recursive: true });
  mkdirSync(join(dir, 'docs', 'project'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'stories', folder, name), text);
  return { dir, cfg: { dirs: { root: dir, stories: join(dir, 'docs', 'stories') } }, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const item = (file, statusKey) => ({ id: 'US-001', file, statusKey });

test('Jira ahead: a DOING item with a stage moves to DONE keeping its real start date and clearing the stage', () => {
  const p = project('2. DOING', 'US-001_a.md', story({ stage: 'building', started: '2026-07-01', date_confidence: 'exact' }));
  try {
    const moved = advanceLocalStory(p.cfg, item('2. DOING/US-001_a.md', 'doing'), 'done', { dryRun: false, date: '2026-10-30' });
    assert.deepEqual(moved, { from: '2. DOING/US-001_a.md', to: '3. DONE/US-001_a.md' });
    assert.equal(existsSync(join(p.dir, 'docs', 'stories', '2. DOING', 'US-001_a.md')), false);
    const text = readFileSync(join(p.dir, 'docs', 'stories', '3. DONE', 'US-001_a.md'), 'utf8');
    assert.equal(getField(text, 'started'), '2026-07-01', 'a real start date must survive');
    assert.equal(getField(text, 'completed'), '2026-10-30');
    assert.equal(getField(text, 'stage'), '', 'DONE takes no stage, so the validator stays happy');
    assert.equal(getField(text, 'date_confidence'), 'approx', 'the date Jira moved it is a guess');
    assert.match(text, /\| 2026-10-30 \| DONE \| .*Moved by Jira sync/);
  } finally { p.cleanup(); }
});

test('Jira ahead: a TODO item that was only reviewed starts DOING, with a recorded skip and no invented exactness', () => {
  const p = project('1. TODO', 'US-001_a.md', story({ stage: 'reviewed' }));
  try {
    advanceLocalStory(p.cfg, item('1. TODO/US-001_a.md', 'todo'), 'doing', { dryRun: false, date: '2026-10-30' });
    const text = readFileSync(join(p.dir, 'docs', 'stories', '2. DOING', 'US-001_a.md'), 'utf8');
    assert.equal(getField(text, 'started'), '2026-10-30');
    assert.equal(getField(text, 'date_confidence'), 'approx');
    assert.equal(getField(text, 'stage'), 'building');
    assert.match(text, /Skipped steps: Jira is ahead of the repository/);
  } finally { p.cleanup(); }
});

test('Jira ahead never overwrites a file that already sits at the destination', () => {
  const p = project('2. DOING', 'US-001_a.md', story({ stage: 'building' }));
  try {
    writeFileSync(join(p.dir, 'docs', 'stories', '3. DONE', 'US-001_a.md'), 'someone else');
    assert.throws(() => advanceLocalStory(p.cfg, item('2. DOING/US-001_a.md', 'doing'), 'done', { dryRun: false, date: '2026-10-30' }), /already exists/);
    assert.equal(readFileSync(join(p.dir, 'docs', 'stories', '3. DONE', 'US-001_a.md'), 'utf8'), 'someone else');
    assert.equal(existsSync(join(p.dir, 'docs', 'stories', '2. DOING', 'US-001_a.md')), true, 'the source must be untouched');
  } finally { p.cleanup(); }
});

test('Jira ahead in a dry run reports the move and writes nothing', () => {
  const p = project('2. DOING', 'US-001_a.md', story({ stage: 'building' }));
  try {
    const moved = advanceLocalStory(p.cfg, item('2. DOING/US-001_a.md', 'doing'), 'done', { dryRun: true, date: '2026-10-30' });
    assert.equal(moved.to, '3. DONE/US-001_a.md');
    assert.equal(existsSync(join(p.dir, 'docs', 'stories', '2. DOING', 'US-001_a.md')), true);
    assert.equal(existsSync(join(p.dir, 'docs', 'stories', '3. DONE', 'US-001_a.md')), false);
  } finally { p.cleanup(); }
});

test('Jira ahead does nothing for a missing file, an unknown status or an item already there', () => {
  const p = project('2. DOING', 'US-001_a.md', story());
  try {
    assert.equal(advanceLocalStory(p.cfg, item('2. DOING/US-404_x.md', 'doing'), 'done', { dryRun: false }), null);
    assert.equal(advanceLocalStory(p.cfg, item('2. DOING/US-001_a.md', 'doing'), 'nonsense', { dryRun: false }), null);
    assert.equal(advanceLocalStory(p.cfg, item('2. DOING/US-001_a.md', 'doing'), 'doing', { dryRun: false }), null);
  } finally { p.cleanup(); }
});

// ---- the plan for bugs and tasks ------------------------------------------------------------------

const PLAN = resolve(import.meta.dirname, 'jira-plan.mjs');

test('the Jira plan carries each item type, keeps type out of the fingerprint, and leaves the history out of descriptions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'docket-jiraplan-'));
  try {
    for (const f of ['1. TODO', '2. DOING', '3. DONE', '4. ARCHIVED']) mkdirSync(join(dir, 'docs', 'stories', f), { recursive: true });
    mkdirSync(join(dir, 'docs', 'project'), { recursive: true });
    mkdirSync(join(dir, 'docs', 'epics'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'epics', 'EP-001_a.md'), '---\nid: EP-001\ntitle: Reporting\n---\n');
    writeFileSync(join(dir, 'docket.config.json'), JSON.stringify({ jira: { enabled: true, site: 'example.atlassian.net', projectKey: 'DOC' } }));
    const withHistory = story({ id: 'BUG-001', type: 'bug' }) + '\n## Status History\n\n| Date | Status | Notes |\n|---|---|---|\n| 2026-10-30 | TODO | created |\n';
    writeFileSync(join(dir, 'docs', 'stories', '1. TODO', 'BUG-001_crash.md'), withHistory);
    writeFileSync(join(dir, 'docs', 'stories', '1. TODO', 'TK-001_chore.md'), story({ id: 'TK-001', type: 'task' }));
    writeFileSync(join(dir, 'docs', 'stories', '1. TODO', 'US-001_feature.md'), story({ id: 'US-001' }));

    const run = () => JSON.parse(spawnSync(process.execPath, [PLAN, '--json'], { cwd: dir, encoding: 'utf8' }).stdout);
    const plan = run();
    const byId = Object.fromEntries(plan.stories.map((s) => [s.id, s]));
    assert.equal(byId['BUG-001'].type, 'bug');
    assert.equal(byId['TK-001'].type, 'task');
    assert.equal(byId['US-001'].type, 'story');
    assert.deepEqual(plan.issueTypes, { story: 'Story', bug: 'Bug', task: 'Task' });
    assert.ok(!('type' in byId['BUG-001'].fields), 'the type is not content, so it must not be in the fingerprinted fields');
    assert.ok(!byId['BUG-001'].fields.description.includes('Status History'), 'the audit trail stays in git');

    // The same plan with a different history row must hash the same: a stage move must not re-send the description.
    writeFileSync(join(dir, 'docs', 'stories', '1. TODO', 'BUG-001_crash.md'), withHistory + '| 2026-10-31 | TODO (reviewed) | looked at |\n');
    assert.equal(run().stories.find((s) => s.id === 'BUG-001').contentHash, byId['BUG-001'].contentHash);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
