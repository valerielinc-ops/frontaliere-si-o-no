import { describe, it, expect, vi } from 'vitest';
import { clearPoliteFetchStateForTests } from '../scripts/lib/prospector/polite-fetch.mjs';
import { loadSpec, runSpecInProduction } from '../scripts/lib/prospector/spec-crawler.mjs';
import {
  POLICELAVAUX_CH_KEY,
  POLICELAVAUX_CH_COMPANY_NAME,
  isPolicelavauxChJob,
  isTrustedDomain,
} from '../scripts/lib/policelavaux-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

function response(url: string, body: string) {
  return {
    ok: true,
    status: 200,
    url,
    headers: { get: () => null },
    body: { cancel: vi.fn() },
    text: async () => body,
    clone: () => response(url, body),
  } as any;
}

describe('Police Lavaux crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(POLICELAVAUX_CH_KEY).toBe('policelavaux-ch');
    expect(POLICELAVAUX_CH_COMPANY_NAME).toBe('Police Lavaux');
  });

  it('uses browser rescue when the static listing contains no vacancy links', async () => {
    clearPoliteFetchStateForTests();
    const spec = loadSpec(POLICELAVAUX_CH_KEY);
    expect(spec).toMatchObject({ browserRescue: true, rescueOnEmptyListing: true });

    const seed = spec.seedUrls[0];
    const detailUrl = new URL(
      '/emplois/offres-demploi/police-lavaux-recrute-des-sous-officierere-superieure/',
      seed,
    ).href;
    const staticListing = '<html><head><title>Offres d’emploi</title></head><body>'
      + '<p>Attention, votre JavaScript est désactivé.</p><button>Charger plus</button></body></html>';
    const renderedListing = `<html><body><a href="${detailUrl}">`
      + 'Police Lavaux recrute deux sous-officiers ou sous-officières supérieur-e-s</a></body></html>';
    const detailDescription = 'Police Lavaux is recruiting two senior police officers for its public security '
      + 'division in Lutry. The successful candidates will protect the local population, respond to emergencies, '
      + 'conduct preventive patrols, cooperate with security partners, and complete administrative duties. '
      + 'Candidates need the Swiss federal police certificate, relevant leadership experience, clear communication, '
      + 'sound judgment, reliability, autonomy, and integrity. The role is full time and includes rotating shifts '
      + 'in a regional police service serving the Lavaux area.';
    const detail = `<html><body><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'JobPosting',
      title: 'Police Lavaux recrute deux sous-officiers ou sous-officières supérieur-e-s',
      url: detailUrl,
      description: detailDescription,
      hiringOrganization: { '@type': 'Organization', name: 'Police Lavaux' },
      jobLocation: {
        '@type': 'Place',
        address: {
          '@type': 'PostalAddress',
          streetAddress: 'Route de Lavaux 216',
          postalCode: '1095',
          addressLocality: 'Lutry',
          addressRegion: 'VD',
          addressCountry: 'CH',
        },
      },
    })}</script></body></html>`;
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/robots.txt')) return response(url, 'User-agent: *\nAllow: /');
      if (url === seed) return response(url, staticListing);
      if (url === detailUrl) return response(url, detail);
      throw new Error(`unexpected URL ${url}`);
    });
    const jinaFetchImpl = vi.fn(async (url: string) => response(url, staticListing));
    const browserFetchImpl = vi.fn(async (url: string) => (url === seed ? renderedListing : null));

    let rows;
    try {
      rows = await runSpecInProduction(spec, {
        fetchImpl,
        jinaFetchImpl,
        browserFetchImpl,
        jinaRetries: 0,
        lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
        sleepImpl: async () => {},
        jinaSleepImpl: async () => {},
      });
    } finally {
      clearPoliteFetchStateForTests();
    }

    expect(jinaFetchImpl).toHaveBeenCalledOnce();
    expect(browserFetchImpl).toHaveBeenCalledOnce();
    expect(rows).toEqual([expect.objectContaining({
      title: 'Police Lavaux recrute deux sous-officiers ou sous-officières supérieur-e-s',
      url: detailUrl,
      location: 'Lutry, VD',
      canton: 'VD',
    })]);
  });

  // ── isCompanyJob ──
  describe('isPolicelavauxChJob', () => {
    it('matches by companyKey', () => {
      expect(isPolicelavauxChJob({ companyKey: 'policelavaux-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isPolicelavauxChJob({ company: 'Police Lavaux' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isPolicelavauxChJob({ url: 'https://policelavaux.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isPolicelavauxChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isPolicelavauxChJob(null)).toBe(false);
      expect(isPolicelavauxChJob(undefined)).toBe(false);
      expect(isPolicelavauxChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://policelavaux.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.policelavaux.ch/job/456')).toBe(true);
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
      expect(slugify('Developer policelavaux-ch ch')).toBe('developer-policelavaux-ch-ch');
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
      id: 'policelavaux-ch-abc123',
      slug: 'test-position-policelavaux-ch-ch',
      slugByLocale: { fr: 'test-position-policelavaux-ch-ch' },
      company: 'Police Lavaux',
      companyKey: 'policelavaux-ch',
      title: 'Test Position',
      titleByLocale: { fr: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { fr: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://policelavaux.ch/jobs/test',
      source: 'Police Lavaux Dedicated Parser',
      sourceLang: 'fr',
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
      expect(validJob.id).toMatch(/^policelavaux-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
