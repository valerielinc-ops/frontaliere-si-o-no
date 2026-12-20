import { beforeEach, describe, it, expect, vi } from 'vitest';
import {
  BUERSTEN_TECHNIK_KEY,
  BUERSTEN_TECHNIK_COMPANY_NAME,
  fetchAllBuerstenTechnikJobs,
  isBuerstenTechnikJob,
  isTrustedDomain,
} from '../scripts/lib/buersten-technik-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';
import { loadSpec } from '../scripts/lib/prospector/spec-crawler.mjs';
import { clearPoliteFetchStateForTests } from '../scripts/lib/prospector/polite-fetch.mjs';

const COMPANY_URL = 'https://www.yousty.ch/de-CH/lehrstellen/firmen/2234171-a-b-buersten-technik-ag';
const EMPLOYER_URL = 'https://www.buersten-technik.ch/';
const COMPANY_NAME = 'A+B Bürsten-Technik AG';
const SOURCE_VACANCIES = [
  {
    slug: '12473241-logistiker-in-efz-wattwil-sg-a-b-buersten-technik-ag',
    role: 'Logistiker/in EFZ',
    listingTitle: 'Logistiker/in EFZ, Wattwil',
  },
  {
    slug: '12473242-produktionsmechaniker-in-efz-wattwil-sg-a-b-buersten-technik-ag',
    role: 'Produktionsmechaniker/in EFZ',
    listingTitle: 'Produktionsmechaniker/in EFZ, Wattwil',
  },
  {
    slug: '12779894-anlagenfuehrer-in-efz-wattwil-sg-a-b-buersten-technik-ag',
    role: 'Anlagenführer/in EFZ',
    listingTitle: 'Anlagenführer/in EFZ, Wattwil',
  },
  {
    slug: '12473240-kaufmann-frau-kv-efz-dienstleistung-und-administration-da-wattwil-sg-a-b-buersten-technik-ag',
    role: 'Kaufmann/-frau (KV) EFZ Dienstleistung und Administration DA',
    listingTitle: 'Kaufmann/-frau (KV) EFZ Dienstleistung und Administration DA, Wattwil',
  },
];

const DESCRIPTION = 'Die Ausbildung bei der A+B Bürsten-Technik AG verbindet praxisnahe Erfahrungen mit fundierter Theorie. Während der dreijährigen Lehre lernst du wichtige Abläufe kennen und arbeitest mit modernen Systemen und Technologien. Gemeinsam mit erfahrenen Kolleginnen und Kollegen entwickelst du deine fachlichen Fähigkeiten und übernimmst schrittweise Verantwortung. Unser dynamisches Arbeitsumfeld fördert Teamarbeit und Eigeninitiative. Nach Abschluss deiner Ausbildung bieten sich dir langfristige Möglichkeiten. Bewirb dich jetzt und starte deine berufliche Zukunft bei uns.';
const CATEGORY_BY_ROLE: Record<string, string> = {
  'Logistiker/in EFZ': 'Logistica',
  'Produktionsmechaniker/in EFZ': 'Tecnica',
  'Anlagenführer/in EFZ': 'Produzione',
  'Kaufmann/-frau (KV) EFZ Dienstleistung und Administration DA': 'Amministrazione',
};

function detailUrl(vacancy: (typeof SOURCE_VACANCIES)[number]) {
  return `https://www.yousty.ch/de-CH/lehrstellen/profile/${vacancy.slug}`;
}

function companyListingHtml(unknownListingTitleAt = -1) {
  const rows = SOURCE_VACANCIES.map((vacancy, index) => {
    const title = unknownListingTitleAt === index ? 'Unknown vacancy, Wattwil' : vacancy.listingTitle;
    return `<li><a href="/de-CH/lehrstellen/profile/${vacancy.slug}">${title}</a></li>`;
  }).join('');
  return `<html><head><link rel="canonical" href="${COMPANY_URL}"></head><body>
    <noscript><h1>${COMPANY_NAME}</h1><h2>Offene Lehrstellen bei ${COMPANY_NAME}</h2><ul>${rows}</ul></noscript>
    <section data-seo-links><h2>Alle Lehrstellen bei ${COMPANY_NAME}</h2><ul>${rows}</ul></section>
  </body></html>`;
}

function detailHtml(vacancy: (typeof SOURCE_VACANCIES)[number], index: number, h1?: string) {
  const url = detailUrl(vacancy);
  const title = `Lehrstelle bei ${COMPANY_NAME} in Wattwil als ${vacancy.role}`;
  const identity = `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`;
  return `<html><head>
    <link rel="canonical" href="${url}">
    <meta name="description" content="Lehrbeginn 2027 bei A+B Bürsten-Technik AG">
  </head><body>
    <script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: COMPANY_NAME,
      url: EMPLOYER_URL,
    })}</script>
    <script>Yousty.ApprenticeshipProfile({
      apprenticeshipId: "${identity}",
      widgetId: "00000000-0000-4000-8000-111111111111",
      companyProfileUrl: "${COMPANY_URL}",
      displayYears: "[2027,2028,2029]"
    });</script>
    <noscript><h1>${h1 || title}</h1>
      <h2>Lehrstellenbeschreibung</h2><div><p>${DESCRIPTION}</p></div>
      <h2>Dein Arbeitsort</h2><div>Bleikenstrasse 92, 9630 Wattwil</div>
    </noscript>
  </body></html>`;
}

