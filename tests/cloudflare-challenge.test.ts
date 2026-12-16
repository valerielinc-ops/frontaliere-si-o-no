import { describe, expect, it } from 'vitest';
import {
  AntiBotChallengeError,
  createRequestPacer,
  isAntiBotChallengeError,
  isCloudflareChallenge,
} from '../scripts/lib/cloudflare-challenge.mjs';

describe('isCloudflareChallenge', () => {
  it.each([
    'Just a moment...',
    'Nur einen Moment…',
    'Un instant…',
    'Un momento...',
    'Checking your browser...',
  ])('recognizes the intermediate title "%s"', (title) => {
    expect(isCloudflareChallenge({ title })).toBe(true);
  });

  it('trusts the cf-mitigated header', () => {
    expect(isCloudflareChallenge({ title: 'Career', cfMitigated: 'challenge' })).toBe(true);
  });

  it('recognizes the small host guard page that redirects to the ki-cf-botcl URL', () => {
    const html = '<html><body><script>window.location.replace("https://example.test/jobs/?ki-cf-botcl=1")</script></body></html>';
    expect(isCloudflareChallenge({ title: '', html, status: 403 })).toBe(true);
  });

  it('does not flag a real, large page that merely embeds a Turnstile script', () => {
    const html = `<html><head><title>Career</title></head><body>${'x'.repeat(30_000)}<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script></body></html>`;
    expect(isCloudflareChallenge({ title: 'Career', html, status: 200 })).toBe(false);
  });

  it('does not flag an ordinary page', () => {
    expect(isCloudflareChallenge({ title: 'Career - Example', html: '<html></html>', status: 200 })).toBe(false);
  });
});

describe('AntiBotChallengeError', () => {
  it('is recognizable and carries the tier', () => {
    const error = new AntiBotChallengeError('stuck', { tier: 'chromium-plain', waitedMs: 20_000 });
    expect(isAntiBotChallengeError(error)).toBe(true);
    expect(error.tier).toBe('chromium-plain');
    expect(isAntiBotChallengeError(new Error('stuck'))).toBe(false);
  });
});

describe('createRequestPacer', () => {
  it('spaces requests by the minimum interval and counts them', async () => {
    let clock = 0;
    const sleeps: number[] = [];
    const pacer = createRequestPacer({
      minIntervalMs: 1100,
      maxRequests: 5,
      now: () => clock,
      sleep: async (ms: number) => { sleeps.push(ms); clock += ms; },
    });
    await pacer.take('a');
    clock += 300;
    await pacer.take('b');
    await pacer.take('c');
    expect(sleeps).toEqual([800, 1100]);
    expect(pacer.count).toBe(3);
  });

  it('books its slot before waiting: concurrent take() calls start at least minIntervalMs apart', async () => {
    const clock = 0; // l'orologio non avanza: tutte le chiamate partono nello stesso istante
    const sleeps: number[] = [];
    const pacer = createRequestPacer({
      minIntervalMs: 1100,
      maxRequests: 5,
      now: () => clock,
      sleep: async (ms: number) => { sleeps.push(ms); },
    });
    const numbers = await Promise.all([pacer.take('a'), pacer.take('b'), pacer.take('c')]);
    expect(numbers).toEqual([1, 2, 3]);
    // la prima parte subito, le altre ai slot 1100 e 2200: prima della correzione aspettavano tutte lo stesso tempo
    expect(sleeps).toEqual([1100, 2200]);
    expect(pacer.count).toBe(3);
  });

  it('never exceeds the cap with concurrent calls: with one request left only one passes', async () => {
    const pacer = createRequestPacer({ minIntervalMs: 0, maxRequests: 1, now: () => 0, sleep: async () => {} });
    const results = await Promise.allSettled([pacer.take('a'), pacer.take('b')]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((result) => result.status === 'rejected') as PromiseRejectedResult[];
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({ code: 'request_budget_exhausted' });
    expect(pacer.count).toBe(1);
  });

  it('refuses the request past the per-run cap', async () => {
    const pacer = createRequestPacer({ minIntervalMs: 0, maxRequests: 2, sleep: async () => {} });
    await pacer.take();
    await pacer.take();
    await expect(pacer.take('detail')).rejects.toMatchObject({ code: 'request_budget_exhausted' });
    expect(pacer.count).toBe(2);
  });
});
