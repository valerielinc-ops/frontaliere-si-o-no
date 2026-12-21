import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fetch as undiciFetch } from 'undici';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const GAP_MS = 2500;
const RETRY_AFTER_CAP_MS = 60_000;
const directory = process.env.PROSPECTIVE_THROTTLE_DIR
  || (process.env.CRAWLER_WAVE_RUNTIME === 'vm' ? '/work' : '');
let tail = Promise.resolve();
let nextAt = 0;
let waitReason = 'gap';

function retryAfterMs(value, now) {
  if (!value) return 0;
  const seconds = /^\d+$/u.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(seconds) ? Math.min(RETRY_AFTER_CAP_MS, Math.max(0, seconds)) : 0;
}

async function withPlatformLock(fn) {
  if (!directory) return fn();
  // The VM mounts one directory into all groups. A kernel lock works across
  // PID namespaces and releases automatically when the holding pipe closes.
  const state = join(directory, 'prospective-next-at');
  const child = spawn('flock', ['-w', '300', join(directory, 'prospective.lock'), 'sh', '-c', 'printf "locked\\n"; cat >/dev/null'], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.stdin.on('error', () => {});
  const ended = new Promise((resolve) => {
    child.once('error', resolve);
    child.once('close', resolve);
  });
  try {
    const acquired = await Promise.race([
      new Promise((resolve) => child.stdout.once('data', (data) => resolve(String(data).startsWith('locked')))),
      ended.then(() => false),
    ]);
    if (!acquired) throw new Error('Prospective platform lock unavailable');
    const saved = await readFile(state, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return '0';
      throw error;
    });
    const [deadline, reason = 'gap'] = saved.trim().split(' ');
    const timestamp = Number(deadline);
    if (!Number.isFinite(timestamp)) throw new Error('Invalid Prospective platform cooldown');
    if (timestamp >= nextAt) {
      nextAt = timestamp;
      waitReason = reason === 'retry-after' || reason === 'backoff' ? reason : 'gap';
    }
    // Keep the cause with the deadline so a different group can log the actual wait.
    return await fn(() => writeFile(state, waitReason === 'gap' ? String(nextAt) : `${nextAt} ${waitReason}`));
  } finally {
    child.stdin.end();
    await ended;
  }
}

function queue(fn) {
  const pending = tail.then(() => withPlatformLock(fn));
  tail = pending.then(() => {}, () => {});
  return pending;
}

/** Wrap actual HTTP hops, including redirects and robots fetched by politeFetch. */
export function prospectivePlatformFetch(fetchImpl = undiciFetch, { now = Date.now, wait = sleep, timeoutMs = 20_000, shouldReadBody = () => true } = {}) {
  return async (url, options) => {
    for (let attempt = 0; ; attempt++) {
      const response = await queue(async (persist = async () => {}) => {
        const startedAt = now();
        const pause = nextAt - startedAt;
        if (pause > 0) {
          const host = new URL(url.url ?? url).hostname;
          const member = process.env.CRAWLER_MEMBER || process.env.CRAWLER_LAUNCH_SLUG || '';
          const group = process.env.CRAWLER_GROUP || process.env.GROUP_OVERRIDE || '';
          console.log(`PROSPECTIVE_THROTTLE wait_ms=${pause} reason=${waitReason} host=${host} member=${member} group=${group} at=${new Date(startedAt).toISOString()}`);
          await wait(pause);
        }
        nextAt = now() + GAP_MS;
        waitReason = 'gap';
        await persist();
        const timeout = AbortSignal.timeout(timeoutMs);
        const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
        const result = await fetchImpl(url, { ...options, signal });
        if (result.status === 429) {
          const backoff = GAP_MS * 2 ** attempt;
          const retryAfter = retryAfterMs(result.headers?.get?.('retry-after'), now());
          const delay = Math.max(backoff, retryAfter);
          const retryAt = now() + delay;
          if (retryAt >= nextAt) {
            nextAt = retryAt;
            waitReason = retryAfter >= backoff ? 'retry-after' : 'backoff';
          }
          await persist();
        }
        // Release only after the body is consumed, so groups cannot overlap
        // downloads. The two consumers only need the response metadata/text.
        const read = result.status !== 429 && shouldReadBody(result);
        const body = read ? await result.text() : '';
        if (!read) await result.body?.cancel();
        return { status: result.status, ok: result.ok, url: result.url, headers: result.headers, text: async () => body };
      });
      if (response.status !== 429 || attempt === 2) return response;
    }
  };
}
