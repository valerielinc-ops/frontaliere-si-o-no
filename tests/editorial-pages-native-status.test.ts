import { describe, expect, it, vi } from 'vitest';
import { observeEditorialPagesNativeStatus } from '../scripts/lib/editorial-pages-native-status.mjs';

const deploymentId = 'opaque-Pages_ID';
const identity = {
  repositoryId: '1155425496', sourceRunId: '100', sourceRunAttempt: '2',
  sourceSha: 'a'.repeat(40), publisherRunId: '101', publisherRunAttempt: '3',
  publisherSha: 'b'.repeat(40), artifactId: '400', artifactDigest: 'c'.repeat(64),
  buildId: String(Date.now()),
};
const bound = { status: 'held-bound', deploymentId };
const held = { status: 'held' };

function fixture() {
  const db = Object.freeze({});
  const token = 'synthetic-pages-read-token';
  const readEditorialPagesSubmission = vi.fn(async (
    _identity: Readonly<{ repositoryId: string }>,
    _options: { db: object; signal: AbortSignal },
  ): Promise<{ status: string; deploymentId?: string }> => bound);
  const fetchStatus = vi.fn(async () => Response.json({ status: 'succeed' }));
  return { db, token, readEditorialPagesSubmission, fetchStatus };
}

describe('known native Pages readback', () => {
  it('observes success only for the exact ID from both journal reads', async () => {
    const options = fixture();
    const result = await observeEditorialPagesNativeStatus(identity, options);
    expect(result).toEqual({ status: 'observed-succeeded', deploymentId });
    expect(options.fetchStatus).toHaveBeenCalledExactlyOnceWith(
      'https://api.github.com/repos/valerielinc-ops/frontaliere-si-o-no/pages/deployments/opaque-Pages_ID',
      {
        method: 'GET', cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal),
        headers: {
          Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + options.token,
          'X-GitHub-Api-Version': '2022-11-28',
        },
      },
    );
    const calls = options.readEditorialPagesSubmission.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0]).toEqual(identity);
    expect(Object.isFrozen(calls[0][0])).toBe(true);
    expect(calls[0][1]).toEqual({ db: options.db, signal: expect.any(AbortSignal) });
    expect(calls[1][0]).toBe(calls[0][0]);
  });

  it('does no provider read for foreign, lost or unbound intent', async () => {
    const options = fixture();
    expect(await observeEditorialPagesNativeStatus({ ...identity, repositoryId: '7' }, options)).toEqual(held);
    expect(options.readEditorialPagesSubmission).not.toHaveBeenCalled();
    options.readEditorialPagesSubmission.mockRejectedValueOnce(Error('No matching unresolved Pages intent'));
    expect(await observeEditorialPagesNativeStatus(identity, options)).toEqual(held);
    options.readEditorialPagesSubmission.mockResolvedValueOnce({ status: 'held-unbound' });
    expect(await observeEditorialPagesNativeStatus(identity, options)).toEqual(held);
    expect(options.fetchStatus).not.toHaveBeenCalled();
  });

  it.each(['../different', 'opaque-Pages_ID\n', 'opaque%2fPages_ID', ''])('rejects route injection %j', async id => {
    const options = fixture();
    options.readEditorialPagesSubmission.mockResolvedValueOnce({ ...bound, deploymentId: id });
    expect(await observeEditorialPagesNativeStatus(identity, options)).toEqual(held);
    expect(options.fetchStatus).not.toHaveBeenCalled();
  });

  it.each([
    ['', 200], ['deployment_lost', 200], ['deployment_failed', 200], ['syncing_files', 200],
    ['SUCCEED', 200], ['succeed', 404], ['succeed', 302], ['succeed', 503],
  ])('keeps provider status %j (HTTP %i) held', async (status, http) => {
    const options = fixture();
    options.fetchStatus.mockResolvedValueOnce(Response.json({ status }, { status: http }));
    expect(await observeEditorialPagesNativeStatus(identity, options)).toEqual(held);
    expect(options.readEditorialPagesSubmission).toHaveBeenCalledTimes(1);
  });

  it('holds on a failed read and on conflicting JSON or an oversized stream', async () => {
    const options = fixture();
    options.fetchStatus.mockRejectedValueOnce(Error('unavailable'));
    expect(await observeEditorialPagesNativeStatus(identity, options)).toEqual(held);
    options.fetchStatus.mockResolvedValueOnce(new Response('{"status":"syncing_files","status":"succeed"}', {
      headers: { 'content-type': 'application/json' },
    }));
    expect(await observeEditorialPagesNativeStatus(identity, options)).toEqual(held);

    let pushes = 0;
    const cancel = vi.fn();
    options.fetchStatus.mockResolvedValueOnce(new Response(new ReadableStream({
      pull(controller) {
        pushes++;
        controller.enqueue(new Uint8Array(2048).fill(32));
      },
      cancel,
    }), { headers: { 'content-type': 'application/json' } }));
    expect(await observeEditorialPagesNativeStatus(identity, options)).toEqual(held);
    expect(cancel).toHaveBeenCalledOnce();
    expect(pushes).toBeLessThanOrEqual(4);
  });

  it('holds if the journal loses or changes the ID after a successful native read', async () => {
    const options = fixture();
    options.readEditorialPagesSubmission.mockResolvedValueOnce(bound)
      .mockResolvedValueOnce({ ...bound, deploymentId: 'different' });
    expect(await observeEditorialPagesNativeStatus(identity, options)).toEqual(held);
    options.readEditorialPagesSubmission.mockResolvedValueOnce(bound)
      .mockRejectedValueOnce(Error('No matching unresolved Pages intent'));
    expect(await observeEditorialPagesNativeStatus(identity, options)).toEqual(held);
  });

  it('bounds the entire observation, including a nonresponsive second journal read', async () => {
    const options = fixture();
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
    options.readEditorialPagesSubmission.mockResolvedValueOnce(bound)
      .mockImplementationOnce(async () => {
        deadline.abort();
        return new Promise(() => {});
      });
    try {
      expect(await observeEditorialPagesNativeStatus(identity, options)).toEqual(held);
      expect(timeout).toHaveBeenCalledExactlyOnceWith(5_000);
      expect(options.fetchStatus).toHaveBeenCalledOnce();
    } finally {
      timeout.mockRestore();
    }
  });

  it('cancels a stalled response body when the guard aborts', async () => {
    const options = fixture();
    const guard = new AbortController();
    const cancel = vi.fn();
    let bodyStarted!: () => void;
    const started = new Promise<void>(resolve => { bodyStarted = resolve; });
    options.fetchStatus.mockResolvedValueOnce(new Response(new ReadableStream({
      pull() {
        bodyStarted();
        return new Promise(() => {});
      },
      cancel,
    }, { highWaterMark: 0 }), { headers: { 'content-type': 'application/json' } }));
    const observation = observeEditorialPagesNativeStatus(identity, { ...options, signal: guard.signal });
    await started;
    guard.abort();
    expect(await observation).toEqual(held);
    expect(cancel).toHaveBeenCalledOnce();
    expect(options.readEditorialPagesSubmission).toHaveBeenCalledTimes(1);
  });

  it('returns held on a changed guard even if the transport is still blocked', async () => {
    const options = fixture();
    const guard = new AbortController();
    let observationStarted!: () => void;
    let finish!: (response: Response) => void;
    const started = new Promise<void>(resolve => { observationStarted = resolve; });
    options.fetchStatus.mockImplementationOnce(() => {
      observationStarted();
      return new Promise(resolve => { finish = resolve; });
    });
    const observation = observeEditorialPagesNativeStatus(identity, { ...options, signal: guard.signal });
    await started;
    guard.abort();
    expect(await observation).toEqual(held);
    finish(Response.json({ status: 'succeed' }));
    await new Promise(resolve => setImmediate(resolve));
    expect(options.readEditorialPagesSubmission).toHaveBeenCalledTimes(1);
  });
});
