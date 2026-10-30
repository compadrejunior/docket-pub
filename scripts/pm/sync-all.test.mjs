import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseRoute } from './sync-all.mjs';

const ORDER = ['connector', 'mcp-token', 'api'];
const P = (connector, mcp, api) => ({ connector: { state: connector }, 'mcp-token': { state: mcp }, api: { state: api } });

test('Rovo connector comes first: an unknown connector is a hand-off to the client, even when REST works', () => {
  assert.deepEqual(chooseRoute({ routes: ORDER, headless: false, probes: P('unknown', 'ok', 'ok') }), { route: 'connector', executor: 'client' });
});

test('MCP Server is next when the connector is not an option', () => {
  assert.deepEqual(chooseRoute({ routes: ORDER, headless: false, probes: P('unavailable', 'ok', 'ok') }), { route: 'mcp-token', executor: 'client' });
});

test('REST is the floor: it is used only when both client routes are unavailable or not configured', () => {
  assert.deepEqual(chooseRoute({ routes: ORDER, headless: false, probes: P('unavailable', 'not-configured', 'ok') }), { route: 'api', executor: 'script' });
});

test('headless skips both client routes and lands on REST', () => {
  assert.deepEqual(chooseRoute({ routes: ORDER, headless: true, probes: P('unknown', 'ok', 'ok') }), { route: 'api', executor: 'script' });
});

test('nothing usable returns null, which the caller turns into a warning', () => {
  assert.equal(chooseRoute({ routes: ORDER, headless: true, probes: P('unknown', 'ok', 'unavailable') }), null);
  assert.equal(chooseRoute({ routes: ORDER, headless: false, probes: P('unavailable', 'unavailable', 'unavailable') }), null);
});

test('a pinned route is never replaced by another one', () => {
  assert.equal(chooseRoute({ routes: ['api'], headless: false, probes: P('unknown', 'ok', 'unavailable') }), null);
  assert.deepEqual(chooseRoute({ routes: ['api'], headless: false, probes: P('unknown', 'ok', 'ok') }), { route: 'api', executor: 'script' });
  assert.deepEqual(chooseRoute({ routes: ['mcp-token', 'api'], headless: false, probes: P('unknown', 'ok', 'ok') }), { route: 'mcp-token', executor: 'client' });
});
