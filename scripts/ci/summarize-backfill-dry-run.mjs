#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';

export function routeSnapshotDelta(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after)) {
    return { lost: null, ownerChanged: null, cantonLost: null, unresolved: null, errors: ['route snapshots are missing'] };
  }
  const errors = [];
  const valid = (route) => route && typeof route.routeKey === 'string'
    && typeof route.locale === 'string' && typeof route.slug === 'string'
    && typeof route.resolved === 'boolean'
    && (route.resolved
      ? route.routeKey.startsWith('/') && !route.routeKey.endsWith('/')
      : route.routeKey === `unresolved:${JSON.stringify([route.locale, route.slug])}`)
    && Array.isArray(route.owners) && route.owners.every((owner) => typeof owner === 'string')
    && Array.isArray(route.ownerGroups) && route.ownerGroups.length > 0
    && Array.isArray(route.cantons) && route.cantons.every((canton) => typeof canton === 'string')
    && route.ownerGroups.every((group) => group && Array.isArray(group.identities)
      && group.identities.every((identity) => typeof identity === 'string')
      && Array.isArray(group.proven) && group.proven.every((identity) => typeof identity === 'string')
      && group.proven.every((identity) => group.identities.includes(identity))
      && Array.isArray(group.declared) && group.declared.every((identity) => typeof identity === 'string'));
  if (before.some((route) => !valid(route)) || after.some((route) => !valid(route))) {
    errors.push('route snapshot contains an invalid locale/slug/owner record');
  }
  const beforeByKey = new Map(before.filter(valid).map((route) => [route.routeKey, route]));
  const afterByKey = new Map(after.filter(valid).map((route) => [route.routeKey, route]));
  if (beforeByKey.size !== before.filter(valid).length || afterByKey.size !== after.filter(valid).length) {
    errors.push('route snapshot contains duplicate route keys');
  }
  const lostRoutes = [...beforeByKey.keys()].filter((key) => !afterByKey.has(key));
  const ownerChangedRoutes = [];
  const cantonLostRoutes = [];
  const unresolvedRoutes = [];
  const sameOwner = (prior, current) => {
    if (prior.proven.length === 0 || current.proven.length === 0) return false;
    if (prior.declared.length > 0 && current.declared.length > 0
      && !prior.declared.some((identity) => current.declared.includes(identity))) return false;
    return prior.proven.some((identity) => current.proven.includes(identity));
  };
  for (const [key, prior] of beforeByKey) {
    const current = afterByKey.get(key);
    if (!current) {
      if (prior.cantons.length > 0) cantonLostRoutes.push(key);
      continue;
    }
    if (prior.ownerGroups.some((priorGroup) => priorGroup.identities.length > 0
      && !current.ownerGroups.some((currentGroup) => sameOwner(priorGroup, currentGroup)))) {
      ownerChangedRoutes.push(key);
    }
    if (prior.cantons.some((canton) => !current.cantons.includes(canton))) cantonLostRoutes.push(key);
  }
  for (const route of after) {
    if (valid(route) && !route.resolved && !beforeByKey.has(route.routeKey)) {
      unresolvedRoutes.push(route.routeKey);
    }
  }
  return {
    lost: lostRoutes.length,
    ownerChanged: ownerChangedRoutes.length,
    cantonLost: cantonLostRoutes.length,
    unresolved: unresolvedRoutes.length,
    lostRoutes: lostRoutes.sort(),
    ownerChangedRoutes: ownerChangedRoutes.sort(),
    cantonLostRoutes: cantonLostRoutes.sort(),
    unresolvedRoutes: unresolvedRoutes.sort(),
    errors,
  };
}

export function parseRouteEvidenceJsonl(content) {
  const records = [];
  for (const [index, line] of String(content).split('\n').entries()) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      throw new Error(`Invalid route evidence JSON on line ${index + 1}.`);
    }
  }
  return records;
}

/**
 * @param {{
 *  expectedKeys?: string[] | null,
 *  maxElapsedSeconds?: number,
 *  expectedCommitsByKey?: Map<string, number> | Record<string, number>,
 *  expectedHistorySince?: string,
 *  routeEvidence?: Iterable<{ crawlerKey?: unknown; routesBefore?: unknown; routesAfter?: unknown }>
 *    | AsyncIterable<{ crawlerKey?: unknown; routesBefore?: unknown; routesAfter?: unknown }>
 *    | null,
 *  measuredElapsedSeconds?: number,
 *  workflowStartedAtEpochSeconds?: number,
 * }} [options]
 */
