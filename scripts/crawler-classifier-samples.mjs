#!/usr/bin/env node
/**
 * crawler-classifier-samples.mjs — a sample of the disagreements between the
 * crawler rules and the decision model, to read by hand.
 *
 * Reads `decision_shadow` (use `crawler`, written by scripts/lib/job-classifier.mjs
 * in `shadow`), keeps the records where the rules and the model gave a
 * different answer, and prints up to 50 per use (spontaneous, closed,
 * language, category, crossborder; the question `level` counts under
 * category). Each line carries the posting URL to open, both answers and the
 * model's confidence. Read-only: it never writes to Firestore.
 *
 *   node scripts/crawler-classifier-samples.mjs [--per-use 50] [--days 7] [--limit 5000] [--seed 1] [--json]
 */
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { CLASSIFIER_SAMPLE_COLLECTION_FIELD, CLASSIFIER_TASKS, QUESTION_TASK } from './lib/job-classifier.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

const toMillis = (value) => {
  if (value && typeof value.toMillis === 'function') return value.toMillis();
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value ?? ''));
  return Number.isFinite(ms) ? ms : null;
};

/** A record the model answered and the rules answered differently. */
export function isDisagreement(record) {
  if (!record || record.use !== 'crawler' || record.failure) return false;
  if (record.model_outcome === null || record.model_outcome === undefined) return false;
  return String(record.rules_outcome ?? '') !== String(record.model_outcome);
}

function seededRandom(seed) {
  let state = (Number(seed) >>> 0) || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/**
 * Up to `perUse` disagreements per task, picked with a seeded shuffle and one
 * record per (posting, question): the same posting asked twice shows once.
 */
export function pickDisagreements(records, { perUse = 50, seed = 1, sinceMs = null } = {}) {
  const random = seededRandom(seed);
  const byTask = new Map(CLASSIFIER_TASKS.map((task) => [task, []]));
  const seen = new Set();
  for (const record of records) {
    if ((record?.mode ?? 'shadow') !== 'shadow' || !isDisagreement(record)) continue;
    const created = toMillis(record.created_at);
    if (sinceMs !== null && created !== null && created < sinceMs) continue;
    const task = QUESTION_TASK[record.question];
    if (!task) continue;
    const identity = `${record.question}|${record.text_hash}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    byTask.get(task).push(record);
  }
  const picked = {};
  for (const [task, list] of byTask) {
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    picked[task] = { total: list.length, sample: list.slice(0, perUse).map(describe) };
  }
  return picked;
}

function describe(record) {
  return {
    question: record.question,
    url: record[CLASSIFIER_SAMPLE_COLLECTION_FIELD] ?? record.ref ?? null,
    crawler: record.crawler ?? null,
    rules: record.rules_outcome ?? null,
    model: record.model_outcome,
    confidence: record.confidence,
    provider: record.provider,
    locale: record.locale,
    textHash: record.text_hash,
  };
}

export function renderSamples(picked) {
  const lines = [];
  for (const [task, { total, sample }] of Object.entries(picked)) {
    lines.push(`## ${task}: ${sample.length} of ${total} disagreements`);
    for (const row of sample) {
      lines.push(`- [${row.question}] rules=${row.rules} model=${row.model} (${Number(row.confidence).toFixed(2)}, ${row.provider}) ${row.url ?? `hash ${row.textHash}`}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export async function readShadowRecords(db, { limit }) {
  const snapshot = await db.collection('decision_shadow').where('use', '==', 'crawler').limit(limit).get();
  return snapshot.docs.map((doc) => doc.data());
}

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'per-use': { type: 'string', default: '50' },
      days: { type: 'string', default: '7' },
      limit: { type: 'string', default: '5000' },
      seed: { type: 'string', default: '1' },
      json: { type: 'boolean', default: false },
    },
  });
  const { getFirestoreDb } = await import('./lib/firestore-admin.mjs');
  const records = await readShadowRecords(await getFirestoreDb(), { limit: Number(values.limit) });
  const picked = pickDisagreements(records, {
    perUse: Number(values['per-use']),
    seed: Number(values.seed),
    sinceMs: Date.now() - Number(values.days) * DAY_MS,
  });
  process.stdout.write(values.json ? `${JSON.stringify(picked, null, 2)}\n` : `${renderSamples(picked)}\n`);
  return 0;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(error?.message || error);
    process.exitCode = 1;
  });
}
