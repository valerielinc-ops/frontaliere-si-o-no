import { describe, it, expect } from 'vitest';
import {
  RITUALS_COSMETICS_KEY,
  RITUALS_COSMETICS_COMPANY_NAME,
  RITUALS_COSMETICS_CAREER_URL,
  buildRitualsRetiredSourceProof,
  fetchAllRitualsCosmeticsJobs,
  isRitualsCosmeticsJob,
  isTrustedDomain,
  parseRitualsDetailPage,
  parseRitualsListingPage,
  parseRitualsSitemapReqIds,
} from '../scripts/lib/rituals-cosmetics-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';
import { selectRetiredSourceProof } from '../scripts/lib/retired-source-proof.mjs';

const DETAIL_URL = 'https://careers.rituals.com/de-CH/jobs/aushilfe-verkaufsberater-m-w-d/R3605/';
const LISTING_HTML = `<main>
  <article>
    <h2>Aushilfe Verkaufsberater (m/w/d)</h2>
    <a href="${DETAIL_URL}">Aushilfe Verkaufsberater (m/w/d)</a>
    <span>Shop • Stans Einkaufscenter Länderpark • 0-41 Stunden</span>
  </article>
</main>`;
const SOURCE_BODY = 'Responsibilities and requirements of the role, described at length by the employer. '.repeat(5);
const daysAgo = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

