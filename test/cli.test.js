import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/mcp-tool-lint.js', import.meta.url));
const example = (name) => fileURLToPath(new URL(`../examples/${name}`, import.meta.url));

/** @returns {Promise<{ code: number, stdout: string, stderr: string }>} */
function run(args, input) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [bin, ...args], { env: { ...process.env, NO_COLOR: '1' } }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

test('clean list: exit 0 and a success line', async () => {
  const r = await run([example('good-tools.json')]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /No problems in 2 tools/);
});

test('problems: exit 1 and every rule id is printed', async () => {
  const r = await run([example('bad-tools.json')]);
  assert.equal(r.code, 1);
  for (const rule of ['required-unknown', 'annotations-conflict', 'name-duplicate', 'description-mentions-tool']) {
    assert.match(r.stdout, new RegExp(rule));
  }
  assert.match(r.stdout, /5 errors · 9 warnings in 3 of 3 tools/);
});

test('--json prints the full result', async () => {
  const r = await run(['--json', example('bad-tools.json')]);
  assert.equal(r.code, 1);
  const json = JSON.parse(r.stdout);
  assert.equal(json.tools, 3);
  assert.deepEqual(json.counts, { error: 5, warning: 9 });
});

test('--strict fails on warnings', async () => {
  const onlyWarnings = JSON.stringify([
    { name: 'ping', description: 'Check that the server is up and answering.', inputSchema: { type: 'object' } },
  ]);
  assert.equal((await run(['-'], onlyWarnings)).code, 0);
  assert.equal((await run(['--strict', '-'], onlyWarnings)).code, 1);
});

test('bad input exits 2 with a message', async () => {
  const r = await run(['-'], '{"hello": "world"}');
  assert.equal(r.code, 2);
  assert.match(r.stderr, /No tools found/);
  assert.equal((await run(['--nope'])).code, 2);
});