export async function summarizeBackfillDryRun(report, options = {}) {
  const {
    expectedKeys,
    maxElapsedSeconds = 4_800,
    expectedCommitsByKey = new Map(),
    expectedHistorySince,
    routeEvidence = null,
    measuredElapsedSeconds,
    workflowStartedAtEpochSeconds,
  } = options;
  const errors = [];
  const requestedExpectedKeys = Array.isArray(expectedKeys) && expectedKeys.length > 0
    ? expectedKeys
    : report?.requestedKeys;
  const expected = [...new Set((Array.isArray(requestedExpectedKeys) ? requestedExpectedKeys : [])
    .map((key) => String(key).trim()).filter(Boolean))].sort();
  const reports = Array.isArray(report?.reports) ? report.reports : [];
  const byKey = new Map();
  for (const item of reports) {
    if (!item || typeof item.crawlerKey !== 'string' || !item.crawlerKey) {
      errors.push('a per-crawler report has no crawler key');
      continue;
    }
    if (byKey.has(item.crawlerKey)) errors.push(`duplicate crawler report: ${item.crawlerKey}`);
    byKey.set(item.crawlerKey, item);
  }
  const routeEvidenceByKey = new Map();
  if (routeEvidence) {
    for await (const evidence of routeEvidence) {
      if (!evidence || typeof evidence.crawlerKey !== 'string' || !evidence.crawlerKey) {
        errors.push('a route evidence record has no crawler key');
        continue;
      }
      if (routeEvidenceByKey.has(evidence.crawlerKey)) {
        errors.push(`duplicate route evidence record: ${evidence.crawlerKey}`);
      }
      routeEvidenceByKey.set(evidence.crawlerKey, {
        delta: routeSnapshotDelta(evidence.routesBefore, evidence.routesAfter),
      });
    }
  }

  const missing = [...new Set([
    ...(Array.isArray(report?.missing) ? report.missing : []),
    ...expected.filter((key) => !byKey.has(key)),
  ].map(String))].sort();
  if (report?.schemaVersion !== 1) errors.push('unsupported or missing report schemaVersion');
  if (typeof report?.historySince !== 'string' || !report.historySince) {
    errors.push('the resolved history cutoff is missing');
  } else if (expectedHistorySince !== undefined && report.historySince !== expectedHistorySince) {
    errors.push(`history cutoff ${report.historySince} does not match ${expectedHistorySince}`);
  }
  if (report?.complete !== true) errors.push('backfill runner did not mark the workset complete');
  if (missing.length > 0) errors.push(`missing crawler report(s): ${missing.join(', ')}`);
  if (expected.length === 0) errors.push('the expected crawler workset is empty');
  for (const key of byKey.keys()) {
    if (!expected.includes(key)) errors.push(`unexpected crawler report: ${key}`);
  }
  for (const key of routeEvidenceByKey.keys()) {
    if (!expected.includes(key)) errors.push(`unexpected route evidence: ${key}`);
  }
  const expectedCommitEntries = expectedCommitsByKey instanceof Map
    ? [...expectedCommitsByKey.entries()]
    : Object.entries(expectedCommitsByKey ?? {});
  for (const [key, count] of expectedCommitEntries) {
    if (!expected.includes(key)) errors.push(`expected commit count names a crawler outside the workset: ${key}`);
    if (!Number.isSafeInteger(count) || count < 1) {
      errors.push(`${key}: expected history commit count must be a positive integer`);
    }
  }
  if (routeEvidence) {
    for (const key of expected) {
      if (!routeEvidenceByKey.has(key)) errors.push(`${key}: route evidence is missing`);
    }
  }

  let lost = 0;
  let ownerChanged = 0;
  let cantonLost = 0;
  let unresolvedRoutes = 0;
  let historyCommits = 0;
  let scannedCommits = 0;
  let historyBlobCount = 0;
  let historyBlobParseCount = 0;
  const perCrawler = [];
  for (const key of expected) {
    const item = byKey.get(key);
    if (!item) continue;
    const expectedCommitCount = expectedCommitsByKey instanceof Map
      ? expectedCommitsByKey.get(key)
      : Object.hasOwn(expectedCommitsByKey ?? {}, key) ? expectedCommitsByKey[key] : undefined;
    if (item.historyComplete !== true) errors.push(`${key}: history walk is incomplete`);
    if (!Number.isSafeInteger(item.historyCommitCount) || item.historyCommitCount < 1) {
      errors.push(`${key}: historyCommitCount is missing or invalid`);
    }
    if (!Number.isSafeInteger(item.scannedCommits) || item.scannedCommits !== item.historyCommitCount) {
      errors.push(`${key}: scanned commits do not cover the complete discovered history`);
    }
    if (expectedCommitCount !== undefined && item.historyCommitCount !== expectedCommitCount) {
      errors.push(`${key}: history commit count ${item.historyCommitCount} does not match ${expectedCommitCount}`);
    }
    const evidence = routeEvidenceByKey.get(key);
    const delta = evidence?.delta || routeSnapshotDelta(item.routesBefore, item.routesAfter);
    errors.push(...delta.errors.map((message) => `${key}: ${message}`));
    if (delta.lost !== null && delta.lost !== item.lost) errors.push(`${key}: reported lost count does not match route snapshots`);
    if (delta.ownerChanged !== null && delta.ownerChanged !== item.ownerChanged) {
      errors.push(`${key}: reported ownerChanged count does not match route snapshots`);
    }
    if (delta.cantonLost !== null && delta.cantonLost !== item.cantonLost) {
      errors.push(`${key}: reported cantonLost count does not match route snapshots`);
    }
    if (Number.isSafeInteger(item.unresolvedRoutes)
      && delta.unresolved !== null && delta.unresolved !== item.unresolvedRoutes) {
      errors.push(`${key}: reported unresolved route count does not match route snapshots`);
    }
    if (delta.lost > 0) errors.push(`${key}: ${delta.lost} previously served route(s) are missing`);
    if (delta.ownerChanged > 0) errors.push(`${key}: ${delta.ownerChanged} route owner(s) changed`);
    if (delta.cantonLost > 0) errors.push(`${key}: ${delta.cantonLost} route canton evidence item(s) disappeared`);
    if (delta.unresolved > 0 || (Number(item.unresolvedRoutes) || 0) > 0) {
      errors.push(`${key}: route ownership is unresolved`);
    }
    if (item.ambiguousRoutes !== 0 || (Array.isArray(item.ownershipConflicts) && item.ownershipConflicts.length > 0)) {
      errors.push(`${key}: route ownership is ambiguous`);
    }
    if (item.refusedRoutes !== 0) errors.push(`${key}: backfill refused ${item.refusedRoutes} route(s)`);
    if (!Number.isSafeInteger(item.historyBlobCount) || item.historyBlobCount < 1) {
      errors.push(`${key}: historyBlobCount is missing or invalid`);
    }
    if (item.historyBlobParseCount !== item.historyBlobCount) {
      errors.push(`${key}: distinct history blobs were parsed more than once or not all were parsed`);
    }
    lost += delta.lost || 0;
    ownerChanged += delta.ownerChanged || 0;
    cantonLost += delta.cantonLost || 0;
    unresolvedRoutes += Number(item.unresolvedRoutes) || 0;
    historyCommits += Number(item.historyCommitCount) || 0;
    scannedCommits += Number(item.scannedCommits) || 0;
    historyBlobCount += Number(item.historyBlobCount) || 0;
    historyBlobParseCount += Number(item.historyBlobParseCount) || 0;
    perCrawler.push({
      crawlerKey: key,
      ...delta,
      unresolvedRoutes: Number(item.unresolvedRoutes) || 0,
      historyCommitCount: item.historyCommitCount,
      scannedCommits: item.scannedCommits,
      historyBlobCount: item.historyBlobCount,
      historyBlobParseCount: item.historyBlobParseCount,
    });
  }

  const elapsedSeconds = Number.isSafeInteger(workflowStartedAtEpochSeconds)
    ? Math.ceil(Date.now() / 1000 - workflowStartedAtEpochSeconds)
    : Number(measuredElapsedSeconds ?? report?.elapsedSeconds);
  if (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 0) errors.push('elapsedSeconds is missing or invalid');
  else if (elapsedSeconds > maxElapsedSeconds) errors.push(`elapsedSeconds ${elapsedSeconds} exceeds ${maxElapsedSeconds}`);

  return {
    schemaVersion: 1,
    complete: errors.length === 0,
    historySince: report?.historySince ?? null,
    maxCommits: report?.maxCommits ?? null,
    expectedKeys: expected,
    processedKeys: [...byKey.keys()].sort(),
    missing,
    elapsedSeconds: Number.isFinite(elapsedSeconds) ? elapsedSeconds : null,
    maxElapsedSeconds,
    lost,
    ownerChanged,
    cantonLost,
    unresolvedRoutes,
    historyCommits,
    scannedCommits,
    historyBlobCount,
    historyBlobParseCount,
    perCrawler,
    errors,
  };
}

