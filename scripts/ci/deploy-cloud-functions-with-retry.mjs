#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { readFileSync, realpathSync } from 'node:fs';

import { spawn } from 'node:child_process';

const FUNCTIONS_INDEX_URL = new URL('../../functions/index.js', import.meta.url);
const FIREBASE_CONFIG_URL = new URL('../../firebase.json', import.meta.url);

/**
 * Firebase CLI 15.32.0 updates a whole codebase through an internal queue with
 * concurrency 40.  A large codebase can therefore exhaust the regional Cloud
 * Run read and Cloud Functions mutation quotas before the queue drains.  Keep
 * each invocation below that burst size and leave a short gap between batches.
 * The values are deliberately constants: changing either changes the
 * production API-rate contract and must be reviewed with the quota evidence.
 */
export const FUNCTION_BATCH_SIZE = 8;
export const FUNCTION_BATCH_DELAY_MS = 2_000;
export const FIREBASE_FUNCTIONS_CODEBASE = 'newsletter-webhooks';
export const FIREBASE_PROJECT_ID = 'frontaliere-ticino';
export const RETIRED_FUNCTION_DELETE_ALLOWED_REGIONS = Object.freeze(['europe-west6']);

export const FIREBASE_DEPLOY_ARGS = Object.freeze([
  'deploy',
  '--project',
  FIREBASE_PROJECT_ID,
  '--force',
]);

export const MAX_ATTEMPTS = 2;
export const FIREBASE_RETRY_DELAY_MS = 30_000;

