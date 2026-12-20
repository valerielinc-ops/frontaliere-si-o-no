#!/usr/bin/env node

/**
 * Shared contract for the loop fleet.
 *
 * The fleet records observations separately from decisions. A missing source
 * is not a zero, and an agent cannot make its own prose the oracle for the
 * result it claims to have produced. This module is deliberately dependency
 * free so every scheduled loop can use it in a sparse checkout.
 */
import fs from 'node:fs';
import path from 'node:path';

export const LOOP_STATES = Object.freeze([
  'unmeasurable',
  'observing',
  'candidate',
  'canary',
  'adopted',
  'rolled_back',
  'inconclusive',
]);

export const QUALITY_STATES = Object.freeze([
  'observed',
  'zero',
  'missing',
  'stale',
  'partial',
  'unmeasurable',
]);

// Outcome status deliberately mirrors quality status. A healthy-looking run
// without an independently joined outcome is still not a measured outcome.
export const OUTCOME_STATES = Object.freeze([...QUALITY_STATES]);

export const AUTONOMY_LEVELS = Object.freeze(['A0', 'A1', 'A2', 'A3', 'A4']);

export const AUTONOMY_ORDER = Object.freeze({ A0: 0, A1: 1, A2: 2, A3: 3, A4: 4 });

export function text(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

// Lifecycle events are deliberately narrower than the loop state machine:
// the first two are emitted by the recorder, while the remaining events can
// only be asserted by an independent PR/Actions observer.  In particular,
// the recorder must never infer a merge or a rollback from a local decision.
export const LIFECYCLE_EVENT_TYPES = Object.freeze([
  'candidate',
  'owner_assigned',
  'pr_opened',
  'tests_passed',
  'review_approved',
  'merged',
  'post_merge_verified',
  'rollback_requested',
  'rolled_back',
  'inconclusive',
]);

export const REQUIRED_LIFECYCLE_EVENT_TYPES = Object.freeze([
  'candidate',
  'owner_assigned',
  'pr_opened',
  'tests_passed',
  'review_approved',
  'merged',
  'post_merge_verified',
]);

const NON_MEASURABLE_QUALITY = new Set(['missing', 'partial', 'unmeasurable']);
const REQUIRED_LOOP_FIELDS = [
  'loopId',
  'goal',
  'owner',
  'oracle',
  'cadence',
  'primaryMetric',
  'minimumSample',
  'maxAutonomy',
  'actionClasses',
  'actionPolicy',
  'guardrails',
  'sourceRefs',
  'outcome',
  'lifecycle',
];

const LIFECYCLE_FIELDS = Object.freeze([
  'candidateTtlHours',
  'ownerSlaHours',
  'postMergeVerificationHours',
  'rollbackOwner',
]);

const ALLOCATION_POLICY_FIELDS = Object.freeze([
  'persistent',
  'assignmentMethod',
  'assignmentKey',
  'boundedCanary',
  'contaminationPolicy',
  'trafficMutationAllowed',
  'priceMutationAllowed',
  'noAutomaticPriceChange',
]);

const LOOP_POLICY_REQUIREMENTS = Object.freeze(['allocation']);

const BOUNDED_CANARY_FIELDS = Object.freeze([
  'enabled',
  'maxExposure',
  'requiresReviewedApproval',
]);

const CONTAMINATION_POLICY_FIELDS = Object.freeze([
  'controlled',
  'key',
  'rejectReassignment',
  'rejectCrossCandidateExposure',
]);

function fail(message) {
  throw new TypeError(`loop-fleet contract: ${message}`);
}

function requireText(value, name) {
  if (typeof value !== 'string' || value.trim() === '') fail(`${name} must be a non-empty string`);
  return value.trim();
}

function requirePositiveInteger(value, name, { allowZero = false } = {}) {
  if (!Number.isInteger(value) || (allowZero ? value < 0 : value < 1)) {
    fail(`${name} must be an ${allowZero ? 'non-negative' : 'positive'} integer`);
  }
  return value;
}

function requireIso(value, name) {
  const text = requireText(value, name);
  if (!Number.isFinite(Date.parse(text))) fail(`${name} must be an ISO timestamp`);
  return text;
}

function requireArray(value, name) {
  if (!Array.isArray(value) || value.length === 0) fail(`${name} must be a non-empty array`);
  return value;
}

function requireTextArray(value, name) {
  requireArray(value, name);
  const seen = new Set();
  for (const item of value) {
    const text = requireText(item, `${name} item`);
    if (seen.has(text)) fail(`${name} contains duplicate ${text}`);
    seen.add(text);
  }
  return value;
}

function requireTextArrayAllowEmpty(value, name) {
  if (!Array.isArray(value)) fail(`${name} must be an array`);
  const seen = new Set();
  for (const item of value) {
    const text = requireText(item, `${name} item`);
    if (seen.has(text)) fail(`${name} contains duplicate ${text}`);
    seen.add(text);
  }
  return value;
}

function requireSourceRefSets(value, name) {
  if (value === undefined || (Array.isArray(value) && value.length === 0)) return [];
  if (!Array.isArray(value) || value.length === 0) fail(`${name} must be a non-empty array`);
  const seen = new Set();
  const sets = value.map((sourceRefs, index) => {
    const normalized = [...requireTextArray(sourceRefs, `${name}[${index}]`)];
    const key = JSON.stringify([...normalized].sort());
    if (seen.has(key)) fail(`${name} contains duplicate source reference set`);
    seen.add(key);
    return normalized;
  });
  return sets;
}

function requireOutcomeContract(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${name} must be an object`);
  if (value.allowNumeratorExceedDenominator !== undefined
      && typeof value.allowNumeratorExceedDenominator !== 'boolean') {
    fail(`${name}.allowNumeratorExceedDenominator must be boolean`);
  }
  const historicalSourceRefs = requireSourceRefSets(value.historicalSourceRefs, `${name}.historicalSourceRefs`);
  const historicalSourceRefsBefore = value.historicalSourceRefsBefore === undefined || value.historicalSourceRefsBefore === null
    ? null
    : requireIso(value.historicalSourceRefsBefore, `${name}.historicalSourceRefsBefore`);
  if (historicalSourceRefs.length > 0 && !historicalSourceRefsBefore) {
    fail(`${name}.historicalSourceRefsBefore is required when historicalSourceRefs are declared`);
  }
  if (historicalSourceRefs.length === 0 && historicalSourceRefsBefore) {
    fail(`${name}.historicalSourceRefsBefore requires historicalSourceRefs`);
  }
  return {
    outcomeId: requireText(value.outcomeId, `${name}.outcomeId`),
    sourceRefs: [...requireTextArray(value.sourceRefs, `${name}.sourceRefs`)],
    historicalSourceRefs,
    historicalSourceRefsBefore,
    requiredFields: [...requireTextArray(value.requiredFields, `${name}.requiredFields`)],
    allowNumeratorExceedDenominator: value.allowNumeratorExceedDenominator === true,
  };
}

function requireLifecycle(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${name} must be an object`);
  for (const key of Object.keys(value)) {
    if (!LIFECYCLE_FIELDS.includes(key)) fail(`${name}.${key} is not a supported lifecycle field`);
  }
  return {
    candidateTtlHours: requirePositiveInteger(value.candidateTtlHours, `${name}.candidateTtlHours`),
    ownerSlaHours: requirePositiveInteger(value.ownerSlaHours, `${name}.ownerSlaHours`),
    postMergeVerificationHours: requirePositiveInteger(value.postMergeVerificationHours, `${name}.postMergeVerificationHours`),
    rollbackOwner: requireText(value.rollbackOwner, `${name}.rollbackOwner`),
  };
}