function parseCli(argv) {
  const options = { expectedKeys: null, maxElapsedSeconds: 4_800, expectedCommitsByKey: new Map() };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    const value = argv[index + 1];
    if (key === '--input' && value) options.input = value;
    else if (key === '--output' && value) options.output = value;
    else if (key === '--route-evidence' && value) options.routeEvidencePath = value;
    else if (key === '--expected-keys') {
      const keys = String(value || '').split(/[\s,]+/u).filter(Boolean);
      if (keys.length > 0) options.expectedKeys = keys;
    }
    else if (key === '--expected-history-since' && value) options.expectedHistorySince = value;
    else if (key === '--max-elapsed-seconds' && value) options.maxElapsedSeconds = Number(value);
    else if (key === '--measured-elapsed-seconds' && value) options.measuredElapsedSeconds = Number(value);
    else if (key === '--workflow-started-at' && value) options.workflowStartedAtEpochSeconds = Number(value);
    else if (key === '--expected-commits' && value) {
      const specification = String(value);
      const separator = specification.indexOf('=');
      const crawlerKey = separator < 0 ? '' : specification.slice(0, separator);
      const countText = separator < 0 ? '' : specification.slice(separator + 1);
      const count = Number(countText);
      if (!crawlerKey || separator !== specification.lastIndexOf('=')
        || !Number.isSafeInteger(count) || count < 1
        || options.expectedCommitsByKey.has(crawlerKey)) {
        throw new Error(`Invalid or duplicate --expected-commits value: ${value}`);
      }
      options.expectedCommitsByKey.set(crawlerKey, count);
    } else throw new Error(`Unknown or incomplete option: ${key}`);
    if (key !== '--expected-keys' || value) index += 1;
  }
  if (!options.input || !options.output) throw new Error('--input and --output are required');
  if (!options.routeEvidencePath) throw new Error('--route-evidence is required for a complete route-equivalence gate');
  if (!Number.isSafeInteger(options.maxElapsedSeconds) || options.maxElapsedSeconds < 1) {
    throw new Error('--max-elapsed-seconds must be a positive integer');
  }
  if (options.measuredElapsedSeconds !== undefined
    && (!Number.isSafeInteger(options.measuredElapsedSeconds) || options.measuredElapsedSeconds < 0)) {
    throw new Error('--measured-elapsed-seconds must be a non-negative integer');
  }
  if (options.workflowStartedAtEpochSeconds !== undefined
    && (!Number.isSafeInteger(options.workflowStartedAtEpochSeconds) || options.workflowStartedAtEpochSeconds < 0)) {
    throw new Error('--workflow-started-at must be a non-negative integer');
  }
  return options;
}

