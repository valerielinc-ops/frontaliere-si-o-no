#!/usr/bin/env node
/**
 * Regenerates scripts/lib/html-ascii-named-refs.mjs from the WHATWG table of
 * named character references.
 *
 *   node scripts/dev/generate-html-ascii-named-refs.mjs [path-to-entities.json]
 *
 * Without an argument the table is fetched from https://html.spec.whatwg.org/entities.json.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const SOURCE = 'https://html.spec.whatwg.org/entities.json';
const OUT = fileURLToPath(new URL('../lib/html-ascii-named-refs.mjs', import.meta.url));

const arg = process.argv[2];
const table = JSON.parse(arg ? await readFile(arg, 'utf8') : await (await fetch(SOURCE)).text());
const entries = Object.entries(table)
  .filter(([, v]) => v.characters.length > 0 && [...v.characters].every((c) => c.codePointAt(0) <= 0x7f))
  .map(([k, v]) => [k.slice(1), v.characters])
  .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

const body = entries.map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`).join('\n');
const out = `// GENERATED FILE - do not edit by hand.
// Source: ${SOURCE} (WHATWG HTML Standard, "Named character references")
// Generated: ${new Date().toISOString().slice(0, 10)}
// Entries: ${entries.length} of ${Object.keys(table).length} (only names whose decoded value is entirely ASCII, U+0000-U+007F)
// Regenerate: node scripts/dev/generate-html-ascii-named-refs.mjs
//
// Keys are the names as they appear in the table, without the leading "&":
// "amp;" needs the semicolon, "amp" (no semicolon) is a legacy name that HTML
// also decodes without it.

/** @type {Readonly<Record<string, string>>} */
export const ASCII_NAMED_REFS = Object.freeze({
${body}
});
`;
await writeFile(OUT, out);
console.log(`wrote ${entries.length} entries to ${OUT}`);
