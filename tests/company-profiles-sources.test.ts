import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { companyProfilesBySlug, renderCompanyProfile, type CompanyProfile } from '@/build-plugins/shared/companyProfileFacts';
import { DIVISION_LABELS, LSE_WAGES } from '@/build-plugins/shared/lseWages';
import { jobSectorFamilyLabel } from '@/services/jobSectorFamily';

/**
 * The profiles feed the company pages and the background of assisted
 * applications, so a wrong founding year or head office is repeated in both.
 */
const SITE = resolve(__dirname, '../data/company-profiles.json');
const FUNCTIONS = resolve(__dirname, '../functions/src/data/companies/company-profiles.json');
const { _meta, ...profiles } = JSON.parse(readFileSync(SITE, 'utf8')) as Record<string, CompanyProfile & { sector?: string }>;
const entries = Object.entries(profiles);

describe('company profiles', () => {
  it('keeps the site and the functions copy identical', () => {
    expect(readFileSync(FUNCTIONS, 'utf8')).toBe(readFileSync(SITE, 'utf8'));
    expect(_meta).toBeDefined();
    expect(entries.length).toBeGreaterThan(5);
  });

  it.each(entries)('%s names its sources and is written in four languages', (_key, profile) => {
    expect(profile.sources?.length).toBeGreaterThan(0);
    for (const source of profile.sources ?? []) expect(source).toMatch(/^https?:\/\//);
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      expect(profile.description?.[locale]?.length ?? 0, locale).toBeGreaterThan(80);
    }
    // Typed without accents until December 2026 («Sanita», «groesste», «hopitaux»).
    expect(profile.description?.it).not.toMatch(/\be' |\b(?:sanita|piu|attivita|qualita|societa)\b/);
    expect(profile.description?.de).not.toMatch(/(?:groess|fuer|ueber|oeffentlich|taetig|gegruendet)/i);
    expect(profile.description?.fr).not.toMatch(/\b(?:hopitaux|sante|reseau|employes|siege|fondee?)\b(?<!fondé)/);
    if (profile.sectorFamily) expect(jobSectorFamilyLabel(profile.sectorFamily, 'it')).toBeTruthy();
    if (profile.nogaDivision) {
      expect(DIVISION_LABELS[profile.nogaDivision]).toBeDefined();
      expect(LSE_WAGES.regions.ticino.sectors[profile.nogaDivision]).toBeDefined();
    }
  });

  it('reaches a profile from the slug its page really has', () => {
    const bySlug = companyProfilesBySlug({ _meta, ...profiles });
    expect(bySlug['eoc-ente-ospedaliero-cantonale']).toBe(profiles.eoc);
    expect(bySlug['amag-group']).toBe(profiles.amag);
    expect(bySlug._meta).toBeUndefined();
    const slugs = entries.flatMap(([key, profile]) => [key, ...(profile.pageSlugs ?? [])]);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it('writes the head office as each language does', () => {
    const hq = (key: string, locale: 'it' | 'de' | 'fr') => (
      renderCompanyProfile(profiles[key], locale, (raw) => raw).match(/(?:Sede|Hauptsitz|Siège)[^<]*<\/strong> ([^<]+)/)?.[1]
    );
    expect([hq('coop', 'it'), hq('ubs', 'it'), hq('raiffeisen', 'fr'), hq('raiffeisen', 'de')])
      .toEqual(['Basilea', 'Zurigo', 'Saint-Gall', 'St. Gallen']);
  });

  it.each(entries)('%s gives a year or says the staff figure is round', (_key, profile) => {
    if (!profile.employees) return;
    expect(Boolean(profile.employees.year) || profile.employees.approx === true).toBe(true);
  });
});
