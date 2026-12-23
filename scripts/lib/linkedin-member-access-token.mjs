import { readFirebaseServiceAccountCredentials } from './firebase-service-account-credentials.mjs';
import { RC_SCOPE, remoteConfigTemplateUrl, stageRcParamValue, updateRcTemplateWithEtag, setRcParamWithEtag } from './remote-config-admin.mjs';

import { getServiceAccountAccessToken } from './google-service-account-token.mjs';

const LINKEDIN_MEMBER_REFRESH_TOKEN_RC_PARAM = 'LINKEDIN_MEMBER_REFRESH_TOKEN';

/** Persist a replacement member refresh token without logging its value. */
export async function persistLinkedInMemberRefreshToken(refreshToken, {
  env = process.env,
  setRemoteConfigParam = setRcParamWithEtag,
} = {}) {
  const value = String(refreshToken || '').trim();
  if (!value) throw new Error('LinkedIn returned an empty member refresh token');
  const credentials = readFirebaseServiceAccountCredentials(env, {
    purpose: 'persist the rotated LinkedIn member refresh token',
  });
  if (!credentials) {
    throw new Error('Firebase service-account credentials are unavailable; cannot persist the rotated LinkedIn member refresh token');
  }
  const result = await setRemoteConfigParam({
    credentials,
    name: LINKEDIN_MEMBER_REFRESH_TOKEN_RC_PARAM,
    value,
    description: 'LinkedIn member refresh token; replaced when LinkedIn rotates it.',
    versionDescription: 'persist rotated LinkedIn member refresh token',
  });
  if (!result?.ok) {
    throw new Error(`Could not persist the rotated LinkedIn member refresh token to Remote Config (${result?.detail || 'write failed'})`);
  }
  return true;
}

/** Resolve the LinkedIn member token without logging access or refresh tokens. */
export async function getLinkedInMemberAccessToken({
  env = process.env,
  fetchImpl = fetch,
  log = () => {},
  persistRefreshToken = persistLinkedInMemberRefreshToken,
} = {}) {
  const refreshToken = String(env.LINKEDIN_MEMBER_REFRESH_TOKEN || '').trim();
  const clientId = String(env.LINKEDIN_MEMBER_CLIENT_ID || '').trim();
  const clientSecret = String(env.LINKEDIN_MEMBER_CLIENT_SECRET || '').trim();
  const staticToken = String(env.LINKEDIN_MEMBER_ACCESS_TOKEN || '').trim() || null;

  if (refreshToken && clientId && clientSecret) {
    let response;
    let payload;
    try {
      response = await fetchImpl('https://www.linkedin.com/oauth/v2/accessToken', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: clientId,
          client_secret: clientSecret,
        }),
      });
      payload = await response.json().catch(() => ({}));
    } catch (error) {
      log(`LinkedIn member token refresh unavailable (${String(error?.name || 'network error')})`);
      return staticToken;
    }
    if (payload?.access_token) {
      const nextRefreshToken = String(payload.refresh_token || '').trim();
      if (nextRefreshToken && nextRefreshToken !== refreshToken) {
        await persistRefreshToken(nextRefreshToken, { env });
        log('LinkedIn member refresh token rotated and persisted to Remote Config');
      }
      log(`LinkedIn member token refreshed (expires in ${Number(payload.expires_in) || 'unknown'}s)`);
      return payload.access_token;
    }
    log(`LinkedIn member token refresh unavailable (HTTP ${response.status}); using configured access token if present`);
  }
  return staticToken;
}

export async function inspectLinkedInMember(token, { clientId, clientSecret, memberUrn, requireMember, fetchImpl = fetch }) {
  const options = { redirect: 'error', signal: AbortSignal.timeout(20_000) };
  const response = await fetchImpl('https://www.linkedin.com/oauth/v2/introspectToken', {
    ...options, method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token, client_id: clientId, client_secret: clientSecret }),
  });
  if (!response.ok) return null;
  const data = await response.json();
  const scope = typeof data.scope === 'string' ? data.scope.split(/[ ,]+/).filter(Boolean) : data.scope;
  const scopeSet = new Set(Array.isArray(scope) ? scope : []);
  const memberScopes = ['openid', 'profile', 'w_member_social'];
  const verifiedMemberScopes = scopeSet.has('openid') && scopeSet.has('w_member_social')
    && scope.length === scopeSet.size && [...scopeSet].every((value) => memberScopes.includes(value));
  const legacySocialScopes = scope?.length === 1 && scopeSet.has('w_member_social');
  const expiry = new Date(Number(data.expires_at) * 1_000);
  if (data.active !== true || data.client_id !== clientId
      || !(verifiedMemberScopes || (!requireMember && legacySocialScopes))
      || !Number.isFinite(+expiry)) return null;
  if (requireMember) {
    const identity = await fetchImpl('https://api.linkedin.com/v2/userinfo', {
      ...options, headers: { Authorization: `Bearer ${token}` },
    });
    if (!identity.ok) return null;
    const { sub } = await identity.json();
    if (typeof sub !== 'string' || `urn:li:person:${sub}` !== memberUrn) return null;
  }
  return expiry.toISOString();
}

