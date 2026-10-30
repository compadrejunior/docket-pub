/**
 * `.env` loader — no dependency, because Docket deliberately has none.
 *
 * Already-exported environment variables always win over the file, so CI can supply
 * credentials as real environment variables with no `.env` present at all.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export function loadEnv(cwd = process.cwd()) {
  const path = join(cwd, '.env');
  const env = { ...process.env };
  if (!existsSync(path)) return env;

  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in env)) env[key] = value; // exported value wins
  }
  return env;
}

/**
 * Report which of `keys` are missing or blank. Callers use this to warn and exit 0
 * rather than failing — a missing credential must never break the local pipeline.
 */
export function missingEnv(env, keys) {
  return keys.filter((k) => !env[k] || !String(env[k]).trim());
}
