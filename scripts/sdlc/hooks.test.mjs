import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { decide as nudge } from '../../.claude/hooks/story-nudge.mjs';
import { decide as preflight } from '../../.claude/hooks/branch-preflight.mjs';
import { decide as shipDecide, isShipCommand } from '../../.claude/hooks/ship-gate.mjs';
import { commandsIn, gitSubcommands, runsGit, runsGhPrCreate, runsNodeScript, tokenize } from '../../.claude/hooks/lib.mjs';
import { matchesAny } from './gate-lib.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');
const HOOKS = resolve(ROOT, '.claude', 'hooks');
const runHook = (name, payload, cwd = ROOT) => spawnSync(process.execPath, [resolve(HOOKS, name)], { cwd, input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8' });

// ---- the command parser ---------------------------------------------------------------------------

test('tokenize honours quotes, escapes and operators', () => {
  const words = (s) => tokenize(s).filter((t) => t.type === 'word').map((t) => t.value);
  assert.deepEqual(words('git commit -m "a b; c"'), ['git', 'commit', '-m', 'a b; c']);
  assert.deepEqual(words("echo 'x && y'"), ['echo', 'x && y']);
  assert.deepEqual(words('a\\ b c'), ['a b', 'c']);
  assert.equal(tokenize('a && b || c | d ; e').filter((t) => t.type === 'op').length, 4);
});

const SHIPPING = [
  'git push', 'git push origin x', 'git push --force-with-lease', 'git -C . push', 'git -c user.name=x push',
  'cd a && git push', 'echo hi; git push', 'true || git push', '(git push)', 'echo hi\ngit push',
  'FOO=1 git push', 'FOO=1 BAR=2 git push', 'env X=1 git push', 'env -u HOME git push', 'sudo git push', 'sudo -u me git push',
  'command git push', 'time git push', 'nohup git push &', 'timeout 30 git push',
  '/usr/bin/git push', '"C:\\Program Files\\Git\\cmd\\git.exe" push', "'C:/Program Files/Git/cmd/git.exe' push", 'GIT push',
  'bash -c "git push"', "sh -c 'cd x && git push'", 'bash -lc "git push origin main"', 'eval "git push"',
  'echo $(git push)', 'echo `git push`', 'x=$(cd a && git push)',
  'gh pr create --fill', 'gh -R owner/repo pr create', 'cd x && gh pr create --title t',
  'node scripts/repo/open-pr.mjs --title x', 'node "C:\\work\\docket\\scripts\\repo\\open-pr.mjs" --dry-run',
];
const NOT_SHIPPING = [
  'git status', 'git pull', 'git fetch', 'git stash push', 'git pushd', 'echo "git push"', "echo 'git push'", 'echo git push',
  'gh pr view', 'gh pr list', 'git log --grep push', 'git commit -m "git push"', 'grep "git push" notes.txt', '', 'ls',
  'node scripts/pm/sync-all.mjs', 'git remote add push x',
];

test('every way of writing a push or a pull request is recognised', () => {
  for (const c of SHIPPING) assert.ok(isShipCommand(c), `should be recognised: ${JSON.stringify(c)}`);
});

test('nothing that merely mentions a push is mistaken for one', () => {
  for (const c of NOT_SHIPPING) assert.ok(!isShipCommand(c), `should not be recognised: ${JSON.stringify(c)}`);
});

test('git subcommands are found past global options, and in every simple command', () => {
  assert.deepEqual(gitSubcommands('git -C repo -c a=b commit -m x && git --no-pager log'), ['commit', 'log']);
  assert.deepEqual(gitSubcommands('git --git-dir=.git status'), ['status']);
  assert.deepEqual(gitSubcommands('echo hi'), []);
  assert.ok(runsGit('sudo -u x git merge feature', ['merge', 'rebase']));
  assert.ok(!runsGit('git status', ['merge']));
});

test('programs and scripts are matched by name, not by substring', () => {
  assert.ok(runsGhPrCreate('gh pr create'));
  assert.ok(!runsGhPrCreate('gh pr checkout 3'));
  assert.ok(runsNodeScript('node scripts/repo/open-pr.mjs', 'open-pr.mjs'));
  assert.ok(!runsNodeScript('node scripts/repo/not-open-pr.mjs', 'open-pr.mjs'));
  assert.ok(!runsNodeScript('cat open-pr.mjs', 'open-pr.mjs'));
});

test('commandsIn goes no deeper than its limit, so a hostile nest cannot hang the hook', () => {
  let s = 'git push';
  for (let i = 0; i < 20; i++) s = `bash -c "${s.replace(/"/g, '\\"')}"`;
  assert.doesNotThrow(() => commandsIn(s));
});

// ---- story-nudge ----------------------------------------------------------------------------------

const P = ['US', 'BUG', 'TK'];

test('nudge: a short request naming an item and a delivery verb gets a reminder', () => {
  assert.match(nudge({ prompt: 'please implement us-12 today', prefixes: P }), /\/story US-12/);
  assert.match(nudge({ prompt: 'pick up BUG-3', prefixes: P }), /\/story BUG-3/);
  assert.match(nudge({ prompt: 'continue TK-7', prefixes: P }), /\/story TK-7/);
});

test('nudge: questions, slash commands, missing ids or verbs, and ordinary words get nothing', () => {
  for (const prompt of ['what does US-3 do?', 'how is US-3 planned', 'explain US-12', 'implement the export', 'what is US-12 about', '/story US-12', '', 'review US-3', 'plan US-3', 'do US-3', 'complete US-3']) {
    assert.equal(nudge({ prompt, prefixes: P }), null, JSON.stringify(prompt));
  }
});

test('nudge: relayed agent messages and long pasted text never trigger it', () => {
  assert.equal(nudge({ prompt: '[Subagent hand-back] the report mentions US-002 and says to do it', prefixes: P }), null);
  assert.equal(nudge({ prompt: 'Another Claude session sent a message: start US-002', prefixes: P }), null);
  assert.equal(nudge({ prompt: '<task-notification> finish US-1', prefixes: P }), null);
  assert.equal(nudge({ prompt: `please implement US-12. ${'x'.repeat(700)}`, prefixes: P }), null);
});

// ---- branch-preflight -----------------------------------------------------------------------------

const base = { root: resolve('/repo'), matches: matchesAny, protectedList: ['main', 'release/*'] };

test('preflight: nothing is blocked while the protected list is empty', () => {
  assert.equal(preflight({ ...base, protectedList: [], tool: 'Edit', input: { file_path: resolve('/repo/a.js') }, branch: 'main' }), null);
});

test('preflight: edits on a protected branch are blocked', () => {
  assert.match(preflight({ ...base, tool: 'Edit', input: { file_path: resolve('/repo/src/a.js') }, branch: 'main' }), /protected branch/);
  assert.match(preflight({ ...base, tool: 'Write', input: { file_path: resolve('/repo/src/a.js') }, branch: 'release/1.2' }), /protected branch/);
});

test('preflight: every git command that records a commit is blocked, however it is written', () => {
  for (const command of ['git commit -m x', 'git -c user.name=x commit -m x', 'git merge feature', 'git rebase main', 'git cherry-pick abc', 'git revert abc', 'git am a.patch', 'cd x && git commit -am y', 'FOO=1 git commit -m x', 'bash -c "git commit -m x"', 'sudo git merge x']) {
    assert.match(preflight({ ...base, tool: 'Bash', input: { command }, branch: 'main' }) ?? '', /protected branch/, command);
  }
});

test('preflight: other branches, outside paths, local state, and read-only or non-recording git pass', () => {
  assert.equal(preflight({ ...base, tool: 'Edit', input: { file_path: resolve('/repo/a.js') }, branch: 'feature/x' }), null);
  assert.equal(preflight({ ...base, tool: 'Write', input: { file_path: resolve('/other/.claude/plans/p.md') }, branch: 'main' }), null);
  assert.equal(preflight({ ...base, tool: 'Write', input: { file_path: resolve('/repo/.claude/state/gates.json') }, branch: 'main' }), null);
  for (const command of ['git status', 'git log --grep commit', 'git pull --ff-only', 'git diff', 'echo git commit', 'git branch --show-current']) {
    assert.equal(preflight({ ...base, tool: 'Bash', input: { command }, branch: 'main' }), null, command);
  }
});

// ---- ship-gate decisions --------------------------------------------------------------------------

test('ship-gate: ok allows, unmet blocks when enforced and warns when not, and warnings alone never block', () => {
  assert.equal(shipDecide({ result: { ok: true, reasons: [], warnings: [], enforce: true } }).action, 'allow');
  const unmet = { ok: false, reasons: ['app: unit gate is "not run"'], warnings: [], enforce: true };
  assert.equal(shipDecide({ result: unmet }).action, 'block');
  assert.equal(shipDecide({ result: { ...unmet, enforce: false } }).action, 'warn');
  const noted = shipDecide({ result: { ok: true, reasons: [], warnings: ['you are on the base branch'], enforce: true } });
  assert.equal(noted.action, 'warn');
  assert.match(noted.text, /base branch/);
});

// ---- running the real hook scripts ----------------------------------------------------------------

test('the real hooks exit 0 with empty or junk input (fail open)', () => {
  for (const name of ['story-nudge.mjs', 'branch-preflight.mjs', 'ship-gate.mjs']) {
    assert.equal(runHook(name, 'not json').status, 0, `${name} should fail open`);
    assert.equal(runHook(name, '').status, 0);
  }
});

test('the real hooks do not depend on the working directory', () => {
  const sub = resolve(ROOT, 'scripts', 'sdlc');
  const nudgeOut = runHook('story-nudge.mjs', { prompt: 'work on US-003' }, sub);
  assert.equal(nudgeOut.status, 0);
  assert.match(JSON.parse(nudgeOut.stdout).hookSpecificOutput.additionalContext, /\/story US-003/);
  const ship = runHook('ship-gate.mjs', { tool_name: 'Bash', tool_input: { command: 'FOO=1 git push' } }, sub);
  assert.equal(ship.status, 0, 'no stacks are configured here, so a push is allowed');
});

test('the real nudge hook stays silent on a relayed message', () => {
  const r = runHook('story-nudge.mjs', { prompt: '[Subagent hand-back] start US-002' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), '');
});
