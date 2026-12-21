import { describe, expect, it, vi } from 'vitest';
import { threadsVideo } from '../scripts/social-video-publish/threads.mjs';
import {
  captureThreadsCallback, exchangeThreadsConsent, refreshThreadsAccessToken, threadsConsent,
  THREADS_REDIRECT_URI,
} from '../scripts/social-video-publish/threads-oauth.mjs';

const accountId = '123456789';
const mediaId = '234567890';
const nativePostId = '345678901';
const token = 'fixture-token';
const username = 'frontaliereticino';
const now = new Date('2026-12-21T23:00:00Z');
const video = { url: 'https://cdn.frontaliereticino.ch/images/social/instagram/article-2026-12-21.mp4' };
const options = { accountId, token, wait: async () => {} };
const profile = { id: accountId, username };
const proof = {
  id: nativePostId, owner: { id: accountId }, username, media_type: 'VIDEO',
  permalink: 'https://www.threads.com/@frontaliereticino/post/example', shortcode: 'example',
  timestamp: '2026-12-21T23:00:11+0000',
};

function mockResponses(...values: unknown[]) {
  const fetchImpl = vi.fn<typeof fetch>();
  for (const value of values) {
    if (value instanceof Error) fetchImpl.mockRejectedValueOnce(value);
    else fetchImpl.mockResolvedValueOnce(Response.json(value));
  }
  return fetchImpl;
}