function requireBoolean(value, name) {
  if (typeof value !== 'boolean') fail(`${name} must be boolean`);
  return value;
}

function requirePolicyRequirements(value, name) {
  const requirements = value === undefined ? [] : requireTextArrayAllowEmpty(value, name);
  for (const requirement of requirements) {
    if (!LOOP_POLICY_REQUIREMENTS.includes(requirement)) {
      fail(`${name} contains unsupported requirement ${requirement}`);
    }
  }
  return [...requirements];
}

function rejectUnknownKeys(value, allowed, name) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(`${name}.${key} is not a supported field`);
  }
}

function requireAllocationPolicy(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${name} must be an object`);
  rejectUnknownKeys(value, ALLOCATION_POLICY_FIELDS, name);
  if (value.persistent !== true) fail(`${name}.persistent must be true`);
  const boundedCanary = value.boundedCanary;
  if (!boundedCanary || typeof boundedCanary !== 'object' || Array.isArray(boundedCanary)) {
    fail(`${name}.boundedCanary must be an object`);
  }
  rejectUnknownKeys(boundedCanary, BOUNDED_CANARY_FIELDS, `${name}.boundedCanary`);
  requireBoolean(boundedCanary.enabled, `${name}.boundedCanary.enabled`);
  requirePositiveInteger(boundedCanary.maxExposure, `${name}.boundedCanary.maxExposure`, { allowZero: true });
  requireBoolean(boundedCanary.requiresReviewedApproval, `${name}.boundedCanary.requiresReviewedApproval`);
  // This runner only produces a reviewed plan. A registry change must not
  // silently turn it into a live traffic mutator.
  if (boundedCanary.enabled !== false) fail(`${name}.boundedCanary.enabled must be false until a reviewed canary executor exists`);
  if (boundedCanary.maxExposure !== 0) fail(`${name}.boundedCanary.maxExposure must be 0 until a reviewed canary executor exists`);
  if (boundedCanary.requiresReviewedApproval !== true) fail(`${name}.boundedCanary.requiresReviewedApproval must be true`);

  const contaminationPolicy = value.contaminationPolicy;
  if (!contaminationPolicy || typeof contaminationPolicy !== 'object' || Array.isArray(contaminationPolicy)) {
    fail(`${name}.contaminationPolicy must be an object`);
  }
  rejectUnknownKeys(contaminationPolicy, CONTAMINATION_POLICY_FIELDS, `${name}.contaminationPolicy`);
  requireBoolean(contaminationPolicy.controlled, `${name}.contaminationPolicy.controlled`);
  requireBoolean(contaminationPolicy.rejectReassignment, `${name}.contaminationPolicy.rejectReassignment`);
  requireBoolean(contaminationPolicy.rejectCrossCandidateExposure, `${name}.contaminationPolicy.rejectCrossCandidateExposure`);
  if (contaminationPolicy.controlled !== true) fail(`${name}.contaminationPolicy.controlled must be true`);
  if (contaminationPolicy.rejectReassignment !== true) fail(`${name}.contaminationPolicy.rejectReassignment must be true`);
  if (contaminationPolicy.rejectCrossCandidateExposure !== true) fail(`${name}.contaminationPolicy.rejectCrossCandidateExposure must be true`);

  const assignmentMethod = requireText(value.assignmentMethod, `${name}.assignmentMethod`);
  const assignmentKey = requireText(value.assignmentKey, `${name}.assignmentKey`);
  const contaminationKey = requireText(contaminationPolicy.key, `${name}.contaminationPolicy.key`);
  if (contaminationKey !== assignmentKey) fail(`${name}.contaminationPolicy.key must match assignmentKey`);
  requireBoolean(value.trafficMutationAllowed, `${name}.trafficMutationAllowed`);
  requireBoolean(value.priceMutationAllowed, `${name}.priceMutationAllowed`);
  requireBoolean(value.noAutomaticPriceChange, `${name}.noAutomaticPriceChange`);
  if (value.trafficMutationAllowed !== false) fail(`${name}.trafficMutationAllowed must be false`);
  if (value.priceMutationAllowed !== false) fail(`${name}.priceMutationAllowed must be false`);
  if (value.noAutomaticPriceChange !== true) fail(`${name}.noAutomaticPriceChange must be true`);
  return {
    persistent: true,
    assignmentMethod,
    assignmentKey,
    boundedCanary: {
      enabled: false,
      maxExposure: 0,
      requiresReviewedApproval: true,
    },
    contaminationPolicy: {
      controlled: true,
      key: contaminationKey,
      rejectReassignment: true,
      rejectCrossCandidateExposure: true,
    },
    trafficMutationAllowed: false,
    priceMutationAllowed: false,
    noAutomaticPriceChange: true,
  };
}

function requireSourceCatalog(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('registry sourceCatalog must be an object');
  const entries = Object.entries(value);
  if (entries.length === 0) fail('registry sourceCatalog must not be empty');
  const catalog = {};
  for (const [key, label] of entries) {
    const sourceKey = requireText(key, 'sourceCatalog key');
    catalog[sourceKey] = requireText(label, `sourceCatalog.${sourceKey}`);
  }
  return catalog;
}

function requireActionPolicy(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${name} must be an object`);
  const entries = Object.entries(value);
  if (entries.length === 0) fail(`${name} must not be empty`);
  const policy = {};
  for (const [key, actionClass] of entries) {
    const policyKey = requireText(key, `${name} key`);
    policy[policyKey] = requireText(actionClass, `${name}.${policyKey}`);
  }
  return policy;
}

function finiteOrNull(value, name) {
  if (value !== null && (!Number.isFinite(value) || typeof value !== 'number')) {
    fail(`${name} must be a finite number or null`);
  }
  return value;
}

