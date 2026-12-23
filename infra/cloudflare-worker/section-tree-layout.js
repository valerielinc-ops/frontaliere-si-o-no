import { SECTION_TREE_FANOUT_SECTIONS } from './ticino-tree-bucket.js';
import {
  parseSectionTreeLayoutRegistry,
  SECTION_TREE_LAYOUT_REGISTRY_KEY,
} from './section-tree-layout-schema.js';

export { SECTION_TREE_LAYOUT_REGISTRY_KEY };
export const SECTION_TREE_LAYOUT_CACHE_TTL_MS = 5 * 60 * 1000;
const SECTION_TREE_LAYOUT_RETRY_MS = 30 * 1000;
const SECTION_TREE_LAYOUT_MAX_BYTES = 64 * 1024;
// Cloudflare edge cache for the registry subrequest. The registry changes when a
// publisher run promotes a section (days apart), so a minute at the edge is
// invisible next to the 5 minute isolate TTL above.
const SECTION_TREE_LAYOUT_EDGE_TTL_SECONDS = 60;
// A background refresh that has not settled after this long is presumed lost
// (its request was cancelled) and may be started again. Above the 3 s timeout.
const SECTION_TREE_LAYOUT_REFRESH_GUARD_MS = 5 * 1000;

export function createSectionTreeLayoutReader({
  url,
  fetchImpl = null,
  now = () => Date.now(),
  cacheTtlMs = SECTION_TREE_LAYOUT_CACHE_TTL_MS,
  retryMs = SECTION_TREE_LAYOUT_RETRY_MS,
} = {}) {
  if (typeof url !== 'string' || !url) throw new Error('section tree layout registry URL is required');
  const staticSections = new Set(SECTION_TREE_FANOUT_SECTIONS);
  let lastGood = null;
  let cachedSections = null;
  let cacheUntil = 0;
  let refreshSequence = 0;
  let publishedRefreshSequence = 0;
  // Timestamp of the background refresh in flight, never a promise: a promise
  // stored here could outlive the request that created it (#19188, #20078).
  let backgroundRefreshStartedAt = -Infinity;

  // `ctx` is the request's ExecutionContext. With it, an expired registry that
  // already has a last-good value is served stale while the refresh runs in
  // ctx.waitUntil, so no request waits on the registry after the cold start.
  // Without it (or on a cold start) the wait stays inline, as before.
  async function sections({ requireRegistry = false, ctx = null } = {}) {
    const requireKnownRegistry = (value) => {
      if (requireRegistry && !lastGood) {
        throw new Error('section tree layout registry is unavailable; refusing to infer a dynamic layout');
      }
      return value;
    };
    const currentTime = now();
    if (cachedSections && currentTime < cacheUntil) return requireKnownRegistry(cachedSections);

    if (lastGood && typeof ctx?.waitUntil === 'function') {
      if (currentTime - backgroundRefreshStartedAt >= SECTION_TREE_LAYOUT_REFRESH_GUARD_MS) {
        backgroundRefreshStartedAt = currentTime;
        // The refresh is born inside this request and handed to its context;
        // it is not kept anywhere another request could await it.
        const refresh = load().then(
          () => { backgroundRefreshStartedAt = -Infinity; },
          () => { backgroundRefreshStartedAt = -Infinity; },
        );
        try {
          ctx.waitUntil(refresh);
        } catch {
          // The context refused the task: wait for it inline instead.
          await refresh;
        }
      }
      return lastGood;
    }

    return requireKnownRegistry(await load());
  }

  async function load() {
    // Keep the network wait inside the request context that started it. A
    // module-level pending promise can outlive the Worker request that created
    // it; if Cloudflare cancels that request, concurrent callers can inherit a
    // wait that never produces a response (the same failure mode as the
    // public-config route).
    const requestSequence = ++refreshSequence;
    return (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      try {
        const response = await (fetchImpl ?? globalThis.fetch)(url, {
          method: 'GET',
          headers: { accept: 'application/json' },
          cf: { cacheEverything: true, cacheTtl: SECTION_TREE_LAYOUT_EDGE_TTL_SECONDS },
          signal: controller.signal,
        });
        if (response?.status === 404) {
          const fallback = lastGood ?? new Set(SECTION_TREE_FANOUT_SECTIONS);
          if (requestSequence === refreshSequence) {
            lastGood ??= fallback;
            cachedSections = lastGood;
            cacheUntil = now() + cacheTtlMs;
          }
          return lastGood ?? fallback;
        }
        if (!response?.ok) throw new Error(`registry fetch returned ${response?.status ?? 'no response'}`);
        const body = await response.text();
        if (body.length > SECTION_TREE_LAYOUT_MAX_BYTES) throw new Error('registry exceeds the size limit');
        const registry = parseSectionTreeLayoutRegistry(JSON.parse(body));
        const fresh = new Set([
          ...SECTION_TREE_FANOUT_SECTIONS,
          ...Object.keys(registry.sections),
        ]);
        if (requestSequence > publishedRefreshSequence) {
          publishedRefreshSequence = requestSequence;
          lastGood = fresh;
          cachedSections = lastGood;
          cacheUntil = now() + cacheTtlMs;
        }
        return lastGood ?? fresh;
      } catch {
        const fallback = lastGood ?? new Set(SECTION_TREE_FANOUT_SECTIONS);
        if (requestSequence === refreshSequence) {
          cachedSections = fallback;
          cacheUntil = now() + retryMs;
        }
        return lastGood ?? fallback;
      } finally {
        clearTimeout(timer);
      }
    })();
  }

  // The sections this isolate already knows, with no request: an ordering hint
  // for the callers, never a proof that a section is not promoted.
  function knownSections() {
    return lastGood ?? staticSections;
  }

  function reset() {
    lastGood = null;
    cachedSections = null;
    cacheUntil = 0;
    refreshSequence += 1;
    publishedRefreshSequence = refreshSequence;
  }

  return { sections, knownSections, reset };
}
