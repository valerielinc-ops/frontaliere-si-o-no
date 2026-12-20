import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error — the recorder is a dependency-free ESM CI script.
import { recordLoopEvidence } from '../scripts/ci/record-loop-fleet-evidence.mjs';
// @ts-expect-error — the exporter is a dependency-free ESM CI script.
import { buildIdleL7ExperimentOutcome } from '../scripts/ci/export-l7-experiment-outcomes.mjs';
// @ts-expect-error — the shared loop contract is a dependency-free ESM module.
import { actionAutonomy, actionClassForPolicy, buildDecision, buildLifecycleEvent, buildObservation, buildOutcome, validateActionClassAgainstPolicy, validateHistoricalLifecycleEvent, validateHistoricalOutcomeAgainstPolicy, validateLifecycleEvent, validateLoopRegistry, validateOutcomeAgainstPolicy } from '../scripts/lib/loop-fleet-contract.mjs';

const registry = JSON.parse(fs.readFileSync(path.resolve('data/loop-fleet/loop-registry.json'), 'utf8'));
const L2_ORACLE_MIGRATION_AT = new Date('2026-09-24T20:22:12.000Z');
const NOW = new Date(L2_ORACLE_MIGRATION_AT.getTime() + 24 * 3_600_000);
const HISTORICAL_AT = new Date(L2_ORACLE_MIGRATION_AT.getTime() - 8 * 24 * 3_600_000);

function writeJson(dir: string, name: string, value: unknown) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  return file;
}

function writeL1Evidence(dir: string) {
  writeJson(dir, 'l1-observation.json', {
    recordType: 'observation',
    schemaVersion: 1,
    loopId: 'L1',
    sourceSnapshot: {
      source: 'synthetic-independent-test-source',
      path: 'synthetic-outcome.json',
    },
    actionClass: 'issue+suspend-canary',
    quality: 'partial',
    recordedAt: NOW.toISOString(),
  });
  writeJson(dir, 'l1-decision.json', {
    recordType: 'decision',
    schemaVersion: 1,
    loopId: 'L1',
    sourceSnapshot: {
      source: 'synthetic-independent-test-source',
      path: 'synthetic-outcome.json',
    },
    actionClass: 'issue+suspend-canary',
    decision: 'candidate',
    startedAt: NOW.toISOString(),
    expiresAt: new Date(NOW.getTime() + 24 * 3_600_000).toISOString(),
    decidedAt: NOW.toISOString(),
  });
  writeJson(dir, 'l1-result.json', {
    loopId: 'L1',
    ok: false,
    quality: 'partial',
    issueCount: 1,
    warningCount: 2,
    issued: true,
    actionsWritten: false,
  });
}

function writeIndependentL1Outcome(dir: string) {
  const observation = JSON.parse(fs.readFileSync(path.join(dir, 'l1-observation.json'), 'utf8'));
  observation.quality = 'observed';
  observation.outcome = buildOutcome({
    outcomeId: 'error-free-useful-session',
    status: 'observed',
    independent: true,
    sourceRefs: ['ga4-error-telemetry'],
    primaryMetric: 'error_free_useful_session_rate',
    numerator: 95,
    denominator: 100,
    requiredFieldsPresent: ['generatedAt', 'numerator', 'denominator'],
    missingFields: [],
    reason: 'synthetic independent telemetry export',
    observedAt: NOW.toISOString(),
    recordedAt: NOW.toISOString(),
  });
  writeJson(dir, 'l1-observation.json', observation);
  writeJson(dir, 'l1-result.json', {
    loopId: 'L1',
    ok: true,
    quality: 'observed',
    issueCount: 0,
    warningCount: 0,
  });
}

