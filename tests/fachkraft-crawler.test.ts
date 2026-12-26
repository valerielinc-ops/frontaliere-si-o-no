import { buildJobPostingSchema, buildJobPostingFacts } from '../build-plugins/shared/jobPostingSchema';
import { beforeEach, describe, it, expect } from 'vitest';
import {
  FACHKRAFT_KEY,
  FACHKRAFT_COMPANY_NAME,
  FACHKRAFT_DETAIL_REFRESH_DAYS,
  FACHKRAFT_DESCRIPTION_MIN_WORDS,
  fetchAllFachkraftJobs,
  fetchFachkraftSnapshot,
  isPublishableFachkraftDescription,
  isFachkraftJob,
  isTrustedDomain,
  parseFachkraftListingPage,
  validateFachkraftAuthoritativeSnapshot,
} from '../scripts/lib/fachkraft-job-parser.mjs';
import {
  evaluateAuthoritativeSnapshot,
  slugify,
  SNAPSHOT_VALIDATED_PARTIAL,
} from '../scripts/lib/crawler-template.mjs';
import { mergePreserveLocaleData } from '../scripts/lib/dedicated-crawler-common.mjs';
import { clearPoliteFetchStateForTests } from '../scripts/lib/prospector/polite-fetch.mjs';

const words = (count: number, prefix = 'source') => Array.from(
  { length: count },
  (_, index) => `${prefix}${index + 1}`,
).join(' ');

const listingCard = ({
  title,
  path,
  location = 'Luzern',
  canton = 'LU',
  teaser = words(24, 'teaser'),
}: {
  title: string;
  path: string;
  location?: string;
  canton?: string;
  teaser?: string;
}) => `
  <li class="ff-job-entry" data-canton="${canton}" data-jobtype="2">
    <div class="ff-job-entry__text">
      <strong class="ff-job-entry__title">
        <a href="https://www.fachkraft.ch/stellen/${path}/">${title}</a>
      </strong>
      <p class="ff-job-entry__column ff-job-entry__description">${teaser}</p>
    </div>
    <div class="ff-job-entry__column ff-job-entry__region"><span>Region:</span> ${location}</div>
  </li>`;

const listingHtml = (...cards: string[]) => `<html><body><div data-count="${cards.length}"><ul>${cards.join('\n')}</ul></div></body></html>`;

const paginatedListingHtml = (count: number, nextHref: string | null, ...cards: string[]) => `
  <html><body>
    <div class="results" data-count="${count}">
      <ul>${cards.join('\n')}</ul>
      ${nextHref ? `<a class="pagination__link ff-pagination__next" rel="next" href="${nextHref}">Weiter</a>` : ''}
    </div>
  </body></html>`;

const detailHtml = ({
  title,
  description,
  location = 'Luzern',
  canton = 'LU',
  datePosted,
}: {
  title: string;
  description: string;
  location?: string;
  canton?: string;
  datePosted?: string;
}) => `<html><head><script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'JobPosting',
  title,
  description,
  ...(datePosted ? { datePosted } : {}),
  jobLocation: {
      '@type': 'Place',
      address: {
        '@type': 'PostalAddress',
        addressLocality: location,
        addressRegion: canton,
        addressCountry: 'CH',
      },
  },
})}</script></head><body></body></html>`;

const runtimeOptions = {
  spec: {
    companyKey: 'fachkraft',
    companyName: 'fachkraft.ch GmbH',
    seedUrls: ['https://www.fachkraft.ch/stellen/'],
  },
  requestTimeoutMs: 40,
  runTimeoutMs: 1_000,
  retries: 1,
  retryBaseMs: 0,
  detailWorkers: 2,
  lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
  sleepImpl: async () => {},
};

