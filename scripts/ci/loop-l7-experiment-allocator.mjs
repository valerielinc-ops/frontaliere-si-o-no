#!/usr/bin/env node
import { realpathSync } from 'node:fs';

/** L7 — Experiment Allocator. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LOOP_ISSUE_BINDINGS, reportLoopIssue, resolveLoopIssue } from '../lib/loop-fleet-issue.mjs';
import {
  actionClassForPolicy,
  buildDecision,
  buildObservation,
  validateActionClassAgainstPolicy,
  validateLoopRegistry,
  loadLoopPolicyForRun,
} from '../lib/loop-fleet-contract.mjs';
import { buildValidatedLoopOutcome } from '../lib/loop-fleet-outcome.mjs';
import { readL7ActiveExperiments } from './export-l7-experiment-outcomes.mjs';

export const LOOP_ID = 'L7';
const LOOP_ISSUE = LOOP_ISSUE_BINDINGS.L7;
const ISSUE_TITLE = LOOP_ISSUE.loopTitles[0];
const ISSUE_WORKFLOW = LOOP_ISSUE.workflow;
export const DEFAULT_CANDIDATES_PATH = path.join('data', 'experimental-candidates.json');
export const DEFAULT_OUTCOME_PATH = path.join('data', 'experiment-outcomes.json');
export const DEFAULT_REGISTRY_PATH = path.join('data', 'loop-fleet', 'loop-registry.json');
export const DEFAULT_ACTIVE_EXPERIMENTS_PATH = path.join('data', 'experiments', 'active-experiments.json');
export const DEFAULT_MAX_AGE_HOURS = 192;
export const MAX_CANDIDATES = 50;
const LOCALES = new Set(['it', 'en', 'de', 'fr']);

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

function finiteScore(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function finitePositive(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function text(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function outcomeLedgerStatus(outcomesSnapshot) {
  if (!object(outcomesSnapshot) || outcomesSnapshot.missing) return 'missing';
  if (outcomesSnapshot.quality === 'observed' && outcomesSnapshot.independent === true) return 'verified';
  return 'unverified';
}

function baseVerdict({ sourcePath, now, quality, ok, reason, issues = [], warnings = [], snapshot = null, candidates = [] }) {
  return { loopId: LOOP_ID, sourcePath, checkedAt: now.toISOString(), ok, quality, reason, issues, warnings, snapshot, candidates };
}

function summarizeIssues(issues, quality) {
  if (!issues.length) return `experiment allocator quality is ${quality}`;
  const visible = issues.slice(0, 12).join('; ');
  return issues.length > 12 ? `${visible}; (+${issues.length - 12} further findings in the report)` : visible;
}

function buildAllocationPlan({ registry, policy, now, ledgerStatus = 'missing' }) {
  const allocationPolicy = policy?.allocationPolicy;
  if (!allocationPolicy) throw new Error('L7 allocationPolicy is missing from the validated loop registry');
  const candidateIds = (Array.isArray(registry?.candidates) ? registry.candidates : [])
    .map((candidate) => text(candidate?.id) ? candidate.id.trim() : null)
    .filter(Boolean)
    .sort();
  const basis = [LOOP_ID, registry?.generatedAt || 'missing-generated-at', ...candidateIds].join('|');
  const seed = crypto.createHash('sha256').update(basis).digest('hex').slice(0, 24);
  const expiresAt = new Date(now.getTime() + (policy.lifecycle?.candidateTtlHours || 168) * 3_600_000).toISOString();
  const ledgerVerified = ledgerStatus === 'verified';
  return {
    schemaVersion: 1,
    persistent: ledgerVerified,
    assignmentMethod: allocationPolicy.assignmentMethod,
    assignmentKey: allocationPolicy.assignmentKey,
    seed,
    candidateIds,
    ledgerStatus,
    persistenceSupported: ledgerVerified,
    evidenceSupport: {
      assignmentLedger: ledgerStatus,
      guardrails: ledgerStatus,
      duration: ledgerStatus,
    },
    boundedCanary: { ...allocationPolicy.boundedCanary },
    preRegistration: {
      outcomeId: policy.outcome.outcomeId,
      primaryMetric: policy.primaryMetric,
      minimumSample: policy.minimumSample,
      guardrails: [...policy.guardrails],
      expiresAt,
    },
    contaminationPolicy: { ...allocationPolicy.contaminationPolicy },
    trafficMutationAllowed: allocationPolicy.trafficMutationAllowed,
    priceMutationAllowed: allocationPolicy.priceMutationAllowed,
    noAutomaticPriceChange: allocationPolicy.noAutomaticPriceChange,
  };
}

function candidateAction(candidate, rowIssues = [], actionClass = null) {
  return {
    candidateId: candidate.id ?? null,
    keyword: text(candidate.keyword) ? candidate.keyword.trim() : null,
    locale: LOCALES.has(candidate.locale) ? candidate.locale : null,
    sources: Array.isArray(candidate.sources) ? candidate.sources.slice(0, 10) : [],
    issueCodes: rowIssues,
    ...(text(actionClass) ? { actionClass: actionClass.trim() } : {}),
    action: 'candidate-only: register persistent assignment, bounded exposure, guardrails and expiry before any canary',
    reversible: true,
    appliesToTraffic: false,
    noAutomaticPriceChange: true,
  };
}

function requireL7Policy(loopRegistry) {
  if (!loopRegistry) throw new Error('L7 loop registry is required for allocator validation');
  const validated = validateLoopRegistry(loopRegistry);
  const policy = validated.loops.find((loop) => loop.loopId === LOOP_ID);
  if (!policy) throw new Error('L7 loop policy is missing from the loop registry');
  return { registry: validated, policy };
}

/** Validate candidate provenance independently from any experiment outcome. */
export function validateCandidateRegistry(registry, {
  now = new Date(),
  maxAgeHours = DEFAULT_MAX_AGE_HOURS,
  sourcePath = DEFAULT_CANDIDATES_PATH,
  actionClass = null,
} = {}) {
  const issues = [];
  const warnings = [];
  const candidates = [];
  if (!object(registry)) {
    return {
      quality: 'unmeasurable',
      issues: ['experimental candidates is not a JSON object'],
      warnings,
      candidates,
      snapshot: { path: sourcePath, generatedAt: null, candidateCount: null, validCandidateCount: 0, invalidCandidateCount: 0 },
    };
  }
  const generatedAt = finiteDate(registry.generatedAt || registry._meta?.generatedAt);
  if (!generatedAt) issues.push('experimental candidates generatedAt is missing or invalid');
  const entries = registry.candidates;
  if (!Array.isArray(entries)) {
    issues.push('experimental candidates.candidates is missing or not an array');
  }
  const seen = new Set();
  let validCandidateCount = 0;
  const sourceCounts = {};
  for (const [index, candidate] of (entries || []).entries()) {
    const prefix = `candidates[${index}]`;
    const rowIssues = [];
    if (!object(candidate)) rowIssues.push('candidate is not an object');
    if (object(candidate)) {
      if (!text(candidate.id)) rowIssues.push('id is missing');
      else if (seen.has(candidate.id)) rowIssues.push(`duplicate id ${candidate.id}`);
      else seen.add(candidate.id);
      if (!text(candidate.keyword)) rowIssues.push('keyword is missing');
      if (!LOCALES.has(candidate.locale)) rowIssues.push('locale is missing or unsupported');
      if (!Array.isArray(candidate.sources) || candidate.sources.length === 0 || candidate.sources.some((source) => !text(source))) {
        rowIssues.push('sources must be a non-empty array of text');
      }
      for (const [name, value] of Object.entries({ demandScore: candidate.demandScore, noveltyScore: candidate.noveltyScore, totalScore: candidate.totalScore })) {
        if (!finiteScore(value)) rowIssues.push(`${name} is missing or not a score in [0,1]`);
      }
      if (!text(candidate.rationale)) warnings.push(`${prefix}.rationale is missing; provenance is weaker but candidate remains unpromoted`);
      for (const source of candidate.sources || []) if (text(source)) sourceCounts[source] = (sourceCounts[source] || 0) + 1;
    }
    if (rowIssues.length) {
      issues.push(`${prefix}: ${rowIssues.join(', ')}`);
      continue;
    }
    validCandidateCount += 1;
    candidates.push(candidateAction(candidate, [], actionClass));
  }
  let ageHours = null;
  if (generatedAt) {
    ageHours = hoursBetween(now, generatedAt);
    if (ageHours < -0.0834) issues.push('experimental candidates generatedAt is in the future');
    if (ageHours > maxAgeHours) issues.push(`experimental candidates are ${ageHours.toFixed(1)}h old (max ${maxAgeHours}h)`);
  }
  if (!entries?.length) issues.push('experimental candidates array is explicitly empty');
  const quality = !entries || !entries.length
    ? 'unmeasurable'
    : (ageHours > maxAgeHours ? 'stale' : (issues.length ? 'partial' : 'observed'));
  return {
    quality,
    issues,
    warnings,
    candidates: candidates.slice(0, MAX_CANDIDATES),
    snapshot: {
      path: sourcePath,
      generatedAt: generatedAt?.toISOString() || null,
      ageHours: ageHours === null ? null : Number(ageHours.toFixed(3)),
      candidateCount: Array.isArray(entries) ? entries.length : null,
      validCandidateCount,
      invalidCandidateCount: Array.isArray(entries) ? entries.length - validCandidateCount : null,
      sourceCounts,
    },
  };
}

