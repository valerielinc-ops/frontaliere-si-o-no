// Harness for the locale-router equivalence + subrequest-budget tests (F16).
//
// It drives instances of the Worker (the live module; the frozen pre-F16
// snapshot it used to compare against was removed, see
// tests/locale-router-f16-memo-equivalence.test.ts) against a
// deterministic fake network, and returns what a client could observe:
// status, every header and a SHA-256 of the body, plus the list of `fetch`
// calls the Worker made. Runnable with plain node (no vitest needed).
//
// All data below is invented. Nothing reads the corpus or the network.
import { createHash } from 'node:crypto';
import {
  EXPIRED_JOB_EDGE_DATASET_PREFIX,
  EXPIRED_JOB_EDGE_SCHEMA_VERSION,
  EXPIRED_JOB_EDGE_SHARD_COUNT,
  expiredJobEdgeShardId,
} from '../../scripts/lib/expired-job-edge-dataset.mjs';

export const APEX = 'https://frontaliereticino.ch';
const BUILD_ID = '1001';

const ACTIVE_SLUGS = new Set([
  'active-engineer',
  'lingering-engineer', // expired in the registry but still published in its shard
  'alias-target-engineer',
  'numeric-engineer',
]);
const LIVE_ROOTS = new Set(['/en/find-jobs-zurich/', '/de/jobs-in-zurich/', '/cerca-lavoro-ticino/']);

const JOB_CANON_MAP = {
  // Expired and removed: the registry knows it, no live successor.
  'expired-engineer': { en: '/en/find-jobs-zurich', it: '/cerca-lavoro-ticino' },
  'lingering-engineer': { en: '/en/find-jobs-zurich' },
  // Moved canton: permanent redirect without destination probe.
  'drift-engineer': { en: '/en/find-jobs-zurich' },
  // Numeric suffix: destination probed on the owning shard.
  'numeric-engineer': { en: '/en/find-jobs-zurich' },
  // Registry alias: the slug segment differs in this locale.
  'alias-engineer': { alias: { en: '/en/find-jobs-zurich/alias-target-engineer/' } },
  // Registry alias to an expired job that only the edge dataset still serves.
  'edge-alias-engineer': { alias: { en: '/en/find-jobs-zurich/soft-landing-engineer/' } },
};

const EXPIRED_PAGE_PATH = '/en/find-jobs-zurich/soft-landing-engineer/';
const EDGE_TEMPLATE = `<!doctype html><html lang="en"><head><title>__FT_EDGE_TITLE__</title>
<meta property="og:title" content="__FT_EDGE_SOCIAL_TITLE__"><meta property="og:description" content="__FT_EDGE_SOCIAL_DESCRIPTION__">
<meta name="description" content="__FT_EDGE_DESCRIPTION__"><meta name="robots" content="noindex, follow">
<link rel="canonical" href="https://frontaliereticino.ch/__FT_EDGE_CANONICAL_PATH__">
__FT_EDGE_HREFLANG____FT_EDGE_JSONLD__<script>window.__EXPIRED_JOB_DATA__=__FT_EDGE_DATA__;</script>
__FT_EDGE_AD_SNIPPET__
</head><body>__FT_EDGE_BODY__</body></html>`;
const EDGE_PAGE = {
  slug: 'soft-landing-engineer',
  canonicalPath: EXPIRED_PAGE_PATH,
  title: 'Engineer',
  metaDescription: 'This listing has expired.',
  employer: 'Example GmbH',
  place: 'Zurich',
  canton: 'ZH',
  expiredAt: '2026-10-01',
  expiredMessage: 'This listing has expired.',
  similarHeading: 'Other active positions',
  boardUrl: '/en/find-jobs-zurich/',
  similarActiveJobs: [{ href: '/en/find-jobs-zurich/active-engineer/', title: 'Active engineer' }],
  alternates: [{ locale: 'en', href: EXPIRED_PAGE_PATH }],
  breadcrumbs: [{ name: 'Home', href: '/en/' }],
};

const html = (body) => new Response(`<!doctype html><html><body>${body}</body></html>`, {
  status: 200,
  headers: { 'content-type': 'text/html; charset=utf-8' },
});

