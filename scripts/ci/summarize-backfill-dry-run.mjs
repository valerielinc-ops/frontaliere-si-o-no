#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SUPPORTED_LOCALES = new Set(['it', 'en', 'de', 'fr']);

function isRoute(value) {
  if (typeof value !== 'string') return false;
  const separator = value.indexOf(':');
  return separator > 0
    && SUPPORTED_LOCALES.has(value.slice(0, separator))
    && value.slice(separator + 1).trim() !== '';
}

function uniqueStrings(values, label, errors, { route = false } = {}) {
  if (!Array.isArray(values)) {
    errors.push(`${label} must be an array`);
    return [];
  }
  const result = [];
  const seen = new Set();
  for (const value of values) {
    if (typeof value !== 'string' || !value.trim() || (route && !isRoute(value))) {
      errors.push(`${label} contains an invalid ${route ? 'route' : 'string'}`);
      continue;
    }
    if (seen.has(value)) {
      errors.push(`${label} contains a duplicate value: ${value}`);
      continue;
    }
    seen.add(value);
    result.push(value);
  }
  return result;
}

function readRouteSnapshot(value, label, errors) {
  if (!Array.isArray(value)) {
    errors.push(`${label} must be an array`);
    return new Map();
  }
  const result = new Map();
  for (const [index, item] of value.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !isRoute(item.route)) {
      errors.push(`${label}[${index}] must contain a locale-qualified route`);
      continue;
    }
    if (result.has(item.route)) {
      errors.push(`${label} contains duplicate route ${item.route}`);
      continue;
    }
    const owners = uniqueStrings(item.owners, `${label}[${index}].owners`, errors);
    if (owners.length === 0) errors.push(`${label} has no proven owner for ${item.route}`);
    result.set(item.route, new Set(owners));
  }
  return result;
}

function sameStrings(left, right) {
  return left.size === right.size && [...left].every((value) => right.has(value));
}

function sortedDifference(left, right) {
  return [...left].filter((value) => !right.has(value)).sort();
}

function validateRouteEvidence(report, crawlerKey) {
  const errors = [];
  const evidence = report?.result?.routeEvidence;
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    return { errors: ['routeEvidence is missing'], metrics: null };
  }

  const before = readRouteSnapshot(evidence.routesBefore, `${crawlerKey}.routesBefore`, errors);
  const after = readRouteSnapshot(evidence.routesAfter, `${crawlerKey}.routesAfter`, errors);
  const unknownBefore = new Set(uniqueStrings(
    evidence.unknownOwnerRoutesBefore,
    `${crawlerKey}.unknownOwnerRoutesBefore`,
    errors,
    { route: true },
  ));
  const unknownAfter = new Set(uniqueStrings(
    evidence.unknownOwnerRoutesAfter,
    `${crawlerKey}.unknownOwnerRoutesAfter`,
    errors,
    { route: true },
  ));
  const beforeRoutes = new Set([...before.keys(), ...unknownBefore]);
  const afterRoutes = new Set([...after.keys(), ...unknownAfter]);
  const restoredRoutes = sortedDifference(afterRoutes, beforeRoutes);
  const lost = sortedDifference(beforeRoutes, afterRoutes);
  const ownerChanged = [...before.keys()]
    .filter((route) => after.has(route)
      && !unknownBefore.has(route)
      && !unknownAfter.has(route)
      && !sameStrings(before.get(route), after.get(route)))
    .sort();
  const collisionsBefore = [...before.entries()]
    .filter(([, owners]) => owners.size > 1).map(([route]) => route).sort();
  const collisionsAfter = [...after.entries()]
    .filter(([, owners]) => owners.size > 1).map(([route]) => route).sort();
  const introducedCollisions = sortedDifference(new Set(collisionsAfter), new Set(collisionsBefore));
  const expectedComplete = unknownBefore.size === 0 && unknownAfter.size === 0;

  const assertedFields = {
    restoredRoutes,
    lost,
    ownerChanged,
    collisionsBefore,
    collisionsAfter,
    introducedCollisions,
  };
  for (const [field, derived] of Object.entries(assertedFields)) {
    const asserted = uniqueStrings(evidence[field], `${crawlerKey}.${field}`, errors, { route: true });
    if (!sameStrings(new Set(asserted), new Set(derived))) {
      errors.push(`${crawlerKey}.${field} does not match the route snapshots`);
    }
  }
  if (evidence.complete !== expectedComplete || report.complete !== expectedComplete) {
    errors.push(`${crawlerKey} completeness marker does not match its owner evidence`);
  }
  if (!Number.isSafeInteger(report.peakRssBytes) || report.peakRssBytes <= 0) {
    errors.push(`${crawlerKey}.peakRssBytes must be a positive safe integer`);
  }
  if (!Number.isFinite(report.elapsedMs) || report.elapsedMs < 0) {
    errors.push(`${crawlerKey}.elapsedMs must be a non-negative number`);
  }

  return {
    errors,
    metrics: {
      restoredRoutes,
      lost,
      ownerChanged,
      collisionsBefore,
      collisionsAfter,
      introducedCollisions,
      unknownOwnerRoutesBefore: [...unknownBefore].sort(),
      unknownOwnerRoutesAfter: [...unknownAfter].sort(),
      peakRssBytes: report.peakRssBytes,
      elapsedMs: report.elapsedMs,
    },
  };
}

