#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  DECISION_SHADOW_COLLECTION,
  DECISION_SINK_CORRELATION_VERSION,
  DECISION_SINK_TELEMETRY_VERSION,
  decisionThreshold,
} from '../../functions/src/lib/decisionModel.js';
import { submissionRefFor } from '../../functions/src/assistedApplicationSubmissionGuard.js';
import { verifySubmissionReceipt } from '../../functions/src/lib/submissionReceiptContract.js';
import { getFirestoreDb } from '../lib/firestore-admin.mjs';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { FIELD_METHODS } from './lib/portal/field-methods.mjs';
import { decryptedFile, runKey } from './decision-bench-collect.mjs';
import { decryptJson } from './lib/secure-run.mjs';

const CUTOFF = Date.parse('2026-12-18T19:32:34+01:00'); // #22234
const FIELD_CUTOFF = Date.parse('2026-12-18T17:55:51Z'); // #22225
const HORIZON = 72 * 60 * 60 * 1000;
const FLAGS = ['DECISION_USE_PORTAL_PAGE', 'ASSISTED_APPLICATION_PRESUBMIT_COMPARE', 'ASSISTED_APPLICATION_FIELD_MEMORY'];
const millis = (time) => time?.toMillis?.() ?? Number(time);
const isSinkId = (value) => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const memoryMethodFamilies = Object.values(FIELD_METHODS).map((methods) => new Set(methods));
const hasMemoryMethodPair = (proposed, defaultMethod) => memoryMethodFamilies.some((methods) =>
  methods.has(proposed) && methods.has(defaultMethod));
const isMemoryChoice = (choice) => Boolean(choice && typeof choice === 'object' && !Array.isArray(choice)
  && ['shadow', 'on'].includes(choice.mode)
  && hasMemoryMethodPair(choice.proposed, choice.defaultMethod)
  && Number.isSafeInteger(choice.priorFailures) && choice.priorFailures >= 0);
const hasSinkCorrelationMarker = (record) => Boolean(record && typeof record === 'object' && !Array.isArray(record)
  && (Object.hasOwn(record, 'sink_correlation_version') || Object.hasOwn(record, 'sink_id')));

