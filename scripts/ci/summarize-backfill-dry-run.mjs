#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';

export function routeSnapshotDelta(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after)) {
    return { lost: null, ownerChanged: null, cantonLost: null, errors: ['route snapshots are missing'] };
  }
  const errors = [];
  const valid = (route) => route && typeof route.routeKey === 'string'
    && typeof route.locale === 'string' && typeof route.slug === 'string'
    && route.routeKey === `${route.locale}:${route.slug}`
    && Array.isArray(route.owners) && Array.isArray(route.cantons);
  if (before.some((route) => !valid(route)) || after.some((route) => !valid(route))) {
    errors.push('route snapshot contains an invalid locale/slug/owner record');
  }
  const beforeByKey = new Map(before.filter(valid).map((route) => [route.routeKey, route]));
  const afterByKey = new Map(after.filter(valid).map((route) => [route.routeKey, route]));
  const lostRoutes = [...beforeByKey.keys()].filter((key) => !afterByKey.has(key));
  const ownerChangedRoutes = [];
  const cantonLostRoutes = [];
  for (const [key, prior] of beforeByKey) {
    const current = afterByKey.get(key);
    if (!current) {
      if (prior.cantons.length > 0) cantonLostRoutes.push(key);
      continue;
    }
    const priorOwners = prior.owners.filter((owner) => owner !== 'unknown');
    const currentOwners = current.owners.filter((owner) => owner !== 'unknown');
    if (priorOwners.length > 0 && currentOwners.length > 0
      && !priorOwners.some((owner) => currentOwners.includes(owner))) ownerChangedRoutes.push(key);
    if (prior.cantons.some((canton) => !current.cantons.includes(canton))) cantonLostRoutes.push(key);
  }
  return {
    lost: lostRoutes.length,
    ownerChanged: ownerChangedRoutes.length,
    cantonLost: cantonLostRoutes.length,
    lostRoutes: lostRoutes.sort(),
    ownerChangedRoutes: ownerChangedRoutes.sort(),
    cantonLostRoutes: cantonLostRoutes.sort(),
    errors,
  };
}

export function summarizeBackfillDryRun(report, {
  expectedKeys,
  maxElapsedSeconds = 4_800,
  expectedCommitsByKey = {},
} = {}) {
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

  const missing = [...new Set([
    ...(Array.isArray(report?.missing) ? report.missing : []),
    ...expected.filter((key) => !byKey.has(key)),
  ].map(String))].sort();
  if (report?.schemaVersion !== 1) errors.push('unsupported or missing report schemaVersion');
  if (report?.complete !== true) errors.push('backfill runner did not mark the workset complete');
  if (missing.length > 0) errors.push(`missing crawler report(s): ${missing.join(', ')}`);
  if (expected.length === 0) errors.push('the expected crawler workset is empty');
  for (const key of byKey.keys()) {
    if (!expected.includes(key)) errors.push(`unexpected crawler report: ${key}`);
  }

  const elapsedSeconds = Number(report?.elapsedSeconds);
  if (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 0) errors.push('elapsedSeconds is missing or invalid');
  else if (elapsedSeconds > maxElapsedSeconds) errors.push(`elapsedSeconds ${elapsedSeconds} exceeds ${maxElapsedSeconds}`);

  let lost = 0;
  let ownerChanged = 0;
  let cantonLost = 0;
  let historyCommits = 0;
  let scannedCommits = 0;
  let historyBlobCount = 0;
  let historyBlobParseCount = 0;
  const perCrawler = [];
  for (const key of expected) {
    const item = byKey.get(key);
    if (!item) continue;
    const expectedCommitCount = expectedCommitsByKey[key];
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
    const delta = routeSnapshotDelta(item.routesBefore, item.routesAfter);
    errors.push(...delta.errors.map((message) => `${key}: ${message}`));
    if (delta.lost !== null && delta.lost !== item.lost) errors.push(`${key}: reported lost count does not match route snapshots`);
    if (delta.ownerChanged !== null && delta.ownerChanged !== item.ownerChanged) {
      errors.push(`${key}: reported ownerChanged count does not match route snapshots`);
    }
    if (delta.lost > 0) errors.push(`${key}: ${delta.lost} previously served route(s) are missing`);
    if (delta.ownerChanged > 0) errors.push(`${key}: ${delta.ownerChanged} route owner(s) changed`);
    if (delta.cantonLost > 0) errors.push(`${key}: ${delta.cantonLost} route canton evidence item(s) disappeared`);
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
    historyCommits += Number(item.historyCommitCount) || 0;
    scannedCommits += Number(item.scannedCommits) || 0;
    historyBlobCount += Number(item.historyBlobCount) || 0;
    historyBlobParseCount += Number(item.historyBlobParseCount) || 0;
    perCrawler.push({ crawlerKey: key, ...delta, historyCommitCount: item.historyCommitCount, scannedCommits: item.scannedCommits });
  }

  return {
    schemaVersion: 1,
    complete: errors.length === 0,
    expectedKeys: expected,
    processedKeys: [...byKey.keys()].sort(),
    missing,
    elapsedSeconds: Number.isFinite(elapsedSeconds) ? elapsedSeconds : null,
    maxElapsedSeconds,
    lost,
    ownerChanged,
    cantonLost,
    historyCommits,
    scannedCommits,
    historyBlobCount,
    historyBlobParseCount,
    perCrawler,
    errors,
  };
}

function parseCli(argv) {
  const options = { expectedKeys: null, maxElapsedSeconds: 4_800, expectedCommitsByKey: {} };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    const value = argv[index + 1];
    if (key === '--input' && value) options.input = value;
    else if (key === '--output' && value) options.output = value;
    else if (key === '--expected-keys') {
      const keys = String(value || '').split(/[\s,]+/u).filter(Boolean);
      if (keys.length > 0) options.expectedKeys = keys;
    }
    else if (key === '--max-elapsed-seconds' && value) options.maxElapsedSeconds = Number(value);
    else if (key === '--expected-commits' && value) {
      const [crawlerKey, countText] = String(value).split('=');
      const count = Number(countText);
      if (!crawlerKey || !Number.isSafeInteger(count) || count < 1) throw new Error(`Invalid --expected-commits value: ${value}`);
      options.expectedCommitsByKey[crawlerKey] = count;
    } else throw new Error(`Unknown or incomplete option: ${key}`);
    if (key !== '--expected-keys' || value) index += 1;
  }
  if (!options.input || !options.output) throw new Error('--input and --output are required');
  if (!Number.isSafeInteger(options.maxElapsedSeconds) || options.maxElapsedSeconds < 1) {
    throw new Error('--max-elapsed-seconds must be a positive integer');
  }
  return options;
}

function main() {
  try {
    const options = parseCli(process.argv.slice(2));
    const report = JSON.parse(fs.readFileSync(options.input, 'utf8'));
    const summary = summarizeBackfillDryRun(report, options);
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