export function validateLoopRegistry(registry) {
  if (!registry || typeof registry !== 'object') fail('registry must be an object');
  if (registry.schemaVersion !== 1) fail('registry schemaVersion must be 1');
  if (!Array.isArray(registry.states) || JSON.stringify(registry.states) !== JSON.stringify(LOOP_STATES)) {
    fail('registry states do not match the shared state machine');
  }
  if (!Array.isArray(registry.qualityStates) || JSON.stringify(registry.qualityStates) !== JSON.stringify(QUALITY_STATES)) {
    fail('registry qualityStates do not match the shared quality states');
  }
  const sourceCatalog = requireSourceCatalog(registry.sourceCatalog);
  const autonomy = registry.autonomyLevels;
  if (!autonomy || typeof autonomy !== 'object' || AUTONOMY_LEVELS.some((level) => !autonomy[level])) {
    fail('registry must declare every autonomy level A0-A4');
  }
  const loops = requireArray(registry.loops, 'registry loops');
  const normalizedLoops = [];
  const ids = new Set();
  const outcomeIds = new Set();
  const declaredActionClasses = new Set();
  for (const loop of loops) {
    if (!loop || typeof loop !== 'object') fail('each loop must be an object');
    for (const field of REQUIRED_LOOP_FIELDS) {
      if (!(field in loop)) fail(`${field} missing for loop`);
    }
    const id = requireText(loop.loopId, 'loopId');
    if (ids.has(id)) fail(`duplicate loopId ${id}`);
    ids.add(id);
    requireText(loop.goal, `${id}.goal`);
    requireText(loop.owner, `${id}.owner`);
    requireText(loop.oracle, `${id}.oracle`);
    requireText(loop.cadence, `${id}.cadence`);
    requireText(loop.primaryMetric, `${id}.primaryMetric`);
    requirePositiveInteger(loop.minimumSample, `${id}.minimumSample`);
    if (!AUTONOMY_LEVELS.includes(loop.maxAutonomy)) fail(`${id}.maxAutonomy is not A0-A4`);
    requireTextArray(loop.actionClasses, `${id}.actionClasses`);
    requireTextArray(loop.guardrails, `${id}.guardrails`);
    requireTextArray(loop.sourceRefs, `${id}.sourceRefs`);
    const policyRequirements = requirePolicyRequirements(loop.policyRequirements, `${id}.policyRequirements`);
    for (const sourceRef of loop.sourceRefs) {
      if (!Object.hasOwn(sourceCatalog, sourceRef)) fail(`${id}.sourceRefs references undeclared ${sourceRef}`);
    }
    const outcome = requireOutcomeContract(loop.outcome, `${id}.outcome`);
    if (outcomeIds.has(outcome.outcomeId)) fail(`duplicate outcomeId ${outcome.outcomeId}`);
    outcomeIds.add(outcome.outcomeId);
    for (const sourceRef of outcome.sourceRefs) {
      if (!Object.hasOwn(sourceCatalog, sourceRef)) fail(`${id}.outcome.sourceRefs references undeclared ${sourceRef}`);
      if (!loop.sourceRefs.includes(sourceRef)) fail(`${id}.outcome.sourceRefs is not declared by ${id}.sourceRefs: ${sourceRef}`);
    }
    for (const [index, historicalSourceRefs] of outcome.historicalSourceRefs.entries()) {
      for (const sourceRef of historicalSourceRefs) {
        if (!Object.hasOwn(sourceCatalog, sourceRef)) {
          fail(`${id}.outcome.historicalSourceRefs[${index}] references undeclared ${sourceRef}`);
        }
      }
    }
    const lifecycle = requireLifecycle(loop.lifecycle, `${id}.lifecycle`);
    const actionPolicy = requireActionPolicy(loop.actionPolicy, `${id}.actionPolicy`);
    const hasAllocationRequirement = policyRequirements.includes('allocation');
    const hasAllocationPolicy = loop.allocationPolicy !== undefined;
    if (hasAllocationRequirement && !hasAllocationPolicy) {
      fail(`${id}.allocationPolicy is required by policyRequirements`);
    }
    if (!hasAllocationRequirement && hasAllocationPolicy) {
      fail(`${id}.allocationPolicy requires policyRequirements to include allocation`);
    }
    const allocationPolicy = hasAllocationPolicy
      ? requireAllocationPolicy(loop.allocationPolicy, `${id}.allocationPolicy`)
      : undefined;
    for (const actionClass of loop.actionClasses) {
      for (const part of actionClass.split('+').map((value) => value.trim()).filter(Boolean)) {
        declaredActionClasses.add(part);
      }
    }
    normalizedLoops.push({
      ...loop,
      sourceRefs: [...loop.sourceRefs],
      policyRequirements,
      outcome,
      lifecycle,
      actionPolicy,
      ...(allocationPolicy ? { allocationPolicy } : {}),
    });
  }
  const actionAutonomyMap = registry.actionAutonomy;
  if (!actionAutonomyMap || typeof actionAutonomyMap !== 'object' || Array.isArray(actionAutonomyMap)) {
    fail('registry must declare actionAutonomy for every action class');
  }
  for (const [actionClass, level] of Object.entries(actionAutonomyMap)) {
    requireText(actionClass, 'actionAutonomy key');
    if (!AUTONOMY_LEVELS.includes(level)) fail(`actionAutonomy.${actionClass} is not A0-A4`);
    if (!declaredActionClasses.has(actionClass)) fail(`actionAutonomy.${actionClass} is not declared by any loop`);
  }
  for (const actionClass of declaredActionClasses) {
    if (!Object.hasOwn(actionAutonomyMap, actionClass)) fail(`actionAutonomy is missing ${actionClass}`);
  }
  for (const loop of normalizedLoops) {
    for (const actionClass of loop.actionClasses) {
      const requiredAutonomy = actionAutonomy(actionClass, actionAutonomyMap);
      if (AUTONOMY_ORDER[requiredAutonomy] > AUTONOMY_ORDER[loop.maxAutonomy]) {
        fail(`${loop.loopId}.actionClasses ${actionClass} requires ${requiredAutonomy}, registry maximum is ${loop.maxAutonomy}`);
      }
    }
  }
  for (const loop of normalizedLoops) {
    for (const [key, actionClass] of Object.entries(loop.actionPolicy || {})) {
      const parts = actionClassParts(actionClass);
      const unsupported = parts.filter((part) => !loop.actionClasses.includes(part));
      if (unsupported.length) {
        fail(`${loop.loopId}.actionPolicy.${key} is not allowed by registry: ${unsupported.join(', ')}`);
      }
      const requiredAutonomy = actionAutonomy(actionClass, actionAutonomyMap);
      if (AUTONOMY_ORDER[requiredAutonomy] > AUTONOMY_ORDER[loop.maxAutonomy]) {
        fail(`${loop.loopId}.actionPolicy.${key} requires ${requiredAutonomy}, registry maximum is ${loop.maxAutonomy}`);
      }
    }
  }
  return { ...registry, sourceCatalog, loops: normalizedLoops, actionAutonomy: { ...actionAutonomyMap } };
}

export function actionClassParts(actionClass) {
  const value = requireText(actionClass, 'actionClass');
  const parts = value.split('+').map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) fail('actionClass must contain at least one class');
  return [...new Set(parts)];
}

export function actionAutonomy(actionClass, actionAutonomyMap) {
  const parts = actionClassParts(actionClass);
  if (!actionAutonomyMap || typeof actionAutonomyMap !== 'object' || Array.isArray(actionAutonomyMap)) {
    fail('actionAutonomy mapping is required');
  }
  const unknown = parts.filter((part) => !Object.hasOwn(actionAutonomyMap, part));
  if (unknown.length) fail(`actionClass has no autonomy mapping: ${unknown.join(', ')}`);
  return parts.reduce((highest, part) => {
    const level = actionAutonomyMap[part];
    if (!AUTONOMY_LEVELS.includes(level)) fail(`actionAutonomy.${part} is not A0-A4`);
    return AUTONOMY_ORDER[level] > AUTONOMY_ORDER[highest] ? level : highest;
  }, 'A0');
}

/** Resolve one producer action from the validated loop registry policy. */
export function actionClassForPolicy(policy, key) {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) fail('loop policy is required');
  const policyKey = requireText(key, 'actionPolicy key');
  const actionClass = policy.actionPolicy?.[policyKey];
  if (actionClass === undefined) fail(`${policy.loopId}.actionPolicy.${policyKey} is missing`);
  return requireText(actionClass, `${policy.loopId}.actionPolicy.${policyKey}`);
}

export function findLoopPolicy(registry, loopId) {
  const validated = validateLoopRegistry(registry);
  const policy = validated.loops.find((loop) => loop.loopId === loopId);
  if (!policy) fail(`registry has no policy for ${requireText(loopId, 'loopId')}`);
  return policy;
}

/** Load and validate one loop policy from a repository-local registry file. */
export function loadLoopPolicy(registryPath, loopId) {
  const absolute = path.resolve(registryPath);
  if (!fs.existsSync(absolute)) fail(`registry is missing: ${registryPath}`);
  let registry;
  try {
    registry = JSON.parse(fs.readFileSync(absolute, 'utf8'));
  } catch (error) {
    fail(`registry is invalid JSON: ${error.message}`);
  }
  const validated = validateLoopRegistry(registry);
  const policy = validated.loops.find((loop) => loop.loopId === requireText(loopId, 'loopId'));
  if (!policy) fail(`registry has no policy for ${loopId}`);
  return { registry: validated, policy };
}

