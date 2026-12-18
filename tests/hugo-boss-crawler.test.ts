/**
 * Hugo Boss — Phenom People parser tests
 *
 * Tests parseSearchPage(), parseDetailPage(), buildDetailUrl(),
 * detectCategory(), detectExperienceLevel(), and isHugoBossTargetLocation().
 */
import fs from 'node:fs';
import { describe, it, expect, vi } from 'vitest';

import { enrichWithDetails, fetchJobs } from '../scripts/update-hugo-boss-jobs.mjs';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';

import {
  assertHugoBossNationalReadComplete,
  extractPhenomDdo,
  parseSearchPage,
  parseDetailPage,
  buildDetailUrl,
  isHugoBossTargetLocation,
  detectCategory,
  detectExperienceLevel,
  MIN_DESC_LENGTH,
} from '@/scripts/lib/hugo-boss-job-parser.mjs';
import { EMPTY_OK_CRAWLERS } from '../scripts/lib/crawler-empty-ok-registry.mjs';

// ─── Fixture: Phenom DDO embedded in a search page ──────────────────────────

const FIXTURE_SEARCH_PAGE = `
<!DOCTYPE html>
<html>
<head><title>HUGO BOSS Careers</title></head>
<body>
<script>
phApp.ddo = {
  "eagerLoadRefineSearch": {
    "data": {
      "jobs": [
        {
          "jobId": "142143",
          "reqId": "142143",
          "title": "Designer Bodywear, Nightwear & Loungewear HUGO Man",
          "city": "Coldrerio",
          "state": "Ticino",
          "cityState": "Coldrerio, Ticino",
          "cityStateCountry": "Coldrerio, Ticino, Switzerland",
          "country": "Switzerland",
          "address": "",
          "category": "Design & Brands",
          "multi_category": ["Design & Brands"],
          "postedDate": "2026-03-15",
          "description": "Join our design team in Coldrerio creating innovative HUGO Man collections.",
          "applyUrl": "/global/en/job/142143/apply",
          "jobSeqNo": "HUBOGLOBAL142143EXTERNALENGLOBAL"
        },
        {
          "jobId": "140407",
          "reqId": "140407",
          "title": "Intern Process Automation",
          "city": "Coldrerio",
          "state": "Ticino",
          "cityState": "Coldrerio, Ticino",
          "cityStateCountry": "Coldrerio, Ticino, Switzerland",
          "country": "Switzerland",
          "address": "",
          "category": "Product Development & Digital Excellence",
          "multi_category": ["Product Development & Digital Excellence"],
          "postedDate": "2026-03-10",
          "description": "Internship opportunity in process automation at our Coldrerio site.",
          "applyUrl": "/global/en/job/140407/apply",
          "jobSeqNo": "HUBOGLOBAL140407EXTERNALENGLOBAL"
        },
        {
          "jobId": "999999",
          "reqId": "999999",
          "title": "Store Manager Frankfurt",
          "city": "Frankfurt",
          "state": "Hessen",
          "cityState": "Frankfurt, Hessen",
          "cityStateCountry": "Frankfurt, Hessen, Germany",
          "country": "Germany",
          "address": "",
          "category": "Retail",
          "postedDate": "2026-03-12",
          "description": "Manage our flagship store in Frankfurt.",
          "applyUrl": "/global/en/job/999999/apply",
          "jobSeqNo": "HUBOGLOBAL999999EXTERNALENGLOBAL"
        }
      ]
    }
  }
}; phApp.experimentData = {};
</script>
</body>
</html>
`;