async function* readRouteEvidenceJsonl(filePath) {
  const input = createInterface({ input: fs.createReadStream(filePath), crlfDelay: Infinity });
  let lineNumber = 0;
  for await (const line of input) {
    lineNumber += 1;
    if (!line.trim()) continue;
    try {
      yield JSON.parse(line);
    } catch {
      throw new Error(`Invalid route evidence JSON on line ${lineNumber}.`);
    }
  }
}

async function main() {
  try {
    const options = parseCli(process.argv.slice(2));
    const report = JSON.parse(fs.readFileSync(options.input, 'utf8'));
    const summary = await summarizeBackfillDryRun(report, {
      ...options,
      routeEvidence: readRouteEvidenceJsonl(options.routeEvidencePath),
    });
    fs.mkdirSync(path.dirname(path.resolve(options.output)), { recursive: true });
    fs.writeFileSync(options.output, `${JSON.stringify(summary, null, 2)}\n`);
    console.log(`Backfill dry-run: complete=${summary.complete} keys=${summary.processedKeys.length}/${summary.expectedKeys.length} lost=${summary.lost} ownerChanged=${summary.ownerChanged} cantonLost=${summary.cantonLost} elapsed=${summary.elapsedSeconds}s`);
    for (const error of summary.errors) console.error(`::error::${error}`);
    if (!summary.complete) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

if (isInvokedDirectly(import.meta.url)) main();
