# mcp-tool-lint

[![CI](https://github.com/megdevsols/mcp-tool-lint/actions/workflows/ci.yml/badge.svg)](https://github.com/megdevsols/mcp-tool-lint/actions/workflows/ci.yml)
![zero dependencies](https://img.shields.io/badge/dependencies-0-8b5cf6)
![node](https://img.shields.io/badge/node-%3E%3D20-06b6d4)
[![license: MIT](https://img.shields.io/badge/license-MIT-ec4899)](LICENSE)

**Lint an MCP server's tool list before you ship it or submit it to a connector directory.**

Your MCP server can pass its own tests and still trip up real clients: a tool name with a dot that an LLM API rejects, a `required` field that doesn't exist, a description that tells the model to call another tool first, no `readOnlyHint` so the client asks before every harmless read. `mcp-tool-lint` reads your `tools/list` and points at each of these, with the reason.

I built it while shipping an MCP connector through Claude's directory review. These are the checks I wish I'd had on day one.

## Quick start

```sh
# a saved tools/list result (or any JSON with a "tools" array)
npx github:megdevsols/mcp-tool-lint tools.json

# straight from a running Streamable HTTP server
npx github:megdevsols/mcp-tool-lint --url http://localhost:3000/mcp

# a server behind auth
npx github:megdevsols/mcp-tool-lint --url https://example.com/mcp -H "Authorization: Bearer $TOKEN"
```

Example output:

```text
mcp-tool-lint 0.1.0 · examples/bad-tools.json · 3 tools

search_docs (#1)
  ⚠ warning  title-missing                 Add "title" (or annotations.title): clients show it to people instead of the raw tool name.
  ⚠ warning  description-short             Only 7 characters. A very short description rarely tells the model when to use the tool.
  ✖ error    required-unknown              "page" is required but not defined in inputSchema.properties.

docs.fetch.page
  ⚠ warning  name-llm-unsafe               "docs.fetch.page": LLM APIs such as Anthropic's and OpenAI's accept only 1-64 characters ...
  ⚠ warning  description-mentions-tool     Mentions "search_docs". Descriptions should stand alone ...
  ✖ error    annotations-conflict          readOnlyHint and destructiveHint are both true. A tool cannot be both read-only and destructive.

✖ 5 errors · 9 warnings in 3 of 3 tools
```

(Shortened. Run it on [`examples/bad-tools.json`](examples/bad-tools.json) to see everything.)

## Options

| Option | What it does |
|---|---|
| `<file>` / `-` | Read a JSON file, or stdin. Accepts a bare array, `{ "tools": [...] }` or a JSON-RPC `tools/list` response. |
| `--url <endpoint>` | Connect to a Streamable HTTP server: `initialize`, `tools/list` (all pages), then end the session. |
| `-H, --header "Name: value"` | Extra header for `--url`, repeatable. |
| `--json` | Machine-readable output. |
| `--strict` | Exit with 1 on warnings too. Handy in CI. |
| `--max-description <n>` | Warn above n characters (default 1024). |

Exit codes: `0` clean, `1` problems found, `2` bad input or connection failure.

## What it checks

<!-- rules:start -->
| Rule | Level | Why |
|---|---|---|
| `tool-not-object` | ✖ error | Each entry in "tools" must be an object. |
| `name-missing` | ✖ error | Every tool needs a non-empty string name. |
| `name-invalid` | ✖ error | MCP tool names should be 1-128 characters of A-Z, a-z, 0-9, underscore, hyphen and dot. |
| `name-duplicate` | ✖ error | Tool names must be unique within a server. |
| `name-llm-unsafe` | ⚠ warning | LLM APIs such as Anthropic's and OpenAI's accept only 1-64 characters of A-Z, a-z, 0-9, underscore and hyphen, so some clients rename or drop the tool. |
| `title-missing` | ⚠ warning | Add "title" (or annotations.title): clients show it to people instead of the raw tool name. |
| `description-missing` | ⚠ warning | The model decides when to call a tool from its description. |
| `description-short` | ⚠ warning | A very short description rarely tells the model when to use the tool. |
| `description-long` | ⚠ warning | Every description is sent with every request, so long ones cost context. |
| `description-mentions-tool` | ⚠ warning | Descriptions should stand alone: a client may expose only some tools, and reviewers flag cross-tool instructions. |
| `description-instructions` | ⚠ warning | Instruction-like text aimed at the model (for example "ignore previous instructions") is treated as tool poisoning. |
| `annotations-missing` | ⚠ warning | Annotations tell clients which tools only read and which change things. Connector directories ask for them. |
| `annotations-invalid` | ✖ error | Annotations must be an object whose hints are true or false. |
| `annotations-hints-missing` | ⚠ warning | Set readOnlyHint (true when the tool only reads) or destructiveHint, so clients know whether to ask first. |
| `annotations-conflict` | ✖ error | A tool cannot be both read-only and destructive. |
| `input-schema-missing` | ✖ error | Every tool needs an inputSchema object. Use {"type":"object"} for tools without arguments. |
| `input-schema-type` | ✖ error | inputSchema.type must be "object". |
| `input-schema-invalid` | ✖ error | properties must be an object and required an array of names. |
| `required-unknown` | ✖ error | Every name in "required" must be defined in "properties". |
| `property-invalid` | ✖ error | Each property must be a JSON Schema object. |
| `property-type-missing` | ⚠ warning | Without a type (or enum, const, anyOf, oneOf, allOf, $ref) models guess the shape of the argument. |
| `property-description-missing` | ⚠ warning | Models fill arguments much better when each one is described. |
| `output-schema-type` | ✖ error | outputSchema must have type "object", because structuredContent is always an object. |
<!-- rules:end -->

Tool names are only looked for inside other descriptions when they look like identifiers (`snake_case`, `kebab-case`, `dotted.names` or `camelCase`), so a tool called `search` doesn't flag every description that uses the word.

## Use it in CI

```yaml
- name: Lint MCP tools
  run: |
    node dist/server.js --print-tools > tools.json   # however your server exposes its list
    npx --yes github:megdevsols/mcp-tool-lint --strict tools.json
```

## Use it from code

```sh
npm install github:megdevsols/mcp-tool-lint
```

```js
import { lintTools, extractTools, fetchTools } from 'mcp-tool-lint';

const { tools } = await fetchTools('http://localhost:3000/mcp');
const { problems, counts } = lintTools(tools);
```

## Notes

- Zero dependencies: Node's built-in `fetch`, `node:test` and nothing else.
- It reads tool metadata only. It never calls your tools.
- Rules follow the [MCP specification](https://modelcontextprotocol.io/specification) plus what connector reviews look for. Spotted a check that's missing or wrong? [Open an issue](https://github.com/megdevsols/mcp-tool-lint/issues).

## License

[MIT](LICENSE) © 2026 [meggi dev](https://meggi-dev.github.io)
