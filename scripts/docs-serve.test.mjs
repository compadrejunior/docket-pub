import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import http from 'node:http';
import { createDocsServer, safeResolve, hostAllowed } from './docs-serve.mjs';

const REAL = resolve(import.meta.dirname, '..', 'docs');

test('safeResolve keeps every path inside the root and refuses dotfiles', () => {
  assert.equal(safeResolve(REAL, '/'), REAL);
  assert.ok(safeResolve(REAL, '/project/DASHBOARD.md').startsWith(REAL));
  assert.equal(safeResolve(REAL, '/../package.json'), null);
  assert.equal(safeResolve(REAL, '/%2e%2e/%2e%2e/secret'), null);
  assert.equal(safeResolve(REAL, '/a/../../b'), null);
  assert.equal(safeResolve(REAL, '/x%00y'), null);
  assert.equal(safeResolve(REAL, '/%E0%A4%A'), null, 'malformed encoding is rejected, not thrown');
  assert.equal(safeResolve(REAL, '/.env'), null);
  assert.equal(safeResolve(REAL, '/project/.hidden/x.md'), null);
  assert.equal(safeResolve(REAL, '/%2eenv'), null, 'an encoded dot is still a dot');
});

test('only this server by name and port is an acceptable Host', () => {
  assert.equal(hostAllowed('127.0.0.1:5757', 5757), true);
  assert.equal(hostAllowed('localhost:5757', 5757), true);
  assert.equal(hostAllowed('LOCALHOST:5757', 5757), true);
  assert.equal(hostAllowed('evil.example:5757', 5757), false, 'a rebinding page sends its own name');
  assert.equal(hostAllowed('127.0.0.1:9999', 5757), false);
  assert.equal(hostAllowed('127.0.0.1.evil.example:5757', 5757), false);
  assert.equal(hostAllowed('', 5757), false);
  assert.equal(hostAllowed(undefined, 5757), false);
});

/** Make a raw request, so the Host header can be set to anything (fetch will not allow it). */
function request(port, path, { method = 'GET', host } = {}) {
  return new Promise((resolveReq, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers: { Host: host ?? `127.0.0.1:${port}` } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolveReq({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function withServer(root, fn) {
  const server = createDocsServer(root);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { await fn(server.address().port); } finally { await new Promise((r) => server.close(r)); }
}

test('the server lists, serves and refuses', async () => {
  await withServer(REAL, async (port) => {
    const ls = JSON.parse((await request(port, '/__ls?dir=/')).body);
    assert.ok(ls.entries.some((e) => e.name === 'project' && e.type === 'dir'));
    assert.ok(ls.entries.every((e) => !e.name.startsWith('.')));

    const md = await request(port, '/LOCATIONS.md');
    assert.equal(md.status, 200);
    assert.match(md.headers['content-type'], /markdown/);

    assert.equal((await request(port, '/nope.md')).status, 404);
    assert.equal((await request(port, `/__ls?dir=${encodeURIComponent('/../scripts')}`)).status, 400);
    assert.equal((await request(port, '/..%2fCLAUDE.md')).status, 400);
    assert.equal((await request(port, '/', { method: 'POST' })).status, 405);
    assert.equal((await request(port, '/', { method: 'POST' })).headers.allow, 'GET, HEAD');
    assert.equal((await request(port, '/LOCATIONS.md', { method: 'HEAD' })).status, 200);
  });
});

test('a foreign Host header is refused, so a rebinding page cannot read the docs', async () => {
  await withServer(REAL, async (port) => {
    assert.equal((await request(port, '/LOCATIONS.md', { host: 'evil.example' })).status, 403);
    assert.equal((await request(port, '/__ls?dir=/', { host: `evil.example:${port}` })).status, 403);
    assert.equal((await request(port, '/LOCATIONS.md', { host: `localhost:${port}` })).status, 200);
  });
});

test('/__ls on a file or a missing folder is a clean 400 or 404, not a crash', async () => {
  await withServer(REAL, async (port) => {
    assert.equal((await request(port, '/__ls?dir=/LOCATIONS.md')).status, 400);
    assert.equal((await request(port, '/__ls?dir=/no-such-folder')).status, 404);
  });
});

test('dotfiles are neither listed nor served', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'docket-serve-'));
  try {
    writeFileSync(join(dir, 'index.html'), 'ok');
    writeFileSync(join(dir, '.secret'), 'hidden');
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git', 'config'), 'x');
    await withServer(dir, async (port) => {
      assert.equal((await request(port, '/.secret')).status, 400);
      assert.equal((await request(port, '/.git/config')).status, 400);
      assert.deepEqual(JSON.parse((await request(port, '/__ls?dir=/')).body).entries.map((e) => e.name), ['index.html']);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a symlink that leads outside the docs folder is neither served nor listed', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'docket-serve-link-'));
  const outside = mkdtempSync(join(tmpdir(), 'docket-serve-outside-'));
  try {
    writeFileSync(join(outside, 'private.txt'), 'private');
    writeFileSync(join(dir, 'index.html'), 'ok');
    try { symlinkSync(join(outside, 'private.txt'), join(dir, 'link.txt')); symlinkSync(outside, join(dir, 'linkdir'), 'junction'); }
    catch { return t.skip('this account cannot create symlinks here'); }
    await withServer(dir, async (port) => {
      assert.equal((await request(port, '/link.txt')).status, 400);
      assert.equal((await request(port, '/linkdir/private.txt')).status, 400);
      const names = JSON.parse((await request(port, '/__ls?dir=/')).body).entries.map((e) => e.name);
      assert.deepEqual(names, ['index.html'], 'the symlinks must not appear');
    });
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); }
});
