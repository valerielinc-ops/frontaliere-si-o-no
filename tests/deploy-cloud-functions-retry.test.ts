import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildFirebaseDeleteFunctionArgs,
  buildFirebaseDeployArgs,
  buildFirebaseFunctionsListArgs,
  chunkFunctionNames,
  FIREBASE_FUNCTIONS_CODEBASES,
  FIREBASE_FUNCTIONS_CODEBASE,
  FIREBASE_DEPLOY_ARGS,
  FUNCTION_NAMES,
  isFirebaseDeleteTargetNotFound,
  parseFirebaseFunctionsCodebases,
  parseFirebaseDeleteSuccessOutput,
  parseFirebaseFunctionsListOutput,
  parseFunctionNames,
  deployFunctions,
  reconcileRetiredFunctionTombstones,
  RETIRED_FUNCTION_DELETE_ALLOWED_REGIONS,
  RETIRED_FUNCTION_TOMBSTONES,
  validateRetiredFunctionTombstones,
  isTransientFirebaseApiHtmlFailure,
  isTransientFirebaseFunctionListFailure,
  isTransientFirebaseQuotaFailure,
} from '../scripts/ci/deploy-cloud-functions-with-retry.mjs';

const TRANSIENT_FAILURE = [
  'Unable to parse JSON: SyntaxError: Unexpected token \'<\', "<!DOCTYPE "... is not valid JSON',
  'Failed to update function projects/frontaliere-ticino/locations/europe-west6/functions/createReaderCheckout',
].join('\n');

const RETIRED_TARGET = RETIRED_FUNCTION_TOMBSTONES[0];
const NO_RETIRED_TOMBSTONES = { retiredFunctionTombstones: [] };

function functionsListOutput(result: unknown) {
  return JSON.stringify({ status: 'success', result });
}

function retiredEndpoint(overrides: Record<string, unknown> = {}) {
  return {
    id: RETIRED_TARGET.name,
    region: RETIRED_TARGET.region,
    codebase: RETIRED_TARGET.codebase,
    ...overrides,
  };
}

