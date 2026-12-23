import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '..');
const appSource = readFileSync(resolve(root, 'App.tsx'), 'utf8');
const jobBoardSource = readFileSync(resolve(root, 'components/community/JobBoard.tsx'), 'utf8');

// The newsletter-autologin-in-flight signal is computed at module load from
// window.location.search (before App.tsx strips the newsletter params), so each
// case sets the URL, then re-imports the signal module fresh via resetModules().

const ORIGINAL_LOCATION = window.location;

function setSearch(search: string): void {
 Object.defineProperty(window, 'location', {
 configurable: true,
 value: new URL(`https://frontaliereticino.ch/articoli-frontaliere/x/${search}`),
 });
}

async function freshSignal() {
 vi.resetModules();
 // Avoid leaving a real 8s backstop timer dangling after the test process.
 vi.spyOn(window, 'setTimeout').mockReturnValue(0 as unknown as ReturnType<typeof setTimeout>);
 return import('@/services/newsletterAutologinSignal');
}

afterEach(() => {
 Object.defineProperty(window, 'location', { configurable: true, value: ORIGINAL_LOCATION });
 vi.restoreAllMocks();
});

describe('newsletter autologin → sign-in affordance suppression', () => {
 it('is in-flight when the URL carries an autologin code + recipient email', async () => {
 setSearch('?ne=a%40b.com&ac=deadbeef&utm_medium=newsletter');
 const sig = await freshSignal();
 expect(sig.isNewsletterAutologinInFlight()).toBe(true);
 });

 it('settles to false, notifies subscribers, and is idempotent', async () => {
 setSearch('?ne=a%40b.com&ac=deadbeef');
 const sig = await freshSignal();
 const cb = vi.fn();
 const unsub = sig.subscribeNewsletterAutologin(cb);

 expect(sig.isNewsletterAutologinInFlight()).toBe(true);
 sig.settleNewsletterAutologin();
 expect(sig.isNewsletterAutologinInFlight()).toBe(false);
 expect(cb).toHaveBeenCalledTimes(1);

 sig.settleNewsletterAutologin(); // second call must be a no-op
 expect(cb).toHaveBeenCalledTimes(1);
 unsub();
 });

 it('subscribe is a no-op (returns a safe unsubscribe) once already settled', async () => {
 setSearch(''); // not in flight
 const sig = await freshSignal();
 const cb = vi.fn();
 const unsub = sig.subscribeNewsletterAutologin(cb);
 sig.settleNewsletterAutologin();
 expect(cb).not.toHaveBeenCalled();
 expect(() => unsub()).not.toThrow();
 });

 it('is NOT in-flight for a plain newsletter link without an autologin code', async () => {
 setSearch('?ne=a%40b.com&utm_medium=newsletter');
 const sig = await freshSignal();
 expect(sig.isNewsletterAutologinInFlight()).toBe(false);
 });

 it('is NOT in-flight for unsubscribe / resubscribe actions', async () => {
 setSearch('?ne=a%40b.com&ac=x&action=unsubscribe');
 const sig = await freshSignal();
 expect(sig.isNewsletterAutologinInFlight()).toBe(false);
 });

 it('claims one exchange and one terminal owner per credential-bearing URL', async () => {
  const sig = await freshSignal();
  const factory = vi.fn(async () => 'signed-in-user');
  let resolveFirst!: (value: string) => void;
  const firstFactory = () => new Promise<string>((resolve) => { resolveFirst = resolve; });

  const first = sig.claimNewsletterAutologinAttempt('same-link', firstFactory);
  const second = sig.claimNewsletterAutologinAttempt('same-link', firstFactory);

  expect(first.owner).toBe(true);
  expect(first.accepted).toBe(true);
  expect(second.owner).toBe(false);
  expect(second.accepted).toBe(true);
  const blocked = sig.claimNewsletterAutologinAttempt('different-link', factory);
  expect(blocked.owner).toBe(false);
  expect(blocked.accepted).toBe(false);
  await expect(blocked.promise).resolves.toBeNull();

  await Promise.resolve();
  resolveFirst('signed-in-user');
  await expect(first.promise).resolves.toBe('signed-in-user');
  await expect(second.promise).resolves.toBe('signed-in-user');
  expect(factory).not.toHaveBeenCalled();

  const fresh = await freshSignal();
  const later = fresh.claimNewsletterAutologinAttempt('different-link', factory);
  expect(later.owner).toBe(true);
  expect(later.accepted).toBe(true);
  await expect(later.promise).resolves.toBe('signed-in-user');
  expect(factory).toHaveBeenCalledTimes(1);
 });
});