const FUNCTION_EXPORT_RE = /^export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*(.+)$/gmu;
const TOP_LEVEL_EXPORT_RE = /^export\b/gmu;
const TRIGGER_INITIALIZER_RE = /^(?:onCall|onRequest|onDocumentCreated|onDocumentWritten|onSchedule|functionsV1\.runWith)\(/u;
const FUNCTION_TARGET_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/u;
const FIREBASE_CODEBASE_RE = /^[a-z0-9_-]{1,63}$/u;

/**
 * Read the configured function codebases without importing Firebase config
 * modules or evaluating application code.
 *
 * @param {string} source
 * @returns {string[]}
 */
export function parseFirebaseFunctionsCodebases(source) {
  let config;
  try {
    config = JSON.parse(String(source ?? ''));
  } catch {
    throw new Error('Invalid firebase.json; refusing function cleanup');
  }

  const entries = Array.isArray(config?.functions)
    ? config.functions
    : config?.functions && typeof config.functions === 'object'
      ? [config.functions]
      : [];
  if (entries.length === 0) throw new Error('No Firebase Functions codebase configured');

  const codebases = entries.map((entry) => {
    if (!entry || typeof entry !== 'object' || typeof entry.source !== 'string' || !entry.source.trim()) {
      throw new Error('Invalid Firebase Functions source configuration');
    }
    const codebase = entry.codebase === undefined ? 'default' : entry.codebase;
    if (typeof codebase !== 'string' || !FIREBASE_CODEBASE_RE.test(codebase)) {
      throw new Error('Invalid Firebase Functions codebase configuration');
    }
    return codebase;
  });
  if (new Set(codebases).size !== codebases.length) {
    throw new Error('Duplicate Firebase Functions codebase configuration');
  }
  return codebases;
}

export const FIREBASE_FUNCTIONS_CODEBASES = Object.freeze(
  parseFirebaseFunctionsCodebases(readFileSync(FIREBASE_CONFIG_URL, 'utf8')),
);

/**
 * A retired export is deletable only when its full owner tuple is explicit,
 * the configured codebase matches, its region is allowlisted, and it no longer
 * appears in the source exports.
 *
 * @param {unknown} tombstones
 * @param {{functionNames?: string[], codebases?: string[], allowedRegions?: string[]}} [options]
 * @returns {Array<{codebase: string, name: string, region: string}>}
 */
export function validateRetiredFunctionTombstones(tombstones, {
  functionNames = FUNCTION_NAMES,
  codebases = FIREBASE_FUNCTIONS_CODEBASES,
  allowedRegions = RETIRED_FUNCTION_DELETE_ALLOWED_REGIONS,
} = {}) {
  if (!Array.isArray(tombstones)) throw new Error('Invalid retired-function tombstone manifest');
  if (!Array.isArray(functionNames) || !Array.isArray(codebases) || !Array.isArray(allowedRegions)) {
    throw new Error('Invalid retired-function tombstone validation inputs');
  }
  if (codebases.length !== 1 || codebases[0] !== FIREBASE_FUNCTIONS_CODEBASE) {
    throw new Error('Firebase Functions codebase changed; review retired-function ownership');
  }

  const seenTargets = new Set();
  const exportedNames = new Set(functionNames);
  return tombstones.map((tombstone) => {
    if (!tombstone || typeof tombstone !== 'object') {
      throw new Error('Invalid retired-function tombstone entry');
    }
    const keys = Object.keys(tombstone).sort();
    if (keys.join(',') !== 'codebase,name,region') {
      throw new Error('Invalid retired-function tombstone fields');
    }
    const { codebase, name, region } = tombstone;
    if (codebase !== FIREBASE_FUNCTIONS_CODEBASE || !codebases.includes(codebase)) {
      throw new Error('Retired-function tombstone codebase does not match firebase.json');
    }
    if (typeof name !== 'string' || !FUNCTION_TARGET_NAME_RE.test(name)) {
      throw new Error('Invalid retired-function tombstone name');
    }
    if (exportedNames.has(name)) {
      throw new Error('Retired-function tombstone still exists in current exports');
    }
    if (typeof region !== 'string' || !allowedRegions.includes(region)) {
      throw new Error('Retired-function tombstone region is not allowlisted');
    }
    const key = `${region}\0${name}`;
    if (seenTargets.has(key)) throw new Error('Duplicate retired-function tombstone target');
    seenTargets.add(key);
    return Object.freeze({ codebase, name, region });
  });
}

export const RETIRED_FUNCTION_TOMBSTONES = Object.freeze([
  Object.freeze({
    codebase: FIREBASE_FUNCTIONS_CODEBASE,
    name: 'processCandidateProposalRefresh',
    region: 'europe-west6',
  }),
]);

/**
 * Parse the deployable top-level exports without importing application code.
 * Unknown export shapes fail closed rather than silently omitting a function
 * from a production deploy.
 *
 * @param {string} source
 * @returns {string[]}
 */
export function parseFunctionNames(source) {
  const matches = [...String(source ?? '').matchAll(FUNCTION_EXPORT_RE)];
  const allExports = [...String(source ?? '').matchAll(TOP_LEVEL_EXPORT_RE)];
  if (matches.length === 0) {
    throw new Error('No top-level Cloud Functions exports found in functions/index.js');
  }
  if (allExports.length !== matches.length) {
    throw new Error('Unsupported top-level export shape in functions/index.js; refusing a partial deploy');
  }

  const names = matches.map((match) => match[1]);
  const duplicateNames = names.filter((name, index) => names.indexOf(name) !== index);
  if (duplicateNames.length > 0) {
    throw new Error(`Duplicate Cloud Functions export(s): ${[...new Set(duplicateNames)].join(', ')}`);
  }

  const invalidNames = names.filter((name) => !FUNCTION_TARGET_NAME_RE.test(name));
  if (invalidNames.length > 0) {
    throw new Error(`Invalid Cloud Functions target name(s): ${invalidNames.join(', ')}`);
  }

  const unsupportedInitializers = matches
    .filter((match) => !TRIGGER_INITIALIZER_RE.test(match[2].trim()))
    .map((match) => match[1]);
  if (unsupportedInitializers.length > 0) {
    throw new Error(
      `Unsupported Cloud Functions initializer(s): ${unsupportedInitializers.join(', ')}; refusing a partial deploy`,
    );
  }

  return names;
}

export const FUNCTION_NAMES = Object.freeze(
  parseFunctionNames(readFileSync(FUNCTIONS_INDEX_URL, 'utf8')),
);

/**
 * @param {string[]} values
 * @param {number} size
 * @returns {string[][]}
 */
export function chunkFunctionNames(values, size = FUNCTION_BATCH_SIZE) {
  if (!Number.isInteger(size) || size < 1) {
    throw new Error(`Function batch size must be a positive integer, got ${size}`);
  }
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('At least one Cloud Functions export is required');
  }
  const batches = [];
  for (let offset = 0; offset < values.length; offset += size) {
    batches.push(values.slice(offset, offset + size));
  }
  return batches;
}

