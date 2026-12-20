import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  runL7,
  validateExperimentAllocator,
  validateCandidateRegistry,
} from '../scripts/ci/loop-l7-experiment-allocator.mjs';
import { buildIdleL7ExperimentOutcome } from '../scripts/ci/export-l7-experiment-outcomes.mjs';

const NOW = new Date('2026-09-12T12:00:00.000Z');
const GUARDRAILS = ['persistent assignment', 'minimum sample', 'explicit expiry', 'no automatic price change'];
const FLEET_LOOP_REGISTRY = JSON.parse(fs.readFileSync(
  path.resolve('data/loop-fleet/loop-registry.json'),
  'utf8',
));

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    id: 'candidate-1',
    keyword: 'calcolo stipendio ticino',
    locale: 'it',
    sources: ['gsc'],
    rationale: 'registered demand signal',
    demandScore: 0.4,
    noveltyScore: 0.7,
    totalScore: 0.55,
    ...overrides,
  };
}

function registry(overrides: Record<string, unknown> = {}) {
  return {
    generatedAt: NOW.toISOString(),
    sources: { gsc: { ok: true, candidates: 1 } },
    candidates: [candidate()],
    ...overrides,
  };
}

function outcomes(overrides: Record<string, unknown> = {}) {
  return {
    status: 'observed',
    quality: 'observed',
    generatedAt: NOW.toISOString(),
    independent: true,
    activeExperiments: 1,
    evidence: {
      source: 'experiment-assignment-exposure-ledger',
      sourceRefs: ['experiment-assignment-exposure-outcome'],
      status: 'verified',
    },
    preRegistration: {
      outcomeId: 'registered-experiment-outcome',
      primaryMetric: 'registered_outcome_per_eligible_cohort',
      minimumSample: 200,
      guardrails: GUARDRAILS,
      expiresAt: new Date(NOW.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    },
    assignmentLedger: {
      persistent: true,
      method: 'stable-sha256',
      key: 'experiment-session-id',
    },
    contaminationPolicy: {
      controlled: true,
      key: 'experiment-session-id',
    },
    eligibleCohort: 300,
    assignments: 300,
    exposures: 280,
    primaryOutcomes: 42,
    guardrailBreaches: 0,
    persistentAssignments: 300,
    contaminatedAssignments: 0,
    durationDays: 7,
    ...overrides,
  };
}

function tempFiles(candidateValue: unknown = registry(), outcomeValue: unknown = outcomes()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-l7-test-'));
  const candidatesPath = path.join(dir, 'candidates.json');
  const outcomePath = path.join(dir, 'outcomes.json');
  const reportDir = path.join(dir, 'report');
  fs.writeFileSync(candidatesPath, `${JSON.stringify(candidateValue)}\n`);
  if (outcomeValue !== null) fs.writeFileSync(outcomePath, `${JSON.stringify(outcomeValue)}\n`);
  return { dir, candidatesPath, outcomePath, reportDir };
}

describe('L7 Experiment Allocator', () => {
  it('rifiuta la validazione senza il registry della flotta', () => {
    expect(() => validateExperimentAllocator({ registry: registry(), outcomes: outcomes() }, { now: NOW }))
      .toThrow('L7 loop registry is required');
  });

  it('accepts a sourced candidate registry and complete outcome ledger', () => {
    const verdict = validateExperimentAllocator({ registry: registry(), outcomes: outcomes() }, { now: NOW, loopRegistry: FLEET_LOOP_REGISTRY });
    expect(verdict).toMatchObject({ ok: true, quality: 'observed' });
    expect(verdict.snapshot.outcomes).toMatchObject({ eligibleCohort: 300, persistentAssignments: 300 });
  });

  it('rejects missing candidate provenance and malformed scores', () => {
    const verdict = validateCandidateRegistry(registry({ candidates: [candidate({ sources: [], totalScore: 4 })] }), { now: NOW });
    expect(verdict.quality).toBe('partial');
    expect(verdict.issues.join(' ')).toContain('sources must be');
    expect(verdict.issues.join(' ')).toContain('totalScore');
  });

  it('keeps canary allocation unmeasurable when the outcome ledger is absent', () => {
    const verdict = validateExperimentAllocator({ registry: registry(), outcomes: null }, { now: NOW, loopRegistry: FLEET_LOOP_REGISTRY });
    expect(verdict).toMatchObject({ ok: false, quality: 'partial' });
    expect(verdict.snapshot.outcomes.eligibleCohort).toBeNull();
    expect(verdict.warnings.join(' ')).toContain('no independent');
  });

  it('requires an explicit independent ledger with reviewable experiment metadata', () => {
    const verdict = validateExperimentAllocator({
      registry: registry(),
      outcomes: outcomes({ independent: false }),
    }, { now: NOW, loopRegistry: FLEET_LOOP_REGISTRY });
    expect(verdict.ok).toBe(false);
    expect(verdict.issues.join(' ')).toContain('independent must be explicitly true');
  });

  it('rejects PostHog and unregistered sources, expired registration, and incomplete persistence claims', () => {
    const check = (overrides: Record<string, unknown>) => validateExperimentAllocator({
      registry: registry(),
      outcomes: outcomes(overrides),
    }, { now: NOW, loopRegistry: FLEET_LOOP_REGISTRY });

    const posthog = check({ evidence: { ...outcomes().evidence, source: 'PostHog HogQL session export' } });
    expect(posthog.ok).toBe(false);
    expect(posthog.issues.join(' ')).toContain('PostHog is not an approved');

    const unregistered = check({ evidence: { ...outcomes().evidence, sourceRefs: ['unregistered-ledger'] } });
    expect(unregistered.ok).toBe(false);
    expect(unregistered.issues.join(' ')).toContain('must exactly match the L7 registry');

    const unverified = check({ evidence: { ...outcomes().evidence, status: 'unavailable' } });
    expect(unverified.ok).toBe(false);
    expect(unverified.issues.join(' ')).toContain('status must be explicitly verified');

    const expired = check({ preRegistration: { ...outcomes().preRegistration, expiresAt: NOW.toISOString() } });
    expect(expired.ok).toBe(false);
    expect(expired.issues.join(' ')).toContain('expiresAt is expired');

    const nonPersistent = check({ persistentAssignments: 299 });
    expect(nonPersistent.ok).toBe(false);
    expect(nonPersistent.issues.join(' ')).toContain('persistentAssignments must match outcomes.assignments');

    const unregisteredMethod = check({ assignmentLedger: { ...outcomes().assignmentLedger, method: 'sessionStorage' } });
    expect(unregisteredMethod.ok).toBe(false);
    expect(unregisteredMethod.issues.join(' ')).toContain('assignmentLedger.method must be stable-sha256');

    const wrongOutcome = check({ preRegistration: { ...outcomes().preRegistration, outcomeId: 'unregistered-outcome' } });
    expect(wrongOutcome.ok).toBe(false);
    expect(wrongOutcome.issues.join(' ')).toContain('preRegistration.outcomeId must be registered-experiment-outcome');
  });

  it('keeps traffic and canary mutation disabled for an unapproved outcome source', async () => {
    const files = tempFiles(registry(), outcomes({
      evidence: { ...outcomes().evidence, source: 'PostHog HogQL session export' },
    }));
    const result = await runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      reportDir: files.reportDir,
      apply: true,
      logger: { log() {} },
    });

    expect(result.verdict.ok).toBe(false);
    expect(result.outcome).toMatchObject({
      safeToAct: false,
      appliesToTraffic: false,
      trafficMutationAllowed: false,
      priceMutationAllowed: false,
      allocationPlan: { boundedCanary: { enabled: false, maxExposure: 0 } },
    });
    expect(JSON.parse(fs.readFileSync(path.join(files.reportDir, 'l7-actions.json'), 'utf8')))
      .toMatchObject({ appliesToTraffic: false, noAutomaticPriceChange: true });
  });

  it('does not expose metadata from an untrustworthy ledger as persistent support', async () => {
    const files = tempFiles(registry(), outcomes({ independent: false }));
    const result = await runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      reportDir: files.reportDir,
      logger: { log() {} },
    });
    expect(result.outcome).toMatchObject({
      status: 'partial',
      independent: false,
      evidenceStatus: 'unverified',
      ledger: { status: 'unverified', persistent: false, guardrails: false, duration: false },
      assignmentLedger: null,
      preRegistration: null,
      contaminationPolicy: null,
      metrics: {
        eligibleCohort: null,
        assignments: null,
        exposures: null,
      },
      allocationPlan: { persistent: false, ledgerStatus: 'unverified' },
    });
  });

  it('does not turn an empty eligible cohort into a measurable zero outcome', async () => {
    const files = tempFiles(registry(), outcomes({
      eligibleCohort: 0,
      assignments: 0,
      exposures: 0,
      primaryOutcomes: 0,
      persistentAssignments: 0,
    }));
    const result = await runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      reportDir: files.reportDir,
      logger: { log() {} },
    });
    expect(result.verdict.quality).toBe('zero');
    expect(result.outcome).toMatchObject({ status: 'partial', independent: false });
    expect(result.observation.numerator).toBeNull();
    expect(result.observation.denominator).toBeNull();
  });

  it('does not treat an eligible cohort without assignments or exposures as observed', async () => {
    const files = tempFiles(registry(), outcomes({
      eligibleCohort: 300,
      assignments: 0,
      exposures: 0,
      primaryOutcomes: 0,
      persistentAssignments: 0,
    }));
    const result = await runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      reportDir: files.reportDir,
      logger: { log() {} },
    });
    expect(result.verdict.quality).toBe('zero');
    expect(result.verdict.ok).toBe(false);
    expect(result.observation.numerator).toBeNull();
    expect(result.observation.denominator).toBeNull();
  });

  it('rejects future outcome timestamps and starts the decision window at now', async () => {
    const files = tempFiles(registry(), outcomes({ generatedAt: '2026-09-13T12:00:00.000Z' }));
    const result = await runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      reportDir: files.reportDir,
      logger: { log() {} },
    });
    expect(result.verdict.quality).toBe('stale');
    expect(result.observation.observationWindow.start).toBe(NOW.toISOString());
  });

  it('detects exposure, contamination and guardrail cardinality errors', () => {
    const verdict = validateExperimentAllocator({
      registry: registry(),
      outcomes: outcomes({ exposures: 301, contaminatedAssignments: 301, guardrailBreaches: 301 }),
    }, { now: NOW, loopRegistry: FLEET_LOOP_REGISTRY });
    expect(verdict.quality).toBe('partial');
    expect(verdict.reason).toContain('exposures exceeds outcomes.assignments');
  });

  it('stops and escalates a canary with any guardrail breach or contamination', async () => {
    const verdict = validateExperimentAllocator({
      registry: registry(),
      outcomes: outcomes({ guardrailBreaches: 1, contaminatedAssignments: 1 }),
    }, { now: NOW, loopRegistry: FLEET_LOOP_REGISTRY });
    expect(verdict).toMatchObject({ ok: false, quality: 'partial' });
    expect(verdict.issues.join(' ')).toContain('guardrailBreaches is non-zero');
    expect(verdict.issues.join(' ')).toContain('contaminatedAssignments is non-zero');
    const files = tempFiles(registry(), outcomes({ guardrailBreaches: 1, contaminatedAssignments: 1 }));
    const result = await runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      reportDir: files.reportDir,
      apply: true,
      logger: { log() {} },
    });
    expect(JSON.parse(fs.readFileSync(path.join(files.reportDir, 'l7-actions.json'), 'utf8')).actions[0]).toMatchObject({ autonomy: 'A3' });
  });

  it('writes only candidate recommendations and preserves the no-price-change guardrail', async () => {
    const files = tempFiles(registry(), null);
    const result = await runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      reportDir: files.reportDir,
      apply: true,
      logger: { log() {} },
    });
    expect(result.actionsWritten).toBe(true);
    const actions = JSON.parse(fs.readFileSync(path.join(files.reportDir, 'l7-actions.json'), 'utf8'));
    expect(actions).toMatchObject({
      appliesToTraffic: false,
      noAutomaticPriceChange: true,
    });
    expect(actions.actions.find((action: { actionClass: string }) => action.actionClass === 'candidate'))
      .toMatchObject({ autonomy: 'A1' });
  });

  it('takes emitted action classes from the registry action policy', async () => {
    const files = tempFiles(registry(), null);
    const loopRegistry = JSON.parse(fs.readFileSync('data/loop-fleet/loop-registry.json', 'utf8'));
    const l7 = loopRegistry.loops.find((loop: { loopId: string }) => loop.loopId === 'L7');
    l7.actionPolicy = {
      healthy: 'recommend',
      needsReview: 'candidate+issue',
      guardrail: 'stop',
      candidate: 'recommend',
    };
    const registryPath = path.join(files.dir, 'loop-registry.json');
    fs.writeFileSync(registryPath, `${JSON.stringify(loopRegistry, null, 2)}\n`);

    const result = await runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      registryPath,
      reportDir: files.reportDir,
      logger: { log() {} },
    });

    expect(result.decision.actionClass).toBe('candidate+issue');
    expect(result.observation.actionClass).toBe('candidate+issue');
    expect(result.verdict.candidates[0]).toMatchObject({ actionClass: 'recommend', autonomy: 'A1' });
    expect(result.verdict.snapshot.registry.actionPolicy).toEqual(l7.actionPolicy);
  });

  it('uses the registry minimum sample when no strengthening override is supplied', async () => {
    const files = tempFiles(registry(), null);
    const loopRegistry = JSON.parse(fs.readFileSync('data/loop-fleet/loop-registry.json', 'utf8'));
    const l7 = loopRegistry.loops.find((loop: { loopId: string }) => loop.loopId === 'L7');
    l7.minimumSample = 80;
    const registryPath = path.join(files.dir, 'loop-registry.json');
    fs.writeFileSync(registryPath, `${JSON.stringify(loopRegistry, null, 2)}\n`);

    const result = await runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      registryPath,
      reportDir: files.reportDir,
      logger: { log() {} },
    });

    expect(result.allocationPlan.preRegistration.minimumSample).toBe(80);
  });

  it('keeps a stronger direct minimum-sample override above the registry floor', () => {
    const loopRegistry = JSON.parse(fs.readFileSync('data/loop-fleet/loop-registry.json', 'utf8'));
    const l7 = loopRegistry.loops.find((loop: { loopId: string }) => loop.loopId === 'L7');
    l7.minimumSample = 80;

    const verdict = validateExperimentAllocator({ registry: registry(), outcomes: outcomes() }, {
      now: NOW,
      minimumSample: 300,
      loopRegistry,
    });

    expect(verdict.ok).toBe(false);
    expect(verdict.issues.join(' ')).toContain('preRegistration.minimumSample must be at least 300');
  });

  it('does not claim persistent ledger support when the outcome source is absent', async () => {
    const files = tempFiles(registry(), null);
    const result = await runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      reportDir: files.reportDir,
      logger: { log() {} },
    });
    expect(result.outcome).toMatchObject({
      loopId: 'L7',
      status: 'partial',
      independent: false,
      metrics: {
        eligibleCohort: null,
        assignments: null,
        exposures: null,
      },
      safeToAct: false,
      appliesToTraffic: false,
      trafficMutationAllowed: false,
      priceMutationAllowed: false,
      noAutomaticPriceChange: true,
      ledger: {
        status: 'missing',
        persistent: false,
        guardrails: false,
        duration: false,
      },
      allocationPlan: {
        persistent: false,
        ledgerStatus: 'missing',
        persistenceSupported: false,
        evidenceSupport: {
          assignmentLedger: 'missing',
          guardrails: 'missing',
          duration: 'missing',
        },
        assignmentMethod: 'stable-sha256',
        assignmentKey: 'experiment-session-id',
        boundedCanary: { enabled: false, maxExposure: 0, requiresReviewedApproval: true },
        preRegistration: {
          outcomeId: 'registered-experiment-outcome',
          primaryMetric: 'registered_outcome_per_eligible_cohort',
          minimumSample: 200,
          guardrails: GUARDRAILS,
        },
        contaminationPolicy: {
          controlled: true,
          rejectReassignment: true,
          rejectCrossCandidateExposure: true,
        },
      },
    });
    expect(JSON.parse(fs.readFileSync(path.join(files.reportDir, 'l7-outcome.json'), 'utf8')))
      .toMatchObject({
        loopId: 'L7',
        safeToAct: false,
        ledger: { status: 'missing', persistent: false },
        allocationPlan: { persistent: false, ledgerStatus: 'missing' },
      });
  });

  it('fails closed on malformed outcome JSON and writes no traffic authority', async () => {
    const files = tempFiles(registry(), null);
    fs.writeFileSync(files.outcomePath, '{"activeExperiments":1,');
    const result = await runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      reportDir: files.reportDir,
      apply: true,
      logger: { log() {} },
    });

    expect(result.verdict).toMatchObject({ ok: false, quality: 'unmeasurable' });
    expect(result.outcome).toMatchObject({
      safeToAct: false,
      appliesToTraffic: false,
      trafficMutationAllowed: false,
      priceMutationAllowed: false,
      allocationPlan: { persistent: false, boundedCanary: { enabled: false, maxExposure: 0 } },
    });
  });

  it('does not claim persistent ledger support without direct outcome provenance', async () => {
    const files = tempFiles(registry(), outcomes());
    const result = await runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      reportDir: files.reportDir,
      logger: { log() {} },
    });
    expect(result).toMatchObject({
      verdict: { ok: true, quality: 'observed' },
      outcome: {
        independent: false,
        evidenceStatus: 'verified',
        ledger: { status: 'verified', persistent: true, guardrails: true, duration: true },
        allocationPlan: {
          persistent: true,
          ledgerStatus: 'verified',
          persistenceSupported: true,
        },
      },
      allocationPlan: {
        persistent: true,
        ledgerStatus: 'verified',
      },
    });
  });

  it('takes the allocation contract from the registry instead of script defaults', async () => {
    const files = tempFiles(registry(), null);
    const loopRegistry = JSON.parse(fs.readFileSync('data/loop-fleet/loop-registry.json', 'utf8'));
    const l7 = loopRegistry.loops.find((loop: { loopId: string }) => loop.loopId === 'L7');
    l7.allocationPolicy.assignmentMethod = 'stable-sha256-test';
    l7.allocationPolicy.assignmentKey = 'registered-experiment-key';
    l7.allocationPolicy.contaminationPolicy.key = 'registered-experiment-key';
    const registryPath = path.join(files.dir, 'loop-registry.json');
    fs.writeFileSync(registryPath, `${JSON.stringify(loopRegistry, null, 2)}\n`);

    const result = await runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      registryPath,
      reportDir: files.reportDir,
      logger: { log() {} },
    });

    expect(result.allocationPlan).toMatchObject({
      assignmentMethod: 'stable-sha256-test',
      assignmentKey: 'registered-experiment-key',
      contaminationPolicy: { key: 'registered-experiment-key' },
    });
  });

  it('keeps the allocation seed deterministic for the same registry snapshot', async () => {
    const first = tempFiles(registry(), null);
    const second = tempFiles(registry(), null);
    const [firstResult, secondResult] = await Promise.all([
      runL7({ now: NOW, candidatesPath: first.candidatesPath, outcomePath: first.outcomePath, logger: { log() {} } }),
      runL7({ now: NOW, candidatesPath: second.candidatesPath, outcomePath: second.outcomePath, logger: { log() {} } }),
    ]);
    expect(firstResult.allocationPlan).toEqual(secondResult.allocationPlan);
  });

  it('persists a separate result after a deduplicated issue succeeds', async () => {
    const files = tempFiles(registry(), null);
    const result = await runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      reportDir: files.reportDir,
      issue: true,
      createIssueImpl: async () => ({ persisted: true }),
      logger: { log() {} },
    });
    expect(result.issued).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(files.reportDir, 'l7-result.json'), 'utf8'))).toMatchObject({ loopId: 'L7', issued: true });
  });

  it('does not claim issue persistence when the issue writer declines it', async () => {
    const files = tempFiles(registry(), null);
    await expect(runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      reportDir: files.reportDir,
      issue: true,
      createIssueImpl: async () => ({ persisted: false }),
      logger: { log() {} },
    })).rejects.toThrow('L7 issue persistence failed');
    expect(fs.existsSync(path.join(files.reportDir, 'l7-result.json'))).toBe(false);
  });

  it('does not write a success result if issue persistence fails', async () => {
    const files = tempFiles(registry(), null);
    await expect(runL7({
      now: NOW,
      candidatesPath: files.candidatesPath,
      outcomePath: files.outcomePath,
      reportDir: files.reportDir,
      issue: true,
      createIssueImpl: async () => { throw new Error('issue API unavailable'); },
      logger: { log() {} },
    })).rejects.toThrow('issue API unavailable');
    expect(fs.existsSync(path.join(files.reportDir, 'l7-result.json'))).toBe(false);
  });

  describe('declared idle state (no active experiment)', () => {
    function idleExport(overrides: Record<string, unknown> = {}) {
      return {
        ...buildIdleL7ExperimentOutcome({ now: NOW }),
        ...overrides,
      };
    }

    it('reports nothing to allocate, keeps allocation disabled and opens no issue', async () => {
      const files = tempFiles(registry(), idleExport());
      let issues = 0;
      let resolved = 0;
      const result = await runL7({
        now: NOW,
        candidatesPath: files.candidatesPath,
        outcomePath: files.outcomePath,
        reportDir: files.reportDir,
        issue: true,
        apply: true,
        createIssueImpl: async () => { issues += 1; return { persisted: true }; },
        resolveIssueImpl: async () => { resolved += 1; return null; },
        logger: { log() {} },
      });
      expect(result.verdict).toMatchObject({ ok: true, quality: 'zero', reason: 'no active experiment: nothing to allocate' });
      expect(result.decision).toMatchObject({ decision: 'observing', actionClass: 'observe' });
      expect(result.issued).toBe(false);
      expect(issues).toBe(0);
      expect(resolved).toBe(1);
      expect(result.outcome).toMatchObject({ safeToAct: false, independent: false, ledger: { persistent: false } });
      expect(result.allocationPlan).toMatchObject({ persistent: false, boundedCanary: { enabled: false } });
      expect(result.observation.numerator).toBeNull();
      expect(result.verdict.candidates.length).toBe(registry().candidates.length);
      const resultArtifact = JSON.parse(fs.readFileSync(path.join(files.reportDir, 'l7-result.json'), 'utf8'));
      expect(resultArtifact).toMatchObject({ operationalState: 'idle', ok: true, quality: 'zero' });
      expect(resultArtifact.idleDeclaration).toMatchObject({
        idle: true,
        activeExperiments: 0,
        independent: true,
        evidence: { status: 'idle', sourceRefs: [] },
      });
      expect(resultArtifact.outcome).toMatchObject({ independent: false, numerator: null, denominator: null });
      expect(resultArtifact.outcome.status).not.toBe('zero');
    });

    it.each([
      ['source references', { evidence: { ...buildIdleL7ExperimentOutcome({ now: NOW }).evidence, sourceRefs: ['telemetry'] } }],
      ['status', { status: 'observed' }],
      ['quality', { quality: 'observed' }],
      ['export mutation', { export: { ...buildIdleL7ExperimentOutcome({ now: NOW }).export, mutationsPerformed: true } }],
      ['price mutation allowance', { export: { ...buildIdleL7ExperimentOutcome({ now: NOW }).export, priceMutationAllowed: true } }],
      ['string metric', { assignments: '0' }],
      ['negative metric', { exposures: -1 }],
      ['fractional metric', { primaryOutcomes: 0.5 }],
      ['duration metric', { durationDays: 0 }],
    ])('rejects an idle declaration with invalid %s', (_description, overrides) => {
      const verdict = validateExperimentAllocator({
        registry: registry(),
        outcomes: idleExport(overrides),
      }, { now: NOW, loopRegistry: FLEET_LOOP_REGISTRY, declaredActiveExperiments: 0 });
      expect(verdict.ok).toBe(false);
      expect(verdict.quality).toBe('partial');
    });

    it('requires the separately validated active-experiments declaration count before accepting idle', () => {
      const verdict = validateExperimentAllocator({
        registry: registry(),
        outcomes: idleExport(),
      }, { now: NOW, loopRegistry: FLEET_LOOP_REGISTRY });
      expect(verdict.ok).toBe(false);
      expect(verdict.issues.join(' ')).toContain('active-experiments declaration count is missing or invalid');
    });

    it('accepts the idle export exactly as the exporter builds it', () => {
      const verdict = validateExperimentAllocator({
        registry: registry(),
        outcomes: buildIdleL7ExperimentOutcome({ now: NOW }),
      }, { now: NOW, loopRegistry: FLEET_LOOP_REGISTRY, declaredActiveExperiments: 0 });
      expect(verdict).toMatchObject({ ok: true, quality: 'zero', reason: 'no active experiment: nothing to allocate' });
    });

    it('rejects an idle export that contradicts the active-experiments declaration', async () => {
      const files = tempFiles(registry(), idleExport());
      const declarationPath = path.join(path.dirname(files.outcomePath), 'active-experiments.json');
      fs.writeFileSync(declarationPath, JSON.stringify({
        schemaVersion: 1,
        experiments: [{
          experimentId: 'g4-affiliate-contextual',
          exposureEvent: 'affiliate_experiment_exposure',
          outcomeEvent: 'affiliate_click',
          variants: ['control', 'benefit'],
          rcParam: 'AFFILIATE_G4_VARIANT',
          startedAt: NOW.toISOString(),
        }],
      }));
      let issues = 0;
      const result = await runL7({
        now: NOW,
        candidatesPath: files.candidatesPath,
        outcomePath: files.outcomePath,
        activeExperimentsPath: declarationPath,
        reportDir: files.reportDir,
        issue: true,
        createIssueImpl: async () => { issues += 1; return { persisted: true }; },
        logger: { log() {} },
      });
      expect(result.verdict.ok).toBe(false);
      expect(result.verdict.issues.join(' ')).toContain('1 experiment(s) are registered as active');
      expect(issues).toBe(1);

      const missing = await runL7({
        now: NOW,
        candidatesPath: files.candidatesPath,
        outcomePath: files.outcomePath,
        activeExperimentsPath: path.join(path.dirname(files.outcomePath), 'missing.json'),
        reportDir: files.reportDir,
        logger: { log() {} },
      });
      expect(missing.verdict).toMatchObject({ ok: false, quality: 'unmeasurable' });
    });

    it('rejects a malformed idle declaration without resolving the issue', async () => {
      const files = tempFiles(registry(), idleExport());
      const declarationPath = path.join(path.dirname(files.outcomePath), 'active-experiments.json');
      fs.writeFileSync(declarationPath, JSON.stringify({ schemaVersion: 2, experiments: [] }));
      let resolved = 0;
      const result = await runL7({
        now: NOW,
        candidatesPath: files.candidatesPath,
        outcomePath: files.outcomePath,
        activeExperimentsPath: declarationPath,
        reportDir: files.reportDir,
        issue: true,
        createIssueImpl: async () => ({ persisted: true }),
        resolveIssueImpl: async () => { resolved += 1; return null; },
        logger: { log() {} },
      });
      expect(result.verdict).toMatchObject({ ok: false, quality: 'unmeasurable' });
      expect(resolved).toBe(0);
    });

    it('still fails on candidate defects while idle', () => {
      const verdict = validateExperimentAllocator({
        registry: registry({ candidates: [candidate({ sources: [] })] }),
        outcomes: idleExport(),
      }, { now: NOW, loopRegistry: FLEET_LOOP_REGISTRY });
      expect(verdict.ok).toBe(false);
      expect(verdict.issues.join(' ')).toContain('sources must be');
    });

    it('does not accept a stale, unsourced or participating idle declaration', () => {
      const check = (overrides: Record<string, unknown>) => validateExperimentAllocator({
        registry: registry(),
        outcomes: idleExport(overrides),
      }, { now: NOW, loopRegistry: FLEET_LOOP_REGISTRY });
      expect(check({ generatedAt: '2026-09-01T00:00:00.000Z' })).toMatchObject({ ok: false, quality: 'stale' });
      expect(check({ evidence: null })).toMatchObject({ ok: false, quality: 'partial' });
      expect(check({ independent: false })).toMatchObject({ ok: false, quality: 'partial' });
      const participating = check({ assignments: 12 });
      expect(participating.ok).toBe(false);
      expect(participating.issues.join(' ')).toContain('activeExperiments is 0 but outcomes.assignments reports 12');
    });

    it('keeps a registered experiment that measures zero as a blind ledger with an issue', async () => {
      const files = tempFiles(registry(), outcomes({
        activeExperiments: 1,
        eligibleCohort: 0,
        assignments: 0,
        exposures: 0,
        primaryOutcomes: 0,
        persistentAssignments: 0,
      }));
      let issues = 0;
      const result = await runL7({
        now: NOW,
        candidatesPath: files.candidatesPath,
        outcomePath: files.outcomePath,
        reportDir: files.reportDir,
        issue: true,
        createIssueImpl: async () => { issues += 1; return { persisted: true }; },
        logger: { log() {} },
      });
      expect(result.verdict).toMatchObject({ ok: false, quality: 'zero' });
      expect(result.issued).toBe(true);
      expect(issues).toBe(1);
      expect(result.outcome.safeToAct).toBe(false);
      expect(result.allocationPlan.boundedCanary.enabled).toBe(false);
    });
  });
});
