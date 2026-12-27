import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as np from 'node:path';
import { countHtmlBodyWords, MIN_INDEXABLE_WORDS } from '../build-plugins/constants';

import {
  emitProfessionLandingPages,
} from '../build-plugins/professionLandingsPlugin';
import {
  MIN_JOBS,
  PROFESSION_FLOOR_GRACE_DAYS,
  meetsJobsFloor,
} from '../build-plugins/shared/professionJobsFloor';
import {
  _resetProfessionJobsAggregateCache,
  aggregateRecentlyExpiredProfessionCounts,
} from '../build-plugins/professionJobsAggregate';
import {
  PROFESSION_LOCALES,
  PROFESSION_IDS,
  buildProfessionLandingPath,
} from '../build-plugins/professionLandingsData';

const NOW = Date.now();
const DAY = 86_400_000;

/** A TI job whose title matches the `infermiere` matcher. */
function tiNurse(n: number, extra: Record<string, unknown> = {}) {
  return {
    id: `job-${n}`,
    slug: `infermiere-ticino-${n}`,
    title: `Infermiere SSS ${n}`,
    company: `Clinica ${n}`,
    canton: 'TI',
    location: 'Lugano',
    addressLocality: 'Lugano',
    postedDate: new Date(NOW - 3 * DAY).toISOString(),
    ...extra,
  };
}

/** A TI job whose title matches the `cameriere` matcher. */
function tiWaiter(n: number, extra: Record<string, unknown> = {}) {
  return {
    id: `w-${n}`,
    slug: `cameriere-ticino-${n}`,
    title: `Cameriere di sala ${n}`,
    company: `Ristorante ${n}`,
    canton: 'TI',
    location: 'Lugano',
    addressLocality: 'Lugano',
    postedDate: new Date(NOW - 3 * DAY).toISOString(),
    ...extra,
  };
}

function makeRoot(jobs: unknown[], expired: unknown[] | null): string {
  const tmp = fs.mkdtempSync(np.join(os.tmpdir(), 'proflegacy-floor-'));
  fs.mkdirSync(np.join(tmp, 'data'), { recursive: true });
  fs.writeFileSync(np.join(tmp, 'data', 'jobs.json'), JSON.stringify(jobs), 'utf-8');
  if (expired !== null) {
    fs.writeFileSync(np.join(tmp, 'data', 'expired-jobs.json'), JSON.stringify(expired), 'utf-8');
  }
  fs.mkdirSync(np.join(tmp, 'dist'), { recursive: true });
  return tmp;
}

/**
 * An indexable page carries the enhanced directive
 * (`index, follow, max-snippet:-1, …` — ROBOTS_INDEX_ENHANCED_CONTENT), which
 * `normalizeRobotsDirective` upgrades the plugin's plain `index,follow` into at
 * the single emission point. Matching the literal the plugin passes in would
 * pass for the wrong reason.
 *
 * The attribute-name quoting is deliberately optional: full landings go through
 * the HTML minifier (`name=robots`) while the bridge template does not
 * (`name="robots"`), and the assertion has to hold for whichever one it is
 * handed.
 */
const ROBOTS_META_RE = (value: string) =>
  new RegExp(`name=["']?robots["']?\\s+content=\\\\?["']${value}`);

function expectIndexable(html: string | null): void {
  expect(html).not.toBeNull();
  expect(html!).toMatch(ROBOTS_META_RE('index, follow'));
  expect(html!).not.toContain('noindex');
}

function readEmitted(distDir: string, locale: 'it' | 'en' | 'de' | 'fr', id: string) {
  const urlPath = buildProfessionLandingPath(locale, id as never);
  const indexHtml = np.join(distDir, urlPath, 'index.html');
  const flatHtml = np.join(distDir, urlPath.replace(/\/+$/, '') + '.html');
  return {
    index: fs.existsSync(indexHtml) ? fs.readFileSync(indexHtml, 'utf-8') : null,
    flat: fs.existsSync(flatHtml) ? fs.readFileSync(flatHtml, 'utf-8') : null,
  };
}

