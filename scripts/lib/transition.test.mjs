import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planTransition, writeTransition } from './transition.mjs';
import { getField } from './frontmatter.mjs';

const D = '2026-10-30';
const story = (fields = {}) => {
  const f = { id: 'US-003', title: '"Add CSV export"', epic: 'Reporting', size: 'S', started: '', completed: '', date_confidence: 'approx', ...fields };
  const lines = Object.entries(f).map(([k, v]) => (v === '' ? `${k}:` : `${k}: ${v}`));
  return ['---', ...lines, '---', '', '# Add CSV export', ''].join('\n');
};
const plan = (over) => planTransition({ date: D, ...over });

test('starting the build stamps started exact, sets the stage, and records history', () => {
  const r = plan({ raw: story({ stage: 'planned' }), fromStatus: 'todo', to: 'doing' });
  assert.equal(r.target, 'doing');
  assert.equal(getField(r.text, 'stage'), 'building');
  assert.equal(getField(r.text, 'started'), D);
  assert.equal(getField(r.text, 'date_confidence'), 'exact');
  assert.match(r.text, /\| 2026-10-30 \| DOING \(building\) \| Moved from TODO \|/);
});

test('an existing real started date is never overwritten', () => {
  const raw = story({ stage: 'planned', started: '2026-07-01', date_confidence: 'exact' });
  const r = plan({ raw, fromStatus: 'todo', to: 'doing' });
  assert.equal(getField(r.text, 'started'), '2026-07-01');
  assert.equal(getField(r.text, 'date_confidence'), 'exact');
});

test('skipping from a new item straight into the build is refused, then allowed with a recorded reason', () => {
  assert.throws(() => plan({ raw: story(), fromStatus: 'todo', to: 'doing' }), /skips 2 step/);
  const r = plan({ raw: story(), fromStatus: 'todo', to: 'doing', skip: 'tiny fix, plan would be longer than the change' });
  assert.equal(r.kind, 'skip');
  assert.match(r.text, /Skipped steps: tiny fix/);
});

test('the build stages move forward inside DOING without touching dates', () => {
  const raw = story({ stage: 'building', started: '2026-10-01', date_confidence: 'exact' });
  const r = plan({ raw, fromStatus: 'doing', stage: 'code-complete' });
  assert.equal(r.moved, false);
  assert.equal(getField(r.text, 'stage'), 'code-complete');
  assert.equal(getField(r.text, 'started'), '2026-10-01');
  assert.equal(getField(r.text, 'completed'), '');
});

test('closing from code-complete with an exact start date is exact and clears the stage', () => {
  const raw = story({ stage: 'code-complete', started: '2026-10-01', date_confidence: 'exact' });
  const r = plan({ raw, fromStatus: 'doing', to: 'done' });
  assert.equal(getField(r.text, 'completed'), D);
  assert.equal(getField(r.text, 'date_confidence'), 'exact');
  assert.equal(getField(r.text, 'stage'), '');
});

test('a start date that was itself a reconstruction keeps the close approx', () => {
  const raw = story({ stage: 'code-complete', started: '2026-10-01', date_confidence: 'approx' });
  assert.equal(getField(plan({ raw, fromStatus: 'doing', to: 'done' }).text, 'date_confidence'), 'approx');
});

test('closing with no start date at all is approx and warns', () => {
  const r = plan({ raw: story({ stage: 'code-complete' }), fromStatus: 'doing', to: 'done' });
  assert.equal(getField(r.text, 'date_confidence'), 'approx');
  assert.equal(r.warnings.length, 1);
});

test('a supplied start date makes a retroactive close exact unless --approx says otherwise', () => {
  const exact = plan({ raw: story(), fromStatus: 'todo', to: 'done', started: '2026-10-20', skip: 'retroactive close' });
  assert.equal(getField(exact.text, 'started'), '2026-10-20');
  assert.equal(getField(exact.text, 'date_confidence'), 'exact');
  const guess = plan({ raw: story(), fromStatus: 'todo', to: 'done', started: '2026-10-20', approx: true, skip: 'retroactive close' });
  assert.equal(getField(guess.text, 'date_confidence'), 'approx');
});

test('reopening keeps started, clears completed and stops vouching for the dates', () => {
  const raw = story({ started: '2026-07-01', completed: '2026-07-09', date_confidence: 'exact' });
  assert.throws(() => plan({ raw, fromStatus: 'done', to: 'doing' }), /--reopen/);
  const r = plan({ raw, fromStatus: 'done', to: 'doing', reopen: true });
  assert.equal(getField(r.text, 'started'), '2026-07-01');
  assert.equal(getField(r.text, 'completed'), '');
  assert.equal(getField(r.text, 'date_confidence'), 'approx');
  assert.equal(getField(r.text, 'stage'), 'building');
  assert.match(r.text, /Reopened/);
});

