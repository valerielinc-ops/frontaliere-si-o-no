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

  // Timer finti: `sleep` scatta quando l'orologio raggiunge la scadenza; `pause` salta l'orologio in avanti e fa
  // scattare INSIEME tutti i timer scaduti, come dopo una pausa dell'event loop.
  const fakeTimers = () => {
    let clock = 0;
    let timers: { due: number; resolve: () => void }[] = [];
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    const fireDue = () => {
      const due = timers.filter((timer) => timer.due <= clock);
      timers = timers.filter((timer) => timer.due > clock);
      for (const timer of due) timer.resolve();
      return due.length;
    };
    return {
      now: () => clock,
      sleep: (ms: number) => new Promise<void>((resolve) => { timers.push({ due: clock + ms, resolve }); }),
      async pause(to: number) { await flush(); clock = to; fireDue(); await flush(); },
      async runAll() {
        for (let guard = 0; guard < 100; guard += 1) {
          await flush();
          if (fireDue()) continue;
          if (!timers.length) return;
          clock = Math.min(...timers.map((timer) => timer.due));
        }
      },
    };
  };

  it('concurrent take() calls leave in line, at least minIntervalMs apart', async () => {
    const timers = fakeTimers();
    const pacer = createRequestPacer({ minIntervalMs: 1100, maxRequests: 5, now: timers.now, sleep: timers.sleep });
    const starts: number[] = [];
    const all = Promise.all(['a', 'b', 'c'].map((label) => pacer.take(label).then((n) => { starts.push(timers.now()); return n; })));
    await timers.runAll();
    expect(await all).toEqual([1, 2, 3]);
    expect(starts).toEqual([0, 1100, 2200]);
    expect(pacer.count).toBe(3);
  });

  it('an event-loop pause longer than two intervals does not release queued requests together', async () => {
    const timers = fakeTimers();
    const pacer = createRequestPacer({ minIntervalMs: 1100, maxRequests: 5, now: timers.now, sleep: timers.sleep });
    const starts: number[] = [];
    const all = Promise.all(['a', 'b', 'c'].map((label) => pacer.take(label).then(() => { starts.push(timers.now()); })));
    await timers.pause(10_000); // > 2 x 1100: con gli slot prenotati b e c scattavano insieme a 10000
    await timers.runAll();
    await all;
    expect(starts).toHaveLength(3);
    for (let index = 1; index < starts.length; index += 1) {
      expect(starts[index] - starts[index - 1]).toBeGreaterThanOrEqual(1100);
    }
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
