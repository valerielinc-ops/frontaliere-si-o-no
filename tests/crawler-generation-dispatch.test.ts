import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CRAWLER_GENERATION_REF_RETENTION_MS,
  DIRECT_RUN_HYDRATION_BACKOFF_MS,
  DIRECT_RUN_HYDRATION_TIMEOUT_MS,
  GITHUB_API_VERSION,
  LEGACY_DISPATCH_POST_ATTEMPTS,
  LEGACY_DISPATCH_RETRY_DELAY_MS,
  MAX_CRAWLER_GENERATION_REAPER_CANDIDATES,
  PREFLIGHT_ALIGNMENT_BACKOFF_MS,
  RATE_LIMIT_MAX_WAIT_SECONDS,
  RATE_LIMIT_MIN_REMAINING,
  RATE_LIMIT_RESET_MARGIN_MS,
  cleanupCrawlerGenerationDispatchRef,
  createGitHubActionsRequester,
  createRateLimitWaiter,
  rateLimitRetryAtMs,
  resolveRateLimitMaxWaitMs,
  resolveRateLimitMinRemaining,
  waitForRateLimitBudget,
  dispatchWorkflowOnce,
  ensureCrawlerGenerationDispatchRef,
  DISPATCH_REF_CONFLICT_BACKOFF_MS,
  evaluateCrawlerGenerationPreflight,
  reapStaleCrawlerGenerationDispatchRefs,
  runPreflight,
  formatPreflightStepOutputs,
  runCrawlerGenerationDispatchCli,
  runCrawlerGenerationDispatchWave,
} from '../scripts/crawler-generation-dispatch.mjs';
import {
  GROUP_IDS,
  createCrawlerGenerationSentinel,
  crawlerGenerationSentinelWorkflowIdentity,
  crawlerGenerationWorkflowIdentity,
  isCrawlerGenerationToken,
  validateCrawlerGenerationWorkflowRun,
} from '../scripts/lib/crawler-generation-contract.mjs';

const repository = 'consolatoliechtenstein-art/frontaliere-articles';
const generationToken = '9001-2';
const siteCodeCommit = 'a'.repeat(40);
const corpusCodeCommit = 'b'.repeat(40);
const dispatchRef = `crawler-generation-shadow-${generationToken}`;
const tempRoots: string[] = [];