function runtimeFor({ mismatchH1At = -1, unknownListingTitleAt = -1 }: { mismatchH1At?: number; unknownListingTitleAt?: number } = {}) {
  const pages = new Map<string, string>([[COMPANY_URL, companyListingHtml(unknownListingTitleAt)]]);
  SOURCE_VACANCIES.forEach((vacancy, index) => {
    const title = mismatchH1At === index
      ? 'Lehrstelle bei Fremde Firma AG in Wattwil als Logistiker/in EFZ'
      : undefined;
    pages.set(detailUrl(vacancy), detailHtml(vacancy, index, title));
  });
  const fetchImpl = async (input: string | URL | Request) => {
    const url = String(input);
    if (url === 'https://www.yousty.ch/robots.txt') {
      return new Response('User-agent: *\nAllow: /', { status: 200 });
    }
    const body = pages.get(url);
    if (!body) throw new Error(`unexpected fixture URL ${url}`);
    return new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  return {
    fetchImpl,
    lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    sleepImpl: async () => {},
    retries: 0,
    disableWafProxy: true,
  };
}

describe('buersten-technik crawler parser', () => {
  beforeEach(() => clearPoliteFetchStateForTests());

  it('reconciles all company-listing URLs to source-attested detail pages and crawler output', async () => {
    const sourceLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    let jobs: Awaited<ReturnType<typeof fetchAllBuerstenTechnikJobs>>;
    try {
      jobs = await fetchAllBuerstenTechnikJobs(runtimeFor());
      const expectedSource = loadSpec(BUERSTEN_TECHNIK_KEY).seedUrls[0];
      expect(sourceLog).toHaveBeenCalledWith(`   Source: ${expectedSource}\n`);
    } finally {
      sourceLog.mockRestore();
    }

    expect(jobs).toHaveLength(4);
    expect(jobs.map((job) => job.url).sort()).toEqual(SOURCE_VACANCIES.map(detailUrl).sort());
    expect(new Set(jobs.map((job) => job.url)).size).toBe(4);
    for (const vacancy of SOURCE_VACANCIES) {
      const job = jobs.find(({ url }) => url === detailUrl(vacancy));
      expect(job).toMatchObject({
        title: `Lehrstelle bei ${COMPANY_NAME} in Wattwil als ${vacancy.role}`,
        addressLocality: 'Wattwil',
        addressRegion: 'SG',
        addressCountry: 'CH',
        postalCode: '9630',
        streetAddress: 'Bleikenstrasse 92',
      });
      expect(job?.description.split(/\s+/).length).toBeGreaterThan(50);
      expect(job?.category).toBe(CATEGORY_BY_ROLE[vacancy.role]);
      expect(job?.sector).toBe('Industria / Manifattura');
    }
  });

  it('rejects a detail H1 whose employer or role does not reconcile to its listing row', async () => {
    await expect(fetchAllBuerstenTechnikJobs(runtimeFor({ mismatchH1At: 0 })))
      .rejects.toMatchObject({
        message: expect.stringContaining('listing title, detail H1, or employer identity does not reconcile'),
        specDiscoveredCount: 4,
        specDetailDrop: { candidates: 4, gone: 0, rejected: 1 },
      });
  });

  it('rejects an unknown listing title even when its detail page is valid', async () => {
    await expect(fetchAllBuerstenTechnikJobs(runtimeFor({ unknownListingTitleAt: 0 })))
      .rejects.toMatchObject({
        message: expect.stringContaining('listing title, detail H1, or employer identity does not reconcile'),
        specDiscoveredCount: 4,
        specDetailDrop: { candidates: 4, gone: 0, rejected: 1 },
      });
  });

  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(BUERSTEN_TECHNIK_KEY).toBe('buersten-technik');
    expect(BUERSTEN_TECHNIK_COMPANY_NAME).toBe('buersten-technik');
  });

  // ── isCompanyJob ──
  describe('isBuerstenTechnikJob', () => {
    it('matches by companyKey', () => {
      expect(isBuerstenTechnikJob({ companyKey: 'buersten-technik' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isBuerstenTechnikJob({ company: 'buersten-technik' })).toBe(true);
    });

    it('matches a validated employer profile path on Yousty', () => {
      expect(isBuerstenTechnikJob({
        url: 'https://www.yousty.ch/de-CH/lehrstellen/profile/12473242-produktionsmechaniker-in-efz-wattwil-sg-a-b-buersten-technik-ag',
      })).toBe(true);
    });

    it('rejects unrelated Yousty listings', () => {
      expect(isBuerstenTechnikJob({ url: 'https://yousty.ch/jobs/123' })).toBe(false);
    });

    it('rejects unrelated jobs', () => {
      expect(isBuerstenTechnikJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isBuerstenTechnikJob(null)).toBe(false);
      expect(isBuerstenTechnikJob(undefined)).toBe(false);
      expect(isBuerstenTechnikJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://yousty.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.yousty.ch/job/456')).toBe(true);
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
      expect(slugify('Developer buersten-technik ch')).toBe('developer-buersten-technik-ch');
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
      id: 'buersten-technik-abc123',
      slug: 'test-position-buersten-technik-ch',
      slugByLocale: { de: 'test-position-buersten-technik-ch' },
      company: 'buersten-technik',
      companyKey: 'buersten-technik',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://www.yousty.ch/de-CH/lehrstellen/profile/12473242-produktionsmechaniker-in-efz-wattwil-sg-a-b-buersten-technik-ag',
      source: 'buersten-technik Dedicated Parser',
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
      expect(validJob.id).toMatch(/^buersten-technik-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
