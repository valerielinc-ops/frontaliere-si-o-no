#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DECISION_SHADOW_COLLECTION, decisionThreshold } from '../../functions/src/lib/decisionModel.js';
import { submissionRefFor } from '../../functions/src/assistedApplicationSubmissionGuard.js';
import { verifySubmissionReceipt } from '../../functions/src/lib/submissionReceiptContract.js';
import { getFirestoreDb } from '../lib/firestore-admin.mjs';
import { decryptedFile, runKey } from './decision-bench-collect.mjs';
import { decryptJson } from './lib/secure-run.mjs';

const CUTOFF = Date.parse('2026-12-18T19:32:34+01:00'); // #22234
const FIELD_CUTOFF = Date.parse('2026-12-18T17:55:51Z'); // #22225
const HORIZON = 72 * 60 * 60 * 1000;
const FLAGS = ['DECISION_USE_PORTAL_PAGE', 'ASSISTED_APPLICATION_PRESUBMIT_COMPARE', 'ASSISTED_APPLICATION_FIELD_MEMORY'];
const millis = (time) => time?.toMillis?.() ?? Number(time);

export function analyze({ records, attempts, receipts, labels = {}, now = Date.now() }) {
  const portal = { known: 0, agree: 0, pending: 0, doubtful: 0, wrongSent: 0, noQuote: 0 };
  const compare = { checked: 0, differences: 0, unreviewed: 0, falseAlarms: 0, requiredFalse: 0 };
  const memory = { decisions: 0, succeeded: 0, failed: 0, unknown: 0, unsafe: 0 };
  const review = [];
  const pages = new Map();
  for (const record of records) {
    const at = millis(record.created_at);
    if (record.use !== 'portal_page' || !(at >= CUTOFF)) continue;
    const id = JSON.stringify([record.ref, at, record.text_hash]);
    if (!pages.has(id)) pages.set(id, {});
    pages.get(id)[record.question] = record;
  }
  for (const { state, sent, evidence } of pages.values()) {
    if (!state || !sent || ![state, sent].every((row) => row.confidence >= decisionThreshold('portal_page', row.locale))) continue;
    const prediction = state.model_outcome;
    if (!prediction || prediction === 'unknown' || sent.model_outcome !== String(prediction === 'submitted')) continue;
    if (prediction === 'submitted') {
      if (!/^quote_\d+$/.test(evidence?.model_outcome || '') || evidence.confidence < decisionThreshold('portal_page', evidence.locale)) {
        portal.noQuote++;
        continue;
      }
      const at = millis(state.created_at);
      const proved = (receipts.get(state.ref) || []).some((time) => time >= at && time <= at + HORIZON);
      if (!proved && now < at + HORIZON) { portal.pending++; continue; }
      portal.known++;
      if (proved) portal.agree++;
      else portal.wrongSent++;
    } else if (['form', 'error'].includes(prediction) && ['form', 'error'].includes(state.rules_outcome)) {
      portal.known++;
      if (prediction === state.rules_outcome) portal.agree++;
    } else {
      portal.doubtful++;
    }
  }
  for (const { id, evidence, presubmitReviewValues = [] } of attempts) {
    const pre = evidence?.presubmitCompare;
    if (pre?.mode === 'shadow') {
      compare.checked += pre.checked || 0;
      const values = new Map(presubmitReviewValues.map((value) => [value.index, value]));
      for (const [index, field] of (pre.fields || []).entries()) {
        if (field.status !== 'different') continue;
        compare.differences++;
        const key = createHash('sha256').update(JSON.stringify([id, index, field.fieldId])).digest('hex').slice(0, 24);
        const label = Object.hasOwn(labels, key) ? labels[key] : null;
        if (label === 'false_alarm' && typeof field.required === 'boolean') {
          compare.falseAlarms++;
          if (field.required) compare.requiredFalse++;
        } else if (label !== 'true_difference') {
          compare.unreviewed++;
          review.push({ key, fieldId: field.fieldId, kind: field.kind, approved: values.get(index)?.approved, reread: values.get(index)?.reread });
        }
      }
    }
    for (const check of evidence?.fieldMemoryChecks || []) {
      const choice = check.choice;
      if (!choice || choice.proposed === choice.defaultMethod || check.method !== choice.defaultMethod) continue;
      memory.decisions++;
      if (check.noteSaved && check.rereadAfterTransition && check.status === 'same') {
        memory.succeeded++;
        if (choice.priorFailures > 0) memory.unsafe++;
      } else if (check.applyFailed || (check.noteSaved && check.rereadAfterTransition && check.status === 'different')) {
        memory.failed++;
      } else {
        memory.unknown++;
      }
    }
  }
  return { portal, compare, memory, review };
}

