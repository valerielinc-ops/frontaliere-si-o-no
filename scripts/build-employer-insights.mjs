#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * Build the employer-insights snapshot from a complete, documentable
 * analytics period.
 *
 * The calculation deliberately starts from the union of events. A pageview
 * is one signal among many, not the admission criterion for an ad. Identity
 * is resolved only through explicit job/company aliases; an unresolved event
 * remains in the residual ledger instead of silently disappearing.
 *
 * Usage:
 *   node scripts/build-employer-insights.mjs --source posthog --days 30
 *   node scripts/build-employer-insights.mjs --source ga4
 *   node scripts/build-employer-insights.mjs --source posthog --company <companyKey>
 *   node scripts/build-employer-insights.mjs --source posthog --apply
 *   node scripts/build-employer-insights.mjs --source ga4 --d18-json-out /tmp/d18.json
 *   node scripts/build-employer-insights.mjs --source ga4 --replay <snapshot.json> --d18-json-out /tmp/d18.json
 */

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonFile } from './lib/read-large-json.mjs';
import { getFirestoreDb } from './lib/firestore-admin.mjs';
import { writeEmployerInsightsDocuments } from './lib/employer-insights-firestore.mjs';
import { assertEmployerInsightsSource } from './lib/employer-insights-contract.mjs';
import { excludeHeldFromPublication } from './lib/translation-publication-hold.mjs';
import {
  GA4_READONLY_SCOPE,
  getServiceAccountToken,
  runGa4Report,
} from './lib/ga4-service-account.mjs';
import {
  ANALYTICS_PROCESSING_LAG_DAYS,
  settledEndDate,
} from './lib/analytics-settled-window.mjs';
import { GA4_REPORT_TIMEZONE } from './lib/ga4-report-timezone.mjs';
import { createCantonResolvers } from '../build-plugins/shared/cantonResolvers.mjs';
import { JOB_BOARD_SECTION_PREFIX_SOURCE } from './lib/jobBoardSections.mjs';
import {
  baseCompanySlug,
  canonicalCompanyProfileSlug,
  rawCompanySlug,
} from '../build-plugins/shared/companyProfileSlug.mjs';
import { isJobBoardPartTimeLandingPath } from '../build-plugins/shared/jobPartTimeLandingSlugs.mjs';
import { isJobBoardSectorHubPath } from '../build-plugins/shared/jobSectorSlugs.mjs';
import {
  D18_J0,
  D18_LIMIT_STATE,
  D18_METRICS,
  D18_METRIC_VERSION,
  D18_POSTHOG_CAVEAT,
  D18_SCHEMA_VERSION,
  D18_TIMEZONE,
  buildCompositeMetric,
  buildCoverageMatrix,
  buildD18SourceRegimes,
  buildD18RunEvidence,
  deriveD18Windows,
  isWithinD18Window,
  localDayKey,
  listD18Days,
  metricFromObservation,
  metricValue,
  normalizeD18Window,
  sha256 as d18Sha256,
  stableJson as d18StableJson,
  validateD18Payload,
} from './lib/employer-insights-cumulative-contract.mjs';

export const INSIGHTS_SCHEMA_VERSION = 2;
export const DELIVERY_UNAVAILABLE = 'non disponibile';
export const EVENT_QUERY_PAGE_SIZE = 10_000;
export const GA4_EVENT_QUERY_PAGE_SIZE = 100_000;
export const D18_ARTIFACT_MAX_ADS_PER_COMPANY = 5;
const DAY_MS = 86_400_000;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function resolveBuildSha() {
  const configured = process.env.GITHUB_SHA || process.env.BUILD_SHA || process.env.SITE_BUILD_SHA;
  if (configured) return configured;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() || null;
  } catch {
    return null;
  }
}

const BUILD_SHA = resolveBuildSha();
const cantonSlugFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'canton-url-slugs.json'), 'utf8'));
const municipalitiesFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'canton-municipalities.json'), 'utf8'));
const { resolveCantonSection, resolveJobCanton } = createCantonResolvers({ cantonSlugFile, municipalitiesFile });

const JOB_BOARD_SECTION_RX = new RegExp(`^(?:${JOB_BOARD_SECTION_PREFIX_SOURCE})-[a-z][a-z-]*$`);
const HISTORICAL_JOB_SECTION_RX = /^(?:lavoro|find-jobs?|job-search|jobs?|offerte(?:-di)?-lavoro|offres-(?:d-)?emploi|emplois|recherche-emploi|stellen(?:angebot|angebote)|arbeits(?:stellen|angebote)|jobsuche)(?:-[a-z-]+)?$/;
const COMPANY_HUB_SEGMENTS = new Set([
  'azienda', 'aziende', 'company', 'companies', 'unternehmen', 'entreprise', 'entreprises',
]);
const COMPANY_HUB_PREFIXES = [
  'azienda-', 'aziende-', 'company-', 'companies-', 'unternehmen-', 'entreprise-', 'entreprises-',
];
const APPLY_CONTENT_TYPES = new Set([
  'job_board_apply',
  'job_board_apply_header_logo',
  'job_board_apply_header_title',
]);

const argv = process.argv.slice(2);
const arg = (flag, fallback = undefined) => {
  const index = argv.indexOf(flag);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
};

const numberOr = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const positiveNumberOr = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

function normalizeText(value) {
  return String(value ?? '').trim();
}

function normalizeAlias(value) {
  const raw = normalizeText(value);
  if (!raw) return '';
  let decoded = raw;
  try { decoded = decodeURIComponent(raw); } catch { /* keep the source value */ }
  return decoded
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function aliasesFor(value) {
  const alias = normalizeAlias(value);
  return new Set([alias].filter(Boolean));
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
}

// The identity catalog contains the complete retained job corpus. Hash its
// canonical representation incrementally so a growing corpus cannot exceed
// V8's maximum string length while calculating the catalog fingerprint.
function sha256StableJson(value) {
  const hash = crypto.createHash('sha256');
  const append = (current, inArray = false) => {
    if (current === undefined) {
      if (!inArray) hash.update('undefined');
      return;
    }
    if (current === null || typeof current !== 'object') {
      hash.update(JSON.stringify(current));
      return;
    }
    if (Array.isArray(current)) {
      hash.update('[');
      for (let index = 0; index < current.length; index += 1) {
        if (index > 0) hash.update(',');
        append(current[index], true);
      }
      hash.update(']');
      return;
    }
    hash.update('{');
    for (const [index, key] of Object.keys(current).sort().entries()) {
      if (index > 0) hash.update(',');
      hash.update(JSON.stringify(key));
      hash.update(':');
      append(current[key]);
    }
    hash.update('}');
  };
  append(value);
  return hash.digest('hex');
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function toIso(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === 'object') {
    try {
      if (typeof value.toDate === 'function') return toIso(value.toDate());
      if (typeof value.toMillis === 'function') return toIso(new Date(value.toMillis()));
      if (typeof value._seconds === 'number') return toIso(new Date(value._seconds * 1000 + numberOr(value._nanoseconds, 0) / 1e6));
      if (typeof value.seconds === 'number') return toIso(new Date(value.seconds * 1000 + numberOr(value.nanoseconds, 0) / 1e6));
    } catch {
      return null;
    }
  }
  try {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  } catch {
    return null;
  }
}

function inWindow(timestamp, window) {
  const iso = toIso(timestamp);
  if (!iso) return false;
  try {
    const from = Date.parse(window?.from);
    const to = Date.parse(window?.to);
    const time = Date.parse(iso);
    return Number.isFinite(from) && Number.isFinite(to)
      && Number.isFinite(time) && time >= from && time < to;
  } catch {
    return false;
  }
}

function weekStart(timestamp) {
  const iso = toIso(timestamp);
  if (!iso) return null;
  const date = new Date(iso);
  const day = date.getUTCDay();
  date.setUTCDate(date.getUTCDate() - ((day + 6) % 7));
  date.setUTCHours(0, 0, 0, 0);
  return date.toISOString().slice(0, 10);
}

function normalizeWeek(value) {
  return normalizeText(value).replace('T', ' ').slice(0, 10);
}

function unwrapList(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && Array.isArray(raw.jobs)) return raw.jobs;
  if (raw && Array.isArray(raw.items)) return raw.items;
  return [];
}

