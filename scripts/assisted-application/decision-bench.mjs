#!/usr/bin/env node
/**
 * decision-bench.mjs — how well the decision model (functions/src/lib/decisionModel.js)
 * reads real texts, per language, before any use is switched to `on`.
 *
 *   source bin/rc-env.sh   # DECISION_API_KEY, DECISION_API_ENABLED, CF_API_TOKEN
 *   node scripts/assisted-application/decision-bench.mjs [--dir <folder>] [--file <jsonl>]
 *        [--use portal_page] [--questions <json>] [--critical submitted] [--agree sent=submitted]
 *        [--concurrency 4] [--include-unreviewed] [--min-accuracy 0.98]
 *
 * The cases are NOT in the repository: `{lang, expected, text}` per line of the
 * `*.jsonl` files of `~/.config/frontaliere/decision-bench/` (written by
 * decision-bench-collect.mjs, whose lines carry `reviewed: false` until a person has
 * read the label; those are skipped unless --include-unreviewed). The report never
 * prints a text: per language the accuracy, the false «critical» answers (default
 * `submitted`: the one that must never be wrong) and, per threshold, coverage,
 * accuracy and false critical among the answers that clear it, then the lowest
 * threshold with no false critical answer and at least --min-accuracy, which is the
 * one to write into DECISION_USES.
 *
 * The questions are those of the default set (state of a portal page + «has the
 * employer already received it?»), or the JSON array of `--questions`. With
 * `--agree sent=submitted` the two must agree (`submitted` ⇔ sent is true), else the
 * case counts as no answer: the pairing that gave zero false «submitted» on 17-12.
 */

