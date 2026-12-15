import { addAbortListener } from 'node:events';
import { parseJsonNoDuplicates } from './json-no-duplicates.mjs';

const SITE_REPOSITORY_ID = '1155425496';
const NATIVE_STATUS_URL = 'https://api.github.com/repos/valerielinc-ops/frontaliere-si-o-no/pages/deployments/';
const DEADLINE_MS = 5_000;
const MAX_STATUS_BYTES = 4_096;
const HELD = Object.freeze({ status: 'held' });

function boundNativeId(record) {
  const value = record?.deploymentId;
  return record?.status === 'held-bound' && typeof value === 'string'
    && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/u.test(value) && value === value.trim() ? value : null;
}

async function observedSuccess(response, signal) {
  const reader = response.body?.getReader();
  if (!reader) return false;
  const cancelRead = () => { void reader.cancel().catch(() => {}); };
  const abortRead = addAbortListener(signal, cancelRead);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let source = '';
  let bytes = 0;
  try {
    signal.throwIfAborted();
    if (response.status !== 200 || response.redirected
      || !/^application\/json(?:\s*;|$)/iu.test(response.headers.get('content-type') ?? '')) return false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_STATUS_BYTES) return false;
      source += decoder.decode(value, { stream: true });
    }
    const data = parseJsonNoDuplicates(source + decoder.decode(), 'Native Pages status');
    return data && typeof data === 'object' && Object.keys(data).length === 1
      && 'status' in data && Object.hasOwn(data, 'status') && data.status === 'succeed';
  } finally {
    abortRead[Symbol.dispose]();
    cancelRead();
    reader.releaseLock();
  }
}

/**
 * Observe one native deployment already bound by the trusted transactional
 * readEditorialPagesSubmission(binding, { db, signal }). Success is evidence
 * for that ID at readback time and does not settle the journal.
 * @template Db
 * @param {{ repositoryId: string }} binding
 * @param {{
 *   db: Db,
 *   readEditorialPagesSubmission: (
 *     binding: Readonly<{ repositoryId: string }>, options: { db: Db, signal: AbortSignal }
 *   ) => Promise<{ status: string, deploymentId?: string }>,
 *   token: string,
 *   signal?: AbortSignal,
 *   fetchStatus?: typeof fetch,
 * }} options
 */
export async function observeEditorialPagesNativeStatus(binding, {
  db, readEditorialPagesSubmission, token, signal, fetchStatus = globalThis.fetch,
}) {
  if (binding?.repositoryId !== SITE_REPOSITORY_ID || typeof token !== 'string'
    || !/^\S+$/u.test(token) || signal?.aborted) return HELD;

  // The intent is flat. Use the same immutable identity for both reads.
  const identity = Object.freeze({ ...binding });
  const deadline = AbortSignal.timeout(DEADLINE_MS);
  const operationSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  /** @type {ReturnType<typeof addAbortListener>} */
  let listener;
  /** @type {Promise<typeof HELD>} */
  const aborted = new Promise(resolve => {
    listener = addAbortListener(operationSignal, () => resolve(HELD));
  });
  const observe = async () => {
    try {
      const options = { db, signal: operationSignal };
      const nativeId = boundNativeId(await readEditorialPagesSubmission(identity, options));
      operationSignal.throwIfAborted();
      if (!nativeId) return HELD;

      const response = await fetchStatus(NATIVE_STATUS_URL + nativeId, {
        method: 'GET', cache: 'no-store', redirect: 'error', signal: operationSignal,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: 'Bearer ' + token,
          'X-GitHub-Api-Version': '2022-11-28',
        },
      });
      if (!(await observedSuccess(response, operationSignal))) return HELD;
      operationSignal.throwIfAborted();
      const currentId = boundNativeId(await readEditorialPagesSubmission(identity, options));
      operationSignal.throwIfAborted();
      return currentId === nativeId ? { status: 'observed-succeeded', deploymentId: nativeId } : HELD;
    } catch {
      return HELD;
    }
  };
  try {
    return await Promise.race([aborted, observe()]);
  } finally {
    listener[Symbol.dispose]();
  }
}
