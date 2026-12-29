#!/usr/bin/env node
import { realpathSync } from 'node:fs';

/** L3 — Job Quality → Apply. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CRAWLER_FETCH_FAILURE_OUTCOMES } from '../lib/crawler-fetch-outcome.mjs';
import {
  getFoglioOfficialApplicationEvidenceById,
  getFoglioOfficialApplicationEvidenceByTargetUrl,
  resolveFoglioOfficialApplicationEvidence,
} from '../../services/foglioOfficialApplicationEvidence.mjs';
import { reportLoopIssue, resolveLoopIssue } from '../lib/loop-fleet-issue.mjs';
import { isHttpsUrl as httpsUrl } from '../lib/https-url.mjs';
import {
  actionClassForPolicy,
  buildDecision,
  buildObservation,
  buildOutcome,
  loadLoopPolicy,
  loadLoopPolicyForRun,
  validateActionClassAgainstPolicy,
} from '../lib/loop-fleet-contract.mjs';

export const LOOP_ID = 'L3';
const ISSUE_TITLE = 'L3 Job Quality: apply handoff cannot be trusted';
const ISSUE_WORKFLOW = 'Loop L3 Job Quality to Apply';
export const DEFAULT_SUMMARY_DIR = path.join('data', 'jobs-crawler-summaries', 'by-crawler');
export const DEFAULT_OUTCOME_PATH = path.join('data', 'job-apply-outcome-baseline.json');
export const DEFAULT_REGISTRY_PATH = path.join('data', 'loop-fleet', 'loop-registry.json');
export const DEFAULT_QUARANTINE_PATH = path.join('data', 'crawler-quarantine.json');
export const DEFAULT_GENERATION_ROSTER_PATH = path.join('scripts', 'ci', 'crawler-generation-roster.json');
export const DEFAULT_MAX_AGE_HOURS = 36;
export const MINIMUM_SAMPLE = 100;
export const MAX_CANDIDATES = 50;
const SWISS_COUNTRY_REQUIRED_SUMMARY_KEYS = new Set(['yellowshark', 'tether', 'bitfinex']);
const CRAWLER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const CRAWLER_SLICE_RE = /^data\/jobs\/by-crawler\/[a-z0-9][a-z0-9._-]*\.json$/;

function finiteDate(value) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time) : null;
}

function hoursBetween(later, earlier) {
  return (later.getTime() - earlier.getTime()) / 3_600_000;
}

function integer(value) {
  return Number.isInteger(value) && value >= 0;
}

function text(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function identityFor(job) {
  if (text(job?.id)) return `id:${job.id.trim()}`;
  if (httpsUrl(job?.url)) return `url:${job.url.trim()}`;
  if (text(job?.slug)) return `slug:${job.slug.trim()}`;
  return null;
}

function baseVerdict({ sourcePath, now, quality, ok, reason, issues = [], warnings = [], snapshot = null, candidates = [] }) {
  return {
    loopId: LOOP_ID,
    sourcePath,
    checkedAt: now.toISOString(),
    ok,
    quality,
    reason,
    issues,
    warnings,
    snapshot,
    candidates,
  };
}

function defaultCandidateActionClass(registryPath) {
  try {
    const { policy } = loadLoopPolicy(registryPath, LOOP_ID);
    return actionClassForPolicy(policy, 'candidate');
  } catch {
    return null;
  }
}

function countIssue(summary, field, list, issues, warnings, prefix) {
  const expected = summary[field];
  if (!integer(expected)) {
    issues.push(`${prefix}.${field} is missing or not a non-negative integer`);
    return;
  }
  if (Array.isArray(list) && expected !== list.length) {
    // Crawler summaries intentionally cap the detailed evidence arrays at 30
    // rows. Keep that extraction limitation visible as a warning instead of
    // calling a declared total an inconsistency. Any other mismatch is a
    // proven contract violation and remains an actionable error.
    if (expected > list.length && list.length === 30) {
      warnings.push(`${prefix}.${field} details are capped at 30 rows (declared count ${expected})`);
    } else {
      issues.push(`${prefix}.${field} (${expected}) does not match ${field.replace('Count', 'Jobs')}.length (${list.length})`);
    }
  }
}

function sourceRefreshFailureReasons(summary) {
  const reasons = [];
  const addOutcome = (field, value) => {
    if (value === null || value === undefined) return;
    if (typeof value !== 'string' || !value.trim()) {
      reasons.push(`${field} is malformed`);
      return;
    }
    const outcome = value.trim();
    if (CRAWLER_FETCH_FAILURE_OUTCOMES.has(outcome)) {
      reasons.push(`${field}=${outcome}`);
    } else if (outcome !== 'ok' && outcome !== 'filtered_empty') {
      // Unknown explicit outcomes must not be promoted to source success.
      reasons.push(`${field}=${outcome.slice(0, 80)} (unrecognized)`);
    }
  };

  if (summary.abortKind !== null && summary.abortKind !== undefined && summary.abortKind !== '') {
    const abortKind = typeof summary.abortKind === 'string'
      ? summary.abortKind.trim().slice(0, 80) || 'malformed'
      : 'malformed';
    reasons.push(`abortKind=${abortKind}`);
  }
  addOutcome('lastFetchOutcome', summary.lastFetchOutcome);

  if (summary.fetchReceipt !== null && summary.fetchReceipt !== undefined) {
    if (!object(summary.fetchReceipt)) {
      reasons.push('fetchReceipt is malformed');
    } else {
      addOutcome('fetchReceipt.fetchOutcome', summary.fetchReceipt.fetchOutcome);
      // `httpStatuses` includes per-vacancy detail responses. Use only the
      // producer-attributed listing status and collector completion to assess
      // source freshness; an explicit completed listing may end on a 404.
      const listingCompletion = summary.fetchReceipt.listingCompletion;
      if (listingCompletion !== null && listingCompletion !== undefined) {
        if (listingCompletion !== 'complete' && listingCompletion !== 'incomplete') {
          reasons.push('fetchReceipt.listingCompletion is malformed');
        } else if (listingCompletion === 'incomplete') {
          reasons.push('fetchReceipt listing completion is incomplete');
        }
      }
      if (Object.hasOwn(summary.fetchReceipt, 'listingTerminalStatus')) {
        const listingTerminalStatus = summary.fetchReceipt.listingTerminalStatus;
        if (listingTerminalStatus !== null && listingTerminalStatus !== undefined) {
          if (!Number.isInteger(listingTerminalStatus) || listingTerminalStatus <= 0) {
            reasons.push('fetchReceipt.listingTerminalStatus is malformed');
          } else if (listingTerminalStatus >= 400
            && !(listingTerminalStatus === 404 && listingCompletion === 'complete')) {
            reasons.push(`fetchReceipt terminal listing HTTP ${listingTerminalStatus}`);
          }
        }
      }
    }
  }

  return [...new Set(reasons)];
}

function validateActivePartition(summary, prefix, issues) {
  const counts = [summary.newCount, summary.updatedCount, summary.unchangedCount];
  if (!integer(summary.total) || !counts.every(integer)) return;
  // `total`/`written` describe the active slice. Removed jobs belong to the
  // previous slice, so the active partition is new+updated+unchanged;
  // subtracting removedCount here would count the same deletion twice.
  const activeTotal = counts.reduce((sum, count) => sum + count, 0);
  if (activeTotal !== summary.total) {
    issues.push(`${prefix}.total (${summary.total}) does not match newCount + updatedCount + unchangedCount (${activeTotal}); removedCount is a previous-slice delta`);
  }
  if (summary.written !== undefined && integer(summary.written) && summary.written !== summary.total) {
    issues.push(`${prefix}.written (${summary.written}) does not match total (${summary.total})`);
  }
}

function isExactFoglioNotice(job, summaryKey, file) {
  return summaryKey === 'foglio-ufficiale-ti'
    && path.basename(file) === `${summaryKey}.json`
    && job.companyKey === summaryKey
    && typeof job.externalId === 'string'
    && /^[a-z0-9-]+$/iu.test(job.externalId)
    && job.id === `${summaryKey}-${job.externalId}`
    && job.url === `https://www.amtsblattportal.ch/api/v1/publications/${job.externalId}/pdf`;
}

function isFoglioNoticePdfUrl(rawUrl) {
  if (!httpsUrl(rawUrl)) return false;
  const url = new URL(rawUrl);
  return url.origin === 'https://www.amtsblattportal.ch'
    && /^\/api\/v1\/publications\/[a-z0-9-]+\/pdf\/?$/iu.test(url.pathname);
}

function jobIssues(job, prefix, now, summaryKey, file) {
  const issues = [];
  if (!job || typeof job !== 'object' || Array.isArray(job)) {
    return ['job is not an object'];
  }
  if (!text(job.id) && !text(job.slug)) issues.push('id or slug is missing');
  if (!httpsUrl(job.url)) issues.push('url is missing or is not an HTTPS URL');
  const officialNotice = isExactFoglioNotice(job, summaryKey, file);
  const writtenNotice = officialNotice && job.officialNoticeApplicationDelivery === 'writing'
    && (job.applyUrl == null || job.applyUrl === '');
  const stagedEvidenceId = text(job.officialApplicationEvidenceId)
    ? job.officialApplicationEvidenceId.trim()
    : '';
  const stagedEvidence = getFoglioOfficialApplicationEvidenceById(stagedEvidenceId)
    || getFoglioOfficialApplicationEvidenceByTargetUrl(job.applyUrl);
  if (stagedEvidenceId || stagedEvidence) {
    const currentEvidence = resolveFoglioOfficialApplicationEvidence(job, now);
    const currentDirectEvidenceMatches = Boolean(stagedEvidence)
      && currentEvidence?.kind === 'direct-posting'
      && currentEvidence.externalId === stagedEvidence?.externalId
      && job.applyUrl === currentEvidence.targetUrl;
    if (!currentDirectEvidenceMatches) {
      issues.push('applyUrl registered direct evidence is stale or mismatched');
    }
  } else if (officialNotice && isFoglioNoticePdfUrl(job.applyUrl)) issues.push('applyUrl points to an official notice PDF');
  else if (!writtenNotice && !httpsUrl(job.applyUrl)
    // A current general portal is a reviewed destination: the page links to it, and `applyUrl` stays empty on purpose.
    && !(officialNotice && !job.applyUrl && resolveFoglioOfficialApplicationEvidence(job, now)?.kind === 'official-portal')) {
    issues.push('applyUrl is missing or is not an HTTPS URL');
  }
  if (!text(job.title)) issues.push('title is missing');
  if (!text(job.company) && !text(job.companyKey)) issues.push('company identity is missing');
  if (!text(job.source)) issues.push('source is missing');
  if (SWISS_COUNTRY_REQUIRED_SUMMARY_KEYS.has(summaryKey)) {
    if (job.country !== 'CH') issues.push('country is missing or not CH');
  } else if (job.country !== undefined && job.country !== 'CH') {
    issues.push('country is not CH');
  }
  const crawledAt = finiteDate(job.crawledAt);
  if (job.crawledAt !== undefined && !crawledAt) issues.push('crawledAt is invalid');
  const firstSeenAt = finiteDate(job.firstSeenAt);
  if (job.firstSeenAt !== undefined && !firstSeenAt) issues.push('firstSeenAt is invalid');
  if (crawledAt && crawledAt.getTime() > now.getTime() + 5 * 60_000) issues.push('crawledAt is in the future');
  if (firstSeenAt && crawledAt && firstSeenAt.getTime() > crawledAt.getTime()) {
    issues.push('firstSeenAt is later than crawledAt');
  }
  return issues.map((issue) => `${prefix}: ${issue}`);
}

function normalizeCandidate(file, section, index, job, issues, actionClass = null) {
  return {
    sourceFile: file,
    section,
    index,
    jobId: text(job?.id) ? job.id.trim() : null,
    slug: text(job?.slug) ? job.slug.trim() : null,
    companyKey: text(job?.companyKey) ? job.companyKey.trim() : null,
    title: text(job?.title) ? job.title.trim() : null,
    url: text(job?.url) ? job.url.trim() : null,
    issueCodes: issues.map((issue) => issue.replace(/^.*?:\s*/, '')),
    action: issues.some((issue) => /applyUrl/i.test(issue))
      ? 'quarantine record and fix the crawler applyUrl mapping through a reviewed PR'
      : 'quarantine record and add a parser/assembler regression test through a reviewed PR',
    ...(actionClass ? { actionClass } : {}),
    reversible: true,
  };
}