/**
 * Load the policy used by a runner and make its minimum sample authoritative.
 * A CLI/test override may strengthen the caller's request, but it may never
 * lower the floor declared by the registry.
 */
export function loadLoopPolicyForRun(registryPath, loopId, requestedMinimumSample) {
  const loaded = loadLoopPolicy(registryPath, loopId);
  const policyMinimumSample = loaded.policy.minimumSample;
  if (requestedMinimumSample !== undefined) {
    if (!Number.isInteger(requestedMinimumSample) || requestedMinimumSample < 1) {
      fail(`${loopId} minimumSample override must be a positive integer`);
    }
    if (requestedMinimumSample < policyMinimumSample) {
      fail(`${loopId} minimumSample override ${requestedMinimumSample} is below registry minimum ${policyMinimumSample}`);
    }
  }
  return {
    ...loaded,
    minimumSample: requestedMinimumSample === undefined
      ? policyMinimumSample
      : Math.max(policyMinimumSample, requestedMinimumSample),
  };
}

export function validateActionClassAgainstPolicy(registry, loopId, actionClass) {
  const validated = validateLoopRegistry(registry);
  const policy = validated.loops.find((loop) => loop.loopId === loopId);
  if (!policy) fail(`registry has no policy for ${requireText(loopId, 'loopId')}`);
  const parts = actionClassParts(actionClass);
  const unsupported = parts.filter((part) => !policy.actionClasses.includes(part));
  if (unsupported.length) {
    fail(`${loopId} actionClass ${actionClass} is not allowed by registry: ${unsupported.join(', ')}`);
  }
  const requiredAutonomy = actionAutonomy(actionClass, validated.actionAutonomy);
  if (AUTONOMY_ORDER[requiredAutonomy] > AUTONOMY_ORDER[policy.maxAutonomy]) {
    fail(`${loopId} actionClass ${actionClass} requires ${requiredAutonomy}, registry maximum is ${policy.maxAutonomy}`);
  }
  return {
    loopId,
    actionClass,
    actionClasses: parts,
    requiredAutonomy,
    maxAutonomy: policy.maxAutonomy,
    policy,
  };
}

function sourceRefsMatch(actual, expected) {
  return Array.isArray(actual)
    && Array.isArray(expected)
    && actual.length === expected.length
    && actual.every((sourceRef) => expected.includes(sourceRef))
    && expected.every((sourceRef) => actual.includes(sourceRef));
}

export function historicalSourceRefsMatchPolicy(actual, {
  historicalSourceRefs = [],
  historicalSourceRefsBefore = null,
  recordedAt = null,
} = {}) {
  if (!historicalSourceRefsBefore) return false;
  const recordedAtMs = Date.parse(String(recordedAt ?? ''));
  const cutoffMs = Date.parse(String(historicalSourceRefsBefore));
  return Number.isFinite(recordedAtMs)
    && Number.isFinite(cutoffMs)
    && recordedAtMs < cutoffMs
    && historicalSourceRefs.some((sourceRefs) => sourceRefsMatch(actual, sourceRefs));
}

function validateOutcomeAgainstPolicyInternal(registry, loopId, outcome, allowHistorical) {
  const policy = findLoopPolicy(registry, loopId);
  if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)) {
    fail(`${loopId}.outcome must be an object`);
  }
  const normalized = buildOutcome(outcome);
  if (normalized.outcomeId !== policy.outcome.outcomeId) {
    fail(`${loopId}.outcomeId ${normalized.outcomeId} does not match ${policy.outcome.outcomeId}`);
  }
  if (normalized.primaryMetric !== policy.primaryMetric) {
    fail(`${loopId}.outcome primaryMetric ${normalized.primaryMetric} does not match ${policy.primaryMetric}`);
  }
  if (normalized.allowNumeratorExceedDenominator !== policy.outcome.allowNumeratorExceedDenominator) {
    fail(`${loopId}.outcome denominator policy does not match the registry`);
  }
  const currentSourceRefsMatch = sourceRefsMatch(normalized.sourceRefs, policy.outcome.sourceRefs);
  const historicalSourceRefsMatch = allowHistorical
    && historicalSourceRefsMatchPolicy(normalized.sourceRefs, {
      historicalSourceRefs: policy.outcome.historicalSourceRefs,
      historicalSourceRefsBefore: policy.outcome.historicalSourceRefsBefore,
      recordedAt: normalized.recordedAt,
    });
  if (!currentSourceRefsMatch && !historicalSourceRefsMatch) {
    fail(`${loopId}.outcome.sourceRefs must exactly match the registry declaration`);
  }
  const undeclaredPresentFields = normalized.requiredFieldsPresent
    .filter((field) => !policy.outcome.requiredFields.includes(field));
  const undeclaredMissingFields = normalized.missingFields
    .filter((field) => !policy.outcome.requiredFields.includes(field));
  if (undeclaredPresentFields.length || undeclaredMissingFields.length) {
    fail(`${loopId}.outcome field status contains an undeclared field`);
  }
  const missingRequiredFields = policy.outcome.requiredFields.filter((field) => !normalized.requiredFieldsPresent.includes(field));
  if ((normalized.status === 'observed' || normalized.status === 'zero') && missingRequiredFields.length) {
    fail(`${loopId}.outcome is missing required fields: ${missingRequiredFields.join(', ')}`);
  }
  if ((normalized.status === 'observed' || normalized.status === 'zero') && !normalized.independent) {
    fail(`${loopId}.measured outcome must be independent`);
  }
  return { loopId, policy, outcome: normalized, missingRequiredFields };
}

export function validateOutcomeAgainstPolicy(registry, loopId, outcome) {
  return validateOutcomeAgainstPolicyInternal(registry, loopId, outcome, false);
}

/** Validate a record already persisted in the durable ledger.
 *
 * Historical source refs are accepted only when the registry supplies a
 * migration cutoff and the record proves that it predates that cutoff. New
 * artifact/current-run validation must use validateOutcomeAgainstPolicy().
 */
export function validateHistoricalOutcomeAgainstPolicy(registry, loopId, outcome) {
  return validateOutcomeAgainstPolicyInternal(registry, loopId, outcome, true);
}

export function validateDecisionLifecycle(registry, loopId, decision) {
  const policy = findLoopPolicy(registry, loopId);
  if (!decision || typeof decision !== 'object') fail('decision must be an object');
  const startedAt = requireIso(decision.startedAt, `${loopId}.decision.startedAt`);
  const expiresAt = requireIso(decision.expiresAt, `${loopId}.decision.expiresAt`);
  const decidedAt = requireIso(decision.decidedAt, `${loopId}.decision.decidedAt`);
  const startedMs = Date.parse(startedAt);
  const decisionMs = Date.parse(decidedAt);
  const expiresMs = Date.parse(expiresAt);
  if (decisionMs < startedMs) fail(`${loopId}.decision.decidedAt cannot precede startedAt`);
  if (expiresMs < startedMs) fail(`${loopId}.decision.expiresAt cannot precede startedAt`);
  const ttlLimit = decisionMs + policy.lifecycle.candidateTtlHours * 3_600_000;
  if (expiresMs > ttlLimit) {
    fail(`${loopId}.decision.expiresAt exceeds candidate TTL of ${policy.lifecycle.candidateTtlHours} hours`);
  }
  return {
    loopId,
    startedAt,
    decidedAt,
    expiresAt,
    lifecycle: policy.lifecycle,
    withinCandidateTtl: true,
  };
}

