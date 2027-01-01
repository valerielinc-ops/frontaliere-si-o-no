import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { BORDER_WAIT_LOCALES, BORDER_WAIT_ROUTES, buildArchivePath, buildOggiPath, buildRootHubPath } from '../build-plugins/borderWaitData';
import { generateBorderWaitPages, type BorderWaitCurrent } from '../build-plugins/borderWaitPagesPlugin';
import { BORDER_READING_MAX_AGE_MS } from '../functions/src/borderWaitQuality.js';
import { planTrafficPublication, pruneObjectsArgs, readTrafficManifest, renderTrafficPages, verifyCanonicals } from '../scripts/publish-border-wait-html';
import {
  BORDER_WAIT_EDGE_MANIFEST, borderWaitEdgeObjectPath, createAgentSearchHeadHandler, createArticlesApiBaseHeadHandler,
  serveBorderWaitEdge,
} from '../infra/cloudflare-worker/locale-router.js';

const now = new Date('2026-12-28T15:01:00Z');
const snapshotAt = '2026-12-28T15:00:00.000Z';
const commit = 'b'.repeat(40);
const crossing = 'chiasso-brogeda';
const todayPaths = BORDER_WAIT_LOCALES.map((locale) => buildOggiPath(locale, crossing));
const current: BorderWaitCurrent = {
  updatedAt: snapshotAt,
  perCrossing: {
    [crossing]: {
      waitTimeMinutes: 18,
      source: 'tomtom',
      lastUpdate: snapshotAt,
      waitQuality: 'live',
      crossingProvider: 'tomtom',
      status: 'yellow',
    },
  },
};

