/**
 * cloakbrowser-seat.mjs — who may use the shared CloakBrowser seat.
 *
 * The one license key holds ONE concurrent session. The assisted application
 * (a paid service) has the seat first; the crawler gets it only while no
 * assisted run is queued or running. Crawler and assisted runs live on
 * different GitHub runners and the crawler runners carry no Firestore
 * credentials (their lease goes through a Cloud Function that knows only the
 * data-pipeline documents), so the signal is the assisted workflow's own run
 * state, read with the GH_TOKEN (or GITHUB_TOKEN) the crawler job already has:
 *
 *   - 'idle'     no assisted run is live: the crawler may take the seat;
 *   - 'active'   an assisted run is queued or running: the crawler stays on
 *                Chromium, or leaves the seat by closing its CloakBrowser;
 *   - 'unknown'  the signal could not be read (no token, GitHub error): the
 *                crawler does NOT take the seat. Priority is never guessed.
 *
 * A run counts only while younger than the workflow's own timeout plus a
 * margin, so a run GitHub reports as queued forever (a ghost) cannot hold the
 * crawler off the seat for more than that.
 */

export const ASSISTED_SIGNAL_REPOSITORY = 'valerielinc-ops/frontaliere-si-o-no';
export const ASSISTED_SIGNAL_WORKFLOW = 'assisted-application-agent.yml';
// The workflow's timeout-minutes is 120.
export const ASSISTED_RUN_MAX_AGE_MS = 125 * 60 * 1000;

const LIVE_STATUSES = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending']);
const CACHE_MS = 8_000;
const REQUEST_TIMEOUT_MS = 5_000;
const WATCH_INTERVAL_MS = 10_000;

// One answer per fetch function, so an injected fetch never reads a stale
// answer cached by another.
const answers = new WeakMap();

/** Whether `runs` (GitHub workflow runs, newest first) contain a live assisted run. */
export function hasLiveAssistedRun(runs, now = Date.now()) {
  if (!Array.isArray(runs)) return false;
  return runs.some((run) => {
    if (!LIVE_STATUSES.has(String(run?.status || ''))) return false;
    const startedAt = Math.max(Date.parse(run?.created_at || '') || 0, Date.parse(run?.run_started_at || '') || 0);
    return startedAt > 0 && now - startedAt < ASSISTED_RUN_MAX_AGE_MS;
  });
}

/**
 * 'idle' | 'active' | 'unknown' — see the file header. Never throws and never
 * logs the token.
 *
 * @param {object} [options]
 * @param {object} [options.env=process.env]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => number} [options.now]
 * @param {(line: string) => void} [options.log]
 */
export async function assistedPriorityState({
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  log = () => {},
} = {}) {
  // GH_TOKEN is the crawler jobs' write token (they export it to the job env);
  // GITHUB_PAT is deliberately NOT read: it is a Remote Config secret that the
  // jobs importing this module through stealth-browser (e-mail senders) must
  // not receive.
  const token = String(env.GH_TOKEN || env.GITHUB_TOKEN || '').trim();
  if (!token || typeof fetchImpl !== 'function') {
    log('[cloakbrowser-seat] no GitHub token to read the assisted runs: the crawler keeps off the seat');
    return 'unknown';
  }
  const cached = answers.get(fetchImpl);
  if (cached && now() - cached.at < CACHE_MS) return cached.state;
  try {
    const url = `https://api.github.com/repos/${ASSISTED_SIGNAL_REPOSITORY}/actions/workflows/${ASSISTED_SIGNAL_WORKFLOW}/runs?per_page=15`;
    const reply = await fetchImpl(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'frontaliere-cloakbrowser-seat',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!reply.ok) throw new Error(`HTTP ${reply.status}`);
    const body = await reply.json();
    const state = hasLiveAssistedRun(body?.workflow_runs, now()) ? 'active' : 'idle';
    answers.set(fetchImpl, { at: now(), state });
    return state;
  } catch (error) {
    log(`[cloakbrowser-seat] cannot read the assisted runs (${error?.message || error}): the crawler keeps off the seat`);
    return 'unknown';
  }
}

/**
 * Give the seat back: while `browser` (a crawler's CloakBrowser) is open, look
 * for an assisted run every `intervalMs` and close the browser as soon as one
 * is live. 'unknown' keeps the seat: leaving needs a positive signal.
 * Returns the function that stops the watch (also stopped when the browser
 * disconnects).
 */
export function watchAssistedPriority(browser, {
  env = process.env,
  log = () => {},
  readState = () => assistedPriorityState({ env, log }),
  intervalMs = WATCH_INTERVAL_MS,
} = {}) {
  let busy = false;
  const stop = () => clearInterval(timer);
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      if (typeof browser?.isConnected === 'function' && !browser.isConnected()) {
        stop();
        return;
      }
      if ((await readState()) === 'active') {
        stop();
        log('[cloakbrowser-seat] an assisted run is live: the crawler leaves the seat (closing CloakBrowser)');
        await browser.close().catch(() => {});
      }
    } catch {
      // A failed look keeps the seat until the next one.
    } finally {
      busy = false;
    }
  }, intervalMs);
  timer.unref?.();
  if (typeof browser?.on === 'function') browser.on('disconnected', stop);
  return stop;
}