export function buildLifecycleEvent({
  eventType,
  loopId,
  candidateId,
  owner,
  sourceRecordId,
  sourceRefs,
  lifecycle,
  occurredAt,
  artifactOrPr = null,
  recordedAt = new Date().toISOString(),
}) {
  if (!LIFECYCLE_EVENT_TYPES.includes(eventType)) fail(`unknown lifecycle event type ${eventType}`);
  requireText(loopId, 'lifecycle event loopId');
  requireText(candidateId, 'lifecycle event candidateId');
  requireText(owner, 'lifecycle event owner');
  requireText(sourceRecordId, 'lifecycle event sourceRecordId');
  requireTextArray(sourceRefs, 'lifecycle event sourceRefs');
  const normalizedLifecycle = requireLifecycle(lifecycle, 'lifecycle event lifecycle');
  requireIso(occurredAt, 'lifecycle event occurredAt');
  if (artifactOrPr !== null) requireText(artifactOrPr, 'lifecycle event artifactOrPr');
  requireIso(recordedAt, 'lifecycle event recordedAt');
  return {
    recordType: 'lifecycle-event',
    schemaVersion: 1,
    eventType,
    loopId: loopId.trim(),
    candidateId: candidateId.trim(),
    owner: owner.trim(),
    sourceRecordId: sourceRecordId.trim(),
    sourceRefs: [...sourceRefs],
    lifecycle: normalizedLifecycle,
    occurredAt,
    artifactOrPr,
    recordedAt,
  };
}

function validateLifecycleEventInternal(registry, loopId, event, allowHistorical) {
  const policy = findLoopPolicy(registry, loopId);
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    fail(`${loopId}.lifecycle event must be an object`);
  }
  if (event.recordType !== 'lifecycle-event') {
    fail(`${loopId}.lifecycle event recordType is ${event.recordType || 'missing'}`);
  }
  if (event.schemaVersion !== 1) fail(`${loopId}.lifecycle event schemaVersion must be 1`);
  if (event.loopId !== loopId) fail(`${loopId}.lifecycle event belongs to ${event.loopId || 'unknown'}`);
  requireText(event.recordId, `${loopId}.lifecycle event recordId`);
  if (!Object.hasOwn(event, 'recordedAt') || event.recordedAt === undefined) {
    fail(`${loopId}.lifecycle event recordedAt is required`);
  }
  const normalized = buildLifecycleEvent(event);
  const currentSourceRefsMatch = sourceRefsMatch(normalized.sourceRefs, policy.sourceRefs);
  const historicalSourceRefsMatch = allowHistorical
    && historicalSourceRefsMatchPolicy(normalized.sourceRefs, {
      historicalSourceRefs: policy.outcome.historicalSourceRefs,
      historicalSourceRefsBefore: policy.outcome.historicalSourceRefsBefore,
      recordedAt: normalized.recordedAt,
    });
  if (!currentSourceRefsMatch && !historicalSourceRefsMatch) {
    fail(`${loopId}.lifecycle event sourceRefs must exactly match the registry declaration`);
  }
  if (JSON.stringify(normalized.lifecycle) !== JSON.stringify(policy.lifecycle)) {
    fail(`${loopId}.lifecycle event lifecycle metadata does not match the registry`);
  }
  return { loopId, policy, event: normalized };
}

export function validateLifecycleEvent(registry, loopId, event) {
  return validateLifecycleEventInternal(registry, loopId, event, false);
}

/** Validate a lifecycle event already persisted in the durable ledger. */
export function validateHistoricalLifecycleEvent(registry, loopId, event) {
  return validateLifecycleEventInternal(registry, loopId, event, true);
}

const ORDERED_LIFECYCLE_EVENTS = new Map(REQUIRED_LIFECYCLE_EVENT_TYPES.map((eventType, index) => [eventType, index]));
const EVIDENCE_REQUIRED_LIFECYCLE_EVENTS = Object.freeze([
  'pr_opened',
  'tests_passed',
  'review_approved',
  'merged',
  'post_merge_verified',
]);
const TERMINAL_LIFECYCLE_EVENTS = Object.freeze([
  'rollback_requested',
  'rolled_back',
  'inconclusive',
]);

function lifecycleEventTime(events, eventType) {
  const event = [...events]
    .filter((candidate) => candidate.eventType === eventType)
    .map((candidate, index) => ({ candidate, index, time: Date.parse(candidate.occurredAt || '') }))
    .filter(({ time }) => Number.isFinite(time))
    .sort((left, right) => left.time - right.time || left.index - right.index)
    .at(0)?.candidate;
  return event ? new Date(event.occurredAt).toISOString() : null;
}

function terminalLifecycleErrors(events, eventTypes) {
  const has = (eventType) => eventTypes.includes(eventType);
  const postMergeVerifiedAt = lifecycleEventTime(events, 'post_merge_verified');
  const rollbackRequestedAt = lifecycleEventTime(events, 'rollback_requested');
  const rolledBackAt = lifecycleEventTime(events, 'rolled_back');
  const errors = [];

  // Rollback is a post-merge recovery path, not an alternative to the
  // candidate -> PR -> merge -> verification chain.
  if (has('rollback_requested') && !has('post_merge_verified')) {
    errors.push('rollback_requested requires post_merge_verified');
  }
  if (has('rolled_back') && !has('rollback_requested')) {
    errors.push('rolled_back requires rollback_requested');
  }
  if (postMergeVerifiedAt && rollbackRequestedAt
      && Date.parse(rollbackRequestedAt) < Date.parse(postMergeVerifiedAt)) {
    errors.push('rollback_requested occurs before post_merge_verified');
  }
  if (rollbackRequestedAt && rolledBackAt
      && Date.parse(rolledBackAt) < Date.parse(rollbackRequestedAt)) {
    errors.push('rolled_back occurs before rollback_requested');
  }
  if (has('inconclusive') && TERMINAL_LIFECYCLE_EVENTS.some((eventType) =>
    eventType !== 'inconclusive' && has(eventType))) {
    errors.push('inconclusive conflicts with a rollback terminal');
  }
  if (has('inconclusive') && (has('merged') || has('post_merge_verified'))) {
    errors.push('inconclusive conflicts with a merged candidate');
  }
  return errors;
}

/**
 * Validate terminal invariants for a candidate before a new event is written.
 * Read-only summaries report these contradictions; writers must reject them.
 */
export function validateLifecycleCandidateTerminalChain(candidateId, events) {
  const normalizedCandidateId = requireText(candidateId, 'candidateId');
  if (!Array.isArray(events) || events.length === 0) {
    fail(`${normalizedCandidateId}.lifecycle events must be a non-empty array`);
  }
  for (const event of events) {
    const eventCandidateId = requireText(event?.candidateId, `${normalizedCandidateId}.candidateId`);
    if (eventCandidateId !== normalizedCandidateId) {
      fail(`${normalizedCandidateId}.lifecycle event belongs to ${eventCandidateId}`);
    }
  }
  const eventTypes = [...new Set(events.map((event) => event.eventType))];
  const errors = [
    ...terminalLifecycleErrors(events, eventTypes),
    ...TERMINAL_LIFECYCLE_EVENTS
      .filter((eventType) => events.filter((event) => event.eventType === eventType).length > 1)
      .map((eventType) => `${eventType} appears more than once`),
  ];
  if (errors.length) {
    fail(`${normalizedCandidateId}.lifecycle terminal chain is incoherent: ${errors.join('; ')}`);
  }
  return { candidateId: normalizedCandidateId, eventTypes };
}

function lifecycleDeadline(startAt, hours) {
  const startMs = Date.parse(startAt || '');
  return Number.isFinite(startMs) && Number.isInteger(hours) && hours > 0
    ? new Date(startMs + hours * 3_600_000).toISOString()
    : null;
}