const OUTCOME_COUNT_FIELDS = Object.freeze([
  'eligibleCohort',
  'assignments',
  'exposures',
  'primaryOutcomes',
  'guardrailBreaches',
  'persistentAssignments',
  'contaminatedAssignments',
]);

/**
 * An export that declares `activeExperiments: 0` says there is nothing to
 * allocate. It is accepted as the `zero` idle state only when it is fresh,
 * explicitly independent, sourced, and reports no participation; anything
 * else is a finding like any other ledger defect.
 */
function validateIdleOutcomes(outcomes, { now, maxAgeHours, sourcePath, declaredActiveExperiments }) {
  const issues = [];
  if (outcomes.status !== 'idle') {
    issues.push('outcomes.status must be idle for a declared idle state');
  }
  if (outcomes.quality !== 'zero') {
    issues.push('outcomes.quality must be zero for a declared idle state');
  }
  // Defense in depth: the export's own idle claim must agree with the
  // declaration it was derived from, or a blind ledger would read as idle.
  if (!integer(declaredActiveExperiments)) {
    issues.push('the active-experiments declaration count is missing or invalid for an idle outcome');
  } else if (declaredActiveExperiments > 0) {
    issues.push(`outcomes.activeExperiments is 0 but ${declaredActiveExperiments} experiment(s) are registered as active`);
  }
  const evidence = outcomes.evidence || outcomes.provenance;
  if (outcomes.independent !== true) {
    issues.push('outcomes.independent must be explicitly true for a declared idle state');
  }
  if (!object(evidence) || !text(evidence.source)) {
    issues.push('outcomes.evidence.source is missing for a declared idle state');
  } else {
    if (evidence.status !== 'idle') {
      issues.push('outcomes.evidence.status must be idle for a declared idle state');
    }
    if (!Array.isArray(evidence.sourceRefs) || evidence.sourceRefs.length !== 0) {
      issues.push('outcomes.evidence.sourceRefs must be an empty array when no telemetry source was queried');
    }
  }
  if (!object(outcomes.export)
      || outcomes.export.readOnly !== true
      || outcomes.export.idle !== true
      || outcomes.export.mutationsPerformed !== false
      || outcomes.export.trafficMutationAllowed !== false
      || outcomes.export.priceMutationAllowed !== false
      || outcomes.export.noAutomaticPriceChange !== true) {
    issues.push('outcomes.export must explicitly declare a read-only idle export with no mutations');
  }
  const idleMetricFields = [...OUTCOME_COUNT_FIELDS, 'durationDays'];
  if (!object(outcomes.metrics)) {
    issues.push('idle outcomes.metrics must be an object of null participation metrics');
  } else {
    for (const name of idleMetricFields) {
      if (outcomes[name] !== null || outcomes.metrics[name] !== null) {
        const value = outcomes[name] ?? outcomes.metrics[name];
        issues.push(integer(value) && value > 0
          ? `outcomes.activeExperiments is 0 but outcomes.${name} reports ${value}`
          : `idle outcomes.${name} must be null in the declared idle state`);
      }
    }
  }
  const generatedAt = finiteDate(outcomes.generatedAt || outcomes._meta?.generatedAt);
  let ageHours = null;
  if (!generatedAt) {
    issues.push('outcomes.generatedAt is missing or invalid');
  } else {
    ageHours = hoursBetween(now, generatedAt);
    if (ageHours < -0.0834) issues.push('outcomes.generatedAt is in the future');
    if (ageHours > maxAgeHours) issues.push(`experiment outcomes are ${ageHours.toFixed(1)}h old (max ${maxAgeHours}h)`);
  }
  let quality = 'zero';
  if (!generatedAt) quality = 'partial';
  else if (ageHours < -0.0834 || ageHours > maxAgeHours) quality = 'stale';
  else if (issues.length) quality = 'partial';
  return {
    quality,
    idle: true,
    issues,
    snapshot: {
      path: sourcePath,
      missing: false,
      idle: true,
      activeExperiments: 0,
      independent: outcomes.independent === true,
      evidence: object(evidence)
        ? {
          source: text(evidence.source) ? evidence.source.trim() : null,
          sourceRefs: Array.isArray(evidence.sourceRefs) ? evidence.sourceRefs.filter(text).map((sourceRef) => sourceRef.trim()) : [],
          status: evidence.status === 'idle' ? 'idle' : null,
        }
        : null,
      preRegistration: null,
      assignmentLedger: null,
      contaminationPolicy: null,
      generatedAt: generatedAt?.toISOString() || null,
      ageHours: ageHours === null ? null : Number(ageHours.toFixed(3)),
      ...Object.fromEntries(OUTCOME_COUNT_FIELDS.map((name) => [name, null])),
      durationDays: null,
      quality,
    },
  };
}