function validateOutcome(outcomes, { now, maxAgeHours, sourcePath, minimumSample }) {
  if (!object(outcomes)) {
    return {
      quality: 'partial',
      issues: ['job-apply outcome export is missing'],
      snapshot: {
        path: sourcePath,
        missing: true,
        independent: false,
        evidence: null,
        generatedAt: null,
        eligibleJobSessions: null,
        validHandoffs: null,
        applications: null,
        quality: 'partial',
      },
    };
  }
  const issues = [];
  const evidence = outcomes.evidence || outcomes.provenance;
  if (outcomes.independent !== true) {
    issues.push('outcomes.independent must be explicitly true for an independent apply-handoff verdict');
  }
  if (!object(evidence)) {
    issues.push('outcomes.evidence is missing or not an object');
  } else {
    if (!text(evidence.source)) issues.push('outcomes.evidence.source is missing');
    if (!Array.isArray(evidence.sourceRefs) || evidence.sourceRefs.length === 0 || evidence.sourceRefs.some((sourceRef) => !text(sourceRef))) {
      issues.push('outcomes.evidence.sourceRefs must be a non-empty array of text');
    }
  }
  const generatedAt = finiteDate(outcomes.generatedAt || outcomes._meta?.generatedAt);
  const eligibleJobSessions = outcomes.eligibleJobSessions ?? outcomes.metrics?.eligibleJobSessions;
  const validHandoffs = outcomes.validHandoffs ?? outcomes.metrics?.validHandoffs;
  const applications = outcomes.applications ?? outcomes.metrics?.applications;
  if (!generatedAt) issues.push('outcomes.generatedAt is missing or invalid');
  if (!integer(eligibleJobSessions)) issues.push('outcomes.eligibleJobSessions is missing or not a non-negative integer');
  if (!integer(validHandoffs)) issues.push('outcomes.validHandoffs is missing or not a non-negative integer');
  if (applications !== undefined && !integer(applications)) {
    issues.push('outcomes.applications is not a non-negative integer');
  }
  if (integer(eligibleJobSessions) && integer(validHandoffs) && validHandoffs > eligibleJobSessions) {
    issues.push('outcomes.validHandoffs exceeds outcomes.eligibleJobSessions');
  }
  if (integer(validHandoffs) && integer(applications) && applications > validHandoffs) {
    issues.push('outcomes.applications exceeds outcomes.validHandoffs');
  }
  let ageHours = null;
  if (generatedAt) {
    ageHours = hoursBetween(now, generatedAt);
    if (ageHours < -0.0834) issues.push('outcomes.generatedAt is in the future');
    if (ageHours > maxAgeHours) issues.push(`job-apply outcomes are ${ageHours.toFixed(1)}h old (max ${maxAgeHours}h)`);
  }
  if (integer(eligibleJobSessions) && eligibleJobSessions > 0 && eligibleJobSessions < minimumSample) {
    issues.push(`eligibleJobSessions is below minimum sample (${eligibleJobSessions} < ${minimumSample})`);
  }
  const snapshot = {
    path: sourcePath,
    missing: false,
    independent: outcomes.independent === true,
    evidence: object(evidence)
      ? {
        source: text(evidence.source) ? evidence.source.trim() : null,
        sourceRefs: Array.isArray(evidence.sourceRefs) ? evidence.sourceRefs.filter(text).map((sourceRef) => sourceRef.trim()) : [],
      }
      : null,
    generatedAt: generatedAt?.toISOString() || null,
    ageHours: ageHours === null ? null : Number(ageHours.toFixed(3)),
    eligibleJobSessions: integer(eligibleJobSessions) ? eligibleJobSessions : null,
    validHandoffs: integer(validHandoffs) ? validHandoffs : null,
    applications: integer(applications) ? applications : null,
  };
  let quality = 'observed';
  if (!generatedAt || !integer(eligibleJobSessions) || !integer(validHandoffs)) quality = 'partial';
  else if (ageHours < -0.0834 || ageHours > maxAgeHours) quality = 'stale';
  else if (issues.length) quality = 'partial';
  else if (eligibleJobSessions === 0) quality = 'zero';
  else if (eligibleJobSessions < minimumSample) quality = 'partial';
  snapshot.quality = quality;
  return { quality, issues, snapshot };
}

