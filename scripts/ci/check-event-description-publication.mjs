#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  EVENT_DESCRIPTION_PROMPT_VERSION,
  isValidRewriteCacheEntry,
  isValidSourceDescriptionHash,
  loadEventDescriptionRewriteCache,
  publishedDescriptionsMatchRewriteCacheEntry,
  rewriteCacheKey,
} from '../lib/event-description-policy.mjs';
import {
  isValidRejectionMemoryEntry,
  REJECTION_MEMORY_SCHEMA_VERSION,
} from '../lib/event-description-throughput.mjs';
import { loadEventsDataset } from '../lib/events-utils.mjs';
import { applyEditorialOverride, loadEditorialOverrides } from '../lib/event-editorial-overrides.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const DATASET_PATHS = [
  path.join(ROOT, 'data', 'events.json'),
  path.join(ROOT, 'public', 'data', 'events.json'),
];
const CACHE_PATH = path.join(ROOT, 'data', 'events-description-rewrites.json');
const EDITORIAL_OVERRIDES_PATH = path.join(ROOT, 'data', 'event-editorial-overrides.json');
const TRANSLATION_CACHE_PATH = path.join(ROOT, 'data', 'events-translation-cache.json');
const RAW_FIELDS = ['description', 'descriptionByLocale', 'sourceDescription', 'sourceDescriptionByLocale'];
const RAW_SOURCE_FIELDS = ['sourceDescription', 'sourceDescriptionByLocale'];

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function hasRawDescription(event) {
  return RAW_FIELDS.some((field) => Object.prototype.hasOwnProperty.call(event || {}, field));
}

function fail(code, details = {}) {
  return { code, ...details };
}

function checkSliceFiles() {
  const errors = [];
  const dir = path.join(ROOT, 'data', 'events', 'by-source');
  if (!existsSync(dir)) return errors;
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.json')).sort()) {
    const parsed = readJson(path.join(dir, file));
    for (const event of parsed.events || []) {
      if (hasRawDescription(event)) errors.push(fail('raw-description-in-source-slice', { file, id: event.id }));
      if (event.sourceDescriptionHash !== undefined && !isValidSourceDescriptionHash(event.sourceDescriptionHash)) {
        errors.push(fail('invalid-source-description-hash-in-source-slice', { file, id: event.id }));
      }
      if (event.descriptionRewriteValidated !== undefined) {
        errors.push(fail('rewrite-marker-in-source-slice', { file, id: event.id }));
      }
      if (event.descriptionNamesVerified !== undefined) {
        errors.push(fail('name-verification-marker-in-source-slice', { file, id: event.id }));
      }
    }
  }
  return errors;
}

function validateCachedEntryMemo(validByKey, entry, key, id, hash) {
  if (key && validByKey.has(key)) {
    const cached = validByKey.get(key);
    if (cached && entry?.id === id && entry?.sourceDescriptionHash === hash) return cached.valid;
  }
  const valid = isValidRewriteCacheEntry(entry, { id, sourceHash: hash });
  if (key && entry?.id === id && entry?.sourceDescriptionHash === hash) {
    validByKey.set(key, { valid });
  }
  return valid;
}

function checkDatasets(cache, validByKey) {
  const errors = [];
  // The build re-applies the reviewed corrections to the stored dataset, so the
  // gate reads the same record: a correction merged between two assemblies must
  // not fail every pull request until the next crawl.
  const overrides = loadEditorialOverrides(EDITORIAL_OVERRIDES_PATH);
  for (const filePath of DATASET_PATHS) {
    if (!existsSync(filePath)) continue;
    const dataset = filePath === DATASET_PATHS[0] ? loadEventsDataset(filePath) : readJson(filePath);
    for (const storedEvent of dataset.events || []) {
      const event = applyEditorialOverride(storedEvent, overrides);
      if (event.sourceDescription || event.sourceDescriptionByLocale) {
        errors.push(fail('raw-source-description-in-dataset', { file: path.relative(ROOT, filePath), id: event.id }));
      }
      if (event.sourceDescriptionHash !== undefined && !isValidSourceDescriptionHash(event.sourceDescriptionHash)) {
        errors.push(fail('invalid-source-description-hash-in-dataset', { file: path.relative(ROOT, filePath), id: event.id }));
      }
      if (event.description && event.descriptionRewriteValidated !== true) {
        errors.push(fail('description-without-rewrite-marker', { file: path.relative(ROOT, filePath), id: event.id }));
      }
      if (!event.description && event.descriptionRewriteValidated !== undefined) {
        errors.push(fail('rewrite-marker-without-description', { file: path.relative(ROOT, filePath), id: event.id }));
      }
      if (event.descriptionNamesVerified !== undefined && event.descriptionNamesVerified !== true) {
        errors.push(fail('invalid-name-verification-marker', { file: path.relative(ROOT, filePath), id: event.id }));
      }
      if (!event.description && event.descriptionNamesVerified !== undefined) {
        errors.push(fail('name-verification-marker-without-description', { file: path.relative(ROOT, filePath), id: event.id }));
      }
      if (event.descriptionNamesVerified === true && event.descriptionRewriteValidated !== true) {
        errors.push(fail('name-verification-marker-without-rewrite-marker', { file: path.relative(ROOT, filePath), id: event.id }));
      }
      if (event.descriptionByLocale && !event.description) {
        errors.push(fail('locale-description-without-default', { file: path.relative(ROOT, filePath), id: event.id }));
      }
      if (event.description) {
        const hash = event.sourceDescriptionHash;
        const key = isValidSourceDescriptionHash(hash) ? rewriteCacheKey(event.id, hash) : '';
        const entry = key ? cache.entries?.[key] : undefined;
        const validEntry = key && validateCachedEntryMemo(validByKey, entry, key, event.id, hash);
        if (!validEntry) {
          errors.push(fail('description-without-valid-rewrite-cache', { file: path.relative(ROOT, filePath), id: event.id }));
        } else if (event.descriptionNamesVerified === true && entry?.promptVersion !== EVENT_DESCRIPTION_PROMPT_VERSION) {
          errors.push(fail('name-verification-marker-with-legacy-prompt', { file: path.relative(ROOT, filePath), id: event.id }));
        } else if (event.descriptionNamesVerified === true && !publishedDescriptionsMatchRewriteCacheEntry(event, entry)) {
          errors.push(fail('name-verification-marker-cache-bundle-mismatch', { file: path.relative(ROOT, filePath), id: event.id }));
        }
      }
    }
  }
  return errors;
}