function validateOutcomes(outcomes, {
  now,
  maxAgeHours,
  sourcePath,
  minimumSample,
  primaryMetric,
  outcomeId,
  guardrails,
  candidateTtlHours,
  assignmentMethod,
  assignmentKey,
  contaminationKey,
  sourceRefs,
  declaredActiveExperiments,
} = {}) {
  if (!object(outcomes)) {
    return {
      quality: 'partial',
      issues: ['experiment outcome ledger is missing'],
      snapshot: {
        path: sourcePath,
        missing: true,
        independent: false,
        evidence: null,
        preRegistration: null,
        assignmentLedger: null,
        contaminationPolicy: null,
        generatedAt: null,
        eligibleCohort: null,
        assignments: null,
        exposures: null,
        primaryOutcomes: null,
        guardrailBreaches: null,
        persistentAssignments: null,
        contaminatedAssignments: null,
        durationDays: null,
        quality: 'partial',
      },
    };
  }
  if (outcomes.activeExperiments === 0) {
    return validateIdleOutcomes(outcomes, { now, maxAgeHours, sourcePath, declaredActiveExperiments });
  }
  const issues = [];
  if (!integer(outcomes.activeExperiments) || outcomes.activeExperiments < 1) {
    issues.push('outcomes.activeExperiments must be a positive integer for a measured experiment');
  } else if (integer(declaredActiveExperiments) && outcomes.activeExperiments !== declaredActiveExperiments) {
    issues.push(`outcomes.activeExperiments (${outcomes.activeExperiments}) does not match the ${declaredActiveExperiments} registered active experiment(s)`);
  }
  if (outcomes.status !== 'observed') issues.push('outcomes.status must be observed for a measured experiment');
  if (outcomes.quality !== 'observed') issues.push('outcomes.quality must be observed for a measured experiment');
  const evidence = outcomes.evidence || outcomes.provenance;
  if (outcomes.independent !== true) {
    issues.push('outcomes.independent must be explicitly true for an independent experiment ledger');
  }
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    issues.push('outcomes.evidence is missing or not an object');
  } else {
    if (!text(evidence.source)) issues.push('outcomes.evidence.source is missing');
    else if (/posthog/i.test(evidence.source)) issues.push('PostHog is not an approved L7 experiment evidence source');
    if (evidence.status !== 'verified') issues.push('outcomes.evidence.status must be explicitly verified');
    if (!Array.isArray(evidence.sourceRefs) || evidence.sourceRefs.length === 0 || evidence.sourceRefs.some((sourceRef) => !text(sourceRef))) {
      issues.push('outcomes.evidence.sourceRefs must be a non-empty array of text');
    } else if (!Array.isArray(sourceRefs)
        || evidence.sourceRefs.length !== sourceRefs.length
        || !sourceRefs.every((sourceRef) => evidence.sourceRefs.includes(sourceRef))) {
      issues.push('outcomes.evidence.sourceRefs must exactly match the L7 registry');
    }
  }
  const preRegistration = outcomes.preRegistration || outcomes.preregistration;
  if (!object(preRegistration)) {
    issues.push('outcomes.preRegistration is missing or not an object');
  } else {
    if (preRegistration.outcomeId !== outcomeId) {
      issues.push(`outcomes.preRegistration.outcomeId must be ${outcomeId}`);
    }
    if (preRegistration.primaryMetric !== primaryMetric) {
      issues.push(`outcomes.preRegistration.primaryMetric must be ${primaryMetric}`);
    }
    if (!integer(preRegistration.minimumSample) || preRegistration.minimumSample < minimumSample) {
      issues.push(`outcomes.preRegistration.minimumSample must be at least ${minimumSample}`);
    }
    if (!Array.isArray(preRegistration.guardrails) || preRegistration.guardrails.length === 0
        || preRegistration.guardrails.some((guardrail) => !text(guardrail))) {
      issues.push('outcomes.preRegistration.guardrails must be a non-empty array of text');
    } else {
      for (const guardrail of guardrails) {
        if (!preRegistration.guardrails.includes(guardrail)) {
          issues.push(`outcomes.preRegistration.guardrails is missing ${guardrail}`);
        }
      }
    }
    const expiresAt = finiteDate(preRegistration.expiresAt);
    if (!expiresAt) issues.push('outcomes.preRegistration.expiresAt is missing or invalid');
    else if (expiresAt.getTime() <= now.getTime()) issues.push('outcomes.preRegistration.expiresAt is expired');
    else if (expiresAt.getTime() > now.getTime() + candidateTtlHours * 3_600_000) {
      issues.push(`outcomes.preRegistration.expiresAt exceeds candidate TTL of ${candidateTtlHours} hours`);
    }
  }
  const assignmentLedger = outcomes.assignmentLedger || outcomes.assignment;
  if (!object(assignmentLedger)) {
    issues.push('outcomes.assignmentLedger is missing or not an object');
  } else {
    if (assignmentLedger.persistent !== true) issues.push('outcomes.assignmentLedger.persistent must be explicitly true');
    if (!text(assignmentLedger.method)) issues.push('outcomes.assignmentLedger.method is missing');
    else if (assignmentLedger.method !== assignmentMethod) issues.push(`outcomes.assignmentLedger.method must be ${assignmentMethod}`);
    if (!text(assignmentLedger.key)) issues.push('outcomes.assignmentLedger.key is missing');
    else if (assignmentLedger.key !== assignmentKey) issues.push(`outcomes.assignmentLedger.key must be ${assignmentKey}`);
  }
  const contaminationPolicy = outcomes.contaminationPolicy || outcomes.contamination;
  if (!object(contaminationPolicy)) {
    issues.push('outcomes.contaminationPolicy is missing or not an object');
  } else {
    if (contaminationPolicy.controlled !== true) issues.push('outcomes.contaminationPolicy.controlled must be explicitly true');
    if (!text(contaminationPolicy.key)) issues.push('outcomes.contaminationPolicy.key is missing');
    else if (contaminationPolicy.key !== contaminationKey) issues.push(`outcomes.contaminationPolicy.key must be ${contaminationKey}`);
  }
  const generatedAt = finiteDate(outcomes.generatedAt || outcomes._meta?.generatedAt);
  const values = {
    eligibleCohort: outcomes.eligibleCohort ?? outcomes.metrics?.eligibleCohort,
    assignments: outcomes.assignments ?? outcomes.metrics?.assignments,
    exposures: outcomes.exposures ?? outcomes.metrics?.exposures,
    primaryOutcomes: outcomes.primaryOutcomes ?? outcomes.metrics?.primaryOutcomes,
    guardrailBreaches: outcomes.guardrailBreaches ?? outcomes.metrics?.guardrailBreaches,
    persistentAssignments: outcomes.persistentAssignments ?? outcomes.metrics?.persistentAssignments,
    contaminatedAssignments: outcomes.contaminatedAssignments ?? outcomes.metrics?.contaminatedAssignments,
  };
  if (!generatedAt) issues.push('outcomes.generatedAt is missing or invalid');
  for (const [name, value] of Object.entries(values)) if (!integer(value)) issues.push(`outcomes.${name} is missing or not a non-negative integer`);
  const durationDays = outcomes.durationDays ?? outcomes.metrics?.durationDays;
  if (!finitePositive(durationDays)) issues.push('outcomes.durationDays is missing or not positive');
  if (integer(values.exposures) && integer(values.assignments) && values.exposures > values.assignments) issues.push('outcomes.exposures exceeds outcomes.assignments');
  if (integer(values.primaryOutcomes) && integer(values.exposures) && values.primaryOutcomes > values.exposures) issues.push('outcomes.primaryOutcomes exceeds outcomes.exposures');
  if (integer(values.guardrailBreaches) && integer(values.exposures) && values.guardrailBreaches > values.exposures) issues.push('outcomes.guardrailBreaches exceeds outcomes.exposures');
  if (integer(values.persistentAssignments) && integer(values.assignments) && values.persistentAssignments > values.assignments) issues.push('outcomes.persistentAssignments exceeds outcomes.assignments');
  if (integer(values.persistentAssignments) && integer(values.assignments) && values.persistentAssignments !== values.assignments) {
    issues.push('outcomes.persistentAssignments must match outcomes.assignments for a persistent assignment ledger');
  }
  if (integer(values.contaminatedAssignments) && integer(values.assignments) && values.contaminatedAssignments > values.assignments) issues.push('outcomes.contaminatedAssignments exceeds outcomes.assignments');
  if (integer(values.guardrailBreaches) && values.guardrailBreaches > 0) issues.push('outcomes.guardrailBreaches is non-zero; the canary is not safe to continue');
  if (integer(values.contaminatedAssignments) && values.contaminatedAssignments > 0) issues.push('outcomes.contaminatedAssignments is non-zero; the assignment ledger is not clean');
  let ageHours = null;
  if (generatedAt) {
    ageHours = hoursBetween(now, generatedAt);
    if (ageHours < -0.0834) issues.push('outcomes.generatedAt is in the future');
    if (ageHours > maxAgeHours) issues.push(`experiment outcomes are ${ageHours.toFixed(1)}h old (max ${maxAgeHours}h)`);
  }
  if (integer(values.eligibleCohort) && values.eligibleCohort > 0 && values.eligibleCohort < minimumSample) {
    issues.push(`eligibleCohort is below minimum sample (${values.eligibleCohort} < ${minimumSample})`);
  }
  if (integer(values.assignments) && values.assignments > 0 && values.assignments < minimumSample) {
    issues.push(`assignments is below minimum sample (${values.assignments} < ${minimumSample})`);
  }
  if (integer(values.exposures) && values.exposures > 0 && values.exposures < minimumSample) {
    issues.push(`exposures is below minimum sample (${values.exposures} < ${minimumSample})`);
  }
  if (integer(values.eligibleCohort) && values.eligibleCohort > 0
      && integer(values.assignments) && integer(values.exposures)
      && ((values.assignments === 0) !== (values.exposures === 0))) {
    issues.push('outcome participation is incomplete: assignments and exposures cannot be measured together');
  }
  const snapshot = {
    path: sourcePath,
    missing: false,
    independent: outcomes.independent === true,
    evidence: evidence && typeof evidence === 'object' && !Array.isArray(evidence)
      ? {
        source: text(evidence.source) ? evidence.source.trim() : null,
        sourceRefs: Array.isArray(evidence.sourceRefs) ? evidence.sourceRefs.filter(text).map((sourceRef) => sourceRef.trim()) : [],
      }
      : null,
    preRegistration: preRegistration && typeof preRegistration === 'object' && !Array.isArray(preRegistration)
      ? {
        primaryMetric: text(preRegistration.primaryMetric) ? preRegistration.primaryMetric.trim() : null,
        minimumSample: integer(preRegistration.minimumSample) ? preRegistration.minimumSample : null,
        guardrails: Array.isArray(preRegistration.guardrails) ? preRegistration.guardrails.filter(text).map((guardrail) => guardrail.trim()) : [],
        expiresAt: finiteDate(preRegistration.expiresAt)?.toISOString() || null,
      }
      : null,
    assignmentLedger: assignmentLedger && typeof assignmentLedger === 'object' && !Array.isArray(assignmentLedger)
      ? {
        persistent: assignmentLedger.persistent === true,
        method: text(assignmentLedger.method) ? assignmentLedger.method.trim() : null,
        key: text(assignmentLedger.key) ? assignmentLedger.key.trim() : null,
      }
      : null,
    contaminationPolicy: contaminationPolicy && typeof contaminationPolicy === 'object' && !Array.isArray(contaminationPolicy)
      ? {
        controlled: contaminationPolicy.controlled === true,
        key: text(contaminationPolicy.key) ? contaminationPolicy.key.trim() : null,
      }
      : null,
    generatedAt: generatedAt?.toISOString() || null,
    ageHours: ageHours === null ? null : Number(ageHours.toFixed(3)),
    ...Object.fromEntries(Object.entries(values).map(([name, value]) => [name, integer(value) ? value : null])),
    durationDays: finitePositive(durationDays) ? durationDays : null,
  };
  let quality = 'observed';
  if (!generatedAt || Object.values(values).some((value) => !integer(value)) || !finitePositive(durationDays)) quality = 'partial';
  else if (ageHours < -0.0834 || ageHours > maxAgeHours) quality = 'stale';
  else if ((values.eligibleCohort === 0 || values.assignments === 0 || values.exposures === 0) && issues.length === 0) quality = 'zero';
  else if (issues.length) quality = 'partial';
  snapshot.quality = quality;
  return { quality, issues, snapshot };
}

