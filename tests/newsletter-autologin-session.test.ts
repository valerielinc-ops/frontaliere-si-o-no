/** The link credential against the session already open in the browser. */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideAutologinSession } from '../services/newsletterAutologinSession';

const LINK = 'reader@example.com';
const JOB = '/cerca-lavoro-ticino/infermiere-lugano/';
const decide = (currentUser: Parameters<typeof decideAutologinSession>[0]['currentUser'], over: Partial<Parameters<typeof decideAutologinSession>[0]> = {}) =>
  decideAutologinSession({ pathname: JOB, currentUser, linkEmail: LINK, code: 'a1.zz.abc', ...over });

describe('decideAutologinSession', () => {
  it('exchanges when nobody, or only an anonymous session, is signed in', () => {
    expect(decide(null)).toBe('exchange');
    expect(decide({ isAnonymous: true })).toBe('exchange');
  });

  it('keeps another person’s session on a job page or listing, in every locale', () => {
    const other = { email: 'other@example.com', emailVerified: true };
    for (const pathname of [JOB, '/cerca-lavoro-svizzera/', '/en/find-jobs-ticino/x/', '/de/jobs-im-tessin/', '/fr/trouver-emploi-geneve/']) {
      expect(decide(other, { pathname }), pathname).toBe('kept_session');
    }
    // A real account whose address is unknown is not provably the same person.
    expect(decide({ email: null, providerData: [] })).toBe('kept_session');
  });

  it('leaves preferences, followed companies, orders and concierge as they were', () => {
    const other = { email: 'other@example.com' };
    for (const pathname of ['/preferenze-newsletter/', '/aziende-seguite/', '/', '/automatizza-ricerca-lavoro-svizzera/']) {
      expect(decide(other, { pathname }), pathname).toBe('exchange');
    }
  });

  it('skips the round trip for the same person, unless a v1 code can still verify them', () => {
    expect(decide({ email: 'Reader@Example.com', emailVerified: true })).toBe('already_signed_in');
    expect(decide({ email: null, providerData: [{ email: LINK }], emailVerified: true })).toBe('already_signed_in');
    expect(decide({ email: LINK, emailVerified: false })).toBe('exchange');
    expect(decide({ email: LINK, emailVerified: false }, { code: 'deadbeef' })).toBe('already_signed_in');
    expect(decide({ email: LINK, emailVerified: false }, { code: null })).toBe('already_signed_in');
  });

  it('App asks before exchanging, and only outside the order and concierge links', () => {
    const app = fs.readFileSync(path.join(__dirname, '..', 'App.tsx'), 'utf8');
    const factory = app.slice(app.indexOf('claimNewsletterAutologinAttempt(attemptKey'));
    const guard = factory.indexOf('if (!assistedApplicationOrderId && !applicationConciergeServiceId) {');
    expect(guard).toBeGreaterThanOrEqual(0);
    expect(factory.indexOf('decideAutologinSession(')).toBeGreaterThan(guard);
    expect(factory.indexOf("if (session !== 'exchange') return session;"))
      .toBeLessThan(factory.indexOf('exchangeNewsletterAuthCode('));
  });
});