const MEMBER_TOKEN = 'LINKEDIN_MEMBER_ACCESS_TOKEN';
const SERVER_TOKEN = 'SERVER_LINKEDIN_MEMBER_ACCESS_TOKEN';
const SERVER_EXPIRY = 'SERVER_LINKEDIN_MEMBER_ACCESS_TOKEN_EXPIRES_AT';

function hasGroupedParam(template, name) {
  return Object.values(template.parameterGroups ?? {}).some(({ parameters }) => Object.hasOwn(parameters ?? {}, name));
}

/** Preserve conditional overrides and compare only the effective default consumed by the loader. */
export function stageMemberAuthorization(template, name, expected, next, { unconditional = false } = {}) {
  const parameter = template.parameters?.[name];
  if (hasGroupedParam(template, name) || parameter?.defaultValue?.value !== expected
      || (unconditional && Object.keys(parameter?.conditionalValues ?? {}).length)) return { error: 'precondition' };
  return stageRcParamValue(template, name, next, 'Verified LinkedIn member authorization');
}

/** Token first, then the server expiry. Each validated mutation uses its pinned template ETag. */
export async function persistLinkedInMemberAuthorization({
  env, oldToken, token, expiry, fetchImpl = fetch, getAccessToken = getServiceAccountAccessToken,
}) {
  const credentials = readFirebaseServiceAccountCredentials(env);
  if (!credentials) return 'rc-unavailable';
  const accessToken = await getAccessToken(credentials, RC_SCOPE);
  const url = (namespace) => remoteConfigTemplateUrl(credentials.project_id, namespace);
  const read = async (namespace) => {
    const response = await fetchImpl(url(namespace), {
      redirect: 'error', headers: { Authorization: `Bearer ${accessToken}`, 'Accept-Encoding': 'gzip' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok || !response.headers.get('etag')) throw new Error('rc-read');
    return { etag: response.headers.get('etag'), template: await response.json() };
  };
  const [firebase, server] = await Promise.all([read('firebase'), read('firebase-server')]);
  const exactDefault = (snapshot, name) => snapshot.template.parameters?.[name]?.defaultValue?.value;
  const priorExpiry = exactDefault(server, SERVER_EXPIRY);
  const clientKey = 'LINKEDIN_MEMBER_CLIENT_ID';
  const secretKey = 'LINKEDIN_MEMBER_CLIENT_SECRET';
  const configMatches = (snapshot) => exactDefault(snapshot, clientKey) === env[clientKey]
    && exactDefault(snapshot, secretKey) === env[secretKey]
    && !hasGroupedParam(snapshot.template, clientKey) && !hasGroupedParam(snapshot.template, secretKey);
  if (!configMatches(firebase) || !Number.isFinite(Date.parse(priorExpiry))
      || [MEMBER_TOKEN, SERVER_TOKEN].some((name) => Object.hasOwn(server.template.parameters ?? {}, name)
          || hasGroupedParam(server.template, name))) return 'rc-precondition';
  const tokenStage = (template) => stageMemberAuthorization(template, MEMBER_TOKEN, oldToken, token);
  const expiryStage = (template) => stageMemberAuthorization(template, SERVER_EXPIRY, priorExpiry, expiry, { unconditional: true });
  const change = (namespace, baseline, stage, validateOnly) => updateRcTemplateWithEtag({
    credentials, namespace, stage, validateOnly, attempts: 1,
    getAccessToken: async () => accessToken, versionDescription: 'Verified LinkedIn member authorization',
    fetchImpl: async (request, options) => {
      const response = await fetchImpl(request, { ...options, redirect: 'error' });
      if (String(options?.method ?? 'GET') === 'GET' && response.headers.get('etag') !== baseline.etag) {
        return new Response(null, { status: 412 });
      }
      return response;
    },
  });
  try {
    const [tokenValidation, expiryValidation] = await Promise.all([
      change('firebase', firebase, tokenStage, true), change('firebase-server', server, expiryStage, true),
    ]);
    if (!tokenValidation.validated || (!expiryValidation.validated && !expiryValidation.ok)) return 'rc-validation';
    const written = await change('firebase', firebase, tokenStage, false);
    if (!written.ok) return written.ambiguous ? 'rc-partial' : 'rc-token-conflict';
    const confirmed = await read('firebase');
    if (!configMatches(confirmed) || exactDefault(confirmed, MEMBER_TOKEN) !== token) return 'rc-partial';
    const expiryWritten = await change('firebase-server', server, expiryStage, false);
    if (!expiryWritten.ok) return 'rc-partial';
    const [current, latest] = await Promise.all([read('firebase'), read('firebase-server')]);
    return configMatches(current) && exactDefault(current, MEMBER_TOKEN) === token
      && exactDefault(latest, SERVER_EXPIRY) === expiry ? 'renewed' : 'rc-partial';
  } catch {
    return 'rc-partial';
  }
}
