#!/usr/bin/env node
/**
 * decision-bench-collect.mjs — gathers the real texts the assisted application already keeps
 * into the private case files decision-bench.mjs reads.
 *
 *   node scripts/assisted-application/decision-bench-collect.mjs --source portal|inbox|all
 *        [--orders <id,id>] [--limit 20] [--out <file.jsonl>] [--dry-run]
 *
 * What is kept today, and what this reads (nothing else is stored as text):
 *   - portal: the page the runner saw after the final click, `evidence.afterSubmitSnapshot.text`
 *     of the encrypted `assisted-application-uploads/<order>/run-*-submit-portal-*.json.enc`
 *     (90-day retention). The label the current rules gave is `evidence.finalOutcomes.at(-1)`
 *     (`confirmed`, `ambiguous`, `validation`…). Only stops that reached the final click
 *     carry that text; the other stops keep a struck-out stop report, not the page.
 *   - inbox: the employer's message, `assisted_applications/<order>/inbox/<message>` with its
 *     encrypted raw message (`rawKey`, 90 days) and the category the classifier gave.
 *
 * Every text is cleaned with decisionRedaction.js (the order's own name, e-mail, phone, alias,
 * profile values included) before it is written. Each line is
 * `{id, source, lang, expected, rules, reviewed: false, text}`: `expected` is only the label
 * the current rules mapped, to be read and corrected by a person, who then sets
 * `reviewed: true` (decision-bench.mjs ignores the others). The output must live OUTSIDE the
 * repository (default ~/.config/frontaliere/decision-bench/). It prints counts, never a text.
 * Local use only: it reads personal data of real orders (GOOGLE_APPLICATION_CREDENTIALS).
 */

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseMimeMessage } from '../../functions/src/lib/mimeMessage.js';
import { redactPersonalData } from '../../functions/src/lib/decisionRedaction.js';
import { DEFAULT_BENCH_DIR } from './decision-bench.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const MAX_CASE_CHARS = 8_000;
const ORDERS_COLLECTION = 'assisted_applications';

/** The label the current portal rules gave → the state the bench uses; '' when only a person can say. */
export const PORTAL_RULE_LABELS = Object.freeze({ confirmed: 'submitted', validation: 'form' });

const STOPWORDS = {
  it: ['il', 'la', 'di', 'che', 'per', 'della', 'candidatura', 'grazie', 'non', 'una', 'sono'],
  de: ['der', 'die', 'und', 'ihre', 'bewerbung', 'wir', 'nicht', 'ist', 'für', 'sie', 'vielen'],
  fr: ['le', 'les', 'des', 'votre', 'candidature', 'nous', 'pour', 'est', 'merci', 'vous', 'pas'],
  en: ['the', 'your', 'and', 'application', 'we', 'for', 'is', 'thank', 'you', 'not', 'has'],
};

/** A rough language of a text (it/de/fr/en): a starting label for the person who reviews the case. */
export function guessLanguage(text) {
  const words = String(text).toLowerCase().match(/\p{L}+/gu) || [];
  let best = 'it';
  let bestScore = -1;
  for (const [language, list] of Object.entries(STOPWORDS)) {
    const set = new Set(list);
    const score = words.reduce((total, word) => total + (set.has(word) ? 1 : 0), 0);
    if (score > bestScore) { best = language; bestScore = score; }
  }
  return bestScore > 0 ? best : 'xx';
}

/** The values to strike out for one order: its own and its profile's. */
export function knownValuesOf(order = {}, profile = {}) {
  return {
    name: order.applicantName,
    fullName: profile.fullName,
    values: [
      order.applicantEmail, order.applicantPhone, order.customerEmail, order.candidateAlias?.address,
      profile.email, profile.phone, profile.location, profile.linkedin, profile.website, profile.dateOfBirth,
      profile.address?.street, profile.address?.postalCode, profile.address?.city,
    ].filter(Boolean),
  };
}