/**
 * @param {string[]} names
 * @returns {string[]}
 */
export function buildFirebaseDeployArgs(names) {
  const batch = chunkFunctionNames(names, names.length);
  return [
    ...FIREBASE_DEPLOY_ARGS,
    '--only',
    batch[0].map((name) => `functions:${FIREBASE_FUNCTIONS_CODEBASE}:${name}`).join(','),
  ];
}

/** @returns {string[]} */
export function buildFirebaseFunctionsListArgs() {
  return ['functions:list', '--project', FIREBASE_PROJECT_ID, '--json'];
}

/**
 * @param {{codebase: string, name: string, region: string}} tombstone
 * @returns {string[]}
 */
export function buildFirebaseDeleteFunctionArgs(tombstone) {
  return [
    'functions:delete',
    `${tombstone.codebase}:${tombstone.name}`,
    '--project',
    FIREBASE_PROJECT_ID,
    '--region',
    tombstone.region,
    '--force',
    '--json',
  ];
}

/**
 * Parse the successful JSON envelope emitted by Firebase CLI 15.32.0 for
 * `functions:list --json`. The endpoint identity fields are required because
 * an incomplete list cannot prove ownership for a destructive delete.
 *
 * @param {unknown} output
 * @returns {Array<{id: string, region: string, codebase: string}>}
 */
export function parseFirebaseFunctionsListOutput(output) {
  let envelope;
  try {
    envelope = JSON.parse(String(output ?? ''));
  } catch {
    throw new Error('firebase_functions_list_json_invalid');
  }
  if (!envelope || typeof envelope !== 'object' || envelope.status !== 'success' || !Array.isArray(envelope.result)) {
    throw new Error('firebase_functions_list_result_invalid');
  }

  return envelope.result.map((endpoint) => {
    if (!endpoint || typeof endpoint !== 'object'
      || typeof endpoint.id !== 'string' || !endpoint.id || endpoint.id.trim() !== endpoint.id
      || typeof endpoint.region !== 'string' || !endpoint.region || endpoint.region.trim() !== endpoint.region) {
      throw new Error('firebase_functions_list_endpoint_identity_invalid');
    }
    const codebase = endpoint.codebase === undefined ? 'default' : endpoint.codebase;
    if (typeof codebase !== 'string' || !FIREBASE_CODEBASE_RE.test(codebase)) {
      throw new Error('firebase_functions_list_endpoint_codebase_invalid');
    }
    return { id: endpoint.id, region: endpoint.region, codebase };
  });
}

/**
 * Firebase CLI reports a filter miss with this exact message. Only that
 * structured not-found response is idempotent; permission/API failures are not.
 *
 * @param {unknown} output
 * @returns {boolean}
 */
export function isFirebaseDeleteTargetNotFound(output) {
  let envelope;
  try {
    envelope = JSON.parse(String(output ?? ''));
  } catch {
    return false;
  }
  return envelope?.status === 'error'
    && envelope.error === `The specified filters do not match any existing functions in project ${FIREBASE_PROJECT_ID}.`;
}

/**
 * Firebase CLI 15.32.0 emits `{status:"success"}` for a successful delete.
 * The command is already scoped and preflighted to one exact endpoint, so the
 * envelope's optional `result` is not a deletion count and is not interpreted.
 *
 * @param {unknown} output
 * @returns {true}
 */
export function parseFirebaseDeleteSuccessOutput(output) {
  let envelope;
  try {
    envelope = JSON.parse(String(output ?? ''));
  } catch {
    throw new Error('firebase_function_delete_result_invalid');
  }
  if (envelope?.status !== 'success' || Object.hasOwn(envelope, 'error')) {
    throw new Error('firebase_function_delete_result_invalid');
  }
  return true;
}

