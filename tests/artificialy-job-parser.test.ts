import fs from 'node:fs';
import { stampObservedCrawledAt } from '../scripts/assemble-jobs-dataset.mjs';
import {
  dropArtificialyFabricatedText,
  fetchArtificialyCareerPage,
  fetchArtificialyDetailHtml,
  fetchArtificialySourceListings,
  filterArtificialyListingsWithIndexableSourceBody,
  mergeArtificialySourceRows,
  selectArtificialySourceUpserts,
} from '../scripts/update-artificialy-jobs.mjs';
import { describe, expect, it, vi } from 'vitest';
import {
  ARTIFICIALY_JAZZHR_LISTING,
  artificialyJazzHrStableId,
  confirmArtificialyJazzHrRetirements,
  fetchArtificialyJazzHrListings,
} from '../scripts/lib/artificialy-jazzhr.mjs';
import {
  buildArtificialyLocalizedContent,
  isArtificialyCloudflareBlockedPage,
  parseArtificialyLinkedInJobPage,
  parseArtificialyCareerPage,
} from '../scripts/lib/artificialy-job-parser.mjs';

const CLOUDFLARE_CHALLENGE = fs.readFileSync(
  new URL('./fixtures/artificialy-cloudflare-challenge.html', import.meta.url),
  'utf8',
);
const SOURCE_BODY = Array.from({ length: 8 }, (_, index) =>
  `Source-backed posting section ${index + 1} describes responsibilities, collaboration, delivery expectations, and the skills required for this Artificialy role.`,
).join(' ');

describe('Artificialy career parser', () => {
  it('reproduces and classifies the Cloudflare 403 page as blocked', () => {
    expect(isArtificialyCloudflareBlockedPage(CLOUDFLARE_CHALLENGE)).toBe(true);
    expect(parseArtificialyCareerPage(CLOUDFLARE_CHALLENGE)).toEqual({
      items: [],
      blocked: true,
    });
  });

  it('classifies a short Cloudflare denial before the empty-page guard', () => {
    expect(parseArtificialyCareerPage('<title>403 | Cloudflare</title>')).toEqual({
      items: [],
      blocked: true,
    });
  });

  it('keeps a real JSON-LD career page with a source body healthy', () => {
    const html = `
      <html><head><title>Artificialy careers</title></head><body>
        <script type="application/ld+json">${JSON.stringify({
          '@type': 'JobPosting',
          title: 'AI Scientist',
          jobLocation: { address: { addressLocality: 'Lugano', addressRegion: 'TI' } },
          description: SOURCE_BODY,
          url: 'https://www.artificialy.com/careers/ai-scientist',
        })}</script>
        <p>Artificialy careers and open positions in Switzerland.</p>
      </body></html>`;

    expect(parseArtificialyCareerPage(html)).toMatchObject({
      blocked: false,
      items: [expect.objectContaining({ title: 'AI Scientist', location: 'Lugano', description: SOURCE_BODY })],
    });
  });

  it('rejects a 200 JSON-LD teaser instead of publishing it as a source body', () => {
    const html = `
      <html><head><title>Artificialy careers</title></head><body>
        <script type="application/ld+json">${JSON.stringify({
          '@type': 'JobPosting',
          title: 'AI Scientist',
          jobLocation: { address: { addressLocality: 'Lugano', addressRegion: 'TI' } },
          description: 'Build useful AI systems.',
          url: 'https://www.artificialy.com/careers/ai-scientist',
        })}</script>
      </body></html>`;

    expect(parseArtificialyCareerPage(html)).toEqual({ items: [], blocked: false });
  });

  it('falls back to a source-backed HTML card when JSON-LD has only a teaser', () => {
    const html = `
      <html><body>
        <script type="application/ld+json">${JSON.stringify({
          '@type': 'JobPosting',
          title: 'Platform Engineer',
          jobLocation: { address: { addressLocality: 'Zurich', addressRegion: 'ZH' } },
          description: 'Short listing summary only.',
          url: 'https://www.artificialy.com/careers/platform-engineer',
        })}</script>
        <article class="job-listing">
          <h2>Platform Engineer</h2>
          <span>Zurich</span>
          <p>${SOURCE_BODY}</p>
          <a href="/careers/platform-engineer">Apply</a>
        </article>
      </body></html>`;

    expect(parseArtificialyCareerPage(html)).toMatchObject({
      blocked: false,
      items: [expect.objectContaining({ title: 'Platform Engineer', location: 'Zürich', description: SOURCE_BODY })],
    });
  });

  it('does not treat unrelated Cloudflare prose as a denial page', () => {
    const html = `
      <html><head><title>Artificialy careers</title></head><body>
        <script>const helpText = 'Cloudflare documents 403 Forbidden responses';</script>
        <script type="application/ld+json">${JSON.stringify({
          '@type': 'JobPosting',
          title: 'Platform Engineer',
          jobLocation: { address: { addressLocality: 'Zurich', addressRegion: 'ZH' } },
          description: SOURCE_BODY,
          url: 'https://www.artificialy.com/careers/platform-engineer',
        })}</script>
      </body></html>`;

    expect(isArtificialyCloudflareBlockedPage(html)).toBe(false);
    expect(parseArtificialyCareerPage(html)).toMatchObject({
      blocked: false,
      items: [expect.objectContaining({ title: 'Platform Engineer', location: 'Zurich' })],
    });
  });

  it('extracts a publishable source body from the LinkedIn detail container', () => {
    const body = Array.from({ length: 6 }, () =>
      'Build reliable machine learning systems for Swiss clients across research deployment monitoring and continuous improvement.',
    ).join(' ');
    const result = parseArtificialyLinkedInJobPage(`
      <html><body>
        <span class="topcard__flavor topcard__flavor--bullet">Zurich, Switzerland</span>
        <nav>Recommended jobs and account navigation</nav>
        <div class="description__text description__text--rich">
          <section class="show-more-less-html">
            <div class="show-more-less-html__markup"><p>${body}</p><ul><li>Work with product teams.</li></ul></div>
          </section>
        </div>
      </body></html>`);

    expect(result).toMatchObject({
      blocked: false,
      location: 'Zürich',
      description: expect.stringContaining('Build reliable'),
    });
    expect(result.description.split(/\s+/).length).toBeGreaterThanOrEqual(50);
  });

  it('does not turn a LinkedIn summary below the source floor into a job body', () => {
    const result = parseArtificialyLinkedInJobPage(`
      <div class="show-more-less-html__markup"><p>Short listing summary only.</p></div>`);

    expect(result).toEqual({ description: '', location: '', blocked: false });
  });

  it('does not pass listing-only metadata into the crawler pipeline', () => {
    const shortBody = Array.from({ length: 49 }, () => 'source').join(' ');
    const indexableBody = Array.from({ length: 50 }, () => 'source').join(' ');

    expect(filterArtificialyListingsWithIndexableSourceBody([
      { title: 'Metadata only', description: '' },
      { title: 'Short summary', description: shortBody },
      { title: 'Full source body', description: indexableBody },
    ])).toEqual([
      { title: 'Full source body', description: indexableBody },
    ]);
  });
});