describe('8 s backstop on a hung exchange', () => {
 const signed = '/cerca-lavoro-ticino/?ne=a%40b.com&ac=deadbeef&utm_medium=email';

 async function arrive(claim: boolean) {
  vi.useFakeTimers();
  window.history.replaceState(null, '', signed);
  vi.resetModules();
  const sig = await import('@/services/newsletterAutologinSignal');
  if (claim) sig.claimNewsletterAutologinAttempt(sig.newsletterAutologinAttemptKey(window.location.search)!, () => new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(8000);
  vi.useRealTimers();
  return sig;
 }

 afterEach(() => { window.history.replaceState(null, '', '/'); });

 it('removes the credential and the address from the URL once the attempt is claimed', async () => {
  const sig = await arrive(true);
  expect(window.location.search).toBe('?utm_medium=email');
  expect(sig.isNewsletterAutologinInFlight()).toBe(false);
 });

 it('leaves the URL alone when nobody has read the params yet', async () => {
  await arrive(false);
  expect(window.location.pathname + window.location.search).toBe(signed);
 });
});

describe('parseNewsletterAutologin (shared source of truth)', () => {
 it('extracts ac code + ne email and flags autologin', async () => {
 const sig = await freshSignal();
 const r = sig.parseNewsletterAutologin('?ne=a%40b.com&ac=deadbeef&utm_medium=newsletter');
 expect(r.code).toBe('deadbeef');
 expect(r.legacyToken).toBeNull();
 expect(r.email).toBe('a@b.com');
 expect(r.isAutologin).toBe(true);
 });

 it('accepts legacy at/authToken + newsletter_email/email fallbacks', async () => {
 const sig = await freshSignal();
 expect(sig.parseNewsletterAutologin('?at=tok&newsletter_email=x%40y.com').isAutologin).toBe(true);
 expect(sig.parseNewsletterAutologin('?authToken=tok&email=x%40y.com').isAutologin).toBe(true);
 });

 it('is not autologin without a credential, without an email, or on unsubscribe', async () => {
 const sig = await freshSignal();
 expect(sig.parseNewsletterAutologin('?ne=a%40b.com').isAutologin).toBe(false);
 expect(sig.parseNewsletterAutologin('?ac=deadbeef').isAutologin).toBe(false);
 expect(sig.parseNewsletterAutologin('?ne=a%40b.com&ac=x&action=unsubscribe').isAutologin).toBe(false);
 });

 it('accepts a URLSearchParams instance as well as a string', async () => {
 const sig = await freshSignal();
 const r = sig.parseNewsletterAutologin(new URLSearchParams('ne=a%40b.com&ac=z'));
 expect(r.isAutologin).toBe(true);
 });
});

describe('promptOneTap suppression wiring', () => {
 it('promptOneTap bails out while a newsletter autologin is in flight', () => {
 const source = readFileSync(resolve(root, 'services/authService.ts'), 'utf8');
 // Guard sits before any Firebase/GIS work at the top of promptOneTap. The
 // implementation also records the blocked One Tap metric, so keep the
 // assertion structural instead of requiring a one-line `if` statement.
 expect(source).toMatch(
 /if\s*\(\s*isNewsletterAutologinInFlight\(\)\s*\)\s*\{[\s\S]*?\breturn\s*;/,
 );
 expect(source).toMatch(
  /from\s+['"](?:@\/services\/|\.\/)?newsletterAutologinSignal['"]/,
 );
 });

 it('App settles every autologin outcome in finally, after the exchange and URL cleanup', () => {
 const effectStart = appSource.indexOf('// Auto-login via HMAC autologin code or legacy custom token in newsletter URL');
 const effectEnd = appSource.indexOf('// LinkedIn OAuth2 callback handler', effectStart);
 const effect = appSource.slice(effectStart, effectEnd);
 const finallyStart = effect.indexOf('} finally {');
 const firstAwait = effect.indexOf('await ');
 const firstDelete = effect.indexOf('u.searchParams.delete(');
 const settleCall = effect.indexOf('settleNewsletterAutologin();');
 const claimCall = effect.indexOf('claimNewsletterAutologinAttempt(');
 const outcomeCall = effect.indexOf("Analytics.trackUIInteraction('newsletter', 'autologin', autologinCode ? 'hmac_code' : 'legacy_token', user ? 'success' : 'failed');");
 const ownerAttemptCall = effect.indexOf('if (autologinAttempt.owner)');

 expect(effectStart).toBeGreaterThanOrEqual(0);
 expect(effectEnd).toBeGreaterThan(effectStart);
 expect(finallyStart).toBeGreaterThanOrEqual(0);
 expect(firstAwait).toBeGreaterThanOrEqual(0);
 expect(firstDelete).toBeGreaterThan(firstAwait);
 expect(settleCall).toBeGreaterThan(finallyStart);
 expect(claimCall).toBeGreaterThanOrEqual(0);
 expect(ownerAttemptCall).toBeGreaterThan(claimCall);
 expect(outcomeCall).toBeGreaterThan(firstAwait);
 // The single-flight owner, rather than an effect-local cancellation flag,
 // keeps StrictMode/remount telemetry to one attempt + one terminal outcome.
 expect(effect).not.toContain('if (cancelled) return;');
 expect(effect).toContain('if (!cleanupBlocked && shouldStripNewsletterParams)');
 expect(effect).toContain('currentAttemptKey === claimedAttemptKey');
 expect(effect).toContain('(!claimedAttemptKey && !cleanupBlocked)');
 expect(effect.slice(0, finallyStart)).not.toContain('settleNewsletterAutologin();');
 expect(effect.slice(finallyStart, settleCall)).toContain('window.history.replaceState');
 });

 it('the app-level interaction replay stays disabled until the signal settles', () => {
 const oneTapStart = appSource.indexOf('// Google One Tap: prompt on first user interaction');
 const replayStart = appSource.indexOf('// If the first interaction happened while auth was still loading', oneTapStart);
 const oneTapEffects = appSource.slice(oneTapStart, replayStart);
 const replayEffect = appSource.slice(replayStart, appSource.indexOf('// Reader no-ads entitlement', replayStart));

 expect(oneTapEffects).toMatch(/if \(newsletterAutologinInFlight\) return;/);
 expect(oneTapEffects).toMatch(/if \(isArticleDetailForAuth\) \{/);
 expect(oneTapEffects).toMatch(/\[authLoading, authUser, newsletterAutologinInFlight, isArticleDetailForAuth\]/);
 expect(replayEffect).toMatch(/if \(newsletterAutologinInFlight\) return;/);
 expect(replayEffect).toMatch(/if \(isArticleDetailForAuth\) \{/);
 expect(replayEffect).toMatch(/\[authLoading, authUser, newsletterAutologinInFlight, isArticleDetailForAuth\]/);
 });

 it('the job detail holds the served offer, or the layout-matching skeleton, instead of flashing its auth gate', () => {
 expect(jobBoardSource).toMatch(
  /import \{ useNewsletterAutologinInFlight \} from ['"]@\/hooks\/useNewsletterAutologinInFlight['"]/,
 );
 expect(jobBoardSource).toMatch(
  /if \((?:!isCrawlerVisitor && )?\(!authResolved \|\| newsletterAutologinInFlight\)\) \{[\s\S]*?return <StaticPageView fallback=\{<SkeletonJobDetail \/>\} \/>/,
 );
 });
});
