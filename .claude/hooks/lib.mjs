/**
 * Shared helpers for Docket's Claude Code hooks.
 *
 * Hooks are plain Node ESM so they run the same on Windows, macOS and Linux with no shell
 * dialect to worry about. They follow one rule above the others: fail open. A hook that crashes
 * because of broken tooling must never block the user's work, so every hook wraps its body in
 * `guard`, which turns an unexpected error into a silent exit 0. A hook blocks only on a real,
 * deliberately detected violation.
 *
 * Limits, stated plainly: the command parser below is best effort. It understands separators, env
 * prefixes, common wrappers, `bash -c`, `eval` and `$(...)`, which covers how people and agents actually
 * write these commands. It cannot see a command assembled in a variable, a script that runs git, or a
 * file written with a redirect or `sed -i`. The hooks are a guard rail, not a sandbox.
 */
import { readFileSync, writeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The repository root, found from this file's own location, so a session started in a subdirectory
 * still reads the right docket.config.json and checks the right repository.
 */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

// ---- shell command parsing -----------------------------------------------------------------------

const MAX_DEPTH = 4;
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);
const WRAPPERS_WITH_VALUE_OPTS = {
  sudo: new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-r', '-t', '-U']),
  doas: new Set(['-u', '-C']),
  env: new Set(['-u', '-C', '-S', '--unset', '--chdir']),
  nice: new Set(['-n']),
  ionice: new Set(['-c', '-n', '-p']),
  timeout: new Set(['-s', '-k']),
};
const SIMPLE_WRAPPERS = new Set(['command', 'builtin', 'exec', 'time', 'nohup', 'setsid', 'stdbuf', 'caffeinate']);

const programName = (word) => String(word || '').split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase();

/** Split text into words and operators, honouring single quotes, double quotes and backslashes. */
export function tokenize(input) {
  const tokens = [];
  let cur = null;
  const push = () => { if (cur !== null) { tokens.push({ type: 'word', value: cur }); cur = null; } };
  const s = String(input || '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") {
      cur ??= '';
      const end = s.indexOf("'", i + 1);
      const stop = end === -1 ? s.length : end;
      cur += s.slice(i + 1, stop);
      i = stop;
    } else if (c === '"') {
      cur ??= '';
      for (i++; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === '\\' && i + 1 < s.length && '"\\$`'.includes(s[i + 1])) i++;
        cur += s[i];
      }
    } else if (c === '\\') {
      cur = (cur ?? '') + (s[i + 1] ?? '');
      i++;
    } else if (c === ' ' || c === '\t' || c === '\r') {
      push();
    } else if (c === '\n' || c === ';' || c === '(' || c === ')') {
      push();
      tokens.push({ type: 'op', value: c });
    } else if (c === '&' || c === '|') {
      push();
      if (s[i + 1] === c) i++;
      tokens.push({ type: 'op', value: c });
    } else {
      cur = (cur ?? '') + c;
    }
  }
  push();
  return tokens;
}