function writeL7IdleEvidence(dir: string) {
  const exportedIdle = buildIdleL7ExperimentOutcome({ now: NOW });
  const policy = registry.loops.find((loop: any) => loop.loopId === 'L7');
  const sourceSnapshot = {
    source: 'experimental-candidates',
    path: 'data/experimental-candidates.json',
  };
  const observationWindow = { start: NOW.toISOString(), end: NOW.toISOString(), timezone: 'UTC' };
  const cohort = 'declared-no-active-experiment';
  const observation = buildObservation({
    loopId: 'L7',
    goal: policy.goal,
    owner: policy.owner,
    oracle: policy.oracle,
    hypothesis: 'No active experiment means no allocation or outcome measurement is due.',
    sourceSnapshot,
    observationWindow,
    cohort,
    numerator: null,
    denominator: null,
    primaryMetric: policy.primaryMetric,
    guardrails: policy.guardrails,
    minimumSample: policy.minimumSample,
    actionClass: 'observe',
    quality: 'zero',
    recordedAt: NOW.toISOString(),
  });
  const decision = buildDecision({
    loopId: 'L7',
    goal: policy.goal,
    owner: policy.owner,
    oracle: policy.oracle,
    sourceSnapshot,
    observationWindow,
    cohort,
    decision: 'observing',
    reason: 'No experiment is registered as active.',
    actionClass: 'observe',
    rollbackPlan: 'No allocation was made; no rollback is required.',
    startedAt: NOW.toISOString(),
    expiresAt: new Date(NOW.getTime() + 24 * 3_600_000).toISOString(),
    decidedAt: NOW.toISOString(),
  });
  writeJson(dir, 'l7-observation.json', observation);
  writeJson(dir, 'l7-decision.json', decision);
  writeJson(dir, 'l7-result.json', {
    loopId: 'L7',
    ok: true,
    quality: 'zero',
    operationalState: 'idle',
    idleDeclaration: {
      idle: true,
      activeExperiments: exportedIdle.activeExperiments,
      independent: exportedIdle.independent,
      generatedAt: exportedIdle.generatedAt,
      evidence: exportedIdle.evidence,
      eligibleCohort: exportedIdle.eligibleCohort,
      assignments: exportedIdle.assignments,
      exposures: exportedIdle.exposures,
      primaryOutcomes: exportedIdle.primaryOutcomes,
      guardrailBreaches: exportedIdle.guardrailBreaches,
      persistentAssignments: exportedIdle.persistentAssignments,
      contaminatedAssignments: exportedIdle.contaminatedAssignments,
      durationDays: exportedIdle.durationDays,
    },
    issueCount: 0,
    warningCount: 0,
    outcome: buildOutcome({
      outcomeId: policy.outcome.outcomeId,
      status: 'partial',
      independent: false,
      sourceRefs: policy.outcome.sourceRefs,
      primaryMetric: policy.primaryMetric,
      numerator: null,
      denominator: null,
      requiredFieldsPresent: ['generatedAt'],
      missingFields: ['numerator', 'denominator'],
      reason: 'Idle declaration is not an outcome measurement.',
      observedAt: NOW.toISOString(),
      recordedAt: NOW.toISOString(),
    }),
  });
}

