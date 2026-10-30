import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideProvider } from './resolve-provider.mjs';
import { severityFromScore, parseOsv, atOrAbove, parseExceptions, checkExceptions } from './dep-report.mjs';
import { isManifest } from '../../.claude/hooks/dep-scan.mjs';

test('the scan hook recognises manifests and lockfiles across ecosystems, and nothing else', () => {
  for (const f of ['package.json', 'a/b/package-lock.json', 'requirements-dev.txt', 'go.mod', 'Cargo.lock', 'x/App.csproj', 'pubspec.lock', 'poetry.lock']) assert.ok(isManifest(f), f);
  for (const f of ['README.md', 'src/index.js', 'notes.txt', 'package.json.bak', '', undefined]) assert.ok(!isManifest(f), String(f));
});

// ---- provider selection: Dependabot first, custom as the fallback -----------------------------

const base = { configured: 'auto', repoProvider: 'github', probe: 'unknown', configPresent: false };

test('auto prefers Dependabot when alerts are enabled', () => {
  assert.equal(decideProvider({ ...base, probe: 'enabled' }).provider, 'dependabot');
});

test('auto prefers Dependabot when a dependabot.yml exists, even if the probe could not confirm', () => {
  const r = decideProvider({ ...base, configPresent: true });
  assert.equal(r.provider, 'dependabot');
  assert.match(r.reason, /could not be confirmed/);
});

test('auto falls back to the custom check when Dependabot is neither enabled nor configured', () => {
  assert.equal(decideProvider(base).provider, 'custom');
});

test('auto falls back to custom on any non-GitHub remote, even with a dependabot.yml present', () => {
  for (const repoProvider of ['bitbucket', 'other', 'none']) {
    const r = decideProvider({ ...base, repoProvider, probe: 'enabled', configPresent: true });
    assert.equal(r.provider, 'custom', repoProvider);
    assert.match(r.reason, /GitHub feature/);
  }
});

test('forcing custom always wins, and forcing dependabot off GitHub warns and falls back', () => {
  assert.equal(decideProvider({ ...base, configured: 'custom', probe: 'enabled', configPresent: true }).provider, 'custom');
  const off = decideProvider({ ...base, configured: 'dependabot', repoProvider: 'bitbucket' });
  assert.equal(off.provider, 'custom');
  assert.equal(off.warnings.length, 1);
  assert.equal(decideProvider({ ...base, configured: 'dependabot' }).provider, 'dependabot');
});

// ---- the custom scanner's parsing and policy --------------------------------------------------

test('scores map to severities and an unreadable score fails safe', () => {
  assert.deepEqual(['9.8', '7.5', '5.0', '2.1', undefined, 'n/a'].map(severityFromScore), ['critical', 'high', 'medium', 'low', 'high', 'high']);
  assert.ok(atOrAbove('critical', 'high') && atOrAbove('high', 'high') && !atOrAbove('medium', 'high'));
});

test('osv-scanner JSON is flattened with each vulnerability keeping its group severity', () => {
  const json = { results: [{ packages: [{ package: { name: 'left-pad', version: '1.0.0', ecosystem: 'npm' }, vulnerabilities: [{ id: 'GHSA-1', summary: 'bad' }, { id: 'GHSA-2' }], groups: [{ ids: ['GHSA-1'], max_severity: '9.1' }, { ids: ['GHSA-2'], max_severity: '3.0' }] }] }] };
  const f = parseOsv(json);
  assert.equal(f.length, 2);
  assert.equal(f[0].severity, 'critical');
  assert.equal(f[0].package, 'left-pad');
  assert.equal(f[1].severity, 'low');
  assert.deepEqual(parseOsv({}), []);
});

const TOML = `
# comment
[[IgnoredVulns]]
id = "GHSA-aaaa"
ignoreUntil = 2099-01-01
reason = "Unreachable: only used in tests. Reviewed by A. Reviewer on 2026-10-01"

[[IgnoredVulns]]
id = "GHSA-bbbb"
reason = "ok"
`;

test('exceptions are parsed and held to the policy', () => {
  const entries = parseExceptions(TOML);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].id, 'GHSA-aaaa');
  assert.deepEqual(checkExceptions([entries[0]], '2026-10-30'), []);
  const errors = checkExceptions([entries[1]], '2026-10-30').join('\n');
  assert.match(errors, /reason is missing or too short/);
  assert.match(errors, /no ignoreUntil/);
});

test('an expired exception is an error', () => {
  const e = [{ id: 'GHSA-x', ignoreUntil: '2026-01-01', reason: 'Unreachable, reviewed by someone on a date' }];
  assert.match(checkExceptions(e, '2026-10-30')[0], /expired on 2026-01-01/);
});

test('severity words are taken as written, and an unreadable value still fails safe', () => {
  assert.deepEqual(['LOW', 'Moderate', 'medium', 'HIGH', 'CRITICAL'].map(severityFromScore), ['low', 'medium', 'medium', 'high', 'critical']);
  assert.equal(severityFromScore('whatever'), 'high');
  assert.equal(severityFromScore(null), 'high');
  assert.equal(atOrAbove(severityFromScore('LOW'), 'high'), false, 'a clear LOW must not block at the default threshold');
});

test('trailing comments are stripped, but a # inside a quoted string is kept', () => {
  const toml = [
    '[[IgnoredVulns]]  # a note on the table',
    'id = "GHSA-1111"   # the advisory',
    'ignoreUntil = 2099-06-30 # revisit after the release',
    'reason = "Unreachable: see issue #42. Reviewed by A. Reviewer on 2026-10-01" # more',
  ].join('\n');
  const [e] = parseExceptions(toml);
  assert.equal(e.id, 'GHSA-1111');
  assert.equal(e.ignoreUntil, '2099-06-30');
  assert.equal(e.reason, 'Unreachable: see issue #42. Reviewed by A. Reviewer on 2026-10-01');
  assert.deepEqual(checkExceptions([e], '2026-10-30'), [], 'a commented date must still be recognised as a date');
});

test('CRLF files and single-quoted values parse too', () => {
  const [e] = parseExceptions("[[IgnoredVulns]]\r\nid = 'GHSA-2222'\r\nignoreUntil = 2099-01-01\r\nreason = 'Safe: test-only, reviewed by Alex on 2026-10-30'\r\n");
  assert.equal(e.id, 'GHSA-2222');
  assert.equal(e.reason, 'Safe: test-only, reviewed by Alex on 2026-10-30');
});

test('a commented-out template yields no exceptions', () => {
  assert.deepEqual(parseExceptions('# [[IgnoredVulns]]\n# id = "x"\n'), []);
});