export function validateExperimentAllocator({ registry, outcomes = null }, {
  now = new Date(),
  maxAgeHours = DEFAULT_MAX_AGE_HOURS,
  sourcePath = DEFAULT_CANDIDATES_PATH,
  outcomePath = DEFAULT_OUTCOME_PATH,
  minimumSample,
  loopRegistry,
  // Number of experiments in the active-experiments declaration, when the
  // caller read it; an idle export is rejected if it disagrees.
  declaredActiveExperiments,
} = {}) {
  const { registry: validatedLoopRegistry, policy: loopPolicy } = requireL7Policy(loopRegistry);
  const effectiveMinimumSample = minimumSample === undefined
    ? loopPolicy.minimumSample
    : Math.max(loopPolicy.minimumSample, minimumSample);
  const candidateActionClass = actionClassForPolicy(loopPolicy, 'candidate');
  const candidateVerdict = validateCandidateRegistry(registry, {
    now,
    maxAgeHours,
    sourcePath,
    actionClass: candidateActionClass,
  });
  const outcomeVerdict = validateOutcomes(outcomes, {
    now,
    maxAgeHours,
    sourcePath: outcomePath,
    minimumSample: effectiveMinimumSample,
    primaryMetric: loopPolicy.primaryMetric,
    outcomeId: loopPolicy.outcome.outcomeId,
    guardrails: loopPolicy.guardrails,
    candidateTtlHours: loopPolicy.lifecycle.candidateTtlHours,
    assignmentMethod: loopPolicy.allocationPolicy.assignmentMethod,
    assignmentKey: loopPolicy.allocationPolicy.assignmentKey,
    contaminationKey: loopPolicy.allocationPolicy.contaminationPolicy.key,
    sourceRefs: loopPolicy.outcome.sourceRefs,
    declaredActiveExperiments,
  });
  const issues = [...candidateVerdict.issues, ...outcomeVerdict.issues];
  const warnings = [...candidateVerdict.warnings];
  let candidates = candidateVerdict.candidates;
  try {
    const candidatePolicy = validateActionClassAgainstPolicy(validatedLoopRegistry, LOOP_ID, candidateActionClass);
    validateActionClassAgainstPolicy(validatedLoopRegistry, LOOP_ID, actionClassForPolicy(loopPolicy, 'needsReview'));
    candidates = candidates.map((candidate) => ({
      ...candidate,
      autonomy: candidatePolicy.requiredAutonomy,
    }));
  } catch (error) {
    candidates = [];
    issues.push(`registry policy is not compatible with L7 actions: ${error.message}`);
  }
  if (!outcomes) warnings.push('no independent assignment/exposure/outcome ledger is available; no canary is authorized');
  const snapshot = {
    source: 'experimental-candidates',
    candidatesPath: sourcePath,
    outcomePath,
    candidates: candidateVerdict.snapshot,
    outcomes: outcomeVerdict.snapshot,
  };
  let quality = 'observed';
  if (candidateVerdict.quality === 'unmeasurable') quality = 'unmeasurable';
  else if (candidateVerdict.quality === 'stale' || outcomeVerdict.quality === 'stale') quality = 'stale';
  else if (issues.length) quality = 'partial';
  else if (outcomeVerdict.quality === 'zero') quality = 'zero';
  else if (outcomeVerdict.quality !== 'observed') quality = 'partial';
  // A declared idle state (no active experiment) is a true zero, not a
  // defective ledger: nothing is allocated, so there is nothing to report.
  // A registered experiment that measures zero still fails below.
  const idle = outcomeVerdict.idle === true && quality === 'zero' && issues.length === 0;
  const ok = (quality === 'observed' || idle) && issues.length === 0;
  return baseVerdict({
    sourcePath,
    now,
    quality,
    ok,
    reason: idle
      ? 'no active experiment: nothing to allocate'
      : (ok
        ? 'candidate provenance and independent experiment outcomes are fresh and coherent'
        : summarizeIssues(issues, quality)),
    issues,
    warnings,
    snapshot,
    candidates,
  });
}