/**
 * Validate crawler summaries and the separately joined apply outcome export.
 * Counts in crawler summaries are diagnostic evidence; they are never used as
 * an application or handoff numerator.
 */
export function validateJobSummaries(summaries, {
  outcomes = null,
  now = new Date(),
  maxAgeHours = DEFAULT_MAX_AGE_HOURS,
  sourcePath = DEFAULT_SUMMARY_DIR,
  outcomePath = DEFAULT_OUTCOME_PATH,
  minimumSample = MINIMUM_SAMPLE,
  candidateActionClass = null,
  registryPath = DEFAULT_REGISTRY_PATH,
  retiredSummaryKeys = [],
  scheduledSummaryKeys = null,
} = {}) {
  const resolvedCandidateActionClass = candidateActionClass || defaultCandidateActionClass(registryPath);
  if (!Array.isArray(summaries)) {
    return baseVerdict({ sourcePath, now, quality: 'unmeasurable', ok: false, reason: 'crawler summaries are not an array' });
  }
  const issues = [];
  const warnings = [];
  const candidates = [];
  const identities = new Map();
  let freshSummaries = 0;
  let staleSummaries = 0;
  let staleSummaryIssueCount = 0;
  let freshnessIssueCount = 0;
  let sourceFailedSummaries = 0;
  let malformedSummaries = 0;
  let jobsInspected = 0;
  let validJobs = 0;
  let invalidJobs = 0;
  let duplicateIdentities = 0;
  const staleSummaryDetails = [];
  const retiredKeys = new Set(retiredSummaryKeys);
  const scheduledKeys = scheduledSummaryKeys === null ? null : new Set(scheduledSummaryKeys);
  const ignoredRetiredSummaries = [];
  const ignoredInactiveSummaries = [];
  const activeSummaries = summaries.filter((entry, summaryIndex) => {
    const file = entry?.file || `summary[${summaryIndex}]`;
    const fileKey = path.basename(file, path.extname(file));
    if (retiredKeys.has(fileKey)) {
      ignoredRetiredSummaries.push(fileKey);
      return false;
    }
    if (scheduledKeys && !scheduledKeys.has(fileKey)) {
      ignoredInactiveSummaries.push(fileKey);
      return false;
    }
    return true;
  });

  for (const [summaryIndex, entry] of activeSummaries.entries()) {
    const file = entry?.file || `summary[${summaryIndex}]`;
    const summary = entry?.data ?? entry;
    const parseError = entry?.error;
    if (parseError) {
      malformedSummaries += 1;
      issues.push(`${file}: JSON parse failed: ${parseError}`);
      continue;
    }
    const prefix = file;
    if (!summary || typeof summary !== 'object' || Array.isArray(summary)) {
      malformedSummaries += 1;
      issues.push(`${prefix}: summary is not an object`);
      continue;
    }
    const summaryKey = text(summary.key) ? summary.key.trim() : file;
    const aggregateOf = new Set(Array.isArray(summary.aggregateOf)
      ? summary.aggregateOf.filter(text).map((key) => key.trim())
      : []);
    const generatedAt = finiteDate(summary.generatedAt);
    const sourceFailureReasons = sourceRefreshFailureReasons(summary);
    let ageHours = null;
    let timestampFresh = false;
    let staleByAge = false;
    if (!text(summary.key)) issues.push(`${prefix}: key is missing`);
    if (!generatedAt) issues.push(`${prefix}: generatedAt is missing or invalid`);
    else {
      ageHours = hoursBetween(now, generatedAt);
      if (ageHours < -0.0834) issues.push(`${prefix}: generatedAt is in the future`);
      if (ageHours > maxAgeHours) {
        staleByAge = true;
        issues.push(`${prefix}: summary is stale (${ageHours.toFixed(1)}h old; max ${maxAgeHours}h)`);
        freshnessIssueCount += 1;
      } else if (ageHours >= -0.0834) timestampFresh = true;
    }
    if (sourceFailureReasons.length) {
      sourceFailedSummaries += 1;
      issues.push(`${prefix}: source refresh failed (${sourceFailureReasons.join('; ')}); summary cannot count as fresh`);
      freshnessIssueCount += 1;
    }
    if (staleByAge || sourceFailureReasons.length) {
      staleSummaries += 1;
      staleSummaryIssueCount += 1;
      staleSummaryDetails.push({
        file: prefix,
        generatedAt: generatedAt?.toISOString() ?? null,
        ...(Number.isFinite(ageHours) ? { ageHours: Number(ageHours.toFixed(3)) } : {}),
        maxAgeHours,
        ...(sourceFailureReasons.length ? { sourceFailureReasons } : {}),
      });
    } else if (timestampFresh) {
      freshSummaries += 1;
    }
    if (!integer(summary.total)) issues.push(`${prefix}: total is missing or not a non-negative integer`);
    const sections = ['newJobs', 'updatedJobs', 'removedJobs', 'unchangedJobs'];
    for (const section of sections) {
      if (!Array.isArray(summary[section])) {
        issues.push(`${prefix}.${section} is missing or not an array`);
      }
    }
    countIssue(summary, 'newCount', summary.newJobs, issues, warnings, prefix);
    countIssue(summary, 'updatedCount', summary.updatedJobs, issues, warnings, prefix);
    countIssue(summary, 'removedCount', summary.removedJobs, issues, warnings, prefix);
    countIssue(summary, 'unchangedCount', summary.unchangedJobs, issues, warnings, prefix);
    if (summary.written !== undefined && !integer(summary.written)) {
      issues.push(`${prefix}.written is not a non-negative integer`);
    }
    validateActivePartition(summary, prefix, issues);
    if (sourceFailureReasons.length) continue;
    for (const section of ['newJobs', 'updatedJobs', 'unchangedJobs']) {
      for (const [index, job] of (summary[section] || []).entries()) {
        jobsInspected += 1;
        const jobPrefix = `${prefix}.${section}[${index}]`;
        const rowIssues = jobIssues(
          job,
          jobPrefix,
          now,
          summaryKey,
          file,
        );
        const identity = identityFor(job);
        if (identity) {
          const previous = identities.get(identity);
          if (previous) {
            const sameAggregateRecord = text(job?.id)
              && text(previous.job?.id)
              && job.id.trim() === previous.job.id.trim()
              && text(job?.url)
              && text(previous.job?.url)
              && job.url.trim() === previous.job.url.trim();
            const declaredAggregateAlias = summaryKey !== previous.summaryKey
              && sameAggregateRecord
              && (aggregateOf.has(previous.summaryKey) || previous.aggregateOf.has(summaryKey));
            if (!declaredAggregateAlias) {
              duplicateIdentities += 1;
              rowIssues.push(`${jobPrefix}: duplicate identity ${identity} also appears in ${previous.prefix}`);
            }
          } else {
            identities.set(identity, { prefix: jobPrefix, summaryKey, aggregateOf, job });
          }
        }
        if (rowIssues.length) {
          invalidJobs += 1;
          issues.push(...rowIssues);
          if (candidates.length < MAX_CANDIDATES) {
            candidates.push(normalizeCandidate(file, section, index, job, rowIssues, resolvedCandidateActionClass));
          }
        } else {
          validJobs += 1;
        }
      }
    }
  }

  const outcomeVerdict = validateOutcome(outcomes, {
    now,
    maxAgeHours: Math.max(maxAgeHours, 72),
    sourcePath: outcomePath,
    minimumSample,
  });
  issues.push(...outcomeVerdict.issues);
  const summaryCount = activeSummaries.length;
  if (summaryCount === 0) issues.push('crawler summary directory is explicitly empty');
  const snapshot = {
    source: 'job-crawler-summaries',
    path: sourcePath,
    outcomePath,
    discoveredSummaryCount: summaries.length,
    summaryCount,
    ignoredRetiredSummaries: ignoredRetiredSummaries.length,
    retiredSummaryKeys: ignoredRetiredSummaries.sort(),
    ignoredInactiveSummaries: ignoredInactiveSummaries.length,
    inactiveSummaryKeys: ignoredInactiveSummaries.sort(),
    freshSummaries,
    staleSummaries,
    staleSummaryIssueCount,
    sourceFailedSummaries,
    staleSummaryDetails: staleSummaryDetails.sort((a, b) => a.file.localeCompare(b.file)),
    malformedSummaries,
    jobsInspected,
    validJobs,
    invalidJobs,
    duplicateIdentities,
    outcomes: outcomeVerdict.snapshot,
    warningCount: warnings.length,
  };

  const hasActionableIssues = issues.length > 0;
  const hasNonFreshnessIssues = issues.length > freshnessIssueCount;
  let quality = 'observed';
  if (summaryCount === 0 || malformedSummaries === summaryCount) quality = 'unmeasurable';
  else if (staleSummaries === summaryCount) quality = 'stale';
  else if (hasNonFreshnessIssues) quality = outcomeVerdict.quality === 'stale' && freshSummaries === 0 ? 'stale' : 'partial';
  else if (outcomeVerdict.quality === 'zero') quality = 'zero';
  else if (staleSummaries > 0 || invalidJobs > 0 || outcomeVerdict.quality !== 'observed') quality = outcomeVerdict.quality === 'stale' && freshSummaries === 0 ? 'stale' : 'partial';
  // A measured observation requires both an observed quality and a clean
  // verdict. Never let a later outcome export mask a malformed summary.
  const ok = quality === 'observed' && !hasActionableIssues;
  return baseVerdict({
    sourcePath,
    now,
    quality,
    ok,
    reason: ok
      ? `job summaries are fresh and ${validJobs} inspected records have a valid apply handoff`
      : summarizeIssues(issues, quality),
    issues,
    warnings,
    snapshot,
    candidates: candidates.sort((a, b) => `${a.sourceFile}:${a.index}`.localeCompare(`${b.sourceFile}:${b.index}`)),
  });
}