function lifecycleDeadlineStatus({ deadlineAt, milestoneAt, nowMs }) {
  if (!deadlineAt) return 'unmeasurable';
  if (milestoneAt) return Date.parse(milestoneAt) <= Date.parse(deadlineAt) ? 'met' : 'late';
  return nowMs >= Date.parse(deadlineAt) ? 'overdue' : 'pending';
}

function lifecycleSlaSummary(events, now = new Date(), { coherent = true } = {}) {
  const candidateAt = lifecycleEventTime(events, 'candidate');
  const ownerAssignedAt = lifecycleEventTime(events, 'owner_assigned');
  const mergedAt = lifecycleEventTime(events, 'merged');
  const postMergeVerifiedAt = lifecycleEventTime(events, 'post_merge_verified');
  const rolledBackAt = lifecycleEventTime(events, 'rolled_back');
  const inconclusiveAt = lifecycleEventTime(events, 'inconclusive');
  const lifecycle = events.find((event) => event.lifecycle)?.lifecycle;
  if (!lifecycle || !candidateAt) return null;
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now || '');
  const effectiveNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const candidateResolutionAt = postMergeVerifiedAt || rolledBackAt || inconclusiveAt;
  const candidateTtl = {
    hours: lifecycle.candidateTtlHours,
    deadlineAt: lifecycleDeadline(candidateAt, lifecycle.candidateTtlHours),
    milestoneAt: candidateResolutionAt,
  };
  candidateTtl.status = lifecycleDeadlineStatus({ ...candidateTtl, nowMs: effectiveNowMs });
  const ownerSla = {
    hours: lifecycle.ownerSlaHours,
    deadlineAt: lifecycleDeadline(candidateAt, lifecycle.ownerSlaHours),
    milestoneAt: ownerAssignedAt,
  };
  ownerSla.status = lifecycleDeadlineStatus({ ...ownerSla, nowMs: effectiveNowMs });
  const postMergeVerification = {
    hours: lifecycle.postMergeVerificationHours,
    deadlineAt: lifecycleDeadline(mergedAt, lifecycle.postMergeVerificationHours),
    milestoneAt: postMergeVerifiedAt,
  };
  postMergeVerification.status = mergedAt
    ? lifecycleDeadlineStatus({ ...postMergeVerification, nowMs: effectiveNowMs })
    : 'not_started';
  const checks = [candidateTtl, ownerSla, postMergeVerification];
  const statuses = checks.map((check) => check.status);
  const nextDeadlineAt = checks
    .filter((check) => ['pending', 'overdue'].includes(check.status) && check.deadlineAt)
    .map((check) => check.deadlineAt)
    .sort((left, right) => Date.parse(left) - Date.parse(right))[0] || null;
  return {
    status: !coherent
      ? 'unmeasurable'
      : (statuses.includes('overdue')
        ? 'overdue'
        : (statuses.includes('late')
          ? 'late'
          : (statuses.some((status) => ['pending', 'not_started'].includes(status)) ? 'pending' : 'met'))),
    coherent,
    candidateTtl,
    ownerSla,
    postMergeVerification,
    nextDeadlineAt,
  };
}

function summarizeFleetSla(candidates) {
  const slas = candidates.map((candidate) => candidate.sla).filter(Boolean);
  if (!slas.length) return null;
  const statuses = slas.map((sla) => sla.status);
  const pending = statuses.filter((status) => status === 'pending').length;
  const notStarted = slas.reduce((count, sla) => count + (sla.postMergeVerification.status === 'not_started' ? 1 : 0), 0);
  const nextDeadlineAt = slas
    .map((sla) => sla.nextDeadlineAt)
    .filter(Boolean)
    .sort((left, right) => Date.parse(left) - Date.parse(right))[0] || null;
  return {
    status: statuses.includes('overdue')
      ? 'overdue'
      : (statuses.includes('late')
        ? 'late'
        : (statuses.includes('pending')
          ? 'pending'
          : (statuses.includes('unmeasurable') ? 'unmeasurable' : 'met'))),
    candidateCount: slas.length,
    overdueCount: statuses.filter((status) => status === 'overdue').length,
    lateCount: statuses.filter((status) => status === 'late').length,
    pendingCount: pending,
    notStartedCount: notStarted,
    unmeasurableCount: statuses.filter((status) => status === 'unmeasurable').length,
    nextDeadlineAt,
  };
}

/**
 * Summarize lifecycle records without treating a set of event names as proof
 * of a coherent chain. This is intentionally read-only: it reports missing
 * evidence and contradictions for a separate observer or human owner.
 */
