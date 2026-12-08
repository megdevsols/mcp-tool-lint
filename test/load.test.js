import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractTools, parseSse, fetchTools } from '../src/index.js';

test('extractTools accepts the three common shapes', () => {
  const tools = [{ name: 'a' }];
  assert.equal(extractTools(tools), tools);
  assert.equal(extractTools({ tools }), tools);
  assert.equal(extractTools({ jsonrpc: '2.0', id: 1, result: { tools } }), tools);
});

test('extractTools explains JSON-RPC errors and unknown shapes', () => {
  assert.throws(() => extractTools({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found' } }), /Method not found/);
  assert.throws(() => extractTools({ hello: 'world' }), /No tools found/);
});

test('parseSse reads data lines, joins multi-line data and skips junk', () => {
  const body = [
    'event: message',
    'data: {"jsonrpc":"2.0","id":1,',
    'data: "result":{"ok":true}}',
    '',
    ': keep-alive',
    '',
    'data: not json',
    '',
    'data: {"jsonrpc":"2.0","id":2,"result":{}}',
    '',
  ].join('\n');
  assert.deepEqual(parseSse(body), [
    { jsonrpc: '2.0', id: 1, result: { ok: true } },
    { jsonrpc: '2.0', id: 2, result: {} },
  ]);
});

/** Build JSON replies by hand instead of relying on the static Response.json() helper. */
const json = (body, init = {}) =>
  new Response(JSON.stringify(body), { ...init, headers: { 'content-type': 'application/json', ...init.headers } });

/** A fake Streamable HTTP MCP server with a session, SSE replies and two pages of tools. */
function fakeServer() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const headers = init.headers;
    calls.push({ method: init.method, headers, body: init.body ? JSON.parse(init.body) : undefined });
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    const msg = JSON.parse(init.body);
    if (msg.method === 'initialize') {
      return json(
        { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'demo', version: '1.2.3' } } },
        { headers: { 'mcp-session-id': 'session-1' } },
      );
    }
    if (msg.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (msg.method === 'tools/list') {
      const page = msg.params?.cursor === 'p2' ? { tools: [{ name: 'two' }] } : { tools: [{ name: 'one' }], nextCursor: 'p2' };
      const sse = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: page })}\n\n`;
      return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
    }
    return json({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
  };
  return { calls, fetchImpl };
}

test('fetchTools initializes, follows pagination, sends the session and ends it', async () => {
  const { calls, fetchImpl } = fakeServer();
  const result = await fetchTools('https://example.test/mcp', { fetchImpl, headers: { authorization: 'Bearer t' } });
  assert.deepEqual(result.tools, [{ name: 'one' }, { name: 'two' }]);
  assert.equal(result.protocolVersion, '2025-03-26');
  assert.deepEqual(result.serverInfo, { name: 'demo', version: '1.2.3' });

  assert.deepEqual(
    calls.map((c) => c.body?.method ?? c.method),
    ['initialize', 'notifications/initialized', 'tools/list', 'tools/list', 'DELETE'],
  );
  assert.equal(calls[0].headers['mcp-session-id'], undefined);
  assert.equal(calls[0].headers['mcp-protocol-version'], undefined);
  for (const c of calls.slice(1)) {
    assert.equal(c.headers['mcp-session-id'], 'session-1');
    assert.equal(c.headers['mcp-protocol-version'], '2025-03-26');
    assert.equal(c.headers.authorization, 'Bearer t');
  }
  assert.equal(calls[1].body.id, undefined, 'notifications carry no id');
  assert.deepEqual(calls[3].body.params, { cursor: 'p2' });
});

test('fetchTools explains authentication failures', async () => {
  const fetchImpl = async () => new Response('nope', { status: 401, statusText: 'Unauthorized' });
  await assert.rejects(fetchTools('https://example.test/mcp', { fetchImpl }), /401 Unauthorized.*Authorization: Bearer/);
});
