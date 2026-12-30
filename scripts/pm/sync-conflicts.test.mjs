import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { remoteFingerprint, editedInJira, recordBaseline } from '../lib/conflicts.mjs';

test('the fingerprint ignores key order and sees an edited description', () => {
  const issue = (description) => ({ fields: { summary: 's', description, priority: { name: 'High' } } });
  assert.equal(remoteFingerprint(issue({ type: 'doc', version: 1 })), remoteFingerprint(issue({ version: 1, type: 'doc' })));
  assert.notEqual(remoteFingerprint(issue({ type: 'doc', version: 1 })), remoteFingerprint(issue({ type: 'doc', version: 2 })));
});

test('an issue without a baseline is written as before, and gains one', async () => {
  let summary = 'one';
  const request = async () => ({ fields: { summary } });
  const state = { updated: { 'A-1': 'yesterday' } };
  assert.equal(await editedInJira(request, state, 'A-1'), false);
  await recordBaseline(request, state, 'A-1');
  assert.equal(state.updated['A-1'], undefined);
  assert.equal(await editedInJira(request, state, 'A-1'), false);
  summary = 'edited by someone';
  assert.equal(await editedInJira(request, state, 'A-1'), true);
});

// A stand-in for Confluence: one page whose version the test can move, and a log of the writes.
const STUB = `
import { readFileSync, writeFileSync } from 'node:fs';
const load = () => JSON.parse(readFileSync('remote.json', 'utf8'));
globalThis.fetch = async (url, o = {}) => {
  const u = String(url), method = o.method || 'GET', remote = load();
  let out = {};
  if (u.includes('tenant_info')) out = { cloudId: 'c' };
  else if (u.includes('/spaces?')) out = { results: [{ id: '1' }] };
  else if (u.includes('/pages')) {
    if (method === 'POST') { remote.writes++; remote.next = (remote.next || 0) + 1; remote.pages[remote.next] = 1; out = { id: String(remote.next), version: { number: 1 } }; }
    else { const id = u.split('/pages/')[1].split('?')[0]; if (method === 'PUT') { remote.writes++; remote.pages[id]++; } out = { id, version: { number: remote.pages[id] } }; }
    writeFileSync('remote.json', JSON.stringify(remote));
  }
  return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
};
`;

