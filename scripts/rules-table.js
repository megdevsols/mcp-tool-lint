// Regenerates the rules table in README.md from src/rules.js: node scripts/rules-table.js
import { readFileSync, writeFileSync } from 'node:fs';
import { RULES } from '../src/rules.js';

const readme = new URL('../README.md', import.meta.url);
const rows = Object.entries(RULES).map(
  ([id, rule]) => `| \`${id}\` | ${rule.severity === 'error' ? '✖ error' : '⚠ warning'} | ${rule.why.replace(/\|/g, '\\|')} |`,
);
const table = ['| Rule | Level | Why |', '|---|---|---|', ...rows].join('\n');
const text = readFileSync(readme, 'utf8');
const next = text.replace(/<!-- rules:start -->[\s\S]*<!-- rules:end -->/, `<!-- rules:start -->\n${table}\n<!-- rules:end -->`);
writeFileSync(readme, next);
console.log(`README.md: ${rows.length} rules`);
