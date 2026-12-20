#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { DECISION_SHADOW_COLLECTION, decisionThreshold } from '../../functions/src/lib/decisionModel.js';
import { submissionRefFor } from '../../functions/src/assistedApplicationSubmissionGuard.js';
import { verifySubmissionReceipt } from '../../functions/src/lib/submissionReceiptContract.js';
import { getFirestoreDb } from '../lib/firestore-admin.mjs';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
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
  const recent = { portal: 0, compare: 0, memory: 0, sameMethod: 0 };
  const withinWeek = (at) => at >= now - 7 * 24 * 60 * 60 * 1000 && at <= now;
  const pages = new Map();
  for (const record of records) {
    const at = millis(record.created_at);
    if (record.use !== 'portal_page' || !(at >= CUTOFF)) continue;
    const id = record.page_key || JSON.stringify([record.ref, at, record.text_hash, record.mode ?? 'shadow']);
    if (!pages.has(id)) pages.set(id, {});
    const page = pages.get(id);
    if (record.page_key && Object.hasOwn(page, record.question)) continue;
    if ((record.mode ?? 'shadow') === 'shadow' && withinWeek(at)) recent.portal++;
    page[record.question] = record;
  }
  const proofOrders = new Set();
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
      // Several pages can point to the same proven submission. A failed
      // prediction still counts as a violation even after an earlier proof.
      if (proved && state.page_key && state.ref && proofOrders.has(state.ref)) continue;
      if (proved && state.ref) proofOrders.add(state.ref);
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
  for (const { id, at, evidence, presubmitReviewValues = [] } of attempts) {
    const pre = evidence?.presubmitCompare;
    if (withinWeek(at)) {
      recent.compare += evidence?.presubmitShadowObservations?.reduce((sum, item) => sum + item.rows, 0)
        ?? (pre?.mode === 'shadow' ? (pre.fields?.length || 0) : 0);
    }
    if (pre?.mode === 'shadow' || pre?.mode === 'on') {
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
      if (choice?.mode === 'shadow' && withinWeek(at)) {
        recent.memory++;
        if (choice.proposed === choice.defaultMethod) recent.sameMethod++;
      }
      if (!choice || choice.proposed === choice.defaultMethod) continue;
      const active = choice.mode === 'on';
      if (check.method !== (active ? choice.proposed : choice.defaultMethod)) continue;
      memory.decisions++;
      if (check.noteSaved && check.rereadAfterTransition && check.status === 'same') {
        memory.succeeded++;
        if (!active && choice.priorFailures > 0) memory.unsafe++;
      } else if (check.applyFailed || (check.noteSaved && check.rereadAfterTransition && check.status === 'different')) {
        memory.failed++;
        if (active) memory.unsafe++;
      } else {
        memory.unknown++;
      }
    }
  }
  return { portal, compare, memory, review, recent };
}

function switchRows({ portal: p, compare: c, memory: m, recent = {} }) {
  return [
    {
      recent: recent.portal || 0,
      flag: FLAGS[0], label: 'Pagina del portale',
      ready: p.known >= 20 && !p.noQuote && !p.wrongSent && p.agree / p.known >= 0.9,
      violations: { noQuote: p.noQuote, wrongSent: p.wrongSent },
      counts: `esiti noti ${p.known}, accordi ${p.agree}, in attesa ${p.pending}, dubbi ${p.doubtful}, inviate senza citazione ${p.noQuote}, senza prova entro 72 ore ${p.wrongSent}`,
    },
    {
      recent: recent.compare || 0,
      flag: FLAGS[1], label: 'Confronto pre-invio',
      ready: c.checked >= 10 && !c.unreviewed && !c.requiredFalse,
      violations: { requiredFalse: c.requiredFalse },
      counts: `campi ${c.checked}, differenze ${c.differences}, da rivedere ${c.unreviewed}, falsi allarmi ${c.falseAlarms}, su obbligatori ${c.requiredFalse}`,
    },
    {
      recent: recent.memory || 0,
      flag: FLAGS[2], label: 'Memoria dei campi',
      ready: m.decisions >= 10 && !m.unsafe,
      violations: { unsafe: m.unsafe },
      counts: `decisioni ${m.decisions}, predefinito riuscito ${m.succeeded}, fallito ${m.failed}, incerto ${m.unknown}, sostituzioni a rischio ${m.unsafe}${recent.memory && recent.sameMethod === recent.memory ? ' · nessuna decisione divergente negli ultimi 7 giorni' : ''}`,
    },
  ].map((row) => ({
    ...row,
    violations: Object.entries(row.violations).filter(([, count]) => count > 0)
      .map(([name, count]) => `${name}=${count}`),
  }));
}

function switchParameter(template, flag) {
  return template.parameters?.[flag] ?? Object.values(template.parameterGroups ?? {})
    .map((group) => group.parameters?.[flag]).find(Boolean);
}

