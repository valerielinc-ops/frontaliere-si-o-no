import { readFile, writeFile } from 'node:fs/promises';
import { GRAPH_API } from './lib/instagram-graph-constants.mjs';
import { createGithubIssue, resolveGithubIssue } from './lib/github-issue-creator.mjs';
import { checkThreadsTokenBinding, updateThreadsToken } from './lib/social-threads-token-store.mjs';
import { refreshThreadsAccessToken, THREADS_GRAPH, THREADS_USERNAME } from './social-video-publish/threads-oauth.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { apiJson } from './social-video-publish/http.mjs';
import { linkedinTokenStatus } from './social-video-publish/linkedin.mjs';
import { youtubeAccessToken } from './social-video-publish/youtube-oauth.mjs';
import { YOUTUBE_CHANNEL } from './social-video-publish/youtube.mjs';

const WORKFLOW = 'Social token health';
const CHANNELS = ['Facebook', 'LinkedIn', 'Threads', 'YouTube'];
const STATES = new Set(['ok', 'missing-config', 'expiry-unknown', 'invalid', 'expiring', 'refresh-failed', 'unavailable']);
const DAY_MS = 86_400_000;

async function facebook(env, now, fetchImpl) {
  const { FB_PAGE_ACCESS_TOKEN: token, FB_PAGE_ID: page } = env;
  if (!token || !page) return 'missing-config';
  // A Page token may inspect itself (verified on Graph 2026-12-24); the dedicated secret stays optional.
  const debug = env.SOCIAL_TOKEN_HEALTH_FACEBOOK_DEBUG_TOKEN || token;
  const url = new URL(GRAPH_API + '/debug_token');
  url.searchParams.set('input_token', token);
  const { data } = await apiJson(fetchImpl, 'Verifica Facebook', url, { headers: { Authorization: 'Bearer ' + debug } });
  if (data?.profile_id !== page || typeof data?.is_valid !== 'boolean') return 'unavailable';
  if (typeof data.expires_at !== 'number' || !Number.isSafeInteger(data.expires_at) || data.expires_at < 0) return 'expiry-unknown';
  if (data.expires_at > 0 && data.expires_at * 1000 - now.getTime() < 7 * DAY_MS) return 'expiring';
  return data.is_valid ? 'ok' : 'invalid';
}

async function linkedin(env, now, fetchImpl) {
  const { LINKEDIN_MEMBER_ACCESS_TOKEN: token, LINKEDIN_MEMBER_CLIENT_ID: clientId, LINKEDIN_MEMBER_CLIENT_SECRET: clientSecret } = env;
  if (!token || !clientId || !clientSecret) return 'missing-config';
  let verifiedClient = false;
  let verifiedExpiry;
  try {
    await linkedinTokenStatus({ token, clientId, clientSecret, now, fetchImpl: async (url, options) => {
      const response = await fetchImpl(url, options);
      if (response.ok) {
        const data = await response.clone().json().catch(() => null);
        verifiedClient = data?.client_id === clientId;
        if (verifiedClient && Number.isSafeInteger(data.expires_at) && data.expires_at > 0) {
          verifiedExpiry = data.expires_at * 1000;
        }
      }
      return response;
    } });
  } catch {
    return verifiedExpiry !== undefined && verifiedExpiry <= now.getTime() ? 'expiring' : 'unavailable';
  }
  return !verifiedClient || verifiedExpiry === undefined ? 'unavailable'
    : verifiedExpiry - now.getTime() < 7 * DAY_MS ? 'expiring' : 'ok';
}

async function youtube(env, fetchImpl) {
  if (!env.YOUTUBE_CLIENT_ID || !env.SERVER_YOUTUBE_CLIENT_SECRET || !env.SERVER_YOUTUBE_REFRESH_TOKEN) return 'missing-config';
  let invalidGrant = false;
  let token;
  try {
    token = await youtubeAccessToken(env, async (url, options) => {
      const response = await fetchImpl(url, options);
      if (response.status === 400) {
        const body = await response.clone().json().catch(() => null);
        invalidGrant = body?.error === 'invalid_grant';
      }
      return response;
    });
  } catch {
    return invalidGrant ? 'refresh-failed' : 'unavailable';
  }
  const profile = await apiJson(fetchImpl, 'Verifica YouTube', 'https://www.googleapis.com/youtube/v3/channels?part=id&mine=true', {
    headers: { Authorization: 'Bearer ' + token },
  });
  return profile.items?.length === 1 && profile.items[0].id === YOUTUBE_CHANNEL ? 'ok' : 'invalid';
}