describe('fachkraft.ch GmbH crawler parser', () => {
  beforeEach(() => clearPoliteFetchStateForTests());

  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(FACHKRAFT_KEY).toBe('fachkraft');
    expect(FACHKRAFT_COMPANY_NAME).toBe('fachkraft.ch GmbH');
  });

  // ── isCompanyJob ──
  describe('isFachkraftJob', () => {
    it('matches by companyKey', () => {
      expect(isFachkraftJob({ companyKey: 'fachkraft' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isFachkraftJob({ company: 'fachkraft.ch GmbH' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isFachkraftJob({ url: 'https://fachkraft.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isFachkraftJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isFachkraftJob(null)).toBe(false);
      expect(isFachkraftJob(undefined)).toBe(false);
      expect(isFachkraftJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://fachkraft.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.fachkraft.ch/job/456')).toBe(true);
    });

    it('rejects other domains', () => {
      expect(isTrustedDomain('https://example.com/jobs')).toBe(false);
    });

    it('handles invalid URLs', () => {
      expect(isTrustedDomain('')).toBe(false);
      expect(isTrustedDomain('not-a-url')).toBe(false);
    });
  });

  // ── slugify (imported from crawler-template) ──
  describe('slugify', () => {
    it('converts title to URL-safe slug', () => {
      const slug = slugify('Software Engineer (m/f/d)');
      expect(slug).toBe('software-engineer-m-f-d');
    });

    it('strips diacritics', () => {
      expect(slugify('Ingénieur qualité')).toBe('ingenieur-qualite');
    });

    it('builds slug with company suffix inline', () => {
      expect(slugify('Developer fachkraft ch')).toBe('developer-fachkraft-ch');
    });

    it('respects max length', () => {
      const long = 'a'.repeat(200);
      expect(slugify(long).length).toBeLessThanOrEqual(90);
    });
  });

  // ── Job Shape Validation ──
  describe('job shape', () => {
    // A minimal valid job for reference
    const validJob = {
      id: 'fachkraft-abc123',
      slug: 'test-position-fachkraft-ch',
      slugByLocale: { de: 'test-position-fachkraft-ch' },
      company: 'fachkraft.ch GmbH',
      companyKey: 'fachkraft',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://fachkraft.ch/jobs/test',
      source: 'fachkraft.ch GmbH Dedicated Parser',
      sourceLang: 'de',
      crawledAt: new Date().toISOString(),
    };

    it('has all required fields', () => {
      const required = [
        'id', 'slug', 'slugByLocale', 'company', 'companyKey',
        'title', 'titleByLocale', 'description', 'descriptionByLocale',
        'location', 'canton', 'url', 'source', 'sourceLang', 'crawledAt',
      ];
      for (const field of required) {
        expect(validJob).toHaveProperty(field);
      }
    });

    it('slug only contains source locale', () => {
      const locales = Object.keys(validJob.slugByLocale);
      expect(locales).toHaveLength(1);
      expect(locales[0]).toBe(validJob.sourceLang);
    });

    it('id starts with company key', () => {
      expect(validJob.id).toMatch(/^fachkraft-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });

  describe('authoritative bounded snapshot', () => {
    it('parses every source card and keeps explicit canton/location evidence', () => {
      const rows = parseFachkraftListingPage(listingHtml(
        listingCard({ title: 'Polymechaniker/in', path: 'polymechaniker-in-luzern-123' }),
        listingCard({
          title: 'Anlagenbauer/in',
          path: 'anlagenbauer-in-schweiz-456',
          location: '',
          canton: '',
        }),
      ));

      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ location: 'Luzern', addressRegion: 'LU' });
      expect(rows[1]).toMatchObject({ location: '', addressRegion: '' });
    });

    it('rejects malformed or same-page duplicate listing snapshots instead of under-collecting', () => {
      expect(() => parseFachkraftListingPage('<html></html>')).toThrow(/no ff-job-entry/i);
      const duplicate = listingCard({ title: 'Polymechaniker/in', path: 'same-123' });
      expect(() => parseFachkraftListingPage(listingHtml(duplicate, duplicate))).toThrow(/duplicate URL/i);
    });

    it('follows every listing page and verifies the source-declared total before fetching details (#9398)', async () => {
      const firstTitle = 'Polymechaniker/in';
      const secondTitle = 'Montage-Elektriker/in';
      const firstUrl = 'https://www.fachkraft.ch/stellen/polymechaniker-in-luzern-123/';
      const secondUrl = 'https://www.fachkraft.ch/stellen/montage-elektriker-in-zug-456/';
      const secondPageUrl = 'https://www.fachkraft.ch/stellen/page/2/';
      const fetchImpl = vi.fn(async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/') {
          return new Response(paginatedListingHtml(
            2,
            '/stellen/page/2/',
            listingCard({ title: firstTitle, path: 'polymechaniker-in-luzern-123' }),
          ), { status: 200 });
        }
        if (target === secondPageUrl) {
          return new Response(paginatedListingHtml(
            2,
            null,
            listingCard({ title: secondTitle, path: 'montage-elektriker-in-zug-456', location: 'Zug', canton: 'ZG' }),
          ), { status: 200 });
        }
        const detail = target === firstUrl
          ? { title: firstTitle, description: words(55, 'first') }
          : { title: secondTitle, description: words(55, 'second'), location: 'Zug', canton: 'ZG' };
        return new Response(detailHtml(detail), { status: 200 });
      });

      const snapshot = await fetchFachkraftSnapshot({
        ...runtimeOptions,
        fetchImpl,
        existingJobs: [],
        detailWorkers: 1,
      });

      expect(fetchImpl.mock.calls.map(([target]) => target)).toContain(secondPageUrl);
      expect(snapshot).toHaveLength(2);
      expect(snapshot.fachkraftSnapshot).toMatchObject({
        listingPages: 2,
        listingDeclaredCount: 2,
        discovered: 2,
        detailCompleted: 2,
      });
      expect(validateFachkraftAuthoritativeSnapshot(snapshot)).toBe(true);
    });

    it('deduplicates a repeated URL across pages while retaining the unique maximum snapshot', async () => {
      const firstTitle = 'Polymechaniker/in';
      const secondTitle = 'Montage-Elektriker/in';
      const firstUrl = 'https://www.fachkraft.ch/stellen/polymechaniker-in-luzern-123/';
      const secondUrl = 'https://www.fachkraft.ch/stellen/montage-elektriker-in-zug-456/';
      const secondPageUrl = 'https://www.fachkraft.ch/stellen/page/2/';
      const fetchImpl = vi.fn(async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/') {
          return new Response(paginatedListingHtml(
            2,
            '/stellen/page/2/',
            listingCard({ title: firstTitle, path: 'polymechaniker-in-luzern-123' }),
          ), { status: 200 });
        }
        if (target === secondPageUrl) {
          return new Response(paginatedListingHtml(
            2,
            null,
            listingCard({ title: firstTitle, path: 'polymechaniker-in-luzern-123' }),
            listingCard({
              title: secondTitle,
              path: 'montage-elektriker-in-zug-456',
              location: 'Zug',
              canton: 'ZG',
            }),
          ), { status: 200 });
        }
        const detail = target === firstUrl
          ? { title: firstTitle, description: words(55, 'first') }
          : { title: secondTitle, description: words(55, 'second'), location: 'Zug', canton: 'ZG' };
        return new Response(detailHtml(detail), { status: 200 });
      });

      const snapshot = await fetchFachkraftSnapshot({
        ...runtimeOptions,
        fetchImpl,
        existingJobs: [],
        detailWorkers: 1,
      });

      expect(snapshot).toHaveLength(2);
      expect(snapshot.fachkraftSnapshot).toMatchObject({
        listingPages: 2,
        listingDeclaredCount: 2,
        duplicateListingUrls: 1,
        discovered: 2,
        detailRequested: 2,
        detailCompleted: 2,
      });
      expect(fetchImpl.mock.calls.filter(([target]) => target === firstUrl)).toHaveLength(1);
      expect(validateFachkraftAuthoritativeSnapshot(snapshot)).toBe(true);
    });

    it('fails closed when the source declares more listings than the fetched pages contain', async () => {
      const fetchImpl = async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        return new Response(paginatedListingHtml(
          2,
          null,
          listingCard({ title: 'Polymechaniker/in', path: 'polymechaniker-in-luzern-123' }),
        ), { status: 200 });
      };

      await expect(fetchFachkraftSnapshot({
        ...runtimeOptions,
        fetchImpl,
        existingJobs: [],
      })).rejects.toThrow(/pagination incomplete/i);
    });

    it('tolerates a changing declared count and publishes the maximum observed listing snapshot', async () => {
      const firstUrl = 'https://www.fachkraft.ch/stellen/polymechaniker-in-luzern-123/';
      const secondPageUrl = 'https://www.fachkraft.ch/stellen/page/2/';
      const secondUrl = 'https://www.fachkraft.ch/stellen/montage-elektriker-in-zug-456/';
      const fetchImpl = vi.fn(async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/') {
          return new Response(paginatedListingHtml(
            3818,
            '/stellen/page/2/',
            listingCard({ title: 'Polymechaniker/in', path: 'polymechaniker-in-luzern-123' }),
          ), { status: 200 });
        }
        if (target === secondPageUrl) {
          return new Response(paginatedListingHtml(
            3777,
            null,
            listingCard({ title: 'Montage-Elektriker/in', path: 'montage-elektriker-in-zug-456', location: 'Zug', canton: 'ZG' }),
          ), { status: 200 });
        }
        const detail = target === firstUrl
          ? { title: 'Polymechaniker/in', description: words(55, 'first') }
          : { title: 'Montage-Elektriker/in', description: words(55, 'second'), location: 'Zug', canton: 'ZG' };
        return new Response(detailHtml(detail), { status: 200 });
      });

      const snapshot = await fetchFachkraftSnapshot({
        ...runtimeOptions,
        fetchImpl,
        existingJobs: [],
        detailWorkers: 1,
      });

      expect(snapshot).toHaveLength(2);
      expect(snapshot.fachkraftSnapshot).toMatchObject({
        complete: false,
        coverage: 'max-observed',
        listingCountDrift: true,
        listingDeclaredCounts: [3818, 3777],
        listingDeclaredCountMin: 3777,
        listingDeclaredCountMax: 3818,
        paginationTerminated: true,
        discovered: 2,
        detailCompleted: 2,
      });
      // Published, but not proof that a stored job is gone.
      expect(validateFachkraftAuthoritativeSnapshot(snapshot)).toBe(SNAPSHOT_VALIDATED_PARTIAL);
    });

    it('does not retire stored jobs that a drifting max-observed listing skipped', async () => {
      // Anonymised shape of group-23 run 01-10: the declared total moves while
      // the listing is paged (3842/3804/3797/…), cards shift between requests,
      // 394 URLs repeat on a later page and as many are never served. Here:
      // 3 pages × 4 cards, page 2 repeats two cards of page 1, so the two
      // cards that shifted past the page boundary are never seen.
      const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
      const stored = Array.from({ length: 12 }, (_, index) => ({
        title: `Fachkraft Rolle ${index + 1}`,
        path: `fachkraft-rolle-${index + 1}-in-luzern-temporaer-${300100 + index}`,
      }));
      const existingJobs = stored.map(({ title, path }) => ({
        id: `fachkraft-${path}`,
        slug: slugify(`${title} luzern fachkraft ch`),
        url: `https://www.fachkraft.ch/stellen/${path}/`,
        title,
        sourceLang: 'de',
        description: words(60, 'stored'),
        location: 'Luzern',
        canton: 'LU',
        companyKey: 'fachkraft',
        crawledAt: daysAgo(1),
        postedDate: daysAgo(2),
        postingDateSource: 'reported',
      }));
      const card = (index: number) => listingCard(stored[index]);
      const pages: Record<string, string> = {
        'https://www.fachkraft.ch/stellen/': paginatedListingHtml(12, '/stellen/page/2/', card(0), card(1), card(2), card(3)),
        // The order shifted between requests: 2-3 are served again, 4-5 never.
        'https://www.fachkraft.ch/stellen/page/2/': paginatedListingHtml(13, '/stellen/page/3/', card(2), card(3), card(6), card(7)),
        'https://www.fachkraft.ch/stellen/page/3/': paginatedListingHtml(12, null, card(8), card(9), card(10), card(11)),
      };
      const fetchImpl = async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (pages[target]) return new Response(pages[target], { status: 200 });
        throw new Error(`cached description should not require a detail request: ${target}`);
      };

      const jobs = await fetchAllFachkraftJobs({ ...runtimeOptions, fetchImpl, existingJobs });
      expect(jobs).toHaveLength(10);
      expect(jobs.fachkraftSnapshot).toMatchObject({
        coverage: 'max-observed',
        duplicateListingUrls: 2,
        listingDeclaredCountMax: 13,
        discovered: 10,
      });

      const { authoritativeSnapshotVerified } = evaluateAuthoritativeSnapshot(jobs, {
        validateAuthoritativeSnapshot: validateFachkraftAuthoritativeSnapshot,
        allowAuthoritativeEmptySnapshot: true,
        companyLabel: 'fachkraft.ch GmbH',
      });
      // Same merge options the standard pipeline derives from the verdict.
      const merged = mergePreserveLocaleData(
        existingJobs,
        jobs,
        authoritativeSnapshotVerified ? { retainMissingJobs: false } : {},
      );
      const mergedUrls = new Set(merged.map((job: { url: string }) => job.url));
      const expired = existingJobs.filter((job) => !mergedUrls.has(job.url));
      expect(expired).toEqual([]);
      const skipped = merged.filter((job: { crawlerMissStreak?: number }) => job.crawlerMissStreak === 1);
      expect(skipped.map((job: { url: string }) => job.url).sort()).toEqual(
        [existingJobs[4].url, existingJobs[5].url].sort(),
      );
    });

    it('keeps a stable, fully paged listing authoritative', () => {
      const jobs = Object.assign([{}], {
        fachkraftSnapshot: {
          complete: true,
          coverage: 'complete',
          listingDeclaredCount: 1,
          listingCountDrift: false,
          discovered: 1,
          fetchFailures: 0,
          detailCompleted: 0,
          detailRequested: 0,
          accounted: 1,
          published: 1,
        },
      });
      expect(validateFachkraftAuthoritativeSnapshot(jobs)).toBe(true);
    });

    it('fails closed when the initial listing omits the source-declared total', async () => {
      const fetchImpl = async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        return new Response(`<html><body><ul>${listingCard({
          title: 'Polymechaniker/in',
          path: 'polymechaniker-in-luzern-123',
        })}</ul></body></html>`, { status: 200 });
      };

      await expect(fetchFachkraftSnapshot({
        ...runtimeOptions,
        fetchImpl,
        existingJobs: [],
      })).rejects.toThrow(/initial listing missing authoritative data-count/i);
    });

    it('rejects a complete audit without the source-declared total', () => {
      const jobs = Object.assign([], {
        fachkraftSnapshot: {
          complete: true,
          listingDeclaredCount: null,
          discovered: 1,
          fetchFailures: 0,
          detailCompleted: 0,
          detailRequested: 0,
          accounted: 1,
          published: 0,
        },
      });

      expect(() => validateFachkraftAuthoritativeSnapshot(jobs))
        .toThrow(/authoritative snapshot proof missing or incomplete/i);
    });

    it('retries a transient listing status within the local request budget', async () => {
      const title = 'Polymechaniker/in';
      const url = 'https://www.fachkraft.ch/stellen/polymechaniker-in-luzern-123/';
      let listingAttempts = 0;
      const fetchImpl = async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/' && listingAttempts++ === 0) {
          return new Response('busy', { status: 503 });
        }
        if (target === url) return new Response('', { status: 500 });
        return new Response(listingHtml(listingCard({ title, path: 'polymechaniker-in-luzern-123' })), {
          status: 200,
        });
      };
      const existingJobs = [{
        url,
        title,
        titleByLocale: { de: title },
        sourceLang: 'de',
        description: words(55),
        descriptionByLocale: { de: words(55) },
        location: 'Luzern, Luzern',
        addressLocality: 'Luzern',
        canton: 'LU',
        postedDate: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        postingDateSource: 'reported',
      }];

      const snapshot = await fetchFachkraftSnapshot({
        ...runtimeOptions,
        fetchImpl,
        existingJobs,
      });

      expect(listingAttempts).toBe(2);
      expect(snapshot).toHaveLength(1);
      expect(snapshot[0].location).toBe('Luzern, Luzern');
      expect(snapshot.fachkraftSnapshot).toMatchObject({
        complete: true,
        discovered: 1,
        reused: 1,
        detailRequested: 0,
        fetchFailures: 0,
      });
      expect(validateFachkraftAuthoritativeSnapshot(snapshot)).toBe(true);
    });

    it('rescues an Akamai challenge served as HTTP 200 through the shared Jina retry path', async () => {
      const title = 'Polymechaniker/in';
      const url = 'https://www.fachkraft.ch/stellen/polymechaniker-in-luzern-123/';
      const challenge = '<html><head><title>Challenge Validation</title></head>'
        + '<body><meta name="sec-cpt-if" content="provider=crypto">'
        + `${' blocked'.repeat(30)}</body></html>`;
      const sourceListing = listingHtml(listingCard({ title, path: 'polymechaniker-in-luzern-123' }));
      let jinaAttempts = 0;
      const fetchImpl = vi.fn(async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/') return new Response(challenge, { status: 200 });
        if (target.startsWith('https://r.jina.ai/')) {
          jinaAttempts++;
          return new Response(jinaAttempts === 1 ? challenge : sourceListing, { status: 200 });
        }
        return new Response(detailHtml({ title, description: words(55) }), { status: 200 });
      });

      const snapshot = await fetchFachkraftSnapshot({
        ...runtimeOptions,
        fetchImpl,
        existingJobs: [],
        detailWorkers: 1,
      });

      expect(snapshot).toHaveLength(1);
      expect(jinaAttempts).toBe(2);
      expect(snapshot.fachkraftSnapshot).toMatchObject({
        discovered: 1,
        detailCompleted: 1,
        fetchFailures: 0,
      });
    });

    it('rescues an HTTP 403 on the listing through Jina before parsing the snapshot', async () => {
      const title = 'Polymechaniker/in';
      const url = 'https://www.fachkraft.ch/stellen/polymechaniker-in-luzern-123/';
      const cards = listingHtml(listingCard({ title, path: 'polymechaniker-in-luzern-123' }))
        .replace('<ul>', '<ul data-count="1">');
      let jinaCalls = 0;
      const fetchImpl = async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/') {
          return new Response('forbidden by source WAF', { status: 403 });
        }
        if (target === url) {
          return new Response(detailHtml({ title, description: words(55) }), { status: 200 });
        }
        throw new Error(`unexpected fetch target: ${target}`);
      };
      const fetchJinaImpl = async (target: string) => {
        jinaCalls++;
        expect(target).toBe('https://www.fachkraft.ch/stellen/');
        return cards;
      };

      const snapshot = await fetchFachkraftSnapshot({
        ...runtimeOptions,
        fetchImpl,
        fetchJinaImpl,
        existingJobs: [],
        detailWorkers: 1,
      });

      expect(jinaCalls).toBe(1);
      expect(snapshot).toHaveLength(1);
      expect(snapshot[0]).toMatchObject({ title, url });
      expect(validateFachkraftAuthoritativeSnapshot(snapshot)).toBe(true);
    });

    it('recovers a rate-limited detail without losing the authoritative snapshot', async () => {
      const limitedTitle = 'Polymechaniker/in';
      const siblingTitle = 'Montage-Elektriker/in';
      const limitedUrl = 'https://www.fachkraft.ch/stellen/polymechaniker-in-luzern-123/';
      const cards = listingHtml(
        listingCard({ title: limitedTitle, path: 'polymechaniker-in-luzern-123' }),
        listingCard({ title: siblingTitle, path: 'montage-elektriker-in-luzern-456' }),
      );
      let limitedAttempts = 0;
      let now = Date.UTC(2026, 8, 1, 10, 0, 0);
      const sleeps: number[] = [];
      const fetchImpl = vi.fn(async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/') return new Response(cards, { status: 200 });
        if (target === limitedUrl && limitedAttempts++ === 0) {
          return new Response('rate limited', { status: 429, headers: { 'Retry-After': '3' } });
        }
        const title = target === limitedUrl ? limitedTitle : siblingTitle;
        return new Response(detailHtml({ title, description: words(55, 'detail') }), { status: 200 });
      });
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
      let snapshot;
      try {
        snapshot = await fetchFachkraftSnapshot({
          ...runtimeOptions,
          fetchImpl,
          existingJobs: [],
          detailWorkers: 1,
          sleepImpl: async (ms: number) => { sleeps.push(ms); now += ms; },
        });
      } finally {
        nowSpy.mockRestore();
      }

      expect(limitedAttempts).toBe(2);
      expect(sleeps.some((ms) => ms >= 2_900 && ms <= 3_000)).toBe(true);
      expect(snapshot).toHaveLength(2);
      expect(snapshot.fachkraftSnapshot).toMatchObject({
        complete: true,
        discovered: 2,
        detailRequested: 2,
        detailCompleted: 2,
        fetchFailures: 0,
        accounted: 2,
      });
      expect(validateFachkraftAuthoritativeSnapshot(snapshot)).toBe(true);
    });

    it('drops a detail that disappeared from the source without aborting live siblings (#7134)', async () => {
      const staleTitle = 'Veraltete Stelle';
      const liveTitle = 'Montage-Elektriker/in';
      const cards = listingHtml(
        listingCard({ title: staleTitle, path: 'veraltete-stelle-luzern-123' }),
        listingCard({ title: liveTitle, path: 'montage-elektriker-in-luzern-456' }),
      );
      const fetchImpl = async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/') return new Response(cards, { status: 200 });
        if (target.includes('veraltete-stelle')) return new Response('gone', { status: 404 });
        return new Response(detailHtml({ title: liveTitle, description: words(55, 'live') }), { status: 200 });
      };

      const snapshot = await fetchFachkraftSnapshot({
        ...runtimeOptions,
        fetchImpl,
        existingJobs: [],
        detailWorkers: 1,
      });

      expect(snapshot).toHaveLength(1);
      expect(snapshot[0].title).toBe(liveTitle);
      expect(snapshot.fachkraftSnapshot).toMatchObject({
        complete: true,
        discovered: 2,
        detailRequested: 2,
        detailCompleted: 2,
        qualityDropped: 0,
        staleDropped: 1,
        fetchFailures: 0,
        accounted: 2,
      });
      expect(validateFachkraftAuthoritativeSnapshot(snapshot)).toBe(true);
    });

    it('drops a cached detail that disappeared from the source before reusing it (#7134)', async () => {
      const staleTitle = 'Veraltete Stelle in cache';
      const liveTitle = 'Montage-Elektriker/in in cache';
      const staleUrl = 'https://www.fachkraft.ch/stellen/veraltete-stelle-in-cache-123/';
      const liveUrl = 'https://www.fachkraft.ch/stellen/montage-elektriker-in-cache-456/';
      const cards = listingHtml(
        listingCard({ title: staleTitle, path: 'veraltete-stelle-in-cache-123' }),
        listingCard({ title: liveTitle, path: 'montage-elektriker-in-cache-456' }),
      );
      const existingJobs = [staleTitle, liveTitle].map((title, index) => ({
        url: index === 0 ? staleUrl : liveUrl,
        title,
        titleByLocale: { de: title },
        sourceLang: 'de',
        description: words(55, 'stored'),
        descriptionByLocale: { de: words(55, 'stored') },
        location: 'Luzern, Luzern',
        addressLocality: 'Luzern',
        canton: 'LU',
        postedDate: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        postingDateSource: 'reported',
      }));
      const fetchImpl = async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/') return new Response(cards, { status: 200 });
        if (target === staleUrl) return new Response('', { status: 404 });
        if (target === liveUrl) return new Response(detailHtml({ title: liveTitle, description: words(60) }), { status: 200 });
        throw new Error(`unexpected cached detail request: ${target}`);
      };

      const snapshot = await fetchFachkraftSnapshot({
        ...runtimeOptions,
        fetchImpl,
        existingJobs,
        detailWorkers: 1,
      });

      expect(snapshot).toHaveLength(1);
      expect(snapshot[0].title).toBe(liveTitle);
      expect(snapshot.fachkraftSnapshot).toMatchObject({
        complete: true,
        discovered: 2,
        published: 1,
        reused: 1,
        detailRequested: 0,
        detailCompleted: 0,
        staleDropped: 1,
        fetchFailures: 0,
        accounted: 2,
      });
      expect(validateFachkraftAuthoritativeSnapshot(snapshot)).toBe(true);
    });

    it('rescues a 403 detail through Jina while remaining fail-closed if rescue is unavailable', async () => {
      const title = 'Polymechaniker/in';
      const detailUrl = 'https://www.fachkraft.ch/stellen/polymechaniker-in-luzern-123/';
      const cards = listingHtml(listingCard({ title, path: 'polymechaniker-in-luzern-123' }));
      const fetchImpl = async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/') return new Response(cards, { status: 200 });
        if (target === detailUrl) return new Response('blocked by WAF', { status: 403 });
        throw new Error(`unexpected fetch: ${target}`);
      };
      const fetchJinaImpl = vi.fn().mockResolvedValue(detailHtml({ title, description: words(55, 'rescued') }));

      const snapshot = await fetchFachkraftSnapshot({
        ...runtimeOptions,
        fetchImpl,
        fetchJinaImpl,
        existingJobs: [],
      });

      expect(fetchJinaImpl).toHaveBeenCalledWith(detailUrl, expect.objectContaining({
        timeoutMs: runtimeOptions.requestTimeoutMs,
      }));
      expect(snapshot).toHaveLength(1);
      expect(snapshot[0]?.description).toContain('rescued55');
      expect(validateFachkraftAuthoritativeSnapshot(snapshot)).toBe(true);

      await expect(fetchFachkraftSnapshot({
        ...runtimeOptions,
        fetchImpl,
        fetchJinaImpl: vi.fn().mockResolvedValue(null),
        existingJobs: [],
      })).rejects.toThrow(/fachkraft detail .*failed.*HTTP 403/i);
    });

    it('aborts a hung request and exhausts only the configured bounded retry count', async () => {
      let attempts = 0;
      const fetchImpl = () => {
        attempts++;
        return new Promise<Response>(() => {});
      };
      const startedAt = Date.now();

      await expect(fetchFachkraftSnapshot({
        ...runtimeOptions,
        fetchImpl,
        existingJobs: [],
      })).rejects.toThrow(/listing failed/i);

      expect(attempts).toBeGreaterThanOrEqual(2); // robots (fail-open) + listing
      expect(attempts).toBeLessThanOrEqual(3); // at most two bounded listing attempts
      expect(Date.now() - startedAt).toBeLessThan(500);
    });

    it('sends the default transport through the fetch paired with the policy dispatcher', async () => {
      // No fetchImpl: the production transport. Only a fetch that accepts the
      // policy's npm-undici dispatcher reaches its connection-time DNS guard,
      // which refuses the loopback answer before any socket is opened. Node's
      // bundled fetch rejects that dispatcher under undici 8 and showed up
      // here as "transport other" on every request.
      await expect(fetchFachkraftSnapshot({
        ...runtimeOptions,
        requestTimeoutMs: 5_000,
        runTimeoutMs: 10_000,
        retries: 0,
        lookupImpl: async () => [{ address: '127.0.0.1', family: 4 }],
        existingJobs: [],
      })).rejects.toThrow(/unsafe prospector DNS target/);
    });

    it('enforces the whole-run deadline even when the per-request budget is longer', async () => {
      const fetchImpl = async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        return new Response('busy', { status: 503 });
      };
      const startedAt = Date.now();

      await expect(fetchFachkraftSnapshot({
        ...runtimeOptions,
        requestTimeoutMs: 500,
        runTimeoutMs: 50,
        retryBaseMs: 500,
        sleepImpl: () => new Promise(() => {}),
        fetchImpl,
        existingJobs: [],
      })).rejects.toThrow(/listing failed|authoritative snapshot exceeded \d+ms/i);

      expect(Date.now() - startedAt).toBeLessThan(300);
    });

    it('aborts sibling detail workers and rejects the whole snapshot on a hung detail', async () => {
      const cards = listingHtml(
        listingCard({ title: 'Polymechaniker/in', path: 'polymechaniker-in-luzern-123' }),
        listingCard({ title: 'Montage-Elektriker/in', path: 'montage-elektriker-in-zug-456' }),
      );
      const fetchImpl = async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/') return new Response(cards, { status: 200 });
        return new Promise<Response>(() => {});
      };

      await expect(fetchFachkraftSnapshot({
        ...runtimeOptions,
        fetchImpl,
        existingJobs: [],
      })).rejects.toThrow(/detail/i);
    });

    it('publishes the Fachkraft form URL only when the posting reference proves the link', async () => {
      const title = 'Holzbau Planer Spezialprojekte';
      const slug = 'holzbau-planer-spezialprojekte-456';
      const vacancyUrl = `https://www.fachkraft.ch/stellen/${slug}/`;
      const expected = 'https://www.fachkraft.ch/bewerbung-handwerker/?job-id=621-DEMO';
      const html = detailHtml({ title, description: words(50), datePosted: '2025-01-15' }).replace('</body>', `
        <section class="ff-detail-page">
          <div class="ff-detail__job-internal-job-id"><strong>Referenz</strong><p>621</p></div>
          <ul class="ff-sidebar__actions">
            <li><a href="/bewerbung-handwerker/">Jetzt bewerben</a></li>
            <li><a href="/bewerbung-handwerker/?job-id=621-DEMO"><span>Jetzt bewerben!</span></a></li>
          </ul>
        </section></body>`);
      for (const [body, applyUrl] of [
        [html, expected],
        [html.replace('621-DEMO', '622-DEMO'), vacancyUrl],
        [html.replace('621-DEMO', '621-DEMO&amp;job-id=621-OTHER'), vacancyUrl],
        [html.replace('href="/bewerbung-handwerker/?', 'href="https://elsewhere.test/bewerbung-handwerker/?'), vacancyUrl],
      ]) {
        clearPoliteFetchStateForTests();
        const fetchImpl = async (target: string) => {
          if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
          if (target === vacancyUrl) return new Response(body, { status: 200 });
          return new Response(listingHtml(listingCard({ title, path: slug })), { status: 200 });
        };
        const jobs = await fetchAllFachkraftJobs({ ...runtimeOptions, fetchImpl, existingJobs: [] });
        expect(jobs).toHaveLength(1);
        expect(jobs[0]).toMatchObject({ url: vacancyUrl, applyUrl });
      }
    });

    it('publishes only source descriptions at or above 50 words and accounts for soft landings', async () => {
      const goodTitle = 'Polymechaniker/in';
      const thinTitle = 'Montage-Elektriker/in';
      const cards = listingHtml(
        listingCard({ title: goodTitle, path: 'polymechaniker-in-luzern-123' }),
        listingCard({ title: thinTitle, path: 'montage-elektriker-in-zug-456', location: 'Zug', canton: 'ZG' }),
      );
      const fetchImpl = async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/') return new Response(cards, { status: 200 });
        if (target.includes('polymechaniker')) {
          return new Response(detailHtml({ title: goodTitle, description: words(50, 'good') }), { status: 200 });
        }
        return new Response(detailHtml({ title: thinTitle, description: words(49, 'thin'), location: 'Zug' }), {
          status: 200,
        });
      };

      const jobs = await fetchAllFachkraftJobs({
        ...runtimeOptions,
        fetchImpl,
        existingJobs: [],
      });

      expect(FACHKRAFT_DESCRIPTION_MIN_WORDS).toBe(50);
      expect(jobs).toHaveLength(1);
      expect(isPublishableFachkraftDescription(jobs[0].description)).toBe(true);
      expect(jobs.fachkraftSnapshot).toMatchObject({
        discovered: 2,
        published: 1,
        qualityDropped: 1,
        accounted: 2,
      });
      expect(validateFachkraftAuthoritativeSnapshot(jobs)).toBe(true);
      expect(new Set(jobs.map((job) => job.id)).size).toBe(jobs.length);
      expect(new Set(jobs.map((job) => job.url)).size).toBe(jobs.length);
      expect(new Set(jobs.map((job) => job.slug)).size).toBe(jobs.length);
    });

    it('publishes a job whose canton is only inferred from rendered detail text, not re-rejected on re-derivation (#7134)', async () => {
      const title = 'Montage-Elektriker/in';
      const cards = listingHtml(listingCard({ title, path: 'montage-elektriker-in-zug-789', location: '', canton: '' }));
      const fetchImpl = async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/') return new Response(cards, { status: 200 });
        const html = `<html><body>
          <h1>${title}</h1>
          <div class="job-location">Grossraum Zug</div>
          <div class="job-description"><p>${words(55, 'rendered')}</p></div>
        </body></html>`;
        return new Response(html, { status: 200 });
      };

      const jobs = await fetchAllFachkraftJobs({
        ...runtimeOptions,
        fetchImpl,
        existingJobs: [],
      });

      // The snapshot audit ("published") reflects what fetchFachkraftSnapshot
      // already accepted; a job counted there must not silently disappear
      // from the final jobs array, or validateFachkraftAuthoritativeSnapshot
      // rejects a genuinely complete, correct snapshot (#7134).
      expect(jobs.fachkraftSnapshot?.published).toBe(1);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.canton).toBe('ZG');
      expect(validateFachkraftAuthoritativeSnapshot(jobs)).toBe(true);
    });

    it('re-derives canton from the current listing instead of reusing a stale one when location diverges after an employer relocation (#7249)', async () => {
      const title = 'Pflegefachfrau/-mann';
      const description = words(60, 'stable');
      // Same URL/title as the previous run, but the card now reports a
      // different region and no data-canton attribute — the employer moved.
      const cards = listingHtml(listingCard({
        title,
        path: 'pflegefachfrau-mann-relocated-321',
        location: 'Luzern',
        canton: '',
      }));
      const fetchImpl = async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/') return new Response(cards, { status: 200 });
        throw new Error(`unexpected detail fetch for a listing that should be reused from cache: ${target}`);
      };

      const existingJobs = [{
        title,
        titleByLocale: { de: title },
        description,
        descriptionByLocale: { de: description },
        sourceLang: 'de',
        location: 'Zürich',
        addressLocality: 'Zürich',
        addressRegion: 'ZH',
        canton: 'ZH',
        addressCountry: 'CH',
        country: 'CH',
        url: 'https://www.fachkraft.ch/stellen/pflegefachfrau-mann-relocated-321/',
        postedDate: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        postingDateSource: 'reported',
      }];

      const jobs = await fetchAllFachkraftJobs({
        ...runtimeOptions,
        fetchImpl,
        existingJobs,
      });

      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.location).toBe('Luzern');
      expect(jobs[0]?.canton).toBe('LU');
      expect(jobs[0]?.addressRegion).toBe('LU');
      expect(jobs[0]?.addressLocality).toBe('Luzern');
      expect(validateFachkraftAuthoritativeSnapshot(jobs)).toBe(true);
    });

    it('treats a formatting drift in the source location as the same place instead of forcing a refetch (#7250)', async () => {
      const title = 'Elektroinstallateur/in';
      const description = words(60, 'stable');
      // Same URL/title as the previous run, but the source page now renders
      // the region with a trailing canton suffix — no real relocation.
      const cards = listingHtml(listingCard({
        title,
        path: 'elektroinstallateur-in-format-drift-654',
        location: 'Luzern, LU',
        canton: 'LU',
      }));
      const fetchImpl = async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/') return new Response(cards, { status: 200 });
        throw new Error(`unexpected detail fetch for a listing that should be reused from cache: ${target}`);
      };

      const existingJobs = [{
        title,
        titleByLocale: { de: title },
        description,
        descriptionByLocale: { de: description },
        sourceLang: 'de',
        location: 'Luzern',
        addressLocality: 'Luzern',
        addressRegion: 'LU',
        canton: 'LU',
        addressCountry: 'CH',
        country: 'CH',
        url: 'https://www.fachkraft.ch/stellen/elektroinstallateur-in-format-drift-654/',
        postedDate: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        postingDateSource: 'reported',
      }];

      const jobs = await fetchAllFachkraftJobs({
        ...runtimeOptions,
        fetchImpl,
        existingJobs,
      });

      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.location).toBe('Luzern');
      expect(jobs[0]?.canton).toBe('LU');
      expect(jobs[0]?.addressRegion).toBe('LU');
      expect(jobs[0]?.addressLocality).toBe('Luzern');
      expect(validateFachkraftAuthoritativeSnapshot(jobs)).toBe(true);
    });

    it('is idempotent across two runs and preserves every prior route token on merge', async () => {
      const title = 'Polymechaniker/in';
      const cards = listingHtml(listingCard({ title, path: 'polymechaniker-in-luzern-123' }));
      const fetchImpl = async (target: string) => {
        if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
        if (target === 'https://www.fachkraft.ch/stellen/') return new Response(cards, { status: 200 });
        return new Response(detailHtml({ title, description: words(55, 'stable') }), { status: 200 });
      };
      const run = () => fetchAllFachkraftJobs({
        ...runtimeOptions,
        fetchImpl,
        existingJobs: [],
      });

      const first = await run();
      clearPoliteFetchStateForTests();
      const second = await run();
      const identity = (job: Record<string, unknown>) => ({
        id: job.id,
        url: job.url,
        slug: job.slug,
        description: job.description,
        location: job.location,
      });
      expect(second.map(identity)).toEqual(first.map(identity));

      const existing = [{
        ...first[0],
        previousSlugs: ['indexed-master-route'],
        previousSlugsByLocale: { de: ['indexed-de-route'] },
      }];
      const merged = mergePreserveLocaleData(existing, second, { retainMissingJobs: false });
      const beforeRoutes = new Set([
        existing[0].slug,
        ...existing[0].previousSlugs,
        ...Object.values(existing[0].slugByLocale || {}),
        ...Object.values(existing[0].previousSlugsByLocale || {}).flat(),
      ]);
      const afterRoutes = new Set([
        merged[0].slug,
        ...(merged[0].previousSlugs || []),
        ...Object.values(merged[0].slugByLocale || {}),
        ...Object.values(merged[0].previousSlugsByLocale || {}).flat(),
      ]);
      expect([...beforeRoutes].filter((route) => !afterRoutes.has(route))).toEqual([]);
    });
  });
});