export function summarizeBackfillDryRun({
  expectedKeys,
  reports,
  runComplete = true,
  inputErrors = [],
} = {}) {
  const errors = Array.isArray(inputErrors) ? [...inputErrors] : ['inputErrors must be an array'];
  const expected = uniqueStrings(expectedKeys, 'expectedKeys', errors);
  const expectedSet = new Set(expected);
  if (expectedSet.size !== expected.length) errors.push('expectedKeys contains duplicates');
  if (expected.length === 0) errors.push('expected workset is empty');

  if (!Array.isArray(reports)) errors.push('reports must be an array');
  const reportByKey = new Map();
  for (const report of Array.isArray(reports) ? reports : []) {
    const key = report && typeof report.crawlerKey === 'string' ? report.crawlerKey : '';
    if (!key) {
      errors.push('a per-crawler report has no crawlerKey');
      continue;
    }
    if (reportByKey.has(key)) {
      errors.push(`duplicate report for crawler ${key}`);
      continue;
    }
    reportByKey.set(key, report);
  }

  const missing = [...expectedSet].filter((key) => !reportByKey.has(key)).sort();
  const unexpected = [...reportByKey.keys()].filter((key) => !expectedSet.has(key)).sort();
  const perCrawler = [];
  const restoredRoutes = [];
  const lostRoutes = [];
  const ownerChangedRoutes = [];
  const unknownOwnerRoutes = [];
  let collisionsBefore = 0;
  let collisionsAfter = 0;
  let introducedCollisionCount = 0;
  let peakRssBytes = 0;

  for (const crawlerKey of expected) {
    const report = reportByKey.get(crawlerKey);
    if (!report) continue;
    if (report.schemaVersion !== 1 || report.crawlerKey !== crawlerKey) {
      errors.push(`${crawlerKey} has an unsupported schema or mismatched crawler key`);
    }
    const { errors: reportErrors, metrics } = validateRouteEvidence(report, crawlerKey);
    errors.push(...reportErrors);
    if (!metrics) continue;
    restoredRoutes.push(...metrics.restoredRoutes.map((route) => ({ crawlerKey, route })));
    lostRoutes.push(...metrics.lost.map((route) => ({ crawlerKey, route })));
    ownerChangedRoutes.push(...metrics.ownerChanged.map((route) => ({ crawlerKey, route })));
    unknownOwnerRoutes.push(
      ...metrics.unknownOwnerRoutesBefore.map((route) => ({ crawlerKey, phase: 'before', route })),
      ...metrics.unknownOwnerRoutesAfter.map((route) => ({ crawlerKey, phase: 'after', route })),
    );
    collisionsBefore += metrics.collisionsBefore.length;
    collisionsAfter += metrics.collisionsAfter.length;
    introducedCollisionCount += metrics.introducedCollisions.length;
    peakRssBytes = Math.max(peakRssBytes, metrics.peakRssBytes);
    perCrawler.push({
      crawlerKey,
      restored: metrics.restoredRoutes.length,
      collisionsBefore: metrics.collisionsBefore.length,
      collisionsAfter: metrics.collisionsAfter.length,
      introducedCollisions: metrics.introducedCollisions.length,
      lost: metrics.lost.length,
      ownerChanged: metrics.ownerChanged.length,
      peakRssBytes: metrics.peakRssBytes,
      elapsedMs: metrics.elapsedMs,
    });
  }

  if (missing.length > 0) errors.push(`missing crawler reports: ${missing.join(', ')}`);
  if (unexpected.length > 0) errors.push(`reports outside the expected workset: ${unexpected.join(', ')}`);
  if (runComplete !== true) errors.push('dry-run workset did not complete');
  if (lostRoutes.length > 0) errors.push(`${lostRoutes.length} served route(s) would be lost`);
  if (ownerChangedRoutes.length > 0) errors.push(`${ownerChangedRoutes.length} route owner(s) would change`);
  if (introducedCollisionCount > 0) errors.push(`${introducedCollisionCount} new route collision(s) would be introduced`);
  if (unknownOwnerRoutes.length > 0) errors.push(`${unknownOwnerRoutes.length} route(s) have no stable owner evidence`);

  return {
    schemaVersion: 1,
    complete: errors.length === 0,
    runComplete: runComplete === true,
    expected: expected,
    processed: [...reportByKey.keys()].sort(),
    missing,
    unexpected,
    restored: restoredRoutes.length,
    restoredRoutes,
    collisions: {
      before: collisionsBefore,
      after: collisionsAfter,
      introduced: introducedCollisionCount,
    },
    lost: lostRoutes.length,
    lostRoutes,
    ownerChanged: ownerChangedRoutes.length,
    ownerChangedRoutes,
    unknownOwnerRoutes,
    peakRssBytes,
    perCrawler,
    errors,
  };
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!['--expected-file', '--reports-dir', '--output', '--run-complete'].includes(key)) {
      throw new Error(`Unknown argument: ${key}`);
    }
    if (options[key]) throw new Error(`Duplicate argument: ${key}`);
    options[key] = argv[index + 1];
    index += 1;
    if (!options[key] || options[key].startsWith('--')) throw new Error(`Missing value for ${key}`);
  }
  for (const key of ['--expected-file', '--reports-dir', '--output', '--run-complete']) {
    if (!options[key]) throw new Error(`Required argument missing: ${key}`);
  }
  if (!['true', 'false'].includes(options['--run-complete'])) {
    throw new Error('--run-complete must be true or false');
  }
  return options;
}