function boundRun(group = '01', id = 7001, corpusCommit: string | null = null) {
  const binding = crawlerGenerationWorkflowIdentity(group, generationToken, String(id), corpusCommit);
  return {
    id,
    repository: { full_name: repository },
    name: binding.workflowName,
    display_title: binding.runName,
    path: `.github/workflows/${binding.workflowFile}`,
    event: 'workflow_dispatch',
    head_branch: corpusCommit === null ? 'main' : dispatchRef,
    head_sha: corpusCommit ?? corpusCodeCommit,
    run_attempt: 1,
    status: 'queued',
    conclusion: null,
  };
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

describe('crawler generation dispatch protocol', () => {
  it('uses REST 2026-03-10, the exact dispatch body, one POST and direct-ID GET binding', async () => {
    const requests: any[] = [];
    const request = vi.fn(async (input: any) => {
      requests.push(input);
      if (input.method === 'POST') return {
        status: 200,
        body: {
          workflow_run_id: 7001,
          run_url: 'https://api.github.com/repos/consolatoliechtenstein-art/frontaliere-articles/actions/runs/7001',
          html_url: 'https://github.com/consolatoliechtenstein-art/frontaliere-articles/actions/runs/7001',
        },
      };
      return { status: 200, body: boundRun('01', 7001, corpusCodeCommit) };
    });

    const result = await dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      corpusCodeCommit,
      inputs: { skip_ai_translation: '1', generation_token: generationToken },
      request,
    });

    expect(result).toEqual({ status: 'direct', runId: '7001' });
    expect(requests.filter(({ method }) => method === 'POST')).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      apiVersion: GITHUB_API_VERSION,
      body: {
        ref: dispatchRef,
        inputs: { skip_ai_translation: '1', generation_token: generationToken },
      },
    });
    expect(JSON.stringify(requests[0].body)).not.toContain('return_run_details');
    expect(requests[1]).toMatchObject({
      method: 'GET',
      path: '/repos/consolatoliechtenstein-art/frontaliere-articles/actions/runs/7001',
    });
  });

  it('accepts the dynamic name/display_title shape returned by the three incident runs after completion', () => {
    const token = '33454436082-1';
    const fixtures = [
      {
        binding: crawlerGenerationWorkflowIdentity('01', token, '33454460732'),
        run: {
          id: 33454460732,
          name: 'crawler-generation-33454436082-1-group-01',
          display_title: 'crawler-generation-33454436082-1-group-01',
          path: '.github/workflows/crawler-group-01.yml',
          event: 'workflow_dispatch', head_branch: 'main',
          head_sha: '079cc61cf369366083ccdb56255c4b86f0d099ce',
          run_attempt: 1, status: 'completed', conclusion: 'success',
          repository: { full_name: repository },
        },
      },
      {
        binding: crawlerGenerationWorkflowIdentity('23', token, '33455982350'),
        run: {
          id: 33455982350,
          name: 'crawler-generation-33454436082-1-group-23',
          display_title: 'crawler-generation-33454436082-1-group-23',
          path: '.github/workflows/crawler-group-23.yml',
          event: 'workflow_dispatch', head_branch: 'main',
          head_sha: 'e5b77d5a46812ca57b35abdf269900c35e71cc53',
          run_attempt: 1, status: 'completed', conclusion: 'success',
          repository: { full_name: repository },
        },
      },
      {
        binding: crawlerGenerationSentinelWorkflowIdentity(token, '33455984398'),
        run: {
          id: 33455984398,
          name: 'crawler-generation-sentinel-33454436082-1',
          display_title: 'crawler-generation-sentinel-33454436082-1',
          path: '.github/workflows/crawler-generation-observer-shadow.yml',
          event: 'workflow_dispatch', head_branch: 'main',
          head_sha: 'e5b77d5a46812ca57b35abdf269900c35e71cc53',
          run_attempt: 1, status: 'completed', conclusion: 'failure',
          repository: { full_name: repository },
        },
      },
    ];
    for (const { binding, run } of fixtures) {
      expect(validateCrawlerGenerationWorkflowRun(run, binding)).toMatchObject({ valid: true, errors: [] });
    }
  });

  it('derives the dispatch ref from the validated generationToken field, not a runName regex', () => {
    const binding = {
      ...crawlerGenerationWorkflowIdentity('01', generationToken, '7001', corpusCodeCommit),
      runName: 'renamed-run-name-format-that-no-regex-would-parse',
    };
    const run = {
      id: 7001,
      repository: { full_name: repository },
      name: binding.workflowName,
      display_title: binding.runName,
      path: `.github/workflows/${binding.workflowFile}`,
      event: 'workflow_dispatch',
      head_branch: dispatchRef,
      head_sha: corpusCodeCommit,
      run_attempt: 1,
      status: 'queued',
      conclusion: null,
    };
    const result = validateCrawlerGenerationWorkflowRun(run, binding);
    expect(result.errors).not.toContain('head_branch_mismatch');
    expect(result.errors).not.toContain('workflow_path_mismatch');
  });

  it('keeps token validation equivalent to the legacy canonical grammar', () => {
    const legacyToken = /^[1-9][0-9]*-[1-9][0-9]*$/;
    for (const token of ['1-1', '9001-2', '999999999999-42', '0-1', '01-1', '1-0', '1-01', '1', '1-1-extra', '']) {
      expect(isCrawlerGenerationToken(token)).toBe(legacyToken.test(token));
    }
  });

  it('accepts only the canonical run-name fallback for a legacy binding without generationToken', () => {
    const modern = crawlerGenerationWorkflowIdentity('01', generationToken, '7001', corpusCodeCommit);
    const { generationToken: _generationToken, ...legacy } = modern;
    const run = boundRun('01', 7001, corpusCodeCommit);
    expect(validateCrawlerGenerationWorkflowRun(run, legacy)).toMatchObject({ valid: true, errors: [] });

    const renamed = { ...legacy, runName: 'renamed-legacy-binding' };
    expect(validateCrawlerGenerationWorkflowRun({ ...run, display_title: renamed.runName }, renamed)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining(['head_branch_mismatch', 'workflow_path_mismatch']),
    });
  });

  it('fails closed when an explicit generationToken is invalid', () => {
    const binding = { ...crawlerGenerationWorkflowIdentity('01', generationToken, '7001', corpusCodeCommit), generationToken: null };
    const result = validateCrawlerGenerationWorkflowRun(boundRun('01', 7001, corpusCodeCommit), binding);
    expect(result).toMatchObject({
      valid: false,
      errors: expect.arrayContaining(['head_branch_mismatch', 'workflow_path_mismatch']),
    });
  });

  it('rejects translate or a group/workflow mismatch before any POST', async () => {
    const request = vi.fn();
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'translate-pending.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1' },
      request,
    })).rejects.toThrow(/outside the crawler generation dispatch domain/i);
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-02.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1' },
      request,
    })).rejects.toThrow(/outside the crawler generation dispatch domain/i);
    expect(request).not.toHaveBeenCalled();
  });

  const invalidDispatchResponses: Array<[Record<string, unknown>, string]> = [
    [{ workflow_run_id: 7001 }, 'missing URLs'],
    [{
      workflow_run_id: 7001,
      run_url: 'https://api.github.com/repos/consolatoliechtenstein-art/frontaliere-articles/actions/runs/9999',
      html_url: 'https://github.com/consolatoliechtenstein-art/frontaliere-articles/actions/runs/7001',
    }, 'incoherent ID'],
    [{
      workflow_run_id: 7001,
      run_url: 'https://api.github.com/repos/wrong/repository/actions/runs/7001',
      html_url: 'https://github.com/wrong/repository/actions/runs/7001',
    }, 'incoherent repository'],
    [{
      workflow_run_id: 7001,
      run_url: 'https://api.github.com.attacker.invalid/repos/consolatoliechtenstein-art/frontaliere-articles/actions/runs/7001',
      html_url: 'https://github.com.attacker.invalid/consolatoliechtenstein-art/frontaliere-articles/actions/runs/7001',
    }, 'untrusted hosts'],
  ];

  it.each(invalidDispatchResponses)('rejects a malformed 200 response (%s)', async (body) => {
    const request = vi.fn(async () => ({ status: 200, body }));
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1', generation_token: generationToken },
      request,
    })).resolves.toEqual({ status: 'invalid_200_response', runId: null });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('sends the pinned API version as a real HTTP header', async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => (
      new Response(null, { status: 204 })
    ));
    const request = createGitHubActionsRequester({
      apiUrl: 'https://api.github.test',
      token: 'test-token',
      fetchImpl,
    });
    await request({ method: 'POST', path: '/dispatch', body: { ref: 'main', inputs: {} } });
    const firstCall = fetchImpl.mock.calls.at(0);
    if (!firstCall) throw new Error('fetch was not called');
    const [, requestInit] = firstCall;
    expect(requestInit?.headers).toMatchObject({
      'x-github-api-version': '2026-03-10',
    });
    expect(requestInit?.body).toBe(JSON.stringify({ ref: 'main', inputs: {} }));
  });

  it('exposes Retry-After metadata for preflight read retries', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, {
      status: 429,
      headers: { 'retry-after': '3' },
    }));
    const request = createGitHubActionsRequester({
      apiUrl: 'https://api.github.test', token: 'test-token', fetchImpl,
    });

    await expect(request({ method: 'GET', path: '/rate-limited' })).resolves.toMatchObject({
      status: 429, retryAfter: '3',
    });
  });

  // Run 46128375214: from group 10 the POSTs created their runs while the reads
  // with the same PAT were refused for quota, so 16 launched groups were
  // reported as failed and the wave was rejected.
  const quotaRefusal = () => new Response(
    JSON.stringify({ message: 'API rate limit exceeded for user ID 1.' }),
    { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1795858000' } },
  );
  const acceptedPost = () => new Response(JSON.stringify({
    workflow_run_id: 7001,
    run_url: `https://api.github.com/repos/${repository}/actions/runs/7001`,
    html_url: `https://github.com/${repository}/actions/runs/7001`,
  }), { status: 200 });
  const bearer = (init?: RequestInit) => (init?.headers as Record<string, string>).authorization;

  it.each([
    ['confirms the accepted run through the read fallback', 'read-token', corpusCodeCommit,
      { status: 'direct', runId: '7001' }],
    ['keeps the run unconfirmed without a read fallback', null, corpusCodeCommit,
      { status: 'missing', runId: null }],
    ['validates the fallback answer like the primary one', 'read-token', 'c'.repeat(40),
      { status: 'binding_mismatch', runId: null }],
  ])('when the dispatch PAT reads are refused for quota, %s', async (_label, readFallbackToken, headSha, expected) => {
    const writes: string[] = [];
    const refusals: any[] = [];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        writes.push(bearer(init));
        return acceptedPost();
      }
      if (bearer(init) !== 'Bearer read-token') return quotaRefusal();
      return new Response(
        JSON.stringify({ ...boundRun('01', 7001, corpusCodeCommit), head_sha: headSha }),
        { status: 200 },
      );
    });
    const request = createGitHubActionsRequester({
      apiUrl: 'https://api.github.test', token: 'pat', readFallbackToken, fetchImpl,
      onRateLimitRefusal: (refusal) => refusals.push(refusal),
    });

    await expect(dispatchWorkflowOnce({
      repository, workflowFile: 'crawler-group-01.yml', group: '01', generationToken, corpusCodeCommit,
      inputs: { generation_token: generationToken }, request, sleep: async () => {},
    })).resolves.toEqual(expected);
    expect(writes).toEqual(['Bearer pat']);
    expect(refusals[0]).toMatchObject({
      method: 'GET', status: 403, remaining: '0', fallbackStatus: readFallbackToken ? 200 : null,
    });
  });

  it.each([
    ['a refused write', 'POST', quotaRefusal],
    ['a permission 403 on a read', 'GET', () => new Response(
      JSON.stringify({ message: 'Resource not accessible by personal access token' }),
      { status: 403, headers: { 'x-ratelimit-remaining': '4000' } },
    )],
  ])('never sends %s to the read fallback token', async (_label, method, answer) => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => answer());
    const request = createGitHubActionsRequester({
      apiUrl: 'https://api.github.test', token: 'pat', readFallbackToken: 'read-token', fetchImpl,
    });

    await expect(request({ method, path: '/repos/x/y' })).resolves.toMatchObject({ status: 403 });
    expect(fetchImpl.mock.calls.map(([, init]) => bearer(init))).toEqual(['Bearer pat']);
  });

  it('pins one corpus ref so main advancing between dispatches cannot split workflow code', async () => {
    let nextRunId = 7100;
    let mainCommit = 'c'.repeat(40);
    const resolvedCommits = new Map<number, string>();
    const request = vi.fn(async (input: any) => {
      if (input.path.includes('/git/ref/heads/')) {
        return {
          status: 200,
          body: {
            ref: `refs/heads/${dispatchRef}`,
            object: { type: 'commit', sha: corpusCodeCommit },
          },
        };
      }
      if (input.method === 'POST') {
        expect(input.body.ref).toBe(dispatchRef);
        nextRunId += 1;
        resolvedCommits.set(nextRunId, input.body.ref === 'main' ? mainCommit : corpusCodeCommit);
        return {
          status: 200,
          body: {
            workflow_run_id: nextRunId,
            run_url: `https://api.github.com/repos/${repository}/actions/runs/${nextRunId}`,
            html_url: `https://github.com/${repository}/actions/runs/${nextRunId}`,
          },
        };
      }
      const group = nextRunId === 7101 ? '01' : '02';
      return { status: 200, body: boundRun(group, nextRunId, resolvedCommits.get(nextRunId) ?? null) };
    });

    await expect(ensureCrawlerGenerationDispatchRef({ request, generationToken, corpusCodeCommit }))
      .resolves.toBe(dispatchRef);
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      corpusCodeCommit,
      inputs: { skip_ai_translation: '1', generation_token: generationToken, site_code_commit: siteCodeCommit },
      request,
    })).resolves.toEqual({ status: 'direct', runId: '7101' });
    mainCommit = 'd'.repeat(40);
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-02.yml',
      group: '02',
      generationToken,
      corpusCodeCommit,
      inputs: { skip_ai_translation: '1', generation_token: generationToken, site_code_commit: siteCodeCommit },
      request,
    })).resolves.toEqual({ status: 'direct', runId: '7102' });
    expect(mainCommit).not.toBe(corpusCodeCommit);
    expect([...resolvedCommits.values()]).toEqual([corpusCodeCommit, corpusCodeCommit]);
    expect(request.mock.calls.flatMap(([input]) => input.method).filter((method) => method === 'PATCH')).toEqual([]);
  });

  it('creates a generation-scoped ref instead of sharing mutable code across concurrent waves', async () => {
    const token = '9002-1';
    const expectedRef = `crawler-generation-shadow-${token}`;
    const request = vi.fn(async (input: any) => {
      if (input.method === 'GET') return { status: 404, body: null };
      expect(input).toMatchObject({
        method: 'POST',
        path: `/repos/${repository}/git/refs`,
        body: { ref: `refs/heads/${expectedRef}`, sha: corpusCodeCommit },
      });
      return {
        status: 201,
        body: { ref: `refs/heads/${expectedRef}`, object: { type: 'commit', sha: corpusCodeCommit } },
      };
    });

    await expect(ensureCrawlerGenerationDispatchRef({
      request, generationToken: token, corpusCodeCommit,
    })).resolves.toBe(expectedRef);
    expect(request).toHaveBeenCalledTimes(2);
    expect(expectedRef).not.toBe(dispatchRef);
  });

  it('treats a concurrent same-SHA ref creation as idempotent after an exact reread', async () => {
    let reads = 0;
    const request = vi.fn(async (input: any) => {
      if (input.method === 'GET' && reads++ === 0) return { status: 404, body: null };
      if (input.method === 'POST') return { status: 422, body: { message: 'Reference already exists' } };
      return {
        status: 200,
        body: { ref: `refs/heads/${dispatchRef}`, object: { type: 'commit', sha: corpusCodeCommit } },
      };
    });
    await expect(ensureCrawlerGenerationDispatchRef({ request, generationToken, corpusCodeCommit }))
      .resolves.toBe(dispatchRef);
    expect(request.mock.calls.map(([input]) => input.method)).toEqual(['GET', 'POST', 'GET']);
  });

  it('hydrates the exact ref after multiple transient 404s without repeating the POST', async () => {
    let reads = 0;
    let posts = 0;
    const sleeps: number[] = [];
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        posts += 1;
        return { status: 422, body: { message: 'Reference already exists' } };
      }
      reads += 1;
      if (reads <= 4) return { status: 404, body: null };
      return {
        status: 200,
        body: { ref: `refs/heads/${dispatchRef}`, object: { type: 'commit', sha: corpusCodeCommit } },
      };
    });

    await expect(ensureCrawlerGenerationDispatchRef({
      request,
      generationToken,
      corpusCodeCommit,
      sleep: async (milliseconds) => { sleeps.push(milliseconds); },
    })).resolves.toBe(dispatchRef);
    expect(posts).toBe(1);
    expect(reads).toBe(5);
    expect(sleeps).toEqual(DISPATCH_REF_CONFLICT_BACKOFF_MS.slice(0, 3));
    expect(request.mock.calls.every(([input]) => !input.path.includes('/matching-refs/'))).toBe(true);
  });

  it('fails closed after the bounded exact-ref reread budget without repeating the POST', async () => {
    let posts = 0;
    const sleeps: number[] = [];
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        posts += 1;
        return { status: 422, body: { message: 'Reference already exists' } };
      }
      return { status: 404, body: null };
    });

    await expect(ensureCrawlerGenerationDispatchRef({
      request,
      generationToken,
      corpusCodeCommit,
      sleep: async (milliseconds) => { sleeps.push(milliseconds); },
    })).rejects.toThrow('crawler_generation_ref_pin_failed');
    expect(posts).toBe(1);
    expect(request.mock.calls.filter(([input]) => input.method === 'GET')).toHaveLength(
      DISPATCH_REF_CONFLICT_BACKOFF_MS.length + 2,
    );
    expect(sleeps).toEqual(DISPATCH_REF_CONFLICT_BACKOFF_MS);
  });

  it('treats a populated commit mismatch and a non-compatible 422 as terminal', async () => {
    const mismatchSleeps: number[] = [];
    const mismatch = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        return { status: 422, body: { message: 'Reference already exists' } };
      }
      if (mismatch.mock.calls.length === 1) return { status: 404, body: null };
      return {
        status: 200,
        body: { ref: `refs/heads/${dispatchRef}`, object: { type: 'commit', sha: '9'.repeat(40) } },
      };
    });
    await expect(ensureCrawlerGenerationDispatchRef({
      request: mismatch,
      generationToken,
      corpusCodeCommit,
      sleep: async (milliseconds) => { mismatchSleeps.push(milliseconds); },
    })).rejects.toThrow('crawler_generation_ref_pin_failed');
    expect(mismatch.mock.calls.map(([input]) => input.method)).toEqual(['GET', 'POST', 'GET']);
    expect(mismatchSleeps).toEqual([]);

    const generic422 = vi.fn(async (input: any) => (
      input.method === 'GET'
        ? { status: 404, body: null }
        : { status: 422, body: { message: 'Validation failed' } }
    ));
    await expect(ensureCrawlerGenerationDispatchRef({
      request: generic422,
      generationToken,
      corpusCodeCommit,
      sleep: async () => {},
    })).rejects.toThrow('crawler_generation_ref_pin_failed');
    expect(generic422.mock.calls.map(([input]) => input.method)).toEqual(['GET', 'POST']);
  });

  it('fails closed without mutating a generation ref that already binds another commit', async () => {
    const request = vi.fn(async () => ({
      status: 200,
      body: { ref: `refs/heads/${dispatchRef}`, object: { type: 'commit', sha: '9'.repeat(40) } },
    }));

    await expect(ensureCrawlerGenerationDispatchRef({ request, generationToken, corpusCodeCommit }))
      .rejects.toThrow('crawler_generation_ref_pin_failed');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0].method).toBe('GET');
  });

  it('cleans the current pin only after an exact compare and treats 404 as idempotent', async () => {
    const requests: any[] = [];
    const exact = vi.fn(async (input: any) => {
      requests.push(input);
      if (input.method === 'GET') return {
        status: 200,
        body: { ref: `refs/heads/${dispatchRef}`, object: { type: 'commit', sha: corpusCodeCommit } },
      };
      return { status: 204, body: null };
    });
    await expect(cleanupCrawlerGenerationDispatchRef({
      request: exact, generationToken, corpusCodeCommit,
    })).resolves.toEqual({ status: 'deleted', dispatchRef });
    expect(requests.map(({ method }) => method)).toEqual(['GET', 'DELETE']);

    const missing = vi.fn(async () => ({ status: 404, body: null }));
    await expect(cleanupCrawlerGenerationDispatchRef({
      request: missing, generationToken, corpusCodeCommit,
    })).resolves.toEqual({ status: 'already_missing', dispatchRef });
    expect(missing).toHaveBeenCalledTimes(1);
  });

  it('refuses cleanup when the current ref no longer matches the observed commit', async () => {
    const request = vi.fn(async () => ({
      status: 200,
      body: { ref: `refs/heads/${dispatchRef}`, object: { type: 'commit', sha: '9'.repeat(40) } },
    }));
    await expect(cleanupCrawlerGenerationDispatchRef({ request, generationToken, corpusCodeCommit }))
      .rejects.toThrow('crawler_generation_ref_cleanup_binding_mismatch');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('runs the real cleanup-ref CLI path without requiring GITHUB_OUTPUT or checkpoint arguments', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (init?.method === 'GET') return new Response(JSON.stringify({
        ref: `refs/heads/${dispatchRef}`,
        object: { type: 'commit', sha: corpusCodeCommit },
      }), { status: 200 });
      expect(String(input)).toContain(`/git/refs/heads/${dispatchRef}`);
      expect(init?.method).toBe('DELETE');
      return new Response(null, { status: 204 });
    });
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await expect(runCrawlerGenerationDispatchCli([
      'cleanup-ref',
      '--generation-token', generationToken,
      '--corpus-code-commit', corpusCodeCommit,
    ], {
      GITHUB_API_URL: 'https://api.github.test',
    }, async () => 'test-token')).resolves.toEqual({ status: 'deleted', dispatchRef });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reaps exact stale cancelled/timed-out owners with one documented list request', async () => {
    const now = Date.parse('2026-09-01T12:00:00.000Z');
    const tokens = [
      '8001-1', '8002-2', generationToken, 'invalid-token',
      '08003-1', '8004-01', '8005-0', '8006-1-extra',
    ];
    const refs = tokens.map((token, index) => ({
      ref: `refs/heads/crawler-generation-shadow-${token}`,
      object: { type: 'commit', sha: String(index + 1).repeat(40) },
    }));
    const stale = new Date(now - CRAWLER_GENERATION_REF_RETENTION_MS - 1).toISOString();
    const owner = (token: string, overrides: Record<string, unknown> = {}) => {
      const [runId, runAttempt] = token.split('-');
      return {
        id: Number(runId),
        repository: { full_name: 'valerielinc-ops/frontaliere-si-o-no' },
        path: '.github/workflows/orchestrate-crawlers.yml@refs/heads/main',
        run_attempt: Number(runAttempt),
        status: 'completed',
        conclusion: 'cancelled',
        updated_at: stale,
        ...overrides,
      };
    };
    const owners: Record<string, any> = {
      '8001': owner('8001-1'),
      '8002': owner('8002-2', { conclusion: 'timed_out' }),
    };
    const deleted: string[] = [];
    const request = vi.fn(async (input: any) => {
      if (input.path.includes('/git/matching-refs/')) return { status: 200, body: refs };
      const ownerMatch = /\/actions\/runs\/(\d+)$/.exec(input.path);
      if (ownerMatch) return { status: 200, body: owners[ownerMatch[1]] };
      const refMatch = /\/git\/ref\/heads\/(.+)$/.exec(input.path);
      if (refMatch) {
        const observed = refs.find(({ ref }) => ref === `refs/heads/${refMatch[1]}`)!;
        return { status: 200, body: observed };
      }
      if (input.method === 'DELETE') {
        deleted.push(input.path);
        return { status: 204, body: null };
      }
      throw new Error(`unexpected request ${input.method} ${input.path}`);
    });

    await expect(reapStaleCrawlerGenerationDispatchRefs({
      request, currentGenerationToken: generationToken, now,
    })).resolves.toEqual({
      status: 'ok', listed: tokens.length, reaped: 2, preserved: tokens.length - 2, truncated: false,
    });
    expect(deleted).toEqual([
      `/repos/${repository}/git/refs/heads/crawler-generation-shadow-8001-1`,
      `/repos/${repository}/git/refs/heads/crawler-generation-shadow-8002-2`,
    ]);
    const listCalls = request.mock.calls.filter(([input]) => input.path.includes('/git/matching-refs/'));
    expect(listCalls).toHaveLength(1);
    expect(listCalls[0]?.[0].path).not.toContain('?');
  });

  it('processes at most four generation refs oldest-first from one unpaginated response', async () => {
    const tokens = ['9100-1', '7000-2', '8000-1', '6000-3', '5000-1', '9200-1'];
    const refs = tokens.map((token) => ({
      ref: `refs/heads/crawler-generation-shadow-${token}`,
      object: { type: 'commit', sha: corpusCodeCommit },
    }));
    const ownerCalls: string[] = [];
    const request = vi.fn(async (input: any) => {
      if (input.path.includes('/git/matching-refs/')) return { status: 200, body: refs };
      ownerCalls.push(input.path);
      return { status: 200, body: { status: 'in_progress' } };
    });
    await expect(reapStaleCrawlerGenerationDispatchRefs({
      request, currentGenerationToken: generationToken,
    })).resolves.toEqual({ status: 'ok', listed: 6, reaped: 0, preserved: 6, truncated: true });
    expect(ownerCalls).toEqual(['5000', '6000', '7000', '8000'].map(
      (runId) => `/repos/valerielinc-ops/frontaliere-si-o-no/actions/runs/${runId}`,
    ));
    expect(ownerCalls).toHaveLength(MAX_CRAWLER_GENERATION_REAPER_CANDIDATES);
    expect(request.mock.calls.filter(([input]) => input.path.includes('/git/matching-refs/'))).toHaveLength(1);
  });

  it('preserves active, young, wrong-owner, malformed, uncertain and changed refs', async () => {
    const now = Date.parse('2026-09-01T12:00:00.000Z');
    const stale = new Date(now - CRAWLER_GENERATION_REF_RETENTION_MS - 1).toISOString();
    const young = new Date(now - CRAWLER_GENERATION_REF_RETENTION_MS + 1).toISOString();
    const baseOwner = {
      id: 8100,
      repository: { full_name: 'valerielinc-ops/frontaliere-si-o-no' },
      path: '.github/workflows/orchestrate-crawlers.yml',
      run_attempt: 1,
      status: 'completed',
      conclusion: 'cancelled',
      updated_at: stale,
    };
    const variants = [
      { owner: { ...baseOwner, status: 'in_progress', conclusion: null } },
      { owner: { ...baseOwner, updated_at: young } },
      { owner: { ...baseOwner, repository: { full_name: 'attacker/untrusted' } } },
      { owner: { ...baseOwner, path: '.github/workflows/other.yml' } },
      { owner: { ...baseOwner, run_attempt: 2 } },
      { owner: { malformed: true } },
      { ownerStatus: 503 },
      { owner: baseOwner, changedRef: true },
    ];
    for (const variant of variants) {
      const observed = {
        ref: 'refs/heads/crawler-generation-shadow-8100-1',
        object: { type: 'commit', sha: corpusCodeCommit },
      };
      const request = vi.fn(async (input: any) => {
        if (input.path.includes('/git/matching-refs/')) return { status: 200, body: [observed] };
        if (input.path.includes('/actions/runs/')) {
          return { status: variant.ownerStatus ?? 200, body: variant.owner ?? null };
        }
        if (input.method === 'GET') return {
          status: 200,
          body: variant.changedRef
            ? { ...observed, object: { type: 'commit', sha: 'f'.repeat(40) } }
            : observed,
        };
        throw new Error('DELETE must not be reached');
      });
      await expect(reapStaleCrawlerGenerationDispatchRefs({
        request, currentGenerationToken: generationToken, now,
      })).resolves.toEqual({ status: 'ok', listed: 1, reaped: 0, preserved: 1, truncated: false });
      expect(request.mock.calls.some(([input]) => input.method === 'DELETE')).toBe(false);
    }
  });

  it('does not derive reaper candidates from a malformed list response', async () => {
    const page = [{ ref: 'refs/heads/crawler-generation-shadow-8001-1' }];

    const malformed = vi.fn(async () => ({ status: 200, body: { refs: page } }));
    await expect(reapStaleCrawlerGenerationDispatchRefs({
      request: malformed, currentGenerationToken: generationToken,
    })).resolves.toEqual({ status: 'list_failed', listed: 0, reaped: 0, preserved: 0, truncated: false });
    expect(malformed).toHaveBeenCalledTimes(1);
  });

  it('streams and cancels a response that exceeds the byte cap without Content-Length', async () => {
    let pulls = 0;
    let cancelled = false;
    const body = new ReadableStream({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(64 * 1024));
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => (
      new Response(body, { status: 200 })
    ));
    const request = createGitHubActionsRequester({
      apiUrl: 'https://api.github.test',
      token: 'test-token',
      fetchImpl,
    });
    await expect(request({
      method: 'GET',
      path: '/oversized',
      body: undefined,
    })).rejects.toThrow('response_too_large');
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThan(32);
  });

  it('returns a real response that completes an instant before its bound timeout fires', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise((resolve, reject) => {
        const onAbort = () => reject(new DOMException('This operation was aborted', 'AbortError'));
        init?.signal?.addEventListener('abort', onAbort, { once: true });
        setTimeout(() => {
          init?.signal?.removeEventListener('abort', onAbort);
          resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        }, 749);
      }));
      const request = createGitHubActionsRequester({
        apiUrl: 'https://api.github.test', token: 'test-token', fetchImpl,
      });
      const pending = request({ method: 'GET', path: '/repos/x/actions/runs/1', timeoutMs: 750 });
      await vi.advanceTimersByTimeAsync(749);
      await expect(pending).resolves.toMatchObject({ status: 200 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects instead of fabricating a match when the abort wins the tail race against a slow-but-real response', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise((resolve, reject) => {
        const onAbort = () => reject(new DOMException('This operation was aborted', 'AbortError'));
        init?.signal?.addEventListener('abort', onAbort, { once: true });
        // Arrives one tick after the bound timeout — the abort timer was armed first (registered
        // before the fetch call) and always fires first on an exact tie, so this must never resolve.
        setTimeout(() => {
          resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        }, 751);
      }));
      const request = createGitHubActionsRequester({
        apiUrl: 'https://api.github.test', token: 'test-token', fetchImpl,
      });
      const pending = request({ method: 'GET', path: '/repos/x/actions/runs/1', timeoutMs: 750 });
      const assertion = expect(pending).rejects.toThrow(/abort/i);
      await vi.advanceTimersByTimeAsync(800);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('never retries POST after a transport failure and reconciles only one exact global run name', async () => {
    let postCalls = 0;
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        postCalls += 1;
        throw new Error('timeout after server acceptance');
      }
      if (input.path.endsWith('/actions/runs?event=workflow_dispatch&per_page=100&page=1')) {
        return { status: 200, body: { total_count: 1, workflow_runs: [boundRun()] } };
      }
      return { status: 200, body: boundRun() };
    });

    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1', generation_token: generationToken },
      request,
      sleep: async () => {},
    })).resolves.toEqual({ status: 'reconciled_transport_error', runId: '7001' });
    expect(postCalls).toBe(1);
  });

  it('retries the POST a bounded number of times in legacy mode after transient transport failures', async () => {
    let postCalls = 0;
    const sleeps: number[] = [];
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        postCalls += 1;
        if (postCalls < LEGACY_DISPATCH_POST_ATTEMPTS) throw new Error('timeout before server acceptance');
        return {
          status: 200,
          body: {
            workflow_run_id: 7001,
            run_url: `https://api.github.com/repos/${repository}/actions/runs/7001`,
            html_url: `https://github.com/${repository}/actions/runs/7001`,
          },
        };
      }
      return { status: 200, body: boundRun() };
    });
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1' },
      request,
      allowReconciliation: false,
      sleep: async (milliseconds) => { sleeps.push(milliseconds); },
    })).resolves.toEqual({ status: 'direct', runId: '7001' });
    expect(postCalls).toBe(LEGACY_DISPATCH_POST_ATTEMPTS);
    expect(sleeps).toEqual(
      Array.from({ length: LEGACY_DISPATCH_POST_ATTEMPTS - 1 }, (_, index) => (index + 1) * LEGACY_DISPATCH_RETRY_DELAY_MS),
    );
  });

  it('gives up after the bounded legacy POST retry budget on a persistent transport failure', async () => {
    let postCalls = 0;
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        postCalls += 1;
        throw new Error('persistent timeout');
      }
      return { status: 200, body: boundRun() };
    });
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1' },
      request,
      allowReconciliation: false,
      sleep: async () => {},
    })).resolves.toEqual({ status: 'missing', runId: null });
    expect(postCalls).toBe(LEGACY_DISPATCH_POST_ATTEMPTS);
  });

  it('never exceeds the legacy POST retry budget on a persistent 204 protocol mismatch', async () => {
    let postCalls = 0;
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        postCalls += 1;
        return { status: 204, body: null };
      }
      return { status: 200, body: boundRun() };
    });
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1' },
      request,
      allowReconciliation: false,
      sleep: async () => {},
    })).resolves.toEqual({ status: 'api_protocol_mismatch', runId: null });
    expect(postCalls).toBe(LEGACY_DISPATCH_POST_ATTEMPTS);
  });

  it('polls read-only discovery until an accepted POST becomes visible without retrying POST', async () => {
    let postCalls = 0;
    let listCalls = 0;
    const sleeps: number[] = [];
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        postCalls += 1;
        throw new Error('timeout after server acceptance');
      }
      if (input.path.includes('/actions/runs?')) {
        listCalls += 1;
        return {
          status: 200,
          body: { total_count: listCalls === 1 ? 0 : 1, workflow_runs: listCalls === 1 ? [] : [boundRun()] },
        };
      }
      return { status: 200, body: boundRun() };
    });
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1', generation_token: generationToken },
      request,
      sleep: async (milliseconds) => { sleeps.push(milliseconds); },
    })).resolves.toEqual({ status: 'reconciled_transport_error', runId: '7001' });
    expect(postCalls).toBe(1);
    expect(listCalls).toBe(2);
    expect(sleeps).toEqual([3_000]);
  });

  it('continues bounded reconciliation when a listed run is not yet readable by exact ID', async () => {
    let postCalls = 0;
    let listCalls = 0;
    let exactGetCalls = 0;
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        postCalls += 1;
        throw new Error('timeout after server acceptance');
      }
      if (input.path.includes('/actions/runs?')) {
        listCalls += 1;
        return { status: 200, body: { total_count: 1, workflow_runs: [boundRun()] } };
      }
      exactGetCalls += 1;
      return exactGetCalls <= 3
        ? { status: 404, body: null }
        : { status: 200, body: boundRun() };
    });
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1', generation_token: generationToken },
      request,
      sleep: async () => {},
    })).resolves.toEqual({ status: 'reconciled_transport_error', runId: '7001' });
    expect(postCalls).toBe(1);
    expect(listCalls).toBe(2);
    expect(exactGetCalls).toBe(4);
  });

  it.each([
    { runs: [], expected: { status: 'missing', runId: null }, listCalls: 6 },
    {
      runs: [boundRun('01', 7001), boundRun('01', 7002)],
      expected: { status: 'duplicate', runId: null },
      listCalls: 1,
    },
  ])('fails closed for zero or duplicate exact reconciliation matches', async ({ runs, expected, listCalls }) => {
    let postCalls = 0;
    let observedListCalls = 0;
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        postCalls += 1;
        throw new Error('ambiguous transport');
      }
      observedListCalls += 1;
      return { status: 200, body: { total_count: runs.length, workflow_runs: runs } };
    });
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1', generation_token: generationToken },
      request,
      sleep: async () => {},
    })).resolves.toEqual(expected);
    expect(postCalls).toBe(1);
    expect(observedListCalls).toBe(listCalls);
  });

  it('retries only the direct-ID GET when propagation returns 404, never the POST', async () => {
    let postCalls = 0;
    let getCalls = 0;
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        postCalls += 1;
        return {
          status: 200,
          body: {
            workflow_run_id: 7001,
            run_url: 'https://api.github.com/repos/consolatoliechtenstein-art/frontaliere-articles/actions/runs/7001',
            html_url: 'https://github.com/consolatoliechtenstein-art/frontaliere-articles/actions/runs/7001',
          },
        };
      }
      getCalls += 1;
      return getCalls === 1 ? { status: 404, body: null } : { status: 200, body: boundRun() };
    });
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1', generation_token: generationToken },
      request,
      sleep: async () => {},
    })).resolves.toEqual({ status: 'direct', runId: '7001' });
    expect(postCalls).toBe(1);
    expect(getCalls).toBe(2);
  });

  it('hydrates the authoritative run ID after more than three partial GET snapshots', async () => {
    let getCalls = 0;
    const sleeps: number[] = [];
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') return {
        status: 200,
        body: {
          workflow_run_id: 7001,
          run_url: `https://api.github.com/repos/${repository}/actions/runs/7001`,
          html_url: `https://github.com/${repository}/actions/runs/7001`,
        },
      };
      getCalls += 1;
      return {
        status: 200,
        body: getCalls <= 4
          ? { ...boundRun(), display_title: 'Crawler Group 01 (sparse cross-repo execution)', path: null }
          : boundRun(),
      };
    });
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1', generation_token: generationToken },
      request,
      sleep: async (milliseconds) => { sleeps.push(milliseconds); },
    })).resolves.toEqual({ status: 'direct', runId: '7001' });
    expect(getCalls).toBe(5);
    expect(sleeps).toEqual(DIRECT_RUN_HYDRATION_BACKOFF_MS.slice(0, 4));
    expect(request.mock.calls.some(([input]) => input.path.includes('/actions/runs?'))).toBe(false);
  });

  it('fails shadow binding closed if corpus main advances between preflight and POST', async () => {
    let postCalls = 0;
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        postCalls += 1;
        return {
          status: 200,
          body: {
            workflow_run_id: 7001,
            run_url: `https://api.github.com/repos/${repository}/actions/runs/7001`,
            html_url: `https://github.com/${repository}/actions/runs/7001`,
          },
        };
      }
      return { status: 200, body: boundRun('01', 7001, 'c'.repeat(40)) };
    });
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      corpusCodeCommit,
      inputs: { skip_ai_translation: '1', generation_token: generationToken },
      request,
      sleep: async () => {},
    })).resolves.toEqual({ status: 'binding_mismatch', runId: null });
    expect(postCalls).toBe(1);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('times out bounded direct-ID hydration without duplicating the POST or using list discovery', async () => {
    let postCalls = 0;
    let getCalls = 0;
    let nowMs = 0;
    const sleeps: number[] = [];
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        postCalls += 1;
        return {
          status: 200,
          body: {
            workflow_run_id: 7001,
            run_url: 'https://api.github.com/repos/consolatoliechtenstein-art/frontaliere-articles/actions/runs/7001',
            html_url: 'https://github.com/consolatoliechtenstein-art/frontaliere-articles/actions/runs/7001',
          },
        };
      }
      getCalls += 1;
      nowMs += 6_000;
      return { status: 404, body: null };
    });
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1', generation_token: generationToken },
      request,
      now: () => nowMs,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
        nowMs += milliseconds;
      },
    })).resolves.toEqual({ status: 'missing', runId: null });
    expect(postCalls).toBe(1);
    expect(getCalls).toBe(2);
    expect(sleeps).toEqual([250]);
    expect(nowMs).toBeGreaterThan(DIRECT_RUN_HYDRATION_TIMEOUT_MS);
    expect(request.mock.calls.some(([input]) => input.path.includes('/actions/runs?'))).toBe(false);
    expect(request.mock.calls.filter(([input]) => input.method === 'GET').map(([input]) => input.timeoutMs))
      .toEqual([10_000, 3_750]);
  });

  it('classifies direct through the real requester when hydration completes just before its bound abort fires', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST') {
          return Promise.resolve(new Response(JSON.stringify({
            workflow_run_id: 7001,
            run_url: `https://api.github.com/repos/${repository}/actions/runs/7001`,
            html_url: `https://github.com/${repository}/actions/runs/7001`,
          }), { status: 200 }));
        }
        return new Promise((resolve, reject) => {
          const onAbort = () => reject(new DOMException('This operation was aborted', 'AbortError'));
          init?.signal?.addEventListener('abort', onAbort, { once: true });
          setTimeout(() => {
            init?.signal?.removeEventListener('abort', onAbort);
            resolve(new Response(JSON.stringify(boundRun('01', 7001, null)), { status: 200 }));
          }, DIRECT_RUN_HYDRATION_TIMEOUT_MS - 1);
        });
      });
      const request = createGitHubActionsRequester({
        apiUrl: 'https://api.github.test', token: 'test-token', fetchImpl,
      });
      const pending = dispatchWorkflowOnce({
        repository,
        workflowFile: 'crawler-group-01.yml',
        group: '01',
        generationToken,
        inputs: { skip_ai_translation: '1', generation_token: generationToken },
        request,
      });
      await vi.advanceTimersByTimeAsync(DIRECT_RUN_HYDRATION_TIMEOUT_MS);
      await expect(pending).resolves.toEqual({ status: 'direct', runId: '7001' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('never fabricates direct when every hydration GET loses the tail race against its own bound abort', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST') {
          return Promise.resolve(new Response(JSON.stringify({
            workflow_run_id: 7001,
            run_url: `https://api.github.com/repos/${repository}/actions/runs/7001`,
            html_url: `https://github.com/${repository}/actions/runs/7001`,
          }), { status: 200 }));
        }
        return new Promise((resolve, reject) => {
          const onAbort = () => reject(new DOMException('This operation was aborted', 'AbortError'));
          init?.signal?.addEventListener('abort', onAbort, { once: true });
          // Always arrives after any single attempt's own bound timeout (capped at the 10s
          // hydration deadline), so the abort wins every attempt — this must never surface as
          // 'direct' with a stale/discarded response.
          setTimeout(() => {
            resolve(new Response(JSON.stringify(boundRun('01', 7001, null)), { status: 200 }));
          }, DIRECT_RUN_HYDRATION_TIMEOUT_MS + 1_000);
        });
      });
      const request = createGitHubActionsRequester({
        apiUrl: 'https://api.github.test', token: 'test-token', fetchImpl,
      });
      const pending = dispatchWorkflowOnce({
        repository,
        workflowFile: 'crawler-group-01.yml',
        group: '01',
        generationToken,
        inputs: { skip_ai_translation: '1', generation_token: generationToken },
        request,
      });
      await vi.advanceTimersByTimeAsync(DIRECT_RUN_HYDRATION_TIMEOUT_MS + 10_000);
      await expect(pending).resolves.toEqual({ status: 'missing', runId: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it('treats a 403 exact-ID response as terminal without retry, list discovery or another POST', async () => {
    let postCalls = 0;
    let getCalls = 0;
    const sleeps: number[] = [];
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        postCalls += 1;
        return {
          status: 200,
          body: {
            workflow_run_id: 7001,
            run_url: `https://api.github.com/repos/${repository}/actions/runs/7001`,
            html_url: `https://github.com/${repository}/actions/runs/7001`,
          },
        };
      }
      getCalls += 1;
      return { status: 403, body: null, retryAfter: '1' };
    });

    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1', generation_token: generationToken },
      request,
      sleep: async (milliseconds) => { sleeps.push(milliseconds); },
    })).resolves.toEqual({ status: 'missing', runId: null });
    expect({ postCalls, getCalls, sleeps }).toEqual({ postCalls: 1, getCalls: 1, sleeps: [] });
    expect(request.mock.calls.some(([input]) => input.path.includes('/actions/runs?'))).toBe(false);
  });

  it('honours a positive 429 Retry-After only while it stays inside the hydration deadline', async () => {
    let postCalls = 0;
    let getCalls = 0;
    let nowMs = 0;
    const sleeps: number[] = [];
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        postCalls += 1;
        return {
          status: 200,
          body: {
            workflow_run_id: 7001,
            run_url: `https://api.github.com/repos/${repository}/actions/runs/7001`,
            html_url: `https://github.com/${repository}/actions/runs/7001`,
          },
        };
      }
      getCalls += 1;
      return getCalls === 1
        ? { status: 429, body: null, retryAfter: '2' }
        : { status: 200, body: boundRun() };
    });

    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1', generation_token: generationToken },
      request,
      now: () => nowMs,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
        nowMs += milliseconds;
      },
    })).resolves.toEqual({ status: 'direct', runId: '7001' });
    expect({ postCalls, getCalls, sleeps }).toEqual({ postCalls: 1, getCalls: 2, sleeps: [2_000] });
    expect(request.mock.calls.filter(([input]) => input.method === 'GET').map(([input]) => input.timeoutMs))
      .toEqual([10_000, 8_000]);
  });

  it.each([null, '0', '-1', '1.5', '10', '999999999999999999999'])(
    'fails a 429 closed when Retry-After %s is invalid or exhausts the deadline',
    async (retryAfter) => {
      let postCalls = 0;
      let getCalls = 0;
      const sleeps: number[] = [];
      const request = vi.fn(async (input: any) => {
        if (input.method === 'POST') {
          postCalls += 1;
          return {
            status: 200,
            body: {
              workflow_run_id: 7001,
              run_url: `https://api.github.com/repos/${repository}/actions/runs/7001`,
              html_url: `https://github.com/${repository}/actions/runs/7001`,
            },
          };
        }
        getCalls += 1;
        return { status: 429, body: null, retryAfter };
      });

      await expect(dispatchWorkflowOnce({
        repository,
        workflowFile: 'crawler-group-01.yml',
        group: '01',
        generationToken,
        inputs: { skip_ai_translation: '1', generation_token: generationToken },
        request,
        sleep: async (milliseconds) => { sleeps.push(milliseconds); },
      })).resolves.toEqual({ status: 'missing', runId: null });
      expect({ postCalls, getCalls, sleeps }).toEqual({ postCalls: 1, getCalls: 1, sleeps: [] });
    },
  );

  it('treats 204 as a protocol mismatch even when reconciliation finds a run', async () => {
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') return { status: 204, body: null };
      if (input.path.includes('/actions/runs?')) {
        return { status: 200, body: { total_count: 1, workflow_runs: [boundRun()] } };
      }
      return { status: 200, body: boundRun() };
    });
    await expect(dispatchWorkflowOnce({
      repository,
      workflowFile: 'crawler-group-01.yml',
      group: '01',
      generationToken,
      inputs: { skip_ai_translation: '1', generation_token: generationToken },
      request,
    })).resolves.toEqual({ status: 'reconciled_protocol_mismatch', runId: '7001' });
    expect(request.mock.calls.filter(([input]) => input.method === 'POST')).toHaveLength(1);
  });
});

