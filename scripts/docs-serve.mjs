#!/usr/bin/env node
/**
 * Serve the docs folder so the hub (index, browse, viewer) works in a browser.
 *
 *   node scripts/docs-serve.mjs [--port 5757]
 *
 * Why a server at all: browsers refuse fetch() on file://, and the browse page reads the folder
 * tree live so it can never go stale. This is that live reader, on `node:http` only, so the
 * template keeps its zero-install property.
 *
 * What it protects against, and no more than that:
 *   - It binds to 127.0.0.1, so nothing else on the network can connect.
 *   - It answers only requests whose Host header names this server (127.0.0.1 or localhost on its own
 *     port). A web page on another site cannot read your docs through a DNS-rebinding trick, because the
 *     browser would send that site's name in Host, and that is refused.
 *   - Every path is resolved, then its real location (symlinks followed) is checked to lie inside the docs
 *     folder, so `..`, encoded traversal and a symlink pointing outside are all refused.
 *   - Dotfiles and dot-directories are neither listed nor served.
 *   - It serves GET and HEAD only.
 * It is a local reading aid. Do not expose it to a network, and do not put a secret in docs/.
 *
 * Endpoints:
 *   GET /<path>              a static file from docs/
 *   GET /__ls?dir=<rel>      { dir, entries: [{ name, type: 'dir'|'file', ext, size }] }
 */
import { createServer } from 'node:http';
import { readFile, readdir, stat, realpath } from 'node:fs/promises';
import { resolve, join, extname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './lib/config.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.pdf': 'application/pdf', '.ico': 'image/x-icon',
};

/** Resolve a request path under `root`, or null when it would escape or names a dotfile. */
export function safeResolve(root, rel) {
  let decoded;
  try { decoded = decodeURIComponent(rel); } catch { return null; }
  if (decoded.includes('\0')) return null;
  if (decoded.split(/[\\/]/).some((seg) => seg.startsWith('.') && seg !== '' && seg !== '.' && seg !== '..')) return null;
  const abs = resolve(root, '.' + (decoded.startsWith('/') ? decoded : '/' + decoded));
  return abs === root || abs.startsWith(root + sep) ? abs : null;
}

/** Is the Host header one this server should answer? Exactly 127.0.0.1 or localhost, on its own port. */
export function hostAllowed(hostHeader, port) {
  const m = String(hostHeader || '').match(/^(127\.0\.0\.1|localhost)(?::(\d+))?$/i);
  return !!m && Number(m[2] ?? 80) === Number(port);
}

/** Does the real location of `p` (symlinks followed) lie inside the real docs root? */
async function insideRealRoot(realRoot, p) {
  try {
    const real = await realpath(p);
    return real === realRoot || real.startsWith(realRoot + sep);
  } catch {
    return false; // a path that does not exist cannot be shown to be inside
  }
}

export function createDocsServer(root) {
  const base = resolve(root);
  let realBase = null;
  return createServer(async (req, res) => {
    const send = (code, body, type = 'text/plain; charset=utf-8', extra = {}) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
      res.end(body);
    };
    try {
      if (!hostAllowed(req.headers.host, req.socket.localPort)) return send(403, 'forbidden host');
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'method not allowed', undefined, { Allow: 'GET, HEAD' });
      realBase ??= await realpath(base);
      const url = new URL(req.url, 'http://localhost');

      if (url.pathname === '/__ls') {
        const dir = safeResolve(base, url.searchParams.get('dir') || '/');
        if (!dir) return send(400, 'bad path');
        const st = await stat(dir).catch(() => null);
        if (!st) return send(404, 'not found');
        if (!st.isDirectory()) return send(400, 'not a folder');
        if (!(await insideRealRoot(realBase, dir))) return send(400, 'bad path');
        const entries = [];
        for (const name of await readdir(dir)) {
          if (name.startsWith('.')) continue;
          const full = join(dir, name);
          if (!(await insideRealRoot(realBase, full))) continue; // a symlink that leads outside is not listed
          const s = await stat(full).catch(() => null);
          if (!s) continue;
          entries.push({ name, type: s.isDirectory() ? 'dir' : 'file', ext: s.isDirectory() ? '' : extname(name).toLowerCase(), size: s.isDirectory() ? 0 : s.size });
        }
        entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.type === 'dir' ? -1 : 1));
        return send(200, JSON.stringify({ dir: url.searchParams.get('dir') || '/', entries }), MIME['.json']);
      }

      let target = safeResolve(base, url.pathname === '/' ? '/index.html' : url.pathname);
      if (!target) return send(400, 'bad path');
      let st = await stat(target).catch(() => null);
      if (st?.isDirectory()) { target = join(target, 'index.html'); st = await stat(target).catch(() => null); }
      if (!st || !st.isFile()) return send(404, 'not found');
      if (!(await insideRealRoot(realBase, target))) return send(400, 'bad path');
      const body = await readFile(target);
      return send(200, req.method === 'HEAD' ? '' : body, MIME[extname(target).toLowerCase()] || 'application/octet-stream');
    } catch (e) {
      return send(500, `error: ${e.message}`);
    }
  });
}

function main() {
  const i = process.argv.indexOf('--port');
  const port = i === -1 ? 5757 : Number(process.argv[i + 1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) { console.error('error: --port must be 1-65535'); process.exit(1); }
  const cfg = loadConfig(process.cwd());
  const server = createDocsServer(cfg.dirs.docs);
  server.on('error', (e) => { console.error(`error: ${e.code === 'EADDRINUSE' ? `port ${port} is in use (try --port)` : e.message}`); process.exit(1); });
  server.listen(port, '127.0.0.1', () => console.log(`docs hub: http://127.0.0.1:${port}/   (Ctrl+C to stop)`));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