describe('Artificialy career discovery transport', () => {
  it('uses the reachable official company careers section before the blocked legacy routes', async () => {
    const companyHtml = `
      <html><head>
        <script type="application/ld+json">${JSON.stringify({
          '@type': 'JobPosting',
          title: 'AI Engineer',
          jobLocation: { address: { addressLocality: 'Lugano', addressRegion: 'TI' } },
          description: SOURCE_BODY,
          url: 'https://www.linkedin.com/jobs/view/4462149285/',
        })}</script>
      </head><body>Official Artificialy company careers.</body></html>`;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === 'https://www.artificialy.com/company') return companyHtml;
      throw Object.assign(new Error(`HTTP 403 from ${url}`), { status: 403 });
    });
    const result = await fetchArtificialyCareerPage(fetchImpl);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith('https://www.artificialy.com/company');
    expect(result).toMatchObject({
      discovered: 1,
      parsed: 1,
      fetchOutcome: 'ok',
      abortKind: null,
      items: [expect.objectContaining({
        title: 'AI Engineer',
        location: 'Lugano',
        applyUrl: 'https://www.linkedin.com/jobs/view/4462149285/',
        description: SOURCE_BODY,
      })],
    });
  });
});

describe('Artificialy LinkedIn detail transport', () => {
  it('uses the guest endpoint and rescues a CI rate limit through Jina', async () => {
    const detailUrl = 'https://www.linkedin.com/jobs/view/4477679281/';
    const guestUrl = 'https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/4477679281';
    const rateLimited = Object.assign(new Error('HTTP 429 from LinkedIn'), { status: 429 });
    const fetchHtmlImpl = vi.fn().mockRejectedValue(rateLimited);
    const jinaFetchImpl = vi.fn().mockResolvedValue('<html>source-backed detail</html>');

    await expect(fetchArtificialyDetailHtml(detailUrl, {
      timeoutMs: 5000,
      fetchHtmlImpl,
      jinaFetchImpl,
    })).resolves.toBe('<html>source-backed detail</html>');

    expect(fetchHtmlImpl).toHaveBeenCalledWith(guestUrl, expect.objectContaining({ timeoutMs: 5000 }));
    expect(jinaFetchImpl).toHaveBeenCalledWith(guestUrl, { timeoutMs: 5000 });
  });

  it('extracts a guest endpoint from a slugged LinkedIn URL with a trailing slash', async () => {
    const fetchHtmlImpl = vi.fn().mockResolvedValue('<html>detail</html>');
    const jinaFetchImpl = vi.fn();

    await fetchArtificialyDetailHtml(
      'https://ch.linkedin.com/jobs/view/senior-cloud-engineer-at-artificialy-4469725377/',
      { fetchHtmlImpl, jinaFetchImpl },
    );

    expect(fetchHtmlImpl).toHaveBeenCalledWith(
      'https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/4469725377',
      expect.any(Object),
    );
    expect(jinaFetchImpl).not.toHaveBeenCalled();
  });
});