describe('record-loop-fleet-evidence', () => {
  it('validates registry action classes and their autonomy ceiling', () => {
    expect(() => validateLoopRegistry(registry)).not.toThrow();
    expect(registry.sourceCatalog['manifest-api-corpus']).toBeTruthy();
    expect(registry.loops.every((loop: any) => loop.sourceRefs.length > 0)).toBe(true);
    expect(registry.loops.every((loop: any) => loop.outcome?.outcomeId && loop.outcome.requiredFields.length > 0)).toBe(true);
    expect(registry.loops.every((loop: any) => Object.keys(loop.actionPolicy || {}).length > 0)).toBe(true);
    expect(actionClassForPolicy(registry.loops.find((loop: any) => loop.loopId === 'L0'), 'needsReview')).toBe('issue+quarantine');
    expect(registry.loops.find((loop: any) => loop.loopId === 'L7')?.actionPolicy)
      .toEqual({ healthy: 'observe', needsReview: 'candidate+stop+issue', guardrail: 'stop', candidate: 'candidate' });
    expect(registry.loops.find((loop: any) => loop.loopId === 'L7')?.policyRequirements)
      .toEqual(['allocation']);
    expect(registry.loops.find((loop: any) => loop.loopId === 'L7')?.allocationPolicy)
      .toMatchObject({
        persistent: true,
        assignmentMethod: 'stable-sha256',
        assignmentKey: 'experiment-session-id',
        boundedCanary: { enabled: false, maxExposure: 0, requiresReviewedApproval: true },
        trafficMutationAllowed: false,
        priceMutationAllowed: false,
        noAutomaticPriceChange: true,
      });
    expect(actionAutonomy('issue+suspend-canary', registry.actionAutonomy)).toBe('A2');
    expect(validateActionClassAgainstPolicy(registry, 'L1', 'issue+suspend-canary'))
      .toMatchObject({ requiredAutonomy: 'A2', maxAutonomy: 'A2' });
    expect(() => validateActionClassAgainstPolicy(registry, 'L1', 'issue+stop'))
      .toThrow(/not allowed by registry/);
  });

  it('fails closed when a declared action class exceeds the loop autonomy ceiling', () => {
    const invalid = {
      ...registry,
      actionAutonomy: { ...registry.actionAutonomy, 'block-proven-defect': 'A4' },
      loops: registry.loops.map((loop: any) => loop.loopId === 'L11'
        ? { ...loop, actionClasses: [...new Set([...loop.actionClasses, 'block-proven-defect'])] }
        : loop),
    };

    expect(() => validateLoopRegistry(invalid))
      .toThrow(/L11\.actionClasses.*block-proven-defect.*requires A4.*maximum is A2/);
  });

  it('fails closed when a loop provenance reference is missing or undeclared', () => {
    const missing = {
      ...registry,
      loops: registry.loops.map((loop: any, index: number) => {
        if (index !== 0) return loop;
        const { sourceRefs, ...withoutSources } = loop;
        return withoutSources;
      }),
    };
    expect(() => validateLoopRegistry(missing)).toThrow(/sourceRefs missing/);

    const undeclared = {
      ...registry,
      loops: registry.loops.map((loop: any, index: number) => index === 0
        ? { ...loop, sourceRefs: ['not-in-catalog'] }
        : loop),
    };
    expect(() => validateLoopRegistry(undeclared)).toThrow(/references undeclared/);
  });

  it('allows only declared historical outcome source refs during ledger replay', () => {
    const historicalOutcome = {
      recordType: 'outcome',
      schemaVersion: 1,
      outcomeId: 'useful-action',
      status: 'partial',
      independent: false,
      sourceRefs: ['gsc', 'posthog-landing-path'],
      primaryMetric: 'useful_action_per_1000_eligible_landing_sessions',
      numerator: null,
      denominator: null,
      requiredFieldsPresent: ['generatedAt'],
      missingFields: ['numerator', 'denominator'],
      reason: 'historical outcome predates the L2 oracle migration',
      observedAt: HISTORICAL_AT.toISOString(),
      allowNumeratorExceedDenominator: false,
      recordedAt: HISTORICAL_AT.toISOString(),
    };

    expect(() => validateOutcomeAgainstPolicy(registry, 'L2', historicalOutcome))
      .toThrow(/sourceRefs must exactly match/);
    expect(() => validateHistoricalOutcomeAgainstPolicy(registry, 'L2', historicalOutcome))
      .not.toThrow();

    expect(() => validateOutcomeAgainstPolicy(registry, 'L2', {
      ...historicalOutcome,
      observedAt: NOW.toISOString(),
      recordedAt: NOW.toISOString(),
    })).toThrow(/sourceRefs must exactly match/);
    expect(() => validateHistoricalOutcomeAgainstPolicy(registry, 'L2', {
      ...historicalOutcome,
      sourceRefs: ['gsc', 'posthog'],
    })).toThrow(/sourceRefs must exactly match/);
  });

  it('allows only declared historical lifecycle source refs during ledger replay', () => {
    const policy = registry.loops.find((loop: any) => loop.loopId === 'L2');
    const historicalEvent = {
      ...buildLifecycleEvent({
        eventType: 'candidate',
        loopId: 'L2',
        candidateId: 'lf-historical-l2-lifecycle',
        owner: policy.owner,
        sourceRecordId: 'lf-historical-l2-lifecycle',
        sourceRefs: ['gsc', 'posthog-landing-path'],
        lifecycle: policy.lifecycle,
        occurredAt: HISTORICAL_AT.toISOString(),
        recordedAt: HISTORICAL_AT.toISOString(),
      }),
      recordId: 'lf-lifecycle-historical-l2-source-refs',
      execution: { loopId: 'L2', runId: '34802746070', sha: 'b'.repeat(40) },
    };

    expect(() => validateLifecycleEvent(registry, 'L2', historicalEvent))
      .toThrow(/sourceRefs must exactly match/);
    expect(() => validateHistoricalLifecycleEvent(registry, 'L2', historicalEvent))
      .not.toThrow();
    expect(() => validateLifecycleEvent(registry, 'L2', {
      ...historicalEvent,
      occurredAt: NOW.toISOString(),
      recordedAt: NOW.toISOString(),
    })).toThrow(/sourceRefs must exactly match/);
    expect(() => validateHistoricalLifecycleEvent(registry, 'L2', {
      ...historicalEvent,
      sourceRefs: ['gsc', 'posthog'],
    })).toThrow(/sourceRefs must exactly match/);
  });

  it('fails closed when the registry action map is incomplete or has stale entries', () => {
    const missing = { ...registry, actionAutonomy: { ...registry.actionAutonomy } };
    delete missing.actionAutonomy.observe;
    expect(() => validateLoopRegistry(missing)).toThrow(/actionAutonomy is missing observe/);

    const stale = { ...registry, actionAutonomy: { ...registry.actionAutonomy, obsolete: 'A1' } };
    expect(() => validateLoopRegistry(stale)).toThrow(/obsolete is not declared/);
  });

  it('fails closed when a configured action policy exceeds the loop action classes', () => {
    const invalid = {
      ...registry,
      loops: registry.loops.map((loop: any) => loop.loopId === 'L7'
        ? { ...loop, actionPolicy: { ...loop.actionPolicy, needsReview: 'block-publication' } }
        : loop),
    };
    expect(() => validateLoopRegistry(invalid)).toThrow(/L7\.actionPolicy\.needsReview is not allowed/);
  });

  it('fails closed when the L7 allocation policy could enable an unreviewed mutation', () => {
    const invalid = {
      ...registry,
      loops: registry.loops.map((loop: any) => loop.loopId === 'L7'
        ? { ...loop, allocationPolicy: { ...loop.allocationPolicy, trafficMutationAllowed: true } }
        : loop),
    };
    expect(() => validateLoopRegistry(invalid)).toThrow(/L7\.allocationPolicy\.trafficMutationAllowed must be false/);
  });

  it('requires a declared policy requirement before accepting an allocation policy', () => {
    const invalid = {
      ...registry,
      loops: registry.loops.map((loop: any) => {
        if (loop.loopId !== 'L7') return loop;
        const { allocationPolicy, ...withoutAllocation } = loop;
        return { ...withoutAllocation };
      }),
    };
    expect(() => validateLoopRegistry(invalid)).toThrow(/L7\.allocationPolicy is required by policyRequirements/);
  });

  it('writes one canonical line per ledger and is idempotent for a rerun', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-'));
    writeL1Evidence(dir);
    const first = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });
    const second = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });

    expect(first.summary).toMatchObject({
      loopId: 'L1',
      evidenceComplete: true,
      policyCompliant: true,
      requiredAutonomy: 'A2',
    });
    expect(second.summary.written).toEqual({ observation: false, decision: false, health: false, lifecycle: 0 });
    expect(fs.readFileSync(path.join(dir, 'loop-observations.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, 'loop-decisions.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, 'loop-health-history.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'loop-fleet-outcome.json'), 'utf8')))
      .toMatchObject({
        recordType: 'outcome',
        outcomeId: 'error-free-useful-session',
        status: 'partial',
        independent: false,
        loopId: 'L1',
      });
    expect(first.summary.outcomeArtifact).toBe('loop-fleet-outcome.json');
    const lifecycle = fs.readFileSync(path.join(dir, 'lifecycle-events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(lifecycle).toHaveLength(2);
    expect(lifecycle.map((event: any) => event.eventType)).toEqual(['candidate', 'owner_assigned']);
    expect(lifecycle.every((event: any) => validateLifecycleEvent(registry, 'L1', event))).toBe(true);
    expect(() => validateLifecycleEvent(registry, 'L1', { ...lifecycle[0], recordId: undefined })).toThrow(/recordId/);
    expect(() => validateLifecycleEvent(registry, 'L1', { ...lifecycle[0], recordedAt: undefined })).toThrow(/recordedAt/);
    expect(() => validateLifecycleEvent(registry, 'L1', (() => {
      const { recordedAt, ...withoutRecordedAt } = lifecycle[0];
      return withoutRecordedAt;
    })())).toThrow(/recordedAt/);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'loop-health-history.jsonl'), 'utf8')))
      .toMatchObject({ loopId: 'L1', quality: 'partial', ok: false, issueCount: 1, warningCount: 2, sourceRefs: registry.loops.find((loop: any) => loop.loopId === 'L1').sourceRefs, outcome: { outcomeId: 'error-free-useful-session', status: 'partial', independent: false } });
  });

  it('persists workflow operational telemetry with explicit zero declarations', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-operational-metrics-'));
    writeL1Evidence(dir);
    const names = [
      'LOOP_FLEET_STARTED_AT',
      'LOOP_FLEET_QUOTA_UNITS',
      'LOOP_FLEET_COLLISIONS',
      'LOOP_FLEET_GATE_BYPASS',
      'GITHUB_RUN_ATTEMPT',
    ];
    const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    process.env.LOOP_FLEET_STARTED_AT = new Date(NOW.getTime() - 2_500).toISOString();
    process.env.LOOP_FLEET_QUOTA_UNITS = '0';
    process.env.LOOP_FLEET_COLLISIONS = '0';
    process.env.LOOP_FLEET_GATE_BYPASS = 'false';
    process.env.GITHUB_RUN_ATTEMPT = '3';
    try {
      const result = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });
      expect(result.health).toMatchObject({
        durationSeconds: 2.5,
        retryCount: 2,
        quotaUnits: 0,
        collisions: 0,
        gateBypass: false,
        operationalMetricsComplete: true,
        operationalMetricsSources: {
          durationSeconds: 'workflow-start',
          retryCount: 'github-run-attempt',
          quotaUnits: 'workflow-declaration',
          collisions: 'workflow-declaration',
          gateBypass: 'workflow-declaration',
        },
      });
    } finally {
      for (const name of names) {
        if (previous[name] === undefined) delete process.env[name];
        else process.env[name] = previous[name];
      }
    }
  });

  it('does not invent quota or collision metrics when the workflow declaration is absent', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-operational-metrics-missing-'));
    writeL1Evidence(dir);
    const names = ['LOOP_FLEET_STARTED_AT', 'LOOP_FLEET_QUOTA_UNITS', 'LOOP_FLEET_COLLISIONS', 'GITHUB_RUN_ATTEMPT'];
    const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    for (const name of names) delete process.env[name];
    try {
      const result = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });
      expect(result.health).toMatchObject({
        durationSeconds: 0,
        retryCount: null,
        quotaUnits: null,
        collisions: null,
        operationalMetricsComplete: false,
      });
    } finally {
      for (const name of names) {
        if (previous[name] === undefined) delete process.env[name];
        else process.env[name] = previous[name];
      }
    }
  });

  it('preserves explicit metric provenance from the nested result outcome', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-operational-metrics-provenance-'));
    writeL1Evidence(dir);
    const resultFile = path.join(dir, 'l1-result.json');
    const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    result.outcome = {
      metrics: {
        retryCount: 4,
        quotaUnits: 2,
        collisions: 1,
        gateBypass: false,
      },
    };
    fs.writeFileSync(resultFile, `${JSON.stringify(result, null, 2)}\n`);
    const names = ['LOOP_FLEET_QUOTA_UNITS', 'LOOP_FLEET_COLLISIONS', 'LOOP_FLEET_GATE_BYPASS', 'GITHUB_RUN_ATTEMPT'];
    const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    delete process.env.LOOP_FLEET_QUOTA_UNITS;
    delete process.env.LOOP_FLEET_COLLISIONS;
    delete process.env.LOOP_FLEET_GATE_BYPASS;
    process.env.GITHUB_RUN_ATTEMPT = '1';
    try {
      const recorded = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });
      expect(recorded.health).toMatchObject({
        retryCount: 4,
        quotaUnits: 2,
        collisions: 1,
        gateBypass: false,
        operationalMetricsComplete: true,
        operationalMetricsSources: {
          retryCount: 'result.outcome.metrics',
          quotaUnits: 'result.outcome.metrics',
          collisions: 'result.outcome.metrics',
          gateBypass: 'result.outcome.metrics',
        },
      });
    } finally {
      for (const name of names) {
        if (previous[name] === undefined) delete process.env[name];
        else process.env[name] = previous[name];
      }
    }
  });

  it('fails closed when the workflow declares an invalid gate bypass value', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-operational-metrics-invalid-gate-'));
    writeL1Evidence(dir);
    const names = [
      'LOOP_FLEET_STARTED_AT',
      'LOOP_FLEET_QUOTA_UNITS',
      'LOOP_FLEET_COLLISIONS',
      'LOOP_FLEET_GATE_BYPASS',
      'GITHUB_RUN_ATTEMPT',
    ];
    const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    process.env.LOOP_FLEET_STARTED_AT = new Date(NOW.getTime() - 1_000).toISOString();
    process.env.LOOP_FLEET_QUOTA_UNITS = '0';
    process.env.LOOP_FLEET_COLLISIONS = '0';
    process.env.LOOP_FLEET_GATE_BYPASS = '1';
    process.env.GITHUB_RUN_ATTEMPT = '1';
    try {
      const recorded = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });
      expect(recorded.health).toMatchObject({
        gateBypass: null,
        operationalMetricsComplete: false,
        operationalMetricsSources: { gateBypass: 'invalid-declaration' },
      });
    } finally {
      for (const name of names) {
        if (previous[name] === undefined) delete process.env[name];
        else process.env[name] = previous[name];
      }
    }
  });

  it('validates a measured outcome against the loop-specific independent source contract', () => {
    const outcome = buildOutcome({
      outcomeId: 'error-free-useful-session',
      status: 'observed',
      independent: true,
      sourceRefs: ['ga4-error-telemetry'],
      primaryMetric: 'error_free_useful_session_rate',
      numerator: 95,
      denominator: 100,
      requiredFieldsPresent: ['generatedAt', 'numerator', 'denominator'],
      missingFields: [],
      reason: 'fresh independent telemetry export',
      observedAt: NOW.toISOString(),
      recordedAt: NOW.toISOString(),
    });
    expect(validateOutcomeAgainstPolicy(registry, 'L1', outcome).missingRequiredFields).toEqual([]);
    expect(() => buildOutcome({
      ...outcome,
      independent: false,
      status: 'observed',
    })).not.toThrow();
    expect(() => validateOutcomeAgainstPolicy(registry, 'L1', {
      ...outcome,
      independent: false,
    })).toThrow(/must be independent/);
  });

  it('does not infer independence when measured evidence omits the explicit assertion', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-independent-'));
    writeL1Evidence(dir);
    const observation = JSON.parse(fs.readFileSync(path.join(dir, 'l1-observation.json'), 'utf8'));
    observation.outcome = {
      status: 'observed',
      numerator: 95,
      denominator: 100,
      generatedAt: NOW.toISOString(),
    };
    fs.writeFileSync(path.join(dir, 'l1-observation.json'), `${JSON.stringify(observation, null, 2)}\n`);

    const result = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });

    expect(result.summary.outcome).toMatchObject({ status: 'partial', independent: false, missingFields: [] });
    expect(result.health.ok).toBe(false);
  });

  it('promotes an independent outcome only with a direct candidate/source/TTL chain', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-independent-valid-'));
    writeL1Evidence(dir);
    writeIndependentL1Outcome(dir);

    const result = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });

    expect(result.summary).toMatchObject({
      policyCompliant: true,
      outcomePolicyCompliant: true,
      outcome: {
        status: 'observed',
        independent: true,
        numerator: 95,
        denominator: 100,
        missingFields: [],
      },
      outcomeProvenance: {
        source: 'synthetic-independent-test-source',
        sourceRecordId: result.decision.recordId,
        candidateId: result.decision.recordId,
        expiresAt: result.decision.expiresAt,
        observedAt: NOW.toISOString(),
      },
    });
    expect(result.health.ok).toBe(true);
    expect(result.lifecycleEvents).toHaveLength(2);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'loop-fleet-outcome.json'), 'utf8')))
      .toMatchObject({
        outcomeProvenance: {
          candidateId: result.decision.recordId,
          sourceRecordId: result.decision.recordId,
          source: 'synthetic-independent-test-source',
          expiresAt: result.decision.expiresAt,
        },
      });
  });

  it('fails closed when an independent outcome uses an observing decision', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-observing-decision-'));
    writeL1Evidence(dir);
    writeIndependentL1Outcome(dir);
    const decision = JSON.parse(fs.readFileSync(path.join(dir, 'l1-decision.json'), 'utf8'));
    decision.decision = 'observing';
    writeJson(dir, 'l1-decision.json', decision);

    const result = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });

    expect(result.summary).toMatchObject({
      policyCompliant: false,
      outcomePolicyCompliant: false,
      outcome: { status: 'partial', independent: false, numerator: null, denominator: null },
    });
    expect(result.summary.outcomeErrors).toContain('independent outcome decision must be candidate');
    expect(result.health.ok).toBe(false);
    expect(result.lifecycleEvents).toHaveLength(0);
  });

  it('does not borrow counts or timestamps from the observation artifact', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-independent-artifact-'));
    writeL1Evidence(dir);
    const observation = JSON.parse(fs.readFileSync(path.join(dir, 'l1-observation.json'), 'utf8'));
    observation.numerator = 95;
    observation.denominator = 100;
    observation.sourceSnapshot.evidence = { outcomes: { generatedAt: NOW.toISOString() } };
    observation.outcome = {
      recordType: 'outcome',
      schemaVersion: 1,
      outcomeId: 'error-free-useful-session',
      status: 'observed',
      independent: true,
      sourceRefs: ['ga4-error-telemetry'],
      primaryMetric: 'error_free_useful_session_rate',
      reason: 'synthetic candidate without direct outcome fields',
    };
    writeJson(dir, 'l1-observation.json', observation);
    writeJson(dir, 'l1-result.json', { loopId: 'L1', ok: true, quality: 'observed' });

    const result = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });

    expect(result.summary).toMatchObject({
      policyCompliant: false,
      outcomePolicyCompliant: false,
      outcome: {
        status: 'partial',
        independent: false,
        numerator: null,
        denominator: null,
        missingFields: ['generatedAt', 'numerator', 'denominator'],
      },
    });
    expect(result.summary.outcomeErrors.join(' ')).toMatch(/direct on the outcome record/);
    expect(result.summary.outcomeErrors.join(' ')).toMatch(/numerator must be present/);
  });

  it('does not turn a missing zero-quality outcome into a measured zero', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-missing-zero-'));
    writeL1Evidence(dir);
    const observation = JSON.parse(fs.readFileSync(path.join(dir, 'l1-observation.json'), 'utf8'));
    const resultArtifact = JSON.parse(fs.readFileSync(path.join(dir, 'l1-result.json'), 'utf8'));
    observation.quality = 'zero';
    resultArtifact.quality = 'zero';
    writeJson(dir, 'l1-observation.json', observation);
    writeJson(dir, 'l1-result.json', resultArtifact);

    const result = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });

    expect(result.summary.outcome).toMatchObject({
      status: 'partial',
      independent: false,
      numerator: null,
      denominator: null,
      missingFields: ['generatedAt', 'numerator', 'denominator'],
    });
    expect(result.health.ok).toBe(false);
  });

  it('records a validated L7 idle run as operationally healthy without measuring 0/0 or advancing health', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-l7-idle-'));
    writeL7IdleEvidence(dir);

    const result = recordLoopEvidence({ loopId: 'L7', reportDir: dir, now: NOW });

    expect(result.health).toMatchObject({
      ok: false,
      operationallyHealthy: true,
      operationalState: 'idle',
      outcome: { status: 'partial', independent: false, numerator: null, denominator: null },
    });
    expect(result.summary).toMatchObject({
      healthOk: false,
      operationallyHealthy: true,
      operationalState: 'idle',
      outcome: { status: 'partial', independent: false, numerator: null, denominator: null },
    });
    expect(result.summary.outcome.missingFields).toContain('numerator');
    expect(result.summary.outcome.missingFields).toContain('denominator');
  });

  it.each([
    ['source references', (declaration: any) => { declaration.evidence.sourceRefs = ['telemetry']; }],
    ['evidence status', (declaration: any) => { declaration.evidence.status = 'verified'; }],
    ['numeric metric', (declaration: any) => { declaration.assignments = 0; }],
    ['malformed metric', (declaration: any) => { declaration.durationDays = '0'; }],
  ])('keeps a malformed idle %s unmeasured and operationally unhealthy', (_description, mutate) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-l7-idle-invalid-'));
    writeL7IdleEvidence(dir);
    const resultArtifact = JSON.parse(fs.readFileSync(path.join(dir, 'l7-result.json'), 'utf8'));
    mutate(resultArtifact.idleDeclaration);
    writeJson(dir, 'l7-result.json', resultArtifact);

    const result = recordLoopEvidence({ loopId: 'L7', reportDir: dir, now: NOW });

    expect(result.health).toMatchObject({
      ok: false,
      operationallyHealthy: false,
      outcome: { status: 'partial', independent: false, numerator: null, denominator: null },
    });
    expect(result.health).not.toHaveProperty('operationalState');
  });

  it('rejects mismatched source references instead of replacing them with registry metadata', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-independent-source-ref-'));
    writeL1Evidence(dir);
    writeIndependentL1Outcome(dir);
    const observation = JSON.parse(fs.readFileSync(path.join(dir, 'l1-observation.json'), 'utf8'));
    observation.outcome.sourceRefs = ['unrelated-artifact'];
    writeJson(dir, 'l1-observation.json', observation);

    const result = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });

    expect(result.summary.outcome).toMatchObject({
      status: 'partial',
      independent: false,
      numerator: null,
      denominator: null,
    });
    expect(result.summary.outcomeErrors).toContain('independent outcome sourceRefs must exactly match the registry');
    expect(result.summary.policyCompliant).toBe(false);
    expect(result.lifecycleEvents).toHaveLength(2);
  });

  it('does not emit candidate lifecycle events when source or TTL references are missing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-candidate-refs-'));
    writeL1Evidence(dir);
    writeIndependentL1Outcome(dir);
    const decision = JSON.parse(fs.readFileSync(path.join(dir, 'l1-decision.json'), 'utf8'));
    delete decision.sourceSnapshot;
    delete decision.expiresAt;
    writeJson(dir, 'l1-decision.json', decision);

    const result = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });

    expect(result.summary).toMatchObject({
      policyCompliant: false,
      lifecycleCompliant: false,
      outcome: { status: 'partial', independent: false, numerator: null, denominator: null },
      lifecycleEventTypes: [],
    });
    expect(result.policyErrors.join(' ')).toMatch(/sourceSnapshot\.source is missing/);
    expect(result.summary.outcomeErrors.join(' ')).toMatch(/expiresAt is missing or invalid/);
    expect(result.lifecycleEvents).toHaveLength(0);
  });

  it('degrades an otherwise complete outcome after its decision TTL expires', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-expired-'));
    writeL1Evidence(dir);
    writeIndependentL1Outcome(dir);
    const decision = JSON.parse(fs.readFileSync(path.join(dir, 'l1-decision.json'), 'utf8'));
    decision.expiresAt = new Date(NOW.getTime() - 1_000).toISOString();
    writeJson(dir, 'l1-decision.json', decision);

    const result = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });

    expect(result.summary).toMatchObject({
      policyCompliant: false,
      lifecycleCompliant: false,
      outcome: { status: 'partial', independent: false, numerator: null, denominator: null },
      lifecycleEventTypes: [],
    });
    expect(result.summary.outcomeErrors.join(' ')).toMatch(/expiresAt .* is expired/);
    expect(result.lifecycleEvents).toHaveLength(0);
  });

  it('does not persist healthy evidence when the runner-local validator fails', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-validator-failed-'));
    writeL1Evidence(dir);
    const previous = process.env.LOOP_FLEET_VALIDATOR_OUTCOME;
    process.env.LOOP_FLEET_VALIDATOR_OUTCOME = 'failure';
    try {
      const result = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });
      expect(result.summary).toMatchObject({ quality: 'unmeasurable', outcome: { status: 'unmeasurable', independent: false } });
      expect(result.health).toMatchObject({ quality: 'unmeasurable', ok: false, outcome: { status: 'unmeasurable', independent: false } });
      expect(result.health.outcomeErrors).toContain('runner-local outcome validator returned failure');
    } finally {
      if (previous === undefined) delete process.env.LOOP_FLEET_VALIDATOR_OUTCOME;
      else process.env.LOOP_FLEET_VALIDATOR_OUTCOME = previous;
    }
  });

  it('uses a durable ledger only when the caller explicitly opts in', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-durable-'));
    const durableDir = path.join(dir, 'durable');
    writeL1Evidence(dir);
    const previous = process.env.LOOP_FLEET_LEDGER_DIR;
    process.env.LOOP_FLEET_LEDGER_DIR = durableDir;
    try {
      const result = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });
      expect(result.summary.ledgerScope).toBe('configured-durable-ledger');
      expect(fs.existsSync(path.join(durableDir, 'loop-health-history.jsonl'))).toBe(true);
      expect(fs.existsSync(path.join(dir, 'loop-health-history.jsonl'))).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.LOOP_FLEET_LEDGER_DIR;
      else process.env.LOOP_FLEET_LEDGER_DIR = previous;
    }
  });

  it('rejects a conflicting duplicate instead of rewriting an immutable record', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-conflict-'));
    writeL1Evidence(dir);
    recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });
    const observation = JSON.parse(fs.readFileSync(path.join(dir, 'l1-observation.json'), 'utf8'));
    observation.cohort = 'different-input';
    fs.writeFileSync(path.join(dir, 'l1-observation.json'), `${JSON.stringify(observation)}\n`);

    expect(() => recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW }))
      .toThrow(/conflicting duplicate/);
  });

  it('fails closed when a decision exceeds the registry TTL', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-ttl-'));
    writeL1Evidence(dir);
    writeIndependentL1Outcome(dir);
    const decision = JSON.parse(fs.readFileSync(path.join(dir, 'l1-decision.json'), 'utf8'));
    decision.expiresAt = new Date(NOW.getTime() + 25 * 3_600_000).toISOString();
    fs.writeFileSync(path.join(dir, 'l1-decision.json'), `${JSON.stringify(decision)}\n`);

    const result = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });

    expect(result.summary.policyCompliant).toBe(false);
    expect(result.summary.written).toMatchObject({ observation: true, decision: true, health: true });
    expect(result.policyErrors.join(' ')).toMatch(/exceeds candidate TTL/);
    expect(result.health.lifecycleCompliant).toBe(false);
    expect(result.summary.outcome).toMatchObject({
      status: 'partial',
      independent: false,
      numerator: null,
      denominator: null,
    });
    expect(result.lifecycleEvents).toHaveLength(0);
  });

  it('starts the TTL at decision time when the observation source is older', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-evidence-old-source-'));
    writeL1Evidence(dir);
    const decision = JSON.parse(fs.readFileSync(path.join(dir, 'l1-decision.json'), 'utf8'));
    decision.startedAt = new Date(NOW.getTime() - 24 * 3_600_000).toISOString();
    decision.expiresAt = new Date(NOW.getTime() + 24 * 3_600_000).toISOString();
    fs.writeFileSync(path.join(dir, 'l1-decision.json'), `${JSON.stringify(decision)}\n`);

    const result = recordLoopEvidence({ loopId: 'L1', reportDir: dir, now: NOW });

    expect(result.summary.policyCompliant).toBe(true);
    expect(result.health.lifecycleCompliant).toBe(true);
  });

  it('derives L11 observation and decision from the technical audit report', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-l11-'));
    const reportPath = writeJson(dir, 'technical-operations-audit.json', {
      generatedAt: NOW.toISOString(),
      commit: 'a'.repeat(40),
      filesScanned: 254,
      summary: { error: 2, warning: 1, info: 0, total: 3 },
      findings: [],
    });
    const result = recordLoopEvidence({ loopId: 'L11', reportDir: dir, reportPath, now: NOW });

    expect(result.summary).toMatchObject({
      loopId: 'L11',
      evidenceComplete: true,
      policyCompliant: true,
      quality: 'partial',
      actionClass: 'issue',
    });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'l11-observation.json'), 'utf8')))
      .toMatchObject({ loopId: 'L11', quality: 'partial', numerator: null, denominator: null });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'loop-health-history.jsonl'), 'utf8')))
      .toMatchObject({ loopId: 'L11', issueCount: 2, warningCount: 1, issued: false });
    expect(Date.parse(result.decision.expiresAt) - NOW.getTime())
      .toBe(72 * 3_600_000);
    expect(fs.readFileSync(path.join(dir, 'lifecycle-events.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2);
  });

  it('promuove un inventario L11 misurato con una decisione candidate', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-l11-independent-'));
    const workflowFiles = [
      '.github/workflows/one.yml',
      '.github/workflows/two.yml',
      '.github/workflows/three.yaml',
    ];
    const reportPath = writeJson(dir, 'technical-operations-audit.json', {
      generatedAt: NOW.toISOString(),
      commit: 'a'.repeat(40),
      filesScanned: workflowFiles.length,
      workflowFiles,
      summary: { error: 0, warning: 0, info: 0, total: 0 },
      findings: [],
    });
    const result = recordLoopEvidence({ loopId: 'L11', reportDir: dir, reportPath, now: NOW });

    expect(result.summary).toMatchObject({
      loopId: 'L11',
      evidenceComplete: true,
      policyCompliant: true,
      quality: 'observed',
      outcome: {
        status: 'observed',
        independent: true,
        numerator: workflowFiles.length,
        denominator: workflowFiles.length,
        missingFields: [],
      },
    });
    expect(result.decision.decision).toBe('candidate');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'loop-health-history.jsonl'), 'utf8')))
      .toMatchObject({
        loopId: 'L11',
        ok: true,
        outcome: { status: 'observed', independent: true, numerator: workflowFiles.length, denominator: workflowFiles.length },
      });
    expect(result.summary.outcomeErrors).toEqual([]);
    expect(result.lifecycleEvents).toHaveLength(2);
  });

  it('non promuove un conteggio pulito quando l inventario non è completo', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fleet-l11-inventory-gap-'));
    const reportPath = writeJson(dir, 'technical-operations-audit.json', {
      generatedAt: NOW.toISOString(),
      commit: 'a'.repeat(40),
      filesScanned: 2,
      workflowFiles: ['.github/workflows/one.yml'],
      summary: { error: 0, warning: 0, info: 0, total: 0 },
      findings: [],
    });
    const result = recordLoopEvidence({ loopId: 'L11', reportDir: dir, reportPath, now: NOW });

    expect(result.summary.outcome).toMatchObject({ status: 'unmeasurable', independent: false });
    expect(result.health.ok).toBe(false);
  });
});
