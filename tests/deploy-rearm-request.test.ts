import { describe, expect, it } from 'vitest';
import {
  DEPLOY_REARM_REQUEST_CONTEXT,
  resolveDeployRearmRequest,
  shouldEnqueueDeployRearmRequest,
} from '../scripts/ci/deploy-rearm-request.mjs';

const SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const REQUESTED_AT = '2026-10-22T10:00:00.000Z';

describe('durable deploy re-arm request', () => {
  it('admits one pending request for the current SHA', () => {
    expect(resolveDeployRearmRequest({
      headSha: SHA,
      statuses: [{ context: DEPLOY_REARM_REQUEST_CONTEXT, state: 'pending', created_at: REQUESTED_AT }],
      runs: [{ id: 7, headSha: SHA, createdAt: '2026-10-22T09:59:00.000Z' }],
    })).toMatchObject({ state: 'pending' });
  });

  it('marks the request fulfilled once a run for that SHA starts after it', () => {
    expect(resolveDeployRearmRequest({
      headSha: SHA,
      statuses: [{ context: DEPLOY_REARM_REQUEST_CONTEXT, state: 'pending', created_at: REQUESTED_AT }],
      runs: [{ id: 8, headSha: SHA, createdAt: '2026-10-22T10:00:01.000Z' }],
    })).toMatchObject({ state: 'fulfilled' });
  });

  it('queues a new recovery after deploy A fulfills source run A and source run B fails on the same SHA', () => {
    const requestA = {
      id: 7001,
      context: DEPLOY_REARM_REQUEST_CONTEXT,
      state: 'pending',
      created_at: REQUESTED_AT,
      description: 'reason=jobs-fast-history-cap-recovery source-run=101 source-run-attempt=1',
    };
    const pendingA = resolveDeployRearmRequest({
      headSha: SHA,
      statuses: [requestA],
      runs: [],
    });
    expect(pendingA.state).toBe('pending');
    expect(shouldEnqueueDeployRearmRequest(pendingA, '101', '1')).toBe(false);
    expect(shouldEnqueueDeployRearmRequest(pendingA, '202', '1')).toBe(false);

    const afterDeployA = resolveDeployRearmRequest({
      headSha: SHA,
      statuses: [requestA],
      runs: [{ id: 9001, headSha: SHA, createdAt: '2026-10-22T10:00:01.000Z' }],
    });
    expect(afterDeployA.state).toBe('fulfilled');
    expect(shouldEnqueueDeployRearmRequest(afterDeployA, '101', '1')).toBe(false);
    expect(shouldEnqueueDeployRearmRequest(afterDeployA, '202', '1')).toBe(true);
  });

  it('treats a GitHub rerun attempt as a new event but keeps the same attempt idempotent', () => {
    const fulfilled = resolveDeployRearmRequest({
      headSha: SHA,
      statuses: [{
        id: 7002,
        context: DEPLOY_REARM_REQUEST_CONTEXT,
        state: 'pending',
        created_at: REQUESTED_AT,
        description: 'reason=jobs-fast-history-cap-recovery source-run=101 source-run-attempt=1',
      }],
      runs: [{ id: 9002, headSha: SHA, createdAt: '2026-10-22T10:00:01.000Z' }],
    });

    expect(shouldEnqueueDeployRearmRequest(fulfilled, '101', '1')).toBe(false);
    expect(shouldEnqueueDeployRearmRequest(fulfilled, '101', '2')).toBe(true);
  });

  it('allows a new identified caller after a legacy fulfilled status without source-run metadata', () => {
    const legacyRequest = {
      id: 7003,
      context: DEPLOY_REARM_REQUEST_CONTEXT,
      state: 'pending',
      created_at: REQUESTED_AT,
      description: 'reason=legacy-recovery',
    };
    const pendingLegacy = resolveDeployRearmRequest({ headSha: SHA, statuses: [legacyRequest], runs: [] });
    expect(shouldEnqueueDeployRearmRequest(pendingLegacy, '202', '1')).toBe(false);

    const fulfilledLegacy = resolveDeployRearmRequest({
      headSha: SHA,
      statuses: [legacyRequest],
      runs: [{ id: 9003, headSha: SHA, createdAt: '2026-10-22T10:00:01.000Z' }],
    });
    expect(fulfilledLegacy.state).toBe('fulfilled');
    expect(shouldEnqueueDeployRearmRequest(fulfilledLegacy, '202', '1')).toBe(true);
    expect(shouldEnqueueDeployRearmRequest(fulfilledLegacy, '', '1')).toBe(false);
  });

  it('orders equal-time requests by status ID and does not let a tied earlier deploy fulfill the latest request', () => {
    const earlier = {
      id: 7004,
      context: DEPLOY_REARM_REQUEST_CONTEXT,
      state: 'pending',
      created_at: REQUESTED_AT,
      description: 'reason=jobs-fast-history-cap-recovery source-run=101 source-run-attempt=1',
    };
    const latest = {
      id: 7005,
      context: DEPLOY_REARM_REQUEST_CONTEXT,
      state: 'pending',
      created_at: REQUESTED_AT,
      description: 'reason=jobs-fast-history-cap-recovery source-run=202 source-run-attempt=1',
    };
    const tied = resolveDeployRearmRequest({
      headSha: SHA,
      statuses: [latest, earlier],
      runs: [{ id: 9004, headSha: SHA, createdAt: REQUESTED_AT }],
    });

    expect(tied).toMatchObject({ state: 'pending', request: { id: 7005 } });
    expect(shouldEnqueueDeployRearmRequest(tied, '202', '1')).toBe(false);
    expect(shouldEnqueueDeployRearmRequest(tied, '303', '1')).toBe(false);
  });

  it('fails closed when equal-time status requests have no unique status IDs', () => {
    expect(resolveDeployRearmRequest({
      headSha: SHA,
      statuses: [
        { context: DEPLOY_REARM_REQUEST_CONTEXT, state: 'pending', created_at: REQUESTED_AT },
        { context: DEPLOY_REARM_REQUEST_CONTEXT, state: 'pending', created_at: REQUESTED_AT },
      ],
      runs: [],
    })).toMatchObject({ state: 'invalid' });
  });

  it('ignores unrelated statuses and fails closed for a malformed request', () => {
    expect(resolveDeployRearmRequest({
      headSha: SHA,
      statuses: [{ context: 'other/status', state: 'pending', created_at: REQUESTED_AT }],
      runs: [],
    })).toMatchObject({ state: 'none' });
    expect(resolveDeployRearmRequest({
      headSha: SHA,
      statuses: [{ context: DEPLOY_REARM_REQUEST_CONTEXT, state: 'pending' }],
      runs: [],
    })).toMatchObject({ state: 'invalid' });
  });
});
