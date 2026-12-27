import { describe, it, expect } from 'vitest';
import {
  SHIELDTEC_KEY,
  SHIELDTEC_COMPANY_NAME,
  isShieldtecJob,
  isTrustedDomain,
} from '../scripts/lib/shieldtec-job-parser.mjs';
import { loadSpec, runSpecInProduction } from '../scripts/lib/prospector/spec-crawler.mjs';
import { clearPoliteFetchStateForTests } from '../scripts/lib/prospector/polite-fetch.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('SHIELDTEC AG crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(SHIELDTEC_KEY).toBe('shieldtec');
    expect(SHIELDTEC_COMPANY_NAME).toBe('SHIELDTEC AG');
  });

  // ── isCompanyJob ──
  describe('isShieldtecJob', () => {
    it('matches by companyKey', () => {
      expect(isShieldtecJob({ companyKey: 'shieldtec' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isShieldtecJob({ company: 'SHIELDTEC AG' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isShieldtecJob({ url: 'https://shieldtec.com/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isShieldtecJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isShieldtecJob(null)).toBe(false);
      expect(isShieldtecJob(undefined)).toBe(false);
      expect(isShieldtecJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://shieldtec.com/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.shieldtec.com/job/456')).toBe(true);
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
      expect(slugify('Developer shieldtec ch')).toBe('developer-shieldtec-ch');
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
      id: 'shieldtec-abc123',
      slug: 'test-position-shieldtec-ch',
      slugByLocale: { de: 'test-position-shieldtec-ch' },
      company: 'SHIELDTEC AG',
      companyKey: 'shieldtec',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://shieldtec.com/jobs/test',
      source: 'SHIELDTEC AG Dedicated Parser',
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
      expect(validJob.id).toMatch(/^shieldtec-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});

// The live pages of 2026-12-27: workplace above the ad, slogan in the <h1>,
// «Details» as the listing link text.
describe('SHIELDTEC vacancy pages', () => {
  const origin = 'https://shieldtec.com';
  const body = 'Sie bedienen vollautomatisierte Anlagen, prüfen die gefertigten Teile und dokumentieren jeden Auftrag sorgfältig. '.repeat(5);
  const page = (title: string, header: string) => `<html><head><title>${title} - Shieldtec</title></head><body>
    <h1>Deine Stärke.<br>Dein Team.</h1><h2>Stellenbeschreibung</h2>
    <div class="elementor-shortcode">${header}</div>
    <main><p>${body}</p></main>
    <footer><p>SHIELDTEC AG<br>Schildstrasse 20<br>CH-9475 Sevelen</p></footer></body></html>`;

  async function crawl(pages: Record<string, string>) {
    clearPoliteFetchStateForTests();
    const listing = Object.keys(pages).map((slug) => `<a href="${origin}/karriere-archive/${slug}/">
      <span><svg viewBox="0 0 24 24"><path d="M8 8C14 8 14 16 8 16"></path></svg></span><span>Details</span></a>`).join('');
    return runSpecInProduction(loadSpec(SHIELDTEC_KEY), {
      fetchImpl: async (input: string | URL | Request) => {
        const { pathname } = new URL(String(input));
        if (pathname === '/robots.txt') return new Response('User-agent: *\nDisallow:');
        if (pathname === '/karriere/') return new Response(listing);
        return new Response(pages[pathname.split('/')[2]] || '', { status: 200 });
      },
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      sleepImpl: async () => {},
      hostDelayMs: 0,
      retries: 0,
      disableWafProxy: true,
      returnObservation: true,
    } as any) as Promise<any>;
  }

  it('publishes the workplace and title each page declares, and leaves the US one out', async () => {
    const { vacancies, observation } = await crawl({
      anlagenfuehrer: page('Anlagenführer (m/w/d)', 'Ab sofort | Sevelen, CH'),
      messtechniker: page('Messtechniker (m/w/d)', 'Ab sofort | Sevelen, CH'),
      coordinator: page('Logistics Coordinator (m/w/d)', 'Ab sofort | Vollzeit | Buford, USA'),
    });
    expect(vacancies.map((row: any) => [row.title, row.location, row.canton])).toEqual([
      ['Anlagenführer (m/w/d)', 'Sevelen', 'SG'],
      ['Messtechniker (m/w/d)', 'Sevelen', 'SG'],
    ]);
    expect(observation.expectedFilters.source_geography).toBe(1);
    expect(observation.dropCounts.source_backed_geography_missing).toBe(0);
    expect(vacancies.listedVacancyUrls).toEqual([
      `${origin}/karriere-archive/anlagenfuehrer/`,
      `${origin}/karriere-archive/messtechniker/`,
    ]);
  });

  it.each(['Sevelen, SG', 'Sevelen, Suisse', 'Sevelen, Svizzera', 'Sevelen, Schweiz'])(
    'reads «%s» as a Swiss workplace', async (place) => {
      const { vacancies } = await crawl({ anlagenfuehrer: page('Anlagenführer (m/w/d)', `Ab sofort | ${place}`) });
      expect(vacancies.map((row: any) => [row.location, row.canton, row.country])).toEqual([['Sevelen', 'SG', 'CH']]);
    },
  );

  // `FR` is France or Fribourg: a town outside that canton decides neither.
  it('neither places nor disowns a town that is not in the canton written', async () => {
    const { vacancies, observation } = await crawl({
      anlagenfuehrer: page('Anlagenführer (m/w/d)', 'Ab sofort | Sevelen, SG'),
      lyon: page('Logistics Coordinator (m/w/d)', 'Ab sofort | Lyon, FR'),
    });
    expect(vacancies).toHaveLength(1);
    expect(observation.expectedFilters.source_geography).toBe(0);
    expect(observation.dropCounts.source_backed_geography_missing).toBe(1);
    expect(vacancies.listedVacancyUrls).toHaveLength(2);
  });

  it('does not place a page without the workplace line on the footer address', async () => {
    const { vacancies } = await crawl({
      anlagenfuehrer: page('Anlagenführer (m/w/d)', 'Ab sofort'),
    }).catch((error) => ({ vacancies: error.specRuntimeObservation.publishableCount === 0 ? [] : null }));
    expect(vacancies).toEqual([]);
  });
});