function checkRewriteCache(cache, validByKey) {
  const errors = [];
  for (const [key, entry] of Object.entries(cache.entries || {})) {
    if (Object.keys(entry || {}).some((field) => RAW_SOURCE_FIELDS.includes(field))) {
      errors.push(fail('raw-source-field-in-rewrite-cache', { key }));
    }
    if (entry?.descriptionNamesVerified !== undefined) {
      errors.push(fail('name-verification-marker-in-rewrite-cache', { key }));
    }
    if (key !== rewriteCacheKey(entry?.id, entry?.sourceDescriptionHash)) {
      errors.push(fail('rewrite-cache-key-mismatch', { key }));
    }
    if (!validateCachedEntryMemo(validByKey, entry, key, entry?.id, entry?.sourceDescriptionHash)) {
      errors.push(fail('invalid-rewrite-cache-entry', { key }));
    }
  }
  return errors;
}

function checkRejectionMemory(cache) {
  const errors = [];
  const rejectionCount = Object.keys(cache.rejections || {}).length;
  if (rejectionCount > 0 && cache.rejectionMemorySchemaVersion !== REJECTION_MEMORY_SCHEMA_VERSION) {
    errors.push(fail('missing-rejection-memory-schema', { version: cache.rejectionMemorySchemaVersion }));
  } else if (cache.rejectionMemorySchemaVersion !== undefined && cache.rejectionMemorySchemaVersion !== REJECTION_MEMORY_SCHEMA_VERSION) {
    errors.push(fail('unsupported-rejection-memory-schema', { version: cache.rejectionMemorySchemaVersion }));
  }
  const allowedFields = new Set(['id', 'sourceDescriptionHash', 'code', 'rejectedRuns', 'lastAttemptAt', 'policyVersion', 'promptVersion']);
  for (const [key, entry] of Object.entries(cache.rejections || {})) {
    if (Object.keys(entry || {}).some((field) => !allowedFields.has(field))) {
      errors.push(fail('unexpected-rejection-memory-field', { key }));
    }
    if (Object.keys(entry || {}).some((field) => RAW_SOURCE_FIELDS.includes(field))) {
      errors.push(fail('raw-source-field-in-rejection-memory', { key }));
    }
    if (key !== rewriteCacheKey(entry?.id, entry?.sourceDescriptionHash)) {
      errors.push(fail('rejection-memory-key-mismatch', { key }));
    }
    if (!isValidRejectionMemoryEntry(entry, { id: entry?.id, sourceHash: entry?.sourceDescriptionHash })) {
      errors.push(fail('invalid-rejection-memory-entry', { key }));
    }
  }
  return errors;
}

function main() {
  const cache = loadEventDescriptionRewriteCache(CACHE_PATH);
  const validByKey = new Map();
  const errors = [
    ...checkSliceFiles(),
    ...checkRewriteCache(cache, validByKey),
    ...checkDatasets(cache, validByKey),
    ...checkRejectionMemory(cache),
  ];
  if (existsSync(TRANSLATION_CACHE_PATH)) {
    const translationCache = readJson(TRANSLATION_CACHE_PATH);
    for (const key of Object.keys(translationCache || {})) {
      if (key.startsWith('description::')) errors.push(fail('description-translation-cache-entry', { key }));
    }
  }
  if (errors.length) {
    console.error(JSON.stringify({ ok: false, errors: errors.slice(0, 50), errorCount: errors.length }));
    process.exitCode = 1;
    return;
  }
  const dataset = existsSync(DATASET_PATHS[0]) ? loadEventsDataset(DATASET_PATHS[0]) : { events: [] };
  const rewritten = (dataset.events || []).filter((event) => event.description).length;
  console.log(JSON.stringify({ ok: true, datasets: DATASET_PATHS.filter(existsSync).length, events: (dataset.events || []).length, rewritten, cacheEntries: Object.keys(cache.entries || {}).length, rejectionMemoryEntries: Object.keys(cache.rejections || {}).length }));
}

main();