describe('Rituals Cosmetics Switzerland crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(RITUALS_COSMETICS_KEY).toBe('rituals-cosmetics');
    expect(RITUALS_COSMETICS_COMPANY_NAME).toBe('Rituals Cosmetics Switzerland');
  });

  // ── isCompanyJob ──
  describe('isRitualsCosmeticsJob', () => {
    it('matches by companyKey', () => {
      expect(isRitualsCosmeticsJob({ companyKey: 'rituals-cosmetics' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isRitualsCosmeticsJob({ company: 'Rituals Cosmetics Switzerland' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isRitualsCosmeticsJob({ url: 'https://rituals.com/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isRitualsCosmeticsJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
      expect(isRitualsCosmeticsJob({ companyKey: 'other-company', company: 'Other', url: 'https://notrituals.com/rituals.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isRitualsCosmeticsJob(null)).toBe(false);
      expect(isRitualsCosmeticsJob(undefined)).toBe(false);
      expect(isRitualsCosmeticsJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://rituals.com/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.rituals.com/job/456')).toBe(true);
    });

    it('trusts the official Kaliber origin used by the branded careers site', () => {
      expect(isTrustedDomain('https://rituals-careers-prd.kaliber.io/de-CH/jobs/role/R1/')).toBe(true);
    });

    it('rejects other domains', () => {
      expect(isTrustedDomain('https://example.com/jobs')).toBe(false);
    });

    it('handles invalid URLs', () => {
      expect(isTrustedDomain('')).toBe(false);
      expect(isTrustedDomain('not-a-url')).toBe(false);
    });
  });

  describe('official careers source', () => {
    it('parses the current server-rendered listing card and requisition id', () => {
      expect(parseRitualsListingPage(LISTING_HTML)).toEqual([{
        title: 'Aushilfe Verkaufsberater (m/w/d)',
        url: DETAIL_URL,
        jobReqId: 'R3605',
        locationRaw: 'Stans Einkaufscenter Länderpark',
        timeType: expect.stringContaining('0-41 Stunden'),
      }]);
    });

    it('uses the vacancy body when JSON-LD is only a short summary', () => {
      const datePosted = daysAgo(2);
      const detailHtml = `<main>
        <div>Stans Einkaufscenter Länderpark</div>
        <h1>Aushilfe Verkaufsberater (m/w/d)</h1>
        <div class="job-description"><p>${SOURCE_BODY}</p></div>
        <h2>Mehr Shop-Karrieren</h2>
        <form><p>Newsletter and application chrome</p></form>
      </main>
      <script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'JobPosting',
        title: 'Aushilfe Verkaufsberater (m/w/d)',
        description: 'Apply now',
        datePosted,
        employmentType: 'PART_TIME',
        jobLocation: { address: { addressLocality: 'Stans' } },
      })}</script>`;

      const detail = parseRitualsDetailPage(detailHtml, {
        title: 'Aushilfe Verkaufsberater (m/w/d)',
        locationRaw: 'Stans Einkaufscenter Länderpark',
      });
      expect(detail).toMatchObject({
        title: 'Aushilfe Verkaufsberater (m/w/d)',
        description: expect.stringContaining('Responsibilities and requirements'),
        location: 'Stans',
        employmentType: 'PART_TIME',
        datePosted,
        postedDate: datePosted,
        postingDateSource: 'reported',
      });
      expect(detail.description).not.toContain('Newsletter');
    });

    it('selects the JSON-LD posting that matches the requested listing URL', () => {
      const matchingTitle = 'Verkaufsberaterin Basel';
      const matchingDescription = SOURCE_BODY;
      const detailHtml = `<main><h1>Fallback title</h1></main>
      <script type="application/ld+json">${JSON.stringify([
        {
          '@type': 'JobPosting',
          url: 'https://careers.rituals.com/de-CH/jobs/other/OTHER1/',
          title: 'Unrelated stale posting',
          description: 'A stale body that must not be published.',
        },
        {
          '@type': 'JobPosting',
          url: DETAIL_URL,
          title: matchingTitle,
          description: matchingDescription,
          jobLocation: { address: { addressLocality: 'Basel' } },
        },
      ])}</script>`;

      const detail = parseRitualsDetailPage(detailHtml, { url: DETAIL_URL });

      expect(detail).toMatchObject({
        title: matchingTitle,
        description: expect.stringContaining(matchingDescription.slice(0, 40)),
        location: 'Basel',
      });
    });

    it('matches a JSON-LD posting through mainEntityOfPage when url is stale', () => {
      const matchingTitle = 'Verkaufsberaterin Basel';
      const matchingDescription = SOURCE_BODY;
      const detailHtml = `<main><h1>Fallback title</h1></main>
      <script type="application/ld+json">${JSON.stringify({
        '@type': 'JobPosting',
        url: 'https://careers.rituals.com/de-CH/jobs/other/OTHER1/',
        mainEntityOfPage: DETAIL_URL,
        title: matchingTitle,
        description: matchingDescription,
        jobLocation: { address: { addressLocality: 'Basel' } },
      })}</script>`;

      const detail = parseRitualsDetailPage(detailHtml, { url: DETAIL_URL });

      expect(detail).toMatchObject({
        title: matchingTitle,
        description: expect.stringContaining(matchingDescription.slice(0, 40)),
        location: 'Basel',
      });
    });

    it('continues past an unresolvable listing location to a structured Swiss locality', () => {
      const detailHtml = `<main><h1>Aushilfe Verkaufsberater (m/w/d)</h1></main>
      <script type="application/ld+json">${JSON.stringify({
        '@type': 'JobPosting',
        description: SOURCE_BODY,
        jobLocation: { address: { addressLocality: 'Basel' } },
      })}</script>`;

      const detail = parseRitualsDetailPage(detailHtml, {
        url: DETAIL_URL,
        locationRaw: '20 hours',
      });

      expect(detail.location).toBe('Basel');
    });

    it('publishes official jobs and skips a detail without source body', async () => {
      const fetchHtml = async (url: string) => {
        if (url === RITUALS_COSMETICS_CAREER_URL) return LISTING_HTML;
        if (url === DETAIL_URL) return `<main><h1>Aushilfe Verkaufsberater (m/w/d)</h1><p>Apply now</p></main>`;
        throw new Error(`unexpected Rituals URL: ${url}`);
      };

      const jobs: any[] = await fetchAllRitualsCosmeticsJobs({ _fetchHtml: fetchHtml });

      expect(jobs).toHaveLength(0);
      expect((jobs as any).discoveredCount).toBe(1);
    });

    it('keeps the Schönbühl store in Bern instead of using the legal-seat canton', async () => {
      const detailUrl = 'https://careers.rituals.com/de-CH/jobs/aushilfe-verkaufsberater-m-w-d/R3950/';
      const listingHtml = `<main><article>
        <h2>Aushilfe Verkaufsberater (m/w/d)</h2>
        <a href="${detailUrl}">Aushilfe Verkaufsberater (m/w/d)</a>
        <span>Shop • Schoenbuehl Shoppyland • 0-41 Stunden</span>
      </article></main>`;
      const detailHtml = `<main>
        <h1>Aushilfe Verkaufsberater (m/w/d)</h1>
        <div>Schoenbuehl Shoppyland</div>
        <p>${SOURCE_BODY}</p>
      </main>`;
      const fetchHtml = async (url: string) => {
        if (url === RITUALS_COSMETICS_CAREER_URL) return listingHtml;
        if (url === detailUrl) return detailHtml;
        throw new Error(`unexpected Rituals URL: ${url}`);
      };

      const [job]: any[] = await fetchAllRitualsCosmeticsJobs({ _fetchHtml: fetchHtml });

      expect(job).toMatchObject({ canton: 'BE', jobReqId: 'R3950' });
      expect(job.location.toLowerCase()).toContain('schoenbuehl');
    });

    it('publishes the structured Basel locality when the listing value is not canton-resolvable', async () => {
      const detailUrl = 'https://careers.rituals.com/de-CH/jobs/verkaufsberater-basel/R3951/';
      const listingHtml = `<main><article>
        <h2>Verkaufsberater Basel</h2>
        <a href="${detailUrl}">Verkaufsberater Basel</a>
        <span>Shop • Unknown store • 0-41 Stunden</span>
      </article></main>`;
      const detailHtml = `<main><h1>Verkaufsberater Basel</h1><p>${SOURCE_BODY}</p></main>
      <script type="application/ld+json">${JSON.stringify({
        '@type': 'JobPosting',
        url: detailUrl,
        description: SOURCE_BODY,
        jobLocation: { address: { addressLocality: 'Basel' } },
      })}</script>`;
      const fetchHtml = async (url: string) => {
        if (url === RITUALS_COSMETICS_CAREER_URL) return listingHtml;
        if (url === detailUrl) return detailHtml;
        throw new Error(`unexpected Rituals URL: ${url}`);
      };

      const jobs: any[] = await fetchAllRitualsCosmeticsJobs({ _fetchHtml: fetchHtml });

      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({ location: 'Basel', canton: 'BS' });
    });

    it('fails closed when the next listing page cannot be fetched', async () => {
      const listingHtml = `<main>${Array.from({ length: 20 }, (_, index) => `
        <article><a href="https://careers.rituals.com/de-CH/jobs/role-${index}/R${index}/">Role ${index}</a>
        <span>Shop • Stans • 0-41 Stunden</span></article>`).join('')}</main>`;
      const fetchHtml = async (url: string) => {
        if (url === RITUALS_COSMETICS_CAREER_URL) return listingHtml;
        throw new Error(`listing page unavailable: ${url}`);
      };

      await expect(fetchAllRitualsCosmeticsJobs({ _fetchHtml: fetchHtml })).rejects.toMatchObject({
        specListingFailure: true,
        specDiscoveredCount: 20,
      });
    });

    it('continues pagination when a short parsed page reports a larger total', async () => {
      const listingHtml = `<main>
        ${Array.from({ length: 19 }, (_, index) => `
          <article><a href="https://careers.rituals.com/de-CH/jobs/role-${index}/R${index}/">Role ${index}</a>
          <span>Shop • Stans • 0-41 Stunden</span></article>`).join('')}
        <p>1-20 of 40 jobs</p>
      </main>`;
      const requested: string[] = [];
      const fetchHtml = async (url: string) => {
        requested.push(url);
        if (url === RITUALS_COSMETICS_CAREER_URL) return listingHtml;
        throw new Error(`page unavailable: ${url}`);
      };

      await expect(fetchAllRitualsCosmeticsJobs({ _fetchHtml: fetchHtml })).rejects.toMatchObject({
        specListingFailure: true,
        specDiscoveredCount: 19,
      });
      expect(requested).toContain(`${RITUALS_COSMETICS_CAREER_URL}?from=20`);
    });
  });

  // ── slugify (imported from crawler-template) ──
  describe('retired Workday rows', () => {
    const SITEMAP_URL = 'https://careers.rituals.com/api/sitemap/';
    const LIVE_URL = 'https://careers.rituals.com/de-CH/jobs/verkaufsberater-m-w-d/R3505/';
    const sitemap = (urls: string[]) => `<urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`;
    const workdayJob = (reqId: string) => ({
      companyKey: RITUALS_COSMETICS_KEY,
      jobReqId: reqId,
      url: `https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Zug/Stockiste--h-f-_${reqId}`,
    });
    const listings = [{ jobReqId: 'R3505', url: LIVE_URL }];
    const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
    const fetchWith = (gone: string[], extra: Record<string, () => string> = {}) => async (url: string) => {
      if (extra[url]) return extra[url]();
      if (url === SITEMAP_URL) return sitemap([LIVE_URL, 'https://careers.rituals.com/de-AT/jobs/x/R1/']);
      const req = /\/(R\d+)\/$/.exec(url)?.[1] || '';
      if (req === 'R3505') return '<html>ok</html>';
      if (gone.includes(req)) throw httpError(404);
      throw httpError(429);
    };

    it('reads only Swiss requisitions from the sitemap', () => {
      expect([...parseRitualsSitemapReqIds(sitemap([LIVE_URL, 'https://careers.rituals.com/de-AT/jobs/x/R1/']))]).toEqual(['R3505']);
    });

    it('proves each stored req the sitemap lacks gone only with its own 404', async () => {
      const reqs = ['R2404', 'R2392', 'R2380', 'R2368'];
      const base = fetchWith(['R2404', 'R2392', 'R2368']);
      const proof = await buildRitualsRetiredSourceProof({
        existingJobs: reqs.map(workdayJob),
        listings,
        fetchHtmlImpl: async (url: string) => (url.endsWith('/R2380/') ? '<html>live</html>' : base(url)),
        pauseMs: 0,
      });
      expect(proof.map((entry: any) => entry.job.jobReqId)).toEqual(['R2404', 'R2392', 'R2368']);
      expect(proof[0]).toMatchObject({ reason: 'official-detail-gone', definitive: true });
    });

    it('retries a throttled probe with a bounded backoff and then gives up on that req', async () => {
      const requested: string[] = [];
      let throttledOnce = false;
      const base = fetchWith(['R2404', 'R2392']);
      const proof = await buildRitualsRetiredSourceProof({
        existingJobs: [workdayJob('R2404'), workdayJob('R2380'), workdayJob('R2392')],
        listings,
        fetchHtmlImpl: async (url: string) => {
          requested.push(url);
          if (url.endsWith('/R2404/') && !throttledOnce) { throttledOnce = true; throw httpError(429); }
          return base(url);
        },
        pauseMs: 0,
      });
      // R2404 recovers on the retry, R2380 stays throttled (429 x4) and gets no proof.
      expect(proof.map((entry: any) => entry.job.jobReqId)).toEqual(['R2404', 'R2392']);
      expect(requested.filter((url) => url.endsWith('/R2380/'))).toHaveLength(4);
    });

    it('stops probing after a run of unanswered requests', async () => {
      const reqs = Array.from({ length: 12 }, (_, index) => `R${2000 + index}`);
      const requested: string[] = [];
      const base = fetchWith([]);
      const proof = await buildRitualsRetiredSourceProof({
        existingJobs: reqs.map(workdayJob),
        listings,
        fetchHtmlImpl: async (url: string) => { requested.push(url); return base(url); },
        pauseMs: 0,
      });
      expect(proof).toEqual([]);
      // sitemap + control + 5 unanswered reqs x 4 attempts
      expect(requested).toHaveLength(2 + 5 * 4);
    });

    it('withholds the proof of a req whose probe is blocked, live or unreadable', async () => {
      for (const answer of [429, 403, 503]) {
        const fetchHtml = fetchWith(['R2404'], {
          'https://careers.rituals.com/de-CH/jobs/posting/R2404/': () => { throw httpError(answer); },
        });
        expect(await buildRitualsRetiredSourceProof({
          existingJobs: [workdayJob('R2404')], listings, fetchHtmlImpl: fetchHtml, pauseMs: 0,
        })).toEqual([]);
      }
    });

    it('gives no proof when the sitemap cannot be read or omits a listed req', async () => {
      const base = { existingJobs: [workdayJob('R2404')], listings, pauseMs: 0 };
      const unreadable = async (url: string) => { if (url === SITEMAP_URL) throw httpError(503); return ''; };
      expect(await buildRitualsRetiredSourceProof({ ...base, fetchHtmlImpl: unreadable })).toEqual([]);
      const incomplete = async (url: string) => (url === SITEMAP_URL ? sitemap([]) : '');
      expect(await buildRitualsRetiredSourceProof({ ...base, fetchHtmlImpl: incomplete })).toEqual([]);
    });

    it('gives no proof when the control probe on a listed req fails', async () => {
      const fetchHtml = fetchWith(['R2404'], {
        'https://careers.rituals.com/de-CH/jobs/posting/R3505/': () => { throw httpError(404); },
      });
      expect(await buildRitualsRetiredSourceProof({
        existingJobs: [workdayJob('R2404')], listings, fetchHtmlImpl: fetchHtml, pauseMs: 0,
      })).toEqual([]);
    });

    it('gives no proof for a stored req the sitemap still lists', async () => {
      const fetchHtml = fetchWith(['R2404'], {
        'https://careers.rituals.com/api/sitemap/': () => sitemap([LIVE_URL, 'https://careers.rituals.com/de-CH/jobs/x/R2404/']),
      });
      expect(await buildRitualsRetiredSourceProof({
        existingJobs: [workdayJob('R2404')], listings, fetchHtmlImpl: fetchHtml, pauseMs: 0,
      })).toEqual([]);
    });

    it('attaches the proof to the fetch result of a complete listing', async () => {
      const detailHtml = `<main><h1>Verkaufsberater (m/w/d)</h1><div>Zug Metalli</div><p>${SOURCE_BODY}</p></main>`;
      const listingHtml = `<main><article><h2>Verkaufsberater (m/w/d)</h2>
        <a href="${LIVE_URL}">Verkaufsberater (m/w/d)</a><span>Shop • Zug Metalli • 16-25 Stunden</span></article></main>`;
      const fetchHtml = fetchWith(['R2404'], {
        [RITUALS_COSMETICS_CAREER_URL]: () => listingHtml,
        [LIVE_URL]: () => detailHtml,
      });
      const jobs: any = await fetchAllRitualsCosmeticsJobs({
        existingJobs: [workdayJob('R2404')], _fetchHtml: fetchHtml, _retiredProofPauseMs: 0,
      });
      expect(jobs).toHaveLength(1);
      expect(jobs.retiredSourceProof).toHaveLength(1);
      expect(Object.keys(jobs)).toEqual(['0']);
    });

    it('lets the pipeline admit only proof for jobs it is removing', () => {
      const removed = [workdayJob('R2404'), workdayJob('R2392')];
      const entry = (job: any, over = {}) => ({ job, reason: 'official-detail-gone', definitive: true, ...over });
      const partial = selectRetiredSourceProof(removed, [
        entry(removed[0]),
        entry({ url: 'https://example.test/kept' }),
        entry(removed[1], { definitive: false }),
      ]);
      expect(partial.proof.map((e: any) => e.job.url)).toEqual([removed[0].url]);
      expect(partial.coversAll).toBe(false);
      expect(selectRetiredSourceProof(removed, [entry(removed[0]), entry(removed[1])]).coversAll).toBe(true);
      expect(selectRetiredSourceProof(removed, [entry(removed[0], { reason: '' })]).proof).toEqual([]);
      expect(selectRetiredSourceProof([], [entry(removed[0])]).proof).toEqual([]);
    });
  });

  describe('slugify', () => {
    it('converts title to URL-safe slug', () => {
      const slug = slugify('Software Engineer (m/f/d)');
      expect(slug).toBe('software-engineer-m-f-d');
    });

    it('strips diacritics', () => {
      expect(slugify('Ingénieur qualité')).toBe('ingenieur-qualite');
    });

    it('builds slug with company suffix inline', () => {
      expect(slugify('Developer rituals-cosmetics ch')).toBe('developer-rituals-cosmetics-ch');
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
      id: 'rituals-cosmetics-abc123',
      slug: 'test-position-rituals-cosmetics-ch',
      slugByLocale: { de: 'test-position-rituals-cosmetics-ch' },
      company: 'Rituals Cosmetics Switzerland',
      companyKey: 'rituals-cosmetics',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://rituals.com/jobs/test',
      source: 'Rituals Cosmetics Switzerland Dedicated Parser',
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
      expect(validJob.id).toMatch(/^rituals-cosmetics-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});

describe('Rituals official Swiss zero', () => {
  it.each([
    { label: 'complete exact zero', country: 'CH', timedOut: false, failed: 0, relation: 'eq', expected: true },
    { label: 'foreign scope', country: 'DE', timedOut: false, failed: 0, relation: 'eq', expected: false },
    { label: 'timed out search', country: 'CH', timedOut: true, failed: 0, relation: 'eq', expected: false },
    { label: 'failed shard', country: 'CH', timedOut: false, failed: 1, relation: 'eq', expected: false },
    { label: 'inexact total', country: 'CH', timedOut: false, failed: 0, relation: 'gte', expected: false },
  ])('$label', async ({ country, timedOut, failed, relation, expected }) => {
    const props = {
      country,
      clientContext: { location: { pathname: '/de-CH/jobs/' } },
      initialJobsAndFilters: {
        initialJobs: {
          timed_out: timedOut,
          _shards: { total: 1, successful: 1 - failed, failed },
          hits: { total: { value: 0, relation }, hits: [] },
        },
      },
    };
    const html = `<main><kaliber-component-container></kaliber-component-container><!--start--><!--${JSON.stringify({ props })}--></main>`;
    const jobs = await fetchAllRitualsCosmeticsJobs({
      _fetchHtml: async (url: string) => url === RITUALS_COSMETICS_CAREER_URL ? html : '<main></main>',
    });
    expect(Reflect.get(jobs, 'authoritativeEmptyState') === 'authoritative-source-zero').toBe(expected);
  });
});
