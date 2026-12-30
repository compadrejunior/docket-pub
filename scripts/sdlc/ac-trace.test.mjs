import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseJunit, traceCriteria } from './ac-trace.mjs';

const XML = `<?xml version="1.0"?>
<testsuites><testsuite name="s">
  <testcase name="adds a row [US-003 AC1]" classname="export"/>
  <testcase name="header &gt; data [us-3 ac2]" classname="export"><failure message="a > b">x</failure></testcase>
  <testcase classname="export [US-003 AC3]" name="later"><skipped/></testcase>
  <testcase name="untagged"><system-out><![CDATA[<testcase name="[US-003 AC4]"/>]]></system-out></testcase>
</testsuite></testsuites>`;

test('claims carry the status of their test case, and quoted markup is not a test', () => {
  assert.deepEqual(parseJunit(XML).map((c) => [c.item, c.ac, c.status]), [
    [parseJunit(XML)[0].item, 1, 'passed'], [parseJunit(XML)[0].item, 2, 'failed'], [parseJunit(XML)[0].item, 3, 'skipped'],
  ]);
});

test('each criterion is passed, failed, skipped, missing, manual or deferred', () => {
  const criteria = [1, 2, 3, 4, 5, 6].map((n) => ({ n, text: `c${n}` }));
  const proofs = new Map([[5, { proof: 'manual' }], [6, { proof: 'deferred', owner: 'US-009' }]]);
  const claims = [...parseJunit(XML), ...parseJunit('<testcase name="again [US-003 AC1]"/><testcase name="[US-003 AC9]"/>')];
  const { rows, unknown } = traceCriteria({ itemId: 'US-003', criteria, proofs, claims });
  assert.deepEqual(rows.map((r) => r.result), ['passed', 'failed', 'skipped', 'missing', 'manual', 'deferred to US-009']);
  assert.deepEqual(rows.map((r) => r.ok), [true, false, false, false, true, true]);
  assert.deepEqual(unknown, [9]);
});

test('the gate records claims for the current content and verify blocks on a gap', () => {
  const dir = mkdtempSync(join(tmpdir(), 'docket-trace-'));
  const sh = (...args) => { const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  const node = (script, ...args) => spawnSync(process.execPath, [resolve(import.meta.dirname, script), ...args], { cwd: dir, encoding: 'utf8' });
  try {
    for (const d of ['src', 'docs/stories/1. TODO']) mkdirSync(join(dir, d), { recursive: true });
    writeFileSync(join(dir, '.gitignore'), 'report.xml\n.claude/\n');
    writeFileSync(join(dir, 'docket.config.json'), JSON.stringify({ gates: { enforce: true, reviewers: [], stacks: [{ name: 'app', paths: ['src/**'], unit: `"${process.execPath}" src/t.mjs`, junit: '*.xml' }] } }));
    writeFileSync(join(dir, 'docs/stories/1. TODO/US-001_x.md'), '---\nid: US-001\n---\n\n## Acceptance Criteria\n\n- [ ] one\n- [ ] two\n');
    sh('init', '-q', '-b', 'main'); sh('config', 'user.email', 't@example.com'); sh('config', 'user.name', 't');
    sh('add', '-A'); sh('commit', '-qm', 'base'); sh('switch', '-qc', 'feature/us-1-x');
    const report = (xml) => writeFileSync(join(dir, 'src/t.mjs'), `import { writeFileSync } from "node:fs"; writeFileSync("report.xml", ${JSON.stringify(xml)});`);

    report('<testcase name="[US-001 AC1]"/>');
    assert.equal(node('gate.mjs', 'unit').status, 0);
    const blocked = node('gate.mjs', 'verify');
    assert.equal(blocked.status, 2);
    assert.match(blocked.stderr, /AC2 of US-001 is "missing"/);

    report('<testcase name="[US-001 AC1]"/><testcase name="[US-001 AC2]"/>');
    assert.equal(node('gate.mjs', 'unit').status, 0);
    assert.equal(node('gate.mjs', 'verify').status, 0);
    const table = node('ac-trace.mjs', 'US-001');
    assert.equal(table.status, 0, table.stderr);
    assert.match(table.stdout, /\| AC2 \| two \| test \| passed \|/);

    writeFileSync(join(dir, 'src/t.mjs'), '// writes no report');
    assert.equal(node('gate.mjs', 'unit').status, 1, 'a report left from an earlier run proves nothing');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
