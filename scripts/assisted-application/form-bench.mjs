#!/usr/bin/env node
/**
 * Form test bench (lib/portal/form-bench.mjs).
 *
 *   node scripts/assisted-application/form-bench.mjs anonymize <snapshot.json> --id <case-id> [--provider <p>]
 *        [--redact "Employer,Role title"] [--blocklist <file>] [--out <dir>]
 *   node scripts/assisted-application/form-bench.mjs run [--cases <dir>] [--model none|real] [--json]
 *
 * `anonymize` reads ONE saved form snapshot, drops values, ids and addresses, and writes the case (stdout without
 * `--out`). It refuses to write a case in which the blocklist (one regular expression per line, as the clone's PII
 * blocklist) or its own anonymity check still finds something. `run` plans every case with an invented candidate:
 * `--model none` (default) shows what the deterministic layer does alone; `--model real` asks the Codex broker and
 * must be started by hand (it needs CODEX_AUTH_BROKER_SOCKET). Nothing here opens a page or sends anything.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { anonymizeSnapshot, assertAnonymous, formatReport, noModel, realModel, runBench } from './lib/portal/form-bench.mjs';

export const DEFAULT_CASES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'tests', 'fixtures', 'form-bench');

export function loadCases(dir = DEFAULT_CASES_DIR) {
  return readdirSync(dir).filter((name) => name.endsWith('.json')).sort()
    .map((name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8')));
}

export function loadBlocklist(file) {
  if (!file) return [];
  return readFileSync(file, 'utf8').split(/\r?\n/u).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'))
    .map((line) => new RegExp(line, 'iu'));
}

export async function main(argv = process.argv.slice(2), { out = (text) => console.log(text) } = {}) {
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      id: { type: 'string' }, provider: { type: 'string' }, redact: { type: 'string' }, blocklist: { type: 'string' }, out: { type: 'string' },
      cases: { type: 'string' }, model: { type: 'string' }, json: { type: 'boolean' },
    },
  });
  if (command === 'anonymize') {
    if (!positionals[0] || !values.id) throw new Error('usage: anonymize <snapshot.json> --id <case-id> [--provider] [--redact a,b] [--blocklist file] [--out dir]');
    const snapshot = JSON.parse(readFileSync(positionals[0], 'utf8'));
    const redact = String(values.redact || '').split(',').map((item) => item.trim()).filter(Boolean);
    const made = anonymizeSnapshot(snapshot, { id: values.id, provider: values.provider || '', redact });
    const problems = assertAnonymous(made, { blocklist: loadBlocklist(values.blocklist), redact });
    if (problems.length) throw new Error(`not anonymous, nothing written: ${problems.slice(0, 8).join('; ')}`);
    const text = `${JSON.stringify(made, null, 2)}\n`;
    if (!values.out) { out(text.trimEnd()); return made; }
    mkdirSync(values.out, { recursive: true });
    writeFileSync(path.join(values.out, `${made.id}.json`), text);
    out(`written ${path.join(values.out, `${made.id}.json`)} (${made.fields.length} fields; add "expect" to the fields before committing)`);
    return made;
  }
  if (command === 'run') {
    const cases = loadCases(values.cases || DEFAULT_CASES_DIR);
    const mode = values.model || 'none';
    if (!['none', 'real'].includes(mode)) throw new Error('--model is none or real');
    const report = await runBench(cases, { codexFor: mode === 'real' ? realModel() : noModel });
    out(values.json ? JSON.stringify(report, null, 2) : formatReport(report));
    return report;
  }
  throw new Error('commands: anonymize, run');
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch((error) => { console.error(String(error?.message || error)); process.exit(1); });
}