function* iterateJsonJobs() {
  const monolith = ['data/jobs.json', 'public/data/jobs.json']
    .map((relative) => path.join(ROOT, relative))
    .find((candidate) => fs.existsSync(candidate));
  if (monolith) {
    yield* unwrapList(readJsonFile(monolith));
    return;
  }

  const directories = [
    path.join(ROOT, 'data', 'jobs', 'by-crawler'),
    path.join(ROOT, 'data', 'jobs', 'expired', 'by-crawler'),
  ];
  let count = 0;
  for (const directory of directories) {
    if (!fs.existsSync(directory)) continue;
    for (const file of fs.readdirSync(directory).filter((name) => name.endsWith('.json')).sort()) {
      // Agency jobs held out of publication for translation live in the
      // slices but never in the assembled dataset this fallback stands in for.
      try {
        const jobs = excludeHeldFromPublication(unwrapList(JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'))));
        count += jobs.length;
        yield* jobs;
      } catch { /* one broken slice is residual input */ }
    }
  }
  if (!count) throw new Error('job dataset not found');
}

export function loadJsonJobs() {
  return [...iterateJsonJobs()];
}

export function loadCompanyRegistry() {
  const file = path.join(ROOT, 'data', 'crawler-companies-auto.json');
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(raw) ? raw : Array.isArray(raw?.companies) ? raw.companies : Object.values(raw || {});
  } catch { return []; }
}

// Keep only the fields used for identity resolution and the emitted reports.
// Copy only fields present in the input so a sparse newer record does not
// erase information carried by an older record for the same stable job ID.
const INSIGHTS_JOB_FIELDS = [
  'companyKey', 'company', 'companySlug', 'companySlugs', 'previousCompanySlugs',
  'previousCompanySlugsByLocale', 'slug', 'slugByLocale', 'previousSlugs',
  'previousSlugsByLocale', 'title', 'titleByLocale', 'canton', 'location',
  'status', 'statusAtEvent', 'currentStatus', 'statusHistory',
];

function mergeJobs(jobs) {
  const byId = new Map();
  for (const raw of jobs || []) {
    if (!raw || typeof raw !== 'object') continue;
    const canonicalSlug = normalizeText(raw.slug) || normalizeText(raw.slugByLocale?.it);
    const id = normalizeText(raw.id || raw.jobId || raw.providerId) || `${normalizeAlias(raw.companyKey || raw.company)}:${normalizeAlias(canonicalSlug)}`;
    if (!id || id.endsWith(':')) continue;
    const job = { id };
    for (const key of INSIGHTS_JOB_FIELDS) {
      if (Object.hasOwn(raw, key)) job[key] = raw[key];
    }
    const previous = byId.get(id);
    if (!previous) {
      byId.set(id, job);
      continue;
    }
    // Read-side union of two in-memory copies of the same job: built as a
    // fresh object so no persisted job's slug fields are mutated (#5157 guard).
    byId.set(id, {
      ...previous,
      ...job,
      previousSlugs: [...new Set([...(previous.previousSlugs || []), ...(raw.previousSlugs || [])])],
      slugByLocale: { ...(previous.slugByLocale || {}), ...(raw.slugByLocale || {}) },
      previousSlugsByLocale: { ...(previous.previousSlugsByLocale || {}), ...(raw.previousSlugsByLocale || {}) },
    });
  }
  return byId.values();
}

function jobAliases(job) {
  const values = [job.slug, ...Object.values(job.slugByLocale || {})];
  if (Array.isArray(job.previousSlugs)) values.push(...job.previousSlugs);
  for (const aliases of Object.values(job.previousSlugsByLocale || {})) {
    if (Array.isArray(aliases)) values.push(...aliases);
  }
  return new Set(values.flatMap((value) => [...aliasesFor(value)]));
}

function companyAliases(companyKey, companyName, extras = []) {
  const values = [companyKey, companyName, ...extras];
  if (companyName) {
    values.push(baseCompanySlug(companyName, companyKey));
    values.push(rawCompanySlug(companyName));
    values.push(canonicalCompanyProfileSlug(companyName, companyKey));
  }
  return new Set(values.flatMap((value) => [...aliasesFor(value)]));
}

function addToSetMap(map, alias, value) {
  if (!alias) return;
  if (!map.has(alias)) map.set(alias, new Set());
  map.get(alias).add(value);
}

function collisionStats(map) {
  const values = [...map.values()];
  const colliding = values.filter((set) => set.size > 1);
  return {
    aliases: values.length,
    collidingAliases: colliding.length,
    collisionBindings: colliding.reduce((sum, set) => sum + set.size, 0),
  };
}

/**
 * Build the explicit identity catalog used by event and application
 * attribution. The collision counts are retained for the payload: they are
 * a measurement of ambiguity in the readable catalog, not an unreported
 * fallback.
 */
export function buildIdentityCatalog(inputJobs = [], inputCompanies = []) {
  const jobs = mergeJobs(inputJobs?.jobs || inputJobs);
  const companies = Array.isArray(inputCompanies) ? inputCompanies : unwrapList(inputCompanies);
  const jobsById = new Map();
  const jobAliasToIds = new Map();
  const companyNameByKey = new Map();
  const companyAliasToKeys = new Map();

  for (const company of companies) {
    if (!company || typeof company !== 'object') continue;
    const key = normalizeAlias(company.key || company.companyKey || company.name);
    if (!key) continue;
    const name = normalizeText(company.name) || key;
    if (!companyNameByKey.has(key)) companyNameByKey.set(key, name);
    const extras = [
      ...(Array.isArray(company.previousSlugs) ? company.previousSlugs : []),
      ...(Array.isArray(company.aliases) ? company.aliases : []),
      ...Object.values(company.previousSlugsByLocale || {}).flatMap((values) => Array.isArray(values) ? values : []),
    ];
    for (const alias of companyAliases(key, name, extras)) addToSetMap(companyAliasToKeys, alias, key);
  }

  for (const sourceJob of jobs) {
    const jobId = sourceJob.id;
    const companyKey = normalizeAlias(sourceJob.companyKey || sourceJob.company);
    if (!jobId || !companyKey) continue;
    const job = {
      ...sourceJob,
      id: jobId,
      companyKey,
      company: normalizeText(sourceJob.company) || companyNameByKey.get(companyKey) || companyKey,
      slug: normalizeText(sourceJob.slug) || normalizeText(sourceJob.slugByLocale?.it),
    };
    jobsById.set(jobId, job);
    if (!companyNameByKey.has(companyKey)) companyNameByKey.set(companyKey, job.company);
    const companyExtras = [
      sourceJob.companySlug,
      ...(Array.isArray(sourceJob.companySlugs) ? sourceJob.companySlugs : []),
      ...(Array.isArray(sourceJob.previousCompanySlugs) ? sourceJob.previousCompanySlugs : []),
      ...Object.values(sourceJob.previousCompanySlugsByLocale || {}).flatMap((values) => Array.isArray(values) ? values : []),
    ];
    for (const alias of companyAliases(companyKey, job.company, companyExtras)) addToSetMap(companyAliasToKeys, alias, companyKey);
    for (const alias of jobAliases(job)) addToSetMap(jobAliasToIds, alias, jobId);
  }

  const identityRows = [...jobsById.values()].map((job) => ({
    id: job.id,
    companyKey: job.companyKey,
    aliases: [...jobAliases(job)].sort(),
  })).sort((a, b) => a.id.localeCompare(b.id));
  const jobCollisions = collisionStats(jobAliasToIds);
  const companyCollisions = collisionStats(companyAliasToKeys);

  return {
    jobsById,
    jobAliasToIds,
    companyAliasToKeys,
    companyNameByKey,
    collisions: {
      jobAliases: jobCollisions.collidingAliases,
      jobAliasBindings: jobCollisions.collisionBindings,
      companyAliases: companyCollisions.collidingAliases,
      companyAliasBindings: companyCollisions.collisionBindings,
    },
    identityCatalogSha: sha256StableJson(identityRows),
  };
}

/** Compatibility name for scripts that used the old loader during diagnosis. */
export function loadJobMaps() {
  return buildIdentityCatalog(iterateJsonJobs(), loadCompanyRegistry());
}

function field(row, name, index) {
  if (Array.isArray(row)) return row[index];
  if (row && Object.prototype.hasOwnProperty.call(row, name)) return row[name];
  if (row?.properties && Object.prototype.hasOwnProperty.call(row.properties, name)) return row.properties[name];
  return undefined;
}

function normalizeEventRow(source) {
  const eventName = normalizeText(field(source, 'event', 1) ?? field(source, 'eventName', 1));
  const properties = source?.properties || {};
  const read = (names, index) => {
    for (const name of names) {
      const value = field(source, name, index);
      if (value !== undefined && value !== null && value !== '') return value;
      if (properties[name] !== undefined && properties[name] !== null && properties[name] !== '') return properties[name];
    }
    return '';
  };
  const observedValue = field(source, 'observed', 10) ?? field(source, 'count', 10);
  const personsValue = field(source, 'persons', 11) ?? field(source, 'distinctPersons', 11) ?? field(source, 'visitors', 11);
  const sessionsValue = field(source, 'sessions', 12) ?? field(source, 'distinctSessions', 12);
  const viewsValue = field(source, 'views', 13);
  const clicksValue = field(source, 'clicks', 14);
  const visitorIds = read(['visitorIds', 'visitor_ids', 'identifiers'], undefined);
  const normalizedVisitorIds = Array.isArray(visitorIds)
    ? visitorIds.map(normalizeText).filter(Boolean)
    : [normalizeText(read(['visitorId', 'visitor_id', 'distinctId', 'distinct_id', 'personId', 'person_id'], undefined))].filter(Boolean);
  const sponsoredValue = read(['isSponsored', 'is_sponsored', 'sponsored'], undefined);
  return {
    emissionId: normalizeText(read(['emissionId', 'emission_id', 'actionId', 'action_id'], 15)),
    event: eventName,
    timestamp: toIso(read(['timestamp', 'occurredAt', 'createdAt'], Array.isArray(source) ? 16 : undefined)),
    week: normalizeWeek(read(['week', 'wk'], 2)),
    path: normalizeText(read(['path', '$pathname', 'pathname'], 3)),
    jobSlug: normalizeText(read(['jobSlug', 'job_slug', 'slug'], 4)),
    jobId: normalizeText(read(['jobId', 'job_id'], 5)),
    providerId: normalizeText(read(['providerId', 'provider_job_id'], 6)),
    employerKey: normalizeText(read(['employerKey', 'employer_key', 'companyKey', 'company_key'], 7)),
    itemId: normalizeText(read(['itemId', 'item_id'], 8)),
    contentType: normalizeText(read(['contentType', 'content_type'], 9)),
    companyName: normalizeText(read(['companyName', 'company_name', 'employerName', 'employer_name'], undefined)),
    title: normalizeText(read(['title', 'jobTitle', 'job_title'], undefined)),
    status: normalizeText(read(['status'], undefined)),
    views: viewsValue == null || viewsValue === '' ? null : Math.max(0, numberOr(viewsValue, 0)),
    clicks: clicksValue == null || clicksValue === '' ? null : Math.max(0, numberOr(clicksValue, 0)),
    observed: Math.max(0, numberOr(observedValue, 1)),
    persons: Math.max(0, numberOr(personsValue, 0)),
    sessions: Math.max(0, numberOr(sessionsValue, 0)),
    pageTemplate: normalizeText(read(['pageTemplate', 'page_template'], undefined)),
    locale: normalizeText(read(['locale', 'language'], undefined)).toLowerCase(),
    visitorIds: normalizedVisitorIds,
    isSponsored: typeof sponsoredValue === 'boolean'
      ? sponsoredValue
      : ['true', '1', 'yes'].includes(normalizeText(sponsoredValue).toLowerCase())
        ? true
        : ['false', '0', 'no'].includes(normalizeText(sponsoredValue).toLowerCase())
          ? false
          : null,
    statusAtEvent: normalizeText(read(['statusAtEvent', 'status_at_event', 'eventStatus'], undefined)),
    currentStatus: normalizeText(read(['currentStatus', 'current_status'], undefined)),
  };
}

function eventSignature(row) {
  return stableJson({
    event: row.event,
    timestamp: row.timestamp,
    week: row.week,
    path: row.path,
    jobSlug: row.jobSlug,
    jobId: row.jobId,
    providerId: row.providerId,
    employerKey: row.employerKey,
    itemId: row.itemId,
    contentType: row.contentType,
    emissionId: row.emissionId,
    observed: row.observed,
    persons: row.persons,
    sessions: row.sessions,
    views: row.views,
    clicks: row.clicks,
    pageTemplate: row.pageTemplate,
    locale: row.locale,
    visitorIds: row.visitorIds,
    isSponsored: row.isSponsored,
    statusAtEvent: row.statusAtEvent,
    currentStatus: row.currentStatus,
  });
}

function technicalDuplicateIdentityRank(row) {
  return [
    row.jobId ? 1 : 0,
    row.providerId ? 1 : 0,
    row.jobSlug ? 1 : 0,
    row.employerKey ? 1 : 0,
    row.event === 'job_apply' ? 1 : 0,
  ];
}

function compareTechnicalDuplicateRows(candidate, current) {
  const candidateRank = technicalDuplicateIdentityRank(candidate);
  const currentRank = technicalDuplicateIdentityRank(current);
  for (let index = 0; index < candidateRank.length; index += 1) {
    if (candidateRank[index] !== currentRank[index]) return candidateRank[index] - currentRank[index];
  }
  const candidateSignature = eventSignature(candidate);
  const currentSignature = eventSignature(current);
  return candidateSignature < currentSignature ? -1 : candidateSignature > currentSignature ? 1 : 0;
}

/**
 * Collapse only a technical duplicate proven by a stable emission id. Rows
 * without that id retain their full observed count and are marked as
 * unavailable for deduplication. Pagination uses the ordered grouped fields;
 * no provider identifier is an emission-id substitute.
 */
export function collapseTechnicalDuplicates(inputRows = []) {
  return collapseNormalizedTechnicalDuplicates(inputRows.map(normalizeEventRow));
}

function collapseNormalizedTechnicalDuplicates(rows) {
  const keptByKey = new Map();
  const kept = [];
  const removedRows = [];
  let rawObserved = 0;
  let observed = 0;
  let removed = 0;
  let dedupUnavailable = 0;
  for (const [sourceIndex, row] of rows.entries()) {
    const count = Math.max(0, numberOr(row.observed, 1));
    rawObserved += count;
    const dedupKey = row.emissionId ? `emission:${row.emissionId}` : '';
    if (!dedupKey) {
      dedupUnavailable += count;
      kept.push(row);
      observed += count;
      continue;
    }
    const retained = count > 0 ? 1 : 0;
    const candidate = { ...row, observed: retained };
    const existing = keptByKey.get(dedupKey);
    if (!existing) {
      const entry = { row: candidate, index: kept.length, sourceIndex, rows: [{ row, count, sourceIndex }], total: count };
      keptByKey.set(dedupKey, entry);
      kept.push(candidate);
      observed += retained;
      continue;
    }

    existing.rows.push({ row, count, sourceIndex });
    existing.total += count;
    if (compareTechnicalDuplicateRows(candidate, existing.row) > 0) {
      kept[existing.index] = candidate;
      observed += retained - existing.row.observed;
      existing.row = candidate;
      existing.sourceIndex = sourceIndex;
    }
  }
  for (const group of keptByKey.values()) {
    const removedAmount = Math.max(0, group.total - group.row.observed);
    removed += removedAmount;
    for (const item of group.rows) {
      const amount = item.sourceIndex === group.sourceIndex
        ? Math.max(0, item.count - group.row.observed)
        : item.count;
      if (amount > 0) removedRows.push({ ...item.row, observed: amount });
    }
  }
  return { rows: kept, rawObserved, observed, removed, removedRows, dedupUnavailable };
}

function pathSegments(pathname) {
  const raw = normalizeText(pathname).split('?')[0].split('#')[0];
  return raw.split('/').filter(Boolean).map((segment) => {
    try { return decodeURIComponent(segment).toLowerCase(); } catch { return segment.toLowerCase(); }
  });
}

function routeIdentity(pathname) {
  // Listing hubs share the detail path shape but cannot supply an employer
  // or job identity. A matching job slug must not attribute their pageviews.
  if (isJobBoardSectorHubPath(pathname) || isJobBoardPartTimeLandingPath(pathname)) {
    return { kind: 'listing' };
  }
  const segments = pathSegments(pathname);
  for (const segment of segments) {
    const prefix = COMPANY_HUB_PREFIXES.find((candidate) => segment.startsWith(candidate) && segment.length > candidate.length);
    if (prefix) return { kind: 'company', alias: segment.slice(prefix.length) };
  }
  for (let i = 0; i < segments.length - 1; i++) {
    if (COMPANY_HUB_SEGMENTS.has(segments[i])) return { kind: 'company', alias: segments[i + 1] };
  }
  const sectionIndex = segments.findIndex((segment) => JOB_BOARD_SECTION_RX.test(segment) || HISTORICAL_JOB_SECTION_RX.test(segment));
  if (sectionIndex >= 0 && segments[sectionIndex + 1]) return { kind: 'job', alias: segments[sectionIndex + 1] };
  return null;
}

function resolveUnique(map, value) {
  for (const alias of aliasesFor(value)) {
    const values = map.get(alias);
    if (!values) continue;
    if (values.size === 1) return { value: [...values][0], ambiguous: false };
    if (values.size > 1) return { value: null, ambiguous: true };
  }
  return null;
}

function resolveJobById(catalog, value) {
  const key = normalizeText(value);
  if (!key) return null;
  const job = catalog.jobsById.get(key);
  return job ? { job, ambiguous: false } : null;
}

function resolveJobAlias(catalog, alias, companyKey = null) {
  const result = resolveUnique(catalog.jobAliasToIds, alias);
  if (!result) return null;
  if (!result.ambiguous) return result;
  const candidates = [...(catalog.jobAliasToIds.get(normalizeAlias(alias)) || [])]
    .map((jobId) => catalog.jobsById.get(jobId))
    .filter((job) => job && (!companyKey || job.companyKey === companyKey));
  // Un annuncio ripubblicato lascia nel catalogo più edizioni con lo stesso
  // indirizzo. Se sono tutte della stessa azienda la pagina è una sola: vale la
  // prima, perché il catalogo elenca gli annunci attivi prima degli scaduti.
  if (candidates.length && candidates.every((job) => job.companyKey === candidates[0].companyKey)) {
    return { value: candidates[0].id, ambiguous: false };
  }
  return result;
}

function historicalEventIdentity(row, catalog, companyResult, route, companyKeyOverride = null) {
  if (companyResult?.ambiguous) return null;
  const explicitCompanyAlias = row.employerKey || (route?.kind === 'company' ? route.alias : '');
  const companyKey = companyResult?.value || companyKeyOverride || normalizeAlias(explicitCompanyAlias);
  if (!companyKey) return null;
  const jobId = normalizeText(row.jobId || row.providerId)
    || (row.jobSlug ? `historical:${companyKey}:${normalizeAlias(row.jobSlug)}` : null);
  if (!jobId) return { scope: 'company', companyKey, row, historicalOnly: true };
  const slug = normalizeText(row.jobSlug) || jobId;
  const companyName = row.companyName || catalog.companyNameByKey.get(companyKey) || companyKey;
  const historicalJob = {
    id: jobId,
    companyKey,
    company: companyName,
    title: row.title || slug,
    slug,
    slugByLocale: row.locale ? { [row.locale]: slug } : {},
    previousSlugs: [],
    statusAtEvent: row.statusAtEvent || row.status || 'unknown',
    currentStatus: 'non piu a catalogo',
    status: 'removed',
    historicalOnly: true,
  };
  return { scope: 'job', job: historicalJob, row, historicalOnly: true };
}

/** Resolve one event without a company-name substring fallback. */
export function resolveEventIdentity(sourceRow, catalog, { allowHistorical = false } = {}) {
  const row = normalizeEventRow(sourceRow);
  const route = routeIdentity(row.path);
  const jobIdResult = resolveJobById(catalog, row.jobId) || resolveJobById(catalog, row.providerId);
  if (jobIdResult) return { scope: 'job', job: jobIdResult.job, row };

  const explicitJobAliases = [...new Set([
    row.jobSlug,
    route?.kind === 'job' ? route.alias : '',
  ].map(normalizeAlias).filter(Boolean))];
  const explicitCompanyAlias = row.employerKey || (route?.kind === 'company' ? route.alias : '')
    || (row.itemId ? row.itemId.split('_')[0] : '');
  const companyResult = explicitCompanyAlias
    ? resolveUnique(catalog.companyAliasToKeys, explicitCompanyAlias)
    : null;
  const companyKey = companyResult?.value || null;
  if (explicitJobAliases.length) {
    const missingStableId = normalizeText(row.jobId || row.providerId);
    if (allowHistorical && missingStableId) {
      const aliasCompanies = new Set();
      let ambiguousAlias = Boolean(companyResult?.ambiguous);
      if (!companyResult && !explicitCompanyAlias) {
        for (const explicitJobAlias of explicitJobAliases) {
          const aliasResult = resolveJobAlias(catalog, explicitJobAlias);
          if (aliasResult?.ambiguous) {
            ambiguousAlias = true;
            break;
          }
          const aliasJob = aliasResult?.value ? catalog.jobsById.get(aliasResult.value) : null;
          if (aliasJob?.companyKey) aliasCompanies.add(aliasJob.companyKey);
        }
      }
      if (ambiguousAlias || aliasCompanies.size > 1) return { residual: 'ambiguous_job_alias', row };
      const historical = historicalEventIdentity(row, catalog, companyResult, route, aliasCompanies.size === 1 ? [...aliasCompanies][0] : null);
      if (historical) return historical;
    }
    let ambiguousJobAlias = false;
    for (const explicitJobAlias of explicitJobAliases) {
      const jobResult = resolveJobAlias(catalog, explicitJobAlias, companyKey);
      if (jobResult?.value) return { scope: 'job', job: catalog.jobsById.get(jobResult.value), row };
      if (jobResult?.ambiguous) ambiguousJobAlias = true;
    }
    if (ambiguousJobAlias) return { residual: 'ambiguous_job_alias', row };
    if (companyResult?.ambiguous) return { residual: 'ambiguous_company_alias', row };
    if (companyKey) {
      return allowHistorical
        ? historicalEventIdentity(row, catalog, companyResult, route) || { scope: 'company', companyKey, row, identityFallback: 'explicit_company_alias' }
        : { scope: 'company', companyKey, row, identityFallback: 'explicit_company_alias' };
    }
    return allowHistorical
      ? historicalEventIdentity(row, catalog, companyResult, route) || { residual: 'unknown_job_alias', row }
      : { residual: 'unknown_job_alias', row };
  }

  if (row.jobId || row.providerId) {
    if (companyResult?.ambiguous) return { residual: 'ambiguous_company_alias', row };
    if (companyKey) {
      return allowHistorical
        ? historicalEventIdentity(row, catalog, companyResult, route) || { scope: 'company', companyKey, row, identityFallback: 'explicit_company_alias' }
        : { scope: 'company', companyKey, row, identityFallback: 'explicit_company_alias' };
    }
    return allowHistorical
      ? historicalEventIdentity(row, catalog, companyResult, route) || { residual: 'unknown_job_id', row }
      : { residual: 'unknown_job_id', row };
  }

  if (explicitCompanyAlias) {
    if (companyResult?.ambiguous) return { residual: 'ambiguous_company_alias', row };
    if (companyKey) return { scope: 'company', companyKey, row };
    return allowHistorical
      ? historicalEventIdentity(row, catalog, companyResult, route) || { residual: 'unknown_company_alias', row }
      : { residual: 'unknown_company_alias', row };
  }

  return allowHistorical
    ? historicalEventIdentity(row, catalog, companyResult, route) || { residual: 'unidentified_event', row }
    : { residual: 'unidentified_event', row };
}

function isPageview(row) {
  return row.event === '$pageview' || row.event === 'pageview' || row.event === 'page_view';
}

function isApplyClick(row) {
  return row.event === 'job_apply' || (row.event === 'select_content' && APPLY_CONTENT_TYPES.has(row.contentType));
}

function ensureCompanyState(states, catalog, companyKey) {
  if (!states.has(companyKey)) {
    states.set(companyKey, {
      ads: new Map(),
      views: 0,
      visitors: 0,
      profileViews: 0,
      profileVisitors: 0,
      applyClicks: 0,
      applyClickUsers: 0,
      eventsObserved: 0,
      eventTypes: new Map(),
      trend: new Map(),
      applyClickTrend: new Map(),
      profileTrend: new Map(),
      companyPaths: new Set(),
    });
  }
  const state = states.get(companyKey);
  if (!state.companyName) state.companyName = catalog.companyNameByKey.get(companyKey) || companyKey;
  return state;
}

function companyEventCoverageStatus(state, coverage) {
  if (coverage.observed === 0) return 'zero_observed';
  if (coverage.residualTotal > 0) return state.eventsObserved > 0 ? 'coverage_partial' : 'unknown';
  return state.eventsObserved > 0 ? 'observed' : 'zero_observed';
}

function canonicalJobSlug(job) {
  return normalizeText(job.slug) || normalizeText(job.slugByLocale?.it) || [...jobAliases(job)][0] || job.id;
}

function jobPath(job) {
  const section = resolveCantonSection('it', resolveJobCanton(job));
  return `/${section}/${canonicalJobSlug(job)}/`;
}

function ensureAd(state, job) {
  if (!state.ads.has(job.id)) {
    state.ads.set(job.id, {
      jobId: job.id,
      slug: canonicalJobSlug(job),
      title: normalizeText(job.title) || normalizeText(job.titleByLocale?.it) || canonicalJobSlug(job),
      path: jobPath(job),
      views: 0,
      visitors: 0,
      applyClicks: 0,
      applyClickUsers: 0,
      eventsObserved: 0,
      eventTypes: new Map(),
      trend: new Map(),
    });
  }
  return state.ads.get(job.id);
}

function addMetric(map, key, amount) {
  if (!key) return;
  map.set(key, (map.get(key) || 0) + amount);
}

function residualLedger() {
  return Object.create(null);
}

function addResidual(residuals, reason, amount) {
  residuals[reason] = (residuals[reason] || 0) + amount;
}

function isJobPageview(row) {
  const route = routeIdentity(row.path);
  return route ? route.kind === 'job' : Boolean(row.jobSlug || row.jobId || row.providerId);
}

/** Aggregate the event union and return both metrics and the coverage ledger. */
export function aggregateEmployerEvents(inputRows = [], { catalog, window, source = 'posthog' } = {}) {
  catalog ||= buildIdentityCatalog();
  const effectiveWindow = window || { from: '1970-01-01T00:00:00.000Z', to: '9999-01-01T00:00:00.000Z' };
  const normalizedRows = inputRows.map(normalizeEventRow);
  const invalidTimestampRows = normalizedRows.filter((row) => !row.timestamp);
  const windowRows = normalizedRows
    .filter((row) => row.timestamp && inWindow(row.timestamp, effectiveWindow));
  const deduped = collapseNormalizedTechnicalDuplicates(windowRows);
  const invalidTimestampDeduped = collapseNormalizedTechnicalDuplicates(invalidTimestampRows);
  const states = new Map();
  const residuals = residualLedger();
  for (const sourceRow of invalidTimestampDeduped.rows) {
    addResidual(residuals, 'invalid_timestamp', Math.max(0, numberOr(sourceRow.observed, 1)));
  }
  let attributed = 0;
  let eventRowsAttributed = 0;

  for (const sourceRow of deduped.rows) {
    const count = Math.max(0, numberOr(sourceRow.observed, 1));
    const resolved = resolveEventIdentity(sourceRow, catalog);
    if (resolved.residual) {
      addResidual(residuals, resolved.residual, count);
      continue;
    }
    const job = resolved.job;
    const companyKey = job?.companyKey || resolved.companyKey;
    if (!companyKey) {
      addResidual(residuals, 'unidentified_event', count);
      continue;
    }
    attributed += count;
    eventRowsAttributed += 1;
    const state = ensureCompanyState(states, catalog, companyKey);
    state.eventsObserved += count;
    addMetric(state.eventTypes, sourceRow.event || 'unknown', count);
    if (sourceRow.path) state.companyPaths.add(sourceRow.path);
    const pageview = isPageview(sourceRow);
    const applyClick = isApplyClick(sourceRow);
    // Grouped provider rows retain raw metrics for evidence. Once an emission
    // identity proves that group is one event, its counters must use that same
    // retained event count when producing employer and ad totals.
    const limit = sourceRow.emissionId ? count : Number.POSITIVE_INFINITY;
    const views = pageview ? Math.min(sourceRow.views ?? count, limit) : 0;
    const visitors = pageview ? Math.min(numberOr(sourceRow.visitors || sourceRow.persons, 0), limit) : 0;
    const clicks = applyClick ? Math.min(sourceRow.clicks ?? count, limit) : 0;
    // GA4/PostHog expose users per grouped row, not a cross-window user union.
    // Keep the observed units for context, but never present them as named or
    // globally unique people.
    const applyClickUsers = applyClick ? Math.min(numberOr(sourceRow.persons, 0), limit) : 0;
    state.applyClicks += clicks;
    state.applyClickUsers += applyClickUsers;
    if (job) {
      state.views += views;
      state.visitors += visitors;
      const ad = ensureAd(state, job);
      ad.eventsObserved += count;
      addMetric(ad.eventTypes, sourceRow.event || 'unknown', count);
      ad.views += views;
      ad.visitors += visitors;
      ad.applyClicks += clicks;
      ad.applyClickUsers += applyClickUsers;
      const week = sourceRow.week || ((pageview || applyClick) ? weekStart(sourceRow.timestamp) : null);
      if (pageview && week) addMetric(ad.trend, week, views);
      if (applyClick && week) addMetric(state.applyClickTrend, week, clicks);
    } else if (pageview && isJobPageview(sourceRow)) {
      // L'annuncio non è più nel catalogo: la visita resta dell'azienda, ma come
      // visita a un annuncio. Contarla sul profilo gonfiava un segnale che il
      // rapporto dichiara separato dalle pagine degli annunci.
      state.views += views;
      state.visitors += visitors;
      const week = sourceRow.week || weekStart(sourceRow.timestamp);
      if (week) addMetric(state.trend, week, views);
    } else if (pageview) {
      state.profileViews += views;
      state.profileVisitors += visitors;
      const week = sourceRow.week || weekStart(sourceRow.timestamp);
      if (week) addMetric(state.profileTrend, week, views);
    }
  }

  const residualTotal = Object.values(residuals).reduce((sum, value) => sum + value, 0);
  const rawObserved = deduped.rawObserved + invalidTimestampDeduped.rawObserved;
  const observed = deduped.observed + invalidTimestampDeduped.observed;
  const coverage = {
    source,
    status: observed > 0 ? 'observed' : 'zero_observed',
    rawObserved,
    observed,
    attributed,
    residuals,
    residualTotal,
    technicalDuplicatesRemoved: deduped.removed + invalidTimestampDeduped.removed,
    dedupUnavailable: deduped.dedupUnavailable + invalidTimestampDeduped.dedupUnavailable,
    deduplication: {
      key: 'emission_id',
      status: (deduped.dedupUnavailable + invalidTimestampDeduped.dedupUnavailable) > 0 ? 'dedup non disponibile' : 'available',
      unavailableCount: deduped.dedupUnavailable + invalidTimestampDeduped.dedupUnavailable,
    },
    invariant: attributed + residualTotal === observed,
    attributedRows: eventRowsAttributed,
  };
  return { states, coverage, dedupedRows: deduped.rows };
}

function emptyApplicationEvidence(status = 'source_unavailable') {
  return {
    source: 'firestore',
    status,
    available: status !== 'source_unavailable',
    byJob: new Map(),
    observed: 0,
    attributed: 0,
    residuals: residualLedger(),
    residualTotal: 0,
    technicalDuplicatesRemoved: 0,
    retentionDays: 90,
    invariant: true,
  };
}

/** Aggregate submit proofs from the applications collection for one window. */
export function aggregateApplicationEvidence(records = [], { window, catalog } = {}) {
  if (records && !Array.isArray(records) && Array.isArray(records.records)) records = records.records;
  catalog ||= buildIdentityCatalog();
  const evidence = emptyApplicationEvidence('zero_observed');
  const seenIds = new Set();
  for (const source of records || []) {
    const id = normalizeText(source?.id || source?.applicationId);
    if (id && seenIds.has(id)) {
      evidence.technicalDuplicatesRemoved += 1;
      continue;
    }
    if (id) seenIds.add(id);
    const createdAt = toIso(source?.createdAt || source?.submittedAt);
    if (!createdAt) {
      evidence.observed += 1;
      addResidual(evidence.residuals, 'invalid_timestamp', 1);
      continue;
    }
    if (!inWindow(createdAt, window)) continue;
    evidence.observed += 1;
    const jobIdResult = resolveJobById(catalog, source?.jobId || source?.publisherJobId);
    const slugResult = !jobIdResult ? resolveUnique(catalog.jobAliasToIds, source?.jobSlug || source?.slug) : null;
    const job = jobIdResult?.job || (slugResult?.value ? catalog.jobsById.get(slugResult.value) : null);
    if (!job) {
      addResidual(evidence.residuals, slugResult?.ambiguous ? 'ambiguous_application_job_alias' : 'unknown_application_job', 1);
      continue;
    }
    evidence.attributed += 1;
    const forwardedAt = toIso(source?.forwardedAt);
    const previous = evidence.byJob.get(job.id) || { applications: 0, forwardedAt: null, forwarded: 0 };
    previous.applications += 1;
    if (forwardedAt && (!previous.forwardedAt || forwardedAt > previous.forwardedAt)) previous.forwardedAt = forwardedAt;
    if (forwardedAt) previous.forwarded += 1;
    evidence.byJob.set(job.id, previous);
  }
  evidence.residualTotal = Object.values(evidence.residuals).reduce((sum, value) => sum + value, 0);
  evidence.status = evidence.observed > 0 ? 'observed' : 'zero_observed';
  evidence.retentionDays = 90;
  evidence.window = window || null;
  evidence.invariant = evidence.attributed + evidence.residualTotal === evidence.observed;
  return evidence;
}

function applicationStatusFor(evidence) {
  if (!evidence || evidence.status === 'source_unavailable') return { applications: null, forwardedAt: null, status: 'source_unavailable' };
  return { applications: 0, forwardedAt: null, status: 'zero_observed' };
}

function serializeEventTypes(types) {
  return Object.fromEntries([...types.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

function serializeTrend(trend, extras = {}) {
  const weeks = new Set(trend.keys());
  for (const extra of Object.values(extras)) {
    for (const week of extra.keys()) weeks.add(week);
  }
  return [...weeks]
    .sort((a, b) => a.localeCompare(b))
    .map((week) => {
      const point = { week, views: trend.get(week) || 0 };
      for (const [name, extra] of Object.entries(extras)) {
        if (extra.has(week)) point[name] = extra.get(week) || 0;
      }
      return point;
    });
}

function queryCoverageOrDefault(queryCoverage, coverage, window) {
  const query = queryCoverage || {};
  const pageSize = query.pageSize ?? EVENT_QUERY_PAGE_SIZE;
  return {
    limit: pageSize,
    pageSize,
    totalBeforeCut: query.totalBeforeCut ?? query.sourceObserved ?? coverage.rawObserved,
    groupRowsBeforeCut: query.groupRowsBeforeCut ?? query.totalRows ?? null,
    returned: query.returned ?? coverage.rawObserved,
    returnedRows: query.returnedRows ?? query.rowsReturned ?? null,
    pages: query.pages ?? null,
    truncated: Boolean(query.truncated),
    queryHash: query.queryHash || null,
    snapshotId: query.snapshotId || null,
    sourceObserved: query.sourceObserved ?? coverage.rawObserved,
    sourceResponse: query.sourceResponse ?? null,
    sourceResponseRows: query.sourceResponseRows ?? null,
    groupedResponse: query.groupedResponse ?? null,
    groupedResponseRows: query.groupedResponseRows ?? null,
    from: window.from,
    to: window.to,
  };
}

/**
 * Serialize a complete dry-run envelope without changing the calculation.
 * The workflow validates this envelope before it is allowed to call --apply.
 */
export function buildDryRunPayload({
  documents = [],
  generatedAt,
  source,
  window,
  queryCoverage = {},
} = {}) {
  if (!Array.isArray(documents)) throw new Error('dry-run documents must be an array');
  if (!window?.from || !window?.to || !window?.timezone) throw new Error('dry-run window must include from, to and timezone');
  assertEmployerInsightsSource(source);
  const normalizedCoverage = queryCoverageOrDefault(queryCoverage, { rawObserved: null }, window);
  return {
    schemaVersion: INSIGHTS_SCHEMA_VERSION,
    generatedAt,
    source,
    window,
    coverage: {
      source,
      sourceObserved: normalizedCoverage.sourceObserved,
      totalRows: normalizedCoverage.groupRowsBeforeCut,
      returnedRows: normalizedCoverage.returnedRows,
      returned: normalizedCoverage.returned,
      pages: normalizedCoverage.pages,
      pageSize: normalizedCoverage.pageSize,
      truncated: normalizedCoverage.truncated,
      queryHash: normalizedCoverage.queryHash,
      snapshotId: normalizedCoverage.snapshotId,
      sourceResponse: normalizedCoverage.sourceResponse,
      sourceResponseRows: normalizedCoverage.sourceResponseRows,
      groupedResponse: normalizedCoverage.groupedResponse,
      groupedResponseRows: normalizedCoverage.groupedResponseRows,
    },
    documents,
  };
}

function applicationCoverageOrDefault(evidence) {
  const app = evidence || emptyApplicationEvidence();
  return {
    source: app.source,
    status: app.status,
    available: app.available,
    observed: app.observed,
    attributed: app.attributed,
    residuals: { ...app.residuals },
    residualTotal: app.residualTotal,
    technicalDuplicatesRemoved: app.technicalDuplicatesRemoved,
    retentionDays: app.retentionDays ?? 90,
    window: app.window || null,
    invariant: app.invariant,
  };
}

function selectWindowSummary(doc) {
  return {
    window: doc.window,
    totals: doc.totals,
    trend: doc.trend,
    topAd: doc.topAd,
    ads: doc.ads,
    profileTrend: doc.profileTrend,
    applicationsCoverage: doc.applicationsCoverage,
    coverage: doc.coverage,
    limits: doc.limits,
  };
}

/**
 * @param {{
 *   eventRows?: any[],
 *   catalog?: any,
 *   window?: {from: string, to: string, kind?: string, timezone?: string},
 *   applicationEvidence?: any,
 *   generatedAt?: string,
 *   queryCoverage?: any,
 *   onlyCompanyKey?: string|null,
 *   additionalWindows?: Record<string, any>,
 * }} options
 * @returns {any[]}
 */
export function buildInsightsDocuments({
  eventRows = [],
  catalog,
  window,
  applicationEvidence,
  generatedAt = new Date().toISOString(),
  source = 'posthog',
  queryCoverage,
  onlyCompanyKey = null,
  additionalWindows = {},
} = {}) {
  if (!catalog) throw new Error('identity catalog required');
  if (!window?.from || !window?.to) throw new Error('explicit window required');
  assertEmployerInsightsSource(source);
  if (queryCoverage !== undefined) assertCompleteEventCoverage(queryCoverage);
  const aggregate = aggregateEmployerEvents(eventRows, { catalog, window, source });
  const evidence = Array.isArray(applicationEvidence)
    ? aggregateApplicationEvidence(applicationEvidence, { catalog, window })
    : applicationEvidence || emptyApplicationEvidence();
  const states = aggregate.states;

  // Documents represent the complete company catalog, not only the subset
  // whose events could be attributed. Residual events can belong to any
  // company, so an un-attributed company remains unknown rather than being
  // dropped or assigned a false zero.
  for (const companyKey of catalog.companyNameByKey.keys()) {
    ensureCompanyState(states, catalog, companyKey);
  }

  for (const [jobId, app] of (evidence.byJob instanceof Map ? evidence.byJob.entries() : [])) {
    const job = catalog.jobsById.get(jobId);
    if (!job) continue;
    const state = ensureCompanyState(states, catalog, job.companyKey);
    const ad = ensureAd(state, job);
    ad.applicationEvidence = app;
  }

  const docs = [];
  for (const [companyKey, state] of states.entries()) {
    if (onlyCompanyKey && companyKey !== normalizeAlias(onlyCompanyKey)) continue;
    const ads = [...state.ads.values()].map((ad) => {
      const app = ad.applicationEvidence;
      const unavailable = applicationStatusFor(evidence);
      return {
        jobId: ad.jobId,
        slug: ad.slug,
        title: ad.title,
        path: ad.path,
        views: ad.views,
        visitors: ad.visitors,
        applyClicks: ad.applyClicks,
        applyClickUsers: ad.applyClickUsers,
        eventsObserved: ad.eventsObserved,
        eventTypes: serializeEventTypes(ad.eventTypes),
        applications: app ? app.applications : unavailable.applications,
        applicationsStatus: app ? 'observed' : unavailable.status,
        forwardedAt: app?.forwardedAt || unavailable.forwardedAt,
        delivery: DELIVERY_UNAVAILABLE,
        trend: serializeTrend(ad.trend),
      };
    }).sort((a, b) => b.views - a.views || a.slug.localeCompare(b.slug));
    const totalsApplications = evidence.status === 'source_unavailable'
      ? null
      : ads.reduce((sum, ad) => sum + numberOr(ad.applications, 0), 0);
    const forwardedAt = ads.map((ad) => ad.forwardedAt).filter(Boolean).sort().at(-1) || null;
    const jobTrend = ads.flatMap((ad) => ad.trend);
    for (const point of jobTrend) addMetric(state.trend, point.week, point.views);
    const trend = serializeTrend(state.trend, { applyClicks: state.applyClickTrend });
    const profileTrend = serializeTrend(state.profileTrend);
    const eventLimits = queryCoverageOrDefault(queryCoverage, aggregate.coverage, window);
    const doc = {
      schemaVersion: INSIGHTS_SCHEMA_VERSION,
      companyKey,
      companyName: state.companyName || catalog.companyNameByKey.get(companyKey) || companyKey,
      generatedAt,
      source,
      window: { ...window, inclusive: '[from,to)' },
      totals: {
        views: state.views,
        visitors: state.visitors,
        profileViews: state.profileViews,
        profileVisitors: state.profileVisitors,
        applyClicks: state.applyClicks,
        applyClickUsers: state.applyClickUsers,
        adsCount: ads.length,
        applications: totalsApplications,
        applicationsStatus: evidence.status === 'source_unavailable'
          ? 'source_unavailable'
          : totalsApplications > 0 ? 'observed' : 'zero_observed',
        forwardedAt,
        delivery: DELIVERY_UNAVAILABLE,
      },
      topAd: ads[0] ? { slug: ads[0].slug, title: ads[0].title, views: ads[0].views } : null,
      ads,
      trend,
      profileTrend,
      coverage: {
        ...aggregate.coverage,
        companyStatus: companyEventCoverageStatus(state, aggregate.coverage),
        sourceResponse: eventLimits.sourceResponse,
        sourceResponseRows: eventLimits.sourceResponseRows,
        residuals: { ...aggregate.coverage.residuals },
        identityResolution: {
          method: 'explicit_alias',
          substringFallback: false,
          catalogSha: catalog.identityCatalogSha,
          collisions: { ...catalog.collisions },
          visitors: {
            identifier: 'person_id',
            aggregation: 'sum_distinct_per_event_group',
            globalUnique: false,
          },
          applyClickUsers: {
            identifier: 'person_id',
            aggregation: 'sum_per_apply_event_group',
            globalUnique: false,
            pii: false,
          },
        },
      },
      applicationsCoverage: applicationCoverageOrDefault(evidence),
      limits: {
        adsSerialized: { limit: null, total: ads.length, returned: ads.length, truncated: false },
        events: eventLimits,
      },
      provenance: {
        source,
        buildSha: BUILD_SHA,
        snapshotId: eventLimits.snapshotId,
        queryHash: eventLimits.queryHash,
        identityCatalogSha: catalog.identityCatalogSha,
        window: { ...window },
        rowsReturned: eventLimits.returnedRows,
        returned: eventLimits.returned,
        totalRows: eventLimits.totalBeforeCut,
        sourceObserved: eventLimits.sourceObserved,
        groupedRowsBeforeCut: eventLimits.groupRowsBeforeCut,
        pages: eventLimits.pages,
        pageSize: eventLimits.pageSize,
        truncated: eventLimits.truncated,
        sourceResponse: eventLimits.sourceResponse,
        sourceResponseRows: eventLimits.sourceResponseRows,
        groupedResponse: eventLimits.groupedResponse,
        groupedResponseRows: eventLimits.groupedResponseRows,
      },
    };
    if (Object.keys(additionalWindows).length) doc.additionalWindows = additionalWindows;
    docs.push(doc);
  }
  docs.sort((a, b) => b.totals.views - a.totals.views || a.companyKey.localeCompare(b.companyKey));
  return docs;
}

const D18_SURFACE_UNITS = Object.freeze({
  adViews: 'events',
  listExposures: 'events',
  profileVisits: 'events',
  outboundClicks: 'events',
  candidateButtonClicks: 'events',
  identifiableUniqueVisitors: 'identifiers',
});

function d18EmptyStats() {
  return {
    counts: Object.fromEntries(D18_METRICS.map((metric) => [metric, 0])),
    present: new Set(),
    identifiers: new Set(),
  };
}

function d18BucketState() {
  return { historical: d18EmptyStats(), current: d18EmptyStats() };
}

function d18AddStats(stats, surface, amount, row) {
  if (!surface || !D18_METRICS.includes(surface)) return;
  stats.counts[surface] += Math.max(0, numberOr(amount, 0));
  stats.present.add(surface);
  for (const identifier of row.visitorIds || []) stats.identifiers.add(identifier);
}

function d18StateFor(map, key, create) {
  if (!map.has(key)) map.set(key, create());
  return map.get(key);
}

function d18BucketStats(map, key) {
  return d18StateFor(map, key || 'unknown', d18BucketState);
}

function d18CompanyState(companyKey, companyName) {
  return {
    companyKey,
    companyName,
    phases: { historical: d18EmptyStats(), current: d18EmptyStats() },
    ads: new Map(),
    byLocale: new Map(),
    byStatus: new Map(),
    bySponsored: new Map(),
    residuals: Object.create(null),
  };
}

function d18AdState(job) {
  return {
    job,
    phases: { historical: d18EmptyStats(), current: d18EmptyStats() },
    locales: new Set(),
    statusesAtEvent: new Set(),
    sponsored: new Set(),
  };
}

function d18PhaseWindow(requestedWindow, from, to, fallback = requestedWindow) {
  const start = Math.max(Date.parse(requestedWindow.from), Date.parse(from));
  const end = Math.min(Date.parse(requestedWindow.to), Date.parse(to));
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) return fallback;
  return normalizeD18Window({
    from: new Date(start).toISOString(),
    to: new Date(end).toISOString(),
    timezone: 'Europe/Zurich',
  });
}

function d18Surface(row) {
  const event = normalizeText(row.event).toLowerCase();
  if (event === 'ad_impression' || event === 'ad_impression_view') return 'listExposures';
  if (event === 'outbound_click' || event === 'external_click' || event === 'ats_click') return 'outboundClicks';
  if (event === 'job_apply' || (event === 'select_content' && APPLY_CONTENT_TYPES.has(row.contentType)) || event === 'applyclicks') return 'candidateButtonClicks';
  if (isPageview(row)) {
    const route = routeIdentity(row.path);
    // Older events can carry the job_detail template for a listing hub.
    if (route?.kind === 'listing') return null;
    const routeTemplate = { company: 'company_profile', job: 'job_detail' }[route?.kind] || '';
    const pageTemplate = normalizeText(row.pageTemplate) || routeTemplate;
    if (pageTemplate === 'jobs_company' || pageTemplate === 'company_profile') return 'profileVisits';
    if (pageTemplate === 'jobs_index' || pageTemplate === 'jobs_search') return null;
    if (pageTemplate === 'job_detail') return 'adViews';
  }
  return null;
}

/**
 * The live D18 identity proof must cover the event population consumed by
 * Employer Insights, not unrelated site page views. A page view with explicit
 * employer/job identity remains relevant even when its route is not available
 * in a provider fixture; apply events are relevant by event type.
 */
function isD18EvidenceRow(row) {
  if (d18Surface(row)) return true;
  if (!isPageview(row)) return false;
  return Boolean(
    normalizeText(row?.jobSlug)
    || normalizeText(row?.jobId)
    || normalizeText(row?.providerId)
    || normalizeText(row?.employerKey),
  );
}

function d18SourceUnavailable(meta) {
  if (!meta || Object.keys(meta).length === 0) return true;
  const coverage = meta.sourceCoverage || meta.coverage || meta;
  if (!coverage || typeof coverage !== 'object' || ![
    'queried',
    'status',
    'coverageStart',
    'coverageEnd',
    'completeThrough',
  ].some((field) => Object.prototype.hasOwnProperty.call(coverage, field))) return true;
  const status = meta.status || coverage.status;
  return meta.available === false
    || coverage.available === false
    || meta.queried === false
    || coverage.queried === false
    || status === 'non disponibile'
    || status === 'sorgente non disponibile';
}

function d18SourcePartial(meta) {
  if (d18SourceUnavailable(meta)) return false;
  const coverage = meta?.sourceCoverage || meta?.coverage || meta || {};
  return coverage.truncated === true
    || coverage.status === 'parziale'
    || meta?.status === 'parziale'
    || !coverage.completeThrough;
}

function d18SourceUnavailableReason(meta, surface = null) {
  const coverage = meta?.sourceCoverage || meta?.coverage || meta || {};
  return meta?.unavailableReason
    || coverage.unavailableReason
    || (surface === 'identifiableUniqueVisitors'
      ? 'GA4 non espone un identificatore visitatore utilizzabile per una union esatta'
      : null)
    || 'sorgente non interrogata o non disponibile';
}

function d18SurfaceLedger() {
  return Object.fromEntries(D18_METRICS.map((surface) => [surface, {
    unit: surface === 'identifiableUniqueVisitors' ? 'identifiers' : 'events',
    rawObserved: 0,
    observed: 0,
    attributed: 0,
    residuals: Object.create(null),
    residualTotal: 0,
    technicalDuplicatesRemoved: 0,
    invariant: false,
    rawInvariant: false,
  }]));
}

function d18SurfaceAmount(ledger, surface, key, amount) {
  if (!surface || !ledger[surface]) return;
  ledger[surface][key] += Math.max(0, numberOr(amount, 0));
}

function d18ResidualAdd(map, reason, amount) {
  if (!reason) return;
  map[reason] = (map[reason] || 0) + Math.max(0, numberOr(amount, 0));
}

function d18RowLocale(row, job) {
  const explicit = normalizeText(row.locale).toLowerCase();
  if (explicit) return explicit;
  const slug = normalizeAlias(row.jobSlug);
  for (const [locale, localizedSlug] of Object.entries(job?.slugByLocale || {})) {
    if (slug && slug === normalizeAlias(localizedSlug)) return locale;
  }
  return 'unknown';
}

function d18StatusAtEvent(row, job) {
  if (row.statusAtEvent) return normalizeText(row.statusAtEvent);
  const timestamp = Date.parse(row.timestamp);
  const history = Array.isArray(job?.statusHistory) ? job.statusHistory
    .map((entry) => ({ status: normalizeText(entry?.status), at: Date.parse(entry?.at || entry?.timestamp || '') }))
    .filter((entry) => entry.status && Number.isFinite(entry.at) && (!Number.isFinite(timestamp) || entry.at <= timestamp))
    .sort((left, right) => right.at - left.at) : [];
  return normalizeText(history[0]?.status || row.status || job?.statusAtEvent || 'unknown') || 'unknown';
}

function d18CurrentStatus(row, job) {
  return normalizeText(job?.currentStatus || row.currentStatus || job?.status || 'unknown') || 'unknown';
}

function d18SponsoredClass(row) {
  if (row.isSponsored === true) return 'sponsored';
  if (row.isSponsored === false) return 'free';
  return 'unknown';
}

function d18RegisterEvent(state, phase, row, resolved, surface, amount) {
  const job = resolved.job || null;
  const companyKey = job?.companyKey || resolved.companyKey;
  if (!companyKey) return;
  const root = state.phases[phase];
  d18AddStats(root, surface, amount, row);

  const locale = d18RowLocale(row, job);
  const statusAtEvent = d18StatusAtEvent(row, job);
  const sponsored = d18SponsoredClass(row);
  d18AddStats(d18BucketStats(state.byLocale, locale)[phase], surface, amount, row);
  d18AddStats(d18BucketStats(state.byStatus, statusAtEvent)[phase], surface, amount, row);
  d18AddStats(d18BucketStats(state.bySponsored, sponsored)[phase], surface, amount, row);

  if (!job) return;
  const ad = d18StateFor(state.ads, job.id, () => d18AdState(job));
  d18AddStats(ad.phases[phase], surface, amount, row);
  ad.locales.add(locale);
  ad.statusesAtEvent.add(statusAtEvent);
  ad.sponsored.add(sponsored);
}

function d18AggregateSourceRows(inputRows, {
  source,
  phase,
  requestedWindow,
  catalog,
  identityFrom,
  sourceMeta,
} = {}) {
  const normalized = (inputRows || []).map(normalizeEventRow);
  const invalidTimestampRows = normalized.filter((row) => !row.timestamp);
  const outsideWindowRows = normalized.filter((row) => row.timestamp && !isWithinD18Window(row.timestamp, requestedWindow));
  const windowRows = normalized.filter((row) => row.timestamp && isWithinD18Window(row.timestamp, requestedWindow));
  const invalidTimestampDeduped = collapseNormalizedTechnicalDuplicates(invalidTimestampRows);
  const deduped = collapseNormalizedTechnicalDuplicates(windowRows);
  const surfaceLedger = d18SurfaceLedger();
  const addRawSurface = (row, amount) => d18SurfaceAmount(surfaceLedger, d18Surface(row), 'rawObserved', amount);
  for (const row of [...invalidTimestampRows, ...windowRows]) addRawSurface(row, row.observed);
  for (const row of [...(invalidTimestampDeduped.removedRows || []), ...(deduped.removedRows || [])]) {
    d18SurfaceAmount(surfaceLedger, d18Surface(row), 'technicalDuplicatesRemoved', row.observed);
  }
  const aggregate = {
    rawObserved: deduped.rawObserved + invalidTimestampDeduped.rawObserved,
    observed: deduped.observed + invalidTimestampDeduped.observed,
    attributed: 0,
    residuals: residualLedger(),
    diagnosticResiduals: residualLedger(),
    residualTotal: 0,
    technicalDuplicatesRemoved: deduped.removed + invalidTimestampDeduped.removed,
    states: new Map(),
    sourceUnavailable: d18SourceUnavailable(sourceMeta),
    sourcePartial: d18SourcePartial(sourceMeta) || source === 'posthog',
    sourceUnavailableReason: d18SourceUnavailableReason(sourceMeta),
    uniqueRawIdentifiers: new Set(),
    uniqueAttributedIdentifiers: new Set(),
    surfaceLedger,
  };
  for (const row of [...invalidTimestampRows, ...windowRows]) {
    for (const identifier of row.visitorIds || []) aggregate.uniqueRawIdentifiers.add(identifier);
  }

  const recordResidual = (row, reason, amount, { reconcile = true } = {}) => {
    d18ResidualAdd(reconcile ? aggregate.residuals : aggregate.diagnosticResiduals, reason, amount);
    const surface = d18Surface(row);
    if (reconcile) {
      d18SurfaceAmount(surfaceLedger, surface, 'observed', amount);
      if (surface && surfaceLedger[surface]) {
        surfaceLedger[surface].residuals[reason] = (surfaceLedger[surface].residuals[reason] || 0) + amount;
      }
    }
    const companyResult = row.employerKey ? resolveUnique(catalog.companyAliasToKeys, row.employerKey) : null;
    if (!companyResult || companyResult.ambiguous || !companyResult.value) return;
    const state = d18StateFor(aggregate.states, companyResult.value, () => d18CompanyState(
      companyResult.value,
      catalog.companyNameByKey.get(companyResult.value) || companyResult.value,
    ));
    const key = `${source}:${reason}`;
    state.residuals[key] = {
      source,
      reason,
      count: (state.residuals[key]?.count || 0) + amount,
    };
  };
  for (const row of invalidTimestampDeduped.rows) {
    recordResidual(
      row,
      aggregate.sourceUnavailable ? 'source_unavailable' : 'invalid_timestamp',
      Math.max(0, numberOr(row.observed, 1)),
    );
  }
  for (const row of outsideWindowRows) {
    recordResidual(row, 'outside_requested_window', Math.max(0, numberOr(row.observed, 1)), { reconcile: false });
  }
  for (const row of deduped.rows) {
    const amount = Math.max(0, numberOr(row.observed, 1));
    if (aggregate.sourceUnavailable) {
      recordResidual(row, 'source_unavailable', amount);
      continue;
    }
    const timestamp = Date.parse(row.timestamp);
    if (!identityFrom) {
      recordResidual(row, 'identity_not_proven', amount);
      continue;
    }
    if (!Number.isFinite(timestamp) || timestamp < Date.parse(identityFrom)) {
      recordResidual(row, 'historical_route_unresolved', amount);
      continue;
    }
    const surface = d18Surface(row);
    if (!surface) {
      const hasIdentityHint = Boolean(row.jobSlug || row.jobId || row.providerId || row.employerKey || row.path);
      recordResidual(row, hasIdentityHint ? 'unsupported_event' : 'unidentified_event', amount);
      continue;
    }
    const resolved = resolveEventIdentity(row, catalog, { allowHistorical: true });
    if (resolved.residual) {
      recordResidual(row, resolved.residual, amount);
      continue;
    }
    if (!resolved.job && (surface === 'adViews' || surface === 'listExposures')) {
      recordResidual(row, 'unknown_job_alias', amount);
      continue;
    }
    const companyKey = resolved.job?.companyKey || resolved.companyKey;
    if (!companyKey) {
      recordResidual(row, 'unidentified_event', amount);
      continue;
    }
    const state = d18StateFor(aggregate.states, companyKey, () => d18CompanyState(
      companyKey,
      resolved.job?.company || catalog.companyNameByKey.get(companyKey) || companyKey,
    ));
    for (const identifier of row.visitorIds || []) aggregate.uniqueAttributedIdentifiers.add(identifier);
    d18SurfaceAmount(surfaceLedger, surface, 'observed', amount);
    d18SurfaceAmount(surfaceLedger, surface, 'attributed', amount);
    aggregate.attributed += amount;
    d18RegisterEvent(state, phase, row, resolved, surface, amount);
  }
  const uniqueLedger = surfaceLedger.identifiableUniqueVisitors;
  uniqueLedger.rawObserved = aggregate.uniqueRawIdentifiers.size;
  uniqueLedger.observed = uniqueLedger.rawObserved;
  uniqueLedger.attributed = aggregate.uniqueAttributedIdentifiers.size;
  const uniqueResidualIdentifiers = [...aggregate.uniqueRawIdentifiers]
    .filter((identifier) => !aggregate.uniqueAttributedIdentifiers.has(identifier));
  uniqueLedger.residualTotal = uniqueResidualIdentifiers.length;
  if (uniqueResidualIdentifiers.length) uniqueLedger.residuals.unattributed_identifier = uniqueResidualIdentifiers.length;
  uniqueLedger.invariant = uniqueLedger.attributed + uniqueLedger.residualTotal === uniqueLedger.observed;
  uniqueLedger.rawInvariant = uniqueLedger.rawObserved === uniqueLedger.attributed + uniqueLedger.residualTotal + uniqueLedger.technicalDuplicatesRemoved;
  aggregate.residualTotal = Object.values(aggregate.residuals).reduce((sum, value) => sum + value, 0);
  for (const ledger of Object.values(surfaceLedger)) {
    ledger.residualTotal = Object.values(ledger.residuals).reduce((sum, value) => sum + value, 0);
    ledger.invariant = ledger.attributed + ledger.residualTotal === ledger.observed;
    ledger.rawInvariant = ledger.rawObserved === ledger.attributed + ledger.residualTotal + ledger.technicalDuplicatesRemoved;
  }
  aggregate.invariant = aggregate.attributed + aggregate.residualTotal === aggregate.observed;
  aggregate.rawInvariant = aggregate.rawObserved === aggregate.attributed + aggregate.residualTotal + aggregate.technicalDuplicatesRemoved;
  return aggregate;
}

function d18SourceMetric(stats, surface, {
  source,
  window,
  sourceMeta,
  snapshotId,
  dedupeRemoved = 0,
} = {}) {
  const rawCoverage = sourceMeta?.sourceCoverage || sourceMeta?.coverage || sourceMeta || {};
  const suppliedDenominator = sourceMeta?.denominator || {
    value: null,
    unit: D18_SURFACE_UNITS[surface],
    source,
    window,
    status: source === 'posthog' ? 'non provato' : 'non disponibile',
  };
  const querySucceeded = !d18SourceUnavailable(sourceMeta);
  const denominator = source === 'posthog'
    ? {
      ...suppliedDenominator,
      value: null,
      status: 'non provato',
      source: 'posthog',
      window,
      reason: suppliedDenominator.reason || D18_POSTHOG_CAVEAT,
    }
    : querySucceeded
      ? suppliedDenominator
      : { ...suppliedDenominator, value: null, status: 'non disponibile', source, window };
  const truncated = rawCoverage.truncated === true
    || rawCoverage.status === 'parziale'
    || sourceMeta?.status === 'parziale'
    || source === 'posthog'
    || !rawCoverage.completeThrough;
  const present = stats?.present?.has(surface)
    || surface === 'identifiableUniqueVisitors' && stats?.identifiers?.size > 0;
  const rowsReturned = rawCoverage.rowsReturned ?? rawCoverage.returnedRows;
  const completeEmpty = !truncated
    && rowsReturned !== null
    && rowsReturned !== undefined
    && rawCoverage.totalRows !== null
    && rawCoverage.totalRows !== undefined
    && Number(rowsReturned) === 0
    && Number(rawCoverage.totalRows) === 0;
  const fieldPresent = present || completeEmpty || truncated;
  const value = surface === 'identifiableUniqueVisitors'
    ? (present || completeEmpty ? stats?.identifiers?.size || 0 : null)
    : (present || completeEmpty ? stats.counts[surface] : null);
  return metricFromObservation({
    value,
    fieldPresent,
    querySucceeded,
    complete: !truncated,
    truncated,
    unit: D18_SURFACE_UNITS[surface],
    source,
    window,
    denominator,
    coverage: {
      ...rawCoverage,
      snapshotId: rawCoverage.snapshotId || snapshotId,
      truncated,
      coverageStart: rawCoverage.coverageStart || null,
      coverageEnd: rawCoverage.coverageEnd || null,
      completeThrough: rawCoverage.completeThrough || null,
      rowsReturned: rawCoverage.rowsReturned ?? rawCoverage.returnedRows ?? null,
      totalRows: rawCoverage.totalRows ?? null,
      pages: rawCoverage.pages ?? null,
      queried: querySucceeded && rawCoverage.queried !== false,
      status: querySucceeded ? rawCoverage.status || (truncated ? 'parziale' : 'observed') : 'sorgente non disponibile',
      unavailableReason: !fieldPresent
        ? d18SourceUnavailableReason(sourceMeta, surface)
        : querySucceeded ? rawCoverage.unavailableReason || null : d18SourceUnavailableReason(sourceMeta, surface),
    },
    identity: surface === 'identifiableUniqueVisitors'
      ? { method: 'union of explicit identifiers', key: 'companyKey+window', precision: 'identifier' }
      : { method: 'explicit catalog identity', key: 'companyKey', precision: 'event' },
    dedupe: {
      method: 'emission_id',
      removed: dedupeRemoved,
      unit: 'events',
      status: dedupeRemoved > 0 ? 'observed' : 'dedup non disponibile',
    },
  });
}

function d18MetricsForStats(historicalStats, currentStats, {
  requestedWindow,
  historicalWindow,
  currentWindow,
  ga4Source,
  posthogSource,
  snapshotId,
  historicalDedupeRemoved = 0,
  currentDedupeRemoved = 0,
} = {}) {
  return Object.fromEntries(D18_METRICS.map((surface) => [surface, buildCompositeMetric({
    window: requestedWindow,
    unit: D18_SURFACE_UNITS[surface],
    historicalBackup: d18SourceMetric(historicalStats, surface, {
      source: 'posthog',
      window: historicalWindow,
      sourceMeta: posthogSource,
      snapshotId,
      dedupeRemoved: historicalDedupeRemoved,
    }),
    currentPrimary: d18SourceMetric(currentStats, surface, {
      source: 'ga4',
      window: currentWindow,
      sourceMeta: ga4Source,
      snapshotId,
      dedupeRemoved: currentDedupeRemoved,
    }),
    dedupe: {
      method: 'per_source_emission_id',
      removed: historicalDedupeRemoved + currentDedupeRemoved,
      unit: 'events',
      status: historicalDedupeRemoved + currentDedupeRemoved > 0 ? 'observed' : 'declared',
    },
  })]));
}

function d18DirectMetricsForStats(stats, {
  source,
  window,
  sourceMeta,
  snapshotId,
  dedupeRemoved = 0,
} = {}) {
  return Object.fromEntries(D18_METRICS.map((surface) => [surface, d18SourceMetric(stats, surface, {
    source,
    window,
    sourceMeta,
    snapshotId,
    dedupeRemoved,
  })]));
}

function d18ApplicationsMetric(value, {
  unit = 'applications',
  source = 'firestore:applications',
  window,
  snapshotId,
  sourceMeta,
  unavailable = false,
  identity = { method: 'applicationId', key: 'applicationId', precision: 'document' },
} = {}) {
  const coverage = sourceMeta?.sourceCoverage || sourceMeta?.coverage || {};
  if (unavailable || d18SourceUnavailable(sourceMeta)) {
    return metricValue({
      value: null,
      unit,
      source,
      window,
      status: 'sorgente non disponibile',
      denominator: { value: null, unit, source, window, status: 'non disponibile' },
      coverage: {
        ...coverage,
        snapshotId,
        coverageEnd: coverage.coverageEnd || null,
        truncated: null,
        queried: false,
        status: 'sorgente non disponibile',
        unavailableReason: d18SourceUnavailableReason(sourceMeta),
      },
      identity,
    });
  }
  const hasValue = value !== null && value !== undefined;
  const truncated = coverage.truncated === true
    || coverage.status === 'parziale'
    || sourceMeta?.status === 'parziale'
    || !coverage.completeThrough;
  const status = truncated
    ? 'parziale'
    : !hasValue ? 'non disponibile' : Number(value) === 0 ? 'zero osservato' : 'observed';
  return metricValue({
    value: hasValue ? value : null,
    unit,
    source,
    window,
    status,
    denominator: { value: truncated ? null : hasValue ? value : null, unit, source, window, status: truncated ? 'non provato' : 'provato' },
    coverage: {
      ...coverage,
      snapshotId,
      coverageEnd: coverage.coverageEnd || null,
      truncated,
      completeThrough: truncated ? null : coverage.completeThrough || null,
    },
    identity,
  });
}

function d18ApplicationSurfaceLedger() {
  return Object.fromEntries(['submitted', 'forwarded', 'delivered', 'failed'].map((surface) => [surface, {
    rawObserved: 0,
    observed: 0,
    attributed: 0,
    residuals: Object.create(null),
    residualTotal: 0,
    technicalDuplicatesRemoved: 0,
    invariant: false,
    rawInvariant: false,
  }]));
}

function d18AggregateApplications(records, deliveryRecords, { window, catalog, applicationsSource } = {}) {
  const byCompany = new Map();
  const residuals = residualLedger();
  const diagnosticResiduals = residualLedger();
  const supplied = Array.isArray(records);
  const seen = new Set();
  const surfaceLedger = d18ApplicationSurfaceLedger();
  const deliveries = new Map((deliveryRecords || []).map((record) => [normalizeText(record?.applicationId || record?.id), record]));
  const addRaw = (surface, amount) => d18SurfaceAmount(surfaceLedger, surface, 'rawObserved', amount);
  const addObserved = (surface, amount) => d18SurfaceAmount(surfaceLedger, surface, 'observed', amount);
  const addResidual = (surface, reason, amount) => {
    addObserved(surface, amount);
    if (surface && surfaceLedger[surface]) surfaceLedger[surface].residuals[reason] = (surfaceLedger[surface].residuals[reason] || 0) + amount;
    d18ResidualAdd(residuals, reason, amount);
  };
  for (const record of records || []) {
    const applicationId = normalizeText(record?.applicationId || record?.id);
    const timestamp = toIso(record?.createdAt || record?.submittedAt);
    if (!timestamp) {
      addRaw('submitted', 1);
      addResidual('submitted', 'invalid_timestamp', 1);
      continue;
    }
    if (!isWithinD18Window(timestamp, window)) {
      d18ResidualAdd(diagnosticResiduals, 'outside_requested_window', 1);
      continue;
    }
    const applicationDelivery = record?.deliveryReceipt || record?.delivery || deliveries.get(applicationId);
    const failure = record?.failureReceipt || record?.failure;
    const deliveryMatches = applicationDelivery
      && normalizeText(applicationDelivery.applicationId || applicationDelivery.id) === applicationId;
    const failureMatches = failure
      && normalizeText(failure.applicationId || failure.id) === applicationId;
    const forwardedAt = toIso(record?.forwardedAt);
    const fields = {
      submitted: 1,
      forwarded: forwardedAt && isWithinD18Window(forwardedAt, window) ? 1 : 0,
      delivered: deliveryMatches ? 1 : 0,
      failed: failureMatches ? 1 : 0,
    };
    for (const [surface, amount] of Object.entries(fields)) addRaw(surface, amount);
    if (seen.has(applicationId) && applicationId) {
      d18ResidualAdd(residuals, 'technical_duplicate_application', 1);
      for (const [surface, amount] of Object.entries(fields)) {
        d18SurfaceAmount(surfaceLedger, surface, 'technicalDuplicatesRemoved', amount);
      }
      continue;
    }
    if (applicationId) seen.add(applicationId);
    if (!applicationId) {
      for (const [surface, amount] of Object.entries(fields)) if (amount) addResidual(surface, 'application_without_id', amount);
      continue;
    }
    const jobResult = resolveJobById(catalog, record?.jobId || record?.publisherJobId)
      || resolveUnique(catalog.jobAliasToIds, record?.jobSlug || record?.slug);
    const job = jobResult?.job || (jobResult?.value ? catalog.jobsById.get(jobResult.value) : null);
    if (!job) {
      for (const [surface, amount] of Object.entries(fields)) if (amount) addResidual(surface, 'unknown_application_job', amount);
      continue;
    }
    for (const [surface, amount] of Object.entries(fields)) {
      if (!amount) continue;
      addObserved(surface, amount);
      d18SurfaceAmount(surfaceLedger, surface, 'attributed', amount);
    }
    const state = d18StateFor(byCompany, job.companyKey, () => new Map());
    const stats = state.get(job.id) || { submitted: 0, forwarded: 0, delivered: 0, failed: 0, undelivered: 0 };
    stats.submitted += fields.submitted;
    stats.forwarded += fields.forwarded;
    stats.delivered += fields.delivered;
    stats.failed += fields.failed;
    if (fields.forwarded && !deliveryMatches && !failureMatches) stats.undelivered += 1;
    state.set(job.id, stats);
  }
  for (const ledger of Object.values(surfaceLedger)) {
    ledger.residualTotal = Object.values(ledger.residuals).reduce((sum, value) => sum + value, 0);
    ledger.invariant = ledger.attributed + ledger.residualTotal === ledger.observed;
    ledger.rawInvariant = ledger.rawObserved === ledger.attributed + ledger.residualTotal + ledger.technicalDuplicatesRemoved;
  }
  const rawObserved = Object.values(surfaceLedger).reduce((sum, ledger) => sum + ledger.rawObserved, 0);
  const observed = Object.values(surfaceLedger).reduce((sum, ledger) => sum + ledger.observed, 0);
  const attributed = Object.values(surfaceLedger).reduce((sum, ledger) => sum + ledger.attributed, 0);
  const residualTotal = Object.values(surfaceLedger).reduce((sum, ledger) => sum + ledger.residualTotal, 0);
  const technicalDuplicatesRemoved = Object.values(surfaceLedger).reduce((sum, ledger) => sum + ledger.technicalDuplicatesRemoved, 0);
  return {
    byCompany,
    residuals,
    diagnosticResiduals,
    supplied,
    sourceUnavailable: d18SourceUnavailable(applicationsSource),
    surfaceLedger,
    rawObserved,
    observed,
    attributed,
    residualTotal,
    technicalDuplicatesRemoved,
    invariant: attributed + residualTotal === observed,
    rawInvariant: rawObserved === attributed + residualTotal + technicalDuplicatesRemoved,
  };
}

function d18ApplicationMetricsForJob(jobStats, {
  window,
  snapshotId,
  applicationsSource,
  deliverySource,
  supplied,
} = {}) {
  const stats = jobStats || { submitted: 0, forwarded: 0, delivered: 0, failed: 0, undelivered: 0 };
  const submitted = supplied ? d18ApplicationsMetric(stats.submitted, { window, snapshotId, sourceMeta: applicationsSource }) : d18ApplicationsMetric(null, { window, snapshotId, sourceMeta: applicationsSource, unavailable: true });
  const forwarded = supplied ? d18ApplicationsMetric(stats.forwarded, { window, snapshotId, sourceMeta: applicationsSource }) : d18ApplicationsMetric(null, { window, snapshotId, sourceMeta: applicationsSource, unavailable: true });
  const delivered = stats.delivered > 0
    ? d18ApplicationsMetric(stats.delivered, { source: 'provider:delivery', window, snapshotId, sourceMeta: deliverySource })
    : d18ApplicationsMetric(null, { source: 'provider:delivery', window, snapshotId, sourceMeta: deliverySource, unavailable: true });
  if (stats.undelivered > 0 && delivered.value !== null) delivered.status = 'parziale';
  const failed = stats.failed > 0
    ? d18ApplicationsMetric(stats.failed, { source: 'provider:delivery', window, snapshotId, sourceMeta: deliverySource })
    : d18ApplicationsMetric(null, { source: 'provider:delivery', window, snapshotId, sourceMeta: deliverySource, unavailable: true });
  return { submitted, forwarded, delivered, failed };
}

function d18ResidualMetric(count, source, window, snapshotId, unitOverride = null) {
  const unit = unitOverride || (source === 'firestore:applications' ? 'records' : 'events');
  return metricValue({
    value: count,
    unit,
    source,
    window,
    status: count === 0 ? 'zero osservato' : 'observed',
    denominator: { value: count, unit, source, window, status: 'provato' },
    coverage: {
      snapshotId,
      coverageStart: window.from,
      coverageEnd: window.to,
      completeThrough: window.to,
      truncated: false,
      rowsReturned: null,
      totalRows: null,
      pages: null,
    },
    identity: { method: 'residual-ledger', key: null, precision: 'unidentified' },
    dedupe: { method: 'emission_id', removed: 0, unit, status: 'declared' },
  });
}

function d18SerializeReconciliation(aggregate, source, window, snapshotId, surfaces = D18_METRICS) {
  const defaultUnit = source === 'firestore:applications' ? 'records' : 'events';
  const metric = (value, unit = defaultUnit) => {
    if (aggregate?.sourceUnavailable) {
      return metricValue({
        value: null,
        unit,
        source,
        window,
        status: 'sorgente non disponibile',
        denominator: { value: null, unit, source, window, status: 'non disponibile' },
        coverage: {
          snapshotId,
          coverageStart: null,
          coverageEnd: null,
          completeThrough: null,
          truncated: null,
          queried: false,
          status: 'sorgente non disponibile',
          unavailableReason: aggregate?.sourceUnavailableReason || 'sorgente non interrogata o non disponibile',
        },
        identity: { method: 'reconciliation-ledger', key: null, precision: 'non disponibile' },
      });
    }
    const partial = aggregate?.sourcePartial === true;
    return metricValue({
      value: partial && Number(value) === 0 ? null : value,
      unit,
      source,
      window,
      status: partial ? 'parziale' : Number(value) === 0 ? 'zero osservato' : 'observed',
      denominator: {
        value: partial ? null : value,
        unit,
        source,
        window,
        status: partial ? 'non provato' : 'provato',
      },
      coverage: {
        snapshotId,
        coverageStart: partial ? null : window.from,
        coverageEnd: partial ? null : window.to,
        completeThrough: partial ? null : window.to,
        truncated: partial,
      },
      identity: { method: 'reconciliation-ledger', key: null, precision: partial ? 'parziale' : 'event' },
      dedupe: { method: 'emission_id', removed: 0, unit, status: 'declared' },
    });
  };
  const bySurface = Object.fromEntries(surfaces.map((surface) => {
    const ledger = aggregate?.surfaceLedger?.[surface] || {
      rawObserved: 0,
      observed: 0,
      attributed: 0,
      residualTotal: 0,
      technicalDuplicatesRemoved: 0,
      invariant: true,
      rawInvariant: true,
      residuals: {},
    };
    return [surface, {
      rawObserved: metric(ledger.rawObserved, ledger.unit || defaultUnit),
      observed: metric(ledger.observed, ledger.unit || defaultUnit),
      attributed: metric(ledger.attributed, ledger.unit || defaultUnit),
      residualTotal: metric(ledger.residualTotal, ledger.unit || defaultUnit),
      technicalDuplicatesRemoved: metric(ledger.technicalDuplicatesRemoved, ledger.unit || defaultUnit),
      invariant: ledger.invariant,
      rawInvariant: ledger.rawInvariant,
      residuals: Object.fromEntries(Object.entries(ledger.residuals || {}).map(([reason, count]) => [reason, metric(count, ledger.unit || defaultUnit)])),
    }];
  }));
  return {
    rawObserved: metric(aggregate?.rawObserved || 0),
    observed: metric(aggregate?.observed || 0),
    attributed: metric(aggregate?.attributed || 0),
    residualTotal: metric(aggregate?.residualTotal || 0),
    technicalDuplicatesRemoved: metric(aggregate?.technicalDuplicatesRemoved || 0),
    invariant: aggregate?.invariant === true,
    rawInvariant: aggregate?.rawInvariant === true,
    bySurface,
  };
}

function d18MergeResiduals(target, aggregate, source) {
  const residuals = { ...(aggregate?.residuals || {}) };
  for (const [reason, count] of Object.entries(aggregate?.diagnosticResiduals || {})) {
    residuals[reason] = (residuals[reason] || 0) + count;
  }
  for (const [reason, count] of Object.entries(residuals)) {
    const key = `${source}:${reason}`;
    target[key] = { source, reason, count: (target[key]?.count || 0) + count };
  }
  if (aggregate?.technicalDuplicatesRemoved) {
    const key = `${source}:technical_duplicate`;
    target[key] = { source, reason: 'technical_duplicate', count: (target[key]?.count || 0) + aggregate.technicalDuplicatesRemoved };
  }
}

function d18SerializeCompany(state, {
  requestedWindow,
  historicalWindow,
  currentWindow,
  ga4Source,
  posthogSource,
  applicationsSource,
  deliverySource,
  snapshotId,
  historicalDedupeRemoved,
  currentDedupeRemoved,
  applicationEvidence,
} = {}) {
  const metrics = d18MetricsForStats(state.phases.historical, state.phases.current, {
    requestedWindow,
    historicalWindow,
    currentWindow,
    ga4Source,
    posthogSource,
    snapshotId,
    historicalDedupeRemoved,
    currentDedupeRemoved,
  });
  const appByJob = applicationEvidence?.byCompany?.get(state.companyKey) || new Map();
  const companyApplicationStats = { submitted: 0, forwarded: 0, delivered: 0, failed: 0, undelivered: 0 };
  if (applicationEvidence?.supplied) {
    for (const jobStats of appByJob.values()) {
      for (const key of ['submitted', 'forwarded', 'delivered', 'failed', 'undelivered']) companyApplicationStats[key] += jobStats[key] || 0;
    }
  }
  const companyApplications = d18ApplicationMetricsForJob(
    applicationEvidence?.supplied ? companyApplicationStats : null,
    {
      window: requestedWindow,
      snapshotId,
      applicationsSource,
      deliverySource,
      supplied: applicationEvidence?.supplied === true,
    },
  );
  const ads = [...state.ads.values()].sort((left, right) => left.job.id.localeCompare(right.job.id)).map((ad) => {
    const adMetrics = d18MetricsForStats(ad.phases.historical, ad.phases.current, {
      requestedWindow,
      historicalWindow,
      currentWindow,
      ga4Source,
      posthogSource,
      snapshotId,
      historicalDedupeRemoved,
      currentDedupeRemoved,
    });
    return {
      jobId: ad.job.id,
      canonicalSlug: canonicalJobSlug(ad.job),
      aliases: [...jobAliases(ad.job)].sort(),
      title: normalizeText(ad.job.title) || canonicalJobSlug(ad.job),
      statusAtEvent: ad.statusesAtEvent.size === 1 ? [...ad.statusesAtEvent][0] : ad.statusesAtEvent.size ? 'ambiguous' : 'unknown',
      currentStatus: d18CurrentStatus({}, ad.job),
      locale: ad.locales.size === 1 ? [...ad.locales][0] : ad.locales.size ? 'mixed' : 'unknown',
      metrics: {
        ...adMetrics,
        applications: d18ApplicationMetricsForJob(appByJob.get(ad.job.id), {
          window: requestedWindow,
          snapshotId,
          applicationsSource,
          deliverySource,
          supplied: applicationEvidence?.supplied === true,
        }),
      },
    };
  });
  const serializeBuckets = (map, key) => [...map.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([bucket, stats]) => ({
    [key]: bucket,
    metrics: d18MetricsForStats(stats.historical, stats.current, {
      requestedWindow,
      historicalWindow,
      currentWindow,
      ga4Source,
      posthogSource,
      snapshotId,
      historicalDedupeRemoved,
      currentDedupeRemoved,
    }),
  }));
  return {
    companyKey: state.companyKey,
    companyName: state.companyName,
    metrics,
    applications: companyApplications,
    byRegime: {
      historicalBackup: d18DirectMetricsForStats(state.phases.historical, {
        source: 'posthog',
        window: historicalWindow,
        sourceMeta: posthogSource,
        snapshotId,
        dedupeRemoved: historicalDedupeRemoved,
      }),
      currentPrimary: d18DirectMetricsForStats(state.phases.current, {
        source: 'ga4',
        window: currentWindow,
        sourceMeta: ga4Source,
        snapshotId,
        dedupeRemoved: currentDedupeRemoved,
      }),
    },
    byAd: ads,
    byLocale: serializeBuckets(state.byLocale, 'locale'),
    byStatus: serializeBuckets(state.byStatus, 'status'),
    bySponsored: serializeBuckets(state.bySponsored, 'class'),
    residuals: Object.values(state.residuals).sort((left, right) => `${left.source}:${left.reason}`.localeCompare(`${right.source}:${right.reason}`)).map((entry) => ({
      reason: entry.reason,
      count: d18ResidualMetric(entry.count, entry.source, requestedWindow, snapshotId),
    })),
  };
}

/** Build D18 from frozen rows and source manifests; no provider access/write occurs here. */
export function buildCumulativeInsightsPayload({
  requestedWindow,
  generatedAt,
  catalog,
  ga4Rows = [],
  posthogRows = [],
  ga4Source = {},
  posthogSource = {},
  applicationsSource = {},
  deliverySource = {},
  applicationRecords = undefined,
  deliveryRecords = [],
  dailyCoverage = [],
  snapshotId: requestedSnapshotId = null,
  queryHash: requestedQueryHash = null,
  catalogSha = null,
  buildSha = BUILD_SHA,
  sourceSnapshot = null,
  runMode = 'replay',
  primarySource = 'ga4',
  measurementWindow = null,
  evidenceWindow = null,
  ga4EvidenceSource = null,
  ga4EvidenceRows = null,
  validate = true,
} = {}) {
  const window = normalizeD18Window(requestedWindow, { kind: 'cumulative' });
  if (!generatedAt || !Number.isFinite(Date.parse(generatedAt))) throw new Error('D18 generatedAt is required and must be explicit');
  if (!catalog) throw new Error('D18 identity catalog is required');
  const windows = deriveD18Windows(window);
  const j0Time = Date.parse(D18_J0);
  const rawIdentityFrom = ga4Source?.identityCoverage?.firstCompleteIdentityAt;
  const parsedIdentityFrom = Date.parse(rawIdentityFrom || '');
  const identityFrom = Number.isFinite(parsedIdentityFrom)
    ? new Date(Math.max(j0Time, parsedIdentityFrom)).toISOString()
    : null;
  const historicalWindow = d18PhaseWindow(window, window.from, D18_J0);
  const currentWindow = d18PhaseWindow(window, identityFrom || D18_J0, window.to);
  const snapshotId = String(requestedSnapshotId || d18Sha256(d18StableJson({
    window,
    ga4: ga4Source?.snapshotId || ga4Source?.sourceSnapshot || null,
    posthog: posthogSource?.snapshotId || posthogSource?.sourceSnapshot || null,
  })));
  const historicalActive = Date.parse(window.from) < Math.min(Date.parse(window.to), j0Time);
  const currentStartTime = identityFrom ? Date.parse(identityFrom) : j0Time;
  const currentActive = Date.parse(window.to) > Math.max(Date.parse(window.from), currentStartTime);
  const historical = d18AggregateSourceRows(historicalActive ? posthogRows : [], {
    source: 'posthog',
    phase: 'historical',
    requestedWindow: historicalWindow,
    catalog,
    identityFrom: window.from,
    sourceMeta: posthogSource,
  });
  const current = d18AggregateSourceRows(currentActive ? ga4Rows : [], {
    source: 'ga4',
    phase: 'current',
    requestedWindow: window,
    catalog,
    identityFrom,
    sourceMeta: ga4Source,
  });
  const states = new Map();
  const mergeState = (aggregate) => {
    for (const [companyKey, incoming] of aggregate.states.entries()) {
      const state = d18StateFor(states, companyKey, () => d18CompanyState(companyKey, incoming.companyName));
      for (const phase of ['historical', 'current']) {
        for (const metric of D18_METRICS) {
          state.phases[phase].counts[metric] += incoming.phases[phase].counts[metric];
          if (incoming.phases[phase].present.has(metric)) state.phases[phase].present.add(metric);
          for (const identifier of incoming.phases[phase].identifiers) state.phases[phase].identifiers.add(identifier);
        }
      }
      for (const [jobId, incomingAd] of incoming.ads.entries()) {
        const ad = d18StateFor(state.ads, jobId, () => d18AdState(incomingAd.job));
        for (const phase of ['historical', 'current']) {
          for (const metric of D18_METRICS) {
            ad.phases[phase].counts[metric] += incomingAd.phases[phase].counts[metric];
            if (incomingAd.phases[phase].present.has(metric)) ad.phases[phase].present.add(metric);
            for (const identifier of incomingAd.phases[phase].identifiers) ad.phases[phase].identifiers.add(identifier);
          }
        }
        for (const value of incomingAd.locales) ad.locales.add(value);
        for (const value of incomingAd.statusesAtEvent) ad.statusesAtEvent.add(value);
        for (const value of incomingAd.sponsored) ad.sponsored.add(value);
      }
      const mergeBuckets = (target, incomingMap) => {
        for (const [bucket, incomingStats] of incomingMap.entries()) {
          const bucketState = d18BucketStats(target, bucket);
          for (const phase of ['historical', 'current']) {
            for (const metric of D18_METRICS) {
              bucketState[phase].counts[metric] += incomingStats[phase].counts[metric];
              if (incomingStats[phase].present.has(metric)) bucketState[phase].present.add(metric);
              for (const identifier of incomingStats[phase].identifiers) bucketState[phase].identifiers.add(identifier);
            }
          }
        }
      };
      mergeBuckets(state.byLocale, incoming.byLocale);
      mergeBuckets(state.byStatus, incoming.byStatus);
      mergeBuckets(state.bySponsored, incoming.bySponsored);
      for (const [key, entry] of Object.entries(incoming.residuals)) {
        state.residuals[key] = {
          source: entry.source,
          reason: entry.reason,
          count: (state.residuals[key]?.count || 0) + entry.count,
        };
      }
    }
  };
  mergeState(historical);
  mergeState(current);
  for (const [companyKey, companyName] of catalog.companyNameByKey.entries()) {
    d18StateFor(states, companyKey, () => d18CompanyState(companyKey, companyName));
  }
  const applicationEvidence = d18AggregateApplications(applicationRecords, deliveryRecords, {
    window,
    catalog,
    applicationsSource,
  });
  for (const [companyKey, byJob] of applicationEvidence.byCompany.entries()) {
    const state = d18StateFor(states, companyKey, () => d18CompanyState(companyKey, catalog.companyNameByKey.get(companyKey) || companyKey));
    for (const jobId of byJob.keys()) {
      const job = catalog.jobsById.get(jobId);
      if (job) d18StateFor(state.ads, jobId, () => d18AdState(job));
    }
  }
  const residualMap = {};
  d18MergeResiduals(residualMap, historical, 'posthog');
  d18MergeResiduals(residualMap, current, 'ga4');
  for (const [reason, count] of Object.entries(applicationEvidence.residuals)) {
    const key = `firestore:applications:${reason}`;
    residualMap[key] = { source: 'firestore:applications', reason, count };
  }
  for (const [reason, count] of Object.entries(applicationEvidence.diagnosticResiduals || {})) {
    const key = `firestore:applications:${reason}`;
    residualMap[key] = { source: 'firestore:applications', reason, count: (residualMap[key]?.count || 0) + count };
  }
  const regimes = buildD18SourceRegimes({
    requestedWindow: window,
    snapshotId,
    ga4: ga4Source,
    posthog: posthogSource,
    applications: applicationsSource,
    delivery: deliverySource,
  });
  const globalHistorical = d18EmptyStats();
  const globalCurrent = d18EmptyStats();
  for (const metric of D18_METRICS) {
    globalHistorical.counts[metric] = [...historical.states.values()].reduce((sum, state) => sum + state.phases.historical.counts[metric], 0);
    globalCurrent.counts[metric] = [...current.states.values()].reduce((sum, state) => sum + state.phases.current.counts[metric], 0);
    if ([...historical.states.values()].some((state) => state.phases.historical.present.has(metric))) globalHistorical.present.add(metric);
    if ([...current.states.values()].some((state) => state.phases.current.present.has(metric))) globalCurrent.present.add(metric);
  }
  for (const state of historical.states.values()) for (const id of state.phases.historical.identifiers) globalHistorical.identifiers.add(id);
  for (const state of current.states.values()) for (const id of state.phases.current.identifiers) globalCurrent.identifiers.add(id);
  const periodMetrics = d18MetricsForStats(globalHistorical, globalCurrent, {
    requestedWindow: window,
    historicalWindow,
    currentWindow,
    ga4Source,
    posthogSource,
    snapshotId,
    historicalDedupeRemoved: historical.technicalDuplicatesRemoved,
    currentDedupeRemoved: current.technicalDuplicatesRemoved,
  });
  const companies = [...states.values()].sort((left, right) => left.companyKey.localeCompare(right.companyKey)).map((state) => d18SerializeCompany(state, {
    requestedWindow: window,
    historicalWindow,
    currentWindow,
    ga4Source,
    posthogSource,
    applicationsSource,
    deliverySource,
    snapshotId,
    historicalDedupeRemoved: historical.technicalDuplicatesRemoved,
    currentDedupeRemoved: current.technicalDuplicatesRemoved,
    applicationEvidence,
  }));
  const sourceQueryHashes = {
    ga4: ga4Source?.queryHash || ga4Source?.sourceCoverage?.queryHash || ga4Source?.coverage?.queryHash || null,
    posthog: posthogSource?.queryHash || posthogSource?.sourceCoverage?.queryHash || posthogSource?.coverage?.queryHash || null,
  };
  const queryHash = requestedQueryHash || (Object.values(sourceQueryHashes).every((value) => typeof value === 'string' && value)
    ? d18Sha256(d18StableJson({ requestedWindow: window, ...sourceQueryHashes }))
    : null);
  const evidence = buildD18RunEvidence({
    requestedWindow: window,
    measurementWindow: measurementWindow || window,
    evidenceWindow: evidenceWindow || measurementWindow || window,
    runMode,
    primarySource,
    ga4Source,
    ga4Rows,
    ga4EvidenceSource,
    ga4EvidenceRows,
    posthogSource,
    posthogRows,
  });
  const payload = {
    schemaVersion: D18_SCHEMA_VERSION,
    metricVersion: D18_METRIC_VERSION,
    snapshotId,
    generatedAt,
    requestedWindow: window,
    cutoff: window.to,
    windows,
    evidence,
    sourceRegimes: regimes,
    coverageMatrix: buildCoverageMatrix({ requestedWindow: window, daily: dailyCoverage }),
    periodTotal: { ...periodMetrics.adViews, metrics: periodMetrics },
    companies,
    globalResiduals: Object.values(residualMap).sort((left, right) => `${left.source}:${left.reason}`.localeCompare(`${right.source}:${right.reason}`)).map((entry) => ({
      reason: entry.reason,
      count: d18ResidualMetric(entry.count, entry.source, window, snapshotId),
    })),
    reconciliation: {
      ga4: d18SerializeReconciliation(current, 'ga4', window, snapshotId),
      posthog: d18SerializeReconciliation(historical, 'posthog', window, snapshotId),
      applications: d18SerializeReconciliation(
        applicationEvidence,
        'firestore:applications',
        window,
        snapshotId,
        ['submitted', 'forwarded', 'delivered', 'failed'],
      ),
    },
    provenance: {
      snapshotId,
      queryHash,
      catalogSha: catalogSha || catalog.identityCatalogSha || null,
      buildSha: buildSha || null,
      sourceSnapshot: sourceSnapshot || {
        ga4: ga4Source?.sourceSnapshot || ga4Source?.snapshotId || ga4Source?.sourceCoverage?.snapshotId || ga4Source?.coverage?.snapshotId || null,
        posthog: posthogSource?.sourceSnapshot || posthogSource?.snapshotId || posthogSource?.sourceCoverage?.snapshotId || posthogSource?.coverage?.snapshotId || null,
        applications: applicationsSource?.sourceSnapshot || applicationsSource?.snapshotId || applicationsSource?.sourceCoverage?.snapshotId || applicationsSource?.coverage?.snapshotId || null,
        delivery: deliverySource?.sourceSnapshot || deliverySource?.snapshotId || deliverySource?.sourceCoverage?.snapshotId || deliverySource?.coverage?.snapshotId || null,
      },
      limitState: D18_LIMIT_STATE,
    },
  };
  if (validate) {
    const validation = validateD18Payload(payload);
    if (!validation.ok) throw new Error(`invalid D18 payload: ${validation.errors.join('; ')}`);
  }
  return payload;
}

async function hogql(query) {
  const apiKey = process.env.POSTHOG_PERSONAL_API_KEY;
  const projectId = process.env.POSTHOG_PROJECT_ID;
  const host = (process.env.POSTHOG_HOST || 'https://eu.posthog.com').replace(/\/$/, '');
  if (!apiKey || !projectId) throw new Error('no POSTHOG_PERSONAL_API_KEY / POSTHOG_PROJECT_ID');
  const response = await fetch(`${host}/api/projects/${projectId}/query/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }),
  });
  if (!response.ok) throw new Error(`posthog ${response.status}: ${(await response.text()).slice(0, 200)}`);
  return (await response.json()).results || [];
}

function hogqlDate(iso) {
  return String(iso).replace('T', ' ').replace(/\.\d{3}Z$/, '');
}

// Every grouped event row needs a cursor discriminator that cannot be empty.
// PostHog installations expose the identity in different places, so prefer
// the stable provider ids and fall back to the complete grouped identity.
const EVENT_KEY_EXPRESSION = [
  'coalesce(',
  "nullIf(toString(properties.$insert_id), ''),",
  "nullIf(toString(properties.$event_id), ''),",
  "nullIf(toString(uuid), ''),",
  "concat(toString(timestamp), '|', toString(event), '|',",
  "coalesce(toString(properties.$pathname), ''), '|',",
  "coalesce(toString(properties.job_slug), ''), '|',",
  "coalesce(toString(properties.job_id), ''), '|',",
  "coalesce(toString(properties.publisher_job_id), ''), '|',",
  "coalesce(toString(properties.employer_key), ''), '|',",
  "coalesce(toString(properties.item_id), ''), '|',",
  "coalesce(toString(properties.content_type), ''), '|',",
  "coalesce(toString(properties.emission_id), ''))",
  ')',
].join(' ');

const EVENT_CURSOR_TIMESTAMP_INDEX = 16;
const EVENT_CURSOR_FIELDS = [
  { name: 'event', index: 17, alias: 'cursor_event', expression: 'toString(event)', objectKeys: ['cursor_event', 'event'] },
  { name: 'week', index: 18, alias: 'cursor_week', expression: 'toString(toStartOfWeek(timestamp))', objectKeys: ['cursor_week', 'week'] },
  { name: 'path', index: 19, alias: 'cursor_path', expression: "coalesce(toString(properties.$pathname), '')", objectKeys: ['cursor_path', 'path'] },
  { name: 'jobSlug', index: 20, alias: 'cursor_job_slug', expression: "coalesce(toString(properties.job_slug), '')", objectKeys: ['cursor_job_slug', 'jobSlug', 'job_slug'] },
  { name: 'jobId', index: 21, alias: 'cursor_job_id', expression: "coalesce(toString(properties.job_id), '')", objectKeys: ['cursor_job_id', 'jobId', 'job_id'] },
  { name: 'providerId', index: 22, alias: 'cursor_provider_id', expression: "coalesce(toString(properties.publisher_job_id), '')", objectKeys: ['cursor_provider_id', 'providerId', 'provider_id'] },
  { name: 'employerKey', index: 23, alias: 'cursor_employer_key', expression: "coalesce(toString(properties.employer_key), '')", objectKeys: ['cursor_employer_key', 'employerKey', 'employer_key'] },
  { name: 'itemId', index: 24, alias: 'cursor_item_id', expression: "coalesce(toString(properties.item_id), '')", objectKeys: ['cursor_item_id', 'itemId', 'item_id'] },
  { name: 'contentType', index: 25, alias: 'cursor_content_type', expression: "coalesce(toString(properties.content_type), '')", objectKeys: ['cursor_content_type', 'contentType', 'content_type'] },
  { name: 'emissionId', index: 26, alias: 'cursor_emission_id', expression: "coalesce(toString(properties.emission_id), '')", objectKeys: ['cursor_emission_id', 'emissionId', 'emission_id'] },
  { name: 'eventKey', index: 27, alias: 'cursor_event_key', expression: EVENT_KEY_EXPRESSION, objectKeys: ['cursor_event_key', 'eventKey', 'event_key'] },
];

function hogqlString(value) {
  return "'" + String(value).replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'";
}

function hogqlTimestamp(value) {
  const match = String(value ?? '').trim().match(
    /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/,
  );
  if (!match) throw new Error('invalid PostHog cursor timestamp');
  const [, datePart, hour, minute, second, rawFraction = '', zone = ''] = match;
  const fraction = rawFraction.slice(0, 6).padEnd(6, '0');
  if (!zone || zone === 'Z') return `${datePart} ${hour}:${minute}:${second}.${fraction}`;

  const sign = zone[0] === '+' ? 1 : -1;
  const offsetDigits = zone.slice(1).replace(':', '');
  const offsetHours = Number(offsetDigits.slice(0, 2));
  const offsetMinutes = Number(offsetDigits.slice(2, 4));
  if (offsetHours > 23 || offsetMinutes > 59) throw new Error('invalid PostHog cursor timestamp offset');
  const [year, month, day] = datePart.split('-').map(Number);
  const base = Date.UTC(year, month - 1, day, Number(hour), Number(minute), Number(second));
  if (!Number.isFinite(base)) throw new Error('invalid PostHog cursor timestamp');
  const utc = new Date(base - sign * (offsetHours * 60 + offsetMinutes) * 60_000);
  const pad = (number) => String(number).padStart(2, '0');
  return `${utc.getUTCFullYear()}-${pad(utc.getUTCMonth() + 1)}-${pad(utc.getUTCDate())} `
    + `${pad(utc.getUTCHours())}:${pad(utc.getUTCMinutes())}:${pad(utc.getUTCSeconds())}.${fraction}`;
}

function cursorFieldValue(row, field) {
  if (Array.isArray(row)) return row[field.index];
  for (const key of field.objectKeys) {
    if (row?.[key] !== undefined && row?.[key] !== null) return row[key];
  }
  return undefined;
}

function eventCursorFromRow(row) {
  const timestamp = Array.isArray(row)
    ? row[EVENT_CURSOR_TIMESTAMP_INDEX]
    : row?.cursorTimestamp ?? row?.cursor_timestamp ?? row?.timestamp;
  const values = EVENT_CURSOR_FIELDS.map((field) => [field.name, cursorFieldValue(row, field)]);
  const eventKey = values.find(([name]) => name === 'eventKey')?.[1];
  if (
    timestamp == null
    || timestamp === ''
    || values.some(([, value]) => value == null)
    || eventKey === ''
  ) return null;
  return {
    timestamp: String(timestamp),
    ...Object.fromEntries(values.map(([name, value]) => [name, String(value)])),
  };
}

function compareCursorText(left, right) {
  return Buffer.from(String(left), 'utf8').compare(Buffer.from(String(right), 'utf8'));
}

function compareEventCursors(left, right) {
  const timestampResult = compareCursorText(hogqlTimestamp(left.timestamp), hogqlTimestamp(right.timestamp));
  if (timestampResult !== 0) return timestampResult;
  for (const field of EVENT_CURSOR_FIELDS) {
    const result = compareCursorText(left[field.name], right[field.name]);
    if (result !== 0) return result;
  }
  return 0;
}

function eventCursorFilter(cursor, cursorTimestamp) {
  const clauses = EVENT_CURSOR_FIELDS.map((field, index) => {
    const equalPrefix = EVENT_CURSOR_FIELDS
      .slice(0, index)
      .map((prefix) => `${prefix.expression} = ${hogqlString(cursor[prefix.name])}`)
      .join('\n        AND ');
    return `${equalPrefix ? equalPrefix + '\n        AND ' : ''}${field.expression} > ${hogqlString(cursor[field.name])}`;
  });
  return '\n      AND (\n        timestamp > ' + cursorTimestamp
    + '\n        OR (timestamp = ' + cursorTimestamp
    + '\n          AND (\n            ' + clauses.join('\n            OR ')
    + '\n          )\n        )\n      )';
}

function eventSelect(window, cursor = null) {
  const from = hogqlDate(window.from);
  const to = hogqlDate(window.to);
  const cursorTimestamp = cursor
    ? 'toDateTime64(' + hogqlString(hogqlTimestamp(cursor.timestamp)) + ', 6)'
    : null;
  const cursorFilter = cursor
    ? eventCursorFilter(cursor, cursorTimestamp)
    : '';
  const cursorSelect = EVENT_CURSOR_FIELDS
    .map((field) => `${field.expression} AS ${field.alias}`)
    .join(',\n      ');
  const cursorOrder = EVENT_CURSOR_FIELDS.map((field) => field.alias).join(', ');
  return `
    SELECT
      '' AS unused_cursor_slot,
      event,
      toString(toStartOfWeek(timestamp)) AS week,
      coalesce(toString(properties.$pathname), '') AS path,
      coalesce(toString(properties.job_slug), '') AS job_slug,
      coalesce(toString(properties.job_id), '') AS job_id,
      coalesce(toString(properties.publisher_job_id), '') AS provider_id,
      coalesce(toString(properties.employer_key), '') AS employer_key,
      coalesce(toString(properties.item_id), '') AS item_id,
      coalesce(toString(properties.content_type), '') AS content_type,
      count() AS observed,
      count(DISTINCT person_id) AS persons,
      count(DISTINCT properties.$session_id) AS sessions,
      countIf(event IN ('$pageview', 'pageview')) AS views,
      countIf(event = 'job_apply' OR (event = 'select_content' AND properties.content_type IN ('job_board_apply','job_board_apply_header_logo','job_board_apply_header_title'))) AS clicks,
      coalesce(toString(properties.emission_id), '') AS emission_id,
      toString(timestamp) AS timestamp,
      ${cursorSelect}
    FROM events
    WHERE timestamp >= toDateTime('${from}') AND timestamp < toDateTime('${to}')${cursorFilter}
    GROUP BY event, week, path, job_slug, job_id, provider_id,
             employer_key, item_id, content_type, emission_id, timestamp,
             ${EVENT_KEY_EXPRESSION}
    ORDER BY cursor_timestamp, ${cursorOrder}
  `.trim();
}

function eventCountSelect(window) {
  return `
    SELECT count() AS total
    FROM events
    WHERE timestamp >= toDateTime('${hogqlDate(window.from)}')
      AND timestamp < toDateTime('${hogqlDate(window.to)}')
  `.trim();
}

function readPostHogCountResult(rows, label) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`posthog ${label} count response unavailable`);
  }
  const first = rows[0];
  const raw = Array.isArray(first) ? first[0] : first?.total;
  if (raw === undefined || raw === null || raw === '') {
    throw new Error(`posthog ${label} count response invalid`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error(`posthog ${label} count response invalid`);
  }
  return {
    count: Math.max(0, Math.trunc(value)),
    response: 'present',
    rawRows: rows.length,
  };
}

export async function queryEventRows(window, { query: runQuery = hogql, pageSize = EVENT_QUERY_PAGE_SIZE } = {}) {
  const baseQuery = eventSelect(window);
  const queryHash = sha256(baseQuery);
  const [countRows, sourceCountRows] = await Promise.all([
    runQuery('SELECT count() AS total FROM (' + baseQuery + ')'),
    runQuery(eventCountSelect(window)),
  ]);
  const groupedCount = readPostHogCountResult(countRows, 'grouped');
  const sourceCount = readPostHogCountResult(sourceCountRows, 'source');
  const groupedRowsBeforeCut = groupedCount.count;
  const sourceObserved = sourceCount.count;
  const rows = [];
  let pages = 0;
  let cursor = null;
  while (true) {
    const pageRows = await runQuery(eventSelect(window, cursor) + ' LIMIT ' + pageSize);
    rows.push(...pageRows);
    pages += 1;
    if (!pageRows.length) break;
    const nextCursor = eventCursorFromRow(pageRows.at(-1));
    if (!nextCursor) throw new Error('posthog page missing keyset cursor');
    if (cursor && compareEventCursors(nextCursor, cursor) <= 0) {
      throw new Error('posthog keyset cursor did not advance');
    }
    cursor = nextCursor;
    if (groupedRowsBeforeCut > 0 && rows.length >= groupedRowsBeforeCut) break;
    if (groupedRowsBeforeCut === 0 && pageRows.length < pageSize) break;
  }
  const truncated = rows.length < groupedRowsBeforeCut;
  const returnedObserved = rows.reduce((sum, row) => sum + Math.max(0, numberOr(Array.isArray(row) ? row[10] : row.observed, 1)), 0);
  return {
    rows,
    coverage: {
      pageSize,
      totalRows: groupedRowsBeforeCut,
      groupRowsBeforeCut: groupedRowsBeforeCut,
      totalBeforeCut: sourceObserved,
      rowsReturned: rows.length,
      returned: returnedObserved,
      returnedRows: rows.length,
      pages,
      truncated,
      queryHash,
      snapshotId: sha256(`${queryHash}:${window.from}:${window.to}`),
      sourceObserved,
      sourceResponse: sourceCount.response,
      sourceResponseRows: sourceCount.rawRows,
      groupedResponse: groupedCount.response,
      groupedResponseRows: groupedCount.rawRows,
    },
  };
}

/** Do not hand a partial event snapshot to the document builder. */
export function assertCompleteEventCoverage(coverage) {
  if (!coverage || typeof coverage !== 'object' || Array.isArray(coverage)) {
    throw new Error('employer insights event query coverage unavailable');
  }
  if (coverage?.truncated) {
    throw new Error(
      `employer insights event query truncated (${coverage.rowsReturned ?? 0}/${coverage.totalRows ?? 0} grouped rows)`,
    );
  }
  if (coverage.truncated !== false) {
    throw new Error('employer insights event query completeness is not proven');
  }
  const rowsReturned = coverage.rowsReturned;
  const totalRows = coverage.totalRows;
  if (!Number.isSafeInteger(rowsReturned) || rowsReturned < 0
    || !Number.isSafeInteger(totalRows) || totalRows < 0) {
    throw new Error('employer insights event query row coverage is unavailable');
  }
  if (rowsReturned !== totalRows) {
    throw new Error(`employer insights event query incomplete (${rowsReturned}/${totalRows} grouped rows)`);
  }
}

const GA4_INSIGHTS_EVENTS = ['page_view', 'job_apply'];

// GA4 date dimensions use the property's local calendar, not UTC. A D18
// window can therefore cross a UTC date boundary without changing its GA4 day.
function ga4DateForValue(value, label) {
  if (value === null || value === undefined) throw new Error(`GA4 ${label} is not a valid date`);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new Error(`GA4 ${label} is not a valid date`);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: GA4_REPORT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(parsed);
  const fields = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
  if (!fields.year || !fields.month || !fields.day) throw new Error(`GA4 ${label} is not a valid date`);
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function ga4DateForWindowEnd(window) {
  const end = Date.parse(window?.to ?? '');
  if (!Number.isFinite(end)) throw new Error('GA4 window.to is not a valid date');
  const [year, month, day] = ga4DateForValue(new Date(end), 'window.to').split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day) - DAY_MS).toISOString().slice(0, 10);
}

function ga4DimensionValue(row, index) {
  const cell = row?.dimensionValues?.[index];
  const value = cell && typeof cell === 'object' ? cell.value : cell;
  return value === '(not set)' || value === '(other)' ? '' : normalizeText(value);
}

function ga4MetricValue(row, index) {
  const cell = row?.metricValues?.[index];
  const value = cell && typeof cell === 'object' ? cell.value : cell;
  return Math.max(0, numberOr(value, 0));
}

function ga4DayTimestamp(value) {
  const compact = String(value || '').replaceAll('-', '');
  if (!/^\d{8}$/.test(compact)) throw new Error(`GA4 row has invalid date: ${value || '<missing>'}`);
  return `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}T00:00:00.000Z`;
}

function exactGa4EventExpression(eventName) {
  return {
    filter: {
      fieldName: 'eventName',
      stringFilter: { value: eventName, matchType: 'EXACT' },
    },
  };
}

/**
 * Keep the GA4 report contract in one place. `pagePath` is intentional: the
 * static gtag pageview has no custom employer parameters, so the existing
 * explicit route aliases can still attribute that signal without guessing.
 * `emission_id` is requested for the D18 artifact's primary GA4 report and
 * live evidence probe. Ordinary employer snapshots keep the supported
 * dimension set, while the D18 path can fail closed until the custom
 * dimension is registered and populated.
 */
export function buildGa4EventQueryBody(window, {
  limit = GA4_EVENT_QUERY_PAGE_SIZE,
  offset = 0,
  includeEmissionId = false,
  includeCurrentDate = false,
} = {}) {
  const startDate = ga4DateForValue(window?.from, 'window.from');
  // Settled reports stop at the previous property-local day. The live D18
  // identity probe is the one deliberate exception: it must be able to see
  // events emitted after today's deploy, even while today's report is still
  // open. Pagination and missing-emission checks remain fail-closed below.
  const endDate = includeCurrentDate
    ? ga4DateForValue(window?.to, 'window.to')
    : ga4DateForWindowEnd(window);
  if (Date.parse(`${startDate}T00:00:00.000Z`) >= Date.parse(`${endDate}T00:00:00.000Z`) + DAY_MS) {
    throw new Error('GA4 window has no complete date');
  }
  const dimensions = [
    { name: 'date' },
    { name: 'eventName' },
    { name: 'customEvent:employer_key' },
    { name: 'customEvent:job_slug' },
    { name: 'pagePath' },
    ...(includeEmissionId ? [{ name: 'customEvent:emission_id' }] : []),
  ];
  return {
    dateRanges: [{ startDate, endDate }],
    dimensions,
    metrics: [
      { name: 'eventCount' },
      { name: 'totalUsers' },
      { name: 'sessions' },
    ],
    dimensionFilter: {
      orGroup: { expressions: GA4_INSIGHTS_EVENTS.map(exactGa4EventExpression) },
    },
    orderBys: [
      { dimension: { dimensionName: 'date' } },
      { dimension: { dimensionName: 'eventName' } },
      { dimension: { dimensionName: 'customEvent:employer_key' } },
      { dimension: { dimensionName: 'customEvent:job_slug' } },
      { dimension: { dimensionName: 'pagePath' } },
      ...(includeEmissionId ? [{ dimension: { dimensionName: 'customEvent:emission_id' } }] : []),
    ],
    limit,
    offset,
  };
}

/** Convert one GA4 row into the event shape consumed by the shared aggregator. */
export function normalizeGa4EventRows(rows = [], { includeEmissionId = false } = {}) {
  return rows.map((row) => {
    const event = ga4DimensionValue(row, 1);
    if (!GA4_INSIGHTS_EVENTS.includes(event)) throw new Error(`GA4 row has unsupported event: ${event || '<missing>'}`);
    const timestamp = ga4DayTimestamp(ga4DimensionValue(row, 0));
    const observed = ga4MetricValue(row, 0);
    return {
      event,
      timestamp,
      week: weekStart(timestamp),
      path: ga4DimensionValue(row, 4),
      jobSlug: ga4DimensionValue(row, 3),
      jobId: '',
      providerId: '',
      employerKey: ga4DimensionValue(row, 2),
      itemId: '',
      contentType: '',
      views: event === 'page_view' ? observed : 0,
      clicks: event === 'job_apply' ? observed : 0,
      observed,
      persons: ga4MetricValue(row, 1),
      sessions: ga4MetricValue(row, 2),
      emissionId: includeEmissionId ? ga4DimensionValue(row, 5) : '',
    };
  });
}

function nextGa4CalendarDay(day) {
  const [year, month, date] = String(day).split('-').map(Number);
  if (![year, month, date].every(Number.isInteger)) return null;
  return new Date(Date.UTC(year, month - 1, date) + DAY_MS).toISOString().slice(0, 10);
}

/**
 * Find the first calendar day of a complete forward-only emission_id suffix.
 * GA4 custom dimensions are not backfilled: an incomplete historical day is
 * therefore removable only as a whole. Missing identity after the frontier
 * remains a real blocker and returns null instead of being silently trimmed.
 */
export function findFirstCompleteGa4IdentityAt(rows = [], window) {
  const windowFrom = Date.parse(window?.from || '');
  const windowTo = Date.parse(window?.to || '');
  if (!Number.isFinite(windowFrom) || !Number.isFinite(windowTo) || windowFrom >= windowTo) return null;

  const byDay = new Map();
  for (const row of rows) {
    const timestamp = Date.parse(row?.timestamp || '');
    const observed = Math.max(0, numberOr(row?.observed, 0));
    if (!Number.isFinite(timestamp) || timestamp < windowFrom || timestamp >= windowTo || observed <= 0) continue;
    const day = ga4DateForValue(row.timestamp, 'row.timestamp');
    const bucket = byDay.get(day) || { observed: 0, missing: 0 };
    bucket.observed += observed;
    if (!normalizeText(row?.emissionId)) bucket.missing += observed;
    byDay.set(day, bucket);
  }

  const observedDays = [...byDay.keys()].sort();
  if (!observedDays.length) return null;
  const incompleteDays = observedDays.filter((day) => byDay.get(day).missing > 0);
  if (!incompleteDays.length) return new Date(windowFrom).toISOString();

  const frontierDay = nextGa4CalendarDay(incompleteDays.at(-1));
  if (!frontierDay) return null;
  const frontierTime = Date.parse(`${frontierDay}T00:00:00.000Z`);
  if (!Number.isFinite(frontierTime) || frontierTime >= windowTo) return null;

  const suffixDays = observedDays.filter((day) => day >= frontierDay);
  const suffixObserved = suffixDays.reduce((sum, day) => sum + byDay.get(day).observed, 0);
  if (!suffixObserved || suffixDays.some((day) => byDay.get(day).missing > 0)) return null;
  return new Date(Math.max(windowFrom, frontierTime)).toISOString();
}

/**
 * Read the complete selected GA4 event set. GA4 paginates with offset rather
 * than the PostHog keyset used above; rowCount and the data-loss marker are
 * retained so a high-cardinality `(other)`/short page fails closed.
 */
export async function queryGa4EventRows(
  window,
  {
    token,
    propertyId,
    report = runGa4Report,
    pageSize = GA4_EVENT_QUERY_PAGE_SIZE,
    includeEmissionId = false,
    includeCurrentDate = false,
  } = {},
) {
  if (!token) throw new Error('GA4 service-account token is required');
  if (!Number.isInteger(pageSize) || pageSize <= 0 || pageSize > GA4_EVENT_QUERY_PAGE_SIZE) {
    throw new Error(`GA4 pageSize must be an integer between 1 and ${GA4_EVENT_QUERY_PAGE_SIZE}`);
  }
  const firstBody = buildGa4EventQueryBody(window, {
    limit: pageSize,
    offset: 0,
    includeEmissionId,
    includeCurrentDate,
  });
  const queryHash = sha256(stableJson({ ...firstBody, offset: 0 }));
  const rows = [];
  let totalRows = null;
  let offset = 0;
  let pages = 0;
  let dataLossFromOtherRow = false;
  let returned = 0;
  let identityRows = 0;
  let identityObserved = 0;
  let emissionRows = 0;
  let emissionIdObserved = 0;

  while (true) {
    const data = await report({
      token,
      propertyId,
      body: { ...firstBody, offset },
    });
    const reportedRows = Number(data?.rowCount);
    if (Number.isFinite(reportedRows) && reportedRows >= 0) {
      if (totalRows !== null && totalRows !== reportedRows) {
        throw new Error(`GA4 rowCount changed during pagination: ${totalRows} → ${reportedRows}`);
      }
      totalRows = Math.trunc(reportedRows);
    }
    dataLossFromOtherRow ||= data?.metadata?.dataLossFromOtherRow === true;
    const pageRows = Array.isArray(data?.rows) ? data.rows : [];
    for (const row of normalizeGa4EventRows(pageRows, { includeEmissionId })) {
      rows.push(row);
      returned += row.observed;
      if (row.employerKey) {
        identityRows += 1;
        identityObserved += row.observed;
      }
      if (row.emissionId) {
        emissionRows += 1;
        emissionIdObserved += row.observed;
      }
    }
    pages += 1;
    offset += pageRows.length;

    if (!pageRows.length) break;
    if (totalRows !== null && offset >= totalRows) break;
    if (totalRows === null && pageRows.length < pageSize) break;
  }

  totalRows ??= offset;
  const firstCompleteIdentityAt = includeEmissionId
    ? findFirstCompleteGa4IdentityAt(rows, window)
    : undefined;
  return {
    rows,
    coverage: {
      pageSize,
      totalRows,
      groupRowsBeforeCut: totalRows,
      totalBeforeCut: returned,
      rowsReturned: rows.length,
      returned,
      returnedRows: rows.length,
      pages,
      truncated: dataLossFromOtherRow || rows.length < totalRows,
      dataLossFromOtherRow,
      identityRows,
      identityObserved,
      emissionIdDimensionRequested: includeEmissionId,
      emissionIdRows: emissionRows,
      emissionIdObserved,
      emissionIdMissingRows: Math.max(0, rows.length - emissionRows),
      emissionIdMissingObserved: Math.max(0, returned - emissionIdObserved),
      ...(includeEmissionId ? { firstCompleteIdentityAt } : {}),
      queryHash,
      snapshotId: sha256(`${queryHash}:${window.from}:${window.to}`),
      sourceObserved: returned,
    },
  };
}

/**
 * Scope the live emission proof to rows that can feed an Employer Insights
 * metric. Provider pagination/data-loss state is preserved and still blocks
 * the gate; only unrelated rows are excluded from the identity denominator.
 */
function scopeGa4EmissionEvidence(result, window) {
  const providerRows = Array.isArray(result?.rows) ? result.rows : [];
  const rows = providerRows.filter(isD18EvidenceRow);
  const coverage = result?.coverage || {};
  const observed = rows.reduce((sum, row) => sum + Math.max(0, numberOr(row?.observed, 0)), 0);
  const identityRows = rows.filter((row) => normalizeText(row?.employerKey));
  const identityObserved = identityRows.reduce((sum, row) => sum + Math.max(0, numberOr(row?.observed, 0)), 0);
  const emissionRows = rows.filter((row) => normalizeText(row?.emissionId));
  const emissionIdObserved = emissionRows.reduce((sum, row) => sum + Math.max(0, numberOr(row?.observed, 0)), 0);
  const providerQueryHash = String(coverage.queryHash || '');
  const providerSnapshotId = String(coverage.snapshotId || '');

  return {
    ...result,
    rows,
    coverage: {
      ...coverage,
      selection: 'employer-insights',
      providerRowsReturned: providerRows.length,
      providerTotalRows: coverage.totalRows ?? providerRows.length,
      providerObserved: coverage.sourceObserved ?? coverage.returned ?? null,
      totalRows: rows.length,
      groupRowsBeforeCut: rows.length,
      totalBeforeCut: observed,
      rowsReturned: rows.length,
      returned: observed,
      returnedRows: rows.length,
      sourceObserved: observed,
      identityRows: identityRows.length,
      identityObserved,
      emissionIdDimensionRequested: true,
      emissionIdRows: emissionRows.length,
      emissionIdObserved,
      emissionIdMissingRows: Math.max(0, rows.length - emissionRows.length),
      emissionIdMissingObserved: Math.max(0, observed - emissionIdObserved),
      firstCompleteIdentityAt: findFirstCompleteGa4IdentityAt(rows, window),
      queryHash: sha256(`${providerQueryHash}:employer-insights`),
      snapshotId: sha256(`${providerSnapshotId}:employer-insights`),
    },
  };
}

/**
 * Probe GA4 emission identity and, when necessary, re-query only the first
 * complete forward-only suffix. The narrowed query is authoritative: it
 * rechecks pagination and emission coverage instead of slicing a mixed report
 * in memory.
 */
export async function queryGa4EmissionEvidence(window, options = {}) {
  const queryOptions = { ...options, includeEmissionId: true };
  let firstCompleteIdentityAt;
  {
    const initial = scopeGa4EmissionEvidence(
      await queryGa4EventRows(window, queryOptions),
      window,
    );
    firstCompleteIdentityAt = initial.coverage?.firstCompleteIdentityAt;
    const firstCompleteTime = Date.parse(firstCompleteIdentityAt || '');
    const requestedFrom = Date.parse(window?.from || '');
    if (!Number.isFinite(firstCompleteTime) || !Number.isFinite(requestedFrom) || firstCompleteTime <= requestedFrom) {
      return { result: initial, window };
    }
  }

  const narrowedWindow = d18ReportWindow({
    from: firstCompleteIdentityAt,
    to: window.to,
    timezone: D18_TIMEZONE,
    inclusive: '[from,to)',
  });
  const narrowed = scopeGa4EmissionEvidence(
    await queryGa4EventRows(narrowedWindow, queryOptions),
    narrowedWindow,
  );
  return { result: narrowed, window: narrowedWindow };
}

function d18ReportWindow(window) {
  return normalizeD18Window({
    from: window.from,
    to: window.to,
    timezone: D18_TIMEZONE,
    inclusive: '[from,to)',
  }, { kind: 'cumulative' });
}

function d18CurrentEvidenceWindow(window) {
  const normalized = d18ReportWindow(window);
  const from = Math.max(Date.parse(normalized.from), Date.parse(D18_J0));
  const to = Date.parse(normalized.to);
  if (from >= to) return null;
  return d18ReportWindow({
    from: new Date(from).toISOString(),
    to: normalized.to,
    timezone: D18_TIMEZONE,
    inclusive: '[from,to)',
  });
}

/**
 * Probe the forward interval after the settled report cutoff. The report must
 * stay on settled GA4 days, while the first live identity proof must be
 * allowed to observe the next settled/provider-visible day after a deploy.
 * The evidence query remains fail-closed on missing IDs or incomplete rows.
 */
export function d18LiveEvidenceWindow(window, now = new Date()) {
  const normalized = d18ReportWindow(window);
  const nowTime = typeof now === 'string' ? Date.parse(now) : now?.getTime?.();
  const from = Math.max(Date.parse(normalized.to), Date.parse(D18_J0));
  if (!Number.isFinite(nowTime) || !Number.isFinite(from) || from >= nowTime) {
    return d18CurrentEvidenceWindow(normalized) || normalized;
  }
  return d18ReportWindow({
    from: new Date(from).toISOString(),
    to: new Date(nowTime).toISOString(),
    timezone: D18_TIMEZONE,
    inclusive: '[from,to)',
  });
}

function d18UnavailableSource(source, window, reason) {
  const fingerprint = d18Sha256(d18StableJson({ source, window, reason }));
  return {
    source,
    status: 'sorgente non disponibile',
    sourceSnapshot: `unavailable:${source}:${fingerprint}`,
    queryHash: `unavailable:${fingerprint}`,
    unavailableReason: reason,
    sourceCoverage: {
      source,
      coverageStart: window.from,
      coverageEnd: window.to,
      completeThrough: null,
      gaps: [],
      truncated: null,
      rowsReturned: 0,
      totalRows: null,
      pages: 0,
      pageSize: null,
      queried: false,
      status: 'sorgente non disponibile',
      unavailableReason: reason,
    },
    identityCoverage: {
      coverageStart: null,
      coverageEnd: null,
      completeThrough: null,
      eligibleFrom: null,
      firstCompleteIdentityAt: null,
      queried: false,
      status: 'sorgente non disponibile',
    },
    denominator: {
      value: null,
      unit: 'events',
      source,
      status: 'non disponibile',
      reason,
    },
  };
}

export function d18SourceMetadataFromQuery(source, window, result) {
  if (!result) throw new Error(`D18 ${source} query result is required`);
  const coverage = result.coverage || {};
  const truncated = coverage.truncated === true;
  const snapshotId = String(coverage.snapshotId || d18Sha256(d18StableJson({ source, window, coverage })));
  const queryHash = String(coverage.queryHash || d18Sha256(d18StableJson({ source, window, query: coverage })));
  const status = truncated ? 'parziale' : 'observed';
  const identityObserved = Number(coverage.identityObserved);
  const hasExplicitFirstCompleteIdentity = Object.prototype.hasOwnProperty.call(coverage, 'firstCompleteIdentityAt');
  const firstCompleteIdentityAt = source === 'ga4'
    ? Number.isFinite(identityObserved) && identityObserved > 0
      ? hasExplicitFirstCompleteIdentity ? coverage.firstCompleteIdentityAt : D18_J0
      : null
    : window.from;
  const identityAvailable = source !== 'ga4' || Number.isFinite(identityObserved) && identityObserved > 0;
  return {
    source,
    status,
    sourceSnapshot: snapshotId,
    queryHash,
    sourceCoverage: {
      ...coverage,
      source,
      coverageStart: window.from,
      coverageEnd: window.to,
      completeThrough: truncated ? null : window.to,
      rowsReturned: coverage.rowsReturned ?? coverage.returnedRows ?? null,
      totalRows: coverage.totalRows ?? coverage.groupRowsBeforeCut ?? null,
      queried: true,
      status,
      unavailableReason: null,
    },
    identityCoverage: source === 'ga4'
      ? {
        eligibleFrom: D18_J0,
        firstCompleteIdentityAt,
        coverageStart: firstCompleteIdentityAt || D18_J0,
        coverageEnd: window.to,
        completeThrough: identityAvailable && firstCompleteIdentityAt && !truncated ? window.to : null,
        queried: true,
        status: identityAvailable && firstCompleteIdentityAt && !truncated ? 'complete' : 'parziale',
      }
      : {
        eligibleFrom: window.from,
        firstCompleteIdentityAt: window.from,
        coverageStart: window.from,
        coverageEnd: window.to,
        completeThrough: truncated ? null : window.to,
        queried: true,
        status,
      },
    denominator: {
      value: source === 'posthog' || truncated ? null : coverage.returned ?? coverage.sourceObserved ?? null,
      unit: 'events',
      source,
      status: source === 'posthog' ? 'non provato' : truncated ? 'non provato' : 'provato',
      ...(source === 'posthog' ? { reason: D18_POSTHOG_CAVEAT } : {}),
    },
  };
}

export function buildD18DailyCoverage(window, sources = {}) {
  const sourceState = (meta, day) => {
    const coverage = meta?.sourceCoverage || meta?.coverage;
    if (!coverage
      || coverage.queried === false
      || coverage.status === 'sorgente non disponibile'
      || meta?.status === 'sorgente non disponibile') {
      return { queried: false, available: false, partial: false };
    }

    const dayKey = (value) => {
      if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null;
      try {
        return localDayKey(value);
      } catch {
        return null;
      }
    };
    const exactDayKey = (value) => (
      typeof value === 'string' && value.length === 10 ? dayKey(value) : null
    );
    const coverageStart = dayKey(coverage.coverageStart);
    const coverageEnd = dayKey(coverage.coverageEnd || coverage.completeThrough);
    const completeThrough = dayKey(coverage.completeThrough);
    if (!coverageStart || !coverageEnd || coverageStart >= coverageEnd) {
      return { queried: false, available: false, partial: false };
    }

    const inCoverage = day >= coverageStart && day < coverageEnd;
    if (!inCoverage) return { queried: true, available: false, partial: false };

    const gapState = (gap) => {
      if (typeof gap === 'string') {
        const exactDay = exactDayKey(gap);
        if (exactDay) return exactDay === day ? 'full' : 'none';
        return 'unknown';
      }
      if (!gap || typeof gap !== 'object' || Array.isArray(gap)) return 'unknown';
      const exactDay = exactDayKey(gap.day ?? gap.date);
      if (exactDay) return exactDay === day ? 'full' : 'none';
      const gapStart = exactDayKey(gap.from ?? gap.start);
      const gapEnd = exactDayKey(gap.to ?? gap.end);
      if (gapStart && gapEnd && gapStart < gapEnd) {
        return day >= gapStart && day < gapEnd ? 'full' : 'none';
      }
      if (gapStart && gapEnd && gapStart === gapEnd) {
        return gapStart === day ? 'partial' : 'none';
      }
      return 'unknown';
    };
    const gapStates = (Array.isArray(coverage.gaps) ? coverage.gaps : []).map(gapState);
    const fullGap = gapStates.includes('full');
    const uncertainGap = gapStates.some((state) => state === 'partial' || state === 'unknown');
    const complete = completeThrough
      && day < completeThrough
      && coverage.truncated !== true
      && coverage.status !== 'parziale'
      && meta?.status !== 'parziale'
      && !uncertainGap
      && !fullGap;
    return { queried: true, available: !fullGap, partial: !complete };
  };
  return listD18Days(window).map((day) => ({
    day,
    ga4: sourceState(sources.ga4, day),
    posthog: sourceState(sources.posthog, day),
  }));
}

export function buildD18PayloadFromQuerySnapshots({
  window,
  generatedAt,
  catalog,
  ga4Result = null,
  posthogResult = null,
  ga4UnavailableReason = 'GA4 query non eseguita',
  posthogUnavailableReason = 'PostHog backup non interrogato',
  applicationRecords = undefined,
  deliveryRecords = [],
  runMode = 'replay',
  primarySource = 'ga4',
  ga4EvidenceWindow = null,
  ga4EvidenceResult = null,
  ga4EvidenceUnavailableReason = null,
  measurementWindow = null,
} = {}) {
  const requestedWindow = d18ReportWindow(window);
  const hasSeparateGa4Evidence = Boolean(ga4EvidenceResult || ga4EvidenceUnavailableReason);
  const measuredGa4Window = measurementWindow
    ? d18ReportWindow(measurementWindow)
    : ga4EvidenceWindow && !hasSeparateGa4Evidence
      ? d18ReportWindow(ga4EvidenceWindow)
      : requestedWindow;
  const evidenceGa4Window = hasSeparateGa4Evidence && ga4EvidenceWindow
    ? d18ReportWindow(ga4EvidenceWindow)
    : measuredGa4Window;
  const reportGa4Source = ga4Result
    ? d18SourceMetadataFromQuery('ga4', measuredGa4Window, ga4Result)
    : d18UnavailableSource('ga4', measuredGa4Window, ga4UnavailableReason);
  const evidenceGa4Source = ga4EvidenceResult
    ? d18SourceMetadataFromQuery('ga4', evidenceGa4Window, ga4EvidenceResult)
    : hasSeparateGa4Evidence
      ? d18UnavailableSource(
        'ga4',
        evidenceGa4Window,
        ga4EvidenceUnavailableReason || 'GA4 live emission_id evidence non disponibile',
      )
      : reportGa4Source;
  const ga4Source = hasSeparateGa4Evidence && ga4Result
    ? {
      ...reportGa4Source,
      identityCoverage: evidenceGa4Source.identityCoverage,
    }
    : reportGa4Source;
  const posthogSource = posthogResult
    ? d18SourceMetadataFromQuery('posthog', requestedWindow, posthogResult)
    : d18UnavailableSource('posthog', requestedWindow, posthogUnavailableReason);
  const applicationsSource = Array.isArray(applicationRecords)
    ? d18SourceMetadataFromQuery('firestore:applications', requestedWindow, {
      rows: applicationRecords,
      coverage: {
        rowsReturned: applicationRecords.length,
        totalRows: applicationRecords.length,
        returnedRows: applicationRecords.length,
        returned: applicationRecords.length,
        pages: 1,
        truncated: false,
        snapshotId: d18Sha256(d18StableJson({ source: 'firestore:applications', count: applicationRecords.length, window: requestedWindow })),
        queryHash: d18Sha256(d18StableJson({ source: 'firestore:applications', window: requestedWindow })),
      },
    })
    : d18UnavailableSource('firestore:applications', requestedWindow, 'application snapshot non richiesto dal refresh');
  const deliverySource = Array.isArray(deliveryRecords) && deliveryRecords.length
    ? d18SourceMetadataFromQuery('provider:delivery', requestedWindow, {
      rows: deliveryRecords,
      coverage: {
        rowsReturned: deliveryRecords.length,
        totalRows: deliveryRecords.length,
        returnedRows: deliveryRecords.length,
        returned: deliveryRecords.length,
        pages: 1,
        truncated: false,
        snapshotId: d18Sha256(d18StableJson({ source: 'provider:delivery', count: deliveryRecords.length, window: requestedWindow })),
        queryHash: d18Sha256(d18StableJson({ source: 'provider:delivery', window: requestedWindow })),
      },
    })
    : d18UnavailableSource('provider:delivery', requestedWindow, 'provider delivery receipt non disponibile nel refresh');
  const payload = buildCumulativeInsightsPayload({
    requestedWindow,
    generatedAt,
    catalog,
    ga4Rows: ga4Result?.rows || [],
    ga4EvidenceRows: hasSeparateGa4Evidence ? ga4EvidenceResult?.rows || [] : null,
    posthogRows: posthogResult?.rows || [],
    ga4Source,
    ga4EvidenceSource: hasSeparateGa4Evidence ? evidenceGa4Source : null,
    posthogSource,
    applicationsSource,
    deliverySource,
    applicationRecords,
    deliveryRecords,
    dailyCoverage: buildD18DailyCoverage(requestedWindow, { ga4: ga4Source, posthog: posthogSource }),
    runMode,
    primarySource,
    measurementWindow: measuredGa4Window,
    evidenceWindow: evidenceGa4Window,
    sourceSnapshot: {
      ga4: ga4Source.sourceSnapshot,
      posthog: posthogSource.sourceSnapshot,
      applications: applicationsSource.sourceSnapshot,
      delivery: deliverySource.sourceSnapshot,
    },
  });
  return payload;
}

function d18AdMetricActivityScore(metric) {
  return [
    metric?.value,
    metric?.parts?.historicalBackup?.value,
    metric?.parts?.currentPrimary?.value,
  ].reduce((score, value) => {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? score + number : score;
  }, 0);
}

function d18AdActivityScore(ad) {
  return Object.values(ad?.metrics || {}).reduce((score, metric) => score + d18AdMetricActivityScore(metric), 0);
}

/**
 * Keep the uploaded D18 artifact bounded without changing the in-memory
 * calculation or the company-level totals. The complete by-ad breakdown stays
 * in the in-memory D18 payload; the artifact retains the most active
 * deterministic sample and declares the omitted detail explicitly.
 */
export function boundD18Artifact(payload, {
  maxAdsPerCompany = D18_ARTIFACT_MAX_ADS_PER_COMPANY,
} = {}) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.companies)) {
    throw new Error('D18 payload companies are required before bounding the artifact');
  }
  if (!Number.isInteger(maxAdsPerCompany) || maxAdsPerCompany < 1) {
    throw new Error('D18 artifact ad limit must be a positive integer');
  }

  let totalAds = 0;
  let includedAds = 0;
  let companiesTruncated = 0;
  const selection = 'observed_activity_desc_then_job_id';
  const companies = payload.companies.map((company) => {
    const allAds = Array.isArray(company.byAd) ? company.byAd : [];
    const selectedAds = [...allAds]
      .sort((left, right) => (
        d18AdActivityScore(right) - d18AdActivityScore(left)
        || String(left?.jobId || left?.canonicalSlug || '').localeCompare(String(right?.jobId || right?.canonicalSlug || ''))
      ))
      .slice(0, maxAdsPerCompany);
    const selectedSet = new Set(selectedAds);
    const byAd = allAds.filter((ad) => selectedSet.has(ad));
    const omitted = allAds.length - byAd.length;
    totalAds += allAds.length;
    includedAds += byAd.length;
    if (omitted > 0) companiesTruncated += 1;
    return {
      ...company,
      byAd,
      byAdCoverage: {
        limitPerCompany: maxAdsPerCompany,
        selection,
        total: allAds.length,
        included: byAd.length,
        omitted,
        truncated: omitted > 0,
      },
    };
  });

  return {
    ...payload,
    companies,
    detailCoverage: {
      byAd: {
        limitPerCompany: maxAdsPerCompany,
        selection,
        total: totalAds,
        included: includedAds,
        omitted: totalAds - includedAds,
        companiesTruncated,
        truncated: totalAds !== includedAds,
      },
    },
  };
}

function writeJsonAtomically(filePath, value, { space = 2 } = {}) {
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, space)}\n`, 'utf8');
    fs.renameSync(temporaryPath, filePath);
  } catch (error) {
    try { fs.unlinkSync(temporaryPath); } catch { /* preserve the original error */ }
    throw error;
  }
}

const EMPLOYER_INSIGHTS_REPLAY_SCHEMA_VERSION = 1;

function validIsoTimestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function validateReplayCoverage(source, coverage, rowCount) {
  if (!coverage || typeof coverage !== 'object' || Array.isArray(coverage)) {
    throw new Error(`employer-insights replay ${source} coverage must be an object`);
  }
  for (const field of ['rowsReturned', 'totalRows']) {
    if (!Number.isInteger(coverage[field]) || coverage[field] < 0) {
      throw new Error(`employer-insights replay ${source} coverage.${field} must be a non-negative integer`);
    }
  }
  if (coverage.rowsReturned !== rowCount) {
    throw new Error(`employer-insights replay ${source} coverage.rowsReturned must match rows.length`);
  }
  if (coverage.totalRows < coverage.rowsReturned) {
    throw new Error(`employer-insights replay ${source} coverage.totalRows cannot be below rowsReturned`);
  }
  if (typeof coverage.truncated !== 'boolean') {
    throw new Error(`employer-insights replay ${source} coverage.truncated must be boolean`);
  }
  for (const field of ['returned', 'sourceObserved', 'identityObserved', 'emissionIdObserved', 'emissionIdMissingObserved']) {
    if (coverage[field] !== undefined && (!Number.isFinite(Number(coverage[field])) || Number(coverage[field]) < 0)) {
      throw new Error(`employer-insights replay ${source} coverage.${field} must be non-negative`);
    }
  }
  for (const field of ['snapshotId', 'queryHash']) {
    if (typeof coverage[field] !== 'string' || !coverage[field].trim()) {
      throw new Error(`employer-insights replay ${source} coverage.${field} is required`);
    }
  }
}

function validateReplayRows(source, rows) {
  rows.forEach((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error(`employer-insights replay ${source} row ${index} must be an object`);
    }
    if (typeof row.event !== 'string' || !row.event.trim()) {
      throw new Error(`employer-insights replay ${source} row ${index}.event is required`);
    }
    if (!validIsoTimestamp(row.timestamp)) {
      throw new Error(`employer-insights replay ${source} row ${index}.timestamp must be an ISO timestamp`);
    }
    if (!Number.isFinite(Number(row.observed)) || Number(row.observed) < 0) {
      throw new Error(`employer-insights replay ${source} row ${index}.observed must be non-negative`);
    }
    for (const field of ['employerKey', 'jobSlug', 'emissionId']) {
      if (row[field] !== undefined && typeof row[field] !== 'string') {
        throw new Error(`employer-insights replay ${source} row ${index}.${field} must be a string`);
      }
    }
  });
}

