#!/usr/bin/env node
/**
 * Decide which dependency-security provider a repository should use: GitHub Dependabot when it
 * is available, otherwise the custom check in scripts/security/dep-report.mjs.
 *
 *   node scripts/security/resolve-provider.mjs            prints the choice and why
 *   node scripts/security/resolve-provider.mjs --json     machine-readable
 *   node scripts/security/resolve-provider.mjs --github-output   also writes provider=<x> to $GITHUB_OUTPUT
 *
 * The rule is configured by `security.dependencies.provider` in docket.config.json:
 *   auto        prefer Dependabot, fall back to custom (the default)
 *   dependabot  use Dependabot; if the remote is not GitHub that is impossible, so fall back with a warning
 *   custom      always use the custom check
 *
 * In `auto` mode Dependabot counts as available when the remote is GitHub AND either the
 * repository reports vulnerability alerts as enabled, or a .github/dependabot.yml exists. The second
 * condition matters because a CI token usually cannot read the alerts setting, so a failed probe from
 * inside CI says nothing about whether Dependabot is in use. A config file is the evidence that it is.
 *
 * The choice is always printed, so it is never silent. Nothing here fails the caller: an
 * unreadable remote or a missing `gh` just selects the custom check.
 */
import { existsSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { describeRemote } from '../lib/remote.mjs';

/**
 * Pure decision. `probe` is 'enabled' when the alerts endpoint answered yes, anything else
 * ('disabled', 'unknown') when it did not.
 * @returns {{ provider: 'dependabot'|'custom', reason: string, warnings: string[] }}
 */
export function decideProvider({ configured, repoProvider, probe, configPresent }) {
  const warnings = [];
  if (configured === 'custom') return { provider: 'custom', reason: 'forced by security.dependencies.provider', warnings };

  if (repoProvider !== 'github') {
    if (configured === 'dependabot') warnings.push(`provider is set to "dependabot" but the remote is "${repoProvider}"; Dependabot only exists on GitHub, so the custom check is used`);
    return { provider: 'custom', reason: `Dependabot is a GitHub feature and the remote is "${repoProvider}"`, warnings };
  }
  if (configured === 'dependabot') return { provider: 'dependabot', reason: 'forced by security.dependencies.provider', warnings };

  if (probe === 'enabled') return { provider: 'dependabot', reason: 'Dependabot alerts are enabled for this repository', warnings };
  if (configPresent) return { provider: 'dependabot', reason: '.github/dependabot.yml exists (the alerts setting could not be confirmed with this credential)', warnings };
  return { provider: 'custom', reason: 'Dependabot is not enabled and has no .github/dependabot.yml', warnings };
}

/** Ask GitHub whether vulnerability alerts are on. 204 means yes; anything else is "not confirmed". */
export function probeAlerts({ owner, repo }, cwd = process.cwd()) {
  const gh = spawnSync('gh', ['api', `repos/${owner}/${repo}/vulnerability-alerts`, '--silent'], { cwd, encoding: 'utf8' });
  if (gh.error) return 'unknown'; // gh is not installed
  return gh.status === 0 ? 'enabled' : 'unknown';
}

export function resolveProvider(cwd = process.cwd()) {
  const cfg = loadConfig(cwd);
  const remote = describeRemote(cwd, cfg.repository.provider);
  const configPresent = existsSync(join(cwd, '.github', 'dependabot.yml')) || existsSync(join(cwd, '.github', 'dependabot.yaml'));
  const wantProbe = remote.provider === 'github' && cfg.security.dependencies.provider === 'auto' && !configPresent;
  const probe = wantProbe ? probeAlerts(remote, cwd) : 'unknown';
  return {
    ...decideProvider({ configured: cfg.security.dependencies.provider, repoProvider: remote.provider, probe, configPresent }),
    severity: cfg.security.dependencies.severity,
  };
}

function main() {
  const argv = process.argv.slice(2);
  const r = resolveProvider(process.cwd());
  if (argv.includes('--json')) console.log(JSON.stringify(r));
  else {
    for (const w of r.warnings) console.warn(`warn: ${w}`);
    console.log(`dependency security provider: ${r.provider} (${r.reason})`);
  }
  if (argv.includes('--github-output') && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `provider=${r.provider}\nseverity=${r.severity}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