/** The text inside `$(...)` and backticks, which the shell runs as commands of their own. */
function substitutions(s) {
  const found = [];
  for (let i = 0; i < s.length - 1; i++) {
    if (s[i] === '$' && s[i + 1] === '(') {
      let depth = 1;
      let j = i + 2;
      for (; j < s.length && depth; j++) { if (s[j] === '(') depth++; else if (s[j] === ')') depth--; }
      found.push(s.slice(i + 2, depth ? s.length : j - 1));
    }
  }
  for (const m of s.matchAll(/`([^`]*)`/g)) found.push(m[1]);
  return found;
}

/** Strip env assignments and the usual wrappers (sudo, env, command, time, ...) to find the real program. */
function unwrap(words) {
  let i = 0;
  for (let guard = 0; guard < 12 && i < words.length; guard++) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) { i++; continue; }
    const name = programName(words[i]);
    const valueOpts = WRAPPERS_WITH_VALUE_OPTS[name];
    if (valueOpts || SIMPLE_WRAPPERS.has(name)) {
      i++;
      while (i < words.length && (words[i].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))) {
        const opt = words[i];
        i++;
        if (valueOpts?.has(opt)) i++;
      }
      if (name === 'timeout') i++; // timeout's first operand is the duration
      continue;
    }
    break;
  }
  return words.slice(i);
}

/**
 * Every simple command in a shell string, as { program, args }. Looks inside `bash -c "..."`, `eval`,
 * `$(...)` and backticks, up to a small depth.
 */
export function commandsIn(command, depth = 0) {
  if (depth > MAX_DEPTH) return [];
  const out = [];
  const text = String(command || '');
  for (const inner of substitutions(text)) out.push(...commandsIn(inner, depth + 1));

  let words = [];
  const flush = () => {
    const w = unwrap(words);
    words = [];
    if (!w.length) return;
    const program = programName(w[0]);
    const args = w.slice(1);
    out.push({ program, args });
    if (SHELLS.has(program)) {
      const ci = args.findIndex((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a));
      if (ci !== -1 && args[ci + 1] !== undefined) out.push(...commandsIn(args[ci + 1], depth + 1));
    } else if (program === 'eval') {
      out.push(...commandsIn(args.join(' '), depth + 1));
    }
  };
  for (const t of tokenize(text)) {
    if (t.type === 'op') flush();
    else words.push(t.value);
  }
  flush();
  return out;
}

const GIT_OPTS_WITH_VALUE = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path']);

/** The git subcommand of a `git` invocation, skipping global options such as `-c k=v` and `-C dir`. */
export function gitSubcommand(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (GIT_OPTS_WITH_VALUE.has(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    return a;
  }
  return null;
}

/** The set of git subcommands a shell string would run, wherever they are hidden. */
export function gitSubcommands(command) {
  return commandsIn(command).filter((c) => c.program === 'git').map((c) => gitSubcommand(c.args)).filter(Boolean);
}

/** Would this shell string run any of the given git subcommands? */
export const runsGit = (command, subs) => gitSubcommands(command).some((s) => subs.includes(s));

/** `gh pr create`, allowing `gh -R owner/repo pr create`. */
export function runsGhPrCreate(command) {
  return commandsIn(command).some((c) => {
    if (c.program !== 'gh') return false;
    const a = [];
    for (let i = 0; i < c.args.length; i++) {
      if (['-R', '--repo', '--hostname'].includes(c.args[i])) { i++; continue; }
      if (c.args[i].startsWith('-')) continue;
      a.push(c.args[i]);
    }
    return a[0] === 'pr' && a[1] === 'create';
  });
}

/** Does this shell string run a Node script with the given file name, for example open-pr.mjs? */
export function runsNodeScript(command, scriptName) {
  return commandsIn(command).some((c) => ['node', 'nodejs', 'bun', 'deno'].includes(c.program) && c.args.some((a) => String(a).split(/[\\/]/).pop() === scriptName));
}

// ---- payload and exits ---------------------------------------------------------------------------

/** Read the hook payload from stdin. Returns {} when there is none or it is not JSON. */
export function readPayload() {
  try {
    const text = readFileSync(0, 'utf8');
    return text.trim() ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

/** Block the tool call (or reject the prompt): stderr is shown to Claude, exit 2 blocks. */
export function block(message) {
  writeSync(2, `${message}\n`); // synchronous, so process.exit cannot drop it on a Windows pipe
  process.exit(2);
}

/** Add context for Claude without blocking. */
export function addContext(event, text) {
  writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }));
  process.exit(0);
}

/** Run a hook body; any unexpected error is swallowed so tooling trouble never blocks the user. */
export async function guard(fn) {
  try {
    await fn();
  } catch (e) {
    if (process.env.DOCKET_HOOK_DEBUG) writeSync(2, `docket hook error (ignored): ${e?.stack || e}\n`);
  }
  process.exit(0);
}
