import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const SCRIPT = resolve(import.meta.dirname, 'generate-dashboard.mjs');

const item = (id, type, fields = {}) => {
  const f = { id, type, title: `"${id} title"`, epic: 'Reporting', size: 'S', priority: 'medium', mvp: 'no', started: '', completed: '', date_confidence: 'approx', ...fields };
  return ['---', ...Object.entries(f).map(([k, v]) => (v === '' ? `${k}:` : `${k}: ${v}`)), '---', '', `# ${id}`, ''].join('\n');
};

function generate(items, epics = '| n | Epic | Capability | Status |\n|---|---|---|---|\n| 1 | Reporting | Reports | Planned |\n') {
  const dir = mkdtempSync(join(tmpdir(), 'docket-dash-'));
  for (const f of ['1. TODO', '2. DOING', '3. DONE', '4. ARCHIVED']) mkdirSync(join(dir, 'docs', 'stories', f), { recursive: true });
  mkdirSync(join(dir, 'docs', 'project'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'project', 'epics.md'), epics);
  for (const [folder, name, text] of items) writeFileSync(join(dir, 'docs', 'stories', folder, name), text);
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: 'utf8' });
  const read = (...p) => readFileSync(join(dir, 'docs', 'project', ...p), 'utf8');
  return { r, read, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const MIX = [
  ['3. DONE', 'US-001_a.md', item('US-001', 'story', { started: '2026-10-01', completed: '2026-10-03', date_confidence: 'exact' })],
  ['1. TODO', 'US-002_b.md', item('US-002', 'story')],
  ['3. DONE', 'BUG-001_c.md', item('BUG-001', 'bug', { started: '2026-10-01', completed: '2026-10-02', date_confidence: 'exact' })],
  ['3. DONE', 'BUG-002_d.md', item('BUG-002', 'bug', { started: '2026-10-05', completed: '2026-10-06', date_confidence: 'exact' })],
  ['2. DOING', 'TK-001_e.md', item('TK-001', 'task', { priority: 'high' })],
  ['1. TODO', 'TK-002_f.md', item('TK-002', 'task')],
];

test('progress counts stories only, so finished bugs and tasks cannot inflate it', () => {
  const g = generate(MIX);
  try {
    assert.equal(g.r.status, 0, g.r.stderr);
    const dash = g.read('DASHBOARD.md');
    assert.match(dash, /By story count:\*\* 1 of 2 done/, 'two stories, one done; the two done bugs are not counted');
    assert.match(g.r.stdout, /2 active stories, 50% by count/);
    assert.match(g.r.stdout, /plus 4 bug\/task item\(s\) tracked separately/);
  } finally { g.cleanup(); }
});

test('bugs and tasks get their own section with counts per type and the open items by priority', () => {
  const g = generate(MIX);
  try {
    const dash = g.read('DASHBOARD.md');
    assert.match(dash, /## Bugs and tasks/);
    assert.match(dash, /\| bug \| 0 \| 0 \| 2 \| 0 \|/);
    assert.match(dash, /\| task \| 1 \| 1 \| 0 \| 0 \|/);
    const open = dash.slice(dash.indexOf('**Open**'));
    assert.ok(open.indexOf('TK-001') < open.indexOf('TK-002'), 'the item in progress comes first');
    assert.ok(!open.includes('BUG-001'), 'done items are not listed as open');
  } finally { g.cleanup(); }
});

test('with no bugs or tasks the section says so instead of showing an empty table', () => {
  const g = generate([MIX[0], MIX[1]]);
  try {
    assert.match(g.read('DASHBOARD.md'), /_No bugs or tasks yet\./);
    assert.ok(!g.r.stdout.includes('tracked separately'));
  } finally { g.cleanup(); }
});

test('the roadmap and the story totals ignore bugs and tasks', () => {
  const g = generate(MIX);
  try {
    const roadmap = g.read('ROADMAP.md');
    assert.ok(roadmap.includes('US-001 title'), 'the delivered story is on the timeline');
    assert.ok(!roadmap.includes('BUG-001 title') && !roadmap.includes('BUG-002 title'), 'a delivered bug is not');
    assert.ok(!roadmap.includes('TK-001 title') && !roadmap.includes('TK-002 title'), 'neither is a task');
  } finally { g.cleanup(); }
});

test('cycle times are calibrated per type, stories always and other types once they have a sample', () => {
  const g = generate(MIX);
  try {
    const rows = g.read(join('metrics', 'cycle-times.csv')).trim().split('\n');
    assert.equal(rows[0], 'type,size,points_baseline,samples,median_days,mean_days,min_days,max_days,basis,days_per_point');
    const byType = (t) => rows.slice(1).filter((r) => r.startsWith(`${t},`));
    assert.equal(byType('story').length, 4, 'stories always have all four sizes');
    assert.equal(byType('bug').length, 4, 'bugs have samples, so they appear');
    assert.equal(byType('task').length, 0, 'tasks have no exact-dated sample yet, so they are not padded in');
    const bugS = byType('bug').find((r) => r.startsWith('bug,S,'));
    // type,size,points,samples,median,mean,min,max,basis,days_per_point: two bugs of one day each, and no points ratio for bugs
    assert.match(bugS, /^bug,S,1,2,1,1,1,1,default,$/);
  } finally { g.cleanup(); }
});

test('backlog.csv still lists every item, with its type', () => {
  const g = generate(MIX);
  try {
    const csv = g.read(join('metrics', 'backlog.csv')).trim().split('\n');
    assert.equal(csv.length - 1, 6);
    assert.ok(csv.some((l) => l.startsWith('BUG-001,') && l.includes(',bug,')));
    assert.ok(csv.some((l) => l.startsWith('TK-001,') && l.includes(',task,')));
  } finally { g.cleanup(); }
});

test('an epic that is not canonical aborts generation for every item type', () => {
  const g = generate([['1. TODO', 'BUG-001_a.md', item('BUG-001', 'bug', { epic: 'Nope' })]]);
  try {
    assert.equal(g.r.status, 1);
    assert.match(g.r.stderr, /non-canonical epics/);
  } finally { g.cleanup(); }
});

test('authored epic text is escaped in the HTML dashboard', () => {
  const epics = '| n | Epic | Capability | Status |\n|---|---|---|---|\n| 1 | <img src=x> | Reports | <b>Planned</b> |\n';
  const g = generate([['1. TODO', 'US-001_a.md', item('US-001', 'story', { epic: '"<img src=x>"' })]], epics);
  try {
    assert.equal(g.r.status, 0, g.r.stderr);
    const html = g.read('dashboard.html');
    assert.doesNotMatch(html, /<img src=x>|<b>Planned<\/b>/);
    assert.match(html, /&lt;img src=x&gt;/);
    assert.match(html, /&lt;b&gt;Planned&lt;\/b&gt;/);
  } finally { g.cleanup(); }
});
