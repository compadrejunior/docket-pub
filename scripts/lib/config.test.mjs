import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadConfig } from './config.mjs';

/** Load a config written as `body` (any JSON text) into a temp directory. */
function load(body, { git = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'docket-config-'));
  try {
    if (body !== undefined) writeFileSync(join(dir, 'docket.config.json'), typeof body === 'string' ? body : JSON.stringify(body));
    if (git) {
      spawnSync('git', ['init', '-q', '-b', 'trunk'], { cwd: dir });
      spawnSync('git', ['remote', 'add', 'origin', 'git@github.com:a/b.git'], { cwd: dir });
    }
    return loadConfig(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const fails = (body, pattern) => assert.throws(() => load(body), pattern);

test('a repository with no config file gets the shipped defaults, all of them inert', () => {
  const c = load(undefined);
  assert.equal(c.jira.enabled, false);
  assert.equal(c.confluence.enabled, false);
  assert.equal(c.gates.enforce, false);
  assert.deepEqual(c.gates.stacks, []);
  assert.deepEqual(c.branching.protected, []);
  assert.deepEqual(c.jira.issueTypes, { story: 'Story', bug: 'Bug', task: 'Task' });
  assert.equal(c.security.dependencies.provider, 'auto');
});

test('JSON that is not an object is a clear error, not a crash', () => {
  for (const body of ['null', '[]', '"text"', '42', 'true']) fails(body, /must contain a JSON object/);
  fails('{ not json', /not valid JSON/);
});

test('a block overridden with null or the wrong type is named, not a TypeError', () => {
  fails({ gates: null }, /gates must be an object/);
  fails({ security: [] }, /security must be an object/);
  fails({ branching: 'main' }, /branching must be an object/);
  fails({ items: { types: null } }, /items.types must be an object/);
  fails({ security: { dependencies: null } }, /security.dependencies must be an object/);
  fails({ jira: { customFields: 'x' } }, /jira.customFields must be an object/);
  fails({ paths: { docs: '' } }, /paths.docs must be a folder path/);
});

test('gate stacks are checked field by field', () => {
  const stack = (extra) => ({ gates: { stacks: [{ name: 'app', paths: ['src/**'], ...extra }] } });
  assert.doesNotThrow(() => load(stack({ unit: 'npm test', coverageMin: 90, lcov: 'coverage/lcov.info', exclude: ['src/gen/**'], coverageExclude: ['src/vendor/**'] })));
  fails(stack({ coverageMin: '90' }), /coverageMin must be a number from 0 to 100/);
  fails(stack({ coverageMin: 101 }), /coverageMin must be a number from 0 to 100/);
  fails(stack({ coverageMin: 80 }), /coverageMin is set but lcov/);
  fails(stack({ lcov: 5 }), /lcov must be a string path/);
  fails(stack({ exclude: 'src/gen' }), /exclude must be an array of globs/);
  fails(stack({ paths: [] }), /paths must be a non-empty array/);
  fails(stack({ paths: [1] }), /paths must be a non-empty array/);
  fails(stack({ unit: '   ' }), /unit must be a command string/);
  fails({ gates: { stacks: [{ name: 'a', paths: ['x'] }, { name: 'a', paths: ['y'] }] } }, /declared twice/);
  fails({ gates: { stacks: [{ paths: ['x'] }] } }, /name is required/);
  fails({ gates: { stacks: 'app' } }, /gates.stacks must be an array/);
  fails({ gates: { enforce: 'yes' } }, /enforce must be true or false/);
  fails({ gates: { reviewers: 'code-reviewer' } }, /reviewers must be an array/);
});

test('protected branches must be a list of names', () => {
  assert.deepEqual(load({ branching: { protected: ['main', 'release/*'] } }).branching.protected, ['main', 'release/*']);
  fails({ branching: { protected: 'main' } }, /branching.protected must be an array/);
  fails({ branching: { protected: [1] } }, /branching.protected must be an array/);
});

test('item types and jira issue types are validated', () => {
  fails({ items: { types: { story: { prefix: 'U1' } } } }, /prefix must be letters only/);
  fails({ items: { types: { bug: { prefix: 'US' } } } }, /used by more than one type/);
  fails({ jira: { issueTypes: { bug: '' } } }, /issueTypes.bug must be the name/);
  fails({ jira: { issueTypes: [] } }, /jira.issueTypes must be an object/);
  assert.equal(load({ items: { types: { epic: { prefix: 'EP' } } } }).items.types.epic.prefix, 'EP');
});

test('a default item type cannot be removed, only renamed: the merge extends the defaults', () => {
  const c = load({ items: { types: { story: { prefix: 'ST' } } } });
  assert.equal(c.items.types.story.prefix, 'ST');
  assert.equal(c.items.types.bug.prefix, 'BUG', 'the others are still there');
});

test('a bad title scrub regex is reported with its reason', () => {
  fails({ product: { titleScrubRegex: '(' } }, /titleScrubRegex is not a valid regular expression/);
  assert.ok(load({ product: { titleScrubRegex: 'aws|lambda' } }).product.titleScrub instanceof RegExp);
  assert.equal(load({ product: { titleScrubRegex: null } }).product.titleScrub, null);
});

test('security settings are checked', () => {
  fails({ security: { dependencies: { provider: 'both' } } }, /provider must be auto \| dependabot \| custom/);
  fails({ security: { dependencies: { severity: 'severe' } } }, /severity must be/);
});

test('an unset baseBranch follows the remote and is resolved lazily; an explicit one is used as written', () => {
  assert.equal(load({ repository: { baseBranch: 'release' } }).repository.baseBranch, 'release');
  // No origin/HEAD and no known branch on the remote, so the fallback is main.
  assert.equal(load({}, { git: true }).repository.baseBranch, 'main');
});

test('route lists are still checked', () => {
  fails({ jira: { routes: ['carrier-pigeon'] } }, /unknown route/);
  fails({ confluence: { routes: [] } }, /non-empty array/);
});

test('agent.autonomy is autonomous unless set, and rejects anything else', () => {
  const dir = mkdtempSync(join(tmpdir(), 'docket-autonomy-'));
  try {
    assert.equal(loadConfig(dir).agent.autonomy, 'autonomous');
    writeFileSync(join(dir, 'docket.config.json'), JSON.stringify({ agent: { autonomy: 'ask' } }));
    assert.equal(loadConfig(dir).agent.autonomy, 'ask');
    writeFileSync(join(dir, 'docket.config.json'), JSON.stringify({ agent: { autonomy: 'yolo' } }));
    assert.throws(() => loadConfig(dir), /agent\.autonomy must be autonomous \| ask/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