describe('Fachkraft publication provenance', () => {
  beforeEach(() => clearPoliteFetchStateForTests());
  it.each(['past', 'future', 'missing'])('keeps the listing while normalizing %s publication evidence', async (kind) => {
    const title = 'Polymechaniker/in';
    const sourceDate = kind === 'missing' ? undefined
      : new Date(Date.now() + (kind === 'future' ? 7 : -7) * 86400000).toISOString();
    const cards = listingHtml(listingCard({ title, path: 'polymechaniker-in-luzern-123' }));
    const fetchImpl = async (target: string) => {
      if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
      return new Response(target === 'https://www.fachkraft.ch/stellen/' ? cards
        : detailHtml({ title, description: words(60), datePosted: sourceDate }), { status: 200 });
    };
    const jobs = await fetchAllFachkraftJobs({ ...runtimeOptions, fetchImpl, existingJobs: [] });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].postingDateSource).toBe(kind === 'past' ? 'reported' : 'unknown');
    expect(jobs[0].postedDate).toBe(kind === 'past' ? sourceDate : '');
    expect(jobs[0].datePosted).toBe(jobs[0].postedDate);
      // Unknown provenance still emits JobPosting; only datePosted falls back
      // to the observation/build clock rather than claiming employer evidence.
      for (const locale of ['it', 'en', 'de', 'fr']) {
        const schema = buildJobPostingSchema(jobs[0], { locale, url: jobs[0].url });
        if (kind === 'past') {
          expect(schema).not.toBeNull();
          expect(schema?.hiringOrganization.name).toBeTruthy();
          expect(schema?.datePosted).toBe(jobs[0].datePosted);
        } else {
          expect(schema).not.toBeNull();
          expect(schema?.datePosted).toBeTruthy();
        }
        expect(buildJobPostingFacts(jobs[0], locale).hiringOrganization.name).toBeTruthy();
      }
      expect(jobs[0].url).toMatch(/^https:\/\//);
      expect(jobs[0].description).toBeTruthy();
    expect(Number.isFinite(Date.parse(jobs[0].crawledAt))).toBe(true);
    expect(validateFachkraftAuthoritativeSnapshot(jobs)).toBe(true);
  });
});


