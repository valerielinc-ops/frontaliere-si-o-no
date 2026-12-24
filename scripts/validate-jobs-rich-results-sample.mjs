#!/usr/bin/env node
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonFile } from './lib/read-large-json.mjs';
import { resolveRolloutSchemaPostingDate } from './lib/job-posting-date-rollout.mjs';
import { extractJobPostingNodesFromJson } from './lib/jobposting-jsonld.mjs';
import { SECTION_LEGACY_TI } from '../build-plugins/shared/cantonResolvers.mjs';
import { COMPANY_HQ_ADDRESSES, resolveFallbackAddress } from '../build-plugins/shared/companyHqAddresses.mjs';
import { resolveJobEmploymentTypes } from './lib/job-employment-type.mjs';
import {
  isPlaceholderStreetAddress,
  isSalaryReportedBySource,
} from './lib/jobposting-field-provenance.mjs';
import {
  resolveActiveJobPostingDeadline,
  resolveJobPostingStreetAddress,
} from './lib/jobposting-field-enrichment.mjs';
import { foreignWorkSite } from './lib/foreign-work-sites.mjs';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const JOBS_PATH = path.join(ROOT, 'data', 'jobs.json');
const BASE_URL = 'https://frontaliereticino.ch';
const SOURCE_DATA_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Derived from the canonical TI legacy section table — see cantonResolvers.mjs.
const LOCALES = Object.entries(SECTION_LEGACY_TI).map(([code, segment]) => ({
  code,
  prefix: code === 'it' ? '' : code,
  segment,
}));

const RAW_ARG = process.argv[2];
const SAMPLE_SIZE = RAW_ARG ? Number(RAW_ARG) : null;
const SCRIPT_RE = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
const LINK_RE = /<link\b[^>]*>/gi;

function readJson(file) {
  return readJsonFile(file);
}

