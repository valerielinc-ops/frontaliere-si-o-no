/**
 * «Is this ad still open?» before an assisted application is sold (owner decision 2026-12-31): only the posting's
 * own word stops a sale; anything unread, slow, blocked or unclear sells as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({ getRemoteConfigValue: vi.fn(async () => '') }));

import { SALE_POSTING_CHECK_RC_KEY, SALE_POSTING_LOOK_MS, postingClosedForSale } from '../functions/src/assistedApplicationSaleCheck.js';
import { JOB_ACTIVE_IDS_URL, JOB_DETAIL_BASE } from '../functions/src/assistedApplicationAiJob.js';
import { closureCodeOf, nativeClosureOf } from '../functions/src/assistedApplicationEmployerWithdrawal.js';

const JOB_URL = 'https://careers.example.ch/job/infermiere-4711/';
const ORDER = { jobId: 'ospedale-esempio-4711', jobUrl: JOB_URL };
const DETAIL_URL = `${JOB_DETAIL_BASE}/${ORDER.jobId}.json`;
const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
const filler = '<p>Cura dei pazienti e lavoro in squadra.</p>'.repeat(30);
const OPEN_PAGE = `<html lang="it"><body><h1>Infermiere</h1>${filler}<a href="/apply">Candidati ora</a></body></html>`;
const CLOSED_PAGE = `<html lang="it"><body><h1>Infermiere</h1><p>Questa posizione non è più disponibile.</p>${filler}</body></html>`;

type Page = { status?: number; body?: string; location?: string } | Error | 'hangs';

/** The web as the look sees it: an address not listed answers 404 on our CDN, and fails elsewhere. */
function web(pages: Record<string, Page>) {
  return vi.fn(async (address: string) => {
    const page = pages[address];
    if (page === 'hangs') return new Promise<Response>(() => {});
    if (page instanceof Error) throw page;
    if (!page) {
      if (address.startsWith('https://cdn.')) return new Response('', { status: 404 });
      throw new Error(`unexpected address ${address}`);
    }
    return new Response(page.body ?? '', { status: page.status ?? 200, headers: page.location ? { location: page.location } : {} });
  });
}

const look = (fetchImpl: any, { order = ORDER, ...options }: Record<string, any> = {}) => postingClosedForSale(order, {
  entry: 'board', readSwitch: async () => '', fetchImpl, resolve: publicDns, ...options,
});

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => { logged = vi.spyOn(console, 'log').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });

describe('the posting says it is closed: no sale', () => {
  it.each([
    ['HTTP 404', 'http_gone', { status: 404 }],
    ['HTTP 410', 'http_gone', { status: 410 }],
    ['its own closure statement', 'expired_body', { body: CLOSED_PAGE }],
  ])('%s', async (_label, code, page) => {
    expect(await look(web({ [JOB_URL]: page }))).toBe(true);
    expect(logged).toHaveBeenCalledExactlyOnceWith(`[assistedApplicationSale] not sold, posting closed entry=board code=${code}`);
    // The same proof that ends an application after the payment.
    expect(nativeClosureOf({ reason: code })).toMatchObject({ code: closureCodeOf({ reason: code }) });
  });

  it('Workday, by its own JSON', async () => {
    const jobUrl = 'https://esempio.wd3.myworkdayjobs.com/it-IT/Careers/job/Lugano/Contabile_JR01234';
    const api = 'https://esempio.wd3.myworkdayjobs.com/wday/cxs/esempio/Careers/job/Lugano/Contabile_JR01234';
    const fetchImpl = web({ [api]: { body: JSON.stringify({ jobPostingInfo: { canApply: false, posted: false } }) } });
    expect(await look(fetchImpl, { order: { jobId: ORDER.jobId, jobUrl } })).toBe(true);
    expect(logged.mock.calls[0][0]).toContain('code=ats_api_closed');
  });

  it('a pasted link, read once at its only address', async () => {
    const fetchImpl = web({ [JOB_URL]: { status: 404 } });
    expect(await look(fetchImpl, { order: { jobId: 'ext-0123456789abcdef01234567', jobUrl: JOB_URL } })).toBe(true);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('writes nothing of the order, the ad or the candidate in the log', async () => {
    await look(web({ [JOB_URL]: { status: 404 } }), { order: { ...ORDER, customerEmail: 'persona@example.com', orderId: 'order-1' } });
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/4711|example|order-1/);
  });
});

describe('any doubt sells', () => {
  it.each<[string, Page]>([
    ['an open page', { body: OPEN_PAGE }],
    ['a page with neither a closure nor a way to apply', { body: `<html lang="it"><body>${filler}</body></html>` }],
    ['an empty shell filled by script', { body: '<html><body><div id="root"></div></body></html>' }],
    ['a redirect to a list of jobs', { body: `<html lang="en"><body><h1>Search results</h1><p>25 jobs found</p>${filler}</body></html>` }],
    ['HTTP 403', { status: 403 }],
    ['HTTP 429', { status: 429 }],
    ['HTTP 500', { status: 500 }],
    ['an anti-bot page', { status: 200, body: '<title>Just a moment...</title><p>Checking your browser before accessing</p>' }],
    ['no network', new Error('ECONNRESET')],
  ])('%s', async (_label, page) => {
    expect(await look(web({ [JOB_URL]: page }))).toBe(false);
    expect(logged).not.toHaveBeenCalled();
  });

  it('never asks our own index: that a job left it proves nothing', async () => {
    const fetchImpl = web({ [JOB_URL]: { body: OPEN_PAGE } });
    expect(await look(fetchImpl)).toBe(false);
    expect(fetchImpl.mock.calls.map(([address]) => address)).toEqual([JOB_URL]);
    expect(fetchImpl).not.toHaveBeenCalledWith(JOB_ACTIVE_IDS_URL, expect.anything());
  });

  it('an address older than the published one, when the published ad is open', async () => {
    const postingUrl = 'https://careers.example.ch/job/infermiere-nuovo/4711/';
    const detail = { body: JSON.stringify({ description: 'Cura dei pazienti.', url: postingUrl, applyUrl: postingUrl }) };
    const pages = { [JOB_URL]: { status: 404 }, [DETAIL_URL]: detail };
    const open = web({ ...pages, [postingUrl]: { body: OPEN_PAGE } });
    expect(await look(open)).toBe(false);
    expect(open.mock.calls.map(([address]) => address)).toContain(postingUrl);
    expect(await look(web({ ...pages, [postingUrl]: { status: 410 } }))).toBe(true);
  });

  it('a page slower than the limit, without waiting for it', async () => {
    const started = performance.now();
    expect(await look(web({ [JOB_URL]: 'hangs' }), { lookMs: 30 })).toBe(false);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(SALE_POSTING_LOOK_MS).toBeLessThanOrEqual(4_000);
  });

  it('an order without an address', async () => {
    const fetchImpl = web({});
    expect(await look(fetchImpl, { order: { jobId: ORDER.jobId } })).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('the Remote Config switch', () => {
  it.each(['off', 'OFF', ' false ', '0'])('%j stops the check, page included', async (value) => {
    const fetchImpl = web({ [JOB_URL]: { status: 404 } });
    const readSwitch = vi.fn(async () => value);
    expect(await look(fetchImpl, { readSwitch })).toBe(false);
    expect(readSwitch).toHaveBeenCalledExactlyOnceWith(SALE_POSTING_CHECK_RC_KEY);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', async () => null],
    ['empty', async () => ''],
    ['on', async () => 'on'],
    ['unreadable', async () => { throw new Error('remote config down'); }],
  ])('is on when %s', async (_label, readSwitch) => {
    expect(await look(web({ [JOB_URL]: { status: 404 } }), { readSwitch })).toBe(true);
  });
});
