#!/usr/bin/env node
/**
 * Custom dependency check — the fallback when Dependabot is not available.
 *
 *   node scripts/security/dep-report.mjs                 report, never fail (local use)
 *   node scripts/security/dep-report.mjs --ci            exit 2 on a finding at or above the threshold
 *   node scripts/security/dep-report.mjs --severity medium --dir path/to/project
 *
 * It wraps osv-scanner, which reads lockfiles for most ecosystems, so nothing here is specific to a
 * language. The same code path runs on a developer's machine, in the Claude hook and in CI, so a
 * result seen locally is the result CI will give.
 *
 * Policy: findings at or above the threshold (default `high`) block; lower ones are reported. The only
 * sanctioned way to let a known vulnerability through is an entry in osv-scanner.toml with an
 * `ignoreUntil` date and a `reason` that names who reviewed it. An entry with no expiry, no reason,
 * or one that has expired, is itself an error: an exception nobody revisits is just a hidden defect.
 *
 * Exit codes: 0 clean or report-only, 1 the scan could not run in --ci mode, 2 blocking findings or
 * bad exceptions in --ci mode.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const ORDER = ['low', 'medium', 'high', 'critical'];

/**
 * A severity from whatever the scanner reported: a CVSS base score ("7.5") or a severity word ("HIGH",
 * "MODERATE"). A word is taken as written, because treating a clear "LOW" as unreadable would block on it.
 * A missing or genuinely unparseable value is treated as high, to fail safe.
 */
export function severityFromScore(score) {
  const word = String(score ?? '').trim().toLowerCase();
  if (word === 'moderate') return 'medium';
  if (ORDER.includes(word)) return word;
  const n = Number.parseFloat(score);
  if (!Number.isFinite(n)) return 'high';
  if (n >= 9) return 'critical';
  if (n >= 7) return 'high';
  if (n >= 4) return 'medium';
  return 'low';
}

/** Flatten osv-scanner's JSON into [{ id, package, version, ecosystem, severity, summary }]. */
export function parseOsv(json) {
  const out = [];
  for (const result of json?.results || []) {
    for (const pkg of result.packages || []) {
      const bySeverity = new Map();
      for (const g of pkg.groups || []) for (const id of g.ids || []) bySeverity.set(id, severityFromScore(g.max_severity));
      for (const v of pkg.vulnerabilities || []) {
        out.push({
          id: v.id,
          package: pkg.package?.name,
          version: pkg.package?.version,
          ecosystem: pkg.package?.ecosystem,
          severity: bySeverity.get(v.id) ?? severityFromScore(undefined),
          summary: v.summary || '',
        });
      }
    }
  }
  return out;
}

export const atOrAbove = (severity, threshold) => ORDER.indexOf(severity) >= ORDER.indexOf(threshold);

/**
 * The value of a TOML `key = value` right-hand side: a quoted string (which may contain `#`), or a bare value
 * up to a trailing `# comment`. Multi-line strings and arrays are not supported; osv-scanner entries do not
 * need them.
 */