function summarizeIssues(issues, quality) {
  if (!issues.length) return `job quality is ${quality}`;
  const visible = issues.slice(0, 12).join('; ');
  return issues.length > 12 ? `${visible}; (+${issues.length - 12} further findings in the report)` : visible;
}

function readSummaries(sourceDir) {
  const absolute = path.resolve(sourceDir);
  if (!fs.existsSync(absolute)) throw new Error(`crawler summary directory is missing: ${sourceDir}`);
  const files = fs.readdirSync(absolute).filter((name) => name.endsWith('.json')).sort();
  return files.map((name) => {
    const file = path.join(absolute, name);
    try {
      return { file: path.relative(process.cwd(), file), data: JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch (error) {
      return { file: path.relative(process.cwd(), file), error: error.message };
    }
  });
}

function readOptionalJson(filePath) {
  const absolute = path.resolve(filePath);
  if (!fs.existsSync(absolute)) return null;
  return JSON.parse(fs.readFileSync(absolute, 'utf8'));
}

function readRetiredSummaryKeys(filePath) {
  const absolute = path.resolve(filePath);
  if (!fs.existsSync(absolute)) throw new Error(`crawler quarantine registry is missing: ${filePath}`);
  const registry = JSON.parse(fs.readFileSync(absolute, 'utf8'));
  if (!object(registry) || !object(registry.retired)) {
    throw new Error(`crawler quarantine registry has an invalid retired map: ${filePath}`);
  }
  return Object.keys(registry.retired).sort();
}

export function readScheduledSummaryKeys(filePath) {
  const absolute = path.resolve(filePath);
  if (!fs.existsSync(absolute)) throw new Error(`crawler generation roster is missing: ${filePath}`);
  const roster = JSON.parse(fs.readFileSync(absolute, 'utf8'));
  if (!object(roster) || !object(roster.primarySlices)) {
    throw new Error(`crawler generation roster has an invalid primarySlices map: ${filePath}`);
  }
  const entries = Object.entries(roster.primarySlices);
  const valid = entries.length > 0
    && entries.every(([crawlerId, primarySlice]) => CRAWLER_ID_RE.test(crawlerId) && CRAWLER_SLICE_RE.test(primarySlice))
    && new Set(entries.map(([, primarySlice]) => primarySlice)).size === entries.length;
  if (!valid) throw new Error(`crawler generation roster has invalid primary slice bindings: ${filePath}`);
  // The roster key is the crawler identity, while L3 filters the summary
  // directory by the declared published slice filename. They can differ for
  // grouped crawlers (for example burkhalter -> burkhalter-group.json).
  return entries.map(([, primarySlice]) => path.posix.basename(primarySlice, '.json')).sort();
}

function reportMarkdown(verdict, observation, decision) {
  const lines = [
    `## L3 Job Quality → Apply — ${verdict.ok ? 'OK' : 'ACTION REQUIRED'}`,
    '',
    `- Quality: **${verdict.quality}**`,
    `- Source: ${verdict.sourcePath}`,
    `- Reason: ${verdict.reason}`,
    `- Retired summaries ignored: ${verdict.snapshot?.ignoredRetiredSummaries ?? 0}`,
    `- Inactive summaries ignored: ${verdict.snapshot?.ignoredInactiveSummaries ?? 0}`,
    `- Inspected jobs: ${verdict.snapshot?.jobsInspected ?? 'n/a'}`,
    `- Invalid jobs: ${verdict.snapshot?.invalidJobs ?? 'n/a'}`,
    `- Warnings: ${verdict.warnings.length}`,
    `- Primary metric: ${observation.primaryMetric}`,
    `- Decision: **${decision.decision}** (${decision.actionClass})`,
    `- Rollback: ${decision.rollbackPlan}`,
  ];
  if (verdict.issues.length) lines.push('', '### Evidence', ...verdict.issues.slice(0, 80).map((issue) => `- ${issue}`));
  if (verdict.issues.length > 80) lines.push(`- ... ${verdict.issues.length - 80} further findings are in l3-observation.json`);
  if (verdict.warnings.length) lines.push('', '### Warnings', ...verdict.warnings.slice(0, 40).map((warning) => `- ${warning}`));
  return `${lines.join('\n')}\n`;
}

function buildJobQualityOutcome({ verdict, policy, now }) {
  const outcomeSnapshot = verdict.snapshot?.outcomes || {};
  const generatedAt = finiteDate(outcomeSnapshot.generatedAt);
  const eligibleJobSessions = integer(outcomeSnapshot.eligibleJobSessions)
    ? outcomeSnapshot.eligibleJobSessions
    : null;
  const validHandoffs = integer(outcomeSnapshot.validHandoffs)
    ? outcomeSnapshot.validHandoffs
    : null;
  const applications = integer(outcomeSnapshot.applications)
    ? outcomeSnapshot.applications
    : null;
  const evidence = outcomeSnapshot.evidence;
  const evidenceComplete = Boolean(
    object(evidence)
      && text(evidence.source)
      && Array.isArray(evidence.sourceRefs)
      && evidence.sourceRefs.length > 0,
  );
  const summaryContractValid = verdict.issues.length === (verdict.snapshot?.staleSummaryIssueCount ?? 0)
    && verdict.snapshot?.summaryCount > 0
    && verdict.snapshot?.freshSummaries > 0
    && verdict.snapshot?.malformedSummaries === 0
    && verdict.snapshot?.invalidJobs === 0
    && verdict.snapshot?.duplicateIdentities === 0;
  const measurable = summaryContractValid
    && outcomeSnapshot.quality === 'observed'
    && outcomeSnapshot.independent === true
    && evidenceComplete
    && eligibleJobSessions !== null
    && validHandoffs !== null;
  const outcomeQuality = outcomeSnapshot.quality || 'partial';
  const status = measurable
    ? 'observed'
    : (outcomeQuality === 'stale' ? 'stale' : (outcomeQuality === 'unmeasurable' ? 'unmeasurable' : 'partial'));
  const requiredFieldsPresent = [
    generatedAt ? 'generatedAt' : null,
    measurable ? 'numerator' : null,
    measurable ? 'denominator' : null,
  ].filter(Boolean);
  const outcome = buildOutcome({
    outcomeId: policy.outcome.outcomeId,
    status,
    independent: measurable,
    sourceRefs: policy.outcome.sourceRefs,
    primaryMetric: policy.primaryMetric,
    numerator: measurable ? validHandoffs : null,
    denominator: measurable ? eligibleJobSessions : null,
    requiredFieldsPresent,
    missingFields: policy.outcome.requiredFields.filter((field) => !requiredFieldsPresent.includes(field)),
    observedAt: generatedAt?.toISOString() || null,
    reason: measurable
      ? 'explicit independent apply-handoff export with eligible-session and valid-handoff counts'
      : `job apply outcome is ${status}; no application event is inferred from crawler counts, URLs or clicks`,
    allowNumeratorExceedDenominator: policy.outcome.allowNumeratorExceedDenominator,
    recordedAt: now.toISOString(),
  });
  return {
    ...outcome,
    loopId: LOOP_ID,
    generatedAt: generatedAt?.toISOString() || null,
    eligibleJobSessions,
    validHandoffs,
    applications,
    metrics: { eligibleJobSessions, validHandoffs, applications },
    evidence: outcomeSnapshot.evidence || {
      status: 'missing',
      sourcePath: outcomeSnapshot.path,
      sourceRefs: policy.outcome.sourceRefs,
    },
    evidenceStatus: outcomeSnapshot.missing ? 'missing' : (outcome.independent ? 'verified' : 'unverified'),
    sourcePath: outcomeSnapshot.path,
    handoffIsNotApplication: true,
    runnerLocalQuarantine: true,
    publishedDataUntouched: true,
    safeToAct: false,
    requiresIndependentOutcome: true,
  };
}

function writeReports(reportDir, verdict, observation, decision) {
  if (!reportDir) return [];
  const dir = path.resolve(reportDir);
  fs.mkdirSync(dir, { recursive: true });
  const files = [
    ['l3-observation.json', observation],
    ['l3-decision.json', decision],
    ['l3-outcome.json', observation.outcome],
    ['l3-report.md', reportMarkdown(verdict, observation, decision)],
  ];
  for (const [name, content] of files) {
    fs.writeFileSync(path.join(dir, name), typeof content === 'string'
      ? content
      : `${JSON.stringify(content, null, 2)}\n`);
  }
  return files.map(([name]) => path.join(dir, name));
}

function writeActions(reportDir, verdict, now, candidatePolicy) {
  if (!reportDir || !verdict.candidates.length || !candidatePolicy) return null;
  const file = path.join(path.resolve(reportDir), 'l3-actions.json');
  fs.writeFileSync(file, `${JSON.stringify({
    loopId: LOOP_ID,
    generatedAt: now.toISOString(),
    actionClass: candidatePolicy.actionClass,
    autonomy: candidatePolicy.requiredAutonomy,
    reversible: true,
    appliesToPublishedData: false,
    actions: verdict.candidates.map((candidate) => ({
      ...candidate,
      actionClass: candidatePolicy.actionClass,
      autonomy: candidatePolicy.requiredAutonomy,
    })),
  }, null, 2)}\n`);
  return file;
}

function writeQuarantine(reportDir, verdict, now) {
  if (!reportDir || !verdict.candidates.length) return null;
  const file = path.join(path.resolve(reportDir), 'l3-quarantine.json');
  fs.writeFileSync(file, `${JSON.stringify({
    loopId: LOOP_ID,
    quarantinedAt: now.toISOString(),
    reversible: true,
    publishedSourceUntouched: true,
    records: verdict.candidates,
  }, null, 2)}\n`);
  return file;
}

function writeResult(reportDir, { verdict, issued, actionsWritten, quarantineWritten, outcome }) {
  if (!reportDir) return null;
  const file = path.join(path.resolve(reportDir), 'l3-result.json');
  fs.writeFileSync(file, `${JSON.stringify({
    loopId: LOOP_ID,
    ok: verdict.ok,
    quality: verdict.quality,
    issueCount: verdict.issues.length,
    warningCount: verdict.warnings.length,
    issued,
    actionsWritten,
    quarantineWritten,
    outcome,
  }, null, 2)}\n`);
  return file;
}

function issueEvidence(verdict, outcome) {
  const { snapshot, candidates } = verdict;
  const handoffObserved = outcome.status === 'observed' && outcome.independent;
  const freshnessOnly = handoffObserved && snapshot?.staleSummaryIssueCount > 0;
  const status = freshnessOnly
    ? 'Aggiornamento delle sorgenti incompleto; handoff osservato con evidenza indipendente.'
    : `Qualità delle offerte: ${verdict.quality}; esito canonico dell’handoff: ${outcome.status}.`;
  const actions = [];
  if (snapshot?.staleSummaries > 0) {
    actions.push('Verificare le sorgenti non aggiornate e correggere la causa del mancato aggiornamento prima di considerare freschi i riepiloghi.');
  }
  if (candidates.length > 0) {
    actions.push('Mantenere le offerte candidate alla quarantena nella quarantena runner-local e correggere il parser o l’assembler con una regressione.');
  }
  if (!handoffObserved) {
    actions.push('Verificare i controlli indicati nel motivo e la misura indipendente eligibleJobSessions/validHandoffs prima di usare il tasso di handoff.');
  }
  return { status, actions };
}

function issueBody(verdict, decision, outcome, evidence) {
  return [
    evidence.status,
    '',
    `- Source: ${verdict.sourcePath}`,
    `- Quality: ${verdict.quality}`,
    `- Reason: ${verdict.reason}`,
    `- Inspected jobs: ${verdict.snapshot?.jobsInspected ?? 'n/a'}`,
    `- Invalid jobs: ${verdict.snapshot?.invalidJobs ?? 'n/a'}`,
    `- Handoff outcome: ${outcome.status}`,
    `- Decision: ${decision.decision} / ${decision.actionClass}`,
    '',
    ...evidence.actions,
    'Un redirect, un click o il conteggio dei job non è una candidatura inviata.',
    '',
    'Comando di verifica: `node scripts/ci/loop-l3-job-quality.mjs --json --dry-run`',
  ].join('\n');
}

export async function runL3({
  now = new Date(),
  summaryDir = DEFAULT_SUMMARY_DIR,
  outcomePath = DEFAULT_OUTCOME_PATH,
  registryPath = DEFAULT_REGISTRY_PATH,
  quarantinePath = DEFAULT_QUARANTINE_PATH,
  generationRosterPath = null,
  maxAgeHours = DEFAULT_MAX_AGE_HOURS,
  minimumSample,
  issue = false,
  apply = false,
  reportDir = null,
  createIssueImpl = reportLoopIssue,
  resolveIssueImpl = resolveLoopIssue,
  logger = console,
} = {}) {
  const {
    registry: loopRegistry,
    policy: loopPolicy,
    minimumSample: policyMinimumSample,
  } = loadLoopPolicyForRun(registryPath, LOOP_ID, minimumSample);
  const candidateActionClass = actionClassForPolicy(loopPolicy, 'candidate');
  let verdict;
  let sourceOutcomes = null;
  try {
    const summaries = readSummaries(summaryDir);
    sourceOutcomes = readOptionalJson(outcomePath);
    const retiredSummaryKeys = readRetiredSummaryKeys(quarantinePath);
    const scheduledSummaryKeys = generationRosterPath
      ? readScheduledSummaryKeys(generationRosterPath)
      : null;
    verdict = validateJobSummaries(summaries, {
      outcomes: sourceOutcomes,
      now,
      maxAgeHours,
      sourcePath: summaryDir,
      outcomePath,
      minimumSample: policyMinimumSample,
      candidateActionClass,
      retiredSummaryKeys,
      scheduledSummaryKeys,
    });
  } catch (error) {
    verdict = baseVerdict({ sourcePath: summaryDir, now, quality: 'unmeasurable', ok: false, reason: error.message });
  }
  const actionClass = actionClassForPolicy(loopPolicy, verdict.candidates.length ? 'withCandidates' : 'needsReview');
  const actionPolicy = validateActionClassAgainstPolicy(loopRegistry, LOOP_ID, actionClass);
  const candidatePolicy = verdict.candidates.length
    ? validateActionClassAgainstPolicy(loopRegistry, LOOP_ID, candidateActionClass)
    : null;
  verdict = {
    ...verdict,
    candidates: verdict.candidates.map((candidate) => ({
      ...candidate,
      actionClass: candidateActionClass,
      autonomy: candidatePolicy?.requiredAutonomy || null,
    })),
    snapshot: {
      ...verdict.snapshot,
      registry: {
        loopId: LOOP_ID,
        maxAutonomy: loopPolicy.maxAutonomy,
        actionClass,
        requiredAutonomy: actionPolicy.requiredAutonomy,
        actionClasses: loopPolicy.actionClasses,
      },
    },
  };
  const outcome = buildJobQualityOutcome({ verdict, policy: loopPolicy, now });
  // A zero-sized outcome cohort is not evidence of a zero handoff rate. Keep
  // metrics null until the observed outcome sample is complete and usable.
  const measurable = verdict.quality === 'observed' && verdict.ok;
  const generatedAt = finiteDate(verdict.snapshot?.outcomes?.generatedAt);
  const observationStart = generatedAt && generatedAt.getTime() <= now.getTime()
    ? generatedAt.toISOString()
    : now.toISOString();
  const observation = buildObservation({
    loopId: LOOP_ID,
    goal: loopPolicy.goal,
    owner: loopPolicy.owner,
    oracle: loopPolicy.oracle,
    hypothesis: 'A job is useful only when its identity, source, apply URL and handoff outcome are independently verifiable.',
    sourceSnapshot: verdict.snapshot || { source: 'job-crawler-summaries', path: summaryDir, outcomePath },
    observationWindow: {
      start: observationStart,
      end: now.toISOString(),
      timezone: 'UTC',
    },
    cohort: 'eligible-job-detail-sessions-with-valid-apply-handoff',
    numerator: measurable ? verdict.snapshot.outcomes?.validHandoffs ?? 0 : null,
    denominator: measurable ? verdict.snapshot.outcomes?.eligibleJobSessions ?? 0 : null,
    primaryMetric: loopPolicy.primaryMetric,
    guardrails: loopPolicy.guardrails,
    minimumSample: policyMinimumSample,
    actionClass,
    quality: verdict.quality,
    recordedAt: now.toISOString(),
  });
  observation.outcome = outcome;
  const decision = buildDecision({
    loopId: LOOP_ID,
    goal: loopPolicy.goal,
    owner: loopPolicy.owner,
    oracle: loopPolicy.oracle,
    sourceSnapshot: observation.sourceSnapshot,
    observationWindow: observation.observationWindow,
    cohort: observation.cohort,
    // A measured outcome is still a candidate in the evidence lifecycle. The
    // recorder links this decision to its recordId before promoting the
    // independent outcome; `observing` would fail that provenance contract.
    decision: 'candidate',
    reason: verdict.reason,
    actionClass,
    rollbackPlan: 'discard runner-local actions/quarantine artifacts; leave published job records unchanged',
    startedAt: observation.observationWindow.start,
    expiresAt: new Date(now.getTime() + loopPolicy.lifecycle.candidateTtlHours * 3_600_000).toISOString(),
    decidedAt: now.toISOString(),
  });
  const files = writeReports(reportDir, verdict, observation, decision);
  let actionsWritten = false;
  let quarantineWritten = false;
  if (apply && reportDir) {
    const actionsFile = writeActions(reportDir, verdict, now, candidatePolicy);
    const quarantineFile = candidatePolicy ? writeQuarantine(reportDir, verdict, now) : null;
    actionsWritten = Boolean(actionsFile);
    quarantineWritten = Boolean(quarantineFile);
    if (actionsFile) files.push(actionsFile);
    if (quarantineFile) files.push(quarantineFile);
  }
  let issued = false;
  if (issue && !verdict.ok) {
    const evidence = issueEvidence(verdict, outcome);
    // The title is the existing tracker identity. Put current evidence first
    // in the reason so the tracker can update without replacing that issue.
    await createIssueImpl({
      title: ISSUE_TITLE,
      description: issueBody(verdict, decision, outcome, evidence),
      priority: 2,
      labels: ['monitoring', 'jobs', 'loop-l3'],
      workflow: ISSUE_WORKFLOW,
      loopId: LOOP_ID,
      reason: `${evidence.status} ${verdict.reason}`,
      loopTitles: [ISSUE_TITLE],
    });
    issued = true;
  } else if (issue) {
    await resolveIssueImpl({ loopId: LOOP_ID, loopTitles: [ISSUE_TITLE], workflow: ISSUE_WORKFLOW });
  }
  const resultFile = writeResult(reportDir, { verdict, issued, actionsWritten, quarantineWritten, outcome });
  if (resultFile) files.push(resultFile);
  logger.log(`[L3] ${verdict.ok ? 'OK' : 'ACTION REQUIRED'} — ${verdict.reason}`);
  return { verdict, observation, decision, outcome, files, issued, actionsWritten, quarantineWritten };
}

function parseArgs(argv) {
  const valueAfter = (name, fallback) => {
    const index = argv.indexOf(name);
    return index === -1 ? fallback : argv[index + 1] || fallback;
  };
  const maxAgeHours = Number(valueAfter('--max-age-hours', DEFAULT_MAX_AGE_HOURS));
  const minimumSampleIndex = argv.indexOf('--minimum-sample');
  const minimumSample = minimumSampleIndex === -1 ? undefined : Number(argv[minimumSampleIndex + 1]);
  if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) throw new Error('--max-age-hours must be a finite positive number');
  if (minimumSample !== undefined && (!Number.isInteger(minimumSample) || minimumSample < 1)) {
    throw new Error('--minimum-sample must be a positive integer');
  }
  return {
    json: argv.includes('--json'),
    issue: argv.includes('--issue'),
    apply: argv.includes('--apply'),
    strict: argv.includes('--strict'),
    dryRun: argv.includes('--dry-run'),
    summaryDir: valueAfter('--summary-dir', DEFAULT_SUMMARY_DIR),
    outcomePath: valueAfter('--outcomes', DEFAULT_OUTCOME_PATH),
    registryPath: valueAfter('--registry', DEFAULT_REGISTRY_PATH),
    quarantinePath: valueAfter('--quarantine', DEFAULT_QUARANTINE_PATH),
    generationRosterPath: valueAfter('--generation-roster', DEFAULT_GENERATION_ROSTER_PATH),
    maxAgeHours,
    minimumSample,
    reportDir: valueAfter('--report-dir', process.env.RUNNER_TEMP
      ? path.join(process.env.RUNNER_TEMP, 'loop-fleet-l3')
      : path.join(os.tmpdir(), 'loop-fleet-l3')),
  };
}

export async function main({ argv = process.argv.slice(2), logger = console } = {}) {
  const options = parseArgs(argv);
  const runLogger = options.json ? { ...logger, log: () => {} } : logger;
  const result = await runL3({ ...options, issue: options.issue && !options.dryRun, logger: runLogger });
  if (options.json) logger.log(JSON.stringify({
    verdict: result.verdict,
    observation: result.observation,
    decision: result.decision,
    outcome: result.outcome,
    issued: result.issued,
    actionsWritten: result.actionsWritten,
    quarantineWritten: result.quarantineWritten,
  }, null, 2));
  if (options.strict && !result.verdict.ok) process.exitCode = 2;
  return result;
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((error) => {
    console.error(`[L3] fatal: ${error.message}`);
    process.exitCode = 1;
  });
}