function findRetiredFunctionTarget(endpoints, tombstone) {
  // Firebase CLI delete selectors are hierarchical: a selector can also match
  // a function group with a `-` suffix. Refuse that ambiguity instead of
  // risking deletion of a sibling endpoint.
  const sameName = endpoints.filter((endpoint) => endpoint.id === tombstone.name);
  if (sameName.some((endpoint) => endpoint.codebase !== tombstone.codebase)) {
    throw new Error('retired_function_delete_codebase_mismatch');
  }
  if (sameName.some((endpoint) => endpoint.region !== tombstone.region)) {
    throw new Error('retired_function_delete_region_mismatch');
  }

  const codebaseTargets = endpoints.filter((endpoint) => (
    endpoint.region === tombstone.region
      && endpoint.codebase === tombstone.codebase
      && (endpoint.id === tombstone.name || endpoint.id.startsWith(`${tombstone.name}-`))
  ));
  if (codebaseTargets.length === 0) return { status: 'absent' };
  if (codebaseTargets.length !== 1 || codebaseTargets[0].id !== tombstone.name) {
    throw new Error('retired_function_delete_selector_ambiguous');
  }
  return { status: 'owned' };
}

/**
 * Reconcile explicit retired exports only after the deploy succeeds. The list
 * response must prove exact codebase/name/region ownership before invoking
 * the codebase-qualified delete command.
 *
 * @param {{run: (args: string[], attempt: number, names: string[]) => Promise<{exitCode?: number, output?: string}>, tombstones?: unknown, functionNames?: string[], codebases?: string[], allowedRegions?: string[]}} options
 * @returns {Promise<{exitCode: number, output: string, deleted: number, alreadyAbsent: number}>}
 */
export async function reconcileRetiredFunctionTombstones({
  run,
  tombstones = RETIRED_FUNCTION_TOMBSTONES,
  functionNames = FUNCTION_NAMES,
  codebases = FIREBASE_FUNCTIONS_CODEBASES,
  allowedRegions = RETIRED_FUNCTION_DELETE_ALLOWED_REGIONS,
}) {
  let targets;
  try {
    targets = validateRetiredFunctionTombstones(tombstones, { functionNames, codebases, allowedRegions });
  } catch (error) {
    return { exitCode: 1, output: error.message, deleted: 0, alreadyAbsent: 0 };
  }
  if (targets.length === 0) {
    return { exitCode: 0, output: '', deleted: 0, alreadyAbsent: 0 };
  }

  let listResult;
  try {
    listResult = await run(buildFirebaseFunctionsListArgs(), 1, []);
  } catch {
    return { exitCode: 1, output: 'firebase_functions_list_failed', deleted: 0, alreadyAbsent: 0 };
  }
  if (listResult?.exitCode !== 0) {
    return { exitCode: 1, output: 'firebase_functions_list_failed', deleted: 0, alreadyAbsent: 0 };
  }

  let endpoints;
  try {
    endpoints = parseFirebaseFunctionsListOutput(listResult?.output);
  } catch (error) {
    return { exitCode: 1, output: error.message, deleted: 0, alreadyAbsent: 0 };
  }

  let deleted = 0;
  let alreadyAbsent = 0;
  for (const target of targets) {
    let match;
    try {
      match = findRetiredFunctionTarget(endpoints, target);
    } catch (error) {
      return { exitCode: 1, output: error.message, deleted, alreadyAbsent };
    }
    if (match.status === 'absent') {
      alreadyAbsent += 1;
      continue;
    }

    let deleteResult;
    try {
      deleteResult = await run(buildFirebaseDeleteFunctionArgs(target), 1, []);
    } catch {
      return { exitCode: 1, output: 'firebase_function_delete_failed', deleted, alreadyAbsent };
    }
    if (deleteResult?.exitCode === 0) {
      try {
        parseFirebaseDeleteSuccessOutput(deleteResult?.output);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'firebase_function_delete_result_invalid';
        return { exitCode: 1, output: message, deleted, alreadyAbsent };
      }
      deleted += 1;
      continue;
    }
    if (isFirebaseDeleteTargetNotFound(deleteResult?.output)) {
      alreadyAbsent += 1;
      continue;
    }
    return { exitCode: 1, output: 'firebase_function_delete_failed', deleted, alreadyAbsent };
  }

  return {
    exitCode: 0,
    output: `retired_function_reconcile_success deleted=${deleted} already_absent=${alreadyAbsent}`,
    deleted,
    alreadyAbsent,
  };
}

