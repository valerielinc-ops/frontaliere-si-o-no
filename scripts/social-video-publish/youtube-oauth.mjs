import { createHash, randomBytes } from 'node:crypto';
import { apiJson } from './http.mjs';

const SCOPES = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly';

export function youtubeConsent({ clientId, port }) {
  if (!clientId || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Client o porta loopback YouTube non validi');
  }
  const redirectUri = `http://127.0.0.1:${port}/`;
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES,
    access_type: 'offline', prompt: 'consent', state, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  }).toString();
  return { url, state, verifier, redirectUri, clientId };
}

async function tokenRequest(params, fetchImpl) {
  const token = await apiJson(fetchImpl, 'Token YouTube', 'https://oauth2.googleapis.com/token', {
    method: 'POST', body: new URLSearchParams(params),
  });
  if (!token.access_token) throw new Error('Token YouTube assente');
  return token;
}

export async function exchangeYoutubeConsent({ flow, callbackUrl, clientSecret, fetchImpl = fetch }) {
  const callback = new URL(callbackUrl);
  if (callback.origin + callback.pathname !== flow.redirectUri || callback.hash || callback.username || callback.password
      || callback.searchParams.getAll('state').length !== 1 || callback.searchParams.get('state') !== flow.state
      || callback.searchParams.getAll('code').length !== 1 || !callback.searchParams.get('code')
      || callback.searchParams.has('error')) {
    throw new Error('Callback OAuth YouTube non valido');
  }
  const token = await tokenRequest({
    grant_type: 'authorization_code', client_id: flow.clientId, client_secret: clientSecret,
    code_verifier: flow.verifier, redirect_uri: flow.redirectUri, code: callback.searchParams.get('code'),
  }, fetchImpl);
  if (!token.refresh_token) throw new Error('Refresh token YouTube assente');
  return token.refresh_token;
}

export async function youtubeAccessToken(env, fetchImpl = fetch) {
  const { YOUTUBE_CLIENT_ID: client_id, SERVER_YOUTUBE_CLIENT_SECRET: client_secret,
    SERVER_YOUTUBE_REFRESH_TOKEN: refresh_token } = env;
  if (!client_id || !client_secret || !refresh_token) throw new Error('Credenziali YouTube assenti');
  return (await tokenRequest({ grant_type: 'refresh_token', client_id, client_secret, refresh_token }, fetchImpl)).access_token;
}