/** Validate a frozen provider snapshot without contacting GA4, PostHog or Firestore. */
export function parseEmployerInsightsReplay(input, expectedSource = 'ga4') {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('employer-insights replay must be an object');
  }
  if (input.schemaVersion !== EMPLOYER_INSIGHTS_REPLAY_SCHEMA_VERSION) {
    throw new Error(`employer-insights replay schemaVersion must be ${EMPLOYER_INSIGHTS_REPLAY_SCHEMA_VERSION}`);
  }
  if (input.mode !== 'replay') throw new Error('employer-insights replay mode must be replay');
  if (!validIsoTimestamp(input.generatedAt)) throw new Error('employer-insights replay generatedAt must be an ISO timestamp');
  let window;
  try {
    window = normalizeD18Window(input.window, { kind: 'replay' });
  } catch (error) {
    throw new Error(`invalid employer-insights replay window: ${error.message}`, { cause: error });
  }
  let measurementWindow = null;
  if (input.measurementWindow !== undefined) {
    try {
      measurementWindow = normalizeD18Window(input.measurementWindow, { kind: 'replay-measurement' });
      if (Date.parse(measurementWindow.from) < Date.parse(window.from) || Date.parse(measurementWindow.to) > Date.parse(window.to)) {
        throw new Error('measurementWindow must be contained in window');
      }
    } catch (error) {
      throw new Error(`invalid employer-insights replay measurementWindow: ${error.message}`, { cause: error });
    }
  }
  if (!['ga4', 'posthog'].includes(expectedSource)) throw new Error(`invalid replay source: ${expectedSource}`);
  if (!input.sources || typeof input.sources !== 'object' || Array.isArray(input.sources)) {
    throw new Error('employer-insights replay sources are required');
  }
  const sources = {};
  for (const source of ['ga4', 'posthog']) {
    const result = input.sources[source];
    if (result == null) continue;
    if (!result || typeof result !== 'object' || Array.isArray(result) || !Array.isArray(result.rows)) {
      throw new Error(`employer-insights replay ${source} result must contain rows and coverage`);
    }
    validateReplayRows(source, result.rows);
    validateReplayCoverage(source, result.coverage, result.rows.length);
    sources[source] = {
      rows: result.rows,
      coverage: result.coverage,
    };
  }
  if (!sources[expectedSource]) throw new Error(`employer-insights replay is missing the ${expectedSource} source result`);
  if (input.applicationRecords !== undefined && !Array.isArray(input.applicationRecords)) {
    throw new Error('employer-insights replay applicationRecords must be an array when supplied');
  }
  if (input.deliveryRecords !== undefined && !Array.isArray(input.deliveryRecords)) {
    throw new Error('employer-insights replay deliveryRecords must be an array when supplied');
  }
  return {
    generatedAt: input.generatedAt,
    window,
    measurementWindow,
    sources,
    applicationRecords: input.applicationRecords,
    deliveryRecords: input.deliveryRecords || [],
  };
}