function caseOf({ source, rules, expected, rawText, known }) {
  const text = redactPersonalData(rawText, known).trim().slice(0, MAX_CASE_CHARS);
  if (!text) return null;
  return {
    id: createHash('sha256').update(text).digest('hex').slice(0, 16),
    source,
    lang: guessLanguage(text),
    expected,
    rules,
    reviewed: false,
    text,
  };
}

/** A decrypted `submit-portal-*` evidence payload → a case, or null when the page text was not kept. */
export function caseFromPortalEvidence(payload, known) {
  const snapshot = payload?.evidence?.afterSubmitSnapshot;
  if (!snapshot || typeof snapshot.text !== 'string') return null;
  const rules = String(payload.evidence.finalOutcomes?.at(-1) || payload.event?.type || 'unknown');
  return caseOf({ source: 'portal', rules, expected: PORTAL_RULE_LABELS[rules] || '', rawText: snapshot.text, known });
}

/** A raw employer message and its inbox document → a case. The label is the classifier's category. */
export function caseFromInboxMessage(raw, inboxDoc, known) {
  const message = parseMimeMessage(raw);
  const category = String(inboxDoc?.category || '');
  if (!category) return null;
  return caseOf({ source: 'inbox', rules: category, expected: category, rawText: `${message.subject}\n${message.text}`, known });
}

export function assertOutsideRepo(file) {
  const resolved = path.resolve(file);
  if (resolved === REPO_ROOT || resolved.startsWith(`${REPO_ROOT}${path.sep}`)) {
    throw new Error('the case file must be outside the repository');
  }
  return resolved;
}

async function runKey() {
  const { runKeyFrom } = await import('./lib/secure-run.mjs');
  if (process.env.ASSISTED_APPLICATION_RUN_KEY) return runKeyFrom();
  const { getRemoteConfig } = await import('firebase-admin/remote-config');
  const template = await getRemoteConfig().getTemplate();
  return runKeyFrom(template.parameters?.ASSISTED_APPLICATION_RUN_KEY?.defaultValue?.value);
}

async function decryptedFile(bucket, name, key, decryptJson) {
  const [file] = await bucket.file(name).download();
  return decryptJson(JSON.parse(file.toString('utf8')), key);
}

/** Collects the cases of the orders. Reads only; `deps` carries db, bucket, key and decryptJson. */
export async function collect({ db, bucket, key, decryptJson, sources, orderIds, limit }) {
  // An explicit order, declared in the report: the orders given, in that order, else the most recent
  // `limit` by creation date; inside an order the newest evidence file and the newest message first.
  const refs = orderIds.length
    ? orderIds.map((id) => db.collection(ORDERS_COLLECTION).doc(id))
    : (await db.collection(ORDERS_COLLECTION).orderBy('createdAt', 'desc').limit(limit).get()).docs.map((doc) => doc.ref);
  const cases = [];
  const stats = {
    order: orderIds.length ? 'as given (--orders)' : `most recent ${limit} by createdAt, newest first`,
    orders: 0, portalFiles: 0, portalWithText: 0, inboxMessages: 0, inboxCases: 0,
  };
  for (const ref of refs) {
    const order = (await ref.get()).data();
    if (!order) continue;
    stats.orders += 1;
    const profile = (await ref.collection('ai_drafts').doc('current').get()).data()?.profile || {};
    const known = knownValuesOf(order, profile);
    if (sources.has('portal')) {
      const [files] = await bucket.getFiles({ prefix: `assisted-application-uploads/${ref.id}/run-` });
      const startedAt = (item) => Number(/\/run-(\d+)-/.exec(item.name)?.[1]) || 0;
      const evidence = files.filter((item) => /-submit-portal-[A-Za-z0-9_-]+\.json\.enc$/.test(item.name))
        .sort((a, b) => startedAt(b) - startedAt(a));
      for (const file of evidence) {
        stats.portalFiles += 1;
        const found = caseFromPortalEvidence(await decryptedFile(bucket, file.name, key, decryptJson), known);
        if (found) { stats.portalWithText += 1; cases.push(found); }
      }
    }
    if (sources.has('inbox')) {
      const messages = (await ref.collection('inbox').get()).docs
        .sort((a, b) => (Number(b.data()?.receivedAt) || 0) - (Number(a.data()?.receivedAt) || 0));
      for (const doc of messages) {
        const data = doc.data() || {};
        if (!data.rawKey) continue;
        stats.inboxMessages += 1;
        const { raw } = await decryptedFile(bucket, data.rawKey, key, decryptJson);
        const found = caseFromInboxMessage(Buffer.from(raw, 'base64'), data, known);
        if (found) { stats.inboxCases += 1; cases.push(found); }
      }
    }
  }
  return { cases, stats };
}