import { readFileSync, readdirSync, existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { decide } from '../../functions/src/lib/decisionModel.js';

export const DEFAULT_BENCH_DIR = path.join(os.homedir(), '.config', 'frontaliere', 'decision-bench');
export const THRESHOLD_GRID = Object.freeze(Array.from({ length: 50 }, (_, i) => Number((0.5 + i * 0.01).toFixed(2))));
export const CURVE_THRESHOLDS = Object.freeze([0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.95, 0.99]);
export const MIN_CASES_PER_LANGUAGE = 30;

const PORTAL_STATES = [
  ['submitted', 'The employer has received the application; nothing is left to send'],
  ['form', 'An application form still to be filled in'],
  ['review', 'A last check before sending; the application is not sent yet'],
  ['error', 'The application was refused or a field is wrong or missing'],
  ['login', 'A sign-in, account or e-mail code step'],
  ['captcha', 'A check that the visitor is human'],
  ['closed', 'The job is closed or no longer available'],
];

/** The questions of the portal page (the 17-12 comparison); the order of the options is part of the measure. */
export const PORTAL_PAGE_QUESTIONS = Object.freeze([
  {
    name: 'state',
    type: 'choice',
    instructions: 'What does this page show about the job application?',
    options: PORTAL_STATES.map(([value, description]) => ({ value, description })),
  },
  { name: 'sent', type: 'predicate', instructions: 'Has the employer already received this application?' },
]);

/** JSONL text → cases; a bad line is reported by number, never echoed. */
export function parseCases(jsonl, { includeUnreviewed = false } = {}) {
  const cases = [];
  const rejected = [];
  String(jsonl).split('\n').forEach((line, index) => {
    if (!line.trim()) return;
    try {
      const row = JSON.parse(line);
      if (typeof row.text !== 'string' || !row.text.trim() || typeof row.expected !== 'string' || !row.expected) throw new Error('shape');
      if (row.reviewed === false && !includeUnreviewed) {
        rejected.push({ line: index + 1, reason: 'unreviewed' });
        return;
      }
      cases.push({ lang: String(row.lang || 'xx').toLowerCase().slice(0, 2), expected: row.expected, text: row.text, known: row.known });
    } catch {
      rejected.push({ line: index + 1, reason: 'invalid' });
    }
  });
  return { cases, rejected };
}

/**
 * One case's answers → `{predicted, confidence}`. `predicted` is null when the model gave
 * none or the paired predicate disagrees with the choice.
 */
export function combineAnswers(answers, { primary, agree = null } = {}) {
  const state = answers?.[primary];
  if (!state || state.answer === null || state.answer === undefined) return { predicted: null, confidence: 0 };
  let confidence = state.confidence ?? 0;
  if (agree) {
    const pair = answers[agree.predicate];
    if (!pair || pair.answer === null || pair.answer === undefined) return { predicted: null, confidence: 0 };
    if ((state.answer === agree.value) !== pair.answer) return { predicted: null, confidence: 0, disagreed: true };
    confidence = Math.min(confidence, pair.confidence ?? 0);
  }
  return { predicted: state.answer, confidence };
}

function summarize(rows, critical, threshold) {
  const answered = rows.filter((row) => row.predicted !== null && row.confidence >= threshold);
  const right = answered.filter((row) => row.predicted === row.expected).length;
  return {
    threshold,
    answered: answered.length,
    coverage: rows.length ? answered.length / rows.length : 0,
    accuracy: answered.length ? right / answered.length : null,
    falseCritical: answered.filter((row) => row.predicted === critical && row.expected !== critical).length,
  };
}

/**
 * The lowest threshold with no false critical answer and the accuracy asked; null when none does,
 * and null too under `minCases` cases: a threshold read off a handful of texts is not a measure.
 */
export function recommendThreshold(rows, { critical, minAccuracy = 0.98, minCases = MIN_CASES_PER_LANGUAGE } = {}) {
  if (rows.length < minCases) return null;
  for (const threshold of THRESHOLD_GRID) {
    const line = summarize(rows, critical, threshold);
    if (line.answered > 0 && line.falseCritical === 0 && line.accuracy >= minAccuracy) return line;
  }
  return null;
}

export function evaluate(rows, { critical = 'submitted', minAccuracy = 0.98, minCases = MIN_CASES_PER_LANGUAGE } = {}) {
  const languages = [...new Set(rows.map((row) => row.lang))].sort();
  const report = {};
  for (const language of [...languages, 'all']) {
    const subset = language === 'all' ? rows : rows.filter((row) => row.lang === language);
    const everything = summarize(subset, critical, 0);
    report[language] = {
      cases: subset.length,
      noAnswer: subset.length - everything.answered,
      disagreed: subset.filter((row) => row.disagreed).length,
      accuracy: everything.accuracy,
      falseCritical: everything.falseCritical,
      curve: CURVE_THRESHOLDS.map((threshold) => summarize(subset, critical, threshold)),
      recommended: recommendThreshold(subset, { critical, minAccuracy, minCases }),
      enoughCases: subset.length >= minCases,
    };
  }
  return report;
}

/** Runs the cases through decide() with no threshold, `concurrency` at a time. */
export async function runCases(cases, { questions, use, primary, agree, concurrency = 4, deps = {} }) {
  const rows = new Array(cases.length);
  let next = 0;
  const worker = async () => {
    while (next < cases.length) {
      const index = next++;
      const item = cases[index];
      const answers = await decide({ text: item.text, questions, use, locale: item.lang, known: item.known }, { ...deps, mode: 'on', threshold: 0 });
      rows[index] = { lang: item.lang, expected: item.expected, ...combineAnswers(answers, { primary, agree }) };
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return rows;
}

const pct = (value) => (value === null ? '  - ' : `${(value * 100).toFixed(1).padStart(5)}%`);

export function formatReport(report) {
  const out = [];
  for (const [language, entry] of Object.entries(report)) {
    out.push(`\n== ${language}: ${entry.cases} casi${entry.enoughCases ? '' : ` (meno di ${MIN_CASES_PER_LANGUAGE}: la soglia non è affidabile)`}`);
    out.push(`   accuratezza ${pct(entry.accuracy)}, senza risposta ${entry.noAnswer} (di cui in disaccordo ${entry.disagreed}), false «critiche» ${entry.falseCritical}`);
    out.push('   soglia  copertura  accuratezza  false critiche');
    for (const line of entry.curve) out.push(`   ${line.threshold.toFixed(2)}   ${pct(line.coverage)}    ${pct(line.accuracy)}      ${line.falseCritical}`);
    if (!entry.enoughCases) {
      out.push(`   soglia consigliata: campione insufficiente (${entry.cases} casi, ne servono almeno ${MIN_CASES_PER_LANGUAGE})`);
      continue;
    }
    out.push(entry.recommended
      ? `   soglia consigliata ${entry.recommended.threshold.toFixed(2)} (copertura ${pct(entry.recommended.coverage).trim()}, accuratezza ${pct(entry.recommended.accuracy).trim()})`
      : '   soglia consigliata: nessuna (nessuna soglia dà zero false critiche con l\'accuratezza richiesta)');
  }
  return out.join('\n');
}

function loadFiles({ dir, file }) {
  const files = file ? [file] : (existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.jsonl')).map((name) => path.join(dir, name)) : []);
  return files.map((name) => readFileSync(name, 'utf8')).join('\n');
}

export async function main(argv = process.argv.slice(2), { out = console.log, deps = {} } = {}) {
  const { values } = parseArgs({
    args: argv,
    options: {
      dir: { type: 'string', default: DEFAULT_BENCH_DIR },
      file: { type: 'string' },
      use: { type: 'string', default: 'portal_page' },
      questions: { type: 'string' },
      critical: { type: 'string', default: 'submitted' },
      agree: { type: 'string', default: 'sent=submitted' },
      concurrency: { type: 'string', default: '4' },
      'min-accuracy': { type: 'string', default: '0.98' },
      'include-unreviewed': { type: 'boolean', default: false },
    },
  });
  const questions = values.questions ? JSON.parse(readFileSync(values.questions, 'utf8')) : PORTAL_PAGE_QUESTIONS;
  const [predicate, value] = String(values.agree || '').split('=');
  const agree = predicate && value ? { predicate, value } : null;
  const { cases, rejected } = parseCases(loadFiles(values), { includeUnreviewed: values['include-unreviewed'] });
  if (rejected.length) out(`${rejected.length} righe saltate (${[...new Set(rejected.map((item) => item.reason))].join(', ')}).`);
  if (!cases.length) {
    out('Nessun caso: metti i file *.jsonl in ~/.config/frontaliere/decision-bench/ (decision-bench-collect.mjs) o usa --file.');
    return 1;
  }
  const rows = await runCases(cases, {
    questions, use: values.use, primary: questions[0].name, agree, concurrency: Number(values.concurrency) || 4, deps,
  });
  out(formatReport(evaluate(rows, { critical: values.critical, minAccuracy: Number(values['min-accuracy']) || 0.98 })));
  return 0;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (invokedDirectly) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(error instanceof Error ? error.name : 'error');
    process.exitCode = 1;
  });
}
