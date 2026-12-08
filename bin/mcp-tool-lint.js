#!/usr/bin/env node
// @ts-check
import { readFile } from 'node:fs/promises';
import { extractTools, fetchTools, lintTools, VERSION } from '../src/index.js';

const HELP = `mcp-tool-lint ${VERSION}
Lint an MCP server's tool list before you ship it or submit it to a connector directory.

Usage
  mcp-tool-lint <tools.json>          lint a saved tools/list result
  mcp-tool-lint -                     read the JSON from stdin
  mcp-tool-lint --url <endpoint>      connect to a Streamable HTTP server and read tools/list

Options
  -H, --header "Name: value"   extra request header for --url (repeatable)
      --json                   print the result as JSON
      --strict                 exit with 1 on warnings too, not only errors
      --max-description <n>    warn when a description is longer than n characters (default 1024)
  -h, --help                   show this help
  -v, --version                show the version

Exit codes: 0 clean, 1 problems found, 2 bad input or connection failure.
`;

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {{ file?: string, url?: string, headers: Record<string, string>, json: boolean, strict: boolean, maxDescription?: number, help: boolean, version: boolean }} */
  const opts = { headers: {}, json: false, strict: false, help: false, version: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${arg} needs a value`);
      return v;
    };
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '-v' || arg === '--version') opts.version = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--strict') opts.strict = true;
    else if (arg === '--url') opts.url = value();
    else if (arg === '-H' || arg === '--header') {
      const raw = value();
      const at = raw.indexOf(':');
      if (at < 1) throw new Error(`Header must look like "Name: value", got "${raw}"`);
      opts.headers[raw.slice(0, at).trim().toLowerCase()] = raw.slice(at + 1).trim();
    } else if (arg === '--max-description') {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 1) throw new Error('--max-description must be a positive whole number');
      opts.maxDescription = n;
    } else if (arg.startsWith('-') && arg !== '-') throw new Error(`Unknown option ${arg}`);
    else if (opts.file === undefined) opts.file = arg;
    else throw new Error(`Unexpected argument ${arg}`);
  }
  return opts;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
/** @param {string} code @param {string} s */
const paint = (code, s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const red = (/** @type {string} */ s) => paint('31', s);
const yellow = (/** @type {string} */ s) => paint('33', s);
const green = (/** @type {string} */ s) => paint('32', s);
const bold = (/** @type {string} */ s) => paint('1', s);
const dim = (/** @type {string} */ s) => paint('2', s);

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n\nRun mcp-tool-lint --help for usage.\n`);
    return 2;
  }
  if (opts.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (opts.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (!opts.url && !opts.file) {
    process.stderr.write(HELP);
    return 2;
  }

  let tools;
  let source;
  try {
    if (opts.url) {
      const fetched = await fetchTools(opts.url, { headers: opts.headers });
      tools = fetched.tools;
      const name = fetched.serverInfo?.name ? `${fetched.serverInfo.name}${fetched.serverInfo.version ? ' ' + fetched.serverInfo.version : ''}` : opts.url;
      source = `${name} (protocol ${fetched.protocolVersion})`;
    } else {
      const text = opts.file === '-' ? await readStdin() : await readFile(/** @type {string} */ (opts.file), 'utf8');
      tools = extractTools(JSON.parse(text));
      source = opts.file === '-' ? 'stdin' : opts.file;
    }
  } catch (err) {
    process.stderr.write(`${red('error')} ${/** @type {Error} */ (err).message}\n`);
    return 2;
  }

  const result = lintTools(tools, { maxDescription: opts.maxDescription });
  const failed = result.counts.error > 0 || (opts.strict && result.counts.warning > 0);

  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ source, ...result }, null, 2)}\n`);
    return failed ? 1 : 0;
  }

  const out = [];
  out.push(`${bold('mcp-tool-lint')} ${VERSION} ${dim('·')} ${source} ${dim('·')} ${result.tools} tool${result.tools === 1 ? '' : 's'}`);
  /** @type {Map<string, typeof result.problems>} */
  const byTool = new Map();
  for (const p of result.problems) byTool.set(p.tool, [...(byTool.get(p.tool) ?? []), p]);
  const ruleWidth = Math.max(0, ...result.problems.map((p) => p.rule.length));
  for (const [tool, problems] of byTool) {
    out.push('', bold(tool));
    for (const p of problems) {
      const tag = p.severity === 'error' ? red('✖ error  ') : yellow('⚠ warning');
      out.push(`  ${tag}  ${dim(p.rule.padEnd(ruleWidth))}  ${p.message}`);
    }
  }
  out.push('');
  if (result.problems.length === 0) {
    out.push(green(`✔ No problems in ${result.tools} tool${result.tools === 1 ? '' : 's'}.`));
  } else {
    const e = result.counts.error;
    const w = result.counts.warning;
    const summary = `${e} error${e === 1 ? '' : 's'} · ${w} warning${w === 1 ? '' : 's'} in ${byTool.size} of ${result.tools} tools`;
    out.push(e > 0 ? red(`✖ ${summary}`) : yellow(`⚠ ${summary}`));
  }
  process.stdout.write(`${out.join('\n')}\n`);
  return failed ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`${err?.stack ?? err}\n`);
    process.exitCode = 2;
  },
);