function readJson(filePath, label) {
  const absolute = path.resolve(filePath);
  if (!fs.existsSync(absolute)) throw new Error(`${label} is missing: ${filePath}`);
  return JSON.parse(fs.readFileSync(absolute, 'utf8'));
}

/**
 * Count the experiments declared active. The same strict reader-contract
 * validation used by the exporter runs here, so a missing or malformed
 * declaration is never accepted as an idle source of truth.
 */
export function readDeclaredActiveExperimentCount(filePath = DEFAULT_ACTIVE_EXPERIMENTS_PATH) {
  return readL7ActiveExperiments(filePath).length;
}

function readOptionalJson(filePath) {
  const absolute = path.resolve(filePath);
  return fs.existsSync(absolute) ? JSON.parse(fs.readFileSync(absolute, 'utf8')) : null;
}

function reportMarkdown(verdict, observation, decision) {
  const lines = [
    `## L7 Experiment Allocator — ${verdict.ok ? 'OK' : 'ACTION REQUIRED'}`,
    '',
    `- Quality: **${verdict.quality}**`,
    `- Source: ${verdict.sourcePath}`,
    `- Reason: ${verdict.reason}`,
    `- Candidates: ${verdict.snapshot?.candidates?.candidateCount ?? 'n/a'}`,
    `- Primary metric: ${observation.primaryMetric}`,
    `- Decision: **${decision.decision}** (${decision.actionClass})`,
    `- Rollback: ${decision.rollbackPlan}`,
  ];
  if (verdict.issues.length) lines.push('', '### Evidence', ...verdict.issues.slice(0, 80).map((issue) => `- ${issue}`));
  if (verdict.warnings.length) lines.push('', '### Warnings', ...verdict.warnings.slice(0, 40).map((warning) => `- ${warning}`));
  return `${lines.join('\n')}\n`;
}

