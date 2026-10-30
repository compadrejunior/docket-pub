#!/usr/bin/env node
/**
 * PostToolUse hook (opt-in): after Claude edits a dependency manifest or lockfile, run the custom
 * dependency check and report a blocking finding straight away, while the change is still fresh.
 *
 * It is NOT wired in .claude/settings.json by default. docs/integrations/dependency-security/README.md
 * shows the block to add. It always uses the custom scanner, because Dependabot has no local mode.
 * Like every Docket hook it fails open: a missing scanner or a crash never blocks an edit.
 *
 * A PostToolUse hook runs after the edit has happened, so exit 2 cannot undo it. What it does is put
 * the finding in front of Claude immediately, so the next step is to fix the dependency.
 */
import { basename, resolve, isAbsolute, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readPayload, block, guard, ROOT } from './lib.mjs';

const MANIFESTS = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock',
  'requirements.txt', 'Pipfile', 'Pipfile.lock', 'poetry.lock', 'pyproject.toml', 'uv.lock',
  'go.mod', 'go.sum', 'Cargo.toml', 'Cargo.lock', 'pubspec.yaml', 'pubspec.lock',
  'pom.xml', 'build.gradle', 'build.gradle.kts', 'gradle.lockfile', 'Gemfile', 'Gemfile.lock',
  'composer.json', 'composer.lock', 'packages.lock.json', 'mix.lock',
]);

/** Is this path a dependency manifest or lockfile? Matches on the file name only. */
export const isManifest = (file) => {
  const name = basename(String(file || ''));
  return MANIFESTS.has(name) || /^requirements.*\.txt$/i.test(name) || /\.(csproj|fsproj)$/i.test(name);
};

/** Is the file inside the repository? A manifest elsewhere is not ours to scan. The separator matters:
 *  /repo-other/package.json must not count as being inside /repo. */
export const insideRoot = (file, root) => {
  const abs = isAbsolute(file) ? resolve(file) : resolve(root, file);
  return abs.startsWith(resolve(root) + sep);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  guard(async () => {
    const payload = readPayload();
    const file = payload.tool_input?.file_path;
    if (!['Write', 'Edit', 'MultiEdit'].includes(payload.tool_name) || !isManifest(file) || !insideRoot(file, ROOT)) return;
    const r = spawnSync(process.execPath, [resolve(ROOT, 'scripts', 'security', 'dep-report.mjs'), '--ci', '--dir', ROOT], { cwd: ROOT, encoding: 'utf8' });
    if (r.status === 2) block(`Dependency check failed after editing ${basename(file)}:\n${r.stderr.trim()}\nFix the dependency, or add a reviewed, expiring exception to osv-scanner.toml.`);
    // any other status (clean, scanner missing, scan error) is not a reason to interrupt
  });
}
