import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkStep, rankOf, nextPosition } from './lifecycle.mjs';

const at = (status, stage = '') => ({ status, stage });

test('each position has a rank, an unstaged DOING counts as building, and ARCHIVED has none', () => {
  assert.equal(rankOf('todo'), 0);
  assert.equal(rankOf('todo', 'reviewed'), 1);
  assert.equal(rankOf('todo', 'planned'), 2);
  assert.equal(rankOf('doing'), 3);
  assert.equal(rankOf('doing', 'building'), 3);
  assert.equal(rankOf('doing', 'code-complete'), 4);
  assert.equal(rankOf('done'), 5);
  assert.equal(rankOf('archived'), null);
});

test('the normal path moves one rank at a time', () => {
  const path = [at('todo'), at('todo', 'reviewed'), at('todo', 'planned'), at('doing', 'building'), at('doing', 'code-complete'), at('done')];
  for (let i = 0; i < path.length - 1; i++) {
    const r = checkStep(path[i], path[i + 1]);
    assert.deepEqual(r, { ok: true, kind: 'forward' }, `${i} -> ${i + 1}`);
  }
});

test('staying put is a no-op, and re-staging at the same rank is allowed', () => {
  assert.equal(checkStep(at('todo', 'reviewed'), at('todo', 'reviewed')).kind, 'noop');
  assert.equal(checkStep(at('doing'), at('doing', 'building')).kind, 'restage');
});

test('skipping a step needs a reason, and the reason must say something', () => {
  const r = checkStep(at('todo'), at('doing', 'building'));
  assert.equal(r.ok, false);
  assert.match(r.error, /skips 2 step/);
  assert.match(r.error, /--skip/);
  assert.equal(checkStep(at('todo'), at('doing', 'building'), { skip: '   ' }).ok, false);
  assert.deepEqual(checkStep(at('todo'), at('doing', 'building'), { skip: 'a one-line docs fix' }), { ok: true, kind: 'skip' });
  assert.equal(checkStep(at('doing', 'building'), at('done')).ok, false, 'building straight to done skips code-complete');
});

test('moving backward needs --reopen, and a skip reason does not stand in for it', () => {
  const back = checkStep(at('done'), at('doing', 'building'));
  assert.equal(back.ok, false);
  assert.match(back.error, /--reopen/);
  assert.equal(checkStep(at('done'), at('doing', 'building'), { skip: 'reason' }).ok, false);
  assert.deepEqual(checkStep(at('done'), at('doing', 'building'), { reopen: true }), { ok: true, kind: 'reopen' });
  assert.equal(checkStep(at('doing', 'code-complete'), at('todo', 'planned'), { reopen: true }).kind, 'reopen');
});

test('archiving is an ordinary move from TODO and DOING, and a reopen from anywhere else', () => {
  assert.equal(checkStep(at('todo'), at('archived')).kind, 'archive');
  assert.equal(checkStep(at('doing', 'building'), at('archived')).kind, 'archive');
  assert.equal(checkStep(at('done'), at('archived')).ok, false);
  assert.equal(checkStep(at('done'), at('archived'), { reopen: true }).kind, 'reopen');
  assert.equal(checkStep(at('archived'), at('todo')).ok, false);
  assert.equal(checkStep(at('archived'), at('todo'), { reopen: true }).kind, 'reopen');
});

test('nextPosition names the step after this one', () => {
  assert.deepEqual(nextPosition('todo'), { status: 'todo', stage: 'reviewed' });
  assert.deepEqual(nextPosition('todo', 'planned'), { status: 'doing', stage: 'building' });
  assert.deepEqual(nextPosition('doing', 'code-complete'), { status: 'done', stage: '' });
  assert.equal(nextPosition('done'), null);
  assert.equal(nextPosition('archived'), null);
});