describe('generation checkpoint and preflight', () => {
  function groupArtifactFixture() {
    return Object.fromEntries(GROUP_IDS.map((group) => [
      `crawler-group-${group}.yml`,
      Buffer.from(`name: crawler-group-${group}\n`),
    ]));
  }

  function preflightFixture(observer: Buffer, groupArtifacts = groupArtifactFixture()) {
    return {
      schemaVersion: 1,
      sourceCommit: 'a'.repeat(40),
      groupCount: GROUP_IDS.length,
      artifactCount: GROUP_IDS.length + 1,
      crawlerCount: 0,
      crawlerRosterCardinality: {
        sourceCommit: 'a'.repeat(40),
        groupCount: GROUP_IDS.length,
        artifactCount: GROUP_IDS.length + 1,
        crawlerCount: 0,
      },
      artifacts: [
        ...GROUP_IDS.map((group) => {
          const file = `crawler-group-${group}.yml`;
          return {
            file,
            artifactSha256: crypto.createHash('sha256').update(groupArtifacts[file]).digest('hex'),
          };
        }),
        { file: 'translate-pending.yml' },
      ],
      observerCount: 1,
      crawlerGeneration: {
        mode: 'shadow',
        rosterPath: 'scripts/ci/crawler-generation-roster.json',
        dispatchesTranslation: false,
      },
      observers: [{
        source: 'observers/workflows/crawler-generation-observer-shadow.yml',
        target: '.github/workflows/crawler-generation-observer-shadow.yml',
        sha256: crypto.createHash('sha256').update(observer).digest('hex'),
      }],
    };
  }

  function preflightResponse(input: any, contract: any, observer: Buffer, artifacts: Record<string, Buffer>) {
    if (input.path.endsWith('/git/ref/heads/main')) return { status: 200, body: { ref: 'refs/heads/main', object: { type: 'commit', sha: corpusCodeCommit } } };
    if (input.path.includes('/actions/workflows/')) {
      return { status: 200, body: { state: 'active', path: '.github/workflows/crawler-generation-observer-shadow.yml' } };
    }
    if (input.path.includes('/generator/data/crawler-cross-repo-contract.json?')) {
      return { status: 200, body: { encoding: 'base64', content: Buffer.from(JSON.stringify(contract)).toString('base64') } };
    }
    if (input.path.includes('/crawler-generation-observer-shadow.yml?')) {
      return { status: 200, body: { encoding: 'base64', content: observer.toString('base64') } };
    }
    const file = /\/contents\/\.github\/workflows\/([^?]+)/.exec(input.path)?.[1];
    const bytes = file ? artifacts[file] : null;
    return bytes
      ? { status: 200, body: { encoding: 'base64', content: bytes.toString('base64') } }
      : { status: 404, body: null };
  }

  it('accepts only an exact 24-group/25-artifact active hash-bound transport', () => {
    const observer = Buffer.from('observer-workflow\n');
    const remoteArtifacts = groupArtifactFixture();
    const contract = preflightFixture(observer, remoteArtifacts);
    const input = {
      corpusCodeCommit,
      localContract: contract,
      remoteContract: structuredClone(contract),
      localObserver: observer,
      remoteObserver: observer,
      remoteArtifacts,
      remoteWorkflow: { state: 'active', path: '.github/workflows/crawler-generation-observer-shadow.yml' },
    };
    expect(evaluateCrawlerGenerationPreflight(input)).toEqual({
      ready: true, dispatchMode: 'shadow', corpusCodeCommit, reasons: [], warnings: [],
    });
    const missingGroup = structuredClone(contract);
    missingGroup.artifacts.splice(3, 1);
    missingGroup.artifactCount -= 1;
    expect(evaluateCrawlerGenerationPreflight({
      ...input,
      localContract: missingGroup,
      remoteContract: structuredClone(missingGroup),
    })).toMatchObject({ ready: false, dispatchMode: 'blocked' });
  });

  it('resolves one immutable corpus commit and hash-checks all 24 workflows at that exact ref', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-preflight-'));
    tempRoots.push(root);
    const observer = Buffer.from('observer-workflow\n');
    const remoteArtifacts = groupArtifactFixture();
    const contract = preflightFixture(observer, remoteArtifacts);
    const contractPath = path.join(root, 'contract.json');
    const observerPath = path.join(root, 'observer.yml');
    fs.writeFileSync(contractPath, JSON.stringify(contract));
    fs.writeFileSync(observerPath, observer);
    const requests: any[] = [];
    const request = vi.fn(async (input: any) => {
      requests.push(input);
      if (input.path.endsWith('/git/ref/heads/main')) return { status: 200, body: { ref: 'refs/heads/main', object: { type: 'commit', sha: corpusCodeCommit } } };
      if (input.path.includes('/actions/workflows/')) {
        return {
          status: 200,
          body: { state: 'active', path: '.github/workflows/crawler-generation-observer-shadow.yml' },
        };
      }
      let bytes: Buffer | null = null;
      if (input.path.includes('/generator/data/crawler-cross-repo-contract.json?')) {
        bytes = Buffer.from(JSON.stringify(contract));
      } else if (input.path.includes('/crawler-generation-observer-shadow.yml?')) {
        bytes = observer;
      } else {
        const file = /\/contents\/\.github\/workflows\/([^?]+)/.exec(input.path)?.[1];
        bytes = file ? remoteArtifacts[file] : null;
      }
      return bytes
        ? { status: 200, body: { encoding: 'base64', content: bytes.toString('base64') } }
        : { status: 404, body: null };
    });

    await expect(runPreflight({ request, contractPath, observerPath })).resolves.toEqual({
      ready: true, dispatchMode: 'shadow', corpusCodeCommit, reasons: [], warnings: [],
    });
    expect(requests[0]).toMatchObject({
      method: 'GET', path: `/repos/${repository}/git/ref/heads/main`,
    });
    const contentRequests = requests.filter(({ path: requestPath }) => requestPath.includes('/contents/'));
    expect(contentRequests).toHaveLength(GROUP_IDS.length + 2);
    expect(contentRequests.every(({ path: requestPath }) => (
      requestPath.endsWith(`?ref=${corpusCodeCommit}`)
    ))).toBe(true);
  });

  it('retries transient preflight GET reads, then succeeds without issuing a POST', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-preflight-retry-'));
    tempRoots.push(root);
    const observer = Buffer.from('observer-workflow\n');
    const artifacts = groupArtifactFixture();
    const contract = preflightFixture(observer, artifacts);
    const contractPath = path.join(root, 'contract.json');
    const observerPath = path.join(root, 'observer.yml');
    fs.writeFileSync(contractPath, JSON.stringify(contract));
    fs.writeFileSync(observerPath, observer);
    let attempts = 0;
    const request = vi.fn(async (input: any) => {
      if (input.path.endsWith('/git/ref/heads/main') && attempts++ === 0) return { status: 503, body: null };
      return preflightResponse(input, contract, observer, artifacts);
    });
    const sleep = vi.fn(async () => {});

    await expect(runPreflight({ request, contractPath, observerPath, sleep })).resolves.toMatchObject({ ready: true });
    expect(sleep).toHaveBeenCalledWith(250);
    expect(request.mock.calls.filter(([input]) => input.method !== 'GET')).toHaveLength(0);
  });

  it('reconciles a transient same-source generator skew before deciding the crawler wave', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-preflight-lineage-retry-'));
    tempRoots.push(root);
    const observer = Buffer.from('observer-workflow\n');
    const artifacts = groupArtifactFixture();
    const lineage = {
      sourceRepository: 'valerielinc-ops/frontaliere-si-o-no',
      generatorSha256: 'd'.repeat(64),
    };
    const localContract = { ...preflightFixture(observer, artifacts), ...lineage };
    const staleRemoteContract = {
      ...localContract,
      generatorSha256: 'c'.repeat(64),
    };
    const contractPath = path.join(root, 'contract.json');
    const observerPath = path.join(root, 'observer.yml');
    fs.writeFileSync(contractPath, JSON.stringify(localContract));
    fs.writeFileSync(observerPath, observer);
    let contractReads = 0;
    const sleeps: number[] = [];
    const notices: any[] = [];
    const request = vi.fn(async (input: any) => {
      if (input.path.includes('/generator/data/crawler-cross-repo-contract.json?')) {
        const contract = contractReads++ === 0 ? staleRemoteContract : localContract;
        return {
          status: 200,
          body: {
            encoding: 'base64',
            content: Buffer.from(JSON.stringify(contract)).toString('base64'),
          },
        };
      }
      return preflightResponse(input, localContract, observer, artifacts);
    });

    await expect(runPreflight({
      request,
      contractPath,
      observerPath,
      sleep: async (milliseconds) => { sleeps.push(milliseconds); },
      onTransientMismatch: (notice) => { notices.push(notice); },
    })).resolves.toMatchObject({
      ready: true,
      dispatchMode: 'shadow',
      reconciliation: {
        status: 'aligned_after_retry',
        attempts: 2,
        maxAttempts: PREFLIGHT_ALIGNMENT_BACKOFF_MS.length + 1,
      },
    });
    expect(contractReads).toBe(2);
    expect(sleeps).toEqual([PREFLIGHT_ALIGNMENT_BACKOFF_MS[0]]);
    expect(notices).toMatchObject([{
      attempt: 1,
      nextAttempt: 2,
      maxAttempts: PREFLIGHT_ALIGNMENT_BACKOFF_MS.length + 1,
      reasons: ['contract_mismatch'],
    }]);
  });

  it('falls back to the latest verified site commit whose contract matches the corpus', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-preflight-site-fallback-'));
    tempRoots.push(root);
    const observer = Buffer.from('observer-workflow\n');
    const artifacts = groupArtifactFixture();
    const localContract = {
      ...preflightFixture(observer, artifacts),
      sourceRepository: 'valerielinc-ops/frontaliere-si-o-no',
      generatorSha256: 'd'.repeat(64),
    };
    const compatibleSiteCodeCommit = 'c'.repeat(40);
    const remoteContract = {
      ...localContract,
      sourceCommit: 'b'.repeat(40),
      crawlerRosterCardinality: {
        ...localContract.crawlerRosterCardinality,
        sourceCommit: 'b'.repeat(40),
      },
      generatorSha256: 'c'.repeat(64),
    };
    const contractPath = path.join(root, 'contract.json');
    const observerPath = path.join(root, 'observer.yml');
    fs.writeFileSync(contractPath, JSON.stringify(localContract));
    fs.writeFileSync(observerPath, observer);
    const request = vi.fn(async (input: any) => {
      if (input.path.includes('/repos/valerielinc-ops/frontaliere-si-o-no/commits?path=')) {
        return { status: 200, body: [{ sha: compatibleSiteCodeCommit }] };
      }
      if (input.path.includes('/repos/valerielinc-ops/frontaliere-si-o-no/contents/.github/corpus-workflows/contract.json?')) {
        return {
          status: 200,
          body: {
            encoding: 'base64',
            content: Buffer.from(JSON.stringify(remoteContract)).toString('base64'),
          },
        };
      }
      return preflightResponse(input, remoteContract, observer, artifacts);
    });

    await expect(runPreflight({ request, contractPath, observerPath, sleep: async () => {} })).resolves.toMatchObject({
      ready: true,
      dispatchMode: 'shadow',
      corpusCodeCommit,
      siteCodeCommit: compatibleSiteCodeCommit,
      reasons: [],
      warnings: ['site_contract_compatibility_fallback'],
    });
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      path: expect.stringContaining(`?ref=${compatibleSiteCodeCommit}`),
    }));
  });

  // Cronologia del contratto sul sito, dal più recente: C3 (in testa a main,
  // non ancora sul corpus), C2 (quello del corpus), C1. `commits?path=` elenca
  // solo i commit che hanno CAMBIATO il contratto, quindi C2 è il più vecchio
  // commit con quel contratto: l'ultimo è il genitore di C3.
  function contractHistoryFixture({
    parentContract,
    parentStatus = 200,
    parents,
    corpusAt = 'C2',
  }: {
    parentContract?: 'C1' | 'C2' | 'C3';
    parentStatus?: number;
    parents?: Array<{ sha: string }>;
    corpusAt?: 'C2' | 'C3';
  } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-preflight-site-history-'));
    tempRoots.push(root);
    const observer = Buffer.from('observer-workflow\n');
    const artifacts = groupArtifactFixture();
    const base = {
      ...preflightFixture(observer, artifacts),
      sourceRepository: 'valerielinc-ops/frontaliere-si-o-no',
    };
    const contracts = {
      C3: { ...base, generatorSha256: '3'.repeat(64) },
      C2: { ...base, generatorSha256: '2'.repeat(64) },
      C1: { ...base, generatorSha256: '1'.repeat(64) },
    };
    const commits = { C3: 'c3'.repeat(20), C2: 'c2'.repeat(20), C1: 'c1'.repeat(20) };
    const parentOfC3 = 'a3'.repeat(20);
    const siteMainCommit = 'f0'.repeat(20);
    const contractPath = path.join(root, 'contract.json');
    const observerPath = path.join(root, 'observer.yml');
    // Il checkout dell'orchestratore è sempre in testa a main, cioè a C3.
    fs.writeFileSync(contractPath, JSON.stringify(contracts.C3));
    fs.writeFileSync(observerPath, observer);
    const encode = (contract: unknown) => ({
      status: 200,
      body: { encoding: 'base64', content: Buffer.from(JSON.stringify(contract)).toString('base64') },
    });
    const request = vi.fn(async (input: any) => {
      if (input.path.includes('/repos/valerielinc-ops/frontaliere-si-o-no/commits?path=')) {
        return {
          status: 200,
          body: [
            { sha: commits.C3, parents: parents ?? [{ sha: parentOfC3 }] },
            { sha: commits.C2, parents: [{ sha: 'a2'.repeat(20) }] },
            { sha: commits.C1, parents: [{ sha: 'a1'.repeat(20) }] },
          ],
        };
      }
      if (input.path.includes('/repos/valerielinc-ops/frontaliere-si-o-no/compare/')) {
        return { status: 200, body: { ahead_by: 7 } };
      }
      const ref = /\/repos\/valerielinc-ops\/frontaliere-si-o-no\/contents\/\.github\/corpus-workflows\/contract\.json\?ref=([0-9a-f]+)/
        .exec(input.path)?.[1];
      if (ref === parentOfC3) {
        return parentStatus === 200 ? encode(contracts[parentContract ?? 'C2']) : { status: parentStatus, body: null };
      }
      const label = (Object.keys(commits) as Array<keyof typeof commits>).find((key) => commits[key] === ref);
      if (label) return encode(contracts[label]);
      return preflightResponse(input, contracts[corpusAt], observer, artifacts);
    });
    return { request, contractPath, observerPath, commits, parentOfC3, siteMainCommit };
  }

  it('sceglie il genitore del cambio di contratto successivo, non il commit che ha introdotto il contratto', async () => {
    const { request, contractPath, observerPath, commits, parentOfC3, siteMainCommit } = contractHistoryFixture();

    const result = await runPreflight({ request, contractPath, observerPath, siteMainCommit, sleep: async () => {} });

    expect(result).toMatchObject({
      ready: true,
      siteCodeCommit: parentOfC3,
      warnings: ['site_contract_compatibility_fallback'],
      siteCodeFallback: {
        strategy: 'latest_compatible_main_commit',
        reason: 'parent_of_superseding_contract_change',
        contractIntroducedBy: commits.C2,
        supersededBy: commits.C3,
        stale: false,
        siteMainCommit,
        commitsBehindMain: 7,
      },
    });
    expect(result.siteCodeCommit).not.toBe(commits.C2);
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      path: expect.stringContaining(`/compare/${parentOfC3}...${siteMainCommit}`),
    }));
  });

  it.each([
    ['il contratto del genitore non coincide (storia non lineare)', { parentContract: 'C1' as const }, 'superseding_parent_contract_mismatch'],
    ['la lettura del genitore fallisce', { parentStatus: 404 }, 'superseding_parent_contract_unreadable'],
    ['la cronologia non espone il genitore', { parents: [] }, 'superseding_parent_unavailable'],
  ])('ripiega sul commit introduttivo e lo segnala arretrato quando %s', async (_label, options, reason) => {
    const { request, contractPath, observerPath, commits, siteMainCommit } = contractHistoryFixture(options);

    await expect(runPreflight({ request, contractPath, observerPath, siteMainCommit, sleep: async () => {} }))
      .resolves.toMatchObject({
        ready: true,
        siteCodeCommit: commits.C2,
        warnings: ['site_contract_compatibility_fallback'],
        siteCodeFallback: {
          strategy: 'contract_introducing_commit',
          reason,
          contractIntroducedBy: commits.C2,
          supersededBy: commits.C3,
          stale: true,
        },
      });
  });

  it('non usa alcun fallback quando il corpus è allineato all ultimo contratto del sito', async () => {
    const { request, contractPath, observerPath } = contractHistoryFixture({ corpusAt: 'C3' });

    const result = await runPreflight({ request, contractPath, observerPath, sleep: async () => {} });

    expect(result).toEqual({
      ready: true, dispatchMode: 'shadow', corpusCodeCommit, reasons: [], warnings: [],
    });
    expect(request).not.toHaveBeenCalledWith(expect.objectContaining({
      path: expect.stringContaining('/commits?path='),
    }));
  });

  it('lascia il ritardo a null quando il confronto con main non risponde, senza cambiare la scelta', async () => {
    const { request, contractPath, observerPath, parentOfC3 } = contractHistoryFixture();
    const answered = request.getMockImplementation()!;
    request.mockImplementation(async (input: any) => (
      input.path.includes('/compare/') ? { status: 404, body: null } : answered(input)
    ));

    await expect(runPreflight({ request, contractPath, observerPath, sleep: async () => {} }))
      .resolves.toMatchObject({
        siteCodeCommit: parentOfC3,
        siteCodeFallback: { stale: false, siteMainCommit: null, commitsBehindMain: null },
      });
  });

  it('espone allo step dell orchestratore se l ondata gira su codice arretrato', async () => {
    const staleFixture = contractHistoryFixture({ parentStatus: 404 });
    const stale = await runPreflight({ ...staleFixture, sleep: async () => {} });
    expect(formatPreflightStepOutputs(stale).split('\n')).toEqual(expect.arrayContaining([
      'ready=true',
      `site_code_commit=${staleFixture.commits.C2}`,
      'site_code_fallback_stale=true',
      'site_code_fallback_reason=superseding_parent_contract_unreadable',
      `site_code_fallback_superseded_by=${staleFixture.commits.C3}`,
      'site_code_commits_behind_main=7',
    ]));

    const expectedFixture = contractHistoryFixture();
    const expected = await runPreflight({ ...expectedFixture, sleep: async () => {} });
    expect(formatPreflightStepOutputs(expected)).toContain('\nsite_code_fallback_stale=false\n');

    // Un preflight bloccato non dichiara mai un'ondata arretrata: non c'è ondata.
    expect(formatPreflightStepOutputs({
      ready: false, dispatchMode: 'blocked', corpusCodeCommit: null, reasons: ['contract_mismatch'],
    })).toBe(
      'ready=false\ndispatch_mode=blocked\ncorpus_commit=\nsite_code_commit=\nreasons=contract_mismatch'
      + '\nsite_code_fallback_stale=false\nsite_code_fallback_reason=\nsite_code_fallback_superseded_by='
      + '\nsite_code_commits_behind_main=\n',
    );
  });

  it('keeps a persistent same-source skew blocked after the bounded reconciliation window', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-preflight-lineage-exhausted-'));
    tempRoots.push(root);
    const observer = Buffer.from('observer-workflow\n');
    const artifacts = groupArtifactFixture();
    const localContract = {
      ...preflightFixture(observer, artifacts),
      sourceRepository: 'valerielinc-ops/frontaliere-si-o-no',
      generatorSha256: 'd'.repeat(64),
    };
    const staleRemoteContract = {
      ...localContract,
      generatorSha256: 'c'.repeat(64),
    };
    const contractPath = path.join(root, 'contract.json');
    const observerPath = path.join(root, 'observer.yml');
    fs.writeFileSync(contractPath, JSON.stringify(localContract));
    fs.writeFileSync(observerPath, observer);
    const sleeps: number[] = [];
    const request = vi.fn(async (input: any) => (
      preflightResponse(input, staleRemoteContract, observer, artifacts)
    ));

    await expect(runPreflight({
      request,
      contractPath,
      observerPath,
      sleep: async (milliseconds) => { sleeps.push(milliseconds); },
    })).resolves.toMatchObject({
      ready: false,
      dispatchMode: 'blocked',
      reasons: ['contract_mismatch'],
      reconciliation: {
        status: 'exhausted',
        attempts: PREFLIGHT_ALIGNMENT_BACKOFF_MS.length + 1,
        maxAttempts: PREFLIGHT_ALIGNMENT_BACKOFF_MS.length + 1,
      },
    });
    expect(sleeps).toEqual(PREFLIGHT_ALIGNMENT_BACKOFF_MS);
  });

  it('reconciles transient pinned workflow-byte skew before deciding the crawler wave', async () => {
    // Dopo un aggiornamento del generatore il corpus può avere, per qualche
    // minuto, un contratto e byte di workflow coerenti ma precedenti.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-preflight-artifact-lineage-'));
    tempRoots.push(root);
    const observer = Buffer.from('observer-workflow\n');
    const localArtifacts = groupArtifactFixture();
    const remoteArtifacts = {
      ...localArtifacts,
      'crawler-group-24.yml': Buffer.from('name: crawler-group-24 (historical)\n'),
    };
    const localContract = {
      ...preflightFixture(observer, localArtifacts),
      sourceRepository: 'valerielinc-ops/frontaliere-si-o-no',
      sourceCommit: '48207b409aef44cded1e4b04510aaadad0549df0',
      crawlerRosterCardinality: {
        ...preflightFixture(observer, localArtifacts).crawlerRosterCardinality,
        sourceCommit: '48207b409aef44cded1e4b04510aaadad0549df0',
      },
      generatorSha256: 'ca6de7edbb725fa6cb7fdb508ee51888025c39696c01bdbde20b71dba06fe4c4',
    };
    const staleRemoteContract = {
      ...preflightFixture(observer, remoteArtifacts),
      sourceRepository: 'valerielinc-ops/frontaliere-si-o-no',
      sourceCommit: '12a413d1f42a9958cc7e0b0d142423f18d169878',
      crawlerRosterCardinality: {
        ...preflightFixture(observer, remoteArtifacts).crawlerRosterCardinality,
        sourceCommit: '12a413d1f42a9958cc7e0b0d142423f18d169878',
      },
      generatorSha256: '9fb227fa39c74241ca722a49708158dd2d2e50fbfbbde939bd2c2fa3d7eaf1f5',
    };
    const contractPath = path.join(root, 'contract.json');
    const observerPath = path.join(root, 'observer.yml');
    fs.writeFileSync(contractPath, JSON.stringify(localContract));
    fs.writeFileSync(observerPath, observer);
    const sleeps: number[] = [];
    const notices: any[] = [];
    let contractReads = 0;
    const request = vi.fn(async (input: any) => {
      if (input.path.includes('/generator/data/crawler-cross-repo-contract.json?')) {
        const contract = contractReads++ === 0 ? staleRemoteContract : localContract;
        return {
          status: 200,
          body: {
            encoding: 'base64',
            content: Buffer.from(JSON.stringify(contract)).toString('base64'),
          },
        };
      }
      const artifacts = contractReads === 1 ? remoteArtifacts : localArtifacts;
      return preflightResponse(input, localContract, observer, artifacts);
    });

    await expect(runPreflight({
      request,
      contractPath,
      observerPath,
      sleep: async (milliseconds) => { sleeps.push(milliseconds); },
      onTransientMismatch: (notice) => { notices.push(notice); },
    })).resolves.toMatchObject({
      ready: true,
      dispatchMode: 'shadow',
      corpusCodeCommit,
      reasons: [],
      warnings: [],
      reconciliation: {
        status: 'aligned_after_retry',
        attempts: 2,
        maxAttempts: PREFLIGHT_ALIGNMENT_BACKOFF_MS.length + 1,
      },
    });
    expect(sleeps).toEqual([PREFLIGHT_ALIGNMENT_BACKOFF_MS[0]]);
    expect(contractReads).toBe(2);
    expect(notices).toMatchObject([{
      attempt: 1,
      nextAttempt: 2,
      maxAttempts: PREFLIGHT_ALIGNMENT_BACKOFF_MS.length + 1,
      reasons: ['contract_mismatch', 'crawler_artifact_lineage_mismatch'],
    }]);
  });

  it('keeps persistent pinned workflow-byte skew blocked after bounded reconciliation', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-preflight-artifact-lineage-exhausted-'));
    tempRoots.push(root);
    const observer = Buffer.from('observer-workflow\n');
    const localArtifacts = groupArtifactFixture();
    const remoteArtifacts = {
      ...localArtifacts,
      'crawler-group-24.yml': Buffer.from('name: crawler-group-24 (historical)\n'),
    };
    const localContract = {
      ...preflightFixture(observer, localArtifacts),
      sourceRepository: 'valerielinc-ops/frontaliere-si-o-no',
      generatorSha256: 'd'.repeat(64),
    };
    const staleRemoteContract = {
      ...preflightFixture(observer, remoteArtifacts),
      sourceRepository: 'valerielinc-ops/frontaliere-si-o-no',
      generatorSha256: 'c'.repeat(64),
    };
    const contractPath = path.join(root, 'contract.json');
    const observerPath = path.join(root, 'observer.yml');
    fs.writeFileSync(contractPath, JSON.stringify(localContract));
    fs.writeFileSync(observerPath, observer);
    const sleeps: number[] = [];
    const request = vi.fn(async (input: any) => (
      preflightResponse(input, staleRemoteContract, observer, remoteArtifacts)
    ));

    await expect(runPreflight({
      request,
      contractPath,
      observerPath,
      sleep: async (milliseconds) => { sleeps.push(milliseconds); },
    })).resolves.toMatchObject({
      ready: false,
      dispatchMode: 'blocked',
      corpusCodeCommit: null,
      reasons: ['contract_mismatch', 'crawler_artifact_lineage_mismatch'],
      reconciliation: {
        status: 'exhausted',
        attempts: PREFLIGHT_ALIGNMENT_BACKOFF_MS.length + 1,
        maxAttempts: PREFLIGHT_ALIGNMENT_BACKOFF_MS.length + 1,
      },
    });
    expect(sleeps).toEqual(PREFLIGHT_ALIGNMENT_BACKOFF_MS);
  });

  it('fails closed without reconciliation when the remote source repository is different', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-preflight-lineage-invalid-'));
    tempRoots.push(root);
    const observer = Buffer.from('observer-workflow\n');
    const artifacts = groupArtifactFixture();
    const localContract = {
      ...preflightFixture(observer, artifacts),
      sourceRepository: 'valerielinc-ops/frontaliere-si-o-no',
      generatorSha256: 'd'.repeat(64),
    };
    const remoteContract = {
      ...localContract,
      sourceRepository: 'someone-else/fork',
      generatorSha256: 'c'.repeat(64),
    };
    const contractPath = path.join(root, 'contract.json');
    const observerPath = path.join(root, 'observer.yml');
    fs.writeFileSync(contractPath, JSON.stringify(localContract));
    fs.writeFileSync(observerPath, observer);
    const sleep = vi.fn(async () => {});
    const request = vi.fn(async (input: any) => (
      preflightResponse(input, remoteContract, observer, artifacts)
    ));

    await expect(runPreflight({ request, contractPath, observerPath, sleep })).resolves.toEqual({
      ready: false,
      dispatchMode: 'blocked',
      corpusCodeCommit: null,
      reasons: ['contract_mismatch'],
      warnings: [],
    });
    expect(sleep).not.toHaveBeenCalled();
  });

  it.each([
    ['404', { status: 404, body: null }],
    ['403 without Retry-After', { status: 403, body: null }],
  ])('does not retry a non-retryable preflight %s response', async (_label, failure) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-preflight-no-retry-'));
    tempRoots.push(root);
    const observer = Buffer.from('observer-workflow\n');
    const artifacts = groupArtifactFixture();
    const contract = preflightFixture(observer, artifacts);
    const contractPath = path.join(root, 'contract.json');
    const observerPath = path.join(root, 'observer.yml');
    fs.writeFileSync(contractPath, JSON.stringify(contract));
    fs.writeFileSync(observerPath, observer);
    const request = vi.fn(async (input: any) => (
      input.path.endsWith('/git/ref/heads/main') ? failure : preflightResponse(input, contract, observer, artifacts)
    ));
    const sleep = vi.fn(async () => {});

    await expect(runPreflight({ request, contractPath, observerPath, sleep })).rejects.toThrow('corpus_commit_response_invalid');
    expect(request).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('caps concurrent immutable group reads at four', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-preflight-concurrency-'));
    tempRoots.push(root);
    const observer = Buffer.from('observer-workflow\n');
    const artifacts = groupArtifactFixture();
    const contract = preflightFixture(observer, artifacts);
    const contractPath = path.join(root, 'contract.json');
    const observerPath = path.join(root, 'observer.yml');
    fs.writeFileSync(contractPath, JSON.stringify(contract));
    fs.writeFileSync(observerPath, observer);
    let active = 0;
    let peak = 0;
    const request = vi.fn(async (input: any) => {
      if (input.path.includes('/contents/.github/workflows/crawler-group-')) {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 1));
        active -= 1;
      }
      return preflightResponse(input, contract, observer, artifacts);
    });

    await expect(runPreflight({ request, contractPath, observerPath, sleep: async () => {} })).resolves.toMatchObject({ ready: true });
    expect(peak).toBeLessThanOrEqual(4);
    expect(peak).toBe(4);
  });

  it('blocks dispatch when one immutable group artifact does not match its contract hash', () => {
    const observer = Buffer.from('observer-workflow\n');
    const remoteArtifacts = groupArtifactFixture();
    const contract = preflightFixture(observer, remoteArtifacts);
    const corrupted = { ...remoteArtifacts, 'crawler-group-07.yml': Buffer.from('corrupted\n') };
    expect(evaluateCrawlerGenerationPreflight({
      corpusCodeCommit,
      localContract: contract,
      remoteContract: structuredClone(contract),
      localObserver: observer,
      remoteObserver: observer,
      remoteArtifacts: corrupted,
      remoteWorkflow: { state: 'active', path: '.github/workflows/crawler-generation-observer-shadow.yml' },
    })).toEqual({
      ready: false,
      dispatchMode: 'blocked',
      corpusCodeCommit: null,
      reasons: ['group_artifact_hash_mismatch'],
      warnings: [],
    });
  });

  it('dispatches the pinned corpus generation while the site→corpus lockstep is still propagating', () => {
    // #6876: il mirror `.github/corpus-workflows/**` è allineato al repo corpus
    // da un lockstep asincrono (~6 min). Una wave che parte dentro quella
    // finestra vede un mirror più avanti del remoto: non è una divergenza, e
    // bloccarla significava zero crawler per quel ciclo.
    const observer = Buffer.from('observer-workflow\n');
    const remoteArtifacts = groupArtifactFixture();
    const lineage = {
      sourceRepository: 'valerielinc-ops/frontaliere-si-o-no',
      generatorSha256: 'c'.repeat(64),
    };
    const remoteContract = { ...preflightFixture(observer, remoteArtifacts), ...lineage };
    const aheadArtifacts = { ...remoteArtifacts, 'crawler-group-07.yml': Buffer.from('name: crawler-group-07 (+1 crawler)\n') };
    const localContract = { ...preflightFixture(observer, aheadArtifacts), ...lineage };
    expect(evaluateCrawlerGenerationPreflight({
      corpusCodeCommit,
      localContract,
      remoteContract,
      localObserver: observer,
      remoteObserver: observer,
      remoteArtifacts,
      remoteWorkflow: { state: 'active', path: '.github/workflows/crawler-generation-observer-shadow.yml' },
    })).toEqual({
      ready: true,
      dispatchMode: 'shadow',
      corpusCodeCommit,
      reasons: [],
      warnings: ['corpus_mirror_lockstep_pending'],
    });
  });

  it('blocks a mirror skew that is not the same generator lineage', () => {
    const observer = Buffer.from('observer-workflow\n');
    const remoteArtifacts = groupArtifactFixture();
    const remoteContract = {
      ...preflightFixture(observer, remoteArtifacts),
      sourceRepository: 'valerielinc-ops/frontaliere-si-o-no',
      generatorSha256: 'c'.repeat(64),
    };
    const aheadArtifacts = { ...remoteArtifacts, 'crawler-group-07.yml': Buffer.from('name: crawler-group-07 (+1 crawler)\n') };
    const input = {
      corpusCodeCommit,
      localContract: { ...preflightFixture(observer, aheadArtifacts), ...{
        sourceRepository: 'valerielinc-ops/frontaliere-si-o-no',
        generatorSha256: 'd'.repeat(64),
      } },
      remoteContract,
      localObserver: observer,
      remoteObserver: observer,
      remoteArtifacts,
      remoteWorkflow: { state: 'active', path: '.github/workflows/crawler-generation-observer-shadow.yml' },
    };
    expect(evaluateCrawlerGenerationPreflight(input)).toEqual({
      ready: false,
      dispatchMode: 'blocked',
      corpusCodeCommit: null,
      reasons: ['contract_mismatch', 'crawler_artifact_lineage_mismatch'],
      warnings: [],
    });
    expect(evaluateCrawlerGenerationPreflight({
      ...input,
      localContract: { ...input.localContract, generatorSha256: 'c'.repeat(64), sourceRepository: 'someone-else/fork' },
    })).toMatchObject({
      ready: false,
      reasons: ['contract_mismatch', 'crawler_artifact_lineage_mismatch'],
    });
  });

  it('blocks a lockstep skew whose pinned corpus tree is not self-consistent', () => {
    const observer = Buffer.from('observer-workflow\n');
    const remoteArtifacts = groupArtifactFixture();
    const lineage = {
      sourceRepository: 'valerielinc-ops/frontaliere-si-o-no',
      generatorSha256: 'c'.repeat(64),
    };
    const aheadArtifacts = { ...remoteArtifacts, 'crawler-group-07.yml': Buffer.from('name: crawler-group-07 (+1 crawler)\n') };
    expect(evaluateCrawlerGenerationPreflight({
      corpusCodeCommit,
      localContract: { ...preflightFixture(observer, aheadArtifacts), ...lineage },
      remoteContract: { ...preflightFixture(observer, remoteArtifacts), ...lineage },
      localObserver: observer,
      remoteObserver: observer,
      // il tree pinnato non corrisponde al contratto pubblicato su quel commit
      remoteArtifacts: { ...remoteArtifacts, 'crawler-group-11.yml': Buffer.from('tampered\n') },
      remoteWorkflow: { state: 'active', path: '.github/workflows/crawler-generation-observer-shadow.yml' },
    })).toEqual({
      ready: false,
      dispatchMode: 'blocked',
      corpusCodeCommit: null,
      reasons: ['group_artifact_hash_mismatch'],
      warnings: [],
    });
  });

  it('persists an all-missing checkpoint before the first POST and after every outcome', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-dispatch-'));
    tempRoots.push(root);
    const checkpointPath = path.join(root, 'checkpoint.json');
    type Checkpoint = Awaited<ReturnType<typeof runCrawlerGenerationDispatchWave>>;
    const snapshots: Checkpoint[] = [];
    const dispatched: any[] = [];
    const result = await runCrawlerGenerationDispatchWave({
      generationToken,
      siteCodeCommit,
      corpusCodeCommit,
      shadowReady: true,
      checkpointPath,
      delayMs: 0,
      dispatch: async (input) => {
        dispatched.push(input);
        return { status: 'direct', runId: String(8000 + Number(input.group)) };
      },
      onCheckpoint: (checkpoint) => {
        snapshots.push(structuredClone(checkpoint));
      },
    });

    expect(snapshots).toHaveLength(GROUP_IDS.length + 1);
    const firstSnapshot = snapshots[0];
    if (!firstSnapshot) throw new Error('initial checkpoint was not persisted');
    expect(Object.values(firstSnapshot.dispatchDiagnostics).every(
      (entry) => entry.status === 'missing' && entry.runId === null,
    )).toBe(true);
    expect(snapshots.at(-1)).toEqual(result);
    expect(JSON.parse(fs.readFileSync(checkpointPath, 'utf8'))).toEqual(result);
    expect(dispatched).toHaveLength(GROUP_IDS.length);
    expect(dispatched.every(({ inputs }) => inputs.site_code_commit === siteCodeCommit)).toBe(true);
  });

  it('dispatches exactly the group set discovered from the contract', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-discovered-wave-'));
    tempRoots.push(root);
    const discoveredGroups = ['01', '02', '03'];
    const dispatched: any[] = [];
    const result = await runCrawlerGenerationDispatchWave({
      generationToken,
      siteCodeCommit,
      corpusCodeCommit,
      shadowReady: true,
      groupIds: discoveredGroups,
      checkpointPath: path.join(root, 'checkpoint.json'),
      delayMs: 0,
      dispatch: async (input) => {
        dispatched.push(input);
        return { status: 'direct', runId: `run-${input.group}` };
      },
    });

    expect(dispatched.map(({ group, workflowFile }) => [group, workflowFile])).toEqual([
      ['01', 'crawler-group-01.yml'],
      ['02', 'crawler-group-02.yml'],
      ['03', 'crawler-group-03.yml'],
    ]);
    expect(Object.keys(result.groups)).toEqual(discoveredGroups);
    expect(Object.keys(result.dispatchDiagnostics)).toEqual(discoveredGroups);
  });

  it('classifies all 24 hydrated authoritative IDs deterministically in the final checkpoint', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-hydrated-wave-'));
    tempRoots.push(root);
    let nextRunId = 12_000;
    let postCalls = 0;
    const groupsByRunId = new Map<number, string>();
    const getCallsByRunId = new Map<number, number>();
    const request = vi.fn(async (input: any) => {
      if (input.method === 'POST') {
        postCalls += 1;
        nextRunId += 1;
        groupsByRunId.set(nextRunId, String(postCalls).padStart(2, '0'));
        return {
          status: 200,
          body: {
            workflow_run_id: nextRunId,
            run_url: `https://api.github.com/repos/${repository}/actions/runs/${nextRunId}`,
            html_url: `https://github.com/${repository}/actions/runs/${nextRunId}`,
          },
        };
      }
      expect(input.path).not.toContain('/actions/runs?');
      const runId = Number(input.path.split('/').at(-1));
      const group = groupsByRunId.get(runId);
      if (!group) throw new Error(`unbound test run ${runId}`);
      const getCalls = (getCallsByRunId.get(runId) ?? 0) + 1;
      getCallsByRunId.set(runId, getCalls);
      const run = boundRun(group, runId, corpusCodeCommit);
      return {
        status: 200,
        body: getCalls <= 4 ? { ...run, display_title: run.name, path: null } : run,
      };
    });

    const checkpoint = await runCrawlerGenerationDispatchWave({
      generationToken,
      siteCodeCommit,
      corpusCodeCommit,
      shadowReady: true,
      checkpointPath: path.join(root, 'checkpoint.json'),
      delayMs: 0,
      dispatch: ({ group, workflowFile, inputs }: any) => dispatchWorkflowOnce({
        repository,
        workflowFile,
        group,
        generationToken,
        corpusCodeCommit,
        inputs,
        request,
        allowReconciliation: false,
        sleep: async () => {},
      }),
    });

    expect(postCalls).toBe(GROUP_IDS.length);
    expect([...getCallsByRunId.values()]).toEqual(Array(GROUP_IDS.length).fill(5));
    expect(checkpoint.dispatchDiagnostics).toEqual(Object.fromEntries(GROUP_IDS.map((group, index) => [
      group, { status: 'direct', runId: String(12_001 + index) },
    ])));
    expect(GROUP_IDS.map((group) => checkpoint.groups[group].runId)).toEqual(
      GROUP_IDS.map((_, index) => String(12_001 + index)),
    );
  });

  it('blocks crawler dispatch when the preflight contract is incomplete', () => {
    const observer = Buffer.from('observer-workflow\n');
    const contract = {
      schemaVersion: 1,
      artifactCount: GROUP_IDS.length + 1,
      observerCount: 1,
      crawlerGeneration: { mode: 'shadow', dispatchesTranslation: false },
      observers: [{
        source: 'observers/workflows/crawler-generation-observer-shadow.yml',
        target: '.github/workflows/crawler-generation-observer-shadow.yml',
        sha256: '0'.repeat(64),
      }],
    };
    expect(evaluateCrawlerGenerationPreflight({
      corpusCodeCommit,
      localContract: contract,
      remoteContract: structuredClone(contract),
      localObserver: observer,
      remoteObserver: observer,
      remoteArtifacts: groupArtifactFixture(),
      remoteWorkflow: { state: 'active', path: '.github/workflows/crawler-generation-observer-shadow.yml' },
    })).toMatchObject({ ready: false, dispatchMode: 'blocked' });
  });

  it('fails malformed observer schemas closed instead of throwing', () => {
    const observer = Buffer.from('observer-workflow\n');
    const contract = preflightFixture(observer);
    const remoteArtifacts = groupArtifactFixture();
    const malformed = { ...contract, observers: { find: 'not-a-function' } };
    expect(evaluateCrawlerGenerationPreflight({
      corpusCodeCommit,
      localContract: malformed,
      remoteContract: structuredClone(malformed),
      localObserver: observer,
      remoteObserver: observer,
      remoteArtifacts,
      remoteWorkflow: { state: 'active', path: '.github/workflows/crawler-generation-observer-shadow.yml' },
    })).toMatchObject({ ready: false, dispatchMode: 'blocked' });
  });

  it('keeps canonical contract failures on the blocking diagnostic path', () => {
    const observer = Buffer.from('observer-workflow\n');
    const remoteArtifacts = groupArtifactFixture();
    const contract = preflightFixture(observer, remoteArtifacts);
    const malformed = structuredClone(contract);
    // A non-coercible artifact name makes the comparator itself throw. The
    // diagnostic guard must absorb that throw, not only a later canonicalJson
    // failure, so the caller can still report blocked and clean up normally.
    malformed.artifacts[0].file = Symbol('invalid-artifact-file');

    const result = evaluateCrawlerGenerationPreflight({
      corpusCodeCommit,
      localContract: malformed,
      remoteContract: malformed,
      localObserver: observer,
      remoteObserver: observer,
      remoteArtifacts,
      remoteWorkflow: { state: 'active', path: '.github/workflows/crawler-generation-observer-shadow.yml' },
    });

    expect(result).toMatchObject({ ready: false, dispatchMode: 'blocked', warnings: [] });
    expect(result.reasons).toContain('contract_invalid');
  });

  it('reports missing preflight API configuration as a blocking infrastructure failure', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-preflight-output-'));
    tempRoots.push(root);
    const output = path.join(root, 'preflight.env');
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await expect(runCrawlerGenerationDispatchCli([
      'preflight', '--contract', 'not-read.json', '--observer', 'not-read.yml',
    ], { GITHUB_OUTPUT: output }, async () => 'fixture-token')).resolves.toEqual({
      ready: false,
      dispatchMode: 'blocked',
      corpusCodeCommit: null,
      reasons: ['preflight_infrastructure_error'],
      diagnostic: { stage: 'github_requester', code: 'configuration_invalid' },
    });
    expect(process.exitCode).toBe(1);
    expect(fs.readFileSync(output, 'utf8')).toContain('reasons=preflight_infrastructure_error');
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(
      'crawler generation preflight blocked (mode=blocked, reasons=preflight_infrastructure_error)',
    ));
  });

  it.each([
    ['/git/ref/heads/main', 'corpus_ref', 'corpus_commit_response_invalid', 404],
    ['/generator/data/crawler-cross-repo-contract.json?', 'corpus_contract', 'contents_response_invalid', 404],
    ['/contents/.github/workflows/crawler-generation-observer-shadow.yml?', 'corpus_observer', 'contents_response_invalid', 404],
    ['/contents/.github/workflows/crawler-group-01.yml?', 'corpus_group_workflow', 'contents_response_invalid', 404],
    ['/actions/workflows/crawler-generation-observer-shadow.yml', 'corpus_observer_workflow', 'workflow_response_invalid', 404],
    ['/git/ref/heads/main', 'corpus_ref', 'corpus_commit_response_invalid', 429],
    ['/git/ref/heads/main', 'corpus_ref', 'response_too_large', null],
  ])('diagnoses a failed GET at %s with %s/%s (status %s) without exposing the response', async (failedPath, stage, code, status) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-preflight-diagnostic-'));
    tempRoots.push(root);
    const observer = Buffer.from('observer-workflow\n');
    const artifacts = groupArtifactFixture();
    const contract = preflightFixture(observer, artifacts);
    const contractPath = path.join(root, 'contract.json');
    const observerPath = path.join(root, 'observer.yml');
    const report = path.join(root, 'preflight.json');
    const output = path.join(root, 'preflight.env');
    fs.writeFileSync(contractPath, JSON.stringify(contract));
    fs.writeFileSync(observerPath, observer);
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const untrusted = 'sensitive-response-fixture';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const parsed = new URL(String(url));
      const pathname = parsed.pathname + parsed.search;
      if (pathname.includes(failedPath)) {
        if (status === null) return new Response(null, { headers: { 'content-length': '1048577' } });
        return new Response(JSON.stringify({ message: untrusted }), {
          status,
          headers: { 'retry-after': '0', 'x-ratelimit-remaining': untrusted, 'x-ratelimit-reset': untrusted },
        });
      }
      const response = preflightResponse({ path: pathname }, contract, observer, artifacts);
      return new Response(JSON.stringify(response.body), { status: response.status });
    });

    const result = await runCrawlerGenerationDispatchCli([
      'preflight', '--contract', contractPath, '--observer', observerPath,
    ], {
      GITHUB_API_URL: 'https://github.example.com',
      GENERATION_PREFLIGHT_OUTPUT: report,
      GITHUB_OUTPUT: output,
    }, async () => 'private-pat-fixture');

    expect(result).toEqual({
      ready: false, dispatchMode: 'blocked', corpusCodeCommit: null,
      reasons: ['preflight_infrastructure_error'],
      diagnostic: { stage, code, ...(status === null ? {} : { status }) },
    });
    expect(JSON.parse(fs.readFileSync(report, 'utf8'))).toEqual(result);
    expect(process.exitCode).toBe(1);
    expect(fetchMock).toHaveBeenCalled();
    expect(fetchMock.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true);
    const logged = [stdout.mock.calls, stderr.mock.calls, fs.readFileSync(report, 'utf8'), fs.readFileSync(output, 'utf8')].flat(2).join(' ');
    expect(logged).not.toContain(untrusted);
    expect(logged).not.toContain('private-pat-fixture');
    expect(logged).toContain(stage);
  });

  it('reports credential errors without copying an untrusted exception', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const marker = 'private-credential-error-fixture';
    const result = await runCrawlerGenerationDispatchCli([
      'preflight', '--contract', 'not-read.json', '--observer', 'not-read.yml',
    ], { GITHUB_API_URL: 'https://github.example.com' }, async () => {
      throw new Error(marker);
    });
    expect(result).toMatchObject({
      ready: false,
      diagnostic: { stage: 'corpus_credentials', code: 'credentials_unavailable' },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect([...stdout.mock.calls, ...stderr.mock.calls].flat().join(' ')).not.toContain(marker);
  });

  it('reports the declared corpus pause as a state, and every other credential failure as blocked', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const args = ['preflight', '--contract', 'not-read.json', '--observer', 'not-read.yml'];
    const env = { GITHUB_API_URL: 'https://github.example.com' };
    const previousExitCode = process.exitCode;
    try {
      process.exitCode = undefined;
      // The default credential reader: the pause is on in the repository.
      const paused = await runCrawlerGenerationDispatchCli(args, env);
      expect(paused).toMatchObject({ ready: false, dispatchMode: 'paused', reasons: ['corpus_paused'] });
      expect(process.exitCode).toBeUndefined();
      expect(stderr.mock.calls.flat().join(' ')).not.toContain('::error::');

      const blocked = await runCrawlerGenerationDispatchCli(args, env, async () => { throw new Error('no credentials'); });
      expect(blocked).toMatchObject({ ready: false, dispatchMode: 'blocked', reasons: ['preflight_infrastructure_error'] });
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it('keeps local JSON, remote JSON and transport failures distinct', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-preflight-failure-kind-'));
    tempRoots.push(root);
    const contractPath = path.join(root, 'contract.json');
    const observerPath = path.join(root, 'observer.yml');
    const request = vi.fn<(input: { path: string }) => Promise<{ status: number; body: unknown }>>();
    const sleep = vi.fn(async () => {});
    const options = { request, contractPath, observerPath, sleep };
    fs.writeFileSync(contractPath, '{');
    await expect(runPreflight(options)).rejects.toMatchObject({
      diagnostic: { stage: 'local_contract', code: 'invalid_json' },
    });
    expect(request).not.toHaveBeenCalled();

    const observer = Buffer.from('observer-workflow\n');
    const artifacts = groupArtifactFixture();
    const contract = preflightFixture(observer, artifacts);
    fs.writeFileSync(contractPath, JSON.stringify(contract));
    fs.writeFileSync(observerPath, observer);
    request.mockImplementation(async (input) => {
      const response = preflightResponse(input, contract, observer, artifacts);
      return input.path.includes('/generator/data/crawler-cross-repo-contract.json?')
        ? { status: 200, body: { encoding: 'base64', content: Buffer.from('{').toString('base64') } }
        : response;
    });
    await expect(runPreflight(options)).rejects.toMatchObject({
      diagnostic: { stage: 'corpus_contract', code: 'invalid_json' },
    });

    request.mockReset().mockRejectedValue(new Error('transport-error-fixture'));
    await expect(runPreflight(options)).rejects.toMatchObject({
      diagnostic: { stage: 'corpus_ref', code: 'request_failed' },
    });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('rejects a not-ready canonical dispatch before creating a checkpoint or sending a POST', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-blocked-'));
    tempRoots.push(root);
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const checkpointPath = path.join(root, 'crawler-generation-dispatch', 'checkpoint.json');
    await expect(runCrawlerGenerationDispatchCli([
      'dispatch-groups',
      '--generation-token', generationToken,
      '--site-code-commit', siteCodeCommit,
      '--corpus-code-commit', corpusCodeCommit,
      '--shadow-ready', 'false',
      '--delay-seconds', '10',
      '--failure-tolerance', '2',
      '--dry-run', 'false',
      '--contract', path.join(process.cwd(), '.github/corpus-workflows/contract.json'),
      '--repository', process.cwd(),
      '--runner-temp', root,
      '--checkpoint', checkpointPath,
    ], {})).rejects.toThrow('crawler_generation_preflight_not_ready');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fs.existsSync(checkpointPath)).toBe(false);
  });

  it('rejects a sentinel checkpoint whose group set differs from the discovered contract', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-sentinel-contract-'));
    tempRoots.push(root);
    const checkpointPath = path.join(root, 'crawler-generation-dispatch', 'checkpoint.json');
    fs.mkdirSync(path.dirname(checkpointPath), { recursive: true });
    fs.writeFileSync(checkpointPath, JSON.stringify(createCrawlerGenerationSentinel({
      generationToken,
      siteCodeCommit,
      corpusCodeCommit,
      groupRunIds: { '01': '7001', '02': '7002' },
    }, ['01', '02'])));

    await expect(runCrawlerGenerationDispatchCli([
      'dispatch-sentinel',
      '--generation-token', generationToken,
      '--contract', path.join(process.cwd(), '.github/corpus-workflows/contract.json'),
      '--repository', process.cwd(),
      '--runner-temp', root,
      '--checkpoint', checkpointPath,
    ], {})).rejects.toThrow('Invalid crawler generation sentinel checkpoint');
  });

  it('aborts a ref-pin failure before the first crawler-group dispatch POST', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-ref-failure-'));
    tempRoots.push(root);
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/git/matching-refs/heads/')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (init?.method === 'GET' && url.includes('/git/ref/heads/')) {
        return new Response(null, { status: 404 });
      }
      if (init?.method === 'POST' && url.endsWith('/git/refs')) {
        return new Response(JSON.stringify({ message: 'validation failed' }), { status: 422 });
      }
      throw new Error(`unexpected request ${init?.method} ${url}`);
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const checkpointPath = path.join(root, 'crawler-generation-dispatch', 'checkpoint.json');
    await expect(runCrawlerGenerationDispatchCli([
      'dispatch-groups',
      '--generation-token', generationToken,
      '--site-code-commit', siteCodeCommit,
      '--corpus-code-commit', corpusCodeCommit,
      '--shadow-ready', 'true',
      '--delay-seconds', '10',
      '--failure-tolerance', '2',
      '--dry-run', 'false',
      '--contract', path.join(process.cwd(), '.github/corpus-workflows/contract.json'),
      '--repository', process.cwd(),
      '--runner-temp', root,
      '--checkpoint', checkpointPath,
    ], {
      GITHUB_API_URL: 'https://api.github.test',
    }, async () => 'test-token')).rejects.toThrow('crawler_generation_ref_pin_failed');
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/actions/workflows/')))
      .toHaveLength(0);
    expect(fs.existsSync(checkpointPath)).toBe(false);
  });

  it('retries a transient transport exception on the ref-pin read instead of treating it as a real conflict (#7150 item 1)', async () => {
    let getAttempts = 0;
    const request = vi.fn(async (input: any) => {
      if (input.method === 'GET') {
        getAttempts += 1;
        if (getAttempts === 1) throw new Error('fetch failed');
        return { status: 404 };
      }
      if (input.method === 'POST') {
        return {
          status: 201,
          body: { ref: `refs/heads/${dispatchRef}`, object: { type: 'commit', sha: corpusCodeCommit } },
        };
      }
      throw new Error(`unexpected method ${input.method}`);
    });
    await expect(ensureCrawlerGenerationDispatchRef({
      request, generationToken, corpusCodeCommit, sleep: async () => {},
    })).resolves.toBe(dispatchRef);
    expect(getAttempts).toBe(2);
  });

  it('retries a transient transport exception on the ref-pin create before giving up (#7150 item 1)', async () => {
    let postAttempts = 0;
    const request = vi.fn(async (input: any) => {
      if (input.method === 'GET') return { status: 404 };
      if (input.method === 'POST') {
        postAttempts += 1;
        if (postAttempts === 1) throw new Error('fetch failed');
        return {
          status: 201,
          body: { ref: `refs/heads/${dispatchRef}`, object: { type: 'commit', sha: corpusCodeCommit } },
        };
      }
      throw new Error(`unexpected method ${input.method}`);
    });
    await expect(ensureCrawlerGenerationDispatchRef({
      request, generationToken, corpusCodeCommit, sleep: async () => {},
    })).resolves.toBe(dispatchRef);
    expect(postAttempts).toBe(2);
  });

  it('still raises crawler_generation_ref_pin_failed once the transient-retry backoff is exhausted (#7150 item 1)', async () => {
    const request = vi.fn(async (input: any) => {
      if (input.method === 'GET') throw new Error('fetch failed');
      throw new Error(`unexpected method ${input.method}`);
    });
    await expect(ensureCrawlerGenerationDispatchRef({
      request, generationToken, corpusCodeCommit, sleep: async () => {},
    })).rejects.toThrow('crawler_generation_ref_pin_failed');
    expect(request).toHaveBeenCalledTimes(DISPATCH_REF_CONFLICT_BACKOFF_MS.length + 1);
  });

  it('sets process.exitCode without throwing when per-group failures exceed failureTolerance (#7150 item 2)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-under-dispatch-'));
    tempRoots.push(root);
    const checkpointPath = path.join(root, 'crawler-generation-dispatch', 'checkpoint.json');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init: any) => {
      const url = String(input);
      if (url.includes('/git/matching-refs/heads/')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (init?.method === 'GET' && url.includes('/git/ref/heads/')) {
        return new Response(JSON.stringify({
          ref: `refs/heads/${dispatchRef}`,
          object: { type: 'commit', sha: corpusCodeCommit },
        }), { status: 200 });
      }
      if (init?.method === 'POST' && url.includes('/dispatches')) {
        return new Response(null, { status: 404 });
      }
      throw new Error(`unexpected request ${init?.method} ${url}`);
    });
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    vi.useFakeTimers();
    try {
      const pending = runCrawlerGenerationDispatchCli([
        'dispatch-groups',
        '--generation-token', generationToken,
        '--site-code-commit', siteCodeCommit,
        '--corpus-code-commit', corpusCodeCommit,
        '--shadow-ready', 'true',
        '--delay-seconds', '10',
        '--failure-tolerance', '2',
        '--dry-run', 'false',
        '--contract', path.join(process.cwd(), '.github/corpus-workflows/contract.json'),
        '--repository', process.cwd(),
        '--runner-temp', root,
        '--checkpoint', checkpointPath,
      ], {
        GITHUB_API_URL: 'https://api.github.test',
      }, async () => 'test-token');
      await vi.advanceTimersByTimeAsync(GROUP_IDS.length * 10_000);
      const result = await pending;
      expect(Object.values(result.dispatchDiagnostics).every(
        (entry: any) => entry.status === 'rejected',
      )).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    // Under-dispatch resolves the promise normally (no throw) — the reporter's
    // `if: failure()` step relies on this exit code, not a rejected promise, to fire.
    expect(process.exitCode).toBe(1);
  });
});