export async function inspectThreadsToken(env, now, fetchImpl) {
  const { SERVER_THREADS_ACCESS_TOKEN: token, THREADS_APP_ID: app } = env;
  if (!token || !app) return { status: 'missing-config' };
  const options = { headers: { Authorization: 'Bearer ' + token } };
  const url = new URL('/debug_token', THREADS_GRAPH);
  // Il campione ufficiale Meta usa lo stesso grant utente per entrambe le chiavi.
  url.search = new URLSearchParams({ input_token: token, access_token: token }).toString();
  const { data } = await apiJson(fetchImpl, 'Introspezione Threads', url);
  if (data?.app_id !== app || !/^\d+$/u.test(data.user_id ?? '') || typeof data.is_valid !== 'boolean') return { status: 'unavailable' };
  if (!Number.isSafeInteger(data.expires_at) || data.expires_at <= 0) return { status: 'expiry-unknown' };
  const expiresAt = data.expires_at * 1000;
  const expiresIn = expiresAt - now.getTime();
  if (!data.is_valid) return { status: expiresIn <= 0 ? 'expiring' : 'invalid' };
  const profile = await apiJson(fetchImpl, 'Verifica Threads', THREADS_GRAPH + '/me?fields=id,username', options);
  if (profile.id !== data.user_id || profile.username !== THREADS_USERNAME || !Array.isArray(data.scopes)
    || !['threads_basic', 'threads_content_publish'].every((scope) => data.scopes.includes(scope))) return { status: 'invalid' };
  const issuedAt = Number.isSafeInteger(data.issued_at) && data.issued_at > 0 ? data.issued_at * 1000 : null;
  return { status: expiresIn < 7 * DAY_MS ? 'expiring' : 'ok', accountId: data.user_id, issuedAt, expiresAt };
}

export async function renewThreadsIfDue({ env, now, observed, refresh, preflight, store, fetchImpl }) {
  if (!observed.accountId || observed.issuedAt === null || now.getTime() - observed.issuedAt <= DAY_MS
    || observed.expiresAt <= now.getTime() || observed.expiresAt - observed.issuedAt <= DAY_MS) return observed.status;
  try {
    const previous = env.SERVER_THREADS_ACCESS_TOKEN;
    if (!await preflight({ previous, appId: env.THREADS_APP_ID })) return 'refresh-failed';
    const renewed = await refresh({ accessToken: previous, accountId: observed.accountId, now, fetchImpl });
    const attestation = await inspectThreadsToken({ ...env, SERVER_THREADS_ACCESS_TOKEN: renewed.accessToken }, now, fetchImpl);
    if (attestation.status !== 'ok' || attestation.accountId !== observed.accountId
      || attestation.issuedAt === null || attestation.issuedAt <= observed.issuedAt || attestation.expiresAt <= observed.expiresAt) return 'refresh-failed';
    if (renewed.accessToken === previous) return 'ok';
    return await store({ previous, replacement: renewed.accessToken, appId: env.THREADS_APP_ID }) ? 'ok' : 'refresh-failed';
  } catch {
    return 'refresh-failed';
  }
}

export async function collectTokenHealth({ env, now = new Date(), fetchImpl = fetch, threadsRenewal }) {
  const checkThreads = async () => {
    const observed = await inspectThreadsToken(env, now, fetchImpl);
    return threadsRenewal ? renewThreadsIfDue({ ...threadsRenewal, env, now, observed, fetchImpl }) : observed.status;
  };
  const checks = [() => facebook(env, now, fetchImpl), () => linkedin(env, now, fetchImpl), checkThreads, () => youtube(env, fetchImpl)];
  return Object.fromEntries(await Promise.all(checks.map(async (check, index) => {
    const status = await check().catch(() => 'unavailable');
    return [CHANNELS[index], status];
  })));
}

export async function reconcileTokenHealth({ health, resolve, openIssue = createGithubIssue, closeIssue = resolveGithubIssue }) {
  if (!health || Object.keys(health).length !== CHANNELS.length || CHANNELS.some((name) => !STATES.has(health[name]))) {
    throw new Error('Misura social token non valida');
  }
  for (const channel of CHANNELS) {
    const title = 'Social token health: ' + channel;
    if (resolve ? health[channel] === 'ok' : ['expiring', 'refresh-failed'].includes(health[channel])) {
      if (resolve) await closeIssue(title, { workflow: WORKFLOW, exactTitle: true });
      else await openIssue({ title, description: 'Stato verificato: `' + health[channel] + '`.', workflow: WORKFLOW, exactTitle: true });
    }
  }
}

export async function main({ env = process.env, args = process.argv.slice(2) } = {}) {
  const mode = env.SOCIAL_TOKEN_REAUTH_MODE ?? 'off';
  if (!['off', 'dry', 'live'].includes(mode)) throw new Error('Modalità social token non valida');
  if (mode === 'off') return console.log('Social token health: off');
  const resolve = args[0] === '--resolve';
  if (args.length !== (resolve ? 1 : 0) || !env.SOCIAL_TOKEN_HEALTH_REPORT) throw new Error('Richiesta social token health non valida');
  if (resolve) {
    if (mode === 'live') await reconcileTokenHealth({ health: JSON.parse(await readFile(env.SOCIAL_TOKEN_HEALTH_REPORT, 'utf8')), resolve });
    return;
  }
  let threadsRenewal;
  if (mode === 'live' && env.SOCIAL_TOKEN_HEALTH_THREADS_WEEKLY === 'true') {
    const credentials = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON ?? '');
    threadsRenewal = {
      refresh: refreshThreadsAccessToken,
      preflight: ({ previous, appId }) => checkThreadsTokenBinding({ credentials, previous, appId }),
      store: ({ previous, replacement, appId }) => updateThreadsToken({ credentials, previous, replacement, appId }),
    };
  }
  const health = await collectTokenHealth({ env, threadsRenewal });
  await writeFile(env.SOCIAL_TOKEN_HEALTH_REPORT, JSON.stringify(health), { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify(health));
  if (mode === 'live') await reconcileTokenHealth({ health, resolve });
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch(() => {
    console.error('Social token health: errore interno');
    process.exitCode = 1;
  });
}