function manifestResponse(mode, locale) {
  const base = {
    version: EXPIRED_JOB_EDGE_SCHEMA_VERSION,
    datasetPrefix: EXPIRED_JOB_EDGE_DATASET_PREFIX,
    locale,
    generation: 'gen-1',
    activeSections: [],
    shardCount: EXPIRED_JOB_EDGE_SHARD_COUNT,
    shardIds: [],
    coverage: { complete: true },
    template: EDGE_TEMPLATE,
    adSnippetHtml: '<script>adsbygoogle</script>',
  };
  switch (mode) {
    case 'missing': return new Response('not found', { status: 404 });
    case 'unavailable': return new Response('unavailable', { status: 503 });
    case 'bad-json': return new Response('{not json', { status: 200 });
    case 'wrong-locale': return Response.json({ ...base, locale: 'de' });
    case 'active': return Response.json({
      ...base,
      activeSections: ['zurigo'],
      shardIds: [expiredJobEdgeShardId(EXPIRED_PAGE_PATH)],
    });
    default: return Response.json(base); // 'inactive': what production serves today
  }
}

/**
 * Fake network. `spec` picks the behaviour of each dependency; unspecified
 * dependencies behave like a healthy production.
 */
export function createNetwork(spec = {}) {
  const calls = [];
  const state = {
    manifest: 'inactive',
    map: 'entries',
    marker: 'ok',
    registry: 'ok',
    ...spec,
  };
  async function fetchImpl(input, init = {}) {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input));
    const method = request ? request.method : init.method ?? 'GET';
    calls.push(`${method} ${url.hostname}${url.pathname}`);
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');

    if (url.hostname === 'cdn.frontaliereticino.ch') {
      if (url.pathname === '/cdn-build-id.txt') {
        if (state.marker === 'throw') throw new TypeError('network');
        return state.marker === 'ok' ? new Response(BUILD_ID) : new Response('no', { status: 503 });
      }
      if (url.pathname === '/edge/section-tree-layout.json') {
        if (state.registry === 'throw') throw new TypeError('network');
        if (state.registry === '404') return new Response('nf', { status: 404 });
        if (state.registry === '503') return new Response('no', { status: 503 });
        return Response.json({ version: 1, sections: {} });
      }
      const manifestMatch = url.pathname.match(new RegExp(`^${EXPIRED_JOB_EDGE_DATASET_PREFIX}/([a-z]{2})/manifest\\.json$`));
      if (manifestMatch) {
        if (state.manifest === 'throw') throw new TypeError('network');
        return manifestResponse(state.manifest, manifestMatch[1]);
      }
      if (url.pathname.startsWith(`${EXPIRED_JOB_EDGE_DATASET_PREFIX}/en/gen-1/`)) {
        return Response.json({
          version: EXPIRED_JOB_EDGE_SCHEMA_VERSION,
          locale: 'en',
          generation: 'gen-1',
          shardId: expiredJobEdgeShardId(EXPIRED_PAGE_PATH),
          coverage: { complete: true },
          pages: { [EXPIRED_PAGE_PATH]: EDGE_PAGE },
        });
      }
      if (url.pathname.startsWith(`/job-canon/releases/${BUILD_ID}/v2/`)) {
        if (state.map === 'throw') throw new TypeError('network');
        if (state.map === '404') return new Response('nf', { status: 404 });
        if (state.map === '503') return new Response('no', { status: 503 });
        return Response.json(JOB_CANON_MAP);
      }
      return new Response('nf', { status: 404 });
    }

    if (url.hostname.startsWith('origin-')) {
      const path = url.pathname.replace(/\/_tree\/[^/]+\//u, '/');
      const segments = path.split('/').filter(Boolean);
      const last = segments[segments.length - 1] ?? '';
      // The drifted job lives in the Zurich shard only.
      const driftedHere = last === 'drift-engineer' && url.hostname.startsWith('origin-zurigo-');
      if ((LIVE_ROOTS.has(path) && state.root !== 'missing') || ACTIVE_SLUGS.has(last) || driftedHere || path === '/en/') {
        return html(`origin ${path}`);
      }
      if (/^\/(?:en|de|fr)\/find-jobs-bern\/seedorf\/$/u.test(path)) return html('hub');
      return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
    }

    if (url.pathname === '/api/public-config/' || url.hostname.endsWith('cloudfunctions.net')
      || url.hostname.endsWith('run.app')) {
      return Response.json({ flags: { demo: true } }, { headers: { 'cache-control': 'public, s-maxage=300' } });
    }
    // Apex passthrough (home, robots, ...).
    return new Response(url.pathname === '/robots.txt' ? 'User-agent: *\nAllow: /\n' : '<html>apex</html>', {
      status: 200,
      headers: { 'content-type': url.pathname === '/robots.txt' ? 'text/plain' : 'text/html' },
    });
  }
  return { fetchImpl, calls, state };
}