/**
 * New cases against what the file already holds. The id is the hash of the cleaned text: the same text
 * is kept once when its label agrees, and is a conflict, listed and kept out of the file, when two
 * labels differ (the reviewer must decide, nobody's label wins by coming first).
 */
export function mergeCases(existing, incoming) {
  const kept = new Map(existing.map((item) => [item.id, item]));
  const fresh = [];
  const conflicts = [];
  const contested = new Set();
  let duplicates = 0;
  for (const item of incoming) {
    const first = kept.get(item.id);
    if (!first) {
      kept.set(item.id, item);
      fresh.push(item);
    } else if (first.rules === item.rules) {
      duplicates += 1;
    } else {
      conflicts.push({ id: item.id, labels: [first.rules, item.rules] });
      contested.add(item.id);
    }
  }
  return { fresh: fresh.filter((item) => !contested.has(item.id)), duplicates, conflicts };
}

export async function main(argv = process.argv.slice(2), { out = console.log } = {}) {
  const { values } = parseArgs({
    args: argv,
    options: {
      source: { type: 'string', default: 'all' },
      orders: { type: 'string', default: '' },
      limit: { type: 'string', default: '20' },
      out: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  if (!['portal', 'inbox', 'all'].includes(values.source)) throw new Error('--source is portal, inbox or all');
  const file = assertOutsideRepo(values.out || path.join(DEFAULT_BENCH_DIR, `collected-${new Date().toISOString().slice(0, 10)}.jsonl`));
  const orderIds = values.orders.split(',').map((id) => id.trim()).filter(Boolean);
  if (orderIds.some((id) => !/^[A-Za-z0-9_-]{6,128}$/.test(id))) throw new Error('invalid order id');

  const { getFirestoreDb } = await import('../lib/firestore-admin.mjs');
  const { ASSISTED_APPLICATION_STORAGE_BUCKET } = await import('../../functions/src/assistedApplicationCvCheck.js');
  const { decryptJson } = await import('./lib/secure-run.mjs');
  const db = await getFirestoreDb();
  const { getStorage } = await import('firebase-admin/storage');
  const sources = new Set(values.source === 'all' ? ['portal', 'inbox'] : [values.source]);
  const { cases, stats } = await collect({
    db, bucket: getStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET), key: await runKey(), decryptJson,
    sources, orderIds, limit: Math.max(1, Number(values.limit) || 20),
  });

  const existing = existsSync(file)
    ? readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } })
    : [];
  const { fresh, duplicates, conflicts } = mergeCases(existing, cases);
  out(`order: ${stats.order}`);
  out(`orders ${stats.orders}; portal files ${stats.portalFiles} (with page text ${stats.portalWithText}); inbox messages ${stats.inboxMessages} (cases ${stats.inboxCases}); new cases ${fresh.length}; same text and label already held ${duplicates}`);
  if (conflicts.length) {
    out(`${conflicts.length} same text with different labels, NOT written (a person must decide):`);
    for (const item of conflicts) out(`  ${item.id}: ${item.labels[0]} ≠ ${item.labels[1]}`);
  }
  if (values['dry-run']) return 0;
  mkdirSync(path.dirname(file), { recursive: true });
  if (fresh.length) appendFileSync(file, `${fresh.map((item) => JSON.stringify(item)).join('\n')}\n`, { mode: 0o600 });
  out(`written to ${path.basename(file)} (reviewed: false until a person reads each label)`);
  return 0;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (invokedDirectly) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