describe('deploy-cloud-functions-with-retry', () => {
  it('accepts the real functions/index.js exports (a non-trigger export would fail the deploy)', () => {
    const names = parseFunctionNames(readFileSync('functions/index.js', 'utf8'));

    expect(names).toContain('jobsSourceRelay');
    expect(names).not.toContain('SOURCE_RELAY_INVOKER_SERVICE_ACCOUNT');
  });

  it('discovers every top-level trigger export and refuses unsupported exports', () => {
    expect(FUNCTION_NAMES).toContain('jobsSourceRelay');
    expect(FUNCTION_NAMES).toContain('purgeExpiredApplicationConciergeMetaAttribution');
    expect(new Set(FUNCTION_NAMES).size).toBe(FUNCTION_NAMES.length);
    expect(() => parseFunctionNames('export const helper = onHelper();')).toThrow(/partial deploy/u);
  });

  it('binds the retired export tombstone to the configured codebase and approved region', () => {
    expect(FIREBASE_FUNCTIONS_CODEBASES).toEqual([FIREBASE_FUNCTIONS_CODEBASE]);
    expect(parseFirebaseFunctionsCodebases(JSON.stringify({
      functions: { source: 'functions', codebase: FIREBASE_FUNCTIONS_CODEBASE },
    }))).toEqual([FIREBASE_FUNCTIONS_CODEBASE]);
    expect(RETIRED_FUNCTION_TOMBSTONES).toEqual([{
      codebase: FIREBASE_FUNCTIONS_CODEBASE,
      name: 'processCandidateProposalRefresh',
      region: 'europe-west6',
    }]);
    expect(RETIRED_FUNCTION_DELETE_ALLOWED_REGIONS).toContain(RETIRED_TARGET.region);
    expect(FUNCTION_NAMES).not.toContain(RETIRED_TARGET.name);
    expect(validateRetiredFunctionTombstones(RETIRED_FUNCTION_TOMBSTONES)).toHaveLength(1);
  });

  it('rejects tombstones with an exported name, another codebase, a non-allowlisted region, or a duplicate target', () => {
    expect(() => validateRetiredFunctionTombstones([RETIRED_TARGET], {
      functionNames: [RETIRED_TARGET.name],
    })).toThrow(/still exists in current exports/u);
    expect(() => validateRetiredFunctionTombstones([{
      ...RETIRED_TARGET,
      codebase: 'other-codebase',
    }])).toThrow(/does not match firebase.json/u);
    expect(() => validateRetiredFunctionTombstones([{
      ...RETIRED_TARGET,
      region: 'us-central1',
    }])).toThrow(/not allowlisted/u);
    expect(() => validateRetiredFunctionTombstones([RETIRED_TARGET, RETIRED_TARGET]))
      .toThrow(/Duplicate retired-function tombstone/u);
    expect(() => validateRetiredFunctionTombstones([{
      ...RETIRED_TARGET,
      note: 'not part of the tombstone contract',
    }])).toThrow(/Invalid retired-function tombstone fields/u);
    expect(() => validateRetiredFunctionTombstones([{
      ...RETIRED_TARGET,
      name: 'bad-name',
    }])).toThrow(/Invalid retired-function tombstone name/u);
    expect(() => validateRetiredFunctionTombstones([RETIRED_TARGET], {
      codebases: ['another-codebase'],
    })).toThrow(/codebase changed/u);
  });

  it('parses only a complete functions:list JSON envelope with owned endpoint identity fields', () => {
    expect(parseFirebaseFunctionsListOutput(functionsListOutput([retiredEndpoint()])))
      .toEqual([retiredEndpoint()]);
    expect(parseFirebaseFunctionsListOutput(functionsListOutput([]))).toEqual([]);
    expect(() => parseFirebaseFunctionsListOutput('warning\n{}')).toThrow(/json_invalid/u);
    expect(() => parseFirebaseFunctionsListOutput(JSON.stringify({ status: 'error', result: [] })))
      .toThrow(/result_invalid/u);
    expect(parseFirebaseFunctionsListOutput(functionsListOutput([{
      id: RETIRED_TARGET.name,
      region: RETIRED_TARGET.region,
    }]))).toEqual([{
      id: RETIRED_TARGET.name,
      region: RETIRED_TARGET.region,
      codebase: 'default',
    }]); // Firebase CLI maps missing codebase to its default codebase.
    expect(() => parseFirebaseFunctionsListOutput(functionsListOutput([{
      id: RETIRED_TARGET.name,
      region: RETIRED_TARGET.region,
      codebase: null,
    }]))).toThrow(/codebase_invalid/u);
    expect(() => parseFirebaseFunctionsListOutput(functionsListOutput([{ id: RETIRED_TARGET.name }])))
      .toThrow(/identity_invalid/u);
  });

  it('builds a region- and codebase-qualified delete selector', () => {
    expect(buildFirebaseFunctionsListArgs()).toEqual([
      'functions:list', '--project', 'frontaliere-ticino', '--json',
    ]);
    expect(buildFirebaseDeleteFunctionArgs(RETIRED_TARGET)).toEqual([
      'functions:delete', `${FIREBASE_FUNCTIONS_CODEBASE}:${RETIRED_TARGET.name}`,
      '--project', 'frontaliere-ticino', '--region', 'europe-west6', '--force', '--json',
    ]);
  });

  it('recognizes only the Firebase CLI exact filter-not-found response as idempotent', () => {
    expect(isFirebaseDeleteTargetNotFound(JSON.stringify({
      status: 'error',
      error: 'The specified filters do not match any existing functions in project frontaliere-ticino.',
    }))).toBe(true);
    expect(isFirebaseDeleteTargetNotFound(JSON.stringify({ status: 'error', error: 'HTTP 404 permission denied' })))
      .toBe(false);
    expect(isFirebaseDeleteTargetNotFound('not found')).toBe(false);
    expect(parseFirebaseDeleteSuccessOutput(JSON.stringify({ status: 'success' }))).toBe(true);
    expect(parseFirebaseDeleteSuccessOutput(JSON.stringify({ status: 'success', result: 2 }))).toBe(true);
    expect(() => parseFirebaseDeleteSuccessOutput(JSON.stringify({ status: 'success', error: null })))
      .toThrow(/delete_result_invalid/u);
    expect(() => parseFirebaseDeleteSuccessOutput(JSON.stringify({ status: 'success', error: 'denied' })))
      .toThrow(/delete_result_invalid/u);
    expect(() => parseFirebaseDeleteSuccessOutput(JSON.stringify({ status: 'error', error: 'denied' })))
      .toThrow(/delete_result_invalid/u);
    expect(() => parseFirebaseDeleteSuccessOutput('{"status":"success"'))
      .toThrow(/delete_result_invalid/u);
  });

  it('builds scoped Firebase targets without changing the deploy project or force mode', () => {
    expect(buildFirebaseDeployArgs(['firstFunction', 'secondFunction'])).toEqual([
      ...FIREBASE_DEPLOY_ARGS,
      '--only',
      `functions:${FIREBASE_FUNCTIONS_CODEBASE}:firstFunction,functions:${FIREBASE_FUNCTIONS_CODEBASE}:secondFunction`,
    ]);
  });

  it('keeps function batches bounded and covers every name exactly once', () => {
    const batches = chunkFunctionNames(['one', 'two', 'three', 'four', 'five'], 2);
    expect(batches).toEqual([
      ['one', 'two'],
      ['three', 'four'],
      ['five'],
    ]);
    expect(batches.flat()).toEqual(['one', 'two', 'three', 'four', 'five']);
  });

  it('recognizes only the observed HTML response parse failure', () => {
    expect(isTransientFirebaseApiHtmlFailure(TRANSIENT_FAILURE)).toBe(true);
    expect(isTransientFirebaseApiHtmlFailure('Error: permission denied')).toBe(false);
    expect(isTransientFirebaseApiHtmlFailure('Unable to parse JSON: unexpected token')).toBe(false);
  });

  it('recognizes quota exhaustion but not a generic IAM failure', () => {
    expect(isTransientFirebaseQuotaFailure([
      'HTTP Error: 429, Could not get Cloud Run service',
      "Quota exceeded for quota metric 'Read requests'",
    ].join('\n'))).toBe(true);
    expect(isTransientFirebaseQuotaFailure('Failed to set invoker: permission denied')).toBe(false);
    expect(isTransientFirebaseQuotaFailure('HTTP Error: 429 but no quota detail')).toBe(false);
  });

  it('recognizes the Firebase CLI project-list wrapper only for this project', () => {
    expect(isTransientFirebaseFunctionListFailure(
      'Error: Failed to list functions for frontaliere-ticino',
    )).toBe(true);
    expect(isTransientFirebaseFunctionListFailure(
      'Error: Failed to list functions for another-project',
    )).toBe(false);
    expect(isTransientFirebaseFunctionListFailure('Error: permission denied')).toBe(false);
  });

  it('retries the idempotent deploy once and returns success', async () => {
    const calls: Array<{ args: string[]; attempt: number }> = [];
    const waits: number[] = [];
    const result = await deployFunctions({
      ...NO_RETIRED_TOMBSTONES,
      run: async (args, attempt) => {
        calls.push({ args, attempt });
        return calls.length === 1
          ? { exitCode: 1, output: TRANSIENT_FAILURE }
          : { exitCode: 0, output: 'deploy succeeded' };
      },
      sleep: async (ms) => waits.push(ms),
      functionNames: ['createReaderCheckout'],
      batchDelayMs: 0,
      retryDelayMs: 17,
    });

    expect(result).toMatchObject({ exitCode: 0, attempts: 2 });
    expect(calls).toEqual([
      { args: buildFirebaseDeployArgs(['createReaderCheckout']), attempt: 1 },
      { args: buildFirebaseDeployArgs(['createReaderCheckout']), attempt: 2 },
    ]);
    expect(waits).toEqual([17]);
  });

  it('deploys each bounded batch in order and pauses only between batches', async () => {
    const calls: string[][] = [];
    const waits: number[] = [];
    const result = await deployFunctions({
      ...NO_RETIRED_TOMBSTONES,
      run: async (args) => {
        calls.push(args);
        return { exitCode: 0, output: 'deploy succeeded' };
      },
      sleep: async (ms) => waits.push(ms),
      functionNames: ['one', 'two', 'three'],
      batchSize: 2,
      batchDelayMs: 23,
      retryDelayMs: 17,
    });

    expect(result).toMatchObject({ exitCode: 0, attempts: 2, batches: 2 });
    expect(calls).toEqual([
      buildFirebaseDeployArgs(['one', 'two']),
      buildFirebaseDeployArgs(['three']),
    ]);
    expect(waits).toEqual([23]);
  });

  it('does not retry a non-transient Firebase failure', async () => {
    const calls: number[] = [];
    const waits: number[] = [];
    const result = await deployFunctions({
      ...NO_RETIRED_TOMBSTONES,
      run: async (_args, attempt) => {
        calls.push(attempt);
        return { exitCode: 1, output: 'Error: permission denied' };
      },
      sleep: async (ms) => waits.push(ms),
      functionNames: ['createReaderCheckout'],
      batchDelayMs: 0,
      retryDelayMs: 17,
    });

    expect(result).toMatchObject({ exitCode: 1, attempts: 1 });
    expect(calls).toEqual([1]);
    expect(waits).toEqual([]);
  });

  it('fails after the bounded retry when the transient error persists', async () => {
    const calls: number[] = [];
    const result = await deployFunctions({
      ...NO_RETIRED_TOMBSTONES,
      run: async (_args, attempt) => {
        calls.push(attempt);
        return { exitCode: 1, output: TRANSIENT_FAILURE };
      },
      sleep: async () => {},
      functionNames: ['createReaderCheckout'],
      batchDelayMs: 0,
      retryDelayMs: 0,
    });

    expect(result).toMatchObject({ exitCode: 1, attempts: 2 });
    expect(calls).toEqual([1, 2]);
  });

  it('retries a project-list failure once and returns success', async () => {
    const calls: number[] = [];
    const result = await deployFunctions({
      ...NO_RETIRED_TOMBSTONES,
      run: async (_args, attempt) => {
        calls.push(attempt);
        return calls.length === 1
          ? { exitCode: 1, output: 'Error: Failed to list functions for frontaliere-ticino' }
          : { exitCode: 0, output: 'deploy succeeded' };
      },
      sleep: async () => {},
      functionNames: ['createReaderCheckout'],
      batchDelayMs: 0,
      retryDelayMs: 0,
    });

    expect(result).toMatchObject({ exitCode: 0, attempts: 2 });
    expect(calls).toEqual([1, 2]);
  });

  it('deletes the exact retired function only after every deploy batch succeeds', async () => {
    const calls: string[][] = [];
    const result = await deployFunctions({
      run: async (args) => {
        calls.push(args);
        if (args[0] === 'functions:list') {
          return { exitCode: 0, output: functionsListOutput([retiredEndpoint()]) };
        }
        if (args[0] === 'functions:delete') {
          return { exitCode: 0, output: JSON.stringify({ status: 'success' }) };
        }
        return { exitCode: 0, output: 'deploy succeeded' };
      },
      sleep: async () => {},
      functionNames: ['one', 'two', 'three'],
      retiredFunctionTombstones: [RETIRED_TARGET],
      batchSize: 2,
      batchDelayMs: 0,
      retryDelayMs: 0,
    });

    expect(result).toMatchObject({ exitCode: 0, attempts: 2, batches: 2 });
    expect(calls).toEqual([
      buildFirebaseDeployArgs(['one', 'two']),
      buildFirebaseDeployArgs(['three']),
      buildFirebaseFunctionsListArgs(),
      buildFirebaseDeleteFunctionArgs(RETIRED_TARGET),
    ]);
  });

  it('does not list or delete tombstones when any deploy batch fails', async () => {
    const calls: string[][] = [];
    const result = await deployFunctions({
      run: async (args) => {
        calls.push(args);
        return args[0] === 'deploy'
          ? { exitCode: calls.length === 1 ? 0 : 1, output: calls.length === 1 ? 'deploy succeeded' : 'permission denied' }
          : { exitCode: 0, output: functionsListOutput([retiredEndpoint()]) };
      },
      sleep: async () => {},
      functionNames: ['one', 'two', 'three'],
      retiredFunctionTombstones: [RETIRED_TARGET],
      batchSize: 2,
      batchDelayMs: 0,
      retryDelayMs: 0,
    });

    expect(result).toMatchObject({ exitCode: 1, attempts: 2, batches: 2 });
    expect(calls).toEqual([
      buildFirebaseDeployArgs(['one', 'two']),
      buildFirebaseDeployArgs(['three']),
    ]);
  });

  it('refuses to deploy when the tombstone is unsafe because its name is still exported', async () => {
    const calls: string[][] = [];
    const result = await deployFunctions({
      run: async (args) => {
        calls.push(args);
        return { exitCode: 0, output: 'deploy succeeded' };
      },
      functionNames: [RETIRED_TARGET.name],
      retiredFunctionTombstones: [RETIRED_TARGET],
      batchDelayMs: 0,
    });

    expect(result).toMatchObject({ exitCode: 1, batches: 0, attempts: 0 });
    expect(calls).toEqual([]);
  });

  it('skips a tombstone already absent from the owned codebase', async () => {
    const calls: string[][] = [];
    const result = await reconcileRetiredFunctionTombstones({
      run: async (args) => {
        calls.push(args);
        return { exitCode: 0, output: functionsListOutput([]) };
      },
      tombstones: [RETIRED_TARGET],
      functionNames: ['activeFunction'],
    });

    expect(result).toMatchObject({ exitCode: 0, deleted: 0, alreadyAbsent: 1 });
    expect(calls).toEqual([buildFirebaseFunctionsListArgs()]);
  });

  it.each([
    ['other codebase', retiredEndpoint({ codebase: 'other-codebase' }), /codebase_mismatch/u],
    ['other region', retiredEndpoint({ region: 'us-central1' }), /region_mismatch/u],
    ['missing codebase ownership', { id: RETIRED_TARGET.name, region: RETIRED_TARGET.region }, /codebase_mismatch/u],
    ['selector prefix collision', retiredEndpoint({ id: `${RETIRED_TARGET.name}-child` }), /selector_ambiguous/u],
  ])('fails closed on remote %s before deletion', async (_caseName, endpoint, expectedError) => {
    const calls: string[][] = [];
    const result = await reconcileRetiredFunctionTombstones({
      run: async (args) => {
        calls.push(args);
        return { exitCode: 0, output: functionsListOutput([endpoint]) };
      },
      tombstones: [RETIRED_TARGET],
      functionNames: ['activeFunction'],
    });

    expect(result).toMatchObject({ exitCode: 1, deleted: 0 });
    expect(result.output).toMatch(expectedError);
    expect(calls).toEqual([buildFirebaseFunctionsListArgs()]);
  });

  it('fails closed on duplicate owned endpoints and malformed/list command failures', async () => {
    const duplicateResult = await reconcileRetiredFunctionTombstones({
      run: async () => ({ exitCode: 0, output: functionsListOutput([retiredEndpoint(), retiredEndpoint()]) }),
      tombstones: [RETIRED_TARGET],
      functionNames: ['activeFunction'],
    });
    expect(duplicateResult).toMatchObject({ exitCode: 1, deleted: 0 });
    expect(duplicateResult.output).toMatch(/selector_ambiguous/u);

    const malformedResult = await reconcileRetiredFunctionTombstones({
      run: async () => ({ exitCode: 0, output: '{"status":"success","result":null}' }),
      tombstones: [RETIRED_TARGET],
      functionNames: ['activeFunction'],
    });
    expect(malformedResult).toMatchObject({ exitCode: 1, deleted: 0 });

    const listFailure = await reconcileRetiredFunctionTombstones({
      run: async () => ({ exitCode: 1, output: 'permission denied' }),
      tombstones: [RETIRED_TARGET],
      functionNames: ['activeFunction'],
    });
    expect(listFailure).toMatchObject({ exitCode: 1, output: 'firebase_functions_list_failed', deleted: 0 });
  });

  it('treats only the exact CLI target-not-found race as idempotent', async () => {
    const calls: string[][] = [];
    const result = await reconcileRetiredFunctionTombstones({
      run: async (args) => {
        calls.push(args);
        if (args[0] === 'functions:list') {
          return { exitCode: 0, output: functionsListOutput([retiredEndpoint()]) };
        }
        return {
          exitCode: 1,
          output: JSON.stringify({
            status: 'error',
            error: 'The specified filters do not match any existing functions in project frontaliere-ticino.',
          }),
        };
      },
      tombstones: [RETIRED_TARGET],
      functionNames: ['activeFunction'],
    });

    expect(result).toMatchObject({ exitCode: 0, deleted: 0, alreadyAbsent: 1 });
    expect(calls).toEqual([
      buildFirebaseFunctionsListArgs(),
      buildFirebaseDeleteFunctionArgs(RETIRED_TARGET),
    ]);
  });

  it('blocks deletion on permission/API failures or thrown command errors', async () => {
    const deleteFailure = await reconcileRetiredFunctionTombstones({
      run: async (args) => args[0] === 'functions:list'
        ? { exitCode: 0, output: functionsListOutput([retiredEndpoint()]) }
        : { exitCode: 1, output: JSON.stringify({ status: 'error', error: 'permission denied' }) },
      tombstones: [RETIRED_TARGET],
      functionNames: ['activeFunction'],
    });
    expect(deleteFailure).toMatchObject({ exitCode: 1, output: 'firebase_function_delete_failed', deleted: 0 });

    const successEnvelopeWithNonzeroExit = await reconcileRetiredFunctionTombstones({
      run: async (args) => args[0] === 'functions:list'
        ? { exitCode: 0, output: functionsListOutput([retiredEndpoint()]) }
        : { exitCode: 1, output: JSON.stringify({ status: 'success' }) },
      tombstones: [RETIRED_TARGET],
      functionNames: ['activeFunction'],
    });
    expect(successEnvelopeWithNonzeroExit).toMatchObject({
      exitCode: 1,
      output: 'firebase_function_delete_failed',
      deleted: 0,
    });

    const thrownList = await reconcileRetiredFunctionTombstones({
      run: async () => { throw new Error('permission denied'); },
      tombstones: [RETIRED_TARGET],
      functionNames: ['activeFunction'],
    });
    expect(thrownList).toMatchObject({ exitCode: 1, output: 'firebase_functions_list_failed', deleted: 0 });

    const malformedDeleteResult = await reconcileRetiredFunctionTombstones({
      run: async (args) => args[0] === 'functions:list'
        ? { exitCode: 0, output: functionsListOutput([retiredEndpoint()]) }
        : { exitCode: 0, output: '{"status":"success"' },
      tombstones: [RETIRED_TARGET],
      functionNames: ['activeFunction'],
    });
    expect(malformedDeleteResult).toMatchObject({
      exitCode: 1,
      output: 'firebase_function_delete_result_invalid',
      deleted: 0,
    });
  });
});