describe('Fachkraft cached publication evidence', () => {
  beforeEach(() => clearPoliteFetchStateForTests());
  it.each(['reported', 'unknown', 'legacy'])('uses only reported source evidence for %s cached records', async (marker) => {
    const title = 'Polymechaniker/in';
    const url = 'https://www.fachkraft.ch/stellen/polymechaniker-in-luzern-123/';
    const date = new Date(Date.now() - 7 * 86400000).toISOString();
    const fetchImpl = async (target: string) => {
      if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
      if (target === 'https://www.fachkraft.ch/stellen/') return new Response(listingHtml(listingCard({ title, path: 'polymechaniker-in-luzern-123' })), { status: 200 });
      if (marker !== 'reported' && target === url) return new Response(detailHtml({ title, description: words(60), datePosted: date }), { status: 200 });
      throw new Error('Cached description should not require a detail request');
    };
    const jobs = await fetchAllFachkraftJobs({ ...runtimeOptions, fetchImpl, existingJobs: [{
      url, title, sourceLang: 'de', description: words(60), location: 'Luzern', canton: 'LU',
      postedDate: date,
      ...(marker === 'legacy' ? {} : { postingDateSource: marker }),
      ...(marker === 'unknown' ? { crawledAt: new Date().toISOString() } : {}),
    }] });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].postedDate).toBe(date);
    expect(jobs[0].postingDateSource).toBe('reported');
    expect(jobs.fachkraftSnapshot.reused).toBe(marker === 'reported' ? 1 : 0);
  });
});