// Issue 5253: the builder copied the posting text into all four slots (so
// translation never replaced them) and, without a text, wrote "Artificialy
// cerca <title> con sede a <place>. Azienda svizzera specializzata in
// intelligenza artificiale…" in all four.
describe('buildArtificialyLocalizedContent — the posting text only, in its own slot', () => {
  // The careers page answers with a Cloudflare challenge (see above), so no
  // live posting text exists: TEXT is the one of the JSON-LD fixture of this
  // file, LONG_TEXT a synthetic posting of 50+ words for the floor.
  const TEXT = 'Build reliable platform services.';
  const LONG_TEXT = Array.from({ length: 6 }, () => 'Build reliable platform services for our machine learning products in Lugano and Zurich.').join(' ');

  it('writes a text from 50 words up only in the slot of its language', () => {
    const content = buildArtificialyLocalizedContent({ title: 'Platform Engineer', location: 'Zurich', description: LONG_TEXT, sourceLang: 'en' });
    expect(content.description).toBe(LONG_TEXT);
    expect(content.descriptionByLocale).toEqual({ en: LONG_TEXT });
  });

  it('gives a text under 50 words no indexable text (thin-source path)', () => {
    const content = buildArtificialyLocalizedContent({ title: 'Platform Engineer', location: 'Zurich', description: TEXT, sourceLang: 'en' });
    expect(content.description).toBe('');
    expect(content.descriptionByLocale).toEqual({});
  });

  it('gives a posting without text no description', () => {
    const content = buildArtificialyLocalizedContent({ title: 'Platform Engineer', location: 'Zurich', description: '', sourceLang: 'en' });
    expect(content.description).toBe('');
    expect(content.descriptionByLocale).toEqual({});
  });
});

// Stored records of the former fallback: before the merge the runner drops
// the invented slots, the translations made from them and the flat
// description, so the merge cannot keep them (issue 5253).
describe('dropArtificialyFabricatedText', () => {
  const INVENTED = 'Artificialy cerca Platform Engineer con sede a Zurich. Azienda svizzera specializzata in intelligenza artificiale con sedi a Lugano e Zurigo. Candidati online su artificialy.com.';

  it('leaves no invented entry in a stored job', () => {
    const job: any = {
      sourceLang: 'it',
      description: INVENTED,
      descriptionByLocale: { it: INVENTED, en: INVENTED, de: INVENTED, fr: INVENTED },
    };
    expect(dropArtificialyFabricatedText(job)).toBe(true);
    expect(job.description).toBe('');
    expect(job.descriptionByLocale).toEqual({});
    expect(job.needsRetranslation).toBe(true);
  });

  it('leaves a stored job with the posting text alone', () => {
    const job: any = { sourceLang: 'en', description: 'Build reliable platform services.', descriptionByLocale: { en: 'Build reliable platform services.', it: 'Traduzione.' } };
    expect(dropArtificialyFabricatedText(job)).toBe(false);
    expect(job.descriptionByLocale.it).toBe('Traduzione.');
  });
});

