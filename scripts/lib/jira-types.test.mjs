import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveIssueTypes, issueTypeFor, pickFields } from './jira-types.mjs';

const T = (id, name, extra = {}) => ({ id, name, hierarchyLevel: 0, subtask: false, ...extra });
const NAMES = { story: 'Story', bug: 'Bug', task: 'Task' };

test('each configured name resolves to the project type of that name', () => {
  const r = resolveIssueTypes([T('1', 'Story'), T('2', 'Bug'), T('3', 'Task'), T('9', 'Epic', { hierarchyLevel: 1 })], NAMES);
  assert.deepEqual(r.byType.story, { id: '1', name: 'Story', fallback: false });
  assert.deepEqual(r.byType.bug, { id: '2', name: 'Bug', fallback: false });
  assert.deepEqual(r.byType.task, { id: '3', name: 'Task', fallback: false });
  assert.deepEqual(r.warnings, []);
});

test('matching ignores case and surrounding space', () => {
  const r = resolveIssueTypes([T('1', 'story'), T('2', ' BUG ')], { story: ' Story', bug: 'bug' });
  assert.equal(r.byType.story.id, '1');
  assert.equal(r.byType.bug.id, '2');
});

test('a missing type falls back to the story type and says so', () => {
  const r = resolveIssueTypes([T('1', 'Story'), T('3', 'Task')], NAMES);
  assert.deepEqual(r.byType.bug, { id: '1', name: 'Story', fallback: true });
  assert.equal(r.byType.task.fallback, false);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /no "Bug" issue type, so BUG items are created as Story/);
});

test('epics and sub-tasks never stand in for a story, a bug or a task', () => {
  const r = resolveIssueTypes([T('1', 'Story'), T('4', 'Bug', { subtask: true }), T('5', 'Task', { hierarchyLevel: 1 })], NAMES);
  assert.equal(r.byType.bug.fallback, true, 'a sub-task named Bug does not count');
  assert.equal(r.byType.task.fallback, true, 'an epic-level type named Task does not count');
});

test('a localised or renamed story type still works, as it did before item types existed', () => {
  assert.equal(resolveIssueTypes([T('7', 'História'), T('8', 'Defect')], { story: 'Story', bug: 'Bug' }).byType.story.id, '7');
  assert.equal(resolveIssueTypes([T('8', 'Work item')], { story: 'Story' }).byType.story.id, '8', 'any standard type beats none');
});

test('no usable standard type at all is a hard error', () => {
  assert.throws(() => resolveIssueTypes([T('9', 'Epic', { hierarchyLevel: 1 }), T('4', 'Sub', { subtask: true })], NAMES), /no usable story issue type/);
  assert.throws(() => resolveIssueTypes([], NAMES), /no usable story issue type/);
});

test('an item type nobody configured gets the story type', () => {
  const r = resolveIssueTypes([T('1', 'Story')], { story: 'Story' });
  assert.equal(issueTypeFor(r, 'bug').id, '1');
  assert.equal(issueTypeFor(r, 'story').id, '1');
});

test('custom fields are limited to what the type shows, and unknown means unrestricted', () => {
  const custom = { customfield_1: 5, customfield_2: { value: 'Yes' } };
  assert.deepEqual(pickFields(custom, new Set(['customfield_1'])), { customfield_1: 5 });
  assert.deepEqual(pickFields(custom, new Set()), {});
  assert.deepEqual(pickFields(custom, null), custom);
  assert.notEqual(pickFields(custom, null), custom, 'a copy, so callers cannot mutate the original');
});