export function summarizeLifecycleEvents(events = [], { now = new Date() } = {}) {
  const byCandidate = new Map();
  for (const event of events || []) {
    const candidateId = typeof event?.candidateId === 'string' && event.candidateId.trim()
      ? event.candidateId.trim()
      : null;
    if (!candidateId) continue;
    if (!byCandidate.has(candidateId)) byCandidate.set(candidateId, []);
    byCandidate.get(candidateId).push(event);
  }

  const candidates = [...byCandidate.entries()].map(([candidateId, candidateEvents]) => {
    const eventTypes = [...new Set(candidateEvents.map((event) => event.eventType))];
    const missing = REQUIRED_LIFECYCLE_EVENT_TYPES.filter((eventType) => !eventTypes.includes(eventType));
    const duplicateEventTypes = REQUIRED_LIFECYCLE_EVENT_TYPES.filter((eventType) =>
      candidateEvents.filter((event) => event.eventType === eventType).length > 1);
    const duplicateTerminalEventTypes = TERMINAL_LIFECYCLE_EVENTS.filter((eventType) =>
      candidateEvents.filter((event) => event.eventType === eventType).length > 1);
    const invalidOccurredAtEventTypes = [...new Set(candidateEvents
      .filter((event) => !Number.isFinite(Date.parse(event?.occurredAt || '')))
      .map((event) => typeof event?.eventType === 'string' && event.eventType.trim()
        ? event.eventType.trim()
        : 'unknown'))];
    const ordered = candidateEvents
      .map((event, index) => ({ event, index }))
      .filter(({ event }) => ORDERED_LIFECYCLE_EVENTS.has(event.eventType))
      .sort((left, right) => {
        const leftTime = Date.parse(left.event.occurredAt || '');
        const rightTime = Date.parse(right.event.occurredAt || '');
        return (Number.isFinite(leftTime) ? leftTime : Number.POSITIVE_INFINITY)
          - (Number.isFinite(rightTime) ? rightTime : Number.POSITIVE_INFINITY)
          || left.index - right.index;
      });
    const orderValid = invalidOccurredAtEventTypes.length === 0 && ordered.every(({ event }, index) => index === 0
      || ORDERED_LIFECYCLE_EVENTS.get(event.eventType) >= ORDERED_LIFECYCLE_EVENTS.get(ordered[index - 1].event.eventType));
    const owners = [...new Set(candidateEvents.map((event) => event.owner).filter((owner) => typeof owner === 'string' && owner.trim()))];
    const sourceRecordIds = [...new Set(candidateEvents.map((event) => event.sourceRecordId).filter((sourceRecordId) => typeof sourceRecordId === 'string' && sourceRecordId.trim()))];
    const ownerConsistent = owners.length <= 1;
    const sourceConsistent = sourceRecordIds.length <= 1;
    const missingEvidence = EVIDENCE_REQUIRED_LIFECYCLE_EVENTS.filter((eventType) => {
      const event = candidateEvents.find((candidateEvent) => candidateEvent.eventType === eventType);
      return event && !(typeof event.artifactOrPr === 'string' && event.artifactOrPr.trim());
    });
    const terminalEventTypes = TERMINAL_LIFECYCLE_EVENTS
      .filter((eventType) => eventTypes.includes(eventType));
    const terminalIncoherence = [
      ...terminalLifecycleErrors(candidateEvents, eventTypes),
      ...duplicateTerminalEventTypes.map((eventType) => `${eventType} appears more than once`),
      ...invalidOccurredAtEventTypes
        .filter((eventType) => TERMINAL_LIFECYCLE_EVENTS.includes(eventType))
        .map((eventType) => `${eventType} has invalid occurredAt`),
    ];
    const terminalOrderValid = terminalIncoherence.length === 0;
    const terminalPending = terminalEventTypes.includes('rollback_requested')
      && !terminalEventTypes.includes('rolled_back');
    const incoherent = [
      ...duplicateEventTypes.map((eventType) => `${eventType} appears more than once`),
      ...invalidOccurredAtEventTypes.map((eventType) => `${eventType} has invalid occurredAt`),
      !orderValid ? 'events are out of order' : null,
      !ownerConsistent ? 'owner changes without an explicit reassignment event' : null,
      !sourceConsistent ? 'sourceRecordId changes across the candidate chain' : null,
      ...missingEvidence.map((eventType) => `${eventType} has no artifactOrPr reference`),
      ...terminalIncoherence,
    ].filter(Boolean);
    const sla = lifecycleSlaSummary(candidateEvents, now, { coherent: incoherent.length === 0 });
    const sorted = candidateEvents
      .map((event, index) => ({ event, index, time: Date.parse(event.occurredAt || '') }))
      .sort((left, right) => (Number.isFinite(left.time) ? left.time : Number.POSITIVE_INFINITY)
        - (Number.isFinite(right.time) ? right.time : Number.POSITIVE_INFINITY)
        || left.index - right.index);
    return {
      candidateId,
      owner: owners[0] || candidateEvents[0]?.owner || null,
      eventTypes,
      missing,
      orderValid,
      ownerConsistent,
      sourceConsistent,
      duplicateEventTypes,
      duplicateTerminalEventTypes,
      invalidOccurredAtEventTypes,
      missingEvidence,
      terminalEventTypes,
      terminalOrderValid,
      terminalPending,
      incoherent,
      complete: missing.length === 0 && incoherent.length === 0 && !terminalPending,
      sla,
      lastEvent: sorted.at(-1) ? {
        eventType: sorted.at(-1).event.eventType,
        occurredAt: sorted.at(-1).event.occurredAt,
      } : null,
    };
  });
  const last = (events || [])
    .map((event, index) => ({ event, index, time: Date.parse(event.occurredAt || '') }))
    .sort((left, right) => (Number.isFinite(left.time) ? left.time : Number.POSITIVE_INFINITY)
      - (Number.isFinite(right.time) ? right.time : Number.POSITIVE_INFINITY)
      || left.index - right.index)
    .at(-1)?.event;
  const allCandidatesCoherent = candidates.every((candidate) => candidate.incoherent.length === 0);
  const state = candidates.length === 0
    ? 'no_candidate'
    : (!allCandidatesCoherent
      ? 'candidate'
      : (candidates.some((candidate) => candidate.terminalEventTypes.includes('inconclusive'))
      ? 'inconclusive'
      : (candidates.some((candidate) => candidate.terminalEventTypes.includes('rollback_requested')
        && !candidate.terminalEventTypes.includes('rolled_back'))
        ? 'rollback_requested'
        : (candidates.some((candidate) => candidate.terminalEventTypes.includes('rolled_back'))
          ? 'rolled_back'
          : (candidates.every((candidate) => candidate.complete) ? 'verified' : 'candidate')))));
  return {
    available: true,
    eventCount: (events || []).length,
    candidateCount: candidates.length,
    complete: candidates.length ? candidates.every((candidate) => candidate.complete) : null,
    sla: summarizeFleetSla(candidates),
    state,
    lastEvent: last ? { eventType: last.eventType, occurredAt: last.occurredAt } : null,
    candidates,
  };
}

export function buildObservation({
  loopId,
  goal,
  owner,
  oracle,
  hypothesis,
  sourceSnapshot,
  observationWindow,
  cohort,
  numerator,
  denominator,
  primaryMetric,
  guardrails,
  minimumSample,
  actionClass,
  quality = 'unmeasurable',
  allowNumeratorExceedDenominator = false,
  recordedAt = new Date().toISOString(),
}) {
  requireText(loopId, 'loopId');
  requireText(goal, 'goal');
  requireText(owner, 'owner');
  requireText(oracle, 'oracle');
  requireText(hypothesis, 'hypothesis');
  if (!sourceSnapshot || typeof sourceSnapshot !== 'object') fail('sourceSnapshot must be an object');
  if (!observationWindow || typeof observationWindow !== 'object') fail('observationWindow must be an object');
  requireIso(observationWindow.start, 'observationWindow.start');
  requireIso(observationWindow.end, 'observationWindow.end');
  requireText(cohort, 'cohort');
  requireText(primaryMetric, 'primaryMetric');
  requireArray(guardrails, 'guardrails');
  requirePositiveInteger(minimumSample, 'minimumSample');
  requireIso(recordedAt, 'recordedAt');
  if (!QUALITY_STATES.includes(quality)) fail(`unknown quality state ${quality}`);
  finiteOrNull(numerator, 'numerator');
  finiteOrNull(denominator, 'denominator');
  if (NON_MEASURABLE_QUALITY.has(quality) && (numerator !== null || denominator !== null)) {
    fail(`${quality} observations must use null numerator and denominator`);
  }
  if (quality === 'observed' && (numerator === null || denominator === null)) {
    fail('observed observations require numerator and denominator');
  }
  if (denominator !== null && denominator < 0) fail('denominator cannot be negative');
  if (numerator !== null && numerator < 0) fail('numerator cannot be negative');
  if (!allowNumeratorExceedDenominator
      && numerator !== null && denominator !== null && numerator > denominator) {
    fail('numerator cannot exceed denominator');
  }
  return {
    recordType: 'observation',
    schemaVersion: 1,
    loopId: loopId.trim(),
    goal: goal.trim(),
    owner: owner.trim(),
    oracle: oracle.trim(),
    hypothesis: hypothesis.trim(),
    sourceSnapshot,
    observationWindow: {
      start: observationWindow.start,
      end: observationWindow.end,
      timezone: observationWindow.timezone || 'UTC',
    },
    cohort: cohort.trim(),
    numerator,
    denominator,
    primaryMetric: primaryMetric.trim(),
    guardrails: [...guardrails],
    minimumSample,
    actionClass: requireText(actionClass, 'actionClass'),
    quality,
    recordedAt,
  };
}