function buildExperimentOutcome({ source, verdict, policy, registry, plan, now }) {
  const outcomeSnapshot = verdict.snapshot?.outcomes || {};
  const generatedAt = finiteDate(outcomeSnapshot.generatedAt);
  const values = {
    eligibleCohort: integer(outcomeSnapshot.eligibleCohort) ? outcomeSnapshot.eligibleCohort : null,
    assignments: integer(outcomeSnapshot.assignments) ? outcomeSnapshot.assignments : null,
    exposures: integer(outcomeSnapshot.exposures) ? outcomeSnapshot.exposures : null,
    primaryOutcomes: integer(outcomeSnapshot.primaryOutcomes) ? outcomeSnapshot.primaryOutcomes : null,
    guardrailBreaches: integer(outcomeSnapshot.guardrailBreaches) ? outcomeSnapshot.guardrailBreaches : null,
    persistentAssignments: integer(outcomeSnapshot.persistentAssignments) ? outcomeSnapshot.persistentAssignments : null,
    contaminatedAssignments: integer(outcomeSnapshot.contaminatedAssignments) ? outcomeSnapshot.contaminatedAssignments : null,
  };
  const explicitIndependent = source?.independent === true;
  // A source-owned `independent` flag and ledger metadata are not enough to
  // promote an outcome. The validated common builder verifies the direct
  // candidate/source/decision chain when the source supplies it.
  const outcomeEvidence = object(source?.outcomeProvenance) ? source.outcomeProvenance : null;
  const ledgerStatus = outcomeLedgerStatus(outcomeSnapshot);
  const metadataComplete = Boolean(
    outcomeSnapshot.preRegistration
      && outcomeSnapshot.assignmentLedger
      && outcomeSnapshot.contaminationPolicy,
  );
  const measured = outcomeSnapshot.quality === 'observed'
    && explicitIndependent
    && metadataComplete
    && Object.values(values).every((value) => value !== null);
  const reportedValues = measured
    ? values
    : Object.fromEntries(Object.keys(values).map((name) => [name, null]));
  const status = measured
    ? 'observed'
    : (outcomeSnapshot.quality === 'stale'
      ? 'stale'
      : (outcomeSnapshot.quality === 'unmeasurable' ? 'unmeasurable' : 'partial'));
  const outcome = buildValidatedLoopOutcome({
    registry,
    loopId: LOOP_ID,
    quality: status,
    independent: measured,
    numerator: reportedValues.primaryOutcomes,
    denominator: reportedValues.eligibleCohort,
    observedAt: generatedAt?.toISOString() || null,
    evidence: outcomeEvidence,
    reason: measured
      ? 'explicit independent experiment ledger with persistent assignment, guardrails and expiry'
      : (outcomeSnapshot.idle === true
        ? 'no experiment is registered as active; nothing is allocated and no traffic or price change is authorized'
        : `experiment outcome is ${status}; no traffic or price change is authorized`),
    now,
  });
  return {
    ...outcome,
    loopId: LOOP_ID,
    generatedAt: generatedAt?.toISOString() || null,
    eligibleCohort: reportedValues.eligibleCohort,
    assignments: reportedValues.assignments,
    exposures: reportedValues.exposures,
    primaryOutcomes: reportedValues.primaryOutcomes,
    guardrailBreaches: reportedValues.guardrailBreaches,
    persistentAssignments: reportedValues.persistentAssignments,
    contaminatedAssignments: reportedValues.contaminatedAssignments,
    metrics: reportedValues,
    evidence: outcomeSnapshot.evidence || {
      status: 'missing',
      sourcePath: outcomeSnapshot.path,
      sourceRefs: policy.outcome.sourceRefs,
    },
    evidenceStatus: ledgerStatus,
    sourcePath: outcomeSnapshot.path,
    preRegistration: measured ? outcomeSnapshot.preRegistration : null,
    assignmentLedger: measured ? outcomeSnapshot.assignmentLedger : null,
    contaminationPolicy: measured ? outcomeSnapshot.contaminationPolicy : null,
    ledger: {
      status: measured ? 'verified' : ledgerStatus,
      persistent: measured,
      guardrails: measured,
      duration: measured,
    },
    allocationPlan: plan,
    safeToAct: false,
    appliesToTraffic: false,
    trafficMutationAllowed: false,
    priceMutationAllowed: false,
    noAutomaticPriceChange: true,
  };
}