describe('meetsJobsFloor — the shared predicate', () => {
  it('uses the same MIN_JOBS the per-canton family has always used', () => {
    expect(MIN_JOBS).toBe(3);
  });

  it('counts live + recently-expired against the floor', () => {
    expect(meetsJobsFloor({ liveCount: 3, recentlyExpiredCount: 0 }).meetsFloor).toBe(true);
    expect(meetsJobsFloor({ liveCount: 0, recentlyExpiredCount: 3 }).meetsFloor).toBe(true);
    expect(meetsJobsFloor({ liveCount: 1, recentlyExpiredCount: 2 }).meetsFloor).toBe(true);
    expect(meetsJobsFloor({ liveCount: 1, recentlyExpiredCount: 1 }).meetsFloor).toBe(false);
    expect(meetsJobsFloor({ liveCount: 2, recentlyExpiredCount: 0 }).effectiveCount).toBe(2);
  });

  it('defaults to no grace, so the per-canton family keeps its exact behaviour', () => {
    // professionCantonLandings.ts calls this with liveCount only.
    expect(meetsJobsFloor({ liveCount: 2 }).meetsFloor).toBe(false);
    expect(meetsJobsFloor({ liveCount: 3 }).meetsFloor).toBe(true);
  });

  it('FAILS OPEN when the grace signal is unavailable, never flipping on a missing file', () => {
    // A build that cannot read data/expired-jobs.json knows nothing about
    // persistence, and wrongly noindexing a ranking page costs far more than
    // one extra build of a thin one.
    const verdict = meetsJobsFloor({ liveCount: 0, recentlyExpiredCount: null });
    expect(verdict.meetsFloor).toBe(true);
    expect(verdict.graceUnavailable).toBe(true);
  });
});