const FIXTURE_DETAIL_PAGE = `
<!DOCTYPE html>
<html>
<head>
  <title>Designer Bodywear - HUGO BOSS Careers</title>
</head>
<body>
<script type="application/ld+json">
{
  "@context": "https://schema.org/",
  "@type": "JobPosting",
  "title": "Designer Bodywear, Nightwear & Loungewear HUGO Man",
  "description": "<p>We are looking for a creative and passionate <strong>Designer Bodywear, Nightwear & Loungewear HUGO Man</strong> to join our team in Coldrerio, Ticino, Switzerland.</p><p><strong>Your Responsibilities:</strong></p><ul><li>Design and develop seasonal collections for HUGO Man bodywear, nightwear and loungewear.</li><li>Create mood boards, color palettes and technical flat drawings.</li><li>Collaborate closely with product development and sourcing teams.</li><li>Conduct market research and trend analysis.</li><li>Ensure design intent is maintained through the product development process.</li></ul><p><strong>Your Profile:</strong></p><ul><li>Degree in Fashion Design or related field.</li><li>3+ years experience in bodywear/nightwear design.</li><li>Proficiency in Adobe Creative Suite and CLO 3D.</li><li>Strong understanding of fabrics and construction techniques.</li><li>Fluent in English; Italian is a plus.</li></ul>",
  "datePosted": "2026-03-15",
  "jobLocation": {
    "@type": "Place",
    "address": {
      "@type": "PostalAddress",
      "addressLocality": "Coldrerio",
      "addressRegion": "Ticino",
      "addressCountry": "CH"
    }
  },
  "hiringOrganization": {
    "@type": "Organization",
    "name": "HUGO BOSS"
  }
}
</script>
<h1>Designer Bodywear, Nightwear & Loungewear HUGO Man</h1>
<script>
phApp.ddo = {
  "jobDetail": {
    "data": {
      "job": {
        "title": "Designer Bodywear, Nightwear & Loungewear HUGO Man",
        "description": "<p>We are looking for a creative and passionate Designer Bodywear.</p>",
        "city": "Coldrerio",
        "state": "Ticino"
      }
    }
  }
}; phApp.experimentData = {};
</script>
</body>
</html>
`;

function makeSearchPage(totalHits: number | null, jobs: Record<string, unknown>[]) {
  const data = {
    ...(totalHits === null ? {} : { totalHits }),
    jobs,
  };
  return `<script>phApp.ddo = ${JSON.stringify({
    eagerLoadRefineSearch: { data },
  })}; phApp.experimentData = {};</script>`;
}