export function analyze({ records = [], attempts = [], receipts = new Map(), labels = {}, now = Date.now(), sourceStatus = {}, uploadStats = {} } = {}) {
  const portal = { known: 0, agree: 0, pending: 0, doubtful: 0, wrongSent: 0, noQuote: 0 };
  const compare = { checked: 0, differences: 0, unreviewed: 0, falseAlarms: 0, requiredFalse: 0 };
  const memory = { decisions: 0, succeeded: 0, failed: 0, unknown: 0, unsafe: 0 };
  const review = [];
  const recent = { portal: 0, compare: 0, memory: 0, sameMethod: 0 };
  const withinWeek = (at) => at >= now - 7 * 24 * 60 * 60 * 1000 && at <= now;
  const pages = new Map();
  const portalRecords = records.filter((record) => record?.use === 'portal_page');
  let incomplete = 0;
  let lowConfidence = 0;
  let providerFailures = 0;
  let malformedRecords = 0;
  for (const record of records) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      malformedRecords++;
      continue;
    }
    const at = millis(record.created_at);
    if (record.use !== 'portal_page' || !(at >= CUTOFF)) continue;
    const id = record.page_key || JSON.stringify([record.ref, at, record.text_hash, record.mode ?? 'shadow']);
    if (!pages.has(id)) pages.set(id, Object.create(null));
    const page = pages.get(id);
    if (record.page_key && Object.hasOwn(page, record.question)) continue;
    page[record.question] = record;
  }
  const activePages = [];
  const incompletePageGroups = new Set();
  const pageSinkIds = new Set();
  let legacyPageGroups = 0;
  let pageSinkGroupsUnkeyed = 0;
  let pageSinkGroupsDuplicate = 0;
  for (const [id, group] of pages) {
    const allRows = Object.values(group);
    const rows = [group.state, group.sent, group.evidence].filter(Boolean);
    if (!allRows.some(hasSinkCorrelationMarker)) {
      // Versionless rows are the documented pre-#22333 cohort. Keep the count,
      // but never let historical identities enter active readiness matching.
      legacyPageGroups++;
      continue;
    }
    activePages.push([id, group]);
    const ids = rows.map((row) => row.sink_id);
    if (rows.length !== 3 || allRows.length !== 3) {
      incompletePageGroups.add(id);
      pageSinkGroupsUnkeyed++;
      continue;
    }
    if (rows.some((row) => row.sink_correlation_version !== DECISION_SINK_CORRELATION_VERSION)
      || ids.some((sinkId) => !isSinkId(sinkId)) || new Set(ids).size !== 1) {
      pageSinkGroupsUnkeyed++;
      continue;
    }
    const [sinkId] = ids;
    if (pageSinkIds.has(sinkId)) pageSinkGroupsDuplicate++;
    pageSinkIds.add(sinkId);
  }
  const proofOrders = new Set();
  for (const [id, group] of activePages) {
    const { state, sent, evidence } = group;
    for (const row of [state, sent, evidence]) {
      if (row && (row.mode ?? 'shadow') === 'shadow' && withinWeek(millis(row.created_at))) recent.portal++;
    }
    if ([state, sent, evidence].some((row) => row?.failure)) providerFailures++;
    if (incompletePageGroups.has(id)) {
      incomplete++;
      continue;
    }
    if (!state || !sent) {
      incomplete++;
      continue;
    }
    if ([state, sent].some((row) => row.failure)) continue;
    if (![state, sent].every((row) => row.confidence >= decisionThreshold('portal_page', row.locale))) {
      lowConfidence++;
      continue;
    }
    const prediction = state.model_outcome;
    if (!prediction || prediction === 'unknown' || sent.model_outcome !== String(prediction === 'submitted')) {
      portal.doubtful++;
      continue;
    }
    if (prediction === 'submitted') {
      if (!evidence) {
        incomplete++;
        portal.noQuote++;
        continue;
      }
      if (!(evidence.confidence >= decisionThreshold('portal_page', evidence.locale))) lowConfidence++;
      if (!/^quote_\d+$/.test(evidence.model_outcome || '') || !(evidence.confidence >= decisionThreshold('portal_page', evidence.locale))) {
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
  let malformedPayloads = 0;
  let malformedComparePayloads = 0;
  let malformedMemoryPayloads = 0;
  for (const attempt of attempts) {
    if (!attempt || typeof attempt !== 'object' || Array.isArray(attempt)) {
      malformedPayloads++;
      continue;
    }
    const { id, at, evidence, presubmitReviewValues } = attempt;
    if (typeof at !== 'number' || !Number.isFinite(at)) malformedPayloads++;
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
      malformedPayloads++;
      continue;
    }
    if (presubmitReviewValues != null && !Array.isArray(presubmitReviewValues)) malformedPayloads++;
    const reviewValues = Array.isArray(presubmitReviewValues) ? presubmitReviewValues : [];
    const pre = evidence.presubmitCompare;
    const shadowObservations = evidence.presubmitShadowObservations;
    const validShadowObservations = shadowObservations === undefined || (Array.isArray(shadowObservations)
      && shadowObservations.every((item) => item && typeof item === 'object' && !Array.isArray(item)
        && Number.isSafeInteger(item.rows) && item.rows >= 0
        && item.differences && typeof item.differences === 'object' && !Array.isArray(item.differences)
        && Object.values(item.differences).every((count) => Number.isSafeInteger(count) && count >= 0)));
    if (!validShadowObservations) malformedComparePayloads++;
    if (pre !== undefined) {
      if (!pre || typeof pre !== 'object' || Array.isArray(pre)) {
        malformedComparePayloads++;
      } else if (pre.mode === 'shadow' || pre.mode === 'on') {
        if (!Number.isSafeInteger(pre.checked) || pre.checked < 0 || !Array.isArray(pre.fields)
          || pre.checked > pre.fields.length
          || pre.fields.some((field) => !field || typeof field !== 'object' || Array.isArray(field)
            || !['same', 'different', 'unknown'].includes(field.status))) {
          malformedComparePayloads++;
        } else {
          if (withinWeek(at)) {
            recent.compare += (validShadowObservations ? shadowObservations : undefined)?.reduce((sum, item) => sum + item.rows, 0)
              ?? (pre.mode === 'shadow' ? pre.fields.length : 0);
          }
          compare.checked += pre.checked;
          const values = new Map(reviewValues.map((value) => [value?.index, value]));
          for (const [index, field] of pre.fields.entries()) {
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
      } else if (pre.mode !== 'off') {
        malformedComparePayloads++;
      }
    }
    const checks = evidence.fieldMemoryChecks;
    if (checks !== undefined && (!Array.isArray(checks)
      || checks.some((check) => !check || typeof check !== 'object' || Array.isArray(check)
        || (Object.hasOwn(check, 'choice') && !isMemoryChoice(check.choice))))) {
      malformedMemoryPayloads++;
      continue;
    }
    for (const check of Array.isArray(checks) ? checks : []) {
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
  let sinkSuccess = 0;
  let sinkFailure = 0;
  let telemetryPayloads = 0;
  let telemetryMalformedPayloads = 0;
  let portalTelemetryPayloads = 0;
  let portalTelemetryMalformedPayloads = 0;
  let portalTelemetryUnobservedPayloads = 0;
  let legacyPortalTelemetryPayloads = 0;
  let sinkDuplicates = 0;
  const successSinkIds = new Set();
  const failureSinkIds = new Set();
  const seenPortalSinkIds = new Set();
  for (const attempt of attempts) {
    const telemetry = attempt?.evidence?.readinessTelemetry;
    const runAt = typeof attempt?.at === 'number' && Number.isFinite(attempt.at) ? attempt.at : null;
    const inPortalWindow = runAt === null || runAt >= CUTOFF;
    if (telemetry === undefined) {
      if (inPortalWindow && attempt?.evidence && typeof attempt.evidence === 'object' && !Array.isArray(attempt.evidence)) {
        if (Object.hasOwn(attempt.evidence, 'decisionSinkCorrelationVersion')) {
          telemetryMalformedPayloads++;
          portalTelemetryMalformedPayloads++;
          portalTelemetryUnobservedPayloads++;
        } else {
          legacyPortalTelemetryPayloads++;
        }
      }
      continue;
    }
    const results = telemetry?.sinkResults;
    const validResults = Array.isArray(results) && results.every((result) => result && typeof result === 'object'
      && !Array.isArray(result) && isSinkId(result.sinkId) && typeof result.saved === 'boolean'
      && (!Object.hasOwn(result, 'duplicateOf') || (result.saved && isSinkId(result.duplicateOf))));
    const successCount = validResults ? results.filter((result) => result.saved).length : -1;
    const failureCount = validResults ? results.length - successCount : -1;
    const resultIds = validResults ? results.map((result) => result.sinkId) : [];
    const duplicateIds = new Set(resultIds).size !== resultIds.length
      || (inPortalWindow && resultIds.some((id) => seenPortalSinkIds.has(id)));
    if (!telemetry || attempt?.evidence?.decisionSinkCorrelationVersion !== DECISION_SINK_CORRELATION_VERSION
      || telemetry.version !== DECISION_SINK_TELEMETRY_VERSION
      || !Number.isSafeInteger(telemetry.shadowSinkSuccess) || telemetry.shadowSinkSuccess < 0
      || !Number.isSafeInteger(telemetry.shadowSinkFailure) || telemetry.shadowSinkFailure < 0
      || !validResults || telemetry.shadowSinkSuccess !== successCount || telemetry.shadowSinkFailure !== failureCount
      || duplicateIds) {
      telemetryMalformedPayloads++;
      if (inPortalWindow) {
        portalTelemetryMalformedPayloads++;
        portalTelemetryUnobservedPayloads++;
      }
      continue;
    }
    telemetryPayloads++;
    if (inPortalWindow) {
      portalTelemetryPayloads++;
      for (const result of results) {
        seenPortalSinkIds.add(result.sinkId);
        if (result.saved) successSinkIds.add(result.duplicateOf ?? result.sinkId);
        else failureSinkIds.add(result.sinkId);
      }
      sinkSuccess += successCount;
      sinkFailure += failureCount;
      sinkDuplicates += results.filter((result) => result.saved && Object.hasOwn(result, 'duplicateOf')).length;
    }
  }
  const matching = Number.isSafeInteger(uploadStats.matching) && uploadStats.matching >= 0 ? uploadStats.matching : attempts.length;
  const failed = Number.isSafeInteger(uploadStats.failed) && uploadStats.failed >= 0 ? uploadStats.failed : 0;
  const unaccounted = Math.max(0, matching - attempts.length - failed);
  const malformedUploadTelemetry = malformedPayloads + malformedComparePayloads + malformedMemoryPayloads + telemetryMalformedPayloads;
  const uploadsStatus = malformedUploadTelemetry || failed || unaccounted ? 'incomplete'
    : ['available', 'incomplete', 'unavailable'].includes(sourceStatus.uploads) ? sourceStatus.uploads : 'unknown';
  const firestoreStatus = malformedRecords ? 'incomplete'
    : ['available', 'incomplete', 'unavailable'].includes(sourceStatus.firestore) ? sourceStatus.firestore : 'unknown';
  let sinkUnmatched = pageSinkGroupsUnkeyed + pageSinkGroupsDuplicate;
  for (const id of pageSinkIds) if (!successSinkIds.has(id)) sinkUnmatched++;
  for (const id of successSinkIds) if (!pageSinkIds.has(id)) sinkUnmatched++;
  for (const id of failureSinkIds) if (pageSinkIds.has(id)) sinkUnmatched++;
  const sourceCounts = {
    firestore: firestoreStatus,
    uploads: uploadsStatus,
    remoteConfig: ['available', 'incomplete', 'unavailable'].includes(sourceStatus.remoteConfig) ? sourceStatus.remoteConfig : 'unknown',
    labels: ['available', 'incomplete', 'unavailable'].includes(sourceStatus.labels) ? sourceStatus.labels : 'unknown',
    decisionApiEnabled: sourceStatus.decisionApiEnabled === true ? true : sourceStatus.decisionApiEnabled === false ? false : null,
    recordsRead: records.length,
    portalRecordsRead: portalRecords.length,
    malformedRecords,
    pageGroups: pages.size,
    activePageGroups: activePages.length,
    legacyPageGroups,
    incomplete,
    lowConfidence,
    providerFailures,
    uploadsEnumerated: Number.isSafeInteger(uploadStats.enumerated) && uploadStats.enumerated >= 0 ? uploadStats.enumerated : attempts.length,
    uploadFilesMatching: matching,
    uploadPayloadsRead: attempts.length,
    uploadPayloadsFailed: failed,
    uploadPayloadsUnaccounted: unaccounted,
    malformedPayloads,
    malformedComparePayloads,
    malformedMemoryPayloads,
    telemetryMalformedPayloads,
    comparePayloads: attempts.filter((attempt) => ['shadow', 'on'].includes(attempt?.evidence?.presubmitCompare?.mode)).length,
    compareFields: compare.checked,
    memoryPayloads: attempts.filter((attempt) => Array.isArray(attempt?.evidence?.fieldMemoryChecks)).length,
    memoryChecks: attempts.reduce((count, attempt) => count + (Array.isArray(attempt?.evidence?.fieldMemoryChecks) ? attempt.evidence.fieldMemoryChecks.length : 0), 0),
    telemetryPayloads,
    telemetryUnobservedPayloads: attempts.length - telemetryPayloads,
    portalTelemetryPayloads,
    portalTelemetryMalformedPayloads,
    portalTelemetryUnobservedPayloads,
    legacyPortalTelemetryPayloads,
    pageSinkGroupsUnkeyed,
    pageSinkGroupsDuplicate,
    sinkSuccess,
    sinkFailure,
    sinkDuplicates,
    sinkUnmatched,
  };
  return { portal, compare, memory, review, recent, sources: sourceCounts };
}

function switchRows({ portal: p, compare: c, memory: m, recent = {}, sources: s = {} }) {
  const portalSourceReady = s.firestore === 'available' && s.uploads === 'available' && s.remoteConfig === 'available'
    && s.labels === 'available' && s.decisionApiEnabled === true && s.incomplete === 0
    && s.portalTelemetryUnobservedPayloads === 0 && s.sinkFailure === 0 && s.sinkUnmatched === 0;
  const compareSourceReady = s.uploads === 'available' && s.remoteConfig === 'available' && s.labels === 'available';
  const memorySourceReady = s.uploads === 'available' && s.remoteConfig === 'available';
  return [
    {
      recent: recent.portal || 0,
      flag: FLAGS[0], label: 'Pagina del portale',
      ready: portalSourceReady && p.known >= 20 && !p.noQuote && !p.wrongSent && p.agree / p.known >= 0.9,
      sourceReady: portalSourceReady,
      violations: { noQuote: p.noQuote, wrongSent: p.wrongSent },
      counts: `sorgenti Firestore ${s.firestore}, Storage ${s.uploads}, Remote Config ${s.remoteConfig}; records letti ${s.recordsRead ?? 0} (${s.portalRecordsRead ?? 0} portal), gruppi ${s.pageGroups ?? 0} (coorte attiva ${s.activePageGroups ?? 0}, legacy ${s.legacyPageGroups ?? 0}), incompleti ${s.incomplete ?? 0}, confidenza bassa ${s.lowConfidence ?? 0}, errori provider ${s.providerFailures ?? 0}; API abilitata ${s.decisionApiEnabled === true ? 'sì' : s.decisionApiEnabled === false ? 'no' : 'sconosciuto'}; sink ok ${s.sinkSuccess ?? 0}, falliti ${s.sinkFailure ?? 0}, retry già persistiti ${s.sinkDuplicates ?? 0}, disallineati ${s.sinkUnmatched ?? 0}, gruppi senza chiave ${s.pageSinkGroupsUnkeyed ?? 0}, gruppi con chiave duplicata ${s.pageSinkGroupsDuplicate ?? 0}, payload portal con telemetria ${s.portalTelemetryPayloads ?? 0}, senza telemetria attiva ${s.portalTelemetryUnobservedPayloads ?? 0}, legacy ${s.legacyPortalTelemetryPayloads ?? 0}, malformati ${s.portalTelemetryMalformedPayloads ?? 0}; esiti noti ${p.known}, accordi ${p.agree}, in attesa ${p.pending}, dubbi ${p.doubtful}, inviate senza citazione ${p.noQuote}, senza prova entro 72 ore ${p.wrongSent}`,
    },
    {
      recent: recent.compare || 0,
      flag: FLAGS[1], label: 'Confronto pre-invio',
      ready: compareSourceReady && c.checked >= 10 && !c.unreviewed && !c.requiredFalse,
      sourceReady: compareSourceReady,
      violations: { requiredFalse: c.requiredFalse },
      counts: `sorgenti Storage ${s.uploads}, Remote Config ${s.remoteConfig}, label ${s.labels}; upload enumerati ${s.uploadsEnumerated ?? 0}, file corrispondenti ${s.uploadFilesMatching ?? 0}, payload letti ${s.uploadPayloadsRead ?? 0}, non letti ${s.uploadPayloadsFailed ?? 0}, non contabilizzati ${s.uploadPayloadsUnaccounted ?? 0}, payload malformati ${s.malformedPayloads ?? 0}, confronti malformati ${s.malformedComparePayloads ?? 0}, payload con confronto ${s.comparePayloads ?? 0}; campi ${c.checked}, differenze ${c.differences}, da rivedere ${c.unreviewed}, falsi allarmi ${c.falseAlarms}, su obbligatori ${c.requiredFalse}`,
    },
    {
      recent: recent.memory || 0,
      flag: FLAGS[2], label: 'Memoria dei campi',
      ready: memorySourceReady && m.decisions >= 10 && !m.unsafe,
      sourceReady: memorySourceReady,
      violations: { unsafe: m.unsafe },
      counts: `sorgenti Storage ${s.uploads}, Remote Config ${s.remoteConfig}; upload enumerati ${s.uploadsEnumerated ?? 0}, file corrispondenti ${s.uploadFilesMatching ?? 0}, payload letti ${s.uploadPayloadsRead ?? 0}, non letti ${s.uploadPayloadsFailed ?? 0}, non contabilizzati ${s.uploadPayloadsUnaccounted ?? 0}, payload malformati ${s.malformedPayloads ?? 0}, memoria malformata ${s.malformedMemoryPayloads ?? 0}, payload con memoria ${s.memoryPayloads ?? 0}, check memoria ${s.memoryChecks ?? 0}; decisioni ${m.decisions}, predefinito riuscito ${m.succeeded}, fallito ${m.failed}, incerto ${m.unknown}, sostituzioni a rischio ${m.unsafe}${recent.memory && recent.sameMethod === recent.memory ? ' · nessuna decisione divergente negli ultimi 7 giorni' : ''}`,
    },
  ].map((row) => ({
    ...row,
    violations: Object.entries(row.violations).filter(([, count]) => count > 0)
      .map(([name, count]) => `${name}=${count}`),
  }));
}

function switchParameter(template, flag) {
  return template?.parameters?.[flag] ?? Object.values(template?.parameterGroups ?? {})
    .map((group) => group.parameters?.[flag]).find(Boolean);
}

export function decisionApiEnabled(template) {
  // The decision model reads this global gate from template.parameters only.
  // A grouped value would not be visible to its production reader.
  const parameter = template?.parameters?.DECISION_API_ENABLED;
  const value = parameter?.defaultValue?.value;
  if (value !== '0' && value !== '1') return null;
  const conditionals = Object.values(parameter?.conditionalValues ?? {});
  for (const conditional of conditionals) {
    if (conditional?.useInAppDefault === true) continue;
    if ((conditional?.value !== '0' && conditional?.value !== '1') || conditional.value !== value) return null;
  }
  return value === '1';
}

export async function reconcileSwitches(report, config, remoteConfig, { apply = false, now = new Date() } = {}) {
  let current = config;
  let applied = [];
  let error = false;
  const configAvailable = Boolean(config && typeof config === 'object');
  const cohortOff = configAvailable ? FLAGS.filter((flag) => Object.values(switchParameter(config, flag)?.conditionalValues ?? {})
    .some(({ value }) => value === 'off')) : [];
  const planned = configAvailable ? switchRows(report).flatMap(({ flag, ready, violations }) => {
    const state = switchParameter(config, flag)?.defaultValue?.value;
    if (state === 'shadow' && ready && !violations.length && !cohortOff.includes(flag)) return [{ flag, to: 'on', violations }];
    if (state === 'on' && violations.length) return [{ flag, to: 'shadow', violations }];
    return [];
  }) : [];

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
    allOn: configAvailable && switchRows(report).every(({ flag, violations, sourceReady }) => sourceReady && states[flag] === 'on' && !violations.length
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
    ...rows.map(({ flag, label, ready, sourceReady, counts, recent }) => {
      const state = states[flag];
      const changed = applied.find((change) => change.flag === flag);
      const action = changed ? ` · ${changed.to === 'on' ? 'acceso da solo' : 'rimesso in ombra'} il ${date}` : '';
      const cohort = cohortOff.includes(flag) ? ' · coorte impostata su off, accensione automatica bloccata' : '';
      const readiness = ready ? 'PRONTO' : sourceReady ? 'non ancora' : 'non verificabile';
      return `| ${label} | ${readiness} | ${['on', 'shadow', 'off'].includes(state) ? state : 'sconosciuto'}${action}${cohort} | ${counts} | ${recent} |`;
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
  let labels = {};
  let labelStatus = 'available';
  if (values.labels) {
    try {
      labels = JSON.parse(await readFile(values.labels, 'utf8'));
      if (!labels || Array.isArray(labels) || typeof labels !== 'object') throw new Error('invalid labels');
    } catch {
      labelStatus = 'unavailable';
    }
  }
  const sourceStatus = {
    firestore: 'unavailable', uploads: 'unavailable', remoteConfig: 'unavailable', labels: labelStatus,
    decisionApiEnabled: null,
  };
  const uploadStats = { enumerated: 0, matching: 0, failed: 0 };
  let db = null;
  let remoteConfig = null;
  let config = null;
  try {
    db = await getFirestoreDb();
    sourceStatus.firestore = 'incomplete';
  } catch {
    // Source health is reported without exposing provider or credential errors.
  }
  try {
    const { getRemoteConfig } = await import('firebase-admin/remote-config');
    remoteConfig = getRemoteConfig();
    config = await remoteConfig.getTemplate();
    sourceStatus.remoteConfig = 'available';
    sourceStatus.decisionApiEnabled = decisionApiEnabled(config);
  } catch {
    // Unknown switch state and a missing template cannot authorize a publication.
  }
  if (values['validate-copy']) {
    if (!config || !remoteConfig) throw new Error('Remote Config template unavailable');
    const copy = remoteConfig.createTemplateFromJSON(JSON.stringify(config));
    const flag = FLAGS.find((name) => switchParameter(copy, name)?.defaultValue?.value === 'shadow');
    if (!flag || copy.etag !== config.etag) throw new Error('Cannot validate a shadow switch with the original ETag');
    switchParameter(copy, flag).defaultValue.value = 'on';
    await remoteConfig.validateTemplate(copy);
    console.log(`Copia Remote Config validata con ETag originale (${flag}: shadow → on).`);
  }
  let records = [];
  if (db) {
    try {
      const snapshot = await db.collection(DECISION_SHADOW_COLLECTION).where('created_at', '>=', new Date(CUTOFF))
        .select('use', 'mode', 'locale', 'question', 'created_at', 'text_hash', 'ref', 'confidence', 'model_outcome', 'rules_outcome', 'page_key', 'sink_correlation_version', 'sink_id', 'failure').get();
      records = snapshot.docs.map((doc) => doc.data());
      sourceStatus.firestore = 'available';
    } catch {
      sourceStatus.firestore = 'unavailable';
    }
  }
  const receipts = new Map();
  const refs = new Set(records.filter((row) => row.use === 'portal_page' && hasSinkCorrelationMarker(row)
    && row.ref && row.model_outcome === 'submitted').map((row) => row.ref));
  let receiptFailures = 0;
  for (const id of refs) {
    try {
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
    } catch {
      receiptFailures++;
    }
  }
  if (receiptFailures) sourceStatus.firestore = 'incomplete';
  const attempts = [];
  try {
    const { getStorage } = await import('firebase-admin/storage');
    const bucket = getStorage().bucket(process.env.FIREBASE_STORAGE_BUCKET || 'frontaliere-ticino.firebasestorage.app');
    const [files] = await bucket.getFiles({ prefix: 'assisted-application-uploads/' });
    uploadStats.enumerated = files.length;
    const matching = files.filter((file) => {
      const match = /\/run-(\d+)-submit-portal-[\w-]+\.json\.enc$/.exec(file.name);
      return match && Number(match[1]) >= FIELD_CUTOFF;
    });
    uploadStats.matching = matching.length;
    if (!matching.length) {
      sourceStatus.uploads = 'available';
    } else {
      let key = null;
      try {
        key = await runKey();
      } catch {
        uploadStats.failed = matching.length;
      }
      if (!key) uploadStats.failed = matching.length;
      else {
        for (const file of matching) {
          const match = /\/run-(\d+)-submit-portal-[\w-]+\.json\.enc$/.exec(file.name);
          try {
            const { evidence, presubmitReviewValues } = await decryptedFile(bucket, file.name, key, decryptJson);
            attempts.push({ id: file.name, at: Number(match[1]), evidence, presubmitReviewValues });
          } catch {
            uploadStats.failed++;
          }
        }
      }
      sourceStatus.uploads = uploadStats.failed ? 'incomplete' : 'available';
    }
  } catch {
    sourceStatus.uploads = 'unavailable';
  }
  const report = analyze({ records, attempts, receipts, labels, sourceStatus, uploadStats });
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