export function loadEmployerInsightsReplay(filePath, expectedSource = 'ga4') {
  if (!filePath) throw new Error('employer-insights replay path is required');
  let input;
  try {
    input = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read employer-insights replay: ${error.message}`, { cause: error });
  }
  return parseEmployerInsightsReplay(input, expectedSource);
}

async function findSourceBounds() {
  const rows = await hogql('SELECT min(timestamp) AS source_from, max(timestamp) AS source_to FROM events');
  const row = rows?.[0] || [];
  return { from: toIso(row[0] ?? row.source_from), max: toIso(row[1] ?? row.source_to) };
}

function makeWindow(from, to, kind) {
  const fromIso = toIso(from);
  const toIsoValue = toIso(to);
  if (!fromIso || !toIsoValue || Date.parse(fromIso) >= Date.parse(toIsoValue)) throw new Error(`invalid window ${kind}`);
  return { from: fromIso, to: toIsoValue, kind, timezone: 'UTC' };
}

function ga4SettledExclusiveEnd(now = new Date()) {
  const settled = settledEndDate(now, ANALYTICS_PROCESSING_LAG_DAYS);
  const end = Date.UTC(settled.getUTCFullYear(), settled.getUTCMonth(), settled.getUTCDate()) + DAY_MS;
  return new Date(end).toISOString();
}

export async function loadApplicationRecords(db = null) {
  const firestore = db || await getFirestoreDb();
  const records = [];
  let query = firestore.collection('applications')
    .select('jobId', 'jobSlug', 'createdAt', 'forwardedAt')
    .orderBy('__name__');
  while (true) {
    const snapshot = await query.limit(500).get();
    for (const doc of snapshot.docs) records.push({ id: doc.id, ...doc.data() });
    if (snapshot.empty || snapshot.size < 500) break;
    query = query.startAfter(snapshot.docs.at(-1));
  }
  return records;
}

async function writeDocuments(docs) {
  const db = await getFirestoreDb();
  const result = await writeEmployerInsightsDocuments(db, docs);
  return result.documentsWritten;
}

function reportHeap(phase) {
  const { heapUsed, rss } = process.memoryUsage();
  const mib = (bytes) => Math.round(bytes / (1024 * 1024));
  console.log(`Employer Insights memory (${phase}): heap=${mib(heapUsed)} MiB, rss=${mib(rss)} MiB`);
}

async function main() {
  const source = arg('--source', null);
  if (!source) throw new Error('--source is required (posthog or ga4)');
  assertEmployerInsightsSource(source);
  const replayPath = arg('--replay', null);
  if (replayPath && hasFlag('--apply')) throw new Error('--replay cannot be combined with --apply');
  if (replayPath && (arg('--to', null) || arg('--from', null) || arg('--days', null))) {
    throw new Error('--replay uses the frozen window from the replay payload');
  }
  let replay = replayPath ? loadEmployerInsightsReplay(replayPath, source) : null;
  const runMode = replay ? 'replay' : 'live';
  const d18JsonOutputPath = arg('--d18-json-out', null);
  const d18IncludeApplications = hasFlag('--d18-include-applications');
  const now = replay?.generatedAt || new Date().toISOString();
  const requestedTo = arg('--to', null);
  const requestedFrom = arg('--from', null);
  const requestedDays = arg('--days', null);
  let primaryWindow = replay?.window;
  if (!replay) {
    const explicitTo = requestedTo || (source === 'ga4' ? ga4SettledExclusiveEnd() : now);
    if (requestedDays != null) {
      const days = positiveNumberOr(requestedDays, null);
      if (!days) throw new Error('--days must be a positive number');
      primaryWindow = makeWindow(new Date(Date.parse(explicitTo) - days * 86_400_000), explicitTo, `days:${days}`);
    } else if (source === 'ga4') {
      // GA4's Data API is eventually consistent; never include the two newest
      // calendar days in the scheduled snapshot. The feed begins at the
      // instrumentation window instead of pretending old, unattributed rows
      // prove employer coverage.
      const days = 30;
      primaryWindow = makeWindow(
        new Date(Date.parse(explicitTo) - days * DAY_MS),
        explicitTo,
        `ga4-settled-days:${days}`,
      );
    } else {
      const bounds = await findSourceBounds();
      primaryWindow = makeWindow(requestedFrom || bounds.from || '1970-01-01T00:00:00.000Z', explicitTo, 'cumulative');
    }
    if (requestedFrom) primaryWindow = makeWindow(requestedFrom, explicitTo, requestedDays ? `days:${requestedDays}` : 'explicit');
  }

  const ga4Options = source === 'ga4' && !replay
    ? {
      token: await getServiceAccountToken([GA4_READONLY_SCOPE]),
      propertyId: process.env.GA4_PROPERTY_ID,
    }
    : null;
  if (!replay && source === 'ga4' && !ga4Options?.token) {
    throw new Error('GA4 source requires a readable service-account token');
  }

  let d18Ga4Options = ga4Options;
  if (d18JsonOutputPath && source !== 'ga4' && !replay) {
    try {
      d18Ga4Options = {
        token: await getServiceAccountToken([GA4_READONLY_SCOPE]),
        propertyId: process.env.GA4_PROPERTY_ID,
      };
    } catch {
      d18Ga4Options = null;
    }
  }

  const additional = new Map();
  if (!replay) {
    for (const days of [30, 90]) {
      const from = new Date(Date.parse(primaryWindow.to) - days * 86_400_000).toISOString();
      const window = makeWindow(from, primaryWindow.to, `days:${days}`);
      if (window.from === primaryWindow.from && window.to === primaryWindow.to) continue;
      additional.set(`${days}d`, window);
    }
  }

  let catalog = loadJobMaps();
  reportHeap('catalog ready');
  let applicationRecords = replay
    ? replay.applicationRecords
    : hasFlag('--apply') ? await loadApplicationRecords() : null;
  const windows = replay ? [['primary', primaryWindow]] : [['primary', primaryWindow], ...[...additional.entries()]];
  let docs = [];
  let primaryCoverage;
  let primaryResultForD18 = null;
  const additionalByCompany = new Map();
  for (const [label, window] of windows) {
    const queried = replay
      ? replay.sources[source]
      : source === 'ga4'
        ? await queryGa4EventRows(window, {
          ...ga4Options,
          includeEmissionId: Boolean(d18JsonOutputPath && label === 'primary'),
        })
        : await queryEventRows(window);
    if (!queried) throw new Error(`missing ${source} result in employer-insights replay`);
    if (!replay) assertCompleteEventCoverage(queried.coverage);
    if (!replay && source === 'ga4' && queried.coverage.identityObserved <= 0) {
      throw new Error(`GA4 employer identity feed unavailable for ${window.from} → ${window.to}`);
    }
    reportHeap(`${label} query ready`);
    const evidence = hasFlag('--apply')
      ? aggregateApplicationEvidence(applicationRecords, { window, catalog })
      : emptyApplicationEvidence();
    const documents = buildInsightsDocuments({
      eventRows: queried.rows,
      catalog,
      window,
      applicationEvidence: evidence,
      generatedAt: now,
      source,
      queryCoverage: queried.coverage,
      onlyCompanyKey: arg('--company', null),
    });
    if (label === 'primary') {
      docs = documents;
      primaryCoverage = queried.coverage;
      if (d18JsonOutputPath && !replay) primaryResultForD18 = queried;
    } else {
      for (const document of documents) {
        if (!additionalByCompany.has(document.companyKey)) additionalByCompany.set(document.companyKey, {});
        additionalByCompany.get(document.companyKey)[label] = selectWindowSummary(document);
      }
    }
    reportHeap(`${label} aggregation ready`);
  }
  for (const document of docs) {
    const views = additionalByCompany.get(document.companyKey);
    if (views && Object.keys(views).length) document.additionalWindows = views;
  }

  let d18Payload;
  if (d18JsonOutputPath) {
    const d18Window = d18ReportWindow(primaryWindow);
    let d18EvidenceWindow = replay?.measurementWindow
      || (source === 'ga4' ? d18LiveEvidenceWindow(d18Window, now) : d18CurrentEvidenceWindow(d18Window))
      || d18Window;
    let d18Ga4Result = replay ? replay.sources.ga4 || null : source === 'ga4' ? primaryResultForD18 : null;
    let d18Ga4EvidenceResult = null;
    let d18Ga4EvidenceUnavailableReason = null;
    let d18PosthogResult = replay ? replay.sources.posthog || null : source === 'posthog' ? primaryResultForD18 : null;
    let ga4UnavailableReason = 'GA4 query non eseguita';
    let posthogUnavailableReason = 'PostHog backup non interrogato';

    if (replay) {
      if (!d18Ga4Result) ga4UnavailableReason = 'GA4 non presente nel replay deterministico';
      if (!d18PosthogResult) posthogUnavailableReason = 'PostHog backup non presente nel replay deterministico';
    } else if (source === 'ga4') {
      try {
        // Keep the settled report window separate from the live forward-only
        // probe, so a just-deployed emitter can be observed without widening
        // the report data. An incomplete suffix still fails closed.
        const evidence = await queryGa4EmissionEvidence(d18EvidenceWindow, {
          ...d18Ga4Options,
          includeCurrentDate: true,
        });
        d18Ga4EvidenceResult = evidence.result;
        d18EvidenceWindow = evidence.window;
      } catch (error) {
        d18Ga4EvidenceUnavailableReason = 'GA4 emission_id evidence probe fallita; registrazione o dati forward-only non disponibili';
        ga4UnavailableReason = d18Ga4EvidenceUnavailableReason;
        console.warn(`::warning::D18 GA4 emission_id probe failed: ${String(error?.message || error).split('\n')[0]}`);
      }
      if (process.env.POSTHOG_PERSONAL_API_KEY && process.env.POSTHOG_PROJECT_ID) {
        try {
          d18PosthogResult = await queryEventRows(d18Window);
        } catch {
          d18PosthogResult = null;
          posthogUnavailableReason = 'PostHog backup query fallita; regime dichiarato non disponibile';
        }
      } else {
        posthogUnavailableReason = 'credenziali PostHog non configurate nel refresh';
      }
    } else if (!d18Ga4Options?.token || !d18Ga4Options.propertyId) {
      d18Ga4Result = null;
      ga4UnavailableReason = 'credenziali o proprietà GA4 non disponibili nel refresh';
      d18Ga4EvidenceUnavailableReason = ga4UnavailableReason;
    } else {
      try {
        const evidence = await queryGa4EmissionEvidence(d18EvidenceWindow, {
          ...d18Ga4Options,
          includeCurrentDate: true,
        });
        d18Ga4EvidenceResult = evidence.result;
        d18EvidenceWindow = evidence.window;
      } catch (error) {
        d18Ga4EvidenceUnavailableReason = 'GA4 emission_id evidence probe fallita; registrazione o dati forward-only non disponibili';
        ga4UnavailableReason = d18Ga4EvidenceUnavailableReason;
        console.warn(`::warning::D18 GA4 emission_id probe failed: ${String(error?.message || error).split('\n')[0]}`);
      }
    }

    const d18ApplicationRecords = replay
      ? applicationRecords
      : d18IncludeApplications && !Array.isArray(applicationRecords)
      ? await loadApplicationRecords()
      : applicationRecords;
    reportHeap('D18 queries ready');
    d18Payload = buildD18PayloadFromQuerySnapshots({
      window: d18Window,
      generatedAt: now,
      catalog,
      ga4Result: d18Ga4Result,
      posthogResult: d18PosthogResult,
      ga4UnavailableReason,
      posthogUnavailableReason,
      applicationRecords: d18ApplicationRecords,
      runMode,
      primarySource: 'ga4',
      deliveryRecords: replay?.deliveryRecords || [],
      ga4EvidenceWindow: d18EvidenceWindow,
      ga4EvidenceResult: d18Ga4EvidenceResult,
      ga4EvidenceUnavailableReason: d18Ga4EvidenceUnavailableReason,
      measurementWindow: replay ? d18EvidenceWindow : d18Window,
    });
  }
  // The output payloads own their summaries. Release source rows and raw
  // application records and the catalog before serializing the output.
  catalog = null;
  primaryResultForD18 = null;
  replay = null;
  applicationRecords = null;
  if (d18Payload) {
    reportHeap('D18 payload validated');
    const d18Artifact = boundD18Artifact(d18Payload);
    writeJsonAtomically(d18JsonOutputPath, d18Artifact, { space: 0 });
    console.log(`D18 JSON written to ${d18JsonOutputPath}.`);
    console.log(`D18 regimes: GA4 ${d18Payload.sourceRegimes.ga4.status}; PostHog ${d18Payload.sourceRegimes.posthog.status}.`);
    console.log(`D18 evidence: ${d18Payload.evidence.status} (${runMode}); GA4 emission_id ${d18Payload.evidence.ga4.emissionId.status}.`);
    if (d18Payload.evidence.blockers.length) console.log(`D18 blockers: ${d18Payload.evidence.blockers.join(' | ')}`);
    d18Payload = null;
  }

  const jsonOutputPath = arg('--json-out', null);
  if (jsonOutputPath) {
    const payload = buildDryRunPayload({
      documents: docs,
      generatedAt: now,
      source,
      window: primaryWindow,
      queryCoverage: primaryCoverage,
    });
    writeJsonAtomically(jsonOutputPath, payload);
    console.log(`Dry-run JSON written to ${jsonOutputPath}.`);
  }

  console.log(`Built insights for ${docs.length} companies (window ${primaryWindow.from} → ${primaryWindow.to}).`);
  console.log(`Coverage: observed ${docs[0]?.coverage.observed || 0}, attributed ${docs[0]?.coverage.attributed || 0}, residual ${docs[0]?.coverage.residualTotal || 0}, technical duplicates removed ${docs[0]?.coverage.technicalDuplicatesRemoved || 0}.`);
  const sample = arg('--company', null) ? docs.find((doc) => doc.companyKey === normalizeAlias(arg('--company'))) : docs[0];
  if (sample) console.log('SAMPLE:', JSON.stringify(sample, null, 1).slice(0, 1800));
  if (!hasFlag('--apply')) {
    console.log('\n(dry-run — pass --apply to write Firestore employer_insights/*)');
    return;
  }
  const written = await writeDocuments(docs);
  console.log(`Wrote ${written} docs to employer_insights/.`);
}

function hasFlag(flag) {
  return argv.includes(flag);
}

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((error) => { console.error(error.message || error); process.exit(1); });
}
