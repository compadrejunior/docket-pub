#!/usr/bin/env node
/**
 * Print the ATLASSIAN_MCP_BASIC value for the `mcp-token` route.
 *
 * This exists because the obvious way to produce it — a base64 shell pipeline — is
 * unreliable across shells. `printf '%s' "..." | base64 -w0` needs GNU coreutils and a
 * POSIX shell; run it in PowerShell or cmd and you get a value that encodes cleanly,
 * looks plausible, and then fails authentication with a bare 401 that says nothing about
 * why. Node is already required to run Docket at all, so building it here works
 * identically on every platform.
 *
 * Reads the credentials from .env so the token never has to be retyped or pasted into a
 * shell history.
 *
 * Usage: node scripts/mcp-credential.mjs
 */
import { loadEnv, missingEnv } from './lib/env.mjs';
import { inspectBasicCredential } from './lib/routes.mjs';

const env = loadEnv(process.cwd());
const missing = missingEnv(env, ['ATLASSIAN_USER_NAME', 'ATLASSIAN_API_TOKEN']);

if (missing.length) {
  console.error(`✗ .env is missing: ${missing.join(', ')}`);
  console.error('  Fill those in first — see .env.example.');
  process.exit(1);
}

const value = Buffer.from(`${env.ATLASSIAN_USER_NAME}:${env.ATLASSIAN_API_TOKEN}`).toString('base64');

// Verify what we just built decodes the way the MCP server will read it, rather than
// trusting that it must be fine because we made it.
const shape = inspectBasicCredential(value);
if (!shape.ok) {
  console.error(`✗ the generated value is malformed — ${shape.detail}`);
  console.error('  Check ATLASSIAN_USER_NAME and ATLASSIAN_API_TOKEN in .env.');
  process.exit(1);
}

// Print the ready-to-paste command rather than the bare value plus instructions. The
// value has to be copied exactly, and every extra step between generating it and using
// it is a chance to paste the wrong thing.
const isWindows = process.platform === 'win32';
const command = isWindows
  ? `$env:ATLASSIAN_MCP_BASIC = "${value}"`
  : `export ATLASSIAN_MCP_BASIC="${value}"`;
const profile = isWindows ? '$PROFILE' : '~/.bashrc (or ~/.zshrc)';

console.log(`Credential for ${shape.user}. Run this in the shell you start Claude Code from:`);
console.log('');
console.log(command);
console.log('');
console.log(`Add the same line to ${profile} to keep it, then restart Claude Code and check with:`);
console.log('');
console.log('  node scripts/doctor.mjs');
