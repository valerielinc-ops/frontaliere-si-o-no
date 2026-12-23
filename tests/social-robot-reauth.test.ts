import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getMemberAuthorizationCode, memberAuthorizationUrl, renewLinkedInMember } from '../scripts/social-robot/lib/oauth-reauth.mjs';
import { inspectLinkedInMember, persistLinkedInMemberAuthorization, stageMemberAuthorization } from '../scripts/lib/linkedin-member-access-token.mjs';

const now = Date.parse('2026-12-30T12:00:00Z');
const expiry = '2027-01-11T12:00:00.000Z';
const nextExpiry = '2027-02-28T12:00:00.000Z';
const env = {
  SOCIAL_TOKEN_REAUTH_MODE: 'live',
  LINKEDIN_MEMBER_CLIENT_ID: 'client-test',
  LINKEDIN_MEMBER_CLIENT_SECRET: 'secret-test',
  LINKEDIN_MEMBER_ACCESS_TOKEN: 'token-original',
  LINKEDIN_MEMBER_URN: 'urn:li:person:member-test',
};
const dirs: string[] = [];
function stateDir() {
  const dir = mkdtempSync(join(tmpdir(), 'social-reauth-test-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakePage(outcome: 'code' | 'wrong-state' | 'login') {
  const frame = {};
  let handler: (route: unknown) => Promise<void>;
  const fulfill = vi.fn();
  return {
    close: vi.fn(),
    mainFrame: () => frame,
    route: vi.fn((_pattern: string, fn: typeof handler) => { handler = fn; }),
    goto: vi.fn(async (url: string) => {
      if (outcome === 'login') return;
      const state = outcome === 'wrong-state' ? 'wrong' : new URL(url).searchParams.get('state');
      await handler({
        fulfill,
        request: () => ({
          url: () => `http://localhost:8080/callback?code=one-time&state=${state}`,
          isNavigationRequest: () => true,
          frame: () => frame,
        }),
      });
    }),
    fulfill,
  };
}

describe('LinkedIn reauthorization', () => {
  it('pins callback origin and requested scope', () => {
    const url = new URL(memberAuthorizationUrl('client', 'state'));
    expect(url.origin).toBe('https://www.linkedin.com');
    expect(url.searchParams.get('scope')).toBe('openid profile w_member_social');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:8080/callback');
  });

  it.each([['code', 'authorized'], ['wrong-state', 'callback-rejected'], ['login', 'owner-required']] as const)(
    'classifies %s without allowing callback network traffic',
    async (input, expected) => {
      const page = fakePage(input);
      const result = await getMemberAuthorizationCode(page, 'client', 'state', 50);
      expect(result.status).toBe(expected);
      expect(page.fulfill).toHaveBeenCalledTimes(input === 'login' ? 0 : 1);
    },
  );

  it('leaves off and dry without opening the profile or writing RC', async () => {
    const openProfile = vi.fn();
    const persist = vi.fn();
    const inspect = vi.fn(async () => expiry);
    const args = { stateDir: stateDir(), openProfile, persist, inspect, now };
    expect(await renewLinkedInMember({ ...args, env: {} })).toBe('off');
    expect(await renewLinkedInMember({ ...args, env: { ...env, SOCIAL_TOKEN_REAUTH_MODE: 'dry' } })).toBe('dry-due');
    expect(openProfile).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  it('requires proven identity and binds a genuine change to a single daily attempt', async () => {
    const page = fakePage('code');
    const openProfile = vi.fn(async () => ({ newPage: async () => page, close: vi.fn(async () => {}) }));
    const inspect = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(expiry)
      .mockResolvedValueOnce(nextExpiry)
      .mockResolvedValueOnce(expiry);
    const persist = vi.fn(async () => 'renewed');
    const fetchImpl = vi.fn(async () => Response.json({ access_token: 'token-renewed' }));
    const args = { env, stateDir: stateDir(), openProfile, inspect, persist, now, fetchImpl };
    expect(await renewLinkedInMember(args)).toBe('existing-token-unverified');
    expect(openProfile).not.toHaveBeenCalled();
    expect(await renewLinkedInMember(args)).toBe('renewed');
    expect(await renewLinkedInMember({ ...args, force: true })).toBe('daily-limit');
    expect(openProfile).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(inspect).toHaveBeenNthCalledWith(1, 'token-original', expect.objectContaining({ requireMember: false }));
    expect(inspect).toHaveBeenCalledWith('token-renewed', expect.objectContaining({ requireMember: true }));
  });

  it('accepts the legacy social scope for preflight and requires OpenID to prove the member', async () => {
    const introspection = (scope: string) => Response.json({
      client_id: env.LINKEDIN_MEMBER_CLIENT_ID, active: true, scope,
      expires_at: Date.parse(expiry) / 1000,
    });
    const legacyFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(introspection('w_member_social'));
    expect(await inspectLinkedInMember('token-old', {
      clientId: env.LINKEDIN_MEMBER_CLIENT_ID, clientSecret: env.LINKEDIN_MEMBER_CLIENT_SECRET,
      memberUrn: env.LINKEDIN_MEMBER_URN, requireMember: false, fetchImpl: legacyFetch,
    })).toBe(expiry);
    expect(legacyFetch).toHaveBeenCalledTimes(1);

    const verifiedFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(introspection('openid profile w_member_social'))
      .mockResolvedValueOnce(Response.json({ sub: 'member-test' }));
    expect(await inspectLinkedInMember('token-new', {
      clientId: env.LINKEDIN_MEMBER_CLIENT_ID, clientSecret: env.LINKEDIN_MEMBER_CLIENT_SECRET,
      memberUrn: env.LINKEDIN_MEMBER_URN, requireMember: true, fetchImpl: verifiedFetch,
    })).toBe(expiry);
    expect(verifiedFetch).toHaveBeenCalledTimes(2);

    const legacyMemberFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(introspection('w_member_social'));
    expect(await inspectLinkedInMember('token-old', {
      clientId: env.LINKEDIN_MEMBER_CLIENT_ID, clientSecret: env.LINKEDIN_MEMBER_CLIENT_SECRET,
      memberUrn: env.LINKEDIN_MEMBER_URN, requireMember: true, fetchImpl: legacyMemberFetch,
    })).toBeNull();
    expect(legacyMemberFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['openid profile w_member_social', expiry],
    ['openid profile', null],
    ['openid w_member_social', null],
    ['openid profile w_member_social email', null],
  ])('checks the member grant %s', async (scope, expected) => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        client_id: env.LINKEDIN_MEMBER_CLIENT_ID, active: true, scope,
        expires_at: Date.parse(expiry) / 1000,
      })).mockResolvedValueOnce(Response.json({ sub: 'member-test' }));
    expect(await inspectLinkedInMember('token-test', {
      clientId: env.LINKEDIN_MEMBER_CLIENT_ID, clientSecret: env.LINKEDIN_MEMBER_CLIENT_SECRET,
      memberUrn: env.LINKEDIN_MEMBER_URN, requireMember: true, fetchImpl,
    })).toBe(expected);
  });

  it('waits for a callback that arrives after the document has loaded', async () => {
    const page = fakePage('code');
    const immediate = page.goto.getMockImplementation()!;
    page.goto.mockImplementation(async (url: string) => { setTimeout(() => { void immediate(url); }, 20); });
    expect((await getMemberAuthorizationCode(page, 'client', 'state', 500)).status).toBe('authorized');
  });

  it.each([403, 200])('rejects unavailable or wrong userinfo identity (%s)', async (status) => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        client_id: env.LINKEDIN_MEMBER_CLIENT_ID, active: true, scope: 'openid profile w_member_social',
        expires_at: Date.parse(expiry) / 1000,
      })).mockResolvedValueOnce(Response.json({ sub: 'different' }, { status }));
    expect(await inspectLinkedInMember('token-test', {
      clientId: env.LINKEDIN_MEMBER_CLIENT_ID, clientSecret: env.LINKEDIN_MEMBER_CLIENT_SECRET,
      memberUrn: env.LINKEDIN_MEMBER_URN, requireMember: true, fetchImpl,
    })).toBeNull();
  });

  it('persists only after the new OpenID grant proves the configured member', async () => {
    const page = fakePage('code');
    const openProfile = vi.fn(async () => ({ newPage: async () => page, close: vi.fn(async () => {}) }));
    const introspection = (scope: string, tokenExpiry: string) => Response.json({
      client_id: env.LINKEDIN_MEMBER_CLIENT_ID, active: true, scope,
      expires_at: Date.parse(tokenExpiry) / 1000,
    });
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(introspection('w_member_social', expiry))
      .mockResolvedValueOnce(Response.json({ access_token: 'token-renewed' }))
      .mockResolvedValueOnce(introspection('openid,profile,w_member_social', nextExpiry))
      .mockResolvedValueOnce(Response.json({ sub: 'member-test' }));
    const persist = vi.fn(async () => 'renewed');

    expect(await renewLinkedInMember({ env, stateDir: stateDir(), openProfile, fetchImpl, persist, now })).toBe('renewed');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({
      oldToken: 'token-original', token: 'token-renewed', expiry: nextExpiry,
    }));
  });

  it('retains conditional client defaults and rejects conditional server metadata', () => {
    const conditional = { audience: { value: 'conditional' } };
    const template = { parameters: { token: { defaultValue: { value: 'old' }, conditionalValues: conditional } } };
    expect(stageMemberAuthorization(template, 'token', 'old', 'new').template?.parameters.token.conditionalValues).toEqual(conditional);
    expect(stageMemberAuthorization(template, 'token', 'old', 'new', { unconditional: true }).error).toBe('precondition');
  });

  it('validates both ETags and reports the known partial write when server CAS conflicts', async () => {
    const tokenKey = 'LINKEDIN_MEMBER_ACCESS_TOKEN';
    const expiresKey = 'SERVER_LINKEDIN_MEMBER_ACCESS_TOKEN_EXPIRES_AT';
    const param = (value: string) => ({ defaultValue: { value } });
    const firebase = { parameters: { [tokenKey]: param(env[tokenKey]), LINKEDIN_MEMBER_CLIENT_ID: param(env.LINKEDIN_MEMBER_CLIENT_ID),
      LINKEDIN_MEMBER_CLIENT_SECRET: param(env.LINKEDIN_MEMBER_CLIENT_SECRET) } };
    const server = { parameters: { [expiresKey]: param(expiry) } };
    const writes: string[] = [];
    const fetchImpl: typeof fetch = vi.fn(async (request, options) => {
      const url = new URL(String(request));
      const isServer = url.pathname.includes('firebase-server');
      const data = isServer ? server : firebase;
      if (options?.method !== 'PUT') return Response.json(data, { headers: { etag: isServer ? 'server-etag' : 'firebase-etag' } });
      expect(new Headers(options.headers).get('if-match')).toBe(isServer ? 'server-etag' : 'firebase-etag');
      if (url.searchParams.has('validate_only')) return new Response(null, { status: 200 });
      writes.push(isServer ? 'server' : 'firebase');
      if (isServer) return new Response(null, { status: 412 });
      firebase.parameters[tokenKey] = JSON.parse(String(options.body)).parameters[tokenKey];
      return new Response(null, { status: 200 });
    });
    const result = await persistLinkedInMemberAuthorization({
      env: { ...env, FIREBASE_SERVICE_ACCOUNT_JSON: '{"project_id":"mock-project"}' },
      oldToken: env[tokenKey], token: 'token-renewed', expiry: nextExpiry,
      fetchImpl, getAccessToken: async () => 'mock-admin',
    });
    expect(result).toBe('rc-partial');
    expect(writes).toEqual(['firebase', 'server']);
    expect(server.parameters[expiresKey].defaultValue.value).toBe(expiry);
  });

  it('installs an on-demand login plist that follows runner/current', () => {
    const dir = stateDir();
    const plistPath = execFileSync('bash', ['scripts/social-robot/launchd.sh', 'install-login'], {
      encoding: 'utf8',
      env: { ...process.env, SR_SITE_REPO: process.cwd(), SR_NO_LAUNCHCTL: '1',
        SR_LAUNCH_AGENTS_DIR: dir, SR_LOG_DIR: dir, SOCIAL_ROBOT_STATE_DIR: dir },
    }).trim();
    const plist = readFileSync(plistPath, 'utf8');
    expect(plist).toContain('/runner/current/scripts/social-robot/run.mjs');
    expect(plist).not.toMatch(/\/runner\/[\da-f]{40}\//);
    expect(plist).not.toMatch(/RunAtLoad|StartCalendarInterval/);
  });
});