function makeSwissJob(id: string, title = `Swiss job ${id}`) {
  return {
    jobId: id,
    reqId: id,
    title,
    city: 'Zürich',
    state: 'Zürich',
    cityStateCountry: 'Zürich, Zürich, Switzerland',
    country: 'Switzerland',
    jobSeqNo: `HUBOGLOBAL${id}EXTERNALENGLOBAL`,
  };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('extractPhenomDdo', () => {
  it('extracts the DDO object from HTML', () => {
    const ddo = extractPhenomDdo(FIXTURE_SEARCH_PAGE);
    expect(ddo).not.toBeNull();
    expect(ddo?.eagerLoadRefineSearch?.data?.jobs).toBeDefined();
  });

  it('returns null for HTML without DDO', () => {
    expect(extractPhenomDdo('<html><body>No DDO here</body></html>')).toBeNull();
  });

  it('returns null for empty input', () => {
    expect(extractPhenomDdo('')).toBeNull();
  });
});

describe('parseSearchPage', () => {
  it('finds all three jobs from the fixture', () => {
    const jobs = parseSearchPage(FIXTURE_SEARCH_PAGE);
    expect(jobs).toHaveLength(3);
  });

  it('extracts correct title for first job', () => {
    const jobs = parseSearchPage(FIXTURE_SEARCH_PAGE);
    expect(jobs[0].title).toBe('Designer Bodywear, Nightwear & Loungewear HUGO Man');
  });

  it('extracts correct city and state', () => {
    const jobs = parseSearchPage(FIXTURE_SEARCH_PAGE);
    expect(jobs[0].city).toBe('Coldrerio');
    expect(jobs[0].state).toBe('Ticino');
    expect(jobs[0].country).toBe('Switzerland');
  });

  it('returns empty array for empty input', () => {
    expect(parseSearchPage('')).toHaveLength(0);
  });

  it('returns empty array for HTML without DDO', () => {
    expect(parseSearchPage('<html><body>No jobs</body></html>')).toHaveLength(0);
  });
});

describe('fetchJobs national pagination', () => {
  it('advances by unique DDO identities when a page item is filtered out', async () => {
    const pages = new Map([
      ['0', makeSearchPage(4, [
        makeSwissJob('valid-1'),
        { jobId: 'dropped-1', reqId: 'dropped-1', title: 'Germany job', city: 'Frankfurt', country: 'Germany' },
      ])],
      ['2', makeSearchPage(4, [
        makeSwissJob('valid-2'),
        makeSwissJob('valid-3'),
      ])],
    ]);
    const requestedFroms: string[] = [];
    const fetchHtml = vi.fn(async (url: string | URL) => {
      const from = new URL(String(url)).searchParams.get('from') || '';
      requestedFroms.push(from);
      return pages.get(from) || makeSearchPage(4, []);
    });

    const jobs = await fetchJobs({ fetchHtml });

    expect(requestedFroms).toEqual(['0', '2']);
    expect(fetchHtml).toHaveBeenCalledTimes(2);
    expect(jobs.map((job) => job.title)).toEqual([
      'Swiss job valid-1',
      'Swiss job valid-2',
      'Swiss job valid-3',
    ]);
  });

  it('uses one provider session for every national pagination page', async () => {
    const pages = new Map([
      ['0', makeSearchPage(3, [makeSwissJob('session-1'), makeSwissJob('session-2')])],
      ['2', makeSearchPage(3, [makeSwissJob('session-3')])],
    ]);
    const cookieJars: unknown[] = [];
    const fetchHtml = vi.fn(async (url: string | URL, _timeoutMs: number, cookieJar: unknown) => {
      cookieJars.push(cookieJar);
      const from = new URL(String(url)).searchParams.get('from') || '';
      return pages.get(from) || makeSearchPage(3, []);
    });

    await fetchJobs({ fetchHtml });

    expect(fetchHtml).toHaveBeenCalledTimes(2);
    expect(cookieJars[0]).toBeInstanceOf(Map);
    expect(cookieJars[1]).toBe(cookieJars[0]);
  });

  it('rejects a page without a Phenom DDO/data envelope as an unproven termination', async () => {
    const fetchHtml = vi.fn(async () => '<html><body>vendor error</body></html>');

    await expect(fetchJobs({ fetchHtml })).rejects.toThrow(/without a proven terminal page/);
    expect(fetchHtml).toHaveBeenCalledTimes(1);
  });

  it('accepts a valid empty Phenom DDO/data envelope as a proven termination', async () => {
    const fetchHtml = vi.fn(async () => makeSearchPage(0, []));

    const jobs = await fetchJobs({ fetchHtml });

    expect(jobs).toEqual([]);
    expect(isAuthoritativeEmptySnapshot(jobs)).toBe(true);
    expect(jobs.hugoBossSnapshot).toMatchObject({
      complete: true,
      coverage: 'complete',
      discovered: 0,
      published: 0,
      targetMatches: 0,
      authoritativeEmptySnapshot: true,
    });
    expect(fetchHtml).toHaveBeenCalledTimes(1);
  });

  it('fails closed when a non-empty DDO row is silently dropped by the parser', async () => {
    const fetchHtml = vi.fn(async () => makeSearchPage(1, [{
      jobId: 'title-drift',
      reqId: 'title-drift',
      city: 'Zürich',
      country: 'Switzerland',
    }]));

    await expect(fetchJobs({ fetchHtml })).rejects.toThrow(/lost records.*field drift/i);
  });

  it('does not mark a duplicate-page zero as authoritative', async () => {
    const repeatedPage = makeSearchPage(4, [
      { ...makeSwissJob('foreign-1'), city: 'Frankfurt', state: 'Hessen', cityStateCountry: 'Frankfurt, Hessen, Germany', country: 'Germany' },
      { ...makeSwissJob('foreign-2'), city: 'Munich', state: 'Bavaria', cityStateCountry: 'Munich, Bavaria, Germany', country: 'Germany' },
    ]);
    const fetchHtml = vi.fn(async () => repeatedPage);

    const jobs = await fetchJobs({ fetchHtml });

    expect(jobs).toEqual([]);
    expect(isAuthoritativeEmptySnapshot(jobs)).toBe(false);
    expect(jobs.hugoBossSnapshot).toMatchObject({
      complete: false,
      coverage: 'max-observed',
      targetMatches: 0,
      authoritativeEmptySnapshot: false,
    });
  });

  it('uses a per-run source proof instead of the health allowlist', () => {
    const runner = fs.readFileSync(new URL('../scripts/update-hugo-boss-jobs.mjs', import.meta.url), 'utf8');
    expect(runner).toContain('markAuthoritativeEmptySnapshot');
    expect(runner).toContain('isAuthoritativeEmptySnapshot');
    const completeGate = runner.indexOf('if (snapshot.complete !== true)');
    const merge = runner.indexOf('await mergeJobs(discovered)');
    const sliceWriter = runner.indexOf('writeJobsCrawlerSlice(COMPANY_KEY, _sliceJobs);');
    const summaryGuard = runner.indexOf("registerCrawlerSummaryGuard(COMPANY_KEY, COMPANY_NAME, summaryCounts)");
    expect(completeGate).toBeGreaterThan(-1);
    expect(merge).toBeGreaterThan(completeGate);
    expect(summaryGuard).toBeGreaterThan(sliceWriter);

    expect(EMPTY_OK_CRAWLERS.has('hugo-boss')).toBe(false);
  });

  it('publishes the maximum observed snapshot when Phenom repeats a page after bounded retries', async () => {
    const repeatedPage = makeSearchPage(4, [
      makeSwissJob('repeated-1'),
      makeSwissJob('repeated-2'),
    ]);
    const fetchHtml = vi.fn(async () => repeatedPage);

    const jobs = await fetchJobs({ fetchHtml });

    expect(jobs).toHaveLength(2);
    expect(jobs.hugoBossSnapshot).toMatchObject({
      complete: false,
      coverage: 'max-observed',
      terminationReason: 'duplicate-page',
      recordsSeen: 2,
    });
    expect(fetchHtml).toHaveBeenCalledTimes(4);
  });

  it('retries a transient repeated page before failing the national read', async () => {
    const firstPage = makeSearchPage(4, [
      makeSwissJob('first-1'),
      makeSwissJob('first-2'),
    ]);
    const repeatedPage = firstPage;
    const recoveredPage = makeSearchPage(4, [
      makeSwissJob('second-1'),
      makeSwissJob('second-2'),
    ]);
    let pageTwoAttempts = 0;
    const fetchHtml = vi.fn(async (url: string | URL) => {
      const from = new URL(String(url)).searchParams.get('from') || '';
      if (from === '0') return firstPage;
      pageTwoAttempts += 1;
      return pageTwoAttempts === 1 ? repeatedPage : recoveredPage;
    });

    const jobs = await fetchJobs({ fetchHtml });

    expect(pageTwoAttempts).toBe(2);
    expect(jobs.map((job) => job.title)).toEqual([
      'Swiss job first-1',
      'Swiss job first-2',
      'Swiss job second-1',
      'Swiss job second-2',
    ]);
  });

  it('fails closed when a page has no identity used by the final deduplication map', async () => {
    const pages = new Map([
      ['0', makeSearchPage(2, [{
        ...makeSwissJob('stable-id'),
        jobSeqNo: 'HUBOGLOBAL-FIRST-SEQ',
      }])],
      ['1', makeSearchPage(2, [{
        ...makeSwissJob('', 'Same listing without a requisition ID'),
        jobSeqNo: 'HUBOGLOBAL-SECOND-SEQ',
      }])],
    ]);
    const fetchHtml = vi.fn(async (url: string | URL) => {
      const from = new URL(String(url)).searchParams.get('from') || '';
      return pages.get(from) || makeSearchPage(2, []);
    });

    await expect(fetchJobs({ fetchHtml })).rejects.toThrow(/stable record identity/);
    expect(fetchHtml).toHaveBeenCalledTimes(2);
  });

  it('does not treat a short page without totalHits as terminal', async () => {
    const pages = new Map([
      ['0', makeSearchPage(null, [makeSwissJob('short-1')])],
      ['1', makeSearchPage(null, [makeSwissJob('short-2')])],
      ['2', makeSearchPage(null, [])],
    ]);
    const fetchHtml = vi.fn(async (url: string | URL) => {
      const from = new URL(String(url)).searchParams.get('from') || '';
      return pages.get(from) || makeSearchPage(null, []);
    });

    await expect(fetchJobs({ fetchHtml })).resolves.toHaveLength(2);
    expect(fetchHtml).toHaveBeenCalledTimes(3);
  });

  it('uses a coherent canton fallback when raw.city is country-only', async () => {
    const genericCityJob = {
      ...makeSwissJob('generic-city'),
      city: 'Switzerland',
      state: 'Zürich',
      cityState: 'Switzerland, Zürich',
      cityStateCountry: 'Switzerland, Zürich, Switzerland',
      address: 'The Circle 02',
      postalCode: '8058',
    };
    const fetchHtml = vi.fn(async () => makeSearchPage(1, [genericCityJob]));

    const [job] = await fetchJobs({ fetchHtml });

    expect(job).toMatchObject({
      location: 'Zürich',
      addressLocality: 'Zürich',
      addressRegion: 'ZH',
      postalCode: '8001',
    });
    expect(job.location).not.toBe('Switzerland');
  });
});

describe('assertHugoBossNationalReadComplete', () => {
  it('rejects a later-page failure when the portal omitted totalHits', () => {
    expect(() => assertHugoBossNationalReadComplete({
      terminationProven: false,
      totalHits: null,
      recordsSeen: 100,
    })).toThrow(/without a proven terminal page/);
  });

  it('rejects a truncated read against the declared national total', () => {
    expect(() => assertHugoBossNationalReadComplete({
      terminationProven: false,
      totalHits: 782,
      recordsSeen: 573,
    })).toThrow(/573 of 782 declared records fetched/);
  });

  it('accepts a proven empty-page termination without totalHits', () => {
    expect(() => assertHugoBossNationalReadComplete({
      terminationProven: true,
      totalHits: null,
      recordsSeen: 42,
    })).not.toThrow();
  });

  it('accepts only an explicit duplicate-page maximum when requested', () => {
    expect(assertHugoBossNationalReadComplete({
      terminationProven: false,
      totalHits: 780,
      recordsSeen: 100,
      terminationReason: 'duplicate-page',
      allowMaxObserved: true,
    })).toEqual({
      complete: false,
      coverage: 'max-observed',
      terminationReason: 'duplicate-page',
    });
  });
});

describe('isHugoBossTargetLocation', () => {
  it('matches a Swiss location in Ticino', () => {
    expect(isHugoBossTargetLocation({ city: 'Coldrerio', state: 'Ticino' })).toBe(true);
  });

  it('matches country-qualified Swiss location text', () => {
    expect(isHugoBossTargetLocation({ cityStateCountry: 'Coldrerio, Ticino, Switzerland' })).toBe(true);
  });

  it('does not match Frankfurt', () => {
    expect(isHugoBossTargetLocation({ city: 'Frankfurt', state: 'Hessen' })).toBe(false);
  });

  it('matches a Swiss location outside the original single-location scope', () => {
    expect(isHugoBossTargetLocation({ city: 'Zürich', state: 'Zürich', country: 'Switzerland' })).toBe(true);
  });

  it('rejects a foreign city that shares a Swiss municipality name', () => {
    expect(isHugoBossTargetLocation({
      city: 'Bellevue',
      cityStateCountry: 'Bellevue, Washington, United States',
      country: 'United States',
    })).toBe(false);
  });

  it('does not match empty job', () => {
    expect(isHugoBossTargetLocation({})).toBe(false);
  });
});

describe('buildDetailUrl', () => {
  it('builds correct URL from job data', () => {
    const url = buildDetailUrl({ jobSeqNo: 'HUBOGLOBAL142143EXTERNALENGLOBAL', title: 'Designer Bodywear' });
    expect(url).toContain('careers.hugoboss.com');
    expect(url).toContain('HUBOGLOBAL142143EXTERNALENGLOBAL');
    expect(url).toContain('designer-bodywear');
  });

  it('returns empty string for missing data', () => {
    expect(buildDetailUrl({})).toBe('');
  });
});

describe('parseDetailPage', () => {
  it('extracts the title from JSON-LD', () => {
    const result = parseDetailPage(FIXTURE_DETAIL_PAGE);
    expect(result.title).toContain('Designer Bodywear');
  });

  it('extracts a description body', () => {
    const result = parseDetailPage(FIXTURE_DETAIL_PAGE);
    expect(result.body.length).toBeGreaterThan(0);
    expect(result.sourceBodyLength).toBeGreaterThan(MIN_DESC_LENGTH);
    expect(result.body).toContain('Design and develop seasonal collections');
  });

  it('reads a complete JobPosting from graph and type-array JSON-LD', () => {
    const completeDescription = 'The detail page contains the responsibilities and profile for this role. '.repeat(12);
    const html = `<h1>Assistant Store Manager</h1>
      <script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@graph': [{
          '@type': ['JobPosting'],
          title: 'Assistant Store Manager',
          description: completeDescription,
        }],
      })}</script>
      <script>phApp.ddo = ${JSON.stringify({
        jobDetail: { data: { job: { title: 'Assistant Store Manager', description: 'Short teaser' } } },
      })}; phApp.experimentData = {};</script>`;

    const result = parseDetailPage(html);

    expect(result.body).toContain('responsibilities and profile');
    expect(result.body).not.toBe('Short teaser');
    expect(result.sourceBodyLength).toBeGreaterThan(MIN_DESC_LENGTH);
  });

  it('returns empty for empty input', () => {
    const result = parseDetailPage('');
    expect(result.title).toBe('');
    expect(result.body).toBe('');
  });
});

describe('enrichWithDetails', () => {
  it('replaces a listing teaser with the complete structured detail body', async () => {
    const jobs = [{
      url: 'https://careers.hugoboss.com/global/en/job/HUBO/detail',
      title: 'Designer Bodywear',
      description: 'Short listing teaser',
      descriptionByLocale: { en: 'Short listing teaser' },
      sourceLang: 'en',
    }];

    const enriched = await enrichWithDetails(jobs, {
      fetchHtml: vi.fn(async () => FIXTURE_DETAIL_PAGE),
    });

    expect(enriched[0].description.length).toBeGreaterThan(MIN_DESC_LENGTH);
    expect(enriched[0].description).toContain('Design and develop seasonal collections');
    expect(enriched[0].descriptionByLocale.en).toContain('Your Responsibilities');
  });
});

describe('detectCategory', () => {
  it('detects design category', () => {
    expect(detectCategory('Designer Bodywear HUGO Man')).toBe('design');
  });

  it('detects technology for Intern Process Automation (automation keyword)', () => {
    expect(detectCategory('Intern Process Automation')).toBe('technology');
  });

  it('detects internship for Intern Marketing', () => {
    expect(detectCategory('Intern Marketing')).toBe('internship');
  });

  it('detects sales for Store Manager', () => {
    expect(detectCategory('Store Manager')).toBe('sales');
  });

  it('returns general for unknown', () => {
    expect(detectCategory('Office Coordinator')).toBe('general');
  });
});

describe('detectExperienceLevel', () => {
  it('detects ENTRY for intern', () => {
    expect(detectExperienceLevel('Intern Process Automation')).toBe('ENTRY');
  });

  it('detects SENIOR for Senior Designer', () => {
    expect(detectExperienceLevel('Senior Designer')).toBe('SENIOR');
  });

  it('detects MID for regular title', () => {
    expect(detectExperienceLevel('Designer Bodywear')).toBe('MID');
  });
});