const J = (slug, path = '/en/find-jobs-zurich/') => `${path}${slug}/`;

// [name, request init, network spec]
export const SCENARIOS = [
  ['active job, Zurich en', { path: J('active-engineer') }],
  ['active job, Ticino it', { path: J('active-engineer', '/cerca-lavoro-ticino/') }],
  ['active job HEAD', { path: J('active-engineer'), method: 'HEAD' }],
  ['active job with query', { path: `${J('active-engineer')}?utm_source=x` }],
  ['expired job still in shard', { path: J('lingering-engineer') }],
  ['expired job removed -> section root 301', { path: J('expired-engineer') }],
  ['expired job removed HEAD', { path: J('expired-engineer'), method: 'HEAD' }],
  ['canton drift 301', { path: J('drift-engineer', '/en/find-jobs-ticino/') }],
  ['numeric suffix alias 301', { path: '/en/find-jobs-zurich/numeric-engineer/123456/' }],
  ['numeric suffix alias with query', { path: '/en/find-jobs-zurich/numeric-engineer/123456/?ref=a' }],
  ['registry alias 301', { path: J('alias-engineer') }],
  ['unknown slug 404', { path: J('never-existed-engineer') }],
  ['unknown slug 404, map 404', { path: J('never-existed-engineer'), net: { map: '404' } }],
  ['unknown slug HEAD', { path: J('never-existed-engineer'), method: 'HEAD' }],
  ['unknown slug Ticino it', { path: J('never-existed-engineer', '/cerca-lavoro-ticino/') }],
  ['map unavailable (503)', { path: J('expired-engineer'), net: { map: '503' } }],
  ['map fetch throws', { path: J('expired-engineer'), net: { map: 'throw' } }],
  ['marker unavailable', { path: J('expired-engineer'), net: { marker: 'unavailable' } }],
  ['marker fetch throws', { path: J('expired-engineer'), net: { marker: 'throw' } }],
  ['registry 404', { path: '/en/find-jobs-zurich/numeric-engineer/123456/', net: { registry: '404' } }],
  ['registry 503', { path: '/en/find-jobs-zurich/numeric-engineer/123456/', net: { registry: '503' } }],
  ['registry fetch throws', { path: '/en/find-jobs-zurich/numeric-engineer/123456/', net: { registry: 'throw' } }],
  ['soft landing active, hit', { path: EXPIRED_PAGE_PATH, net: { manifest: 'active' } }],
  ['soft landing active, miss', { path: J('never-existed-engineer'), net: { manifest: 'active' } }],
  ['soft landing manifest missing (404)', { path: J('expired-engineer'), net: { manifest: 'missing' } }],
  ['soft landing manifest 503', { path: J('expired-engineer'), net: { manifest: 'unavailable' } }],
  ['soft landing manifest bad json', { path: J('expired-engineer'), net: { manifest: 'bad-json' } }],
  ['soft landing manifest wrong locale', { path: J('expired-engineer'), net: { manifest: 'wrong-locale' } }],
  ['soft landing manifest fetch throws', { path: J('expired-engineer'), net: { manifest: 'throw' } }],
  ['soft landing verification header', {
    path: EXPIRED_PAGE_PATH,
    headers: { 'x-frontaliere-expired-job-edge-verify': '1' },
    net: { manifest: 'active' },
  }],
  ['soft landing verification header, inactive manifest', {
    path: EXPIRED_PAGE_PATH,
    headers: { 'x-frontaliere-expired-job-edge-verify': '1' },
  }],
  ['hub, location', { path: '/en/find-jobs-bern/seedorf/' }],
  ['section root', { path: '/de/jobs-in-zurich/' }],
  ['home it', { path: '/' }],
  ['home en', { path: '/en/' }],
  ['robots.txt', { path: '/robots.txt' }],
  ['public config', { path: '/api/public-config/' }],
  ['article-ish page (altro)', { path: '/en/some-unknown-page/' }],
];

