import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { getField } from '../lib/frontmatter.mjs';

const SCRIPT = resolve(import.meta.dirname, 'item-transition.mjs');
const FENCE = '```';

const STORY = (id, extra = '') => ['---', `id: ${id}`, 'title: "A story"', 'parent: EP-001', 'size: S', 'priority: medium', 'mvp: no', ...(extra ? [extra] : []), 'started:', 'completed:', 'date_confidence: approx', '---', '', `# ${id}`, '', '## Acceptance Criteria', '', '- [ ] it works', '', `  ${FENCE}gherkin`, '  Scenario: it works', '    Given a', `  ${FENCE}`, ''].join('\n');
const PLAN = (id) => ['---', `item: ${id}`, 'stacks: []', 'weight: light', 'verification: [unit]', '---', '', '# Plan', '', '## Scope', '', '| Area | Verdict | Notes |', '|---|---|---|', '| Docs | in scope | x |', '| Tests | in scope | x |', '| Contracts | out of scope | none |', '', '## Uncovered commitments', '', 'None.', '', '## Criteria map', '', '| AC | Layer | Proof |', '|---|---|---|', '| AC1 | 1 | test |', '', '## Implementation', '', '### Layer 1 — it', '', 'Do it.', '', '## Do not run', '', 'Nothing.', '', '## Verification criteria', '', `${FENCE}bash`, 'node --test', FENCE, ''].join('\n');

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'docket-cli-'));
  for (const f of ['1. TODO', '2. DOING', '3. DONE', '4. ARCHIVED']) mkdirSync(join(dir, 'docs', 'stories', f), { recursive: true });
  mkdirSync(join(dir, 'docs', 'project'), { recursive: true });
  mkdirSync(join(dir, 'docs', 'plans'), { recursive: true });
  mkdirSync(join(dir, 'docs', 'epics'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'epics', 'EP-001_a.md'), '---\nid: EP-001\ntitle: Reporting\n---\n');
  writeFileSync(join(dir, 'docs', 'stories', '1. TODO', 'US-001_first.md'), STORY('US-001'));
  writeFileSync(join(dir, 'docs', 'stories', '1. TODO', 'US-002_second.md'), STORY('US-002', 'depends_on: [US-001]'));
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args, '--no-regenerate'], { cwd: dir, encoding: 'utf8' });
  const read = (folder, name) => readFileSync(join(dir, 'docs', 'stories', folder, name), 'utf8');
  return { dir, run, read, exists: (folder, name) => existsSync(join(dir, 'docs', 'stories', folder, name)), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('the whole lifecycle through the real CLI, with every refusal on the way', () => {
  const p = project();
  try {
    // Skipping straight into the build is refused.
    let r = p.run('US-001', '--to', 'doing');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /skips 2 step/);

    // reviewed, then planned needs a plan file.
    assert.equal(p.run('US-001', '--stage', 'reviewed', '--date', '2026-10-01').status, 0);
    r = p.run('US-001', '--stage', 'planned', '--date', '2026-10-01');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /no plan found/);
    writeFileSync(join(p.dir, 'docs', 'plans', 'US-001_first_plan.md'), PLAN('US-001'));
    assert.equal(p.run('US-001', '--stage', 'planned', '--date', '2026-10-01').status, 0);
    assert.equal(getField(p.read('1. TODO', 'US-001_first.md'), 'stage'), 'planned');

    // A dependent item is blocked until this one is Done.
    assert.equal(p.run('US-002', '--to', 'doing', '--skip', 'testing the dependency gate').status, 2);

    // Starting the build moves the file and stamps started.
    r = p.run('US-001', '--to', 'doing', '--date', '2026-10-02');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(p.exists('1. TODO', 'US-001_first.md'), false);
    let text = p.read('2. DOING', 'US-001_first.md');
    assert.equal(getField(text, 'started'), '2026-10-02');
    assert.equal(getField(text, 'stage'), 'building');
    assert.equal(getField(text, 'date_confidence'), 'exact');

    // code-complete is refused while a criterion is unticked, allowed once it is ticked.
    r = p.run('US-001', '--stage', 'code-complete');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not ticked/);
    writeFileSync(join(p.dir, 'docs', 'stories', '2. DOING', 'US-001_first.md'), text.replace('- [ ] it works', '- [x] it works'));
    assert.equal(p.run('US-001', '--stage', 'code-complete', '--date', '2026-10-05').status, 0);

    // Done: completed is stamped, the stage is cleared, and the history has every step.
    assert.equal(p.run('US-001', '--to', 'done', '--date', '2026-10-06').status, 0);
    text = p.read('3. DONE', 'US-001_first.md');
    assert.equal(getField(text, 'completed'), '2026-10-06');
    assert.equal(getField(text, 'started'), '2026-10-02');
    assert.equal(getField(text, 'date_confidence'), 'exact');
    assert.equal(getField(text, 'stage'), '');
    for (const step of ['TODO (reviewed)', 'TODO (planned)', 'DOING (building)', 'DOING (code-complete)', 'DONE']) assert.ok(text.includes(`| ${step} |`), step);

    // Going back needs --reopen, and a reopen keeps the real start date.
    r = p.run('US-001', '--to', 'doing');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /--reopen/);
    assert.equal(p.run('US-001', '--to', 'doing', '--reopen', '--date', '2026-10-09').status, 0);
    text = p.read('2. DOING', 'US-001_first.md');
    assert.equal(getField(text, 'started'), '2026-10-02');
    assert.equal(getField(text, 'completed'), '');
    assert.equal(getField(text, 'date_confidence'), 'approx');
  } finally { p.cleanup(); }
});

test('a moved file never overwrites an existing one with the same name', () => {
  const p = project();
  try {
    writeFileSync(join(p.dir, 'docs', 'stories', '2. DOING', 'US-001_first.md'), 'something else');
    const r = p.run('US-001', '--to', 'doing', '--skip', 'testing the collision guard');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /already exists|2 files/);
    assert.equal(p.read('2. DOING', 'US-001_first.md'), 'something else');
  } finally { p.cleanup(); }
});

test('unknown ids, bad dates and a missing value are refused with a clear message', () => {
  const p = project();
  try {
    assert.match(p.run('US-999', '--stage', 'reviewed').stderr, /no item with id US-999/);
    assert.match(p.run('US-001', '--stage', 'reviewed', '--date', '2026-13-45').stderr, /real date/);
    assert.match(p.run('US-001', '--to').stderr, /--to needs a value/);
    assert.match(p.run('US-001', '--to', 'constructor').stderr, /--to must be one of/);
  } finally { p.cleanup(); }
});

test('--dry-run reports the move and writes nothing', () => {
  const p = project();
  try {
    const r = p.run('US-001', '--stage', 'reviewed', '--dry-run');
    assert.equal(r.status, 0);
    assert.match(r.stdout, /dry run: nothing written/);
    assert.equal(getField(p.read('1. TODO', 'US-001_first.md'), 'stage'), '');
  } finally { p.cleanup(); }
});
