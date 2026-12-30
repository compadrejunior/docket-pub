import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { adoptionReport, contentHash } from '../lib/adoption.mjs';

const ADOPT = resolve(import.meta.dirname, 'adopt.mjs');

function target(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'docket-adopt-'));
  const write = (path, text) => { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), text); };
  for (const [path, text] of Object.entries(files)) write(path, text);
  const read = (path) => readFileSync(join(dir, path), 'utf8');
  const adopt = (...args) => { const r = spawnSync(process.execPath, [ADOPT, dir, ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  const node = (script) => spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
  return { dir, write, read, adopt, node, has: (p) => existsSync(join(dir, p)), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('an empty repository gets a working backlog, and a second run changes nothing', () => {
  const t = target();
  try {
    assert.equal((t.adopt('--dry-run'), t.has('CLAUDE.md')), false);
    t.adopt();
    const gen = t.node('scripts/pm/generate-dashboard.mjs');
    assert.equal(gen.status, 0, gen.stderr);
    assert.equal(t.node('scripts/pm/check-docs.mjs').status, 0);
    assert.match(t.adopt(), /^0 added, 0 updated, 0 merged, 0 left/);
    const report = adoptionReport(t.dir);
    assert.deepEqual(report.changed, []);
    assert.equal(report.placeholders.length, 2, 'the product name and the seed epic');
  } finally { t.cleanup(); }
});

test('what the team had is kept, offered the new version, or merged', () => {
  const t = target({
    'CLAUDE.md': 'ours\n',
    '.gitignore': 'dist/\n',
    '.claude/settings.json': JSON.stringify({ model: 'x', permissions: { allow: ['Bash(ls)'] } }),
    'docket.config.json': '{ "product": { "name": "Theirs" } }',
  });
  try {
    const out = t.adopt();
    assert.equal(t.read('CLAUDE.md'), 'ours\n');
    assert.ok(t.has('CLAUDE.md.template-new'));
    assert.match(t.read('.gitignore'), /^dist\/\n[\s\S]*\.env\n/);
    const settings = JSON.parse(t.read('.claude/settings.json'));
    assert.equal(settings.model, 'x');
    assert.ok(settings.permissions.allow.includes('Bash(ls)') && settings.permissions.allow.length > 1);
    assert.ok(settings.hooks.PreToolUse.length);
    assert.match(t.read('docket.config.json'), /Theirs/);
    assert.match(out, /agent\.autonomy is not set/);
    t.adopt();
    assert.deepEqual(JSON.parse(t.read('.claude/settings.json')), settings, 'merging twice adds nothing');
  } finally { t.cleanup(); }
});

test('an upgrade updates untouched files and leaves edited ones', () => {
  const t = target();
  try {
    t.adopt();
    const manifest = JSON.parse(t.read('.claude/docket-manifest.json'));
    // Pretend the template last wrote an older version of one file, and that the team edited another.
    t.write('docs/LOCATIONS.md', 'older template text\n');
    manifest.files['docs/LOCATIONS.md'] = contentHash('docs/LOCATIONS.md', 'older template text\n');
    t.write('.claude/docket-manifest.json', JSON.stringify(manifest));
    t.write('docs/project/SDLC.md', 'our process\n');
    t.adopt();
    assert.notEqual(t.read('docs/LOCATIONS.md'), 'older template text\n');
    assert.equal(t.read('docs/project/SDLC.md'), 'our process\n');
    assert.ok(t.has('docs/project/SDLC.md.template-new'));
    const report = adoptionReport(t.dir);
    assert.deepEqual(report.changed, ['docs/project/SDLC.md']);
    assert.deepEqual(report.pending, ['docs/project/SDLC.md.template-new']);
  } finally { t.cleanup(); }
});
