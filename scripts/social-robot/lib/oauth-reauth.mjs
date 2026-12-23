import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { classifyOAuthCallback } from '../../lib/oauth-callback-state.mjs';
import { inspectLinkedInMember, persistLinkedInMemberAuthorization } from '../../lib/linkedin-member-access-token.mjs';

const AUTH = 'https://www.linkedin.com/oauth/v2/authorization';
const REDIRECT = 'http://localhost:8080/callback';
// LinkedIn rifiuta `openid` senza `profile` o `email` (openid_insufficient_scope_error).
const SCOPE = 'openid profile w_member_social';
const RENEWAL_WINDOW = 14 * 86_400_000;

export function memberAuthorizationUrl(clientId, state) {
  const url = new URL(AUTH);
  url.search = new URLSearchParams({
    client_id: clientId, response_type: 'code', scope: SCOPE, redirect_uri: REDIRECT, state,
  }).toString();
  return url.href;
}

/** Consume the callback in Chromium, before it can reach a local HTTP server. */
export async function getMemberAuthorizationCode(page, clientId, state, waitMs = 20_000) {
  let callback;
  await page.route(`${REDIRECT}**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.origin + url.pathname !== REDIRECT || !route.request().isNavigationRequest()
        || route.request().frame() !== page.mainFrame()) {
      await route.abort();
      return;
    }
    const pick = (name) => url.searchParams.getAll(name).length === 1 ? url.searchParams.get(name) : null;
    callback ??= classifyOAuthCallback({ code: pick('code'), error: pick('error'), state: pick('state') }, state);
    await route.fulfill({ status: 200, contentType: 'text/html', body: '<script>history.replaceState(null, "", "/callback")</script>' });
  });
  try {
    await page.goto(memberAuthorizationUrl(clientId, state), { timeout: waitMs, waitUntil: 'domcontentloaded' });
  } catch {
    // An interrupted navigation can still be on its way to the callback: only a
    // page that never left the start is given up at once.
    if (!callback && ['about:blank', 'chrome-error://chromewebdata/'].includes(page.url())) {
      return { status: 'navigation-failed' };
    }
  }
  // With consent already granted LinkedIn redirects from script, after the document has loaded.
  const deadline = Date.now() + waitMs;
  while (!callback && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  if (callback?.kind === 'success') return { status: 'authorized', code: callback.code };
  if (callback) return { status: 'callback-rejected' };
  // A remaining prompt can be a consent page, login or a security challenge.
  // Leave it to the owner when the app and requested permission cannot be verified.
  return { status: 'owner-required' };
}

export async function renewLinkedInMember({
  env, stateDir, openProfile, force = false, now = Date.now(), fetchImpl = fetch,
  inspect = inspectLinkedInMember, persist = persistLinkedInMemberAuthorization,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const mode = env.SOCIAL_TOKEN_REAUTH_MODE;
  if (!['dry', 'live'].includes(mode)) return 'off';
  const { LINKEDIN_MEMBER_CLIENT_ID: clientId, LINKEDIN_MEMBER_CLIENT_SECRET: clientSecret,
    LINKEDIN_MEMBER_ACCESS_TOKEN: oldToken, LINKEDIN_MEMBER_URN: memberUrn,
    LINKEDIN_MEMBER_REFRESH_TOKEN: refreshToken } = env;
  if (!clientId || !clientSecret || !oldToken || !/^urn:li:person:[\w-]+$/.test(memberUrn ?? '') || refreshToken) {
    return 'configuration-unverified';
  }
  const config = { clientId, clientSecret, memberUrn, fetchImpl };
  // The configured token may predate OpenID consent. Its identity is proved
  // on the newly authorized token before persistence, so preflight only checks
  // that the existing social token is active and belongs to this app.
  const expiry = await inspect(oldToken, { ...config, requireMember: false });
  if (!expiry || Date.parse(expiry) <= now) return 'existing-token-unverified';
  if (!force && Date.parse(expiry) - now >= RENEWAL_WINDOW) return 'not-due';
  if (mode === 'dry') return 'dry-due';

  const day = new Date(now).toISOString().slice(0, 10);
  try {
    await writeFile(join(stateDir, `linkedin-reauth-${day}`), '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error?.code === 'EEXIST') return 'daily-limit';
    return 'local-guard-failed';
  }

  const browser = await openProfile({ stateDir });
  try {
    let result;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const page = await browser.newPage();
      result = await getMemberAuthorizationCode(page, clientId, randomBytes(32).toString('hex'));
      await page.close();
      if (result.status !== 'navigation-failed') break;
      if (attempt === 0) await wait(2_000);
    }
    if (!result.code) return result.status;
    const tokenResponse = await fetchImpl('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: result.code,
        redirect_uri: REDIRECT, client_id: clientId, client_secret: clientSecret }),
    });
    const token = tokenResponse.ok ? (await tokenResponse.json()).access_token : null;
    if (typeof token !== 'string' || !token || token === oldToken) return 'exchange-unverified';
    const nextExpiry = await inspect(token, { ...config, requireMember: true });
    if (!nextExpiry || Date.parse(nextExpiry) <= Date.parse(expiry)) return 'new-token-unverified';
    return await persist({ env, oldToken, token, expiry: nextExpiry, fetchImpl });
  } finally {
    await browser.close().catch(() => {});
  }
}
