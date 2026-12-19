#!/usr/bin/env node
/**
 * Form test bench (lib/portal/form-bench.mjs).
 *
 *   node scripts/assisted-application/form-bench.mjs anonymize <snapshot.json> --id <case-id> [--provider <p>]
 *        [--redact "Employer,Role title"] [--blocklist <file>] [--out <dir>]
 *   node scripts/assisted-application/form-bench.mjs from-report <report.json> --out <dir> [--blocklist <file>] [--prefix <name>]
 *   node scripts/assisted-application/form-bench.mjs run [--cases <dir>] [--model none|real] [--json]
 *
 * `anonymize` reads ONE saved form snapshot, drops values, ids and addresses, and writes the case (stdout without
 * `--out`). It refuses to write a case in which the blocklist (one regular expression per line, as the clone's PII
 * blocklist) or its own anonymity check still finds something. `run` plans every case with an invented candidate:
 * `--model none` (default) shows what the deterministic layer does alone; `--model real` asks the Codex broker and
 * must be started by hand (it needs CODEX_AUTH_BROKER_SOCKET). Nothing here opens a page or sends anything.
 *
 * `from-report` reads ONE run report of the runner (`run-*.json.enc`) ALREADY DECRYPTED to JSON (decrypt-run.mjs does it;
 * this command decrypts and downloads nothing) and writes a case, `<prefix>-<signature>.json` (prefix `report`), for each page
 * of `evidence.formStructures` that has fields, or for `evidence.formStructure` when the report has no such list. Pages that
 * repeat a signature (same kinds and captions) are written once; pages the runner did not keep (`skipped`) or without fields
 * are counted and left out. Every case goes through assertAnonymous and the blocklist again as in `anonymize`: a page that
 * fails is not written and is named in the output. Add "expect" to the fields before committing a case.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { anonymizeSnapshot, assertAnonymous, CASE_SCHEMA, formatReport, noModel, realModel, runBench } from './lib/portal/form-bench.mjs';
import { formSignature } from './lib/portal/form-structure.mjs';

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

/**
 * The cases in a decrypted run report: one for each distinct page with fields (`evidence.formStructures`, else the single
 * `evidence.formStructure`). A page is written only after assertAnonymous and the blocklist have looked at it again.
 */
export function casesFromReport(report, { blocklist = [], prefix = 'report' } = {}) {
  const evidence = report?.evidence && typeof report.evidence === 'object' ? report.evidence : report || {};
  const pages = Array.isArray(evidence.formStructures) ? evidence.formStructures : evidence.formStructure ? [evidence.formStructure] : [];
  const label = String(prefix || 'report').replace(/[^a-z0-9-]/giu, '-').toLowerCase() || 'report';
  const result = { cases: [], duplicates: 0, skipped: 0, empty: 0, refused: [] };
  const seen = new Set();
  for (const page of pages) {
    if (!page || typeof page !== 'object' || page.skipped) { result.skipped += 1; continue; }
    if (!Array.isArray(page.fields) || !page.fields.length) { result.empty += 1; continue; }
    const signature = formSignature(page);
    if (seen.has(signature)) { result.duplicates += 1; continue; }
    seen.add(signature);
    const made = {
      schema: CASE_SCHEMA, id: `${label}-${signature}`, provider: String(page.provider || 'unknown'), source: 'run report',
      pageUrl: page.pageUrl, fields: page.fields, buttons: Array.isArray(page.buttons) ? page.buttons : [],
    };
    const problems = assertAnonymous(made, { blocklist });
    if (problems.length) { result.refused.push(`${made.id}: ${problems.slice(0, 4).join(', ')}`); continue; }
    result.cases.push(made);
  }
  return result;
}

export async function main(argv = process.argv.slice(2), { out = (text) => console.log(text) } = {}) {
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      id: { type: 'string' }, provider: { type: 'string' }, redact: { type: 'string' }, blocklist: { type: 'string' }, out: { type: 'string' },
      cases: { type: 'string' }, prefix: { type: 'string' }, model: { type: 'string' }, json: { type: 'boolean' },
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
  if (command === 'from-report') {
    if (!positionals[0] || !values.out) throw new Error('usage: from-report <report.json> --out <dir> [--blocklist file] [--prefix name]');
    const report = JSON.parse(readFileSync(positionals[0], 'utf8'));
    const result = casesFromReport(report, { blocklist: loadBlocklist(values.blocklist), prefix: values.prefix });
    if (result.cases.length) mkdirSync(values.out, { recursive: true });
    for (const made of result.cases) writeFileSync(path.join(values.out, `${made.id}.json`), `${JSON.stringify(made, null, 2)}\n`);
    out(`written ${result.cases.length} case(s) to ${values.out}${result.cases.length ? ` (${result.cases.map((made) => `${made.id}: ${made.fields.length} fields`).join('; ')}; add "expect" to the fields before committing)` : ''}`);
    out(`left out: ${result.duplicates} repeated, ${result.skipped} not kept by the runner, ${result.empty} without fields, ${result.refused.length} not anonymous${result.refused.length ? ` (${result.refused.join('; ')})` : ''}`);
    return result;
  }
  if (command === 'run') {
    const cases = loadCases(values.cases || DEFAULT_CASES_DIR);
    const mode = values.model || 'none';
    if (!['none', 'real'].includes(mode)) throw new Error('--model is none or real');
    const report = await runBench(cases, { codexFor: mode === 'real' ? realModel() : noModel });
    out(values.json ? JSON.stringify(report, null, 2) : formatReport(report));
    return report;
  }
  throw new Error('commands: anonymize, from-report, run');
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch((error) => { console.error(String(error?.message || error)); process.exit(1); });
}
