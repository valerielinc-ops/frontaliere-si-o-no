import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../scripts/lib/onboarding-drip-candidates.mjs', () => ({
  loadOnboardingDripCandidates: vi.fn(),
}));

vi.mock('../scripts/lib/subscriberFromFirestoreRow.mjs', () => ({
  subscriberFromFirestoreRow: vi.fn((row: Record<string, unknown>) => (
    row.email === 'invalid-address' ? null : { email: row.email, locale: 'it' }
  )),
}));

import { loadOnboardingDripCandidates } from '../scripts/lib/onboarding-drip-candidates.mjs';
import { subscriberFromFirestoreRow } from '../scripts/lib/subscriberFromFirestoreRow.mjs';
import { buildQueue } from '../scripts/send-onboarding-drip.mjs';

describe('onboarding drip queue', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([[true], [false]])('signs the primary button, preferences and concierge: autologin_enabled %s', async (enabled) => {
    vi.stubEnv('NEWSLETTER_SECRET', 'drip-test-secret');
    vi.stubEnv('NEWSLETTER_AC_SCHEME', 'v1');
    const now = new Date('2026-11-08T12:00:00.000Z');
    const startedAt = new Date(now.getTime() - 2 * 86400000);
    vi.mocked(loadOnboardingDripCandidates).mockResolvedValue({
      docs: [{
        id: 'reader@example.invalid',
        ref: { path: 'newsletter_subscribers/reader@example.invalid' },
        data: () => ({ email: 'reader@example.invalid', drip_started_at: startedAt, drip_last_step: -1, autologin_enabled: enabled }),
      }],
    } as any);

    const [item] = await buildQueue(9, now, {} as any);
    vi.unstubAllEnvs();

    const urls = [...item.payload.html.matchAll(/href="(https:[^"]+)"/g)].map((m) => new URL(m[1].replace(/&amp;/g, '&')));
    const signed = urls.filter((url) => url.searchParams.has('ac'));
    if (!enabled) {
      expect(signed).toEqual([]);
      return;
    }
    expect(signed.map((url) => url.pathname).sort()).toEqual([
      '/automatizza-ricerca-lavoro-svizzera/', '/calcola-stipendio/', '/preferenze-newsletter',
    ]);
    for (const url of signed) expect(url.searchParams.get('ac')).toMatch(/^a1\./);
    for (const url of urls.filter((u) => /disiscri/.test(u.pathname) || u.searchParams.get('action'))) {
      expect(url.searchParams.has('ac')).toBe(false);
    }
  });

  it('keeps later due subscribers when an earlier due row has no usable email', async () => {
    const now = new Date('2026-11-08T12:00:00.000Z');
    const startedAt = new Date(now.getTime() - 2 * 86400000);
    const docs = [
      {
        id: 'invalid-address',
        ref: { path: 'newsletter_subscribers/invalid-address' },
        data: () => ({ drip_started_at: startedAt, drip_last_step: -1 }),
      },
      {
        id: 'valid@example.invalid',
        ref: { path: 'newsletter_subscribers/valid@example.invalid' },
        data: () => ({ email: 'valid@example.invalid', drip_started_at: startedAt, drip_last_step: -1 }),
      },
    ];
    vi.mocked(loadOnboardingDripCandidates).mockResolvedValue({ docs } as any);

    const queue = await buildQueue(9, now, {} as any);

    expect(queue).toHaveLength(1);
    expect(queue[0].email).toBe('valid@example.invalid');
    expect(queue[0].step).toBe(0);
    expect(subscriberFromFirestoreRow).toHaveBeenCalledTimes(2);
  });
});
