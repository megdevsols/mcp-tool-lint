// @ts-check
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
export const VERSION = /** @type {string} */ (pkg.version);
const DEFAULT_PROTOCOL = '2025-06-18';

/**
 * Find the tools array in a bare array, a tools/list result ({ tools }) or a JSON-RPC response
 * ({ result: { tools } }).
 * @param {unknown} data
 * @returns {unknown[]}
 */
export function extractTools(data) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    const d = /** @type {Record<string, any>} */ (data);
    if (Array.isArray(d.tools)) return d.tools;
    if (d.result && Array.isArray(d.result.tools)) return d.result.tools;
    if (d.error) {
      throw new Error(`The input is a JSON-RPC error: ${d.error.message ?? JSON.stringify(d.error)}`);
    }
  }
  throw new Error('No tools found. Expected [...], {"tools": [...]} or a JSON-RPC tools/list response.');
}

/**
 * Parse a Server-Sent Events body into the JSON messages carried by its "data:" lines.
 * @param {string} text
 * @returns {unknown[]}
 */
export function parseSse(text) {
  const messages = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data.trim()) continue;
    try {
      messages.push(JSON.parse(data));
    } catch {
      // Not JSON (for example a keep-alive): skip it.
    }
  }
  return messages;
}

/**
 * @typedef {{
 *   headers?: Record<string, string>,
 *   fetchImpl?: typeof fetch,
 *   protocolVersion?: string,
 *   timeoutMs?: number,
 * }} FetchOptions
 */

/**
 * Connect to a Streamable HTTP MCP server, initialize, and read every page of tools/list.
 * @param {string} url
 * @param {FetchOptions} [options]
 * @returns {Promise<{ tools: unknown[], serverInfo?: { name?: string, version?: string }, protocolVersion: string }>}
 */
export async function fetchTools(url, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;
  let protocolVersion = options.protocolVersion ?? DEFAULT_PROTOCOL;
  /** @type {string | undefined} */
  let sessionId;
  let nextId = 0;

  /**
   * @param {string} method
   * @param {Record<string, unknown> | undefined} params
   * @param {boolean} [notification]
   */
  async function rpc(method, params, notification = false) {
    /** @type {Record<string, unknown>} */
    const body = { jsonrpc: '2.0', method };
    if (!notification) body.id = ++nextId;
    if (params) body.params = params;
    /** @type {Record<string, string>} */
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...options.headers,
    };
    if (sessionId) headers['mcp-session-id'] = sessionId;
    if (method !== 'initialize') headers['mcp-protocol-version'] = protocolVersion;

    const res = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) sessionId = sid;
    if (notification) {
      if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
      return undefined;
    }
    if (!res.ok) {
      const hint = res.status === 401 || res.status === 403 ? ' (pass a token with --header "Authorization: Bearer ...")' : '';
      throw new Error(`${method}: HTTP ${res.status} ${res.statusText}${hint}`);
    }
    const type = res.headers.get('content-type') ?? '';
    const text = await res.text();
    const messages = type.includes('text/event-stream') ? parseSse(text) : [JSON.parse(text)];
    const reply = /** @type {any} */ (messages.flat().find((m) => m && typeof m === 'object' && /** @type {any} */ (m).id === body.id));
    if (!reply) throw new Error(`${method}: the server sent no reply with id ${body.id}`);
    if (reply.error) throw new Error(`${method}: ${reply.error.message} (code ${reply.error.code})`);
    return reply.result;
  }

  const init = await rpc('initialize', {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: 'mcp-tool-lint', version: VERSION },
  });
  if (init && typeof init.protocolVersion === 'string') protocolVersion = init.protocolVersion;
  await rpc('notifications/initialized', undefined, true);

  /** @type {unknown[]} */
  const tools = [];
  /** @type {string | undefined} */
  let cursor;
  for (let page = 0; page < 100; page++) {
    const result = await rpc('tools/list', cursor ? { cursor } : undefined);
    tools.push(...(Array.isArray(result?.tools) ? result.tools : []));
    if (!result?.nextCursor) break;
    cursor = result.nextCursor;
  }

  if (sessionId) {
    // End the session politely; servers that don't support it answer 405, which is fine.
    await fetchImpl(url, {
      method: 'DELETE',
      headers: { 'mcp-session-id': sessionId, 'mcp-protocol-version': protocolVersion, ...options.headers },
      signal: AbortSignal.timeout(timeoutMs),
    }).catch(() => undefined);
  }

  return { tools, serverInfo: init?.serverInfo, protocolVersion };
}
