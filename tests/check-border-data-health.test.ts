/**
 * Unit tests for the pure decision logic in
 * scripts/check-border-data-health.mjs (the border live-data watchdog).
 *
 * No network and no IO: the staleness / all-mock / broken-webcam decisions are
 * exercised through injected fixtures. Per the repo test rules, all timestamps
 * are RELATIVE to now (Date.now() - N) — never absolute literals — so the suite
 * never time-bombs on a calendar boundary.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  evaluateStaleness,
  evaluateAllMockSource,
  evaluateWebcamResult,
  collectWebcamUrls,
  isStalenessCheckActive,
  staleThresholdMinutesFor,
  expectedCollectionSlotFor,
  applyWebcamStatus,
  formatDowntime,
  describeMissingWebcamState,
  // @ts-expect-error — plain .mjs, no type declarations
} from '../scripts/check-border-data-health.mjs';
import { borderCrossings } from '../data/borderCrossings';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

function isoAgo(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

describe('evaluateStaleness', () => {
  const now = Date.now();

  it('is fresh when updatedAt is within the threshold', () => {
    const doc = { updatedAt: isoAgo(30 * MIN), perCrossing: {} };
    const r = evaluateStaleness(doc, now, 6);
    expect(r.stale).toBe(false);
    expect(r.ageMinutes).toBeGreaterThanOrEqual(29);
    expect(r.ageMinutes).toBeLessThanOrEqual(31);
  });

  it('is stale when updatedAt is older than the threshold', () => {
    const doc = { updatedAt: isoAgo(7 * HOUR), perCrossing: {} };
    const r = evaluateStaleness(doc, now, 6);
    expect(r.stale).toBe(true);
    expect(r.reason).toMatch(/snapshot is \d+ min old/i);
  });

  it('honors a custom threshold (default 6h would pass, 1h fails)', () => {
    const doc = { updatedAt: isoAgo(2 * HOUR) };
    expect(evaluateStaleness(doc, now, 6).stale).toBe(false);
    expect(evaluateStaleness(doc, now, 1).stale).toBe(true);
  });

  it('falls back to the newest per-crossing lastUpdate when updatedAt is absent', () => {
    const doc = {
      perCrossing: {
        a: { lastUpdate: isoAgo(5 * HOUR) },
        b: { lastUpdate: isoAgo(20 * MIN) }, // newest → drives freshness
      },
    };
    const r = evaluateStaleness(doc, now, 6);
    expect(r.stale).toBe(false);
    expect(r.ageMinutes).toBeLessThanOrEqual(21);
  });

  it('flags stale when there is no usable timestamp at all', () => {
    expect(evaluateStaleness({ perCrossing: {} }, now, 6).stale).toBe(true);
    expect(evaluateStaleness(null, now, 6).stale).toBe(true);
    expect(evaluateStaleness({ updatedAt: 'not-a-date' }, now, 6).stale).toBe(true);
  });
});

describe('evaluateAllMockSource', () => {
  it('trips only when EVERY crossing source is mock', () => {
    const doc = {
      perCrossing: {
        a: { source: 'mock' },
        b: { source: 'mock' },
      },
    };
    const r = evaluateAllMockSource(doc);
    expect(r.allMock).toBe(true);
    expect(r.total).toBe(2);
    expect(r.mock).toBe(2);
    expect(r.reason).toMatch(/live routing provider failed/i);
  });

  it('tolerates a partial mock fallback (some live)', () => {
    const doc = {
      perCrossing: {
        a: { source: 'here' },
        b: { source: 'mock' },
      },
    };
    const r = evaluateAllMockSource(doc);
    expect(r.allMock).toBe(false);
    expect(r.mock).toBe(1);
    expect(r.total).toBe(2);
  });

  it('does not trip on an empty / missing perCrossing', () => {
    expect(evaluateAllMockSource({ perCrossing: {} }).allMock).toBe(false);
    expect(evaluateAllMockSource({}).allMock).toBe(false);
    expect(evaluateAllMockSource(null).allMock).toBe(false);
  });
});

describe('evaluateWebcamResult', () => {
  it('passes a full-size 200 response', () => {
    const r = evaluateWebcamResult({ ok: true, status: 200, bytes: 250 * 1024 });
    expect(r.broken).toBe(false);
  });

  it('treats an IP-discriminating block (401/403/406/407/415/429/451) as INDETERMINATE, not broken', () => {
    // A 403 from the monitor's single cloud IP does NOT prove the feed is broken
    // for end users: access-control / geo / rate-limit layers routinely block
    // datacenter ranges while serving residential browsers a healthy 200.
    // (lagomaggiorexperience.it canneroriviera case, issue #2336: 200/147KB from a
    // residential IP, stable 403 from the GitHub Actions runner.)
    // 406 + 415 are the anti-bot/WAF content-negotiation replies reused from the
    // shared WAF_IP_BLOCK_STATUS (lib/transient-fetch.mjs). #3098: a LiteSpeed 415
    // from comune.cannobio.vb.it (Cannobio-Brissago webcam) mis-paged as broken
    // while it served a healthy 200/62KB webp to real users.
    for (const status of [401, 403, 406, 407, 415, 429, 451]) {
      const r = evaluateWebcamResult({ ok: false, status, bytes: 0 });
      expect(r.broken, `status ${status}`).toBe(false);
      expect(r.indeterminate, `status ${status}`).toBe(true);
      expect(r.reason).toMatch(/cloud-IP block|blocked from monitor/i);
    }
  });

  it('flags a genuinely-gone (404/410) or server-fault (5xx) response as broken', () => {
    for (const status of [404, 410, 500, 502, 503]) {
      const r = evaluateWebcamResult({ ok: false, status, bytes: 0 });
      expect(r.broken, `status ${status}`).toBe(true);
      expect(r.reason).toMatch(new RegExp(`HTTP ${status}`));
    }
  });

  it('flags a tiny body (error/placeholder page) as broken', () => {
    const r = evaluateWebcamResult({ ok: true, status: 200, bytes: 2 * 1024 });
    expect(r.broken).toBe(true);
    expect(r.reason).toMatch(/too small/i);
  });

  it('honors a custom minBytes floor', () => {
    expect(evaluateWebcamResult({ ok: true, status: 200, bytes: 5 * 1024 }, 1024).broken).toBe(false);
    expect(evaluateWebcamResult({ ok: true, status: 200, bytes: 5 * 1024 }, 8 * 1024).broken).toBe(true);
  });

  it('treats a connection-level failure (networkError) as INDETERMINATE, not broken', () => {
    // A feed unreachable from the monitor's single cloud IP may still serve end
    // users fine — must not page. (Gandria/scceresio.ch case: 200 for users, fetch-failed from CI.)
    const r = evaluateWebcamResult({ ok: false, status: 'error: fetch failed', bytes: 0, networkError: true });
    expect(r.broken).toBe(false);
    expect(r.indeterminate).toBe(true);
    expect(r.reason).toMatch(/unreachable from monitor/i);
  });

  it('treats a malformed/empty result (no networkError flag) as broken', () => {
    expect(evaluateWebcamResult(null).broken).toBe(true);
    expect(evaluateWebcamResult({ ok: false, status: 500, bytes: 0 }).broken).toBe(true);
  });
});

describe('collectWebcamUrls', () => {
  it('dedups shared image URLs and tracks every crossing served', () => {
    const crossings = [
      { name: 'Chiasso Centro', webcams: [{ imageUrl: 'https://x/a.gif', label: 'A' }] },
      { name: 'Chiasso Strada', webcams: [{ imageUrl: 'https://x/a.gif', label: 'A' }] }, // shared
      { name: 'Gaggiolo', webcams: [{ imageUrl: 'https://x/b.gif', label: 'B' }] },
      { name: 'No webcam' },
    ];
    const map = collectWebcamUrls(crossings);
    expect(map.size).toBe(2);
    expect(map.get('https://x/a.gif')!.crossings).toEqual(['Chiasso Centro', 'Chiasso Strada']);
    expect(map.get('https://x/b.gif')!.crossings).toEqual(['Gaggiolo']);
  });

  it('returns an empty map for no crossings / no webcams', () => {
    expect(collectWebcamUrls([]).size).toBe(0);
    expect(collectWebcamUrls(undefined as unknown as []).size).toBe(0);
  });

  it('carries a per-webcam minBytes override through to the map entry (issue #3438)', () => {
    const crossings = [
      { name: 'Zenna-Dirinella', webcams: [{ imageUrl: 'https://x/small.jpg', label: 'Small', minBytes: 4000 }] },
      { name: 'Chiasso Centro', webcams: [{ imageUrl: 'https://x/a.gif', label: 'A' }] },
    ];
    const map = collectWebcamUrls(crossings);
    expect(map.get('https://x/small.jpg')!.minBytes).toBe(4000);
    expect(map.get('https://x/a.gif')!.minBytes).toBeUndefined();
  });

  it('does not health-check link-only sources as embedded image feeds', () => {
    const map = collectWebcamUrls([
      {
        name: 'External source',
        webcams: [{ imageUrl: 'https://example.test/webcam/', label: 'External', embedAllowed: false }],
      },
      {
        name: 'Embedded source',
        webcams: [{ imageUrl: 'https://example.test/live.jpg', label: 'Embedded' }],
      },
    ]);

    expect(map.has('https://example.test/webcam/')).toBe(false);
    expect(map.get('https://example.test/live.jpg')?.crossings).toEqual(['Embedded source']);
  });

  it('does not probe frames deferred for crawler-blocked egress', () => {
    const map = collectWebcamUrls([
      {
        name: 'Deferred source',
        webcams: [{ imageUrl: 'https://example.test/crawler-blocked.gif', label: 'Deferred', deferLoad: true }],
      },
    ]);

    expect(map.size).toBe(0);
  });

  it('keeps Biegno-Indemini as an official external webcam link after its frame endpoint died', () => {
    const crossing = borderCrossings.find((candidate) => candidate.name === 'Biegno-Indemini');
    const webcam = crossing?.webcams?.[0];

    expect(webcam).toMatchObject({
      imageUrl: 'https://lunasole.ch/webcam/',
      sourceUrl: 'https://lunasole.ch/webcam/',
      embedAllowed: false,
    });
    expect(collectWebcamUrls([crossing!]).size).toBe(0);
  });

  it('keeps Saltrio-Arzo as an external webcam link when the stable thumbnail is a placeholder', () => {
    const crossing = borderCrossings.find((candidate) => candidate.name === 'Saltrio-Arzo');
    const webcam = crossing?.webcams?.[0];

    expect(webcam).toMatchObject({
      imageUrl: 'https://www.4insiders.webcam/webcam/arzo/10557',
      sourceUrl: 'https://www.4insiders.webcam/webcam/arzo/10557',
      embedAllowed: false,
    });
    expect(webcam).not.toHaveProperty('minBytes');
    expect(collectWebcamUrls([crossing!]).size).toBe(0);
  });

  it('uses the current municipal Cannero frame after the former endpoint died', () => {
    const crossing = borderCrossings.find((candidate) => candidate.name === 'Luino-Fornasette');
    const webcam = crossing?.webcams?.[0];

    expect(webcam).toMatchObject({
      imageUrl:
        'https://comune.canneroriviera.vb.it/wp-content/themes/design-comuni-wordpress-theme-main-child/assets/img/webcam_cannero.webp',
      sourceName: 'Comune di Cannero Riviera – Veduta da Oggiogno',
      sourceUrl: 'https://comune.canneroriviera.vb.it/vivere-il-comune/luoghi/oggiogno/',
      refreshIntervalMs: 600000,
      minBytes: 1500,
    });
    const monitored = collectWebcamUrls([crossing!]).get(webcam!.imageUrl);
    expect(monitored?.crossings).toEqual(['Luino-Fornasette']);
    expect(
      evaluateWebcamResult({ ok: true, status: 200, bytes: 5 * 1024 }, monitored?.minBytes).broken,
    ).toBe(false);
    expect(
      evaluateWebcamResult({ ok: true, status: 200, bytes: 117 }, monitored?.minBytes).broken,
    ).toBe(true);
  });

  it('keeps the compact SITG camera family below the generic floor', () => {
    const sitg = [...collectWebcamUrls(borderCrossings).values()].filter(({ url }) =>
      url.startsWith('https://app2.ge.ch/tercameras/'),
    );

    expect(sitg).toHaveLength(4);
    expect(sitg.every(({ minBytes }) => minBytes === 1500)).toBe(true);
    expect(
      sitg.every(({ minBytes }) =>
        !evaluateWebcamResult({ ok: true, status: 200, bytes: 5 * 1024 }, minBytes).broken,
      ),
    ).toBe(true);
    expect(
      sitg.every(({ minBytes }) =>
        evaluateWebcamResult({ ok: true, status: 200, bytes: 117 }, minBytes).broken,
      ),
    ).toBe(true);
  });
});

describe('isStalenessCheckActive (active-window gate)', () => {
  // Only the UTC HOUR matters; the calendar date is irrelevant and this is NOT
  // a stale-vs-now comparison, so a fixed date here is not a time-bomb.
  const atUtcHour = (hour: number): number => Date.UTC(2026, 0, 5, hour, 30, 0);

  it('is INACTIVE at the 00:00 UTC watchdog run (overnight false-positive guard)', () => {
    expect(isStalenessCheckActive(atUtcHour(0))).toBe(false);
  });

  it('is INACTIVE before 11:00 UTC — overnight guard (#2587) + morning scheduling gap (#4229)', () => {
    expect(isStalenessCheckActive(atUtcHour(4))).toBe(false);
    // 05:00–07:00: delayed overnight watchdog (00:00 cron at 05:05, #2587) must
    // not arm while the prior evening's snapshot is still the freshest one.
    expect(isStalenessCheckActive(atUtcHour(5))).toBe(false);
    expect(isStalenessCheckActive(atUtcHour(6))).toBe(false);
    expect(isStalenessCheckActive(atUtcHour(7))).toBe(false);
    // 08:00–10:59: Cloud dispatch morning peak ends at 07:00 UTC; next run is
    // midday at 11:00. Data is EXPECTED to be stale here (4h gap > 90-min
    // threshold). Self-heal dispatches but must not page (issue #4229 false page).
    expect(isStalenessCheckActive(atUtcHour(8))).toBe(false);
    expect(isStalenessCheckActive(atUtcHour(9))).toBe(false);
    expect(isStalenessCheckActive(atUtcHour(10))).toBe(false);
  });

  it('is ACTIVE from 11:00 UTC — midday run has fired; stale data is a real freeze', () => {
    expect(isStalenessCheckActive(atUtcHour(11))).toBe(true);
    expect(isStalenessCheckActive(atUtcHour(12))).toBe(true);
    expect(isStalenessCheckActive(atUtcHour(18))).toBe(true);
  });

  it('is INACTIVE at/after 20:00 UTC', () => {
    expect(isStalenessCheckActive(atUtcHour(20))).toBe(false);
    expect(isStalenessCheckActive(atUtcHour(23))).toBe(false);
  });
});

describe('staleThresholdMinutesFor (calendar-aware fast loop, #5960/#9658)', () => {
  // Il calendario conta solo per giorno della settimana e ora UTC: una data di
  // riferimento fissa non è una time-bomb (2026-01-05 è un lunedì, 2026-01-10 un
  // sabato). Lo snapshot atterra ~8 min dopo lo slot (traffic-scheduler.yml).
  const MON = (h: number, m: number): number => Date.UTC(2026, 0, 5, h, m, 0);
  const THU = (h: number, m: number): number => Date.UTC(2026, 0, 8, h, m, 0);
  const SAT = (h: number, m: number): number => Date.UTC(2026, 0, 10, h, m, 0);
  const FRI_PREV = (h: number, m: number): number => Date.UTC(2026, 0, 9, h, m, 0);
  const SUN_PREV = (h: number, m: number): number => Date.UTC(2026, 0, 4, h, m, 0);
  const isStale = (snapshotMs: number, nowMs: number): boolean =>
    Math.round((nowMs - snapshotMs) / 60000) > staleThresholdMinutesFor(nowMs);

  it('does NOT flag the midday 11:00→14:00 gap (issue #9658: 124 min at 13:10)', () => {
    expect(expectedCollectionSlotFor(THU(13, 10)).toISOString()).toBe('2026-01-08T11:00:00.000Z');
    expect(isStale(THU(11, 7), THU(13, 10))).toBe(false);
    expect(isStale(THU(11, 7), THU(13, 59))).toBe(false);
  });

  it('does NOT flag the morning 07:00→11:00 gap nor the evening gap after 17:00', () => {
    expect(isStale(THU(7, 38), THU(9, 30))).toBe(false);
    expect(isStale(THU(7, 38), THU(10, 59))).toBe(false);
    expect(isStale(THU(17, 38), THU(19, 10))).toBe(false);
    expect(isStale(THU(17, 38), THU(19, 59))).toBe(false);
  });

  it('does NOT flag a slot whose collection is still in flight', () => {
    // 11:10: il run delle 11:00 può non essere ancora atterrato → vale lo slot 07:00.
    expect(expectedCollectionSlotFor(THU(11, 10)).toISOString()).toBe('2026-01-08T07:00:00.000Z');
    expect(isStale(THU(7, 38), THU(11, 10))).toBe(false);
  });

  it('DOES flag a missed midday slot once it must have landed', () => {
    // Nessuno snapshot delle 11:00: alle 12:30 gli utenti vedono ancora quello delle 07:38.
    expect(isStale(THU(7, 38), THU(12, 30))).toBe(true);
    expect(isStale(THU(7, 38), THU(11, 20))).toBe(true);
  });

  it('flags a missed hourly weekday peak run after the landing grace period', () => {
    // 06:50: lo slot atteso è 06:00. Il run è saltato e l'ultimo snapshot è
    // quello delle 05:00, quindi la raccolta deve risultare stale.
    expect(isStale(THU(5, 8), THU(6, 50))).toBe(true);
    // Uno snapshot atterrato dal run delle 06:00 resta invece fresco.
    expect(isStale(THU(6, 8), THU(6, 50))).toBe(false);
  });

  it('is never looser than the old flat 90-min threshold during the weekday peaks', () => {
    for (let minute = 0; minute < 24 * 60; minute += 5) {
      const now = THU(Math.floor(minute / 60), minute % 60);
      const slotMs = expectedCollectionSlotFor(now).getTime();
      // Nei picchi (slot ogni ora) lo slot atteso ha sempre meno di 45 min:
      // lì la soglia resta sotto i vecchi 90 min; si allarga solo nei buchi.
      if (now - slotMs < 45 * MIN) {
        expect(staleThresholdMinutesFor(now)).toBeLessThanOrEqual(90);
      }
    }
  });

  it('follows the 4h weekend cadence and flags a missed weekend slot', () => {
    expect(isStale(SAT(6, 8), SAT(9, 55))).toBe(false);
    expect(isStale(SAT(10, 8), SAT(13, 59))).toBe(false);
    // Slot delle 10:00 saltato: alle 11:00 lo snapshot è ancora quello delle 06:08.
    expect(isStale(SAT(6, 8), SAT(11, 0))).toBe(true);
  });

  it('does NOT flag the overnight gaps before the first slot of the day', () => {
    // Sabato 05:30: ultimo slot atterrato = venerdì 17:00.
    expect(expectedCollectionSlotFor(SAT(5, 30)).toISOString()).toBe('2026-01-09T17:00:00.000Z');
    expect(isStale(FRI_PREV(17, 38), SAT(5, 30))).toBe(false);
    // Lunedì 04:10: ultimo slot atterrato = domenica 18:00.
    expect(isStale(SUN_PREV(18, 8), MON(4, 10))).toBe(false);
  });
});

describe('staleness page-gate (issue #2587 regression)', () => {
  // Reproduces the orchestration's `stale.stale && stalenessActive` page
  // condition: the 00:00 UTC watchdog cron delivered late at 05:05 Mon, with the
  // freshest snapshot being the prior Sunday 19:14 collection (591 min old).
  // Before the fix this paged a false "degraded"; now the gate is inactive at
  // 05:05 so it does NOT page, while a genuine daytime freeze still does.
  const PAGE = (snapshotIso: string, nowMs: number): boolean => {
    const stale = evaluateStaleness({ updatedAt: snapshotIso }, nowMs, 6);
    return stale.stale && isStalenessCheckActive(nowMs);
  };

  it('does NOT page for the overnight-aged snapshot seen by a delayed 05:05 run', () => {
    const now = Date.UTC(2026, 5, 22, 5, 5, 20); // Mon 05:05:20 UTC
    const snapshot = '2026-06-21T19:14:05Z'; // Sun 19:14 — 591 min old
    expect(evaluateStaleness({ updatedAt: snapshot }, now, 6).ageMinutes).toBe(591);
    expect(PAGE(snapshot, now)).toBe(false);
  });

  it('DOES page for a genuine freeze during the active window (11:00+)', () => {
    const now = Date.UTC(2026, 5, 22, 12, 0, 0); // Mon 12:00 UTC, in-window
    const snapshot = '2026-06-22T02:00:00Z'; // 10h old — pipeline truly frozen
    expect(PAGE(snapshot, now)).toBe(true);
  });

  it('does NOT page during the morning scheduling gap (08:00–10:59 UTC) even when data is stale — regression for issue #4229', () => {
    // Cloud dispatch morning peak ends at 07:00 UTC; next run is 11:00 UTC.
    // Data from 08:43 is 124 min old at 10:47 — stale for the 90-min check but
    // EXPECTED (not a real freeze). Self-heal dispatches; no issue should open/promote.
    const now = Date.UTC(2026, 6, 15, 10, 47, 0); // Tue 10:47 UTC (issue #4229)
    const snapshot = '2026-07-15T08:43:00Z'; // 124 min old — within morning gap
    expect(evaluateStaleness({ updatedAt: snapshot }, now, 6).stale).toBe(false); // fine for 6h backstop
    expect(PAGE(snapshot, now)).toBe(false); // must NOT page: morning gap, not a real freeze
  });
});

describe('applyWebcamStatus (post-downtime recovery, issue #6644)', () => {
  const now = Date.now();
  const online = { broken: false };
  const broken = { broken: true, reason: 'HTTP 404' };
  const indeterminate = { broken: false, indeterminate: true, reason: 'blocked from monitor' };

  it('records an online feed with NO per-run timestamp (issue #7376)', () => {
    const { state, recovered } = applyWebcamStatus({}, [{ url: 'a', verdict: online }], now);
    expect(state.a).toEqual({ status: 'online' });
    expect(recovered).toEqual([]);
  });

  it('is a fixed point while nothing changes state, so the watchdog diff-guard holds (issue #7376)', () => {
    // The regression this test freezes: a `lastCheckedAt: now` written on every
    // observed URL made `git diff --cached --quiet` in border-live-data-watchdog.yml
    // never true → commit+push to main every 6h carrying no information.
    const observations = [
      { url: 'a', verdict: online },
      { url: 'b', verdict: broken },
      { url: 'c', verdict: indeterminate },
    ];
    const first = applyWebcamStatus({}, observations, now);
    const second = applyWebcamStatus(first.state, observations, now + 6 * HOUR);
    const third = applyWebcamStatus(second.state, observations, now + 12 * HOUR);
    expect(second.state).toEqual(first.state);
    expect(third.state).toEqual(first.state);
    expect(JSON.stringify(third.state)).toBe(JSON.stringify(first.state));
  });

  it('stamps offlineSince on the run that first sees the feed broken', () => {
    const before = { a: { status: 'online' } };
    const { state, recovered } = applyWebcamStatus(before, [{ url: 'a', verdict: broken }], now);
    expect(state.a).toEqual({ status: 'offline', offlineSince: new Date(now).toISOString() });
    expect(recovered).toEqual([]);
  });

  it('FREEZES offlineSince while the feed stays broken', () => {
    const before = { a: { status: 'offline', offlineSince: isoAgo(30 * HOUR) } };
    const { state } = applyWebcamStatus(before, [{ url: 'a', verdict: broken }], now);
    expect(state.a.offlineSince).toBe(before.a.offlineSince);
  });

  it('reports a recovery with the downtime measured from offlineSince', () => {
    const before = { a: { status: 'offline', offlineSince: isoAgo(30 * HOUR) } };
    const { state, recovered } = applyWebcamStatus(
      before,
      [{ url: 'a', label: 'Chiasso', served: ['Chiasso-Brogeda'], verdict: online }],
      now,
    );
    expect(state.a).toEqual({ status: 'online' });
    expect(recovered).toHaveLength(1);
    expect(recovered[0].url).toBe('a');
    expect(recovered[0].served).toEqual(['Chiasso-Brogeda']);
    expect(Math.round(recovered[0].offlineForMs / HOUR)).toBe(30);
  });

  it('reads a legacy lastOnlineAt as the start of the downtime window', () => {
    // State files written before #7376 carry `lastOnlineAt`, not `offlineSince`.
    const before = { a: { status: 'offline', lastCheckedAt: isoAgo(6 * HOUR), lastOnlineAt: isoAgo(30 * HOUR) } };
    const { recovered } = applyWebcamStatus(before, [{ url: 'a', verdict: online }], now);
    expect(Math.round(recovered[0].offlineForMs / HOUR)).toBe(30);
  });

  it('does NOT re-report a recovery on the following healthy run', () => {
    const before = { a: { status: 'offline', offlineSince: isoAgo(30 * HOUR) } };
    const first = applyWebcamStatus(before, [{ url: 'a', verdict: online }], now);
    const second = applyWebcamStatus(first.state, [{ url: 'a', verdict: online }], now + HOUR);
    expect(first.recovered).toHaveLength(1);
    expect(second.recovered).toEqual([]);
  });

  it('reports a recovery with unknown downtime when no offlineSince was ever recorded', () => {
    const before = { a: { status: 'offline' } };
    const { recovered } = applyWebcamStatus(before, [{ url: 'a', verdict: online }], now);
    expect(recovered).toHaveLength(1);
    expect(recovered[0].offlineForMs).toBeNull();
  });

  it('carries the previous status forward on an INDETERMINATE read (no fabricated downtime)', () => {
    const before = { a: { status: 'online' } };
    const { state, recovered } = applyWebcamStatus(before, [{ url: 'a', verdict: indeterminate }], now);
    expect(state.a).toEqual({ status: 'online' });
    expect(recovered).toEqual([]);
  });

  it('does not fabricate a recovery when an offline feed reads INDETERMINATE, and keeps its window', () => {
    const before = { a: { status: 'offline', offlineSince: isoAgo(30 * HOUR) } };
    const { state, recovered } = applyWebcamStatus(before, [{ url: 'a', verdict: indeterminate }], now);
    expect(state.a).toEqual({ status: 'offline', offlineSince: before.a.offlineSince });
    expect(recovered).toEqual([]);
  });

  it('prunes URLs no longer in the registry instead of growing forever', () => {
    const before = {
      gone: { status: 'online' },
      kept: { status: 'online' },
    };
    const { state } = applyWebcamStatus(before, [{ url: 'kept', verdict: online }], now);
    expect(Object.keys(state)).toEqual(['kept']);
  });

  it('tolerates an empty/missing previous state', () => {
    expect(applyWebcamStatus(undefined, [{ url: 'a', verdict: online }], now).recovered).toEqual([]);
    expect(applyWebcamStatus({}, [], now).state).toEqual({});
  });
});

describe('formatDowntime', () => {
  it('formats minutes, hours and days', () => {
    expect(formatDowntime(45 * MIN)).toBe('45min');
    expect(formatDowntime(3 * HOUR)).toBe('3h');
    expect(formatDowntime(3 * HOUR + 20 * MIN)).toBe('3h 20min');
    expect(formatDowntime(50 * HOUR)).toBe('2g 2h');
    expect(formatDowntime(48 * HOUR)).toBe('2g');
  });

  it('reads as unknown rather than zero when the downtime start is unrecorded', () => {
    expect(formatDowntime(null)).toBe('durata sconosciuta');
    expect(formatDowntime(Number.NaN)).toBe('durata sconosciuta');
  });
});

// ── Recovery durability across a lost push (issue #7376) ────────────
//
// The offline→online transition is one-shot: only the run that reads the
// PREVIOUS run's `offline` can announce it. The persist push is best-effort
// (`--soft-fail-exhausted` + `continue-on-error`), so a dropped push used to
// erase the alert silently — a failure shaped exactly like a healthy run.
// The state is now carried across runs in the Actions cache as well, and the
// case where BOTH copies are gone is said out loud in the report.

describe('describeMissingWebcamState (lost persist visibility, issue #7376)', () => {
  const obs = [{ url: 'https://cam.example/a.jpg', verdict: { broken: false } }];

  it('flags an empty previous state when feeds WERE observed', () => {
    expect(describeMissingWebcamState({}, obs)).toMatch(/recovery non e' rilevabile/);
    expect(describeMissingWebcamState(null, obs)).toMatch(/webcam-status\.json/);
    expect(describeMissingWebcamState(undefined, obs)).not.toBeNull();
  });

  it('stays silent once a previous state exists', () => {
    expect(
      describeMissingWebcamState({ 'https://cam.example/a.jpg': { status: 'online' } }, obs),
    ).toBeNull();
  });

  it('stays silent when nothing was observed (registry unreadable, no webcams)', () => {
    expect(describeMissingWebcamState({}, [])).toBeNull();
  });

  it('is informational, never a paging problem', () => {
    expect(describeMissingWebcamState({}, obs)?.startsWith('ℹ️')).toBe(true);
  });
});

describe('border-live-data-watchdog.yml — state carry outside git (issue #7376)', () => {
  const YML = readFileSync(
    resolve(process.cwd(), '.github/workflows/border-live-data-watchdog.yml'),
    'utf-8',
  );

  it('restores the state file from cache BEFORE the health check reads it', () => {
    const restore = YML.indexOf('actions/cache/restore@v6');
    const health = YML.indexOf('npx --no-install tsx scripts/check-border-data-health.mjs');
    expect(restore).toBeGreaterThan(-1);
    expect(health).toBeGreaterThan(restore);
    expect(YML).toMatch(/restore-keys: webcam-status-/);
  });

  it('saves the state on EVERY run, whatever the push did', () => {
    expect(YML).toMatch(/actions\/cache\/save@v6/);
    // `always()`: a soft-failed push (or a degraded health verdict) must not
    // skip the save — that copy is the whole point of the carry.
    expect(YML).toMatch(/if: always\(\) && hashFiles\('data\/webcam-status\.json'\) != ''/);
  });

  it('caches only the status file, keyed uniquely per run', () => {
    const restoreBlock = YML.slice(YML.indexOf('Restore per-webcam status from cache'));
    expect(restoreBlock).toMatch(/path: data\/webcam-status\.json/);
    expect(restoreBlock).toMatch(/key: webcam-status-\$\{\{ github\.run_id \}\}/);
  });

  it('surfaces a lost previous persist instead of swallowing it', () => {
    expect(YML).toMatch(/Flag a lost previous persist/);
    expect(YML).toMatch(/if: steps\.webcam-cache\.outputs\.cache-matched-key != ''/);
    expect(YML).toMatch(/::warning::/);
  });

  it('still guards the commit on a real diff (issue #7376 must not undo #7602)', () => {
    expect(YML).toMatch(/git diff --cached --quiet/);
  });

  it('keeps checkout below the watchdog job cap (#13622)', () => {
    const checkout = YML.slice(
      YML.indexOf('- name: Checkout'),
      YML.indexOf('- name: Setup Node.js'),
    );
    // actions/checkout derives blob:none from sparse-checkout. An explicit
    // filter takes precedence and would silently disable this allowlist.
    expect(checkout).not.toMatch(/^\s*filter:/m);
    expect(checkout).toMatch(/timeout-minutes: 7/);
    const sparseBlock = checkout.match(/sparse-checkout: \|\n([\s\S]*?)\n\s+sparse-checkout-cone-mode:/);
    expect(sparseBlock).not.toBeNull();
    const sparsePaths = sparseBlock![1].split('\n').map((line) => line.trim()).filter(Boolean);
    expect(sparsePaths).toEqual([
      '/.npmrc',
      '/package.json',
      '/package-lock.json',
      '/data/borderCrossings.ts',
      '/data/border-wait-averages.json',
      '/data/border-wait-current.json',
      '/data/webcam-status.json',
      '/functions/src/lib/trafficCollectionCalendar.js',
      '/services/borderCrossingSlug.ts',
      '/scripts/check-border-data-health.mjs',
      '/scripts/load-rc-env.mjs',
      // The RC loader reaches these helpers; sparse checkout must include both.
      '/scripts/lib/fetch-with-ref-timeout.mjs',
      '/scripts/lib/remote-config-template-url.mjs',
      '/scripts/lib/configure-main-push-auth.sh',
      '/scripts/lib/clear-checkout-git-credentials.sh',
      '/scripts/lib/git-fetch-target.mjs',
      '/scripts/lib/git-push-rejection.sh',
      '/scripts/lib/git-push-with-retry.sh',
      '/scripts/lib/github-issue-creator.mjs',
      '/scripts/lib/google-service-account-token.mjs',
      '/scripts/lib/int-from-env.mjs',
      '/scripts/lib/is-invoked-directly.mjs',
      '/scripts/lib/main-push-guard.mjs',
      '/scripts/lib/old-history-guard.mjs',
      '/scripts/lib/pipeline-phase-timing.mjs',
      '/scripts/lib/run-bounded-command.mjs',
      '/scripts/lib/single-flight-lock.mjs',
      '/scripts/lib/tiChCookieJar.mjs',
      '/scripts/lib/transient-fetch.mjs',
    ]);
  });

  it('uses the failed webcam URL in issue guidance instead of naming a fixed host', () => {
    const health = readFileSync(resolve(process.cwd(), 'scripts/check-border-data-health.mjs'), 'utf8');
    expect(YML).toContain('${HEALTH_SUMMARY}');
    expect(YML).toContain('inspect the exact URL and reason in the health report above');
    expect(YML).toContain('update its matching \\`webcams[].imageUrl\\` in \\`data/borderCrossings.ts\\`');
    expect(YML).not.toMatch(/www4\.ti\.ch/);
    expect(health).toContain('lines.push(`❌ WEBCAM BROKEN: ${url} (${verdict.reason})');
  });
});