test('a page edited in Confluence is left alone until --force', () => {
  const dir = mkdtempSync(join(tmpdir(), 'docket-conflict-'));
  try {
    mkdirSync(join(dir, 'docs'));
    writeFileSync(join(dir, 'docs', 'a.md'), '# A\n\nfirst\n');
    writeFileSync(join(dir, 'docket.config.json'), JSON.stringify({ confluence: { enabled: true, site: 'example.atlassian.net', spaceKey: 'X' } }));
    writeFileSync(join(dir, 'stub.mjs'), STUB);
    writeFileSync(join(dir, 'remote.json'), JSON.stringify({ pages: {}, writes: 0 }));
    const sync = (...args) => {
      const r = spawnSync(process.execPath, ['--import', pathToFileURL(join(dir, 'stub.mjs')).href, resolve(import.meta.dirname, '../confluence/confluence-apply.mjs'), ...args], {
        cwd: dir, encoding: 'utf8', env: { ...process.env, ATLASSIAN_USER_NAME: 'u', ATLASSIAN_API_TOKEN: 't' },
      });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    const remote = () => JSON.parse(readFileSync(join(dir, 'remote.json'), 'utf8'));

    sync();
    const data = remote();
    assert.ok(data.writes > 0);
    for (const id of Object.keys(data.pages)) data.pages[id] += 1; // someone edits every page in Confluence
    writeFileSync(join(dir, 'remote.json'), JSON.stringify(data));
    writeFileSync(join(dir, 'docs', 'a.md'), '# A\n\nsecond\n');

    assert.match(sync(), /docs\/a\.md: the page .* was edited in Confluence/);
    assert.equal(remote().writes, data.writes, 'nothing was overwritten');
    assert.match(sync(), /was edited in Confluence/, 'it stays pending');
    sync('--force');
    assert.ok(remote().writes > data.writes);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const JIRA_STUB = `
import { readFileSync, writeFileSync } from 'node:fs';
const load = () => JSON.parse(readFileSync('remote.json', 'utf8'));
globalThis.fetch = async (url, o = {}) => {
  const u = String(url), method = o.method || 'GET', remote = load(), body = o.body ? JSON.parse(o.body) : null;
  const key = u.match(/\\/issue\\/(J-\\d+)/)?.[1];
  let out = {};
  if (u.includes('tenant_info')) out = { cloudId: 'c' };
  else if (u.includes('/issuetype/project')) out = [{ id: '1', name: 'Epic', hierarchyLevel: 1 }, { id: '2', name: 'Story', hierarchyLevel: 0 }];
  else if (u.includes('/project/')) out = { id: '9' };
  else if (u.endsWith('/field')) out = [];
  else if (u.endsWith('/issueLinkType')) out = { issueLinkTypes: [] };
  else if (u.endsWith('/transitions')) out = { transitions: [] };
  else if (method === 'POST' && u.endsWith('/issue')) { const k = 'J-' + (Object.keys(remote.issues).length + 1); remote.issues[k] = body.fields; out = { key: k }; }
  else if (method === 'PUT') { remote.issues[key] = { ...remote.issues[key], ...body.fields }; remote.puts.push(key); }
  else if (key) out = { fields: { ...remote.issues[key], status: { statusCategory: { key: 'new' } } } };
  writeFileSync('remote.json', JSON.stringify(remote));
  return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
};
`;

test('a story edited in Jira is left alone until --force', () => {
  const dir = mkdtempSync(join(tmpdir(), 'docket-jira-conflict-'));
  try {
    for (const f of ['1. TODO', '2. DOING', '3. DONE', '4. ARCHIVED']) mkdirSync(join(dir, 'docs', 'stories', f), { recursive: true });
    mkdirSync(join(dir, 'docs', 'project'), { recursive: true });
    mkdirSync(join(dir, 'docs', 'epics'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'epics', 'EP-001_a.md'), '---\nid: EP-001\ntitle: Reporting\n---\n');
    const story = (text) => writeFileSync(join(dir, 'docs', 'stories', '1. TODO', 'US-001_a.md'), `---\nid: US-001\ntitle: "A"\nparent: EP-001\nsize: S\npriority: medium\nmvp: no\n---\n\n${text}\n`);
    story('first');
    writeFileSync(join(dir, 'docket.config.json'), JSON.stringify({ jira: { enabled: true, site: 'example.atlassian.net', projectKey: 'J' } }));
    writeFileSync(join(dir, 'stub.mjs'), JIRA_STUB);
    writeFileSync(join(dir, 'remote.json'), JSON.stringify({ issues: {}, puts: [] }));
    const sync = (...args) => {
      const r = spawnSync(process.execPath, ['--import', pathToFileURL(join(dir, 'stub.mjs')).href, resolve(import.meta.dirname, 'jira-apply.mjs'), ...args], {
        cwd: dir, encoding: 'utf8', env: { ...process.env, ATLASSIAN_USER_NAME: 'u', ATLASSIAN_API_TOKEN: 't' },
      });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    const remote = () => JSON.parse(readFileSync(join(dir, 'remote.json'), 'utf8'));

    assert.match(sync(), /2 created/, 'the epic and the story');
    const data = remote();
    const [key] = Object.entries(data.issues).find(([, f]) => f.issuetype.id === '2');
    data.issues[key].summary = 'Edited in Jira';
    writeFileSync(join(dir, 'remote.json'), JSON.stringify(data));
    story('second');

    assert.match(sync(), new RegExp(`US-001: ${key} was edited in Jira`));
    assert.equal(remote().issues[key].summary, 'Edited in Jira');
    assert.match(sync(), /was edited in Jira/, 'it stays pending');
    sync('--force');
    assert.notEqual(remote().issues[key].summary, 'Edited in Jira');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