function normalizePostalLocality(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

let postalReferenceData;
function loadPostalReferenceData() {
  if (postalReferenceData !== undefined) return postalReferenceData;
  const dataRoots = [path.join(ROOT, 'data'), path.join(SOURCE_DATA_ROOT, 'data')];
  for (const dataRoot of dataRoots) {
    const postalFile = path.join(dataRoot, 'swiss-postal-codes.json');
    const localityFile = path.join(dataRoot, 'swiss-locality-postal-codes.json');
    if (!existsSync(postalFile) || !existsSync(localityFile)) continue;
    try {
      postalReferenceData = {
        postalCodes: readJson(postalFile),
        localities: readJson(localityFile),
      };
      return postalReferenceData;
    } catch {
      // Keep looking for the repository data when a temporary validation root
      // only contains data/jobs.json.
    }
  }
  postalReferenceData = null;
  return postalReferenceData;
}

function resolveKnownLocalityPostalCode(locality, region) {
  const key = normalizePostalLocality(locality);
  if (!key) return '';
  const reference = loadPostalReferenceData();
  if (!reference) return '';

  const direct = Object.entries(reference.postalCodes || {}).find(([name, postalCode]) => (
    normalizePostalLocality(name) === key && /^\d{4}$/.test(String(postalCode || '').trim())
  ));

  const canton = String(region || '').toUpperCase().trim();
  const entries = reference.localities?.cantons?.[canton] || {};
  for (const [name, postalCode] of Object.entries(entries)) {
    const normalizedName = normalizePostalLocality(name)
      .replace(new RegExp(`\\s+${canton.toLowerCase()}$`), '')
      .trim();
    if (normalizedName === key && /^\d{4}$/.test(String(postalCode || '').trim())) {
      return String(postalCode).trim();
    }
  }
  if (direct) {
    // A name-only postcode is usable only when the locality is not known in a
    // different canton. This keeps "Lugano/TI/6900" valid while rejecting a
    // formally valid CAP paired with an incompatible addressRegion.
    if (canton) {
      const knownCantons = Object.entries(reference.localities?.cantons || {})
        .filter(([, cantonEntries]) => Object.keys(cantonEntries || {}).some((name) => (
          normalizePostalLocality(name).replace(new RegExp(`\\s+${String(canton).toLowerCase()}$`), '').trim() === key
        )))
        .map(([code]) => code);
      if (knownCantons.length > 0 && !knownCantons.includes(canton)) return '';
    }
    return String(direct[1]).trim();
  }
  return '';
}

function resolveCoherentFallbackPostalCode(address, job) {
  const locality = String(address?.addressLocality || '').trim();
  const region = String(address?.addressRegion || '').trim();
  const localityPostalCode = resolveKnownLocalityPostalCode(locality, region);
  if (localityPostalCode) return localityPostalCode;

  const companySlug = String(job?.companyKey || job?.companySlug || '').trim().toLowerCase();
  const fallback = resolveFallbackAddress(companySlug, locality, region);
  if (
    fallback
    && String(fallback.addressRegion || '').toUpperCase().trim() === region.toUpperCase()
    && /^\d{4}$/.test(String(fallback.postalCode || '').trim())
  ) {
    // Unknown localities intentionally keep their visible locality while the
    // canonical resolver borrows the region-safe fallback tuple's CAP. Match
    // that exact resolver output rather than requiring the fallback tuple's
    // own city name to replace the page locality.
    return String(fallback.postalCode).trim();
  }
  return '';
}

function pickSample(jobs, size) {
  const sorted = [...jobs].sort((a, b) => {
    const ad = new Date(a.crawledAt || a.postedDate || 0).getTime();
    const bd = new Date(b.crawledAt || b.postedDate || 0).getTime();
    return bd - ad;
  });
  return sorted.slice(0, Math.max(1, Math.min(size, sorted.length)));
}

function resolveSlugForLocale(job, localeCode) {
  const localized = String(job?.slugByLocale?.[localeCode] || '').trim();
  return localized || String(job?.slug || '').trim();
}

function buildDistFile(localeCode, slug) {
  const locale = LOCALES.find((l) => l.code === localeCode);
  if (!locale) return null;
  const parts = [DIST];
  if (locale.prefix) parts.push(locale.prefix);
  parts.push(locale.segment, slug, 'index.html');
  return path.join(...parts);
}

function parseHtmlAttributes(tag = '') {
  const attrs = {};
  const attrRe = /([^\s=]+)\s*=\s*["']([^"']*)["']/g;
  let m;
  while ((m = attrRe.exec(tag)) !== null) {
    attrs[String(m[1] || '').toLowerCase()] = String(m[2] || '');
  }
  return attrs;
}

function extractAlternateHrefLangs(html = '') {
  const byLocale = {};
  let m;
  while ((m = LINK_RE.exec(html)) !== null) {
    const tag = m[0] || '';
    const attrs = parseHtmlAttributes(tag);
    if (String(attrs.rel || '').toLowerCase() !== 'alternate') continue;
    const hreflang = String(attrs.hreflang || '').toLowerCase().trim();
    const href = String(attrs.href || '').trim();
    if (!hreflang || !href) continue;
    byLocale[hreflang] = href;
  }
  return byLocale;
}

function hrefToDistFile(href = '') {
  if (typeof href !== 'string' || href.length === 0) return null;
  if (!href.startsWith(BASE_URL)) return null;
  const relative = href.slice(BASE_URL.length).replace(/^\/+/, '').replace(/\/+$/, '');
  if (!relative) return path.join(DIST, 'index.html');
  return path.join(DIST, ...relative.split('/'), 'index.html');
}

function extractJsonLdBlocks(html) {
  const out = [];
  let m;
  while ((m = SCRIPT_RE.exec(html)) !== null) {
    const raw = (m[1] || '').trim();
    if (!raw) continue;
    try {
      out.push(JSON.parse(raw));
    } catch {
      out.push({ __parseError: true, raw: raw.slice(0, 240) });
    }
  }
  return out;
}

function getJobPosting(ldBlocks) {
  for (const block of ldBlocks) {
    if (block?.__parseError) continue;
    const posting = extractJobPostingNodesFromJson(block)[0];
    if (posting) return posting;
  }
  return null;
}

function isIsoDate(x) {
  if (typeof x !== 'string' || x.length < 10) return false;
  const d = new Date(x);
  return !Number.isNaN(d.getTime());
}

function hasValidBaseSalary(baseSalary) {
  if (!baseSalary || typeof baseSalary !== 'object') return false;
  if (!baseSalary.currency || String(baseSalary.currency).trim().length === 0) return false;
  const value = baseSalary.value;
  if (!value || typeof value !== 'object') return false;
  const min = Number(value.minValue);
  if (!Number.isFinite(min) || min <= 0) return false;
  // maxValue is optional for a single reported figure or estimate.
  if (value.maxValue !== undefined) {
    const max = Number(value.maxValue);
    if (!Number.isFinite(max) || max < min) return false;
  }
  if (!value.unitText || String(value.unitText).trim().length === 0) return false;
  return true;
}

const sameInstant = (a, b) => {
  const left = new Date(String(a ?? '')).getTime();
  const right = new Date(String(b ?? '')).getTime();
  return Number.isFinite(left) && left === right;
};

/**
 * Source values win; derived fields must match the same provenance resolver as
 * the producer. Low-granularity street values are allowed only when explicitly
 * marked `to-enrich` in the internal job record.
 */
function validateFieldProvenance(jobPosting, job) {
  const errors = [];
  const expectedDeadline = resolveActiveJobPostingDeadline(job);
  if (!isIsoDate(jobPosting?.validThrough)) errors.push('invalid:validThrough');
  else if (!expectedDeadline.validThrough || !sameInstant(jobPosting.validThrough, expectedDeadline.validThrough)) {
    errors.push('validThrough:not_from_active_observation');
  }
  if (job?.validThroughSource && job.validThroughSource !== expectedDeadline.validThroughSource) {
    errors.push('validThroughSource:provenance_mismatch');
  }

  const reportedSalary = isSalaryReportedBySource(job) && Number(job?.salaryMin) > 0;
  if (!hasValidBaseSalary(jobPosting?.baseSalary)) errors.push('invalid:baseSalary');
  if (reportedSalary && Number(jobPosting?.baseSalary?.value?.minValue) !== Number(job?.salaryMin)) {
    errors.push('baseSalary:reported_salary_changed');
  }

  // Same inputs as the builder: contract fields, else the workload the
  // emitted (localized) title states (#15009).
  const expectedTypes = resolveJobEmploymentTypes(job, jobPosting?.title);
  const actualTypes = Array.isArray(jobPosting?.employmentType)
    ? jobPosting.employmentType
    : [jobPosting?.employmentType];
  const expectedWithFallback = expectedTypes.length > 0 ? expectedTypes : ['FULL_TIME'];
  if ([...expectedWithFallback].sort().join('|') !== [...actualTypes].map(String).sort().join('|')) {
    errors.push(`employmentType:not_from_source:${actualTypes.join('+') || 'none'}!=${expectedWithFallback.join('+')}`);
  }

  const address = jobPosting?.jobLocation?.address || {};
  // A listed work site abroad is checked against that site, not against the
  // Swiss fallbacks the record may still carry.
  const abroad = foreignWorkSite(job?.addressLocality || job?.location);
  if (abroad) {
    const companySlug = String(job?.companyKey || job?.companySlug || '').trim().toLowerCase();
    const street = abroad.streetAddressByCompany[companySlug] || abroad.addressLocality;
    if (address.streetAddress !== street) errors.push('streetAddress:source_level_mismatch');
    if (address.postalCode !== abroad.postalCode) errors.push('postalCode:source_value_not_preserved');
    if (address.addressCountry !== abroad.addressCountry) errors.push('addressCountry:foreign_site_mismatch');
    return errors;
  }
  const hq = COMPANY_HQ_ADDRESSES[String(job?.companyKey || '').toLowerCase().trim()] || null;
  const sourceLocality = address.addressLocality || job?.addressLocality || job?.location;
  const expectedStreet = resolveJobPostingStreetAddress(job, {
    addressLocality: sourceLocality,
    addressRegion: address.addressRegion || job?.addressRegion || job?.canton,
    postalCode: String(job?.postalCode ?? '').trim(),
  });
  const sourcePostalCode = String(job?.postalCode ?? '').trim();
  const sourcePostalCanEmit = /^\d{4}$/.test(sourcePostalCode);
  const fromSourceOrHq = (value, sourceValue, hqValue) => {
    const v = String(value ?? '').trim();
    return v === String(sourceValue ?? '').trim() || (hqValue !== undefined && v === String(hqValue ?? '').trim());
  };
  const emittedStreet = String(address.streetAddress || '').trim();
  if (!emittedStreet) errors.push('streetAddress:missing');
  else if (emittedStreet !== expectedStreet.streetAddress) errors.push('streetAddress:source_level_mismatch');
  if (job?.streetAddressSource && job.streetAddressSource !== expectedStreet.streetAddressSource) {
    errors.push('streetAddressSource:provenance_mismatch');
  }
  if (!/^\d{4,5}$/.test(String(address.postalCode || '').trim())) errors.push('postalCode:missing_or_invalid');
  else if (sourcePostalCanEmit && !fromSourceOrHq(address.postalCode, job?.postalCode, hq?.postalCode)) {
    // A formally valid source CAP can still be rejected by the builder when
    // it belongs to another locality; only the resolver's coherent fallback
    // is then accepted. A different four-digit CAP is still a contract error.
    const sourceLooksLikeFallback = String(address.postalCode).trim() !== sourcePostalCode;
    if (!sourceLooksLikeFallback) {
      errors.push('postalCode:source_value_not_preserved');
    } else {
      const expectedFallbackPostalCode = resolveCoherentFallbackPostalCode(address, job);
      if (!expectedFallbackPostalCode || String(address.postalCode).trim() !== expectedFallbackPostalCode) {
        errors.push('postalCode:fallback_not_coherent');
      }
    }
  }
  return errors;
}

function validateJobPosting(jobPosting, html, job, localeCode) {
  const errors = [];
  const warnings = [];

  const required = [
    ['title', jobPosting?.title],
    ['description', jobPosting?.description],
    ['datePosted', jobPosting?.datePosted],
    ['hiringOrganization.name', jobPosting?.hiringOrganization?.name],
    ['employmentType', jobPosting?.employmentType],
    ['baseSalary', jobPosting?.baseSalary],
    ['jobLocation.address.addressLocality', jobPosting?.jobLocation?.address?.addressLocality],
    ['jobLocation.address.addressRegion', jobPosting?.jobLocation?.address?.addressRegion],
    ['jobLocation.address.addressCountry', jobPosting?.jobLocation?.address?.addressCountry],
    ['jobLocation.address.postalCode', jobPosting?.jobLocation?.address?.postalCode],
    ['jobLocation.address.streetAddress', jobPosting?.jobLocation?.address?.streetAddress],
    ['validThrough', jobPosting?.validThrough],
  ];
  for (const [field, value] of required) {
    if (!value || String(value).trim().length === 0) errors.push(`missing:${field}`);
  }
  if (isPlaceholderStreetAddress(jobPosting?.jobLocation?.address?.streetAddress)) {
    errors.push('invalid:jobLocation.address.streetAddress_placeholder');
  }

  if (jobPosting?.datePosted && !isIsoDate(jobPosting.datePosted)) {
    errors.push('invalid:datePosted');
  }
  // Source values must be preserved; missing source values are filled by the
  // canonical builder and validated for shape/provenance above.
  errors.push(...validateFieldProvenance(jobPosting, job));

  const descLen = String(jobPosting?.description || '').trim().length;
  if (descLen < 140) warnings.push(`thin_description:${descLen}`);

  const hasRemote = jobPosting?.jobLocationType === 'TELECOMMUTE';
  const hasLocation =
    !!jobPosting?.jobLocation?.address?.addressLocality ||
    !!jobPosting?.jobLocation?.address?.addressRegion;
  if (!hasRemote && !hasLocation) {
    errors.push('missing:jobLocation');
  }
  if (!hasRemote) {
    const address = jobPosting?.jobLocation?.address || {};
    // GSC quality issue: missing addressRegion is a non-critical issue but
    // still counted in the JobPosting "Issues" report — promoted to error.
    if (!address.addressRegion || String(address.addressRegion).trim().length === 0) {
      errors.push('missing:jobLocation.address.addressRegion');
    } else if (!/^[A-Z]{2}$/.test(String(address.addressRegion).trim())) {
      errors.push('invalid:jobLocation.address.addressRegion');
    }
  }

  if (!jobPosting?.url || !String(jobPosting.url).startsWith(BASE_URL)) {
    warnings.push('url:not_internal_canonical');
  }
  if (!jobPosting?.identifier?.value) warnings.push('missing:identifier.value');
  if (!jobPosting?.hiringOrganization?.logo) warnings.push('missing:hiringOrganization.logo');

  const expectedSlug = resolveSlugForLocale(job, localeCode);
  const canonicalNeedle = `/` + (localeCode === 'it' ? '' : `${localeCode}/`) + `${LOCALES.find((l) => l.code === localeCode).segment}/${expectedSlug}/`;
  // Quote-flexible — PR #478 baked removeAttributeQuotes upstream. Canonical
  // URLs ending in `/` keep their quotes (the upstream `/`-trailing rejection
  // avoids `/>` self-close collision), so both `href="…/"` and `href=…/` are
  // valid shapes in dist/.
  const canonicalUrl = `${BASE_URL}${canonicalNeedle}`;
  const canonicalRe = new RegExp(
    `<link\\s+rel=["']?canonical["']?\\s+href=["']?${canonicalUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?`,
  );
  if (!canonicalRe.test(html)) {
    warnings.push('canonical:mismatch_or_missing');
  }

  const alternates = extractAlternateHrefLangs(html);
  for (const l of LOCALES) {
    const href = alternates[l.code];
    if (!href) {
      warnings.push(`hreflang:missing_or_invalid:${l.code}`);
      continue;
    }
    const expectedPrefix = `${BASE_URL}/${l.prefix ? `${l.prefix}/` : ''}${l.segment}/`;
    if (!href.startsWith(expectedPrefix)) {
      warnings.push(`hreflang:missing_or_invalid:${l.code}`);
      continue;
    }
    const targetFile = hrefToDistFile(href);
    if (!targetFile || !existsSync(targetFile)) {
      warnings.push(`hreflang:missing_or_invalid:${l.code}`);
    }
  }

  const hasBreadcrumb = html.includes('"@type":"BreadcrumbList"');
  if (!hasBreadcrumb) warnings.push('missing:BreadcrumbList');

  return { errors, warnings };
}

function main() {
  if (!existsSync(JOBS_PATH)) {
    console.error(`❌ jobs.json non trovato: ${JOBS_PATH}`);
    process.exit(1);
  }
  const jobs = readJson(JOBS_PATH);
  if (!Array.isArray(jobs) || jobs.length === 0) {
    console.error('❌ data/jobs.json è vuoto o non valido');
    process.exit(1);
  }

  const sample = Number.isFinite(SAMPLE_SIZE) && SAMPLE_SIZE > 0 ? pickSample(jobs, SAMPLE_SIZE) : jobs;
  const report = {
    sampleSize: sample.length,
    fullRun: !(Number.isFinite(SAMPLE_SIZE) && SAMPLE_SIZE > 0),
    localeChecks: 0,
    filesMissing: 0,
    jobPostingMissing: 0,
    jobPostingFirstSeenDate: 0,
    jobPostingObservedDate: 0,
    jobPostingBuildClockDate: 0,
    publicationDateUnverified: 0,
    eligibleLocaleChecks: 0,
    fieldCoverage: {
      streetAddress: { expected: 0, actual: 0, regression: false },
      validThrough: { expected: 0, actual: 0, regression: false },
    },
    parseErrors: 0,
    errors: 0,
    warnings: 0,
    details: [],
  };

  for (const job of sample) {
    for (const loc of LOCALES) {
      report.localeChecks += 1;
      const f = buildDistFile(loc.code, resolveSlugForLocale(job, loc.code));
      if (!f || !existsSync(f)) {
        report.filesMissing += 1;
        report.errors += 1;
        report.details.push({ slug: job.slug, locale: loc.code, level: 'error', issue: 'file_missing' });
        continue;
      }
      const html = readFileSync(f, 'utf8');
      // FRO-347: Bridge/redirect pages for non-IT locales redirect to the canonical slug.
      // Legacy bridge pages may lack a detail-level JobPosting by design.
      // Always treat bridge pages as warnings, not errors, regardless of presence.
      const isBridgePage = html.includes('__BRIDGE_TARGET_SLUG__') || html.includes('URL legacy') || html.includes('window.location.replace');
      if (isBridgePage && loc.code !== 'it') {
        report.warnings += 1;
        report.details.push({ slug: job.slug, locale: loc.code, level: 'warning', issue: 'bridge_page_skipped' });
        continue;
      }
      const blocks = extractJsonLdBlocks(html);
      if (blocks.some((b) => b.__parseError)) {
        report.parseErrors += 1;
        report.errors += 1;
        report.details.push({ slug: job.slug, locale: loc.code, level: 'error', issue: 'jsonld_parse_error' });
        continue;
      }
      const jobPosting = getJobPosting(blocks);
      // Owner decision 2026-10-24: an active job ALWAYS emits JobPosting.
      // The date chain never yields null, so every locale check is eligible
      // and a page without JobPosting is an error whatever the provenance.
      const schemaDate = resolveRolloutSchemaPostingDate(job);
      if (schemaDate.provenance !== 'reported') report.publicationDateUnverified += 1;
      if (schemaDate.provenance === 'first-seen') report.jobPostingFirstSeenDate += 1;
      else if (schemaDate.provenance === 'observed') report.jobPostingObservedDate += 1;
      else if (schemaDate.provenance === 'build-clock') report.jobPostingBuildClockDate += 1;
      report.eligibleLocaleChecks += 1;

      if (!jobPosting) {
        report.jobPostingMissing += 1;
        report.errors += 1;
        report.details.push({ slug: job.slug, locale: loc.code, level: 'error', issue: 'jobposting_missing' });
        continue;
      }

      const streetAddress = jobPosting?.jobLocation?.address?.streetAddress;
      if (typeof streetAddress === 'string' && streetAddress.trim() && !isPlaceholderStreetAddress(streetAddress)) {
        report.fieldCoverage.streetAddress.actual += 1;
      }
      if (isIsoDate(jobPosting?.validThrough)) report.fieldCoverage.validThrough.actual += 1;

      // build-clock is the build's own date: the audit may run on another day.
      const dateMatches = schemaDate.provenance === 'build-clock'
        ? /^\d{4}-\d{2}-\d{2}/.test(String(jobPosting.datePosted || ''))
        : jobPosting.datePosted === schemaDate.value;
      if (!dateMatches) {
        report.errors += 1;
        report.details.push({
          slug: job.slug,
          locale: loc.code,
          level: 'error',
          issue: `datePosted:${schemaDate.provenance}_mismatch`,
        });
      }
      const { errors, warnings } = validateJobPosting(jobPosting, html, job, loc.code);
      for (const e of errors) {
        report.errors += 1;
        report.details.push({ slug: job.slug, locale: loc.code, level: 'error', issue: e });
      }
      for (const w of warnings) {
        report.warnings += 1;
        report.details.push({ slug: job.slug, locale: loc.code, level: 'warning', issue: w });
      }
    }
  }

  for (const field of ['streetAddress', 'validThrough']) {
    const coverage = report.fieldCoverage[field];
    coverage.expected = report.eligibleLocaleChecks;
    coverage.regression = coverage.actual < coverage.expected;
    if (coverage.regression) {
      report.errors += 1;
      report.details.push({
        slug: '*',
        locale: 'all',
        level: 'error',
        issue: `coverage_regression:${field}:${coverage.actual}/${coverage.expected}`,
      });
    }
  }

  const grouped = {};
  for (const d of report.details) {
    const key = `${d.level}:${d.issue}`;
    grouped[key] = (grouped[key] || 0) + 1;
  }

  console.log('=== Job Rich Results Audit ===');
  console.log(`Jobs checked: ${report.sampleSize}${report.fullRun ? ' (full)' : ' (sample)'}`);
  console.log(`Locale checks: ${report.localeChecks} (it/en/de/fr)`);
  console.log(`Errors: ${report.errors} | Warnings: ${report.warnings}`);
  console.log(`Missing files: ${report.filesMissing}`);
  console.log(`Eligible locale checks: ${report.eligibleLocaleChecks}`);
  console.log(`streetAddress coverage: ${report.fieldCoverage.streetAddress.actual}/${report.fieldCoverage.streetAddress.expected} (regression=${report.fieldCoverage.streetAddress.regression})`);
  console.log(`validThrough coverage: ${report.fieldCoverage.validThrough.actual}/${report.fieldCoverage.validThrough.expected} (regression=${report.fieldCoverage.validThrough.regression})`);
  console.log(`Publication date not reported by the source (first-seen/observed/build-clock): ${report.publicationDateUnverified}`);
  console.log(`JobPosting first-seen dates: ${report.jobPostingFirstSeenDate}`);
  console.log(`JobPosting observed dates: ${report.jobPostingObservedDate}`);
  console.log(`JobPosting build-clock dates: ${report.jobPostingBuildClockDate}`);
  console.log(`Missing eligible JobPosting: ${report.jobPostingMissing}`);
  console.log(`JSON-LD parse errors: ${report.parseErrors}`);

  const topIssues = Object.entries(grouped)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12);

  if (topIssues.length > 0) {
    console.log('\nTop issues:');
    for (const [k, v] of topIssues) console.log(`- ${k}: ${v}`);
  } else {
    console.log('\nNo issues detected in sampled URLs.');
  }

  // Stampa dettagliata degli errori per ogni job/locale
  if (report.details.length > 0) {
    console.log('\nErrori dettagliati per job/locale:');
    for (const d of report.details) {
      if (d.level === 'error') {
        console.log(`slug: ${d.slug} | locale: ${d.locale} | issue: ${d.issue}`);
      }
    }
  }

  if (report.errors > 0) process.exit(1);
}

main();