// The 05 Dec 2026 21:00Z wave found the corpus PAT at remaining=0 with the reset
// 14 minutes away: reads were saved by the fallback token, the ref-pin POST was
// not, and no group was dispatched.
describe('corpus PAT bucket exhausted before and during the wave', () => {
  const T0 = Date.UTC(2026, 11, 5, 21, 1, 0);
  const resetIn = (seconds: number) => Math.floor((T0 + seconds * 1_000) / 1_000);
  const rateLimitBody = (remaining: number, resetEpoch: number) => ({
    status: 200,
    body: { resources: { core: { limit: 5000, remaining, used: 5000 - remaining, reset: resetEpoch } } },
  });
  const harness = (maxWaitSeconds = RATE_LIMIT_MAX_WAIT_SECONDS) => {
    let clock = T0;
    const sleeps: number[] = [];
    const logs: string[] = [];
    const waiter = createRateLimitWaiter({
      maxWaitMs: maxWaitSeconds * 1_000,
      now: () => clock,
      sleep: async (ms: number) => { sleeps.push(ms); clock += ms; },
      log: (line: string) => logs.push(line),
    });
    return { waiter, sleeps, logs, advance: (ms: number) => { clock += ms; } };
  };
  const pinned = { status: 201, body: { ref: `refs/heads/${dispatchRef}`, object: { type: 'commit', sha: corpusCodeCommit } } };
  const quota403 = (extra: Record<string, unknown> = {}) => ({
    status: 403,
    body: { message: 'API rate limit exceeded for user ID 1.' },
    retryAfter: null,
    rateLimitRemaining: '0',
    rateLimitReset: String(resetIn(14 * 60)),
    ...extra,
  });

  describe('pre-wave check (GET /rate_limit)', () => {
    it('does not wait when the bucket has enough requests left', async () => {
      const { waiter, sleeps } = harness();
      const request = vi.fn(async () => rateLimitBody(RATE_LIMIT_MIN_REMAINING, resetIn(3_000)));
      await expect(waitForRateLimitBudget({ request, waiter })).resolves.toMatchObject({ status: 'ok' });
      expect(sleeps).toEqual([]);
      // Free read, never routed to the fallback token (it would describe another bucket).
      expect(request).toHaveBeenCalledWith(expect.objectContaining({
        method: 'GET', path: '/rate_limit', readFallback: false,
      }));
    });

    it('waits until the reset plus a margin, then proceeds', async () => {
      const { waiter, sleeps, logs } = harness();
      const request = vi.fn(async () => rateLimitBody(0, resetIn(14 * 60)));
      await expect(waitForRateLimitBudget({ request, waiter })).resolves.toMatchObject({ status: 'waited' });
      expect(sleeps).toEqual([14 * 60_000 + RATE_LIMIT_RESET_MARGIN_MS]);
      expect(request).toHaveBeenCalledTimes(1);
      expect(logs.join('\n')).toMatch(/waiting 845s for the reset/);
    });

    it('fails explicitly, without sleeping, when the reset is beyond the maximum wait', async () => {
      const { waiter, sleeps, logs } = harness(20 * 60);
      const request = vi.fn(async () => rateLimitBody(7, resetIn(45 * 60)));
      await expect(waitForRateLimitBudget({ request, waiter }))
        .rejects.toThrow('crawler_generation_rate_limit_reset_too_far');
      expect(sleeps).toEqual([]);
      expect(logs.join('\n')).toMatch(/::error::.*exceeds the remaining wait budget of 1200s/);
    });

    it.each([
      ['a failed request', async () => { throw new Error('fetch failed'); }],
      ['a non-200 answer', async () => ({ status: 500, body: null })],
      ['a body without the core bucket', async () => ({ status: 200, body: { resources: {} } })],
      ['an empty remaining that Number() would read as 0', async () => rateLimitBody('' as any, resetIn(45 * 60))],
      ['a null remaining', async () => rateLimitBody(null as any, resetIn(45 * 60))],
      ['a low bucket with a null reset (not 1970)', async () => rateLimitBody(0, null as any)],
      ['a low bucket with an empty reset', async () => rateLimitBody(0, '' as any)],
    ])('never blocks the wave on %s', async (_label, request) => {
      const { waiter, sleeps } = harness();
      await expect(waitForRateLimitBudget({ request: vi.fn(request), waiter }))
        .resolves.toMatchObject({ status: 'unknown' });
      expect(sleeps).toEqual([]);
    });

    it('parses the configurable limits and ignores garbage', () => {
      expect(resolveRateLimitMaxWaitMs('900')).toBe(900_000);
      expect(resolveRateLimitMaxWaitMs(undefined)).toBe(RATE_LIMIT_MAX_WAIT_SECONDS * 1_000);
      expect(resolveRateLimitMaxWaitMs('abc')).toBe(RATE_LIMIT_MAX_WAIT_SECONDS * 1_000);
      expect(resolveRateLimitMaxWaitMs('999999')).toBe(3_000_000);
      expect(resolveRateLimitMinRemaining('120')).toBe(120);
      expect(resolveRateLimitMinRemaining('-1')).toBe(RATE_LIMIT_MIN_REMAINING);
    });
  });

  describe('ref-pin POST refused for quota', () => {
    it('waits for x-ratelimit-reset and succeeds on the single retry', async () => {
      const { waiter, sleeps } = harness();
      let posts = 0;
      const request = vi.fn(async (input: any) => {
        if (input.method === 'GET') return { status: 404, body: null };
        posts += 1;
        return posts === 1 ? quota403() : pinned;
      });
      await expect(ensureCrawlerGenerationDispatchRef({
        request, generationToken, corpusCodeCommit, sleep: async () => {}, rateLimitWaiter: waiter,
      })).resolves.toBe(dispatchRef);
      expect(posts).toBe(2);
      expect(sleeps).toEqual([14 * 60_000 + RATE_LIMIT_RESET_MARGIN_MS]);
      // read, refused POST, re-read before the retry, retry
      expect(request.mock.calls.map(([input]) => input.method)).toEqual(['GET', 'POST', 'GET', 'POST']);
    });

    it('prefers Retry-After (secondary limit) over the primary reset', async () => {
      const { waiter, sleeps } = harness();
      let posts = 0;
      const request = vi.fn(async (input: any) => {
        if (input.method === 'GET') return { status: 404, body: null };
        posts += 1;
        return posts === 1
          ? quota403({ retryAfter: '30', rateLimitRemaining: '4000', rateLimitReset: String(resetIn(3_000)) })
          : pinned;
      });
      await expect(ensureCrawlerGenerationDispatchRef({
        request, generationToken, corpusCodeCommit, sleep: async () => {}, rateLimitWaiter: waiter,
      })).resolves.toBe(dispatchRef);
      expect(sleeps).toEqual([30_000 + RATE_LIMIT_RESET_MARGIN_MS]);
    });

    it('treats a 429 like a quota refusal', async () => {
      const { waiter, sleeps } = harness();
      let posts = 0;
      const request = vi.fn(async (input: any) => {
        if (input.method === 'GET') return { status: 404, body: null };
        posts += 1;
        return posts === 1 ? { status: 429, body: null, retryAfter: '10', rateLimitRemaining: null, rateLimitReset: null } : pinned;
      });
      await expect(ensureCrawlerGenerationDispatchRef({
        request, generationToken, corpusCodeCommit, sleep: async () => {}, rateLimitWaiter: waiter,
      })).resolves.toBe(dispatchRef);
      expect(sleeps).toEqual([10_000 + RATE_LIMIT_RESET_MARGIN_MS]);
    });

    it('is a success without a second POST when the same-SHA ref exists after the wait', async () => {
      const { waiter } = harness();
      let reads = 0;
      const request = vi.fn(async (input: any) => {
        if (input.method === 'GET') {
          reads += 1;
          return reads === 1 ? { status: 404, body: null } : { ...pinned, status: 200 };
        }
        return quota403();
      });
      await expect(ensureCrawlerGenerationDispatchRef({
        request, generationToken, corpusCodeCommit, sleep: async () => {}, rateLimitWaiter: waiter,
      })).resolves.toBe(dispatchRef);
      expect(request.mock.calls.filter(([input]) => input.method === 'POST')).toHaveLength(1);
    });

    it('is terminal when the ref exists after the wait with another SHA', async () => {
      const { waiter } = harness();
      let reads = 0;
      const request = vi.fn(async (input: any) => {
        if (input.method === 'GET') {
          reads += 1;
          return reads === 1
            ? { status: 404, body: null }
            : { status: 200, body: { ref: `refs/heads/${dispatchRef}`, object: { type: 'commit', sha: 'c'.repeat(40) } } };
        }
        return quota403();
      });
      await expect(ensureCrawlerGenerationDispatchRef({
        request, generationToken, corpusCodeCommit, sleep: async () => {}, rateLimitWaiter: waiter,
      })).rejects.toThrow('crawler_generation_ref_pin_failed');
      expect(request.mock.calls.filter(([input]) => input.method === 'POST')).toHaveLength(1);
    });

    it('fails explicitly, with no wait and a single POST, when the reset is beyond the maximum', async () => {
      const { waiter, sleeps, logs } = harness(20 * 60);
      const request = vi.fn(async (input: any) => (
        input.method === 'GET' ? { status: 404, body: null } : quota403({ rateLimitReset: String(resetIn(40 * 60)) })
      ));
      await expect(ensureCrawlerGenerationDispatchRef({
        request, generationToken, corpusCodeCommit, sleep: async () => {}, rateLimitWaiter: waiter,
      })).rejects.toThrow('crawler_generation_ref_pin_failed');
      expect(sleeps).toEqual([]);
      expect(request.mock.calls.filter(([input]) => input.method === 'POST')).toHaveLength(1);
      expect(logs.join('\n')).toMatch(/::error::.*generation ref pin.*exceeds the remaining wait budget/);
    });

    it('retries only once: a second refusal is the verdict', async () => {
      const { waiter, sleeps } = harness();
      const request = vi.fn(async (input: any) => (
        input.method === 'GET' ? { status: 404, body: null } : quota403()
      ));
      await expect(ensureCrawlerGenerationDispatchRef({
        request, generationToken, corpusCodeCommit, sleep: async () => {}, rateLimitWaiter: waiter,
      })).rejects.toThrow('crawler_generation_ref_pin_failed');
      expect(request.mock.calls.filter(([input]) => input.method === 'POST')).toHaveLength(2);
      expect(sleeps).toHaveLength(1);
    });

    it.each([
      ['a permission 403', { status: 403, body: { message: 'Resource not accessible by personal access token' }, retryAfter: null, rateLimitRemaining: '4000', rateLimitReset: null }],
      ['a 422 validation error', { status: 422, body: { message: 'Object does not exist' }, retryAfter: null }],
      ['a 500', { status: 500, body: null }],
    ])('does not wait or retry on %s', async (_label, answer) => {
      const { waiter, sleeps } = harness();
      const request = vi.fn(async (input: any) => (input.method === 'GET' ? { status: 404, body: null } : answer));
      await expect(ensureCrawlerGenerationDispatchRef({
        request, generationToken, corpusCodeCommit, sleep: async () => {}, rateLimitWaiter: waiter,
      })).rejects.toThrow('crawler_generation_ref_pin_failed');
      expect(sleeps).toEqual([]);
      expect(request.mock.calls.filter(([input]) => input.method === 'POST')).toHaveLength(1);
    });

    it('does not retry a quota refusal when no waiter is supplied (previous behaviour)', async () => {
      const request = vi.fn(async (input: any) => (input.method === 'GET' ? { status: 404, body: null } : quota403()));
      await expect(ensureCrawlerGenerationDispatchRef({
        request, generationToken, corpusCodeCommit, sleep: async () => {},
      })).rejects.toThrow('crawler_generation_ref_pin_failed');
      expect(request.mock.calls.filter(([input]) => input.method === 'POST')).toHaveLength(1);
    });
  });

  it('shares one wait budget between the pre-wave check and the pin retry', async () => {
    const { waiter, sleeps } = harness(20 * 60);
    await waitForRateLimitBudget({
      request: vi.fn(async () => rateLimitBody(0, resetIn(14 * 60))), waiter,
    });
    const request = vi.fn(async (input: any) => (
      input.method === 'GET' ? { status: 404, body: null } : quota403({ rateLimitReset: String(resetIn(14 * 60 + 14 * 60)) })
    ));
    await expect(ensureCrawlerGenerationDispatchRef({
      request, generationToken, corpusCodeCommit, sleep: async () => {}, rateLimitWaiter: waiter,
    })).rejects.toThrow('crawler_generation_ref_pin_failed');
    expect(sleeps).toHaveLength(1);
  });

  it('derives the retry instant from the answer headers', () => {
    expect(rateLimitRetryAtMs({ retryAfter: '12' }, T0)).toBe(T0 + 12_000);
    expect(rateLimitRetryAtMs({ rateLimitReset: '1796505310' }, T0)).toBe(1_796_505_310_000);
    expect(rateLimitRetryAtMs({ retryAfter: '0', rateLimitReset: '1796505310' }, T0)).toBe(1_796_505_310_000);
    expect(rateLimitRetryAtMs({ retryAfter: null, rateLimitReset: null }, T0)).toBeNull();
    expect(rateLimitRetryAtMs({ rateLimitReset: 'soon' }, T0)).toBeNull();
  });

  it('dispatch-groups touches the corpus only after the reset of a drained PAT', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-rate-wait-'));
    tempRoots.push(root);
    const urls: string[] = [];
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const resetEpoch = Math.floor((T0 + 14 * 60_000) / 1_000);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init: any) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith('/rate_limit')) {
        return new Response(JSON.stringify(rateLimitBody(0, resetEpoch).body), { status: 200 });
      }
      if (url.includes('/git/matching-refs/heads/')) return new Response('[]', { status: 200 });
      if (init?.method === 'GET' && url.includes('/git/ref/heads/')) {
        return new Response(JSON.stringify(pinned.body), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const pending = runCrawlerGenerationDispatchCli([
        'dispatch-groups',
        '--generation-token', generationToken,
        '--site-code-commit', siteCodeCommit,
        '--corpus-code-commit', corpusCodeCommit,
        '--shadow-ready', 'true',
        '--delay-seconds', '10',
        '--failure-tolerance', '25',
        '--dry-run', 'false',
        '--contract', path.join(process.cwd(), '.github/corpus-workflows/contract.json'),
        '--repository', process.cwd(),
        '--runner-temp', root,
        '--checkpoint', path.join(root, 'crawler-generation-dispatch', 'checkpoint.json'),
      ], { GITHUB_API_URL: 'https://api.github.test' }, async () => 'test-token');
      await vi.advanceTimersByTimeAsync(13 * 60_000);
      expect(urls.map((url) => new URL(url).pathname)).toEqual(['/rate_limit']);
      await vi.advanceTimersByTimeAsync(2 * 60_000 + GROUP_IDS.length * 10_000);
      await pending;
    } finally {
      vi.useRealTimers();
    }
    expect(urls.length).toBeGreaterThan(1);
    expect(stderr.mock.calls.map(([line]) => String(line)).join('')).toMatch(/waiting 845s for the reset/);
  });

  describe('requester', () => {
    it('exposes the quota headers of a refused write for the retry decision', async () => {
      const fetchImpl = vi.fn(async () => new Response(
        JSON.stringify({ message: 'API rate limit exceeded' }),
        { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1796505310' } },
      ));
      const request = createGitHubActionsRequester({
        apiUrl: 'https://api.github.test', token: 'pat', readFallbackToken: 'read-token', fetchImpl,
      });
      await expect(request({ method: 'POST', path: '/repos/x/y/git/refs', body: {} })).resolves.toMatchObject({
        status: 403, rateLimitRemaining: '0', rateLimitReset: '1796505310',
      });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('keeps the read fallback out of a request that opts out of it', async () => {
      const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(
        JSON.stringify({ message: 'API rate limit exceeded' }),
        { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1796505310' } },
      ));
      const request = createGitHubActionsRequester({
        apiUrl: 'https://api.github.test', token: 'pat', readFallbackToken: 'read-token', fetchImpl,
      });
      await expect(request({ method: 'GET', path: '/rate_limit', readFallback: false }))
        .resolves.toMatchObject({ status: 403 });
      expect(fetchImpl.mock.calls.map(([, init]) => (init?.headers as Record<string, string>).authorization))
        .toEqual(['Bearer pat']);
    });
  });
});