function writeReports(reportDir, verdict, observation, decision) {
  if (!reportDir) return [];
  const dir = path.resolve(reportDir);
  fs.mkdirSync(dir, { recursive: true });
  const files = [
    ['l7-observation.json', observation],
    ['l7-decision.json', decision],
    ['l7-outcome.json', observation.outcome],
    ['l7-report.md', reportMarkdown(verdict, observation, decision)],
  ];
  for (const [name, content] of files) fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
  return files.map(([name]) => path.join(dir, name));
}

function writeActions(reportDir, verdict, now, loopRegistry, loopPolicy) {
  if (!reportDir || verdict.ok || !loopRegistry) return null;
  const file = path.join(path.resolve(reportDir), 'l7-actions.json');
  const outcomes = verdict.snapshot?.outcomes;
  const guardrailBreaches = outcomes?.guardrailBreaches;
  const contaminatedAssignments = outcomes?.contaminatedAssignments;
  const actions = [];
  if ((integer(guardrailBreaches) && guardrailBreaches > 0)
      || (integer(contaminatedAssignments) && contaminatedAssignments > 0)) {
    const guardrailActionClass = actionClassForPolicy(loopPolicy, 'guardrail');
    actions.push({
      actionClass: guardrailActionClass,
      autonomy: validateActionClassAgainstPolicy(loopRegistry, LOOP_ID, guardrailActionClass).requiredAutonomy,
      action: 'recommend stopping the affected bounded canary pending guardrail and contamination review',
      reversible: true,
      appliesToTraffic: false,
      noAutomaticPriceChange: true,
    });
  }
  actions.push(...verdict.candidates);
  fs.writeFileSync(file, `${JSON.stringify({
    loopId: LOOP_ID,
    generatedAt: now.toISOString(),
    appliesToTraffic: false,
    noAutomaticPriceChange: true,
    actions,
    rollback: 'discard runner-local recommendations; restore any canary only through the registered owner and expiry policy',
  }, null, 2)}\n`);
  return file;
}

function writeResult(reportDir, { verdict, issued, actionsWritten, outcome }) {
  if (!reportDir) return null;
  const file = path.join(path.resolve(reportDir), 'l7-result.json');
  const operationalState = verdict.ok
    && verdict.quality === 'zero'
    && verdict.snapshot?.outcomes?.idle === true
    ? 'idle'
    : null;
  fs.writeFileSync(file, `${JSON.stringify({
    loopId: LOOP_ID,
    ok: verdict.ok,
    quality: verdict.quality,
    ...(operationalState ? {
      operationalState,
      idleDeclaration: verdict.snapshot.outcomes,
    } : {}),
    issueCount: verdict.issues.length,
    warningCount: verdict.warnings.length,
    candidateCount: verdict.candidates.length,
    issued,
    actionsWritten,
    outcome,
  }, null, 2)}\n`);
  return file;
}

function issueBody(verdict, decision) {
  return [
    'L7 non può allocare traffico a un esperimento senza registro di assegnazione persistente, outcome pre-registrato, guardrail e durata.',
    '',
    `- Source: ${verdict.sourcePath}`,
    `- Quality: ${verdict.quality}`,
    `- Reason: ${verdict.reason}`,
    `- Decision: ${decision.decision} / ${decision.actionClass}`,
    '',
    'Azione sicura: mantenere invariati traffico, prezzi e configurazione commerciale; proporre soltanto un canary bounded con assegnazione persistente, campione minimo, guardrail espliciti, contaminazione controllata e scadenza.',
    '',
    'Comando di verifica: `node scripts/ci/loop-l7-experiment-allocator.mjs --json --dry-run`',
  ].join('\n');
}

