import { describe, expect, it } from 'vitest';
import {
  L7_RECOVERY_ARTIFACT_PREFIX,
  L7_RECOVERY_WORKFLOW_NAME,
  buildRunListArgs,
  decideFailureIssueClose,
  validateL7RecoveryProof,
} from '../scripts/ci/close-recovered-failure-issues.mjs';

const SHA = 'a'.repeat(40);
const ISSUE = {
  title: `CI Failure: ${L7_RECOVERY_WORKFLOW_NAME}`,
  workflow: L7_RECOVERY_WORKFLOW_NAME,
  createdAt: '2026-12-18T10:00:00.000Z',
  labels: [],
};
const RUN = {
  databaseId: 12345,
  conclusion: 'success',
  createdAt: '2026-12-18T11:00:00.000Z',
  headSha: SHA,
  repository: 'owner/repo',
};

function proof({ status = 'observed', operationalState, overrides = {} }: {
  status?: 'observed' | 'zero';
  operationalState?: string;
  overrides?: Record<string, unknown>;
} = {}) {
  const outcome = {
    status,
    independent: true,
    numerator: status === 'zero' ? 0 : 8,
    denominator: 20,
    requiredFieldsPresent: ['generatedAt', 'numerator', 'denominator'],
    missingFields: [],
    observedAt: '2026-12-18T11:00:00.000Z',
  };
  const evidence = {
    schemaVersion: 1,
    loopId: 'L7',
    run: {
      runId: String(RUN.databaseId),
      sha: SHA,
      workflow: L7_RECOVERY_WORKFLOW_NAME,
      repository: RUN.repository,
    },
    healthOk: true,
    operationallyHealthy: true,
    evidenceComplete: true,
    policyCompliant: true,
    outcomePolicyCompliant: true,
    lifecycleCompliant: true,
    outcomeProvenance: { ok: true, measuredClaim: true },
    outcome,
    operationalState,
    ...overrides,
  };
  return {
    runId: RUN.databaseId,
    sha: SHA,
    artifactName: `${L7_RECOVERY_ARTIFACT_PREFIX}${RUN.databaseId}`,
    evidence,
  };
}

describe('L7 failure recovery requires run-bound measured outcome evidence', () => {
  it('requests the head SHA with workflow history so artifact identity can be checked', () => {
    expect(buildRunListArgs(L7_RECOVERY_WORKFLOW_NAME)).toContain(
      'databaseId,conclusion,status,createdAt,headBranch,headSha,event',
    );
  });

  it('keeps the issue open when an operationally healthy idle run has no measured outcome', () => {
    const idleProof = proof({
      operationalState: 'idle',
      overrides: {
        healthOk: false,
        outcome: {
          status: 'partial',
          independent: false,
          numerator: null,
          denominator: null,
          requiredFieldsPresent: ['generatedAt'],
          missingFields: ['numerator', 'denominator'],
          observedAt: '2026-12-18T11:00:00.000Z',
        },
        outcomeProvenance: { ok: true, measuredClaim: false },
      },
    });

    expect(validateL7RecoveryProof({ issue: ISSUE, run: RUN, proof: idleProof }))
      .toMatchObject({ ok: false, reason: 'l7-recovery-idle-unmeasured' });
    expect(decideFailureIssueClose({ issue: ISSUE, run: RUN, l7RecoveryProof: idleProof }))
      .toMatchObject({ action: 'keep', reason: 'l7-recovery-idle-unmeasured' });
  });

  it('fails closed when the exact run artifact or SHA does not match', () => {
    const matching = proof();
    expect(validateL7RecoveryProof({
      issue: ISSUE,
      run: RUN,
      proof: { ...matching, runId: RUN.databaseId + 1 },
    })).toMatchObject({ ok: false, reason: 'l7-recovery-proof-run-mismatch' });
    expect(validateL7RecoveryProof({
      issue: ISSUE,
      run: RUN,
      proof: { ...matching, sha: 'b'.repeat(40) },
    })).toMatchObject({ ok: false, reason: 'l7-recovery-proof-sha-mismatch' });
    expect(validateL7RecoveryProof({
      issue: ISSUE,
      run: RUN,
      proof: {
        ...matching,
        evidence: { ...matching.evidence, run: { ...matching.evidence.run, runId: '12346' } },
      },
    })).toMatchObject({ ok: false, reason: 'l7-recovery-proof-run-mismatch' });
    expect(validateL7RecoveryProof({
      issue: ISSUE,
      run: RUN,
      proof: {
        ...matching,
        evidence: { ...matching.evidence, run: { ...matching.evidence.run, sha: 'b'.repeat(40) } },
      },
    })).toMatchObject({ ok: false, reason: 'l7-recovery-proof-run-mismatch' });
  });

  it('keeps missing, partial, or provenance-invalid outcomes open', () => {
    expect(decideFailureIssueClose({ issue: ISSUE, run: RUN }))
      .toMatchObject({ action: 'keep', reason: 'l7-recovery-proof-missing' });
    expect(validateL7RecoveryProof({
      issue: ISSUE,
      run: RUN,
      proof: proof({ overrides: { healthOk: false } }),
    })).toMatchObject({ ok: false, reason: 'l7-recovery-outcome-unmeasured' });
    expect(validateL7RecoveryProof({
      issue: ISSUE,
      run: RUN,
      proof: proof({ overrides: { outcomeProvenance: { ok: false, measuredClaim: true } } }),
    })).toMatchObject({ ok: false, reason: 'l7-recovery-provenance-invalid' });
  });

  it('closes only for complete independently measured observed or zero outcomes', () => {
    for (const status of ['observed', 'zero'] as const) {
      const valid = proof({ status });
      expect(validateL7RecoveryProof({ issue: ISSUE, run: RUN, proof: valid }))
        .toMatchObject({ ok: true, reason: 'l7-recovery-measured-outcome' });
      expect(decideFailureIssueClose({ issue: ISSUE, run: RUN, l7RecoveryProof: valid }))
        .toMatchObject({ action: 'close' });
    }
  });

  it('preserves the generic one-green recovery rule for other workflow issues', () => {
    expect(decideFailureIssueClose({
      issue: {
        title: 'CI Failure: tests',
        workflow: 'tests',
        createdAt: ISSUE.createdAt,
        labels: [],
      },
      run: RUN,
    })).toMatchObject({ action: 'close', reason: expect.stringContaining('recovered by one successful run') });
  });
});