function readJson(filePath, errors, label) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    errors.push(`${label} could not be read: ${error.message}`);
    return null;
  }
}

function main(argv) {
  const options = parseArgs(argv);
  const inputErrors = [];
  let expectedKeys = [];
  try {
    expectedKeys = fs.readFileSync(options['--expected-file'], 'utf8')
      .split(/\r?\n/u).map((key) => key.trim()).filter(Boolean);
  } catch (error) {
    inputErrors.push(`expected workset could not be read: ${error.message}`);
  }

  const reports = [];
  try {
    const reportFiles = fs.readdirSync(options['--reports-dir'])
      .filter((name) => name.endsWith('.json')).sort();
    for (const name of reportFiles) {
      const report = readJson(path.join(options['--reports-dir'], name), inputErrors, name);
      if (report) reports.push(report);
    }
  } catch (error) {
    inputErrors.push(`per-crawler report directory could not be read: ${error.message}`);
  }

  const summary = summarizeBackfillDryRun({
    expectedKeys,
    reports,
    runComplete: options['--run-complete'] === 'true',
    inputErrors,
  });
  const outputPath = path.resolve(options['--output']);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const temporaryPath = `${outputPath}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(summary, null, 2)}\n`);
  fs.renameSync(temporaryPath, outputPath);

  console.log(
    `[summarize-backfill-dry-run] complete=${summary.complete} `
    + `expected=${summary.expected.length} processed=${summary.processed.length} `
    + `missing=${summary.missing.length} restored=${summary.restored} `
    + `collisions=${summary.collisions.after} lost=${summary.lost} `
    + `ownerChanged=${summary.ownerChanged} peakRssBytes=${summary.peakRssBytes}`,
  );
  if (!summary.complete) {
    for (const error of summary.errors.slice(0, 30)) console.error(`  - ${error}`);
    if (summary.errors.length > 30) console.error(`  … ${summary.errors.length - 30} more`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`[summarize-backfill-dry-run] ${error.message}`);
    process.exitCode = 2;
  }
}
