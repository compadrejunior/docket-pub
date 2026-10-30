import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateStories, findRestatement } from './validate-stories.mjs';
import { DEFAULT_TYPES } from './item-types.mjs';

const EPICS = new Map([['Reporting', { capability: 'r', status: 'Planned' }]]);
const story = (over = {}) => ({ file: '1. TODO/US-001_a.md', status: 'todo', id: 'US-001', type: 'story', stage: '', title: 't', epic: 'Reporting', size: 'S', priority: 'medium', mvp: 'no', depends_on: [], started: '', completed: '', date_confidence: 'approx', ...over });
const run = (stories, bodies) => validateStories({ stories, epicsMeta: EPICS, itemTypeTable: DEFAULT_TYPES, bodies });

test('a clean story passes', () => {
  const r = run([story()]);
  assert.deepEqual(r.errors, []);
  assert.equal(r.uniqueIds, 1);
});

test('an id whose prefix contradicts its type is an error', () => {
  assert.match(run([story({ id: 'BUG-001' })]).errors[0], /is a bug id but the item says type: story/);
  assert.deepEqual(run([story({ id: 'BUG-001', type: 'bug' })]).errors, []);
  assert.match(run([story({ type: 'epic' })]).errors[0], /not one of/);
});

test('a stage the folder does not allow is an error, and the removed in-review stage is one', () => {
  assert.match(run([story({ stage: 'building' })]).errors[0], /stage "building" is not allowed in TODO/);
  assert.match(run([story({ status: 'doing', file: '2. DOING/US-001_a.md', stage: 'in-review' })]).errors[0], /not allowed in DOING/);
  assert.match(run([story({ status: 'done', file: '3. DONE/US-001_a.md', stage: 'code-complete' })]).errors[0], /this folder takes no stage/);
  assert.deepEqual(run([story({ stage: 'planned' })]).errors, []);
});

test('size, priority, mvp and epic are checked', () => {
  const errors = run([story({ size: 'XXL', priority: 'urgent', mvp: 'maybe', epic: 'Nope' })]).errors.join('\n');
  assert.match(errors, /size "XXL"/);
  assert.match(errors, /priority "urgent"/);
  assert.match(errors, /mvp "maybe"/);
  assert.match(errors, /epic "Nope" is not canonical/);
});

test('two files with the same id are an error in one folder, and across folders', () => {
  const same = run([story(), story({ file: '1. TODO/US-001_b.md' })]).errors.join('\n');
  assert.match(same, /id US-001: 2 files share it/);
  const across = run([story(), story({ file: '3. DONE/US-001_b.md', status: 'done' })]).errors.join('\n');
  assert.match(across, /2 files share it/);
});

test('padding does not hide a collision: US-5 and US-005 are the same id', () => {
  const r = run([story({ id: 'US-5', file: '1. TODO/US-5_a.md' }), story({ id: 'US-005', file: '1. TODO/US-005_b.md' })]);
  assert.match(r.errors.join('\n'), /2 files share it/);
});

test('dependencies must exist, cannot be self, and cannot form a cycle', () => {
  assert.match(run([story({ depends_on: ['US-999'] })]).errors[0], /no story with that id exists/);
  assert.match(run([story({ depends_on: ['US-001'] })]).errors[0], /depends on itself/);
  const a = story({ id: 'US-001', depends_on: ['US-002'] });
  const b = story({ id: 'US-002', file: '1. TODO/US-002_b.md', depends_on: ['US-001'] });
  assert.match(run([a, b]).errors.join('\n'), /dependency cycle/);
});

test('exact dates that are missing, and a completed date outside DONE, warn', () => {
  assert.equal(run([story({ status: 'done', file: '3. DONE/US-001_a.md', date_confidence: 'exact' })]).warnings.length, 2);
  assert.equal(run([story({ completed: '2026-10-01' })]).warnings.length, 1);
});

// ---- the body-restatement rule ----

const table = (...rows) => ['| Field | Value |', '|---|---|', ...rows].join('\n');

test('a body row that restates frontmatter with the same value is rejected', () => {
  const s = story({ stage: 'planned' });
  assert.deepEqual(findRestatement(s, '| Status | To Do |'), { field: 'Status', value: 'To Do' });
  assert.ok(findRestatement(s, '| Stage | planned |'));
  assert.ok(findRestatement(s, '| Type | story |'));
  assert.ok(findRestatement(s, '| **Priority** | Medium |'));
  assert.ok(findRestatement(s, '| Epic | Reporting |'));
  assert.ok(findRestatement(s, '| Size | S |'));
  assert.ok(findRestatement(s, '| Task ID | US-001 |'));
});

test('a row that merely shares a field name with a different value is allowed', () => {
  const s = story();
  assert.equal(findRestatement(s, '| Type | Regression |'), null, 'a bug report describes its own kind of defect');
  assert.equal(findRestatement(s, '| Size | 12 MB |'), null);
  assert.equal(findRestatement(s, '| Status | blocked on design |'), null);
  assert.equal(findRestatement(s, '| Stage | rollout |'), null);
  assert.equal(findRestatement(s, '| Browser | Firefox |'), null);
});

test('dependency rows are always restatements, and a header row is never one', () => {
  assert.ok(findRestatement(story(), '| Depends on | US-002 |'));
  assert.ok(findRestatement(story(), '| Depended by | US-003 |'));
  assert.equal(findRestatement(story(), table('| Type | Regression |')), null);
  assert.equal(findRestatement(story(), '| Status | Chip colour |\n|---|---|\n| Done | green |'), null);
});

test('the Status History table is not mistaken for a restatement', () => {
  const history = ['## Status History', '', '| Date | Status | Notes |', '|---|---|---|', '| 2026-10-30 | DOING (building) | Moved from TODO |'].join('\n');
  assert.equal(findRestatement(story({ status: 'doing' }), history), null);
});

test('bodies are checked through validateStories, and CRLF bodies work too', () => {
  const bodies = new Map([['1. TODO/US-001_a.md', '# t\r\n\r\n| Type | story |\r\n']]);
  assert.match(run([story()], bodies).errors[0], /body re-declares "Type: story"/);
  assert.deepEqual(run([story()], new Map([['1. TODO/US-001_a.md', '# t\n\n| Type | Regression |\n']])).errors, []);
});