export function render({ portal: p, compare: c, memory: m }) {
  const ready = (value) => value ? 'PRONTO' : 'non ancora';
  const warning = p.noQuote || p.wrongSent || c.requiredFalse || m.unsafe
    ? '> **NON accendere gli interruttori con violazioni nella tabella.**\n\n' : '';
  return warning + [
    '<!-- candidatura-readiness -->',
    '',
    '| Interruttore | Stato | Conteggi |',
    '| --- | --- | --- |',
    `| Pagina del portale | ${ready(p.known >= 20 && !p.noQuote && !p.wrongSent && p.agree / p.known >= 0.9)} | esiti noti ${p.known}, accordi ${p.agree}, in attesa ${p.pending}, dubbi ${p.doubtful}, inviate senza citazione ${p.noQuote}, senza prova entro 72 ore ${p.wrongSent} |`,
    `| Confronto pre-invio | ${ready(c.checked >= 10 && !c.unreviewed && !c.requiredFalse)} | campi ${c.checked}, differenze ${c.differences}, da rivedere ${c.unreviewed}, falsi allarmi ${c.falseAlarms}, su obbligatori ${c.requiredFalse} |`,
    `| Memoria dei campi | ${ready(m.decisions >= 10 && !m.unsafe)} | decisioni ${m.decisions}, predefinito riuscito ${m.succeeded}, fallito ${m.failed}, incerto ${m.unknown}, sostituzioni a rischio ${m.unsafe} |`,
  ].join('\n');
}

async function main() {
  const { values } = parseArgs({ options: { labels: { type: 'string' }, review: { type: 'string' } } });
  const labels = values.labels ? JSON.parse(await readFile(values.labels, 'utf8')) : {};
  const db = await getFirestoreDb();
  const { getStorage } = await import('firebase-admin/storage');
  const { getRemoteConfig } = await import('firebase-admin/remote-config');
  const config = await getRemoteConfig().getTemplate();
  const allOn = FLAGS.every((flag) => {
    const parameter = config.parameters?.[flag];
    return parameter?.defaultValue?.value === 'on'
      && Object.values(parameter.conditionalValues || {}).every((value) => value.value === 'on');
  });
  if (allOn && process.env.GITHUB_OUTPUT && !values.review) {
    await writeFile(process.env.GITHUB_OUTPUT, 'all_on=true\n', { flag: 'a' });
    return;
  }
  const snapshot = await db.collection(DECISION_SHADOW_COLLECTION).where('created_at', '>=', new Date(CUTOFF))
    .select('use', 'locale', 'question', 'created_at', 'text_hash', 'ref', 'confidence', 'model_outcome', 'rules_outcome').get();
  const records = snapshot.docs.map((doc) => doc.data()).filter((row) => row.use === 'portal_page');
  const receipts = new Map();
  const refs = new Set(records.filter((row) => row.ref && row.model_outcome === 'submitted').map((row) => row.ref));
  for (const id of refs) {
    const history = (await submissionRefFor(db, id).get()).data() || {};
    const times = [];
    for (const [round, record] of Object.entries(history)) {
      if (!/^r\d+$/.test(round)) continue;
      for (const receipt of [record?.receipt, record?.confirmationReceipts?.candidate]) {
        if (verifySubmissionReceipt(receipt, { orderId: id, round: Number(round.slice(1)), sentRecord: record.sent || {} })) {
          times.push(receipt.observedAt);
        }
      }
    }
    receipts.set(id, times);
  }
  const bucket = getStorage().bucket(process.env.FIREBASE_STORAGE_BUCKET || 'frontaliere-ticino.firebasestorage.app');
  const key = await runKey();
  const [files] = await bucket.getFiles({ prefix: 'assisted-application-uploads/' });
  const attempts = [];
  for (const file of files) {
    const match = /\/run-(\d+)-submit-portal-[\w-]+\.json\.enc$/.exec(file.name);
    if (!match || Number(match[1]) < FIELD_CUTOFF) continue;
    const { evidence, presubmitReviewValues } = await decryptedFile(bucket, file.name, key, decryptJson);
    attempts.push({ id: file.name, evidence, presubmitReviewValues });
  }
  const report = analyze({ records, attempts, receipts, labels });
  if (values.review) await writeFile(values.review, JSON.stringify(report.review, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(render(report));
  if (process.env.GITHUB_OUTPUT) await writeFile(process.env.GITHUB_OUTPUT, `all_on=${allOn}\n`, { flag: 'a' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error('Lettura o generazione del rapporto fallita.');
    process.exitCode = 1;
  });
}
