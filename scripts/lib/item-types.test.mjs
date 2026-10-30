import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemTypes, DEFAULT_TYPES } from './item-types.mjs';
import { stageAllowed, stageOnEnter } from './stages.mjs';

const T = itemTypes(DEFAULT_TYPES);

test('prefix implies the type', () => {
  assert.equal(T.typeOfId('US-003'), 'story');
  assert.equal(T.typeOfId('bug-12'), 'bug');
  assert.equal(T.typeOfId('TK-001'), 'task');
  assert.equal(T.typeOfId('XYZ-1'), null);
  assert.equal(T.typeOfId(''), null);
});

test('an id that contradicts its type is rejected', () => {
  assert.equal(T.checkIdType('US-003', 'story'), null);
  assert.match(T.checkIdType('BUG-001', 'story'), /is a bug id but the item says type: story/);
  assert.match(T.checkIdType('US-001', 'epic'), /not one of/);
  assert.match(T.checkIdType('XYZ-001', 'story'), /matches no item type/);
});

test('nextId never reuses a number and ignores other prefixes', () => {
  assert.equal(T.nextId('story', ['US-001', 'US-007', 'BUG-099']), 'US-008');
  assert.equal(T.nextId('bug', []), 'BUG-001');
  assert.throws(() => T.nextId('epic', []), /unknown item type/);
});

test('stages are limited by folder', () => {
  assert.equal(stageAllowed('todo', 'reviewed'), true);
  assert.equal(stageAllowed('todo', 'planned'), true);
  assert.equal(stageAllowed('doing', 'building'), true);
  assert.equal(stageAllowed('doing', 'code-complete'), true);
  assert.equal(stageAllowed('todo', 'building'), false);
  assert.equal(stageAllowed('doing', 'planned'), false, 'planned lives in TODO now');
  assert.equal(stageAllowed('doing', 'in-review'), false, 'in-review was removed: the item is DONE inside its pull request');
  assert.equal(stageAllowed('done', 'building'), false);
  assert.equal(stageAllowed('done', ''), true);
  assert.equal(stageOnEnter('done', 'code-complete'), '');
  assert.equal(stageOnEnter('doing', 'building'), 'building');
});
