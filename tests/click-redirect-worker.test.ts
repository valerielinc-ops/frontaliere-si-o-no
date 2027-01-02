/**
 * The Worker behind every link of our emails (infra/cloudflare-click-worker),
 * the script that puts it on click.frontaliereticino.ch, and the two zone
 * monitors that see the new host. Link shapes come from a delivered test
 * message; references, signatures and codes here are invented.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { COUNT_TIMEOUT_MS, MAILEROO_HOST, TRACKER_HOST, handleRequest, siteDestination } from '../infra/cloudflare-click-worker/click-redirect.js';
import { CLICK_ROUTE, CLICK_WORKER, run } from '../scripts/cf-click-worker.mjs';
import { isOttoRoute } from '../scripts/cf-otto-route-monitor.mjs';
import { CLICK_HOST, fetchErrorPaths, reportableUrl } from '../scripts/lib/cf-analytics.mjs';
import { classifySurface } from '../scripts/lib/cf-error-surface.mjs';

const SITE = 'https://frontaliereticino.ch';
const AUTOLOGIN = `${SITE}/cerca-lavoro-ticino/?ne=prova%40example.com&ac=FALSO-codice_di.prova~1&x=a%2Fb%20c+d&y=citt%C3%A0#sezione`;
const V3 = `https://${TRACKER_HOST}/v3/u12345/0123456789abcdef01234567`;
const v3 = (destination: string) => `${V3}/click?sig=Ab3-_defGHi&url=${encodeURIComponent(destination)}`;
const v2 = (payload: string, encoding: 'base64' | 'base64url' = 'base64') => `https://${TRACKER_HOST}/v2/redirect/${Buffer.from(payload).toString(encoding)}`;

const fetchMock = vi.fn();
let background: Promise<unknown>[];

async function visit(url: string, init: RequestInit = {}) {
  const headers = { 'CF-Connecting-IP': '203.0.113.7', 'User-Agent': 'Mozilla/5.0 test', ...init.headers };
  return handleRequest(new Request(url, { ...init, headers }), { waitUntil: (p: Promise<unknown>) => background.push(p) });
}

beforeEach(() => {
  background = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(null, { status: 302, headers: { Location: 'https://from-maileroo.example/' } }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a click on one of our pages', () => {
  it.each([
    ['v3', v3(AUTOLOGIN)],
    ['v3 with the space of a form encoder', `${V3}/click?sig=x&url=${encodeURIComponent(AUTOLOGIN)}`],
    ['v2 base64', v2(AUTOLOGIN)],
    ['v2 base64url without padding', v2(AUTOLOGIN, 'base64url')],
    ['v2 with encoded padding', v2(AUTOLOGIN).replace(/=/g, '%3D')],
    ['v2 JSON payload', v2(JSON.stringify({ id: 7, url: AUTOLOGIN }))],
  ])('%s: 302 to the destination byte for byte, autologin included', async (_name, link) => {
    const response = await visit(link);
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(AUTOLOGIN);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(background).toHaveLength(1);
  });

  it('exercises real padding and the url-safe alphabet in v2', async () => {
    const padded = ['', '1', '12'].map((tail) => `${SITE}/?ac=${tail}`);
    expect(padded.map((url) => v2(url).match(/=*$/)?.[0].length).sort()).toEqual([0, 1, 2]);
    const urlSafe = `${SITE}/?q=~~~???>>>`;
    expect(v2(urlSafe, 'base64url')).toMatch(/redirect\/.*[-_]/);
    for (const url of [...padded, urlSafe]) {
      for (const encoding of ['base64', 'base64url'] as const) {
        expect((await visit(v2(url, encoding))).headers.get('Location')).toBe(url);
      }
    }
  });

  it('hands the same click to Maileroo once, with the address and client of the visitor', async () => {
    const link = v3(AUTOLOGIN);
    await visit(link, { headers: { 'X-Forwarded-For': '198.51.100.1, 198.51.100.2', Cookie: 'a=b' } });
    await Promise.all(background);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [upstream, init] = fetchMock.mock.calls[0];
    expect(upstream).toBe(link.replace(TRACKER_HOST, MAILEROO_HOST));
    expect(init.redirect).toBe('manual');
    expect(init.headers.get('User-Agent')).toBe('Mozilla/5.0 test');
    // A single address: Maileroo records this header verbatim.
    expect(init.headers.get('X-Forwarded-For')).toBe('203.0.113.7');
    expect(init.headers.get('Cookie')).toBeNull();
  });

  it('does not wait for Maileroo, and survives it hanging or failing', async () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    expect((await visit(v3(AUTOLOGIN))).status).toBe(302);
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(COUNT_TIMEOUT_MS).toBeLessThan(30_000); // what waitUntil allows

    background = [];
    fetchMock.mockImplementation(async () => { throw new TypeError('network'); });
    expect((await visit(v3(AUTOLOGIN))).headers.get('Location')).toBe(AUTOLOGIN);
    await expect(Promise.all(background)).resolves.toBeDefined();
  });

  it('answers HEAD without counting a click, as Maileroo does not count it', async () => {
    const response = await visit(v3(AUTOLOGIN), { method: 'HEAD' });
    expect(response.headers.get('Location')).toBe(AUTOLOGIN);
    expect(background).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('never an open redirect', () => {
  it.each([
    'https://example.com/',
    'http://frontaliereticino.ch/',
    'javascript:alert(1)',
    '//frontaliereticino.ch/',
    'https://frontaliereticino.ch.evil.example/',
    'https://frontaliereticino.ch@evil.example/',
    'https://user:pass@frontaliereticino.ch/',
    'https://frontaliereticino.ch:8443/',
    'https://evil.example/https://frontaliereticino.ch/',
    'https://evil.example#https://frontaliereticino.ch/',
    'https://www.frontaliereticino.ch/',
    'https://cdn.frontaliereticino.ch/x.png',
    'https:/\\frontaliereticino.ch/',
    'https://frontaliereticino.ch\\@evil.example/',
    'https://frontaliereticino.ch//evil.example/',
    'https://frontaliereticino.ch/a//evil.example/',
    'https://frontaliereticino.ch/%2F%2Fevil.example/',
    'https://frontaliereticino.ch/%5cevil.example/',
    'https://frontaliereticino.ch/%0d%0aSet-Cookie:x',
    'https://frontaliereticino.ch/\r\nSet-Cookie: x=1',
    'https://frontaliereticino.ch/\n',
    'https://frontaliereticino.ch/a b',
    'https://frontaliereticino.ch/città/',
    ' https://frontaliereticino.ch/',
    '',
  ])('%j is left to Maileroo, in v3 and in v2', async (destination) => {
    expect(siteDestination(destination)).toBeNull();
    for (const link of [v3(destination), v2(destination || 'x')]) {
      const response = await visit(link);
      expect(response.headers.get('Location')).toBe('https://from-maileroo.example/');
    }
    expect(background).toHaveLength(0);
  });

  it('accepts our home and a nested address in the query, which is not a redirect', () => {
    for (const url of [SITE, `${SITE}/`, `${SITE}?a=1`, `${SITE}/de/?next=https://frontaliereticino.ch/`]) {
      expect(siteDestination(url)).toBe(url);
    }
  });
});

describe('everything else reaches Maileroo whole', () => {
  it.each([
    ['opens', `${V3}/open?sig=x`, MAILEROO_HOST],
    ['a click without a signature', `${V3}/click?url=${encodeURIComponent(SITE)}`, MAILEROO_HOST],
    ['two destinations', `${v3(SITE)}&url=https%3A%2F%2Fexample.com`, MAILEROO_HOST],
    ['a broken encoding', `${V3}/click?sig=x&url=https%3A%2F%2Ffrontaliereticino.ch%2F%`, MAILEROO_HOST],
    ['undecodable base64', `https://${TRACKER_HOST}/v2/redirect/%40%40%40`, TRACKER_HOST],
    ['a binary payload', `https://${TRACKER_HOST}/v2/redirect/_w_w_w==`, TRACKER_HOST],
    ['a payload with two addresses', v2(JSON.stringify({ a: SITE, b: 'https://example.com/' })), TRACKER_HOST],
    ['certificate renewal', `https://${TRACKER_HOST}/.well-known/acme-challenge/abc`, TRACKER_HOST],
    ['the root', `https://${TRACKER_HOST}/`, TRACKER_HOST],
  ])('%s', async (_name, link, host) => {
    await visit(link, { headers: { 'X-Forwarded-For': '198.51.100.1' } });
    expect(background).toHaveLength(0);
    const [sent] = fetchMock.mock.calls[0];
    expect(sent.url).toBe(link.replace(TRACKER_HOST, host));
    expect(sent.redirect).toBe('manual');
    expect(sent.headers.get('User-Agent')).toBe('Mozilla/5.0 test');
    expect(sent.headers.get('X-Real-IP')).toBe('203.0.113.7');
    // Towards our own host Cloudflare writes this header itself.
    expect(sent.headers.get('X-Forwarded-For')).toBe(host === MAILEROO_HOST ? '203.0.113.7' : null);
  });

  it('other methods keep their method and body', async () => {
    await visit(v3(AUTOLOGIN), { method: 'POST', body: 'a=1' });
    const [sent] = fetchMock.mock.calls[0];
    expect(sent.method).toBe('POST');
    expect(await sent.text()).toBe('a=1');
  });

  it('answers 502 when Maileroo is unreachable', async () => {
    fetchMock.mockRejectedValue(new TypeError('network'));
    expect((await visit(v3('https://example.com/'))).status).toBe(502);
  });
});

it('asks Cloudflare to fall through to Maileroo on an unexpected exception', async () => {
  const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() };
  await worker.fetch(new Request(v3(SITE)), {}, ctx);
  expect(ctx.passThroughOnException).toHaveBeenCalled();
});

it('logs nothing and cannot loop on its own route', () => {
  const dir = new URL('../infra/cloudflare-click-worker/', import.meta.url);
  const source = readFileSync(new URL('click-redirect.js', dir), 'utf8');
  const config = readFileSync(new URL('wrangler.toml', dir), 'utf8').replace(/^#.*$/gm, '');
  expect(source).not.toMatch(/console\./);
  expect(config).toMatch(/\[observability\]\s+enabled = false/);
  expect(config).not.toContain('global_fetch_strictly_public');
  expect(config).not.toMatch(/^routes?\s*=/m);
  expect(config).toContain(`name = "${CLICK_WORKER}"`);
});

describe('scripts/cf-click-worker.mjs', () => {
  function zone({ proxied = false, content = 'click.maileroo.net', routes = [] as Array<Record<string, unknown>> } = {}) {
    const state = { record: { id: 'rec', type: 'CNAME', content, proxied }, routes: [...routes] };
    const writes: string[] = [];
    const api = async (path: string, { method = 'GET', body }: { method?: string; body?: Record<string, unknown> } = {}) => {
      if (method !== 'GET') writes.push(`${method} ${path.replace('/zones/z/', '')}`);
      if (method === 'PATCH') Object.assign(state.record, body);
      if (method === 'POST') state.routes.push({ id: 'new', ...body });
      if (method === 'DELETE') state.routes = state.routes.filter((r) => !path.endsWith(`/${r.id}`));
      return path.includes('dns_records') ? [{ ...state.record }] : [...state.routes];
    };
    return { state, writes, api };
  }
  const go = (action: string, api: ReturnType<typeof zone>['api']) => run(action, { zoneId: 'z', api, log: () => {} });
  const foreign = { id: 'other', pattern: 'frontaliereticino.ch/*', script: 'frontaliere-locale-router' };

  it('on: route before proxy; off: route removed before the proxy; both repeatable', async () => {
    const z = zone({ routes: [foreign] });
    expect(await go('on', z.api)).toEqual({ proxied: true, route: CLICK_WORKER });
    expect(z.writes).toEqual(['POST workers/routes', 'PATCH dns_records/rec']);
    expect(z.state.routes[1]).toMatchObject({ pattern: CLICK_ROUTE, request_limit_fail_open: true });
    await go('on', z.api);
    expect(z.writes).toHaveLength(2);

    z.writes.length = 0;
    expect(await go('off', z.api)).toEqual({ proxied: false, route: null });
    expect(z.writes).toEqual(['DELETE workers/routes/new', 'PATCH dns_records/rec']);
    await go('off', z.api);
    expect(z.writes).toHaveLength(2);
    expect(z.state.routes).toEqual([foreign]);
  });

  it('status writes nothing', async () => {
    const z = zone();
    expect(await go('status', z.api)).toEqual({ proxied: false, route: null });
    expect(z.writes).toEqual([]);
  });

  it.each([
    `${CLICK_HOST}/v3/*`, `https://${CLICK_HOST}/*`, CLICK_HOST, `${CLICK_HOST}*`, '*.frontaliereticino.ch/v3/*', '*frontaliereticino.ch/*',
  ])('on refuses the host while %s is routed too; off still works', async (pattern) => {
    const other = { id: 'o', pattern, script: 'other' };
    const before = zone({ routes: [other] });
    await expect(go('on', before.api)).rejects.toThrow(/other routes/);
    expect(before.writes).toEqual([]);
    const after = zone({ proxied: true, routes: [other, { id: 'ours', pattern: CLICK_ROUTE, script: CLICK_WORKER }] });
    expect(await go('off', after.api)).toEqual({ proxied: false, route: null });
    expect(after.state.routes).toEqual([other]);
  });

  it('refuses a DNS record or a route it does not recognise, and an unknown action', async () => {
    const moved = zone({ content: 'elsewhere.example' });
    await expect(go('on', moved.api)).rejects.toThrow(/unexpected DNS/);
    const taken = zone({ routes: [{ id: 't', pattern: CLICK_ROUTE, script: 'someone-else' }] });
    await expect(go('off', taken.api)).rejects.toThrow(/belongs to someone-else/);
    await expect(go('', zone().api)).rejects.toThrow(/usage/);
    expect([...moved.writes, ...taken.writes]).toEqual([]);
  });
});

describe('zone monitors', () => {
  it('the OTTO alarm knows this route and nothing else on that Worker', () => {
    expect(isOttoRoute({ script: CLICK_WORKER, pattern: CLICK_ROUTE })).toBe(false);
    expect(isOttoRoute({ script: CLICK_WORKER, pattern: 'frontaliereticino.ch/*' })).toBe(true);
    expect(isOttoRoute({ script: 'someone-else', pattern: CLICK_ROUTE })).toBe(true);
  });

  it('error reports never print what a click path carries', async () => {
    const path = new URL(v2(AUTOLOGIN)).pathname;
    const dimensions = { edgeResponseStatus: 502, clientRequestHTTPHost: CLICK_HOST, clientRequestPath: path };
    expect(reportableUrl(dimensions)).toBe(`${CLICK_HOST}/v2/`);
    expect(reportableUrl({ ...dimensions, clientRequestPath: new URL(V3).pathname })).toBe(`${CLICK_HOST}/v3/`);
    expect(reportableUrl({ clientRequestHTTPHost: 'frontaliereticino.ch', clientRequestPath: '/v2/x' })).toBe('frontaliereticino.ch/v2/x');
    const fetchImpl = async () => new Response(JSON.stringify({
      data: { viewer: { zones: [{ httpRequestsAdaptiveGroups: [{ count: 3, dimensions }] }] } },
    }));
    expect(await fetchErrorPaths('t', 'z', { fetchImpl })).toEqual([{ status: 502, host: CLICK_HOST, path: '/v2/', count: 3 }]);
    expect(classifySurface({ host: CLICK_HOST, path: '/v2/' })).toBe('click-worker');
  });
});