describe('Fachkraft detail reuse and rotation', () => {
  beforeEach(() => clearPoliteFetchStateForTests());

  const DAY = 86_400_000;
  const NOW = Date.parse('2026-12-20T02:00:00Z');
  const LISTING = 'https://www.fachkraft.ch/stellen/';
  const jobKey = (index: number) => `99${index}-ABC`;
  const applyUrl = (index: number) => `https://www.fachkraft.ch/bewerbung-handwerker/?job-id=${jobKey(index)}`;
  type Ad = { title: string; path: string; location: string; canton: string; teaser?: string; body?: string };
  const ads = (count: number): Ad[] => Array.from({ length: count }, (_, index) => ({
    title: `Monteur Beispiel ${index}`,
    path: `monteur-beispiel-${index}`,
    location: index % 2 ? 'Luzern' : 'Bern',
    canton: index % 2 ? 'LU' : 'BE',
  }));
  const page = (ad: Ad, index: number) => detailHtml({
    title: ad.title, description: ad.body || words(60, `text${index}x`), location: ad.location, canton: ad.canton, datePosted: '2026-12-01T00:00:00+01:00',
  }).replace('<body>', `<body><div class="ff-detail-page"><div class="ff-detail__job-internal-job-id"><p>99${index}</p></div>`
    + `<div class="ff-sidebar__actions"><a href="${applyUrl(index)}">Jetzt bewerben</a></div></div>`);

  type Job = Record<string, unknown> & { url: string; description: string; applyUrl: string; _sourceRevision?: { fetchedAt: string; contentHash: string; codeRevision: string } };
  const crawl = async (list: Ad[], existingJobs: Job[], { nowMs = NOW, respond, env = {} }: {
    nowMs?: number; respond?: (url: string) => Response | null; env?: Record<string, string>;
  } = {}) => {
    const details: string[] = [];
    clearPoliteFetchStateForTests();
    const fetchImpl = async (target: string) => {
      if (target.endsWith('/robots.txt')) return new Response('', { status: 200 });
      if (target === LISTING) return new Response(listingHtml(...list.map((ad) => listingCard(ad))), { status: 200 });
      details.push(target);
      const override = respond?.(target);
      if (override) return override;
      const index = list.findIndex((ad) => target === `${LISTING}${ad.path}/`);
      return new Response(page(list[index], index), { status: 200 });
    };
    const jobs = await fetchAllFachkraftJobs({
      ...runtimeOptions, runTimeoutMs: 20_000, requestTimeoutMs: 2_000, retries: 0, fetchImpl, existingJobs, nowMs, env,
    }) as unknown as Job[] & { fachkraftSnapshot: Record<string, number> };
    expect(validateFachkraftAuthoritativeSnapshot(jobs)).toBe(true);
    return { jobs, details, audit: jobs.fachkraftSnapshot };
  };
  const comparable = (jobs: Job[]) => jobs.map(({ crawledAt: _crawledAt, _sourceRevision, ...job }) => job);
  const withoutStamp = (jobs: Job[]) => jobs.map(({ _sourceRevision, ...job }) => job as Job);

  it('publishes the same records as a full read without asking for unchanged pages', async () => {
    const list = ads(6);
    const first = await crawl(list, []);
    expect(first.details).toHaveLength(6);
    expect(first.jobs.map((job) => job.applyUrl)).toEqual(list.map((_, index) => applyUrl(index)));

    const second = await crawl(list, first.jobs, { nowMs: NOW + DAY });
    expect(second.details).toEqual([]);
    expect(second.audit).toMatchObject({ reused: 6, refreshRequested: 0, detailRequested: 0, published: 6 });
    expect(comparable(second.jobs)).toEqual(comparable(first.jobs));
    // The stamp still says when the page was really read.
    expect(second.jobs[0]._sourceRevision).toEqual(first.jobs[0]._sourceRevision);
  });

  it('takes a vacancy that left the listing out, whatever the cache holds, and reads only the new one', async () => {
    const list = ads(5);
    const first = await crawl(list, []);
    const added = { ...ads(6)[5] };
    const second = await crawl([...list.slice(1), added], first.jobs, { nowMs: NOW + DAY });
    expect(second.details).toEqual([`${LISTING}${added.path}/`]);
    expect(second.jobs.map((job) => job.url)).not.toContain(first.jobs[0].url);
    expect(second.jobs).toHaveLength(5);
  });

  it('reads a changed card again at once and a card that moved publishes the new place', async () => {
    const list = ads(8);
    const first = await crawl(list, []);
    const changed = list.map((ad, index) => (index === 2 ? { ...ad, teaser: words(24, 'andere'), body: words(60, 'geaendert') }
      : index === 3 ? { ...ad, location: 'Zug', canton: 'ZG' } : ad));
    const second = await crawl(changed, first.jobs, { nowMs: NOW + DAY });
    expect(second.details.sort()).toEqual([2, 3].map((index) => `${LISTING}${list[index].path}/`));
    expect(second.jobs[2].description).toContain('geaendert1');
    expect(second.jobs[3]).toMatchObject({ addressLocality: 'Zug', canton: 'ZG' });
  });

  it('reads every page again within the window, never more than the share of a run', async () => {
    const list = ads(70);
    let jobs = (await crawl(list, [])).jobs;
    const limit = Math.ceil((70 / FACHKRAFT_DETAIL_REFRESH_DAYS) * 2);
    const read = new Set<string>();
    // One run of slack: the hash does not split 70 pages perfectly evenly.
    for (let day = 1; day <= FACHKRAFT_DETAIL_REFRESH_DAYS + 1; day += 1) {
      const run = await crawl(list, jobs, { nowMs: NOW + day * DAY });
      expect(run.details.length).toBeLessThanOrEqual(limit);
      run.details.forEach((url) => read.add(url));
      jobs = run.jobs;
    }
    expect(read.size).toBe(70);
  });

  it('spreads the first reads of a slice without stamps instead of asking for every page', async () => {
    const list = ads(70);
    let jobs = withoutStamp((await crawl(list, [])).jobs);
    const perRun: number[] = [];
    for (let day = 1; day <= 5; day += 1) {
      const run = await crawl(list, jobs, { nowMs: NOW + day * DAY });
      expect(run.jobs).toHaveLength(70);
      perRun.push(run.details.length);
      jobs = run.jobs;
    }
    expect(perRun.slice(0, 4)).toEqual([20, 20, 20, 10]);
    expect(jobs.every((job) => job._sourceRevision)).toBe(true);
  });

  it('drops a due page that is gone, keeps the record and its old stamp when the read fails', async () => {
    const list = ads(4);
    const first = await crawl(list, []);
    const late = { nowMs: NOW + 8 * DAY, env: {} };
    const gone = await crawl(list.slice(0, 1), first.jobs, { ...late, respond: () => new Response('', { status: 410 }) }).catch((error: Error) => error);
    expect(gone).not.toBeInstanceOf(Error);
    expect((gone as Awaited<ReturnType<typeof crawl>>).audit).toMatchObject({ staleDropped: 1, published: 0 });

    const failed = await crawl(list.slice(0, 1), first.jobs, { ...late, respond: () => new Response('', { status: 500 }) });
    expect(failed.audit).toMatchObject({ refreshRequested: 1, refreshFallbacks: 1, reused: 1, published: 1 });
    expect(failed.jobs[0]._sourceRevision).toEqual(first.jobs[0]._sourceRevision);
    expect(failed.jobs[0].applyUrl).toBe(applyUrl(0));
  });

  it('keeps the published layout of a text that did not change, and takes a changed one', async () => {
    const list = ads(2);
    const first = await crawl(list, []);
    const published = first.jobs.map((job) => {
      const description = job.description.replace(/ (?=text\dx20\b)/, '\n• ');
      return { ...job, description, descriptionByLocale: { de: description } } as Job;
    });
    const edited = [list[0], { ...list[1], body: words(60, 'neu') }];
    const second = await crawl(edited, published, { nowMs: NOW + 8 * DAY, env: { JOBS_FACHKRAFT_DETAIL_REFRESH_DAYS: '1' } });
    expect(second.audit).toMatchObject({ refreshed: 2 });
    expect(second.jobs[0].description).toContain('• text0x20');
    expect(second.jobs[1].description).toBe(words(60, 'neu'));
  });

  it('stops re-reading a source that refuses it, without a rescue route, and keeps every record', async () => {
    const list = ads(70);
    const first = await crawl(list, []);
    const added = { ...ads(71)[70] };
    let refused = 0;
    const blocked = await crawl([...list, added], first.jobs, {
      nowMs: NOW + 8 * DAY,
      respond: (url) => (url === `${LISTING}${added.path}/` ? null : (refused++, new Response('', { status: 403 }))),
    });
    // The new vacancy is read before any re-read can get the address blocked.
    expect(blocked.details[0]).toBe(`${LISTING}${added.path}/`);
    expect(blocked.details.some((url) => url.includes('r.jina.ai'))).toBe(false);
    expect(refused).toBeGreaterThanOrEqual(10);
    expect(refused).toBeLessThan(14);
    expect(blocked.audit).toMatchObject({ refreshRequested: 20, refreshed: 0, published: 71 });
    expect(blocked.audit.refreshFallbacks + blocked.audit.refreshSkipped).toBe(20);
    expect(blocked.jobs.slice(0, 70).map((job) => job.applyUrl)).toEqual(first.jobs.map((job) => job.applyUrl));
  });

  it('moves on to the other due pages when the first ones keep refusing', async () => {
    const list = ads(70);
    const first = await crawl(list, []);
    const refuse = () => new Response('', { status: 403 });
    const one = await crawl(list, first.jobs, { nowMs: NOW + 8 * DAY, respond: refuse, env: { JOBS_FACHKRAFT_DETAIL_REFRESH_DAYS: '7' } });
    const refused = new Set(one.details);
    const two = await crawl(list, one.jobs, { nowMs: NOW + 9 * DAY });
    expect(two.details.length).toBeGreaterThan(0);
    expect(two.details.filter((url) => refused.has(url))).toEqual([]);
    for (const job of one.jobs.filter((entry) => refused.has(entry.url))) {
      expect(job._sourceRevision).toEqual(first.jobs.find((entry) => entry.url === job.url)?._sourceRevision);
    }
    // Once a failed page is read again the mark goes away.
    let jobs = two.jobs;
    for (let day = 10; day <= 16; day += 1) jobs = (await crawl(list, jobs, { nowMs: NOW + day * DAY })).jobs;
    expect(jobs.filter((job) => '_detailFailedAt' in job)).toEqual([]);
  });

  it('keeps a published record whose re-read page has no usable detail', async () => {
    const list = ads(1);
    const first = await crawl(list, []);
    const second = await crawl(list, first.jobs, {
      nowMs: NOW + 8 * DAY,
      respond: () => new Response('<html><body>Wartung</body></html>', { status: 200 }),
    });
    expect(second.audit).toMatchObject({ refreshRequested: 1, refreshed: 0, refreshFallbacks: 1, qualityDropped: 0, published: 1 });
    expect(second.jobs[0].description).toBe(first.jobs[0].description);
    expect(second.jobs[0]._sourceRevision).toEqual(first.jobs[0]._sourceRevision);
  });

  it('never publishes a cached application link that is not a route of the source', async () => {
    const list = ads(1);
    const first = await crawl(list, []);
    const tampered = first.jobs.map((job) => ({ ...job, applyUrl: 'https://example.org/bewerbung-handwerker/?job-id=990-ABC' }));
    const second = await crawl(list, tampered, { nowMs: NOW + DAY });
    expect(second.details).toEqual([]);
    expect(second.jobs[0].applyUrl).toBe(second.jobs[0].url);
  });

  it.each([{ JOBS_FACHKRAFT_DETAIL_REFRESH_DAYS: '0' }, { CRAWLER_DETAIL_REUSE: '0' }])('reads every page with %o', async (env) => {
    const list = ads(10);
    const first = await crawl(list, []);
    const second = await crawl(list, first.jobs, { nowMs: NOW + DAY, env });
    expect(second.details).toHaveLength(10);
  });
});