test('reopening to TODO keeps what was observed too', () => {
  const raw = story({ started: '2026-07-01', completed: '2026-07-09', date_confidence: 'exact' });
  const r = plan({ raw, fromStatus: 'done', to: 'todo', reopen: true });
  assert.equal(getField(r.text, 'started'), '2026-07-01');
  assert.equal(getField(r.text, 'completed'), '');
});

test('archiving needs a reason that lands in the history, and DONE cannot be archived directly', () => {
  assert.throws(() => plan({ raw: story(), fromStatus: 'todo', to: 'archived' }), /needs --reason/);
  const r = plan({ raw: story(), fromStatus: 'todo', to: 'archived', reason: 'Superseded by US-009' });
  assert.match(r.text, /Reason: Superseded by US-009/);
  assert.equal(getField(r.text, 'completed'), '');
  assert.throws(() => plan({ raw: story(), fromStatus: 'done', to: 'archived', reason: 'x' }), /cannot be archived directly/);
});

test('a stage the folder does not allow is refused, including the removed in-review', () => {
  assert.throws(() => plan({ raw: story(), fromStatus: 'todo', stage: 'building' }), /not allowed in TODO/);
  assert.throws(() => plan({ raw: story(), fromStatus: 'doing', stage: 'in-review' }), /not allowed in DOING/);
  assert.throws(() => plan({ raw: story({ stage: 'code-complete' }), fromStatus: 'doing', to: 'done', stage: 'code-complete' }), /not allowed in DONE/);
});

test('--clear-stage steps back a rank, so it needs --reopen, and it changes no dates inside one folder', () => {
  assert.throws(() => plan({ raw: story({ stage: 'reviewed' }), fromStatus: 'todo', clearStage: true }), /--reopen/);
  const r = plan({ raw: story({ stage: 'reviewed' }), fromStatus: 'todo', clearStage: true, reopen: true });
  assert.equal(getField(r.text, 'stage'), '');
  assert.equal(getField(r.text, 'date_confidence'), 'approx');

  const doing = story({ stage: 'code-complete', started: '2026-10-01', date_confidence: 'exact' });
  const back = plan({ raw: doing, fromStatus: 'doing', stage: 'building', reopen: true });
  assert.equal(getField(back.text, 'stage'), 'building');
  assert.equal(getField(back.text, 'date_confidence'), 'exact', 'a step back inside DOING must not discredit real dates');
  assert.equal(getField(back.text, 'started'), '2026-10-01');
});

test('asking for the position the item already holds is an error, not a silent re-stamp', () => {
  assert.throws(() => plan({ raw: story(), fromStatus: 'doing', to: 'doing' }), /already in/);
  assert.throws(() => plan({ raw: story(), fromStatus: 'todo', to: 'constructor' }), /--to must be one of/);
  assert.throws(() => plan({ raw: story(), fromStatus: 'todo', to: 'toString' }), /--to must be one of/);
});

test('a note alone is recorded without moving anything', () => {
  const r = plan({ raw: story({ stage: 'reviewed' }), fromStatus: 'todo', note: 'waiting on design' });
  assert.equal(r.moved, false);
  assert.match(r.text, /waiting on design/);
});

test('a pipe in a note cannot break the history table', () => {
  const r = plan({ raw: story({ stage: 'reviewed' }), fromStatus: 'todo', note: 'a | b' });
  assert.ok(r.text.split('\n').some((l) => l === '| 2026-10-30 | TODO (reviewed) | a \\| b |'));
});

test('writeTransition moves the file, and refuses to overwrite a different one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'docket-transition-'));
  try {
    mkdirSync(join(dir, 'a'));
    mkdirSync(join(dir, 'b'));
    const from = join(dir, 'a', 'x.md');
    const dest = join(dir, 'b', 'x.md');
    writeFileSync(from, 'old');
    writeTransition({ cwd: dir, from, dest, text: 'new', moved: true });
    assert.equal(existsSync(from), false);
    assert.equal(readFileSync(dest, 'utf8'), 'new');

    writeFileSync(from, 'again');
    assert.throws(() => writeTransition({ cwd: dir, from, dest, text: 'clobber', moved: true }), /already exists/);
    assert.equal(readFileSync(dest, 'utf8'), 'new', 'the destination must be untouched');
    assert.equal(readFileSync(from, 'utf8'), 'again', 'the source must be untouched');

    writeTransition({ cwd: dir, from, dest: from, text: 'in place', moved: false });
    assert.equal(readFileSync(from, 'utf8'), 'in place');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