/**
 * Match only the observed transient signature.  Other Firebase failures must
 * stay fail-closed instead of being hidden behind a generic retry.
 *
 * @param {unknown} output
 * @returns {boolean}
 */
export function isTransientFirebaseApiHtmlFailure(output) {
  const text = String(output ?? '');
  return /Unable to parse JSON\b.*Unexpected token\s+['"]?</iu.test(text)
    && /<!DOCTYPE\b/iu.test(text);
}

/**
 * Quota exhaustion is transient and the scoped deploy is idempotent.  Keep
 * the match tied to both the status and quota wording so permission/IAM
 * failures remain fatal and visible.
 *
 * @param {unknown} output
 * @returns {boolean}
 */
export function isTransientFirebaseQuotaFailure(output) {
  const text = String(output ?? '');
  return /\b(?:HTTP\s+Error:\s*)?429\b/iu.test(text)
    && /quota\s+exceed(?:ed|s)|quota\s+exhaust(?:ed|ion)|per\s+project\s+mutation\s+requests|read\s+requests\s+per\s+minute/iu.test(text);
}

/**
 * Firebase CLI 15.32.0 wraps an intermittent project-wide Functions API list
 * failure and omits the original HTTP detail from normal output. Keep the
 * retry tied to the exact project-list signature; a second failure remains
 * fatal, so permission or persistent API errors cannot be hidden.
 *
 * @param {unknown} output
 * @returns {boolean}
 */
export function isTransientFirebaseFunctionListFailure(output) {
  return new RegExp(`\\bFailed to list functions for ${FIREBASE_PROJECT_ID}\\b`, 'u')
    .test(String(output ?? ''));
}

/**
 * @param {unknown} output
 * @returns {boolean}
 */
export function isTransientFirebaseFailure(output) {
  return isTransientFirebaseApiHtmlFailure(output)
    || isTransientFirebaseQuotaFailure(output)
    || isTransientFirebaseFunctionListFailure(output);
}

function delay(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

/**
 * Run a child process while preserving the CLI output in the Actions log.
 * Keeping the output also lets the retry decision use the exact failure
 * emitted by Firebase CLI, without guessing from the exit code alone.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {{forwardOutput?: boolean, capture?: 'combined' | 'stdout'}} [options]
 * @returns {Promise<{exitCode: number, output: string}>}
 */
export function runFirebaseCli(command, args, { forwardOutput = true, capture = 'combined' } = {}) {
  return new Promise((resolveRun) => {
    const child = spawn(command, args, {
      env: process.env,
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    let output = '';
    let settled = false;

    const forward = (stream, target, includeInOutput) => {
      stream?.on('data', (chunk) => {
        if (capture === 'combined' || includeInOutput) output += String(chunk);
        if (forwardOutput) target.write(chunk);
      });
    };

    forward(child.stdout, process.stdout, true);
    forward(child.stderr, process.stderr, false);

    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolveRun(result);
    };

    child.once('error', (error) => {
      const message = error instanceof Error ? error.stack || error.message : String(error);
      if (capture === 'combined') output += message;
      if (forwardOutput) process.stderr.write(`${message}\n`);
      finish({ exitCode: 1, output });
    });
    child.once('close', (code) => {
      finish({ exitCode: Number.isInteger(code) ? code : 1, output });
    });
  });
}

/**
 * Deploy one bounded function batch, retrying only known transient failures.
 *
 * @param {{
 *   names: string[],
 *   run: (args: string[], attempt: number, names: string[]) => Promise<{exitCode?: number, output?: string}>,
 *   sleep: (ms: number) => Promise<void>,
 *   maxAttempts: number,
 *   retryDelayMs: number,
 * }} options
 * @returns {Promise<{exitCode: number, output: string, attempts: number}>}
 */
async function deployFunctionBatch({ names, run, sleep, maxAttempts, retryDelayMs }) {
  let lastResult = { exitCode: 1, output: '' };
  const args = buildFirebaseDeployArgs(names);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    lastResult = await run(args, attempt, names);
    const exitCode = Number.isInteger(lastResult?.exitCode) ? lastResult.exitCode : 1;
    const output = String(lastResult?.output ?? '');

    if (exitCode === 0) {
      return { exitCode: 0, output, attempts: attempt };
    }

    if (!isTransientFirebaseFailure(output) || attempt >= maxAttempts) {
      return { exitCode, output, attempts: attempt };
    }

    const waitMs = retryDelayMs * attempt;
    console.warn(
      `Firebase Functions batch hit a bounded transient API failure; retrying in ${waitMs}ms `
      + `(attempt ${attempt + 1}/${maxAttempts}).`,
    );
    await sleep(waitMs);
  }

  return {
    exitCode: Number.isInteger(lastResult?.exitCode) ? lastResult.exitCode : 1,
    output: String(lastResult?.output ?? ''),
    attempts: maxAttempts,
  };
}

/**
 * Deploy Cloud Functions in bounded target batches, retrying only known
 * transient API responses. A failed batch stops the deployment so no later
 * batch can be mistaken for a complete production release.
 *
 * @param {{
 *   run?: (args: string[], attempt: number, names: string[]) => Promise<{exitCode?: number, output?: string}>,
 *   sleep?: (ms: number) => Promise<void>,
 *   functionNames?: string[],
 *   retiredFunctionTombstones?: unknown,
 *   batchSize?: number,
 *   batchDelayMs?: number,
 *   maxAttempts?: number,
 *   retryDelayMs?: number,
 * }} [options]
 * @returns {Promise<{exitCode: number, output: string, attempts: number, batches: number}>}
 */
export async function deployFunctions({
  run = (args) => runFirebaseCli('firebase', args, {
    forwardOutput: !args.includes('--json'),
    capture: args.includes('--json') ? 'stdout' : 'combined',
  }),
  sleep = delay,
  functionNames = FUNCTION_NAMES,
  retiredFunctionTombstones = RETIRED_FUNCTION_TOMBSTONES,
  batchSize = FUNCTION_BATCH_SIZE,
  batchDelayMs = FUNCTION_BATCH_DELAY_MS,
  maxAttempts = MAX_ATTEMPTS,
  retryDelayMs = FIREBASE_RETRY_DELAY_MS,
} = {}) {
  let tombstones;
  try {
    tombstones = validateRetiredFunctionTombstones(retiredFunctionTombstones, {
      functionNames,
      codebases: FIREBASE_FUNCTIONS_CODEBASES,
      allowedRegions: RETIRED_FUNCTION_DELETE_ALLOWED_REGIONS,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid retired-function tombstone manifest';
    console.error(`[deploy] ${message}`);
    return { exitCode: 1, output: message, attempts: 0, batches: 0 };
  }

  const batches = chunkFunctionNames(functionNames, batchSize);
  let output = '';
  let attempts = 0;

  for (let index = 0; index < batches.length; index += 1) {
    const names = batches[index];
    console.log(
      `Deploying Cloud Functions batch ${index + 1}/${batches.length} `
      + `(${names.length} functions).`,
    );
    const result = await deployFunctionBatch({
      names,
      run,
      sleep,
      maxAttempts,
      retryDelayMs,
    });
    output += `${result.output}${result.output.endsWith('\n') ? '' : '\n'}`;
    attempts += result.attempts;

    if (result.exitCode !== 0) {
      return { exitCode: result.exitCode, output, attempts, batches: index + 1 };
    }

    if (index + 1 < batches.length && batchDelayMs > 0) {
      await sleep(batchDelayMs);
    }
  }

  const cleanup = await reconcileRetiredFunctionTombstones({
    run,
    tombstones,
    functionNames,
    codebases: FIREBASE_FUNCTIONS_CODEBASES,
    allowedRegions: RETIRED_FUNCTION_DELETE_ALLOWED_REGIONS,
  });
  if (cleanup.exitCode !== 0) {
    console.error(`[deploy] Retired function reconciliation failed: ${cleanup.output}`);
    return {
      exitCode: 1,
      output: `${output}${cleanup.output}`,
      attempts,
      batches: batches.length,
    };
  }
  if (cleanup.output) console.log(`[deploy] ${cleanup.output}`);

  return { exitCode: 0, output, attempts, batches: batches.length };
}

const isMain = process.argv[1]
  && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();

if (isMain) {
  const result = await deployFunctions();
  if (result.exitCode !== 0) process.exitCode = result.exitCode || 1;
}
