import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lintTools, RULES, extractTools } from '../src/index.js';

const load = (name) => JSON.parse(readFileSync(new URL(`../examples/${name}`, import.meta.url), 'utf8'));
const rulesOf = (result, tool) => result.problems.filter((p) => p.tool === tool).map((p) => p.rule).sort();

const good = () => ({
  name: 'get_weather',
  title: 'Get weather',
  description: 'Current weather for a city: temperature, conditions and wind.',
  inputSchema: {
    type: 'object',
    properties: { city: { type: 'string', description: 'City name.' } },
    required: ['city'],
  },
  annotations: { readOnlyHint: true },
});

test('a well-formed tool list has no problems', () => {
  const result = lintTools(extractTools(load('good-tools.json')));
  assert.equal(result.tools, 2);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.counts, { error: 0, warning: 0 });
});

test('the bad example finds every planted problem', () => {
  const result = lintTools(extractTools(load('bad-tools.json')));
  assert.deepEqual(rulesOf(result, 'search_docs (#1)'), [
    'annotations-missing',
    'description-short',
    'property-description-missing',
    'property-type-missing',
    'required-unknown',
    'title-missing',
  ]);
  assert.deepEqual(rulesOf(result, 'docs.fetch.page'), [
    'annotations-conflict',
    'description-instructions',
    'description-mentions-tool',
    'input-schema-type',
    'name-llm-unsafe',
  ]);
  assert.deepEqual(rulesOf(result, 'search_docs (#3)'), [
    'annotations-hints-missing',
    'annotations-invalid',
    'name-duplicate',
  ]);
  assert.deepEqual(result.counts, { error: 5, warning: 9 });
});

test('every problem uses a known rule and its severity', () => {
  const result = lintTools(extractTools(load('bad-tools.json')));
  for (const p of result.problems) {
    assert.ok(RULES[p.rule], `unknown rule ${p.rule}`);
    assert.equal(p.severity, RULES[p.rule].severity);
    assert.ok(p.message.length > 10);
  }
});

test('names: invalid characters are errors, long or dotted names are warnings', () => {
  const tool = (name) => ({ ...good(), name });
  assert.deepEqual(rulesOf(lintTools([tool('has space')]), 'has space'), ['name-invalid']);
  assert.deepEqual(rulesOf(lintTools([tool('a'.repeat(65))]), 'a'.repeat(65)), ['name-llm-unsafe']);
  assert.deepEqual(rulesOf(lintTools([tool('a'.repeat(129))]), 'a'.repeat(129)), ['name-invalid']);
  assert.deepEqual(rulesOf(lintTools([{ ...good(), name: undefined }]), '#1'), ['name-missing']);
});

test('title may come from annotations.title', () => {
  const t = good();
  delete t.title;
  t.annotations = { readOnlyHint: true, title: 'Get weather' };
  assert.deepEqual(lintTools([t]).problems, []);
});

test('plain-word tool names are not matched inside other descriptions', () => {
  const search = { ...good(), name: 'search', description: 'Search the catalogue by keyword.' };
  const other = { ...good(), name: 'get_item', description: 'Get one item found with a search by its id.' };
  assert.deepEqual(lintTools([search, other]).problems, []);
});

test('identifier-like names are matched, also at the end of a sentence', () => {
  const a = { ...good(), name: 'list_items', description: 'List every item in the store, newest first.' };
  const b = { ...good(), name: 'get_item', description: 'Get one item. Find ids with list_items.' };
  assert.deepEqual(rulesOf(lintTools([a, b]), 'get_item'), ['description-mentions-tool']);
});

test('description length limits', () => {
  const long = { ...good(), description: 'x'.repeat(1100) };
  assert.deepEqual(rulesOf(lintTools([long]), 'get_weather'), ['description-long']);
  assert.deepEqual(lintTools([long], { maxDescription: 2000 }).problems, []);
});

test('tools without arguments only need {"type":"object"}', () => {
  const t = { ...good(), inputSchema: { type: 'object' } };
  assert.deepEqual(lintTools([t]).problems, []);
});

test('outputSchema must be an object schema', () => {
  const t = { ...good(), outputSchema: { type: 'array' } };
  assert.deepEqual(rulesOf(lintTools([t]), 'get_weather'), ['output-schema-type']);
});

test('non-object entries are reported, not thrown', () => {
  const result = lintTools([null, 'x']);
  assert.deepEqual(
    result.problems.map((p) => p.rule),
    ['tool-not-object', 'tool-not-object'],
  );
});

test('lintTools rejects a non-array', () => {
  assert.throws(() => lintTools({ tools: [] }), TypeError);
});