export async function runL7({
  now = new Date(),
  candidatesPath = DEFAULT_CANDIDATES_PATH,
  outcomePath = DEFAULT_OUTCOME_PATH,
  registryPath = DEFAULT_REGISTRY_PATH,
  activeExperimentsPath = DEFAULT_ACTIVE_EXPERIMENTS_PATH,
  maxAgeHours = DEFAULT_MAX_AGE_HOURS,
  // Undefined lets the validated registry set the floor; an explicit value
  // is treated by loadLoopPolicyForRun as a strengthening override only.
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
  let verdict;
  let sourceRegistry = null;
  let sourceOutcomes = null;
  try {
    sourceRegistry = readJson(candidatesPath, 'experimental candidates');
    sourceOutcomes = readOptionalJson(outcomePath);
    const declaredActiveExperiments = object(sourceOutcomes) && sourceOutcomes.activeExperiments === 0
      ? readDeclaredActiveExperimentCount(activeExperimentsPath)
      : undefined;
    verdict = validateExperimentAllocator({
      registry: sourceRegistry,
      outcomes: sourceOutcomes,
    }, {
      now,
      maxAgeHours,
      sourcePath: candidatesPath,
      outcomePath,
      minimumSample: policyMinimumSample,
      loopRegistry,
      declaredActiveExperiments,
    });
  } catch (error) {
    verdict = baseVerdict({ sourcePath: candidatesPath, now, quality: 'unmeasurable', ok: false, reason: error.message });
  }
  const actionClass = verdict.ok
    ? actionClassForPolicy(loopPolicy, 'healthy')
    : actionClassForPolicy(loopPolicy, 'needsReview');
  const actionPolicy = validateActionClassAgainstPolicy(loopRegistry, LOOP_ID, actionClass);
  verdict = {
    ...verdict,
    snapshot: {
      ...verdict.snapshot,
      registry: {
        ...(verdict.snapshot?.registry || {}),
        loopId: LOOP_ID,
        maxAutonomy: loopPolicy.maxAutonomy,
        actionClass,
        requiredAutonomy: actionPolicy.requiredAutonomy,
        actionClasses: loopPolicy.actionClasses,
        actionPolicy: loopPolicy.actionPolicy,
      },
    },
  };
  const allocationPlan = buildAllocationPlan({
    registry: sourceRegistry,
    policy: loopPolicy,
    now,
    ledgerStatus: outcomeLedgerStatus(verdict.snapshot?.outcomes),
  });
  const outcome = buildExperimentOutcome({ source: sourceOutcomes, verdict, policy: loopPolicy, registry: loopRegistry, plan: allocationPlan, now });
  const measurable = verdict.quality === 'observed' && verdict.ok;
  const generatedAt = finiteDate(verdict.snapshot?.outcomes?.generatedAt);
  const observationStart = generatedAt && generatedAt.getTime() <= now.getTime() ? generatedAt.toISOString() : now.toISOString();
  const observation = buildObservation({
    loopId: LOOP_ID,
    goal: loopPolicy.goal,
    owner: loopPolicy.owner,
    oracle: loopPolicy.oracle,
    hypothesis: 'Only an experiment with persistent assignment, sufficient exposure, explicit outcome and clean guardrails merits more traffic.',
    sourceSnapshot: verdict.snapshot || { source: 'experimental-candidates', candidatesPath, outcomePath },
    observationWindow: { start: observationStart, end: now.toISOString(), timezone: 'UTC' },
    cohort: 'pre-registered-experiment-eligible-cohort',
    numerator: measurable ? verdict.snapshot.outcomes?.primaryOutcomes ?? 0 : null,
    denominator: measurable ? verdict.snapshot.outcomes?.eligibleCohort ?? 0 : null,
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
    decision: outcome.independent ? 'candidate' : (verdict.ok ? 'observing' : 'candidate'),
    reason: verdict.reason,
    actionClass,
    rollbackPlan: 'discard runner-local allocation recommendations; stop/restore only through the registered canary owner and expiry policy',
    startedAt: observation.observationWindow.start,
    expiresAt: new Date(now.getTime() + loopPolicy.lifecycle.candidateTtlHours * 3_600_000).toISOString(),
    decidedAt: now.toISOString(),
  });
  const files = writeReports(reportDir, verdict, observation, decision);
  let actionsWritten = false;
  if (apply && reportDir) {
    const actionFile = writeActions(reportDir, verdict, now, loopRegistry, loopPolicy);
    actionsWritten = Boolean(actionFile);
    if (actionFile) files.push(actionFile);
  }
  let issued = false;
  if (issue && !verdict.ok) {
    const issueResult = await createIssueImpl({
      title: ISSUE_TITLE,
      description: issueBody(verdict, decision),
      priority: 2,
      labels: ['monitoring', 'experiments', 'loop-l7'],
      workflow: ISSUE_WORKFLOW,
      loopId: LOOP_ID,
      reason: verdict.reason,
      loopTitles: [ISSUE_TITLE],
    });
    if (!issueResult || issueResult.persisted !== true) {
      throw new Error('L7 issue persistence failed: reportLoopIssue did not confirm persisted=true');
    }
    issued = true;
  } else if (issue) {
    await resolveIssueImpl({ loopId: LOOP_ID, loopTitles: [ISSUE_TITLE], workflow: ISSUE_WORKFLOW });
  }
  const resultFile = writeResult(reportDir, { verdict, issued, actionsWritten, outcome });
  if (resultFile) files.push(resultFile);
  logger.log(`[L7] ${verdict.ok ? 'OK' : 'ACTION REQUIRED'} — ${verdict.reason}`);
  return { verdict, observation, decision, outcome, allocationPlan, files, issued, actionsWritten };
}

function parseArgs(argv) {
  const valueAfter = (name, fallback) => {
    const index = argv.indexOf(name);
    return index === -1 ? fallback : argv[index + 1] || fallback;
  };
  const maxAgeHours = Number(valueAfter('--max-age-hours', DEFAULT_MAX_AGE_HOURS));
  // Keep omission distinct from an override so a registry value below the
  // legacy compatibility constant is still authoritative.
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
    candidatesPath: valueAfter('--candidates', DEFAULT_CANDIDATES_PATH),
    outcomePath: valueAfter('--outcomes', DEFAULT_OUTCOME_PATH),
    registryPath: valueAfter('--registry', DEFAULT_REGISTRY_PATH),
    activeExperimentsPath: valueAfter('--active-experiments', DEFAULT_ACTIVE_EXPERIMENTS_PATH),
    maxAgeHours,
    minimumSample,
    reportDir: valueAfter('--report-dir', process.env.RUNNER_TEMP ? path.join(process.env.RUNNER_TEMP, 'loop-fleet-l7') : path.join(os.tmpdir(), 'loop-fleet-l7')),
  };
}

export async function main({ argv = process.argv.slice(2), logger = console } = {}) {
  const options = parseArgs(argv);
  const runLogger = options.json ? { ...logger, log: () => {} } : logger;
  const result = await runL7({ ...options, issue: options.issue && !options.dryRun, logger: runLogger });
  if (options.json) logger.log(JSON.stringify({
    verdict: result.verdict,
    observation: result.observation,
    decision: result.decision,
    outcome: result.outcome,
    allocationPlan: result.allocationPlan,
    issued: result.issued,
    actionsWritten: result.actionsWritten,
  }, null, 2));
  if (options.strict && !result.verdict.ok) process.exitCode = 2;
  return result;
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((error) => {
    console.error(`[L7] fatal: ${error.message}`);
    process.exitCode = 1;
  });
}