export function buildOutcome({
  outcomeId,
  status = 'unmeasurable',
  independent = false,
  sourceRefs,
  primaryMetric,
  numerator = null,
  denominator = null,
  requiredFieldsPresent = [],
  missingFields = [],
  reason,
  observedAt = null,
  allowNumeratorExceedDenominator = false,
  recordedAt = new Date().toISOString(),
}) {
  requireText(outcomeId, 'outcomeId');
  if (!OUTCOME_STATES.includes(status)) fail(`unknown outcome status ${status}`);
  if (typeof independent !== 'boolean') fail('outcome independent must be boolean');
  requireTextArray(sourceRefs, 'outcome sourceRefs');
  requireText(primaryMetric, 'outcome primaryMetric');
  requireTextArrayAllowEmpty(requiredFieldsPresent, 'outcome requiredFieldsPresent');
  requireTextArrayAllowEmpty(missingFields, 'outcome missingFields');
  requireText(reason, 'outcome reason');
  if (typeof allowNumeratorExceedDenominator !== 'boolean') {
    fail('outcome allowNumeratorExceedDenominator must be boolean');
  }
  if (observedAt !== null) requireIso(observedAt, 'outcome observedAt');
  requireIso(recordedAt, 'outcome recordedAt');
  finiteOrNull(numerator, 'outcome numerator');
  finiteOrNull(denominator, 'outcome denominator');
  if (NON_MEASURABLE_QUALITY.has(status) && (numerator !== null || denominator !== null)) {
    fail(`${status} outcomes must use null numerator and denominator`);
  }
  if ((status === 'observed' || status === 'zero') && (numerator === null || denominator === null)) {
    fail(`${status} outcomes require numerator and denominator`);
  }
  if (denominator !== null && denominator < 0) fail('outcome denominator cannot be negative');
  if (numerator !== null && numerator < 0) fail('outcome numerator cannot be negative');
  if (!allowNumeratorExceedDenominator
      && denominator !== null && numerator !== null && numerator > denominator) {
    fail('outcome numerator cannot exceed denominator');
  }
  if (status === 'observed' && missingFields.length) {
    fail('observed outcomes cannot have missing fields');
  }
  return {
    recordType: 'outcome',
    schemaVersion: 1,
    outcomeId: outcomeId.trim(),
    status,
    independent,
    sourceRefs: [...sourceRefs],
    primaryMetric: primaryMetric.trim(),
    numerator,
    denominator,
    requiredFieldsPresent: [...requiredFieldsPresent],
    missingFields: [...missingFields],
    reason: reason.trim(),
    observedAt,
    allowNumeratorExceedDenominator,
    recordedAt,
  };
}

export function buildDecision({
  loopId,
  goal,
  owner,
  oracle,
  sourceSnapshot,
  observationWindow,
  cohort,
  decision,
  reason,
  actionClass,
  artifactOrPr = null,
  rollbackPlan,
  startedAt,
  expiresAt,
  decidedAt = new Date().toISOString(),
}) {
  requireText(loopId, 'loopId');
  requireText(goal, 'goal');
  requireText(owner, 'owner');
  requireText(oracle, 'oracle');
  if (!sourceSnapshot || typeof sourceSnapshot !== 'object') fail('sourceSnapshot must be an object');
  if (!observationWindow || typeof observationWindow !== 'object') fail('observationWindow must be an object');
  requireIso(observationWindow.start, 'observationWindow.start');
  requireIso(observationWindow.end, 'observationWindow.end');
  requireText(cohort, 'cohort');
  if (!LOOP_STATES.includes(decision)) fail(`unknown decision state ${decision}`);
  requireText(reason, 'reason');
  requireText(actionClass, 'actionClass');
  requireText(rollbackPlan, 'rollbackPlan');
  if (artifactOrPr !== null) requireText(artifactOrPr, 'artifactOrPr');
  const started = requireIso(startedAt || observationWindow.start, 'startedAt');
  const expires = requireIso(expiresAt || decidedAt, 'expiresAt');
  requireIso(decidedAt, 'decidedAt');
  if (Date.parse(expires) < Date.parse(started)) fail('expiresAt cannot precede startedAt');
  return {
    recordType: 'decision',
    schemaVersion: 1,
    loopId: loopId.trim(),
    goal: goal.trim(),
    owner: owner.trim(),
    oracle: oracle.trim(),
    sourceSnapshot,
    observationWindow,
    cohort: cohort.trim(),
    decision,
    reason: reason.trim(),
    actionClass: actionClass.trim(),
    artifactOrPr,
    rollbackPlan: rollbackPlan.trim(),
    startedAt: started,
    expiresAt: expires,
    decidedAt,
  };
}

export function ratio(numerator, denominator) {
  if (numerator === null || denominator === null || denominator === 0) return null;
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) return null;
  return numerator / denominator;
}

let serializedJsonlSequence = 0;

function sleepSync(milliseconds) {
  if (milliseconds <= 0) return;
  const signal = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(signal, 0, 0, milliseconds);
}

function readJsonlForSerializedAppend(target, label) {
  if (!fs.existsSync(target)) return '';
  const content = fs.readFileSync(target, 'utf8');
  for (const [index, line] of content.split(/\r?\n/u).entries()) {
    if (!line.trim()) continue;
    try {
      JSON.parse(line);
    } catch (error) {
      throw new Error(`${label} contains invalid JSON at line ${index + 1}: ${error.message}`);
    }
  }
  return content;
}

/**
 * Append one JSONL record while serialising competing writers and committing
 * the resulting file with temp+rename. A duplicate recordId is idempotent;
 * a conflicting one fails closed. Lock acquisition is deliberately bounded so
 * a dead runner cannot make a workflow wait forever.
 */
export function appendJsonlSerialized(file, record, {
  maxAttempts = 5,
  retryDelayMs = 25,
  lockStaleMs = 120_000,
  label = file,
} = {}) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) fail('serialized JSONL maxAttempts must be a positive integer');
  if (!Number.isFinite(retryDelayMs) || retryDelayMs < 0) fail('serialized JSONL retryDelayMs must be non-negative');
  if (!Number.isFinite(lockStaleMs) || lockStaleMs <= 0) fail('serialized JSONL lockStaleMs must be positive');
  const encoded = JSON.stringify(record);
  if (encoded === undefined) fail('serialized JSONL record must be JSON-serializable');

  const target = path.resolve(file);
  const lock = `${target}.lock`;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  let lockAcquired = false;
  let lockFd = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let openedByUs = false;
    try {
      lockFd = fs.openSync(lock, 'wx');
      openedByUs = true;
      fs.writeSync(lockFd, `${JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() })}\n`);
      fs.closeSync(lockFd);
      lockFd = null;
      lockAcquired = true;
      break;
    } catch (error) {
      if (lockFd !== null) {
        try { fs.closeSync(lockFd); } catch { /* best effort */ }
        lockFd = null;
      }
      if (openedByUs) {
        try { fs.unlinkSync(lock); } catch { /* best effort */ }
      }
      if (error.code !== 'EEXIST') throw error;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > lockStaleMs) fs.unlinkSync(lock);
      } catch { /* another writer may have released it */ }
      if (attempt === maxAttempts) {
        throw new Error(`${label} could not acquire its lock after ${maxAttempts} bounded attempts`);
      }
      sleepSync(retryDelayMs);
    }
  }

  try {
    const existingText = readJsonlForSerializedAppend(target, label);
    const existingRecords = existingText
      .split(/\r?\n/u)
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line));
    const previous = record?.recordId === undefined
      ? null
      : existingRecords.find((candidate) => candidate?.recordId === record.recordId);
    if (previous) {
      if (JSON.stringify(previous) !== encoded) {
        throw new Error(`${label} contains conflicting duplicate ${record.recordId}`);
      }
      return { target, appended: false };
    }

    const prefix = existingText && !existingText.endsWith('\n') ? `${existingText}\n` : existingText;
    const content = `${prefix}${encoded}\n`;
    const temporary = `${target}.${process.pid}.${serializedJsonlSequence++}.tmp`;
    try {
      const temporaryFd = fs.openSync(temporary, 'wx');
      try {
        fs.writeSync(temporaryFd, content, null, 'utf8');
        fs.fsyncSync(temporaryFd);
      } finally {
        fs.closeSync(temporaryFd);
      }
      fs.renameSync(temporary, target);
    } catch (error) {
      try { fs.unlinkSync(temporary); } catch { /* best effort */ }
      throw error;
    }
    return { target, appended: true };
  } finally {
    if (lockAcquired) {
      try { fs.unlinkSync(lock); } catch { /* best effort */ }
    }
  }
}

/** Append exactly one JSON record through the serialized atomic writer. */
export function appendJsonl(file, record) {
  appendJsonlSerialized(file, record);
  return path.resolve(file);
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
}
