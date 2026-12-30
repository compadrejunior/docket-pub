/**
 * Run a shell command with a time limit and a live log.
 *
 * A test command that hangs would otherwise hang the gate with it, silently, for as long as anyone lets it. The command is killed
 * together with everything it started, and reports exit code 124 (the convention of the `timeout` utility).
 */
import { spawn, spawnSync } from 'node:child_process';
import { openSync, writeSync, closeSync } from 'node:fs';

export const TIMEOUT_EXIT = 124;
const DRAIN_MS = 1000;

function killTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
  // A negative pid signals the whole process group, which `detached` gave the child.
  else try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is already gone */ }
}

/** @returns {Promise<{status: number, timedOut: boolean}>} */
export function runBounded(command, { cwd, timeoutMs, logFile }) {
  return new Promise((done) => {
    const log = openSync(logFile, 'w');
    const child = spawn(command, { cwd, shell: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let timedOut = false;
    let settled = false;
    let drain = null;

    // The child has its own process group, so an interrupt of this process no longer reaches it by itself.
    const onSignal = (signal) => { killTree(child); finish(1); process.kill(process.pid, signal); };
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    for (const s of signals) process.once(s, onSignal);

    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);

    function finish(code) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(drain);
      for (const s of signals) process.removeListener(s, onSignal);
      child.stdout.destroy();
      child.stderr.destroy();
      if (timedOut) writeSync(log, `\nkilled: no result after ${timeoutMs / 1000} seconds\n`);
      closeSync(log);
      done({ status: timedOut ? TIMEOUT_EXIT : code ?? 1, timedOut });
    }

    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { if (!settled) writeSync(log, chunk); });
    child.on('error', (e) => { writeSync(log, `${e.message}\n`); finish(127); });
    // A process left running in the background can hold the pipes open forever, so `close` is not waited for indefinitely.
    child.on('exit', (code) => { drain = setTimeout(() => finish(code), DRAIN_MS); child.once('close', () => finish(code)); });
  });
}
