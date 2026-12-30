import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBounded, TIMEOUT_EXIT } from './run-bounded.mjs';

async function run(script, timeoutMs = 10_000) {
  const dir = mkdtempSync(join(tmpdir(), 'docket-bounded-'));
  writeFileSync(join(dir, 's.mjs'), script);
  const logFile = join(dir, 'out.log');
  const result = await runBounded(`"${process.execPath}" s.mjs`, { cwd: dir, timeoutMs, logFile });
  return { ...result, dir, log: readFileSync(logFile, 'utf8'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a command that finishes keeps its exit code and both output streams', async () => {
  const r = await run('console.log("out"); console.error("err"); process.exit(3);');
  try {
    assert.equal(r.status, 3);
    assert.equal(r.timedOut, false);
    assert.match(r.log, /out/);
    assert.match(r.log, /err/);
  } finally { r.cleanup(); }
});

test('a command that hangs is killed with its children and reports 124', async () => {
  const child = 'setTimeout(() => require("node:fs").writeFileSync("survived", ""), 1500)';
  const r = await run(`import { spawn } from "node:child_process"; console.log("started"); spawn(process.execPath, ["-e", ${JSON.stringify(child)}], { stdio: "inherit" }); setInterval(() => {}, 1000);`, 700);
  try {
    assert.equal(r.status, TIMEOUT_EXIT);
    assert.equal(r.timedOut, true);
    assert.match(r.log, /started/, 'output produced before the kill is kept');
    assert.match(r.log, /killed: no result after/);
    await new Promise((ok) => setTimeout(ok, 2000));
    assert.equal(existsSync(join(r.dir, 'survived')), false, 'the grandchild was killed too');
  } finally { r.cleanup(); }
});