async function sha256(buffer) {
  return createHash('sha256').update(Buffer.from(buffer)).digest('hex');
}

/** What a client can observe of one response. */
export async function observe(response) {
  const headers = [...response.headers.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  return {
    status: response.status,
    headers,
    bodySha256: await sha256(await response.arrayBuffer()),
  };
}

function installGlobals(network) {
  const store = new Map();
  const cache = {
    match: async (key) => store.get(typeof key === 'string' ? key : key.url)?.clone(),
    put: async (key, response) => { store.set(typeof key === 'string' ? key : key.url, response.clone()); },
  };
  const previous = {
    fetch: globalThis.fetch, caches: globalThis.caches, info: console.info, error: console.error,
  };
  globalThis.fetch = network.fetchImpl;
  globalThis.caches = { default: cache };
  // Structured logs, split by kind: `request_profile` lines (new Worker only)
  // are kept apart so the remaining logs can be compared old against new.
  const profileLines = [];
  const logLines = [];
  const capture = (args) => {
    const first = args[0];
    if (first && typeof first === 'object' && first.event === 'request_profile') profileLines.push(first);
    else logLines.push(JSON.stringify(args));
  };
  console.info = (...args) => capture(args);
  console.error = (...args) => capture(args);
  return {
    profileLines,
    logLines,
    restore() {
      console.error = previous.error;
      globalThis.fetch = previous.fetch;
      if (previous.caches === undefined) delete globalThis.caches;
      else globalThis.caches = previous.caches;
      console.info = previous.info;
    },
  };
}

/**
 * Opens a warm-able isolate: fake network + cache + isolate state reset, then
 * `send()` any number of requests on that same state. `network.state` can be
 * changed between requests. `bundle` is the module namespace of the Worker
 * under test (default export + the reset hooks it exports).
 */
export function openSession(bundle, netSpec = {}) {
  const network = createNetwork(netSpec);
  const globals = installGlobals(network);
  bundle.resetSectionTreeLayoutCacheForTests();
  bundle.resetJobRecoveryMemosForTests?.();
  bundle.resetExpiredJobEdgeManifestMemoForTests?.();
  return {
    network,
    profileLines: globals.profileLines,
    async send(path, { method = 'GET', headers = {}, concurrentWith = [] } = {}) {
      const pending = [];
      const ctx = { waitUntil: (promise) => { pending.push(promise); } };
      const before = network.calls.length;
      const logsBefore = globals.logLines.length;
      const fire = (requestPath) => bundle.default.fetch(
        new Request(`${APEX}${requestPath}`, { method, headers }),
        {},
        ctx,
      );
      const responses = await Promise.all([fire(path), ...concurrentWith.map(fire)]);
      const observed = await observe(responses[0]);
      for (const other of responses.slice(1)) await other.arrayBuffer();
      await Promise.all(pending);
      return {
        observed,
        fetches: network.calls.slice(before),
        logs: globals.logLines.slice(logsBefore),
      };
    },
    close() { globals.restore(); },
  };
}

/**
 * One scenario on a fresh isolate. `repeat` > 1 re-sends the same request on the
 * same isolate state; `warmupPath` first sends a request for ANOTHER path (no
 * hit on the per-URL alias cache) and discards its result.
 */
export async function runScenario(bundle, scenario, { repeat = 1, warmupPath = null } = {}) {
  const [, init] = scenario;
  const session = openSession(bundle, init.net);
  try {
    if (warmupPath) await session.send(warmupPath);
    const results = [];
    for (let attempt = 0; attempt < repeat; attempt += 1) {
      results.push(await session.send(init.path, { method: init.method, headers: init.headers }));
    }
    return { results, profileLines: session.profileLines };
  } finally {
    session.close();
  }
}