describe('Threads OAuth', () => {
  it('usa lo stesso redirect e i soli scope approvati, scambia il codice e verifica il profilo', async () => {
    const flow = threadsConsent({ clientId: '987654321' });
    expect(flow.url.searchParams.get('redirect_uri')).toBe(THREADS_REDIRECT_URI);
    expect(flow.url.searchParams.get('scope')).toBe('threads_basic,threads_content_publish');
    const fetchImpl = mockResponses(
      { access_token: 'short-fixture', user_id: accountId },
      { access_token: token, expires_in: 5184000 },
      profile,
    );
    await expect(exchangeThreadsConsent({
      flow, clientSecret: 'fixture-secret', callbackUrl: `${THREADS_REDIRECT_URI}?code=fixture&state=${flow.state}`,
      now, fetchImpl,
    })).resolves.toEqual({ accessToken: token, accountId, expiresAt: '2027-02-19T23:00:00.000Z' });
    const [first, second, third] = fetchImpl.mock.calls;
    expect(new URL(String(first[0])).search).toBe('');
    expect((first[1]?.body as URLSearchParams).get('code')).toBe('fixture');
    expect(new URL(String(second[0])).searchParams.get('grant_type')).toBe('th_exchange_token');
    expect(third[1]?.headers).toEqual({ Authorization: 'Bearer ' + token });
  });

  it('respinge callback estranei e state ambiguo senza rete', async () => {
    const flow = threadsConsent({ clientId: '987654321' });
    const fetchImpl = mockResponses();
    for (const callbackUrl of [
      `https://example.invalid/oauth/threads/callback?code=fixture&state=${flow.state}`,
      `${THREADS_REDIRECT_URI}?code=fixture&state=${flow.state}&state=duplicate`,
      `${THREADS_REDIRECT_URI}?code=fixture&state=wrong`,
    ]) {
      await expect(exchangeThreadsConsent({ flow, callbackUrl, clientSecret: 'fixture', fetchImpl })).rejects.toThrow('Callback');
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('intercetta il callback nel browser senza attraversare la rete', async () => {
    const page = { route: vi.fn(), unroute: vi.fn() };
    const onCallback = vi.fn();
    const cleanup = await captureThreadsCallback(page, onCallback);
    const [matches, handler] = page.route.mock.calls[0];
    const callback = THREADS_REDIRECT_URI + '?code=fixture';
    const fulfill = vi.fn();
    expect(matches(new URL(callback))).toBe(true);
    expect(matches(new URL('https://example.invalid?code=fixture'))).toBe(false);
    await handler({ request: () => ({ url: () => callback }), fulfill });
    expect(fulfill).toHaveBeenCalledWith(expect.objectContaining({
      status: 200, body: expect.stringContaining('history.replaceState'),
    }));
    await handler({ request: () => ({ url: () => callback }), fulfill });
    expect(onCallback).toHaveBeenCalledOnce();
    await handler({ request: () => ({ url: () => THREADS_REDIRECT_URI }), fulfill });
    expect(fulfill).toHaveBeenLastCalledWith(expect.objectContaining({ status: 200 }));
    expect(onCallback).toHaveBeenCalledWith(callback);
    await cleanup();
    expect(page.unroute).toHaveBeenCalledWith(matches, handler);
  });

  it('rinnova soltanto il token che corrisponde al profilo atteso', async () => {
    const fetchImpl = mockResponses(profile, { access_token: 'fresh-fixture', expires_in: 5184000 }, profile);
    await expect(refreshThreadsAccessToken({ accessToken: token, accountId, fetchImpl, now }))
      .resolves.toMatchObject({ accessToken: 'fresh-fixture' });
    expect(new URL(String(fetchImpl.mock.calls[1][0])).searchParams.get('grant_type')).toBe('th_refresh_token');
    const wrong = mockResponses({ ...profile, username: 'wrong' });
    await expect(refreshThreadsAccessToken({ accessToken: token, accountId, fetchImpl: wrong, now })).rejects.toThrow('Identità');
    expect(wrong).toHaveBeenCalledOnce();
  });
});

describe('Threads video', () => {
  it('limita il testo conservando keyword, link in bio e nota richiesta', () => {
    const adapter = threadsVideo({ ...options, fetchImpl: mockResponses() });
    const manifest = {
      script: { kind: 'article', searchKeyword: 'lavorare in Ticino', summary: '🌱'.repeat(400), scenes: [] },
      lines: [], aiDisclosureInVideo: true,
    };
    const caption = adapter.caption(manifest);
    expect(caption.length).toBeLessThanOrEqual(500);
    expect(caption.split('\n')[0]).toBe('lavorare in Ticino');
    expect(caption).toContain('link in bio.');
    expect(caption.endsWith('Voce sintetica.')).toBe(true);
    expect(adapter.caption({ ...manifest, aiDisclosureInVideo: false })).not.toContain('Voce sintetica.');
  });

  it('in dry verifica il container senza chiamare threads_publish', async () => {
    const fetchImpl = mockResponses(profile, { id: mediaId }, { id: mediaId, status: 'IN_PROGRESS' },
      { id: mediaId, status: 'FINISHED' });
    const checkpoint = vi.fn();
    await expect(threadsVideo({ ...options, fetchImpl }).create({
      mode: 'dry', caption: 'Test', video, checkpoint, now,
    })).resolves.toEqual({ evidence: 'unpublished-container' });
    expect(checkpoint).toHaveBeenCalledWith({ mediaId });
    expect(fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/threads_publish'))).toHaveLength(0);
    expect(fetchImpl.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });

  it('in live salva l’intento prima della pubblicazione e riconcilia post e proprietario', async () => {
    const events: string[] = [];
    const fetchImpl = mockResponses(profile, { id: mediaId }, { id: mediaId, status: 'FINISHED' },
      { id: nativePostId }, proof);
    const tracedFetch: typeof fetch = (...args) => {
      if (String(args[0]).endsWith('/threads_publish')) events.push('publish');
      return fetchImpl(...args);
    };
    const checkpoint = vi.fn(({ stage }) => { if (stage === 'publish-requested') events.push(stage); });
    await expect(threadsVideo({ ...options, fetchImpl: tracedFetch }).create({
      mode: 'live', caption: 'Test', video, checkpoint, now,
    })).resolves.toEqual({ evidence: 'exact-thread', nativePostId, publishedAt: '2026-12-21T23:00:11.000Z' });
    expect(events).toEqual(['publish-requested', 'publish']);
    expect(checkpoint).toHaveBeenLastCalledWith({ nativePostId }, { stage: 'publish-requested', mediaId });
  });

  it('dopo publish ambiguo non ripete mutazioni, anche se il container è noto', async () => {
    const fetchImpl = mockResponses(profile, { id: mediaId }, { id: mediaId, status: 'FINISHED' },
      new Error('ambiguous'), profile);
    const adapter = threadsVideo({ ...options, fetchImpl });
    const checkpoint = vi.fn();
    await expect(adapter.create({ mode: 'live', caption: 'Test', video, checkpoint, now })).rejects.toThrow('non conclusiva');
    await expect(adapter.reconcile({ mode: 'live', mediaId, stage: 'publish-requested' })).rejects.toThrow('riconciliazione');
    expect(fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/threads_publish'))).toHaveLength(1);
  });

  it('rifiuta ricevute di un altro account e testi oltre 500 anche prima della creazione', async () => {
    const fetchImpl = mockResponses(profile, { ...proof, owner: { id: '567890123' } });
    const adapter = threadsVideo({ ...options, fetchImpl });
    await expect(adapter.reconcile({ mode: 'live', nativePostId, startedAt: now.toISOString() })).rejects.toThrow('identità');
    await expect(adapter.create({ mode: 'dry', caption: 'x'.repeat(501), video, checkpoint: vi.fn(), now })).rejects.toThrow('non valido');
    expect(fetchImpl.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
});
