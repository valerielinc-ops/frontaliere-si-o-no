import { describe, it, expect } from 'vitest';
import {
  VISTORIA_CH_VISTORIA_CH_KEY,
  VISTORIA_CH_VISTORIA_CH_COMPANY_NAME,
  isVistoriaChVistoriaChJob,
  isTrustedDomain,
} from '../scripts/lib/vistoria-ch-vistoria-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Vistoria Group crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(VISTORIA_CH_VISTORIA_CH_KEY).toBe('vistoria-ch-vistoria-ch');
    expect(VISTORIA_CH_VISTORIA_CH_COMPANY_NAME).toBe('Vistoria Group');
  });

  // ── isCompanyJob ──
  describe('isVistoriaChVistoriaChJob', () => {
    it('matches by companyKey', () => {
      expect(isVistoriaChVistoriaChJob({ companyKey: 'vistoria-ch-vistoria-ch' })).toBe(true);
    });

    it('rejects another Vistoria crawler key on the shared domain', () => {
      expect(isVistoriaChVistoriaChJob({
        companyKey: 'vistoria-ch-3',
        company: 'Vistoria Group',
        url: 'https://vistoria.ch/stellen/existing.html',
      })).toBe(false);
    });

    it('matches by stable id when companyKey is absent', () => {
      expect(isVistoriaChVistoriaChJob({ id: 'vistoria-ch-vistoria-ch-legacy-job' })).toBe(true);
    });

    it('rejects an unkeyed row with the shared company and domain', () => {
      expect(isVistoriaChVistoriaChJob({
        company: 'Vistoria Group',
        url: 'https://vistoria.ch/stellen/other.html',
      })).toBe(false);
    });

    it('rejects unrelated jobs', () => {
      expect(isVistoriaChVistoriaChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isVistoriaChVistoriaChJob(null)).toBe(false);
      expect(isVistoriaChVistoriaChJob(undefined)).toBe(false);
      expect(isVistoriaChVistoriaChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://vistoria.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.vistoria.ch/job/456')).toBe(true);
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
      expect(slugify('Developer vistoria-ch-vistoria-ch ch')).toBe('developer-vistoria-ch-vistoria-ch-ch');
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
      id: 'vistoria-ch-vistoria-ch-abc123',
      slug: 'test-position-vistoria-ch-vistoria-ch-ch',
      slugByLocale: { de: 'test-position-vistoria-ch-vistoria-ch-ch' },
      company: 'Vistoria Group',
      companyKey: 'vistoria-ch-vistoria-ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://vistoria.ch/jobs/test',
      source: 'Vistoria Group Dedicated Parser',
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
      expect(validJob.id).toMatch(/^vistoria-ch-vistoria-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
