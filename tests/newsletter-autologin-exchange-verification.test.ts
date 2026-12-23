/** Redeeming a dated (`v1`) code verifies the address; nothing else does. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({
  createCustomToken: vi.fn(async () => 'custom-token'),
  getUserByEmail: vi.fn(async (_email: string): Promise<Record<string, unknown>> => ({ uid: 'reader' })),
  createUser: vi.fn(async (_input: Record<string, unknown>) => ({ uid: 'new-reader' })),
  updateUser: vi.fn(async () => ({})),
}));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => auth }));
vi.mock('../functions/src/newsletterResendWebhookCore.js', () => ({
  ensureAdminApp: vi.fn(), getAdminDb: vi.fn(), normalizeEmail: (value: string) => value.trim().toLowerCase(),
}));
vi.mock('../functions/src/remoteConfigSecrets.js', () => ({ getNewsletterSecrets: vi.fn(), getAutologinPolicyConfig: vi.fn() }));

import { handleSubscriptionManagement } from '../functions/src/newsletterSubscriptionManagement.js';
import { mintAutologinCode, resolveAutologinPolicy } from '../functions/src/lib/autologinCode.js';

const email = 'reader@example.com';
const secret = 'test-only-autologin';
const policy = resolveAutologinPolicy({ NEWSLETTER_AC_SCHEME: 'v1', NEWSLETTER_AC_TTL_DAYS: '30' });
const DAY = 86_400_000;

function exchange({ scheme = 'v1', now = Date.now(), subscriber = {} }: { scheme?: 'v1' | 'legacy'; now?: number; subscriber?: Record<string, unknown> } = {}) {
  const db = { collection: () => ({ doc: () => ({ get: async () => ({ exists: true, data: () => subscriber }) }) }) };
  return handleSubscriptionManagement({
    action: 'exchange_auth_code', email, token: mintAutologinCode(email, { secret, scheme, now }),
    secret, locale: 'it', autologinPolicy: policy, db,
  });
}

beforeEach(() => {
  for (const mock of Object.values(auth)) mock.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('exchange_auth_code and emailVerified', () => {
  it('verifies an account without a password on a v1 code, before minting the session', async () => {
    auth.getUserByEmail.mockResolvedValueOnce({ uid: 'reader', emailVerified: false, providerData: [] });
    expect((await exchange()).status).toBe(200);
    expect(auth.updateUser).toHaveBeenCalledWith('reader', { emailVerified: true });
    expect(auth.updateUser.mock.invocationCallOrder[0]).toBeLessThan(auth.createCustomToken.mock.invocationCallOrder[0]);
  });

  it('does not verify on a legacy code, which never expires', async () => {
    auth.getUserByEmail.mockResolvedValueOnce({ uid: 'reader', emailVerified: false, providerData: [] });
    expect((await exchange({ scheme: 'legacy' })).status).toBe(200);
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it('does not verify a password account', async () => {
    auth.getUserByEmail.mockResolvedValueOnce({ uid: 'reader', emailVerified: false, providerData: [{ providerId: 'password' }] });
    expect((await exchange()).status).toBe(200);
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it.each([['v1', true], ['legacy', false]] as const)('creates a missing account from a %s code with emailVerified %s', async (scheme, verified) => {
    auth.getUserByEmail.mockRejectedValueOnce(new Error('auth/user-not-found'));
    expect((await exchange({ scheme })).status).toBe(200);
    expect(auth.createUser).toHaveBeenCalledWith({ email, emailVerified: verified });
  });

  it.each([
    ['expired', { now: Date.now() - 45 * DAY }],
    ['revoked', { now: Date.now() - 2 * DAY, subscriber: { autologin_revoked_before: Date.now() } }],
    ['turned off', { subscriber: { autologin_enabled: false } }],
  ])('changes nothing when the code is %s', async (_label, options) => {
    expect((await exchange(options)).status).toBe(403);
    expect(auth.getUserByEmail).not.toHaveBeenCalled();
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(auth.createUser).not.toHaveBeenCalled();
    expect(auth.createCustomToken).not.toHaveBeenCalled();
  });
});