describe('aggregateRecentlyExpiredProfessionCounts — the grace signal', () => {
  it('counts TI jobs that expired inside the window and ignores older ones', () => {
    const expired = [
      { ...tiNurse(1), expiredAt: new Date(NOW - 2 * DAY).toISOString() },
      { ...tiNurse(2), expiredAt: new Date(NOW - 29 * DAY).toISOString() },
      // Outside the 30-day window — must not count.
      { ...tiNurse(3), expiredAt: new Date(NOW - 45 * DAY).toISOString() },
    ];
    const tmp = makeRoot([], expired);
    try {
      const counts = aggregateRecentlyExpiredProfessionCounts(tmp, PROFESSION_FLOOR_GRACE_DAYS, NOW);
      expect(counts).not.toBeNull();
      expect(counts!.infermiere).toBe(2);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ignores non-TI expired jobs — the legacy family is Ticino-only', () => {
    const expired = [
      { ...tiNurse(1), canton: 'ZH', location: 'Zurigo', addressLocality: 'Zurigo', expiredAt: new Date(NOW - DAY).toISOString() },
    ];
    const tmp = makeRoot([], expired);
    try {
      const counts = aggregateRecentlyExpiredProfessionCounts(tmp, PROFESSION_FLOOR_GRACE_DAYS, NOW);
      expect(counts!.infermiere).toBe(0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('returns null (not an empty tally) when the archive is missing or corrupt', () => {
    const missing = makeRoot([], null);
    try {
      expect(aggregateRecentlyExpiredProfessionCounts(missing, 30, NOW)).toBeNull();
    } finally {
      fs.rmSync(missing, { recursive: true, force: true });
    }

    const corrupt = fs.mkdtempSync(np.join(os.tmpdir(), 'proflegacy-corrupt-'));
    try {
      fs.mkdirSync(np.join(corrupt, 'data'), { recursive: true });
      fs.writeFileSync(np.join(corrupt, 'data', 'expired-jobs.json'), '{not json', 'utf-8');
      expect(aggregateRecentlyExpiredProfessionCounts(corrupt, 30, NOW)).toBeNull();
    } finally {
      fs.rmSync(corrupt, { recursive: true, force: true });
    }
  });
});

describe('emitProfessionLandingPages — sparse inventory', () => {
  it('emits every locale and sitemap entry with zero local jobs, even without an archive', async () => {
    _resetProfessionJobsAggregateCache();
    const rootDir = makeRoot([], null);
    try {
      const distDir = np.join(rootDir, 'dist');
      const result = await emitProfessionLandingPages({ rootDir, distDir, now: NOW });
      const xml = fs.readFileSync(np.join(distDir, 'sitemap-professions.xml'), 'utf-8');
      expect(result.pagesWritten).toBe(PROFESSION_IDS.length * PROFESSION_LOCALES.length);
      expect(result.thinSkipped).toBe(0);

      for (const id of PROFESSION_IDS) {
        for (const locale of PROFESSION_LOCALES) {
          const { index, flat } = readEmitted(distDir, locale, id);
          expectIndexable(index);
          expect(flat).toBe(index);
          expect(xml).toContain(`<loc>https://frontaliereticino.ch${buildProfessionLandingPath(locale, id)}</loc>`);
          const prose = index!.match(/<p\b[^>]*>[\s\S]*?<\/p>/g)?.join(' ') ?? '';
          expect(countHtmlBodyWords(prose)).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
        }
      }
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
      _resetProfessionJobsAggregateCache();
    }
  });

  it('orders local offers, Grisons, other cantons and local employer evidence', async () => {
    _resetProfessionJobsAggregateCache();
    const rootDir = makeRoot([
      tiWaiter(1, { title: 'Cameriere locale' }),
      tiWaiter(2, { canton: 'GR', location: 'Chur', title: 'Cameriere Grigioni', slug: 'cameriere-grigioni' }),
      tiWaiter(3, { canton: 'ZH', location: 'Zürich', title: 'Cameriere Zurigo', slug: 'cameriere-zurigo' }),
      tiNurse(1), tiNurse(2), tiNurse(3),
      tiNurse(4, { canton: 'GR', location: 'Chur', title: 'Infermiere Grigioni' }),
    ], [
      tiWaiter(4, { title: 'Cameriere dello storico', company: 'Datore storico TI', expiredAt: new Date(NOW - DAY).toISOString() }),
      tiWaiter(5, { company: 'Datore storico GR', canton: 'GR', expiredAt: new Date(NOW - DAY).toISOString() }),
      tiWaiter(6, { company: 'Datore storico remoto', expiredAt: new Date(NOW - 90 * DAY).toISOString() }),
      tiWaiter(7, { company: 'Datore con sede ignota', canton: undefined, location: '', expiredAt: new Date(NOW - DAY).toISOString() }),
    ]);
    try {
      const distDir = np.join(rootDir, 'dist');
      await emitProfessionLandingPages({ rootDir, distDir, now: NOW });

      const { index } = readEmitted(distDir, 'it', 'cameriere');
      expectIndexable(index);
      expect(index).toMatch(/Cameriere locale.*Cameriere Grigioni.*Grigioni.*Cameriere Zurigo.*Zurigo.*Datore storico TI/s);
      expect(index).toMatch(/href=["']?[^ "'>]+\/cameriere-grigioni\//);
      expect(index).toMatch(/href=["']?[^ "'>]+\/cameriere-zurigo\//);
      expect(index).not.toContain('Cameriere dello storico');
      expect(index).not.toContain('Datore storico GR');
      expect(index).not.toContain('Datore storico remoto');
      expect(index).not.toContain('Datore con sede ignota');
      const ld = index!.match(/<script[^>]*application\/ld\+json[^>]*>[\s\S]*?<\/script>/g)?.join(' ');
      expect(ld).toContain('cameriere-ticino-1');
      expect(ld).not.toContain('cameriere-grigioni');
      expect(ld).not.toContain('cameriere-zurigo');
      const nursePage = readEmitted(distDir, 'it', 'infermiere').index;
      expectIndexable(nursePage);
      expect(nursePage).toContain('Clinica 1');
      expect(nursePage).not.toContain('Infermiere Grigioni');
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
      _resetProfessionJobsAggregateCache();
    }
  });
});