describe('incremental border-wait HTML', () => {
  it('emits exactly the live canonicals and retains the ordinary render and weather fusion in all four languages', () => {
    const inputs = { current, history: [], a9Closures: null, archives: {} };
    const distDir = '/fixture/dist';
    const ogImageUrlResolver = (slug: string) => slug === crossing
      ? 'https://frontaliereticino.ch/og/border-wait/chiasso-brogeda.jpg'
      : undefined;
    const full = generateBorderWaitPages({ ...inputs, today: now, distDir, ogImageUrlResolver });
    const fast = renderTrafficPages(inputs, null, now, distDir, ogImageUrlResolver);
    expect(Object.keys(fast)).toEqual(BORDER_WAIT_ROUTES);
    expect(fast[buildArchivePath('it', crossing, '2026-11')]).toBeUndefined();
    expect(fast['/traffico-gottardo/']).toBeUndefined();
    for (const pathname of todayPaths) {
      expect(fast[pathname]).toMatch(/data-bw-observed-at="?1798470000000"?(?=\s|>)/);
      expect(fast[pathname]).toContain('chiasso-brogeda.jpg');
      expect(fast[pathname]).toContain('data-valico="chiasso"');
      expect(fast[pathname].replace(/\n<section[^>]*aria-labelledby="weatherFusion-chiasso"[\s\S]*?<\/section>\n/, ''))
        .toBe(full[pathname]);
    }
  }, 60_000);

  it('reuses published bytes and refuses already active, older or expired collection timestamps', () => {
    const first = planTrafficPublication(commit, snapshotAt, { [todayPaths[0]]: 'one' }, null, now.getTime());
    expect(first?.objects.size).toBe(1);
    const future = new Date(now.getTime() + 30 * 60_000);
    const newer = planTrafficPublication('c'.repeat(40), now.toISOString(), {
      [todayPaths[0]]: 'one',
      [todayPaths[1]]: 'two',
    }, first!.next, future.getTime());
    expect(newer?.objects.size).toBe(1);
    expect(newer?.next.pages[todayPaths[0]]).toBe(first?.next.pages[todayPaths[0]]);
    expect(planTrafficPublication(commit, snapshotAt, {}, newer!.next, future.getTime())).toBeNull();
    expect(planTrafficPublication(commit, snapshotAt, {}, first!.next, future.getTime())).toBeNull();
    expect(planTrafficPublication(commit, snapshotAt, {}, null, now.getTime() + 3 * 60 * 60_000)).toBeNull();
  });

  it('publishes for the first time when the store has no manifest, and stops on one it cannot read', () => {
    // `rclone cat` answers '' with exit 0 for a missing object and for an empty one.
    const store = (listing: string | number, content = '') => (args: string[]) => {
      if (args[0] === 'cat') return content;
      if (typeof listing === 'number') throw Object.assign(new Error('rclone'), { status: listing });
      return listing;
    };
    const read = (listing: string | number, content?: string) => readTrafficManifest(store(listing, content), ':s3:bucket');
    expect(read('')).toBeNull();
    expect(read('other.json\n')).toBeNull();
    expect(read(3)).toBeNull();
    expect(() => read(1)).toThrow('rclone');

    const first = planTrafficPublication(commit, snapshotAt, { [todayPaths[0]]: 'one' }, read(''), now.getTime());
    expect(first?.objects.size).toBe(1);
    expect(read('current.json\n', JSON.stringify(first!.next))).toEqual(first!.next);
    expect(() => read('current.json\n', '')).toThrow(SyntaxError);
    expect(() => read('current.json\n', '{"schemaVersion":1')).toThrow(SyntaxError);
    expect(() => read('current.json\n', '{"schemaVersion":2}')).toThrow('Invalid current traffic manifest');
  });

  it('removes old objects without asking the store for the time of each one, and never an active page', () => {
    const args = pruneObjectsArgs(':s3:bucket/edge/objects', '/tmp/active.txt');
    expect(args.slice(0, 2)).toEqual(['delete', ':s3:bucket/edge/objects']);
    expect(args).toContain('--use-server-modtime');
    expect(args[args.indexOf('--min-age') + 1]).toBe('48h');
    expect(args[args.indexOf('--exclude-from') + 1]).toBe('/tmp/active.txt');
  });

  it('recognizes the published pages behind the head tags of the Worker and the refused User-Agent', async () => {
    const page = (pathname: string) => `<html><head><title>${pathname}</title></head><body>18 min</body></html>`;
    const hubs = BORDER_WAIT_LOCALES.map(buildRootHubPath);
    const { next } = planTrafficPublication(
      commit, snapshotAt, Object.fromEntries(hubs.map((pathname) => [pathname, page(pathname)])), null, now.getTime(),
    )!;
    // The same handlers the Worker registers on `head`.
    const throughWorker = (html: string) => {
      let [first, last] = ['', ''];
      const head = { prepend: (tag: string) => { first += tag; }, append: (tag: string) => { last += tag; } };
      createArticlesApiBaseHeadHandler().element(head);
      createAgentSearchHeadHandler().element(head);
      expect(first && last).toBeTruthy();
      return html.replace('<head>', `<head>${first}`).replace('</head>', `${last}</head>`);
    };
    const site = (body: (pathname: string) => string, servedCommit = commit) => vi.fn(async (input, init) => (
      /^(?:node)?$/.test(new Headers(init?.headers).get('user-agent') ?? '')
        ? new Response('Forbidden', { status: 403 })
        : new Response(throughWorker(body(new URL(String(input)).pathname)), { headers: { 'X-Frontaliere-Traffic-Commit': servedCommit } })
    )) as unknown as typeof fetch;
    const wait = vi.fn(async () => {});

    expect(await verifyCanonicals(next, { fetchImpl: site(page), wait })).toEqual(hubs);
    expect(wait).not.toHaveBeenCalled();
    const older = site((pathname) => page(pathname).replace('18 min', '5 min'));
    await expect(verifyCanonicals(next, { fetchImpl: older, wait })).rejects.toThrow('verification failed');
    await expect(verifyCanonicals(next, { fetchImpl: site(page, 'c'.repeat(40)), wait })).rejects.toThrow('verification failed');
    expect(wait).toHaveBeenCalledTimes(8);
  });

  it('serves only a canonically listed page with a fresh manifest and fails open', async () => {
    const sha256 = 'a'.repeat(64);
    const manifest = {
      schemaVersion: 1,
      commit,
      snapshotAt,
      pages: Object.fromEntries(todayPaths.map((pathname) => [pathname, sha256])),
    };
    const fetchImpl = vi.fn(async (input: string) => {
      const pathname = new URL(input).pathname;
      if (pathname === BORDER_WAIT_EDGE_MANIFEST) return Response.json(manifest);
      if (pathname === borderWaitEdgeObjectPath(sha256)) {
        return new Response('traffic html', { headers: { 'Content-Type': 'text/html' } });
      }
      throw new Error('Unexpected fetch');
    });
    const route = (pathname: string, nowMs = now.getTime()) => {
      const url = new URL(pathname, 'https://frontaliereticino.ch');
      return serveBorderWaitEdge(new Request(url), url, { fetchImpl, now: nowMs });
    };
    for (const pathname of todayPaths) {
      const response = await route(pathname);
      expect(response?.headers.get('x-frontaliere-traffic-commit')).toBe(commit);
      expect(await response?.text()).toBe('traffic html');
    }
    fetchImpl.mockClear();
    expect(await route('/traffico-dogane/unknown/oggi/')).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    fetchImpl.mockClear();
    expect(await route(buildArchivePath('it', crossing, '2026-11'))).toBeNull();
    expect(await route('/traffico-gottardo/')).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    const expiresAt = Date.parse(snapshotAt) + BORDER_READING_MAX_AGE_MS;
    expect(await route(todayPaths[0], expiresAt - 1)).not.toBeNull();
    fetchImpl.mockClear();
    expect(await route(todayPaths[0], expiresAt)).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    fetchImpl.mockRejectedValueOnce(new Error('R2 timeout'));
    expect(await route(todayPaths[0])).toBeNull();
  });

  it('keeps the Worker loadable from the partial checkouts, which leave functions/ out', () => {
    const source = readFileSync(new URL('../infra/cloudflare-worker/locale-router.js', import.meta.url), 'utf8');
    expect(source).not.toMatch(/^\s*(?:import|export)\b[^;]*['"][^'"]*\/functions\//m);
  });
});
