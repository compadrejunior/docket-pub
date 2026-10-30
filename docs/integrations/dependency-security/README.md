# Dependency security

An opt-in pack for repositories that adopt Docket and have dependencies. Docket itself has none, so nothing here is active in the template: the files below are copied into an adopting repository, usually by the `docket-init` skill when it detects a manifest or lockfile.

## The rule

Prefer GitHub Dependabot when it is available, and fall back to the custom check when it is not. `node scripts/security/resolve-provider.mjs` makes that choice, prints it with the reason, and the workflow follows it.

The setting lives in `docket.config.json`:

```json
"security": { "dependencies": { "provider": "auto", "severity": "high" } }
```

`provider` is `auto` (the default), `dependabot` or `custom`. `severity` is the lowest level that blocks: `low`, `medium`, `high` or `critical`.

In `auto` mode Dependabot counts as available when the remote is GitHub and either the repository reports vulnerability alerts as enabled or a `.github/dependabot.yml` exists. The second condition is there because a CI token usually cannot read the alerts setting, so a failed check from inside CI says nothing about whether Dependabot is in use; the config file is the evidence. Any other remote, including Bitbucket, selects the custom check. Forcing `dependabot` on a non-GitHub remote warns and falls back.

## What is in the pack

| File | Copy to | Used by |
|---|---|---|
| `dependency-security.yml` | `.github/workflows/dependency-security.yml` | Both paths |
| `dependabot.yml` | `.github/dependabot.yml` | The Dependabot path |
| `osv-scanner.toml` | `osv-scanner.toml` at the repository root | The custom path |

The scripts are already in Docket: `scripts/security/resolve-provider.mjs` and `scripts/security/dep-report.mjs`.

## The two paths

**Dependabot.** Security updates arrive as pull requests, and the workflow fails the check while any open alert at or above `severity` exists. If the workflow's token cannot read the alerts (the default `GITHUB_TOKEN` often cannot), Dependabot is not actually protecting that pull request, so the job warns and **runs the custom scan instead**, rather than passing with nothing checked. That is the same rule applied to the failure case: Dependabot first, the custom check when Dependabot cannot answer. To use Dependabot here, add a `DEPENDABOT_ALERTS_TOKEN` repository secret with read access to Dependabot alerts.

**Custom.** The workflow installs `osv-scanner` at a pinned version and verifies its checksum before running it, then runs `dep-report.mjs --ci`. To pin the binary itself, set a repository variable `OSV_SCANNER_SHA256` to the digest for that version; otherwise the release's own checksum file is used. Findings at or above `severity` fail the check.

The only sanctioned way to let a known vulnerability through on the custom path is an `osv-scanner.toml` entry with an `ignoreUntil` date and a `reason` that says why it is safe and who reviewed it. An entry with no expiry, no reason, or one that has expired fails the check.

## Why it always runs

The workflow triggers on every pull request, with no path filter, plus a weekly schedule. A trigger-level path filter leaves a required check pending forever on a pull request that touches no manifest, and that pull request can then never merge. The weekly run catches advisories published against code that did not change.

## Optional local hook

`.claude/hooks/dep-scan.mjs` runs the custom check right after Claude edits a manifest or lockfile, so a vulnerable dependency is caught while the change is fresh. It is not wired by default. To enable it, add this to `.claude/settings.json`:

```json
"PostToolUse": [
  {
    "matcher": "Write|Edit|MultiEdit",
    "hooks": [{ "type": "command", "command": "node .claude/hooks/dep-scan.mjs" }]
  }
]
```

It always uses the custom scanner, because Dependabot has no local mode, and it fails open: a missing `osv-scanner` or a crash never blocks an edit. It runs after the edit has happened, so it cannot undo it; what it does is put the finding in front of Claude immediately, so the next step is to fix the dependency.

## Not included

Docket does not ship an install-time guard that checks package age or looks for look-alike names. That check depends on one ecosystem's registry and would break the stack-agnostic rule. A project that wants one can add it as its own hook.