function tomlValue(rhs) {
  const s = rhs.trim();
  const q = s[0];
  if (q === '"' || q === "'") {
    let out = '';
    for (let i = 1; i < s.length; i++) {
      if (q === '"' && s[i] === '\\' && i + 1 < s.length) { out += s[++i]; continue; }
      if (s[i] === q) return out;
      out += s[i];
    }
    return out; // an unterminated string: keep what there is, the length check will judge it
  }
  return s.replace(/\s+#.*$/, '').trim();
}

/** Parse the `[[IgnoredVulns]]` blocks of osv-scanner.toml without a TOML dependency. */
export function parseExceptions(toml) {
  const blocks = toml.split(/^\s*\[\[IgnoredVulns\]\]\s*(?:#.*)?$/m).slice(1);
  return blocks.map((block) => {
    const entry = {};
    for (const line of block.split(/\r?\n/)) {
      if (/^\s*\[/.test(line)) break; // the next table starts
      if (line.trim().startsWith('#')) continue;
      const m = line.match(/^\s*([A-Za-z]+)\s*=\s*(.+?)\s*$/);
      if (m) entry[m[1]] = tomlValue(m[2]);
    }
    return entry;
  });
}

/** Return a message for every exception that breaks the policy. */
export function checkExceptions(entries, today = new Date().toISOString().slice(0, 10)) {
  const errors = [];
  for (const e of entries) {
    const who = e.id || '(entry with no id)';
    if (!e.id) errors.push('an IgnoredVulns entry has no id');
    if (!e.reason || e.reason.trim().length < 15) errors.push(`${who}: reason is missing or too short; say why it is safe and who reviewed it`);
    if (!e.ignoreUntil) errors.push(`${who}: no ignoreUntil date; an exception without an expiry is never revisited`);
    else if (!/^\d{4}-\d{2}-\d{2}/.test(e.ignoreUntil)) errors.push(`${who}: ignoreUntil "${e.ignoreUntil}" is not a date`);
    else if (e.ignoreUntil.slice(0, 10) < today) errors.push(`${who}: the exception expired on ${e.ignoreUntil.slice(0, 10)}; review it again or remove it`);
  }
  return errors;
}

function flag(argv, name, fallback = null) {
  const i = argv.indexOf(name);
  return i === -1 ? fallback : argv[i + 1] ?? fallback;
}

async function main() {
  const argv = process.argv.slice(2);
  const ci = argv.includes('--ci');
  const dir = resolve(flag(argv, '--dir', '.'));
  let threshold = flag(argv, '--severity');
  if (!threshold) {
    const { loadConfig } = await import('../lib/config.mjs');
    threshold = loadConfig(process.cwd()).security.dependencies.severity;
  }
  if (!ORDER.includes(threshold)) { console.error(`error: --severity must be one of ${ORDER.join(', ')}`); process.exit(1); }

  // Exceptions are checked first: a bad one must be fixed even when the scan is clean.
  const tomlPath = join(dir, 'osv-scanner.toml');
  const exceptionErrors = existsSync(tomlPath) ? checkExceptions(parseExceptions(readFileSync(tomlPath, 'utf8'))) : [];

  const args = ['scan', 'source', '--recursive', '--format', 'json'];
  if (existsSync(tomlPath)) args.push('--config', tomlPath);
  args.push(dir);
  const scan = spawnSync('osv-scanner', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

  if (scan.error) {
    const msg = 'osv-scanner is not installed, so dependencies were not scanned (https://google.github.io/osv-scanner/installation/)';
    if (ci) { console.error(`ERROR ${msg}`); process.exit(1); }
    console.warn(`warn: ${msg}`);
    process.exit(0);
  }

  let findings = [];
  const out = (scan.stdout || '').trim();
  if (out) {
    try { findings = parseOsv(JSON.parse(out)); }
    catch { console.error('ERROR could not read osv-scanner output'); process.exit(ci ? 1 : 0); }
  } else if (scan.status && scan.status !== 1 && !/no package sources found/i.test(scan.stderr || '')) {
    console.error(`ERROR osv-scanner exited ${scan.status}: ${(scan.stderr || '').trim().split('\n').pop()}`);
    process.exit(ci ? 1 : 0);
  }

  const blocking = findings.filter((f) => atOrAbove(f.severity, threshold));
  const lesser = findings.filter((f) => !atOrAbove(f.severity, threshold));
  for (const f of blocking) console.error(`BLOCK ${f.severity.padEnd(8)} ${f.id}  ${f.package}@${f.version} (${f.ecosystem})  ${f.summary}`);
  for (const f of lesser) console.warn(`warn  ${f.severity.padEnd(8)} ${f.id}  ${f.package}@${f.version} (${f.ecosystem})  ${f.summary}`);
  for (const e of exceptionErrors) console.error(`ERROR exception: ${e}`);

  const bad = blocking.length + exceptionErrors.length;
  console.log(`dep-report: ${findings.length} finding(s), ${blocking.length} at or above ${threshold}, ${exceptionErrors.length} bad exception(s)`);
  if (bad && ci) process.exit(2);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