export async function reconcileSwitches(report, config, remoteConfig, { apply = false, now = new Date() } = {}) {
  let current = config;
  let applied = [];
  let error = false;
  const cohortOff = FLAGS.filter((flag) => Object.values(switchParameter(config, flag)?.conditionalValues ?? {})
    .some(({ value }) => value === 'off'));
  const planned = switchRows(report).flatMap(({ flag, ready, violations }) => {
    const state = switchParameter(config, flag)?.defaultValue?.value;
    if (state === 'shadow' && ready && !violations.length && !cohortOff.includes(flag)) return [{ flag, to: 'on', violations }];
    if (state === 'on' && violations.length) return [{ flag, to: 'shadow', violations }];
    return [];
  });

  if (apply && planned.length) {
    try {
      const next = remoteConfig.createTemplateFromJSON(JSON.stringify(config));
      for (const { flag, to } of planned) switchParameter(next, flag).defaultValue.value = to;
      await remoteConfig.validateTemplate(next);
      // Publish the same payload with the ETag from getTemplate().
      current = await remoteConfig.publishTemplate(next);
      applied = planned;
    } catch {
      error = true;
    }
  }

  const states = Object.fromEntries(FLAGS.map((flag) => [
    flag, switchParameter(current, flag)?.defaultValue?.value,
  ]));
  return {
    states, applied, error, cohortOff, preview: apply ? [] : planned, date: now.toISOString().slice(0, 10),
    allOn: switchRows(report).every(({ flag, violations }) => states[flag] === 'on' && !violations.length
      && Object.values(switchParameter(current, flag)?.conditionalValues ?? {})
        .every(({ value }) => value === undefined || value === 'on')),
  };
}

export function render(report, { states = {}, applied = [], preview = [], cohortOff = [], error, date } = {}) {
  const rows = switchRows(report);
  const describeChange = ({ flag, violations }) => [flag, ...violations].join(', ');
  const warnings = applied.filter(({ to }) => to === 'shadow')
    .map((change) => `> **Rimesso in ombra da solo: ${describeChange(change)}**`);
  if (!warnings.length && rows.some(({ violations }) => violations.length)) {
    warnings.push('> **NON accendere gli interruttori con violazioni nella tabella.**');
  }
  if (error) warnings.push('> **Pubblicazione Remote Config fallita (errore o conflitto ETag). Il prossimo giro rileggerà il template.**');
  return [
    ...warnings.flatMap((warning) => [warning, '']),
    '<!-- candidatura-readiness -->',
    '',
    '| Interruttore | Prontezza | Remote Config | Conteggi | Dati prodotti negli ultimi 7 giorni |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map(({ flag, label, ready, counts, recent }) => {
      const state = states[flag];
      const changed = applied.find((change) => change.flag === flag);
      const action = changed ? ` · ${changed.to === 'on' ? 'acceso da solo' : 'rimesso in ombra'} il ${date}` : '';
      const cohort = cohortOff.includes(flag) ? ' · coorte impostata su off, accensione automatica bloccata' : '';
      return `| ${label} | ${ready ? 'PRONTO' : 'non ancora'} | ${['on', 'shadow', 'off'].includes(state) ? state : 'sconosciuto'}${action}${cohort} | ${counts} | ${recent} |`;
    }),
    ...preview.flatMap((change) => [
      '', `${change.to === 'on' ? 'accenderei' : 'rimetterei in ombra'}: ${describeChange(change)}`,
    ]),
  ].join('\n');
}

async function main() {
  const { values } = parseArgs({ options: {
    labels: { type: 'string' }, review: { type: 'string' }, 'apply-switches': { type: 'boolean' },
    'validate-copy': { type: 'boolean' },
  } });
  if (values['validate-copy'] && values['apply-switches']) throw new Error('Incompatible options');
  const labels = values.labels ? JSON.parse(await readFile(values.labels, 'utf8')) : {};
  const db = await getFirestoreDb();
  const { getStorage } = await import('firebase-admin/storage');
  const { getRemoteConfig } = await import('firebase-admin/remote-config');
  const remoteConfig = getRemoteConfig();
  const config = await remoteConfig.getTemplate();
  if (values['validate-copy']) {
    const copy = remoteConfig.createTemplateFromJSON(JSON.stringify(config));
    const flag = FLAGS.find((name) => switchParameter(copy, name)?.defaultValue?.value === 'shadow');
    if (!flag || copy.etag !== config.etag) throw new Error('Cannot validate a shadow switch with the original ETag');
    switchParameter(copy, flag).defaultValue.value = 'on';
    await remoteConfig.validateTemplate(copy);
    console.log(`Copia Remote Config validata con ETag originale (${flag}: shadow → on).`);
  }
  const snapshot = await db.collection(DECISION_SHADOW_COLLECTION).where('created_at', '>=', new Date(CUTOFF))
    .select('use', 'mode', 'locale', 'question', 'created_at', 'text_hash', 'ref', 'confidence', 'model_outcome', 'rules_outcome', 'page_key').get();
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
    attempts.push({ id: file.name, at: Number(match[1]), evidence, presubmitReviewValues });
  }
  const report = analyze({ records, attempts, receipts, labels });
  if (values.review) await writeFile(values.review, JSON.stringify(report.review, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  const switches = await reconcileSwitches(report, config, remoteConfig, { apply: values['apply-switches'] });
  console.log(render(report, switches));
  if (process.env.GITHUB_OUTPUT) await writeFile(process.env.GITHUB_OUTPUT, `all_on=${switches.allOn}\n`, { flag: 'a' });
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch(() => {
    console.error('Lettura o generazione del rapporto fallita.');
    process.exitCode = 1;
  });
}