describe('Artificialy JazzHR source', () => {
  const TENANT = ARTIFICIALY_JAZZHR_LISTING;
  const postingUrl = `${TENANT}TestOpaque1/finance-lead`;
  const board = (href = postingUrl) => `
    <title>Artificialy - Career Page</title>
    <ul class="list-group"><li class="list-group-item">
      <h3 class="list-group-item-heading"><a href="${href}">Finance Lead</a></h3>
      <ul class="list-group-item-text"><li>Lugano, Switzerland</li></ul>
    </li></ul>`;
  const detail = (body = SOURCE_BODY, canonical = postingUrl) => `
    <link rel="canonical" href="${canonical}">
    <div class="job-header"><h2>Finance Lead</h2></div>
    <script type="application/ld+json">{
      "@type":"JobPosting","jobLocation":{"address":{"addressLocality":"Lugano"}}
    }</script>
    <div id="job-description">${body}</div>`;

  it('attests a complete exact-tenant source and publishes only proven detail candidates', async () => {
    const fetchImpl = vi.fn(async (url: string) => new Response(url === TENANT ? board() : detail()));
    const result = await fetchArtificialyJazzHrListings({ fetchImpl });

    expect(result.items).toEqual([expect.objectContaining({ applyUrl: postingUrl, location: 'Lugano' })]);
    expect(result.listedPostingIds).toEqual(['TestOpaque1']);
    expect(result.fetchReceipt).toMatchObject({
      seedUrls: [TENANT], listingCompletion: 'complete', listingTerminalStatus: 200,
      httpStatuses: [{ url: TENANT, status: 200 }, { url: postingUrl, status: 200 }],
    });
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([TENANT, postingUrl]);
  });

  it.each(['foreign link', 'foreign redirect', 'short detail', 'incomplete listing'] as const)(
    'publishes no ATS rows on %s',
    async (scenario) => {
      const foreign = 'https://other-company.applytojob.com/apply/TestOpaque1/finance-lead';
      const fetchImpl = vi.fn(async (url: string) => {
        if (url !== TENANT) {
          return scenario === 'foreign redirect'
            ? new Response(null, { status: 302, headers: { location: foreign } })
            : new Response(detail('Apply today.'));
        }
        if (scenario === 'foreign link') return new Response(board(foreign));
        if (scenario === 'incomplete listing') {
          return new Response(board() + '<a rel="next" href="?page=2">Next</a>');
        }
        return new Response(board());
      });
      const result = await fetchArtificialyJazzHrListings({ fetchImpl });

      expect(result.items).toEqual([]);
      expect(result.abortKind).toBeTruthy();
      expect(result.fetchReceipt.listingCompletion).toBe(
        scenario === 'foreign redirect' || scenario === 'short detail' ? 'complete' : 'incomplete',
      );
      expect(fetchImpl.mock.calls.map(([url]) => url)).not.toContain(foreign);
    },
  );

  it('polls both sources even when the legacy listing succeeds and isolates failures', async () => {
    const legacy = { items: [{ title: 'Legacy job' }], discovered: 1, parsed: 1, fetchReceipt: { seedUrls: ['https://www.artificialy.com/company'] } };
    const ats = { items: [{ title: 'ATS job' }], discovered: 1, parsed: 1, fetchReceipt: { seedUrls: [TENANT] } };
    const fetchLegacy = vi.fn().mockResolvedValueOnce(legacy).mockRejectedValueOnce(new Error('legacy unavailable'));
    const fetchJazzHr = vi.fn().mockResolvedValue(ats);

    await expect(fetchArtificialySourceListings({ fetchLegacy, fetchJazzHr })).resolves.toMatchObject({
      items: [...legacy.items, ...ats.items], discovered: 2, parsed: 2,
      sourceFetchReceipts: { legacy: legacy.fetchReceipt, jazzHr: ats.fetchReceipt },
    });
    await expect(fetchArtificialySourceListings({ fetchLegacy, fetchJazzHr })).resolves.toMatchObject({
      items: ats.items, sourceFetchReceipts: { legacy: { fetchOutcome: 'connection_error' }, jazzHr: ats.fetchReceipt },
    });
    expect(fetchJazzHr).toHaveBeenCalledTimes(2);
  });

  it('retires only uniquely owned exact IDs absent from a complete raw listing', async () => {
    const liveCrawl = await fetchArtificialyJazzHrListings({
      fetchImpl: async (url) => new Response(url === TENANT ? board() : detail('Thin body.')),
    });
    expect(liveCrawl.items).toEqual([]);
    expect(liveCrawl.listedPostingIds).toEqual(['TestOpaque1']);

    const prior = (postingId: string) => ({
      id: artificialyJazzHrStableId(postingId), companyKey: 'artificialy',
      slug: postingId.toLowerCase(), url: `${TENANT}${postingId}/synthetic-role`,
    });
    const listed = prior('TestOpaque1');
    const gone = prior('testopaque1');
    const blocked = prior('Blocked123');
    const limited = prior('Limited123');
    const redirected = prior('Redirect123');
    const wrongCanonical = prior('WrongCanon1');
    const empty = prior('EmptyRole1');
    const ambiguous = prior('Ambiguous1');
    const legacy = { ...prior('LegacyRole1'), url: 'https://www.linkedin.com/jobs/view/4462149285/' };
    const wrongOwner = { ...prior('WrongOwner1'), companyKey: 'different-company' };
    const notStoredAtsId = { ...prior('WrongStable1'), id: 'legacy-id' };
    const existing = [listed, gone, blocked, limited, redirected, wrongCanonical, empty, ambiguous,
      { ...ambiguous, slug: 'second-claim' }, legacy, wrongOwner, notStoredAtsId];
    const responses = new Map([
      [gone.url, () => new Response('Gone', { status: 410 })],
      [blocked.url, () => new Response('Forbidden', { status: 403 })],
      [limited.url, () => new Response('Rate limited', { status: 429 })],
      [redirected.url, () => new Response(null, { status: 302, headers: { location: gone.url } })],
      [wrongCanonical.url, () => new Response(detail(), { status: 404 })],
      [empty.url, () => new Response('')],
    ]);
    const fetchImpl = vi.fn(async (url: string) => {
      const response = responses.get(url);
      if (!response) throw new Error(`Unexpected request ${url}`);
      return response();
    });

    const closed = await confirmArtificialyJazzHrRetirements(existing, liveCrawl, { fetchImpl });
    expect(closed).toEqual([{ definitive: true, job: gone, reason: 'jazzhr-exact-http-410', status: 410 }]);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([...responses.keys()]);
    expect(mergeArtificialySourceRows(existing, [], closed).mergedTarget).toEqual(existing.filter((job) => job !== gone));

    fetchImpl.mockClear();
    const incomplete = await fetchArtificialyJazzHrListings({ fetchImpl: async () => new Response('<title>Artificialy - Career Page</title>') });
    await expect(confirmArtificialyJazzHrRetirements(existing, incomplete, { fetchImpl })).resolves.toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('quarantines cross-provider title matches and preserves legacy offers on an idempotent ATS update', () => {
    const priorObservation = '2026-12-22T09:02:35.233Z';
    const legacy = {
      id: 'legacy-ai', title: 'AI Engineer', url: 'https://www.linkedin.com/jobs/view/4462149285/',
      crawledAt: priorObservation,
    };
    const cloud = { id: 'legacy-cloud', title: 'Cloud Engineer', url: 'https://www.linkedin.com/jobs/view/4462150298/' };
    const redundant = { title: 'AI Engineer', url: `${TENANT}AtsEngineer1/ai-engineer` };
    const finance = { id: artificialyJazzHrStableId('TestOpaque1'), title: 'Finance Lead', url: postingUrl };
    const selected = selectArtificialySourceUpserts([legacy, cloud], [redundant, finance]);

    expect(selected).toEqual({ items: [finance], quarantined: 1 });
    const first = mergeArtificialySourceRows([legacy, cloud], selected.items);
    const renamed = { ...finance, url: `${TENANT}TestOpaque1/finance-director` };
    const second = mergeArtificialySourceRows(first.mergedTarget, [renamed]);

    expect(first).toMatchObject({ added: 1, updated: 0 });
    expect(second).toMatchObject({ added: 0, updated: 1 });
    expect(second.mergedTarget.map(({ id, url }) => ({ id, url }))).toEqual([
      { id: finance.id, url: renamed.url }, { id: legacy.id, url: legacy.url }, { id: cloud.id, url: cloud.url },
    ]);
    const observation = new Date('2026-12-27T21:07:34.139Z');
    expect(stampObservedCrawledAt(second.mergedTarget, [renamed], observation)).toBe(1);
    expect(second.mergedTarget[0].crawledAt).toBe(observation.toISOString());
    expect(second.mergedTarget[1].crawledAt).toBe(priorObservation);
    expect(artificialyJazzHrStableId('testopaque1')).not.toBe(finance.id);
  });
});
