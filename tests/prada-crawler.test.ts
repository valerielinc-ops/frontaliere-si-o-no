/**
 * Tests for the Prada Group crawler parser.
 *
 * Tests parsePradaListingHtml(), parsePradaDetailHtml(),
 * slugify(), stripHtml(), inferEmploymentType()
 * using HTML fixtures matching the real SAP SuccessFactors portal.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import {
  fetchPradaDetailPage,
  fetchPradaJobUrls,
  normalizePradaJobUrl,
  resolvePradaSwissLocation,
  parsePradaListingHtml,
  parsePradaDetailHtml,
  slugify,
  stripHtml,
  inferEmploymentType,
} from '@/scripts/lib/prada-job-parser.mjs';
import { archiveRemovedJobsToSlice } from '@/scripts/lib/expired-jobs-archive.mjs';
import { sanitizeLocalityForRegion } from '@/build-plugins/shared/jobPostingSchema';
import { mutateFixture } from './helpers/mutateFixture';

// ── Fixtures matching real SuccessFactors search results ────────────────────

const LISTING_HTML_FIXTURE = `
<html>
<body>
<div id="content">
  <table class="searchResults" role="presentation">
    <tr class="data-row clickable-row" data-href="/job/Mendrisio-Mendrisio-Outlet-Client-Advisor-part-time-domenicale-%28limited-contract%29/1377980233/">
      <td class="jobTitle hidden-phone">
        <a class="jobTitle-link" href="/job/Mendrisio-Mendrisio-Outlet-Client-Advisor-part-time-domenicale-%28limited-contract%29/1377980233/">Mendrisio Outlet Client Advisor part-time domenicale (limited contract)</a>
      </td>
      <td class="colLocation hidden-phone">Mendrisio</td>
    </tr>
    <tr class="data-row clickable-row" data-href="/job/St-Moritz-St-Moritz-Client-Advisor/1379515033/">
      <td class="jobTitle hidden-phone">
        <a class="jobTitle-link" href="/job/St-Moritz-St-Moritz-Client-Advisor/1379515033/">St. Moritz Client Advisor</a>
      </td>
      <td class="colLocation hidden-phone">St. Moritz</td>
    </tr>
    <!-- Mobile duplicate rows (SuccessFactors renders both) -->
    <tr class="data-row visible-phone clickable-row" data-href="/job/Mendrisio-Mendrisio-Outlet-Client-Advisor-part-time-domenicale-%28limited-contract%29/1377980233/">
      <td class="jobTitle">
        <a class="jobTitle-link" href="/job/Mendrisio-Mendrisio-Outlet-Client-Advisor-part-time-domenicale-%28limited-contract%29/1377980233/">Mendrisio Outlet Client Advisor part-time domenicale (limited contract)</a>
      </td>
      <td class="colLocation">Mendrisio</td>
    </tr>
    <tr class="data-row visible-phone clickable-row" data-href="/job/St-Moritz-St-Moritz-Client-Advisor/1379515033/">
      <td class="jobTitle">
        <a class="jobTitle-link" href="/job/St-Moritz-St-Moritz-Client-Advisor/1379515033/">St. Moritz Client Advisor</a>
      </td>
      <td class="colLocation">St. Moritz</td>
    </tr>
  </table>
</div>
</body>
</html>
`;

const DETAIL_HTML_FIXTURE = `
<html>
<body>
<div class="jobdetail-container">
  <h1 class="jobTitle">Mendrisio Outlet Client Advisor part-time domenicale (limited contract)</h1>
  <span class="jobdetail-location">Mendrisio</span>
  <span class="jobdetail-department">Retail</span>
  <div class="jobdetail-externalDescription">
    <p>Il Gruppo Prada cerca un Client Advisor per il nostro outlet di Mendrisio.
       Il candidato ideale ha esperienza nel retail di lusso e passione per la moda.</p>
    <h3>Responsabilità</h3>
    <ul>
      <li>Accoglienza e assistenza clienti</li>
      <li>Vendita dei prodotti Prada e Miu Miu</li>
      <li>Mantenimento degli standard del brand</li>
    </ul>
    <h3>Requisiti</h3>
    <ul>
      <li>Esperienza nel retail di lusso</li>
      <li>Conoscenza fluente di italiano e inglese</li>
      <li>Disponibilità lavoro domenicale</li>
    </ul>
  </div>
</div>
</body>
</html>
`;

const EMPTY_SEARCH_HTML = `
<html>
<body>
<div id="content">
  <table class="searchResults" role="presentation">
    <tr class="no-results">
      <td>No jobs found matching your criteria.</td>
    </tr>
  </table>
</div>
</body>
</html>
`;

// ── Tests ────────────────────────────────────────────────────────

describe('Prada Group crawler — URL boundary', () => {
  it('allows only relative or same-origin HTTPS Prada job routes', () => {
    const path = '/job/Mendrisio-Client-Advisor/1377980233/';
    expect(normalizePradaJobUrl(path)).toBe(`https://jobs.1913group.com${path}`);
    expect(normalizePradaJobUrl(`https://jobs.1913group.com${path}`))
      .toBe(`https://jobs.1913group.com${path}`);
    expect(normalizePradaJobUrl(`https://attacker.example${path}`)).toBeNull();
    expect(normalizePradaJobUrl(`https://jobs.pradagroup.com${path}`))
      .toBe(`https://jobs.1913group.com${path}`);
    expect(normalizePradaJobUrl(`http://jobs.1913group.com${path}`)).toBeNull();
    expect(normalizePradaJobUrl('https://jobs.1913group.com/search/1377980233/')).toBeNull();
  });

  it('fails closed before fetch for an unsafe detail URL', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      await expect(fetchPradaDetailPage('https://attacker.example/job/Mendrisio-Client-Advisor/1377980233/'))
        .resolves.toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('retries a transient partial-snapshot failure and publishes only after both queries recover', async () => {
    vi.stubEnv('JOBS_CRAWLER_RETRY_BASE_MS', '0');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        url: 'https://jobs.1913group.com/search/?q=&locationsearch=switzerland&searchby=location',
        text: async () => LISTING_HTML_FIXTURE,
      } as Response)
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        url: 'https://jobs.1913group.com/search/?q=&locationsearch=ticino&searchby=location',
        text: async () => '',
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        url: 'https://jobs.1913group.com/search/?q=&locationsearch=ticino&searchby=location',
        text: async () => LISTING_HTML_FIXTURE,
      } as Response);
    try {
      await expect(fetchPradaJobUrls()).resolves.toHaveLength(2);
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    } finally {
      fetchSpy.mockRestore();
      warnSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('bounds persistent transient retries and propagates the failure instead of a partial snapshot', async () => {
    vi.stubEnv('JOBS_CRAWLER_RETRY_BASE_MS', '0');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        url: 'https://jobs.1913group.com/search/?q=&locationsearch=switzerland&searchby=location',
        text: async () => LISTING_HTML_FIXTURE,
      } as Response)
      .mockResolvedValue({
        ok: false,
        status: 503,
        url: 'https://jobs.1913group.com/search/?q=&locationsearch=ticino&searchby=location',
        text: async () => '',
      } as Response);
    try {
      await expect(fetchPradaJobUrls()).rejects.toThrow(/HTTP 503/);
      expect(fetchSpy).toHaveBeenCalledTimes(4); // first query + 3 bounded attempts
    } finally {
      fetchSpy.mockRestore();
      warnSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('retries a proven network error without treating it as an authoritative empty snapshot', async () => {
    vi.stubEnv('JOBS_CRAWLER_RETRY_BASE_MS', '0');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValue({
        ok: true,
        status: 200,
        url: 'https://jobs.1913group.com/search/?q=&locationsearch=switzerland&searchby=location',
        text: async () => LISTING_HTML_FIXTURE,
      } as Response);
    try {
      await expect(fetchPradaJobUrls()).resolves.toHaveLength(2);
      expect(fetchSpy).toHaveBeenCalledTimes(3); // retry + second authoritative query
    } finally {
      fetchSpy.mockRestore();
      warnSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('propagates a structural redirect without retrying it', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 302,
      url: 'https://jobs.1913group.com/search/?q=&locationsearch=switzerland&searchby=location',
      text: async () => '',
    } as Response);
    try {
      await expect(fetchPradaJobUrls()).rejects.toThrow(/structural redirect/);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
    } finally {
      fetchSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it.each([
    'https://attacker.example/search/?q=',
    'https://jobs.1913group.com/job/Mendrisio-Client-Advisor/1377980233/',
  ])('propagates an untrusted effective search URL without retrying it: %s', async (effectiveUrl) => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      url: effectiveUrl,
      text: async () => LISTING_HTML_FIXTURE,
    } as Response);
    try {
      await expect(fetchPradaJobUrls()).rejects.toThrow(/untrusted origin/);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('propagates a 200 response without the authoritative listing table', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      url: 'https://jobs.1913group.com/search/',
      text: async () => '<html><body>Access denied</body></html>',
    } as Response);
    try {
      await expect(fetchPradaJobUrls()).rejects.toThrow(/authoritative results table/);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('rejects off-domain listing links without reserving their job ID', () => {
    const html = `
      <a class="jobTitle-link" href="https://attacker.example/job/Fake/1377980233/">Fake job</a>
      <a class="jobTitle-link" href="/job/Mendrisio-Client-Advisor/1377980233/">Client Advisor</a>`;
    expect(parsePradaListingHtml(html).map((job) => job.url))
      .toEqual(['https://jobs.1913group.com/job/Mendrisio-Client-Advisor/1377980233/']);
  });
});

describe('Prada Group crawler — Swiss ownership', () => {
  it('accepts source-backed Swiss locations and canonical route fallback', () => {
    const url = 'https://jobs.1913group.com/job/Mendrisio-Client-Advisor/1377980233/';
    expect(resolvePradaSwissLocation({ location: 'Mendrisio', url })).toBe('Mendrisio');
    expect(resolvePradaSwissLocation({ location: 'Mendrisio, TI, Switzerland', url }))
      .toBe('Mendrisio');
    expect(resolvePradaSwissLocation({
      location: '',
      url,
    })).toBe('Mendrisio');
    expect(resolvePradaSwissLocation({
      location: 'Zürich, Switzerland',
      url: 'https://jobs.1913group.com/job/Zurich-Client-Advisor/1377980234/',
    })).toBe('Zürich');
    expect(resolvePradaSwissLocation({
      location: 'St. Moritz, Switzerland',
      url: 'https://jobs.1913group.com/job/St-Moritz-Client-Advisor/1377980235/',
    })).toBe('St. Moritz');
    expect(resolvePradaSwissLocation({
      location: '',
      url: 'https://jobs.1913group.com/job/Villars-sur-Ollon-Teacher/1377980236/',
    })).toBe('Villars sur Ollon');
  });

  it('fails closed for a bare homonymous locality until the route scopes its canton', () => {
    expect(resolvePradaSwissLocation({
      location: 'Buchs',
      url: 'https://jobs.1913group.com/job/Buchs-Client-Advisor/1377980237/',
    })).toBeNull();
    expect(resolvePradaSwissLocation({
      location: 'Buchs',
      url: 'https://jobs.1913group.com/job/Buchs_(SG)-Client-Advisor/1377980238/',
    })).toBe('Buchs (SG)');
  });

  it.each([
    ['Arezzo Purchasing intern', 'https://jobs.1913group.com/job/Arezzo-Purchasing-intern/1387030233/'],
    ['Nearest Major Market: Las Vegas', 'https://jobs.1913group.com/job/Las-Vegas-Client-Advisor/1387030234/'],
    ['', 'https://jobs.1913group.com/job/Milano-Digital-Content-Intern/1387030236/'],
  ])('rejects foreign or unresolved source evidence: %s', (location, url) => {
    expect(resolvePradaSwissLocation({ location, url })).toBeNull();
  });

  it('tolerates real SuccessFactors detail-page location formatting without dropping valid Swiss jobs', () => {
    const url = 'https://jobs.1913group.com/job/Mendrisio-Client-Advisor/1377980233/';
    // Postal-code-prefixed variants seen on detail pages (same convention
    // already handled for other crawlers, e.g. agroscope-job-parser.mjs).
    expect(resolvePradaSwissLocation({ location: '6850 Mendrisio', url })).toBe('Mendrisio');
    expect(resolvePradaSwissLocation({ location: 'CH-6850 Mendrisio, Ticino', url }))
      .toBe('Mendrisio');
    // Hyphen-joined variant (same bug class: a space-only strip left this
    // unstripped and still fail-closed).
    expect(resolvePradaSwissLocation({ location: '6850-Mendrisio', url })).toBe('Mendrisio');
    // Case and stray whitespace already tolerated — kept here as regression guards.
    expect(resolvePradaSwissLocation({ location: '  MENDRISIO  ', url })).toBe('Mendrisio');
  });

  it('canonicalizes accepted variants before slug and JobPosting locality consumers', () => {
    const resolved = [
      ['Mendrisio', 'https://jobs.1913group.com/job/Mendrisio-Client-Advisor/1377980233/', 'TI'],
      ['6850 Mendrisio', 'https://jobs.1913group.com/job/Mendrisio-Client-Advisor/1377980233/', 'TI'],
      ['8001 Zürich', 'https://jobs.1913group.com/job/Zurich-Client-Advisor/1377980234/', 'ZH'],
    ].map(([location, url]) => resolvePradaSwissLocation({ location, url }));

    expect(resolved).toEqual(['Mendrisio', 'Mendrisio', 'Zürich']);
    expect(slugify(`Client Advisor-prada-group-${resolved[2]}`))
      .toBe('client-advisor-prada-group-zurich');
    expect(sanitizeLocalityForRegion(String(resolved[0]), 'TI')).toBe('Mendrisio');
    expect(sanitizeLocalityForRegion(String(resolved[2]), 'ZH')).toBe('Zürich');
  });

  it('rejects a bare postal code and conflicting or foreign location evidence', () => {
    const url = 'https://jobs.1913group.com/job/Mendrisio-Client-Advisor/1377980233/';
    expect(resolvePradaSwissLocation({ location: '6850', url })).toBeNull();
    expect(resolvePradaSwissLocation({ location: '6850--', url })).toBeNull();
    expect(resolvePradaSwissLocation({ location: '6850--Mendrisio', url })).toBeNull();
    expect(resolvePradaSwissLocation({ location: '1003 Lausanne', url })).toBeNull();
    expect(resolvePradaSwissLocation({ location: '1003-Lausanne', url })).toBeNull();
    expect(resolvePradaSwissLocation({
      location: 'Arezzo',
      url: 'https://jobs.1913group.com/job/Mendrisio-Client-Advisor/1377980237/',
    })).toBeNull();
  });

  it('rejects a same-canton city conflict and prefers a route city over a canton label', () => {
    expect(resolvePradaSwissLocation({
      location: 'Zürich, Switzerland',
      url: 'https://jobs.1913group.com/job/Winterthur-Client-Advisor/1387030239/',
    })).toBeNull();
    expect(resolvePradaSwissLocation({
      location: 'Ticino, Switzerland',
      url: 'https://jobs.1913group.com/job/Mendrisio-Client-Advisor/1387030240/',
    })).toBe('Mendrisio');
  });

  it('does not let a Swiss title override an authoritative foreign location', () => {
    expect(resolvePradaSwissLocation({
      location: 'Arezzo',
      url: 'https://jobs.1913group.com/job/Arezzo-Mendrisio-Manager/1387030237/',
    })).toBeNull();
  });

  it('rejects a historical foreign route even when its stale location was Swiss', () => {
    expect(resolvePradaSwissLocation({
      location: 'Mendrisio',
      url: 'https://jobs.1913group.com/job/Paris-Client-Advisor/1387030238/',
    })).toBeNull();
  });

  it('archives a retired foreign route with its slug history intact', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'prada-expired-'));
    const prior = {
      slug: 'purchasing-intern-prada-group-arezzo',
      title: 'Purchasing intern',
      company: 'Prada Group',
      companyKey: 'prada',
      location: 'Arezzo',
      url: 'https://jobs.1913group.com/job/Arezzo-Purchasing-intern/1387030233/',
      slugByLocale: { it: 'stage-acquisti-prada-arezzo' },
      previousSlugs: ['purchasing-intern-prada-arezzo'],
      previousSlugsByLocale: { it: ['vecchio-stage-acquisti-prada-arezzo'] },
    };
    try {
      const retired = [prior].filter((job) => !resolvePradaSwissLocation(job));
      expect(archiveRemovedJobsToSlice(retired, 'prada', { dir })).toBe(1);
      const archived = JSON.parse(readFileSync(path.join(dir, 'prada.json'), 'utf8'));
      expect(archived[0]).toMatchObject({
        slug: prior.slug,
        slugByLocale: prior.slugByLocale,
        previousSlugs: prior.previousSlugs,
        previousSlugsByLocale: prior.previousSlugsByLocale,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Prada Group crawler — SuccessFactors listing parsing', () => {
  it('extracts jobs from SuccessFactors search results', () => {
    const jobs = parsePradaListingHtml(LISTING_HTML_FIXTURE);
    expect(jobs.length).toBe(2); // 2 unique jobs, duplicates removed
  });

  it('extracts correct job titles', () => {
    const jobs = parsePradaListingHtml(LISTING_HTML_FIXTURE);
    const titles = jobs.map((j) => j.title);
    expect(titles).toContain('Mendrisio Outlet Client Advisor part-time domenicale (limited contract)');
    expect(titles).toContain('St. Moritz Client Advisor');
  });

  it('builds correct URLs from SuccessFactors hrefs', () => {
    const jobs = parsePradaListingHtml(LISTING_HTML_FIXTURE);
    const mendrisioJob = jobs.find((j) => j.title.includes('Mendrisio'));
    expect(mendrisioJob!.url).toBe('https://jobs.1913group.com/job/Mendrisio-Mendrisio-Outlet-Client-Advisor-part-time-domenicale-%28limited-contract%29/1377980233/');
  });

  it('extracts job IDs from URL path', () => {
    const jobs = parsePradaListingHtml(LISTING_HTML_FIXTURE);
    expect(jobs[0].jobId).toBe('1377980233');
    expect(jobs[1].jobId).toBe('1379515033');
  });

  it('extracts location from colLocation cells', () => {
    const jobs = parsePradaListingHtml(LISTING_HTML_FIXTURE);
    const mendrisioJob = jobs.find((j) => j.title.includes('Mendrisio'));
    const stMoritzJob = jobs.find((j) => j.title.includes('St. Moritz'));
    expect(mendrisioJob!.location).toBe('Mendrisio');
    expect(stMoritzJob!.location).toBe('St. Moritz');
  });

  it('keeps the visible office of a multi-location row (nested "+N more" marker)', () => {
    const multiLocation = mutateFixture(
      LISTING_HTML_FIXTURE,
      '<td class="colLocation hidden-phone">Mendrisio</td>',
      '<td class="colLocation hidden-phone">Mendrisio <small class="nobr">+3 more&hellip;</small></td>',
    );
    const jobs = parsePradaListingHtml(multiLocation);
    const mendrisioJob = jobs.find((j) => j.title.includes('Mendrisio'));
    expect(mendrisioJob!.location).toBe('Mendrisio');
  });

  it('deduplicates desktop and mobile rows by jobId', () => {
    // The fixture has 4 rows (2 desktop + 2 mobile) but only 2 unique jobs
    const jobs = parsePradaListingHtml(LISTING_HTML_FIXTURE);
    expect(jobs.length).toBe(2);
  });

  it('returns empty array for empty input', () => {
    expect(parsePradaListingHtml('')).toHaveLength(0);
    expect(parsePradaListingHtml(null as any)).toHaveLength(0);
  });

  it('returns empty array for no-results page', () => {
    expect(parsePradaListingHtml(EMPTY_SEARCH_HTML)).toHaveLength(0);
  });

  it('infers the canton from each Swiss listing location', () => {
    const jobs = parsePradaListingHtml(LISTING_HTML_FIXTURE);
    expect(jobs.map((job) => job.canton)).toEqual(['TI', 'GR']);
  });

  it('sets id with prada- prefix', () => {
    const jobs = parsePradaListingHtml(LISTING_HTML_FIXTURE);
    expect(jobs[0].id).toBe('prada-1377980233');
  });
});

describe('Prada Group crawler — SuccessFactors detail page parsing', () => {
  it('extracts description from jobdetail-externalDescription', () => {
    const result = parsePradaDetailHtml(DETAIL_HTML_FIXTURE);
    expect(result).not.toBeNull();
    expect(result!.description).toContain('Client Advisor');
    expect(result!.description).toContain('Mendrisio');
    expect(result!.description).toContain('retail di lusso');
  });

  it('strips HTML from description', () => {
    const result = parsePradaDetailHtml(DETAIL_HTML_FIXTURE);
    expect(result!.description).not.toMatch(/<[a-z]/i);
  });

  it('extracts title from h1', () => {
    const result = parsePradaDetailHtml(DETAIL_HTML_FIXTURE);
    expect(result!.title).toContain('Mendrisio Outlet Client Advisor');
  });

  it('extracts location from jobdetail-location', () => {
    const result = parsePradaDetailHtml(DETAIL_HTML_FIXTURE);
    expect(result!.location).toBe('Mendrisio');
  });

  it('extracts department from jobdetail-department', () => {
    const result = parsePradaDetailHtml(DETAIL_HTML_FIXTURE);
    expect(result!.department).toBe('Retail');
  });

  it('returns null for empty input', () => {
    expect(parsePradaDetailHtml('')).toBeNull();
    expect(parsePradaDetailHtml(null as any)).toBeNull();
  });
});

describe('Prada Group crawler — slugify', () => {
  it('generates correct slug', () => {
    expect(slugify('Mendrisio Outlet Client Advisor')).toBe('mendrisio-outlet-client-advisor');
  });

  it('handles accented characters', () => {
    expect(slugify('Coordinatore Logística à Mendrisio')).toBe('coordinatore-logistica-a-mendrisio');
  });

  it('truncates long slugs to 180 chars', () => {
    const long = 'a'.repeat(200);
    expect(slugify(long).length).toBeLessThanOrEqual(180);
  });
});

describe('Prada Group crawler — stripHtml', () => {
  it('removes HTML tags', () => {
    expect(stripHtml('<p>Hello <b>world</b></p>')).not.toMatch(/<[a-z]/i);
  });

  it('decodes HTML entities', () => {
    expect(stripHtml('AT&amp;T')).toContain('AT&T');
  });

  it('returns empty string for empty input', () => {
    expect(stripHtml('')).toBe('');
  });
});

describe('Prada Group crawler — inferEmploymentType', () => {
  it('returns FULL_TIME for 100%', () => {
    expect(inferEmploymentType('Store Manager 100%')).toBe('FULL_TIME');
  });

  it('returns PART_TIME for 50%', () => {
    expect(inferEmploymentType('Sales Associate 50%')).toBe('PART_TIME');
  });

  it('returns PART_TIME for part-time in title', () => {
    expect(inferEmploymentType('Client Advisor part-time domenicale')).toBe('PART_TIME');
  });

  it('returns PART_TIME for tempo parziale', () => {
    expect(inferEmploymentType('Addetto vendite tempo parziale')).toBe('PART_TIME');
  });

  it('defaults to FULL_TIME', () => {
    expect(inferEmploymentType('Visual Merchandiser')).toBe('FULL_TIME');
  });
});

describe('Prada Group crawler — post-parser counter (#7707)', () => {
  const updater = readFileSync('scripts/update-prada-jobs.mjs', 'utf8');

  it('registers the summary guard with a parsed counter', () => {
    expect(updater).toContain('const sourceCounts = { discovered: null, parsed: null };');
    expect(updater).toContain('registerCrawlerSummaryGuard(COMPANY_KEY, \'Prada Group\', sourceCounts)');
  });

  it('updates parsed inside the detail loop, so a mid-loop abort keeps the signal', () => {
    const loopBody = updater.slice(
      updater.indexOf('const parsedJobs = [];'),
      updater.indexOf('const targetExisting ='),
    );
    expect(loopBody.match(/sourceCounts\.parsed = parsedJobs\.length;/g)).toHaveLength(2);
  });

  it('emits parsed on both summary slices', () => {
    expect(updater).toContain('parsed: sourceCounts.parsed,');
    expect(updater).toContain('parsed: sourceCounts.parsed, newCount:');
  });
});

// Issue 5253: without the posting body the runner wrote four paragraphs of its
// own ("Prada Group cerca <title>…", "Prada Group is looking for a <title>…",
// "Prada Group sucht…", "Prada Group recherche…"). Text: the opening of the
// live "Digital Client Service Advisor" posting (jobs.1913group.com, 2026-09-29).
describe('buildPradaDescriptionFields — the posting body only', () => {
  const updater = readFileSync('scripts/update-prada-jobs.mjs', 'utf8');
  const POSTING_BODY = 'Founded in 1913 in Italy, the Prada Group was built on a tradition of excellence and with a vision of innovation. The Group, a world leader in the luxury sector, operates in more than 45 countries with the PRADA, Miu Miu, Versace, Church’s, Car Shoe and Luna Rossa brands, and has employees of over 100 nationalities.\n\nJOB PURPOSE\n\nA member of the Client Services team supporting client contacts through calls, chat, and email, while managing omni-channel client interactions across the EMEA region.';

  it('publishes the body in the slot of its language', async () => {
    const { buildPradaDescriptionFields } = await import('../scripts/update-prada-jobs.mjs');
    const fields = buildPradaDescriptionFields(POSTING_BODY);
    expect(fields).toEqual({ description: POSTING_BODY, descriptionByLocale: { en: POSTING_BODY }, sourceLang: 'en' });
  });

  it('gives a page without the posting body no description (main() then skips the job)', async () => {
    const { buildPradaDescriptionFields } = await import('../scripts/update-prada-jobs.mjs');
    for (const shell of ['', 'Prada Group Careers', 'Apply now for this role at Prada Group.']) {
      expect(buildPradaDescriptionFields(shell)).toEqual({ description: '', descriptionByLocale: {}, sourceLang: 'en' });
    }
    expect(updater).not.toMatch(/Prada Group (?:cerca|is looking for|sucht|recherche) /);
  });
});

// Stored records of the former four invented paragraphs (issue 5253):
// dropped before the merge.
describe('dropPradaFabricatedText', () => {
  it('leaves no invented entry in a stored job', async () => {
    const { dropPradaFabricatedText } = await import('../scripts/update-prada-jobs.mjs');
    const job: any = {
      sourceLang: 'it',
      description: 'Prada Group cerca Sales Associate presso la sede di Mendrisio, Svizzera. Prada Group è una delle principali aziende del lusso al mondo.',
      descriptionByLocale: {
        it: 'Prada Group cerca Sales Associate presso la sede di Mendrisio, Svizzera. Prada Group è una delle principali aziende del lusso al mondo.',
        en: 'Prada Group is looking for a Sales Associate at their Mendrisio, Switzerland location.',
        de: 'Prada Group sucht eine/n Sales Associate am Standort Mendrisio, Schweiz.',
        fr: 'Prada Group recherche un/une Sales Associate sur le site de Mendrisio, Suisse.',
      },
    };
    expect(dropPradaFabricatedText(job)).toBe(true);
    expect(job.description).toBe('');
    expect(job.descriptionByLocale).toEqual({});
  });
});

describe('Prada careers domain migration', () => {
  it('preserves the stored identity and localized fields when the host changes', async () => {
    const { pradaJobId, pradaMatchKey, isCompanyJob } = await import('../scripts/update-prada-jobs.mjs');
    const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');
    const oldUrl = 'https://jobs.pradagroup.com/job/Geneve-PRADA-Client-Advisor-Geneva/1452264133/';
    const newUrl = 'https://jobs.1913group.com/job/Geneve-PRADA-Client-Advisor-Geneva/1452264133/';
    const old = {
      id: 'prada-06499e9a80c6', url: oldUrl, companyKey: 'prada',
      title: 'Client Advisor', sourceLang: 'en',
      titleByLocale: { en: 'Client Advisor', it: 'Consulente clienti' },
      descriptionByLocale: { en: 'English description '.repeat(4), it: 'Descrizione italiana '.repeat(4) },
      slug: 'client-advisor-geneva', slugByLocale: { en: 'client-advisor-geneva', it: 'consulente-clienti-ginevra' },
    };
    const fresh = {
      id: pradaJobId(newUrl), url: newUrl, companyKey: 'prada',
      title: 'Client Advisor', sourceLang: 'en',
      titleByLocale: { en: 'Client Advisor' },
      descriptionByLocale: { en: 'English description '.repeat(4) },
      slug: 'client-advisor-geneva', slugByLocale: { en: 'client-advisor-geneva' },
    };
    const [merged] = mergePreserveLocaleData([old], [fresh], { matchKey: pradaMatchKey });
    expect(pradaJobId(oldUrl)).toBe(old.id);
    expect(pradaJobId(newUrl)).toBe(old.id);
    expect(merged).toMatchObject({
      id: old.id, url: newUrl,
      titleByLocale: { it: old.titleByLocale.it },
      descriptionByLocale: { it: old.descriptionByLocale.it.trim() },
      slugByLocale: { it: old.slugByLocale.it },
    });
    expect(resolvePradaSwissLocation({ location: 'Geneve', url: oldUrl })).toBeTruthy();
    expect(isCompanyJob({ url: newUrl })).toBe(true);
    expect(pradaMatchKey({ url: 'https://attacker.example/job/Fake/1452264133/' })).toBe('');
  });
});
