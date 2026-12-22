import { randomBytes } from 'node:crypto';
import { apiJson } from './http.mjs';

export const THREADS_REDIRECT_URI = 'https://frontaliereticino.ch/oauth/threads/callback';
export const THREADS_USERNAME = 'frontaliereticino';
export const THREADS_GRAPH = 'https://graph.threads.net/v1.0';
const THREADS_OAUTH = 'https://graph.threads.net';
const ID = /^\d{5,32}$/u;

export function threadsConsent({ clientId }) {
  if (!ID.test(clientId ?? '')) throw new Error('ID app Threads non valido');
  const state = randomBytes(32).toString('base64url');
  const url = new URL('https://threads.net/oauth/authorize');
  url.search = new URLSearchParams({
    client_id: clientId, redirect_uri: THREADS_REDIRECT_URI, response_type: 'code',
    scope: 'threads_basic,threads_content_publish', state,
  }).toString();
  return { url, clientId, state };
}

// Registrare prima di navigare nel browser privato, con service worker
// disabilitati e senza tracing. Il sito non deve ricevere codice e state.
export async function captureThreadsCallback(page, onCallback) {
  const target = (url) => url.origin + url.pathname === THREADS_REDIRECT_URI;
  let handled = false;
  const privateHeaders = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
  const handler = async (route) => {
    const callback = route.request().url();
    await route.fulfill({
      status: 200, contentType: 'text/html; charset=utf-8',
      headers: { ...privateHeaders, 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'" },
      // Pulisce l'indirizzo visibile senza navigare né contattare il sito.
      body: '<!doctype html><meta charset="utf-8"><script>history.replaceState(null, "", location.pathname)</script>Ritorno OAuth intercettato.',
    });
    if (handled || !new URL(callback).search) return;
    handled = true;
    await onCallback(callback);
  };
  await page.route(target, handler);
  return () => page.unroute(target, handler);
}

function profileMatches(profile, accountId) {
  return ID.test(profile.id ?? '') && (!accountId || profile.id === accountId)
    && profile.username === THREADS_USERNAME;
}

export async function threadsProfile(accessToken, accountId, fetchImpl = fetch) {
  if (!accessToken) throw new Error('Token Threads assente');
  const profile = await apiJson(fetchImpl, 'Profilo Threads', THREADS_GRAPH + '/me?fields=id,username', {
    headers: { Authorization: 'Bearer ' + accessToken },
  });
  if (!profileMatches(profile, accountId)) throw new Error('Identità Threads inattesa');
  return { id: profile.id };
}

function longLivedToken(response, now) {
  if (typeof response.access_token !== 'string' || !response.access_token
      || !Number.isSafeInteger(response.expires_in) || response.expires_in < 1
      || response.expires_in > 90 * 86400 || !Number.isFinite(now.getTime())) {
    throw new Error('Token Threads a lunga durata non verificato');
  }
  return {
    accessToken: response.access_token,
    expiresAt: new Date(now.getTime() + response.expires_in * 1000).toISOString(),
  };
}

export async function exchangeThreadsConsent({ flow, callbackUrl, clientSecret, now = new Date(), fetchImpl = fetch }) {
  let callback;
  try { callback = new URL(callbackUrl); } catch { throw new Error('Callback OAuth Threads non valido'); }
  const params = callback.searchParams;
  if (!ID.test(flow?.clientId ?? '') || !/^[\w-]{43}$/u.test(flow?.state ?? '') || !clientSecret
      || callback.origin + callback.pathname !== THREADS_REDIRECT_URI || callback.hash || callback.username || callback.password
      || params.getAll('state').length !== 1 || params.get('state') !== flow.state
      || params.getAll('code').length !== 1 || !params.get('code') || params.has('error')) {
    throw new Error('Callback OAuth Threads non valido');
  }
  const short = await apiJson(fetchImpl, 'Scambio codice Threads', THREADS_OAUTH + '/oauth/access_token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: flow.clientId, client_secret: clientSecret,
      redirect_uri: THREADS_REDIRECT_URI, code: params.get('code'),
    }),
  });
  const accountId = typeof short.user_id === 'string' || Number.isSafeInteger(short.user_id)
    ? String(short.user_id) : '';
  if (!ID.test(accountId) || typeof short.access_token !== 'string' || !short.access_token) {
    throw new Error('Risposta di consenso Threads non verificata');
  }
  const url = new URL(THREADS_OAUTH + '/access_token');
  url.search = new URLSearchParams({
    grant_type: 'th_exchange_token', client_secret: clientSecret, access_token: short.access_token,
  }).toString();
  const token = longLivedToken(await apiJson(fetchImpl, 'Token a lunga durata Threads', url), now);
  await threadsProfile(token.accessToken, accountId, fetchImpl);
  return { ...token, accountId };
}

export async function refreshThreadsAccessToken({ accessToken, accountId, now = new Date(), fetchImpl = fetch }) {
  await threadsProfile(accessToken, accountId, fetchImpl);
  const url = new URL(THREADS_OAUTH + '/refresh_access_token');
  url.search = new URLSearchParams({ grant_type: 'th_refresh_token', access_token: accessToken }).toString();
  const token = longLivedToken(await apiJson(fetchImpl, 'Rinnovo token Threads', url), now);
  await threadsProfile(token.accessToken, accountId, fetchImpl);
  return token;
}
