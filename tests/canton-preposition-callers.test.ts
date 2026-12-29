// @vitest-environment jsdom
/**
 * One form per canton, whoever writes the sentence: «dans le canton de Vaud»,
 * not «à Vaud» on one page and «en Vaud» on the next. Every builder that puts a
 * canton after a preposition is run for the 26 cantons in the four languages,
 * and the closures the build plugins keep private are checked in their source.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getCantonDisplayName, type CantonDisplayLocale } from '@/build-plugins/shared/cantonDisplay';
import * as editorial from '@/build-plugins/jobEditorialLanding';
import { cantonLocative } from '@/build-plugins/shared/cantonLocative';
import { resolveCantonSection } from '@/build-plugins/shared/cantonSection';
import { renderCantonSeoProse, buildCantonSeoProseFaqItems, type CantonSeoSlot } from '@/build-plugins/shared/cantonSeoProse';
import { renderCompanyHubAbout, renderCompanyHubFrontalierFacts } from '@/build-plugins/shared/companyHubFacts';
import { renderCompanyHubFrontalierContext } from '@/build-plugins/shared/companyHubFrontalierContext';
import { renderExpiredJobFaq } from '@/build-plugins/shared/expiredJobFaq';
import { buildJobPostingFaqPairs } from '@/build-plugins/shared/jobPostingFaq';
import { CANTON_CODES, cantonAtPhrase, cantonPlacePhrase, getCantonLabel } from '@/services/cantonList';
import { getCantonI18nParams, setLocale } from '@/services/i18n';
import { buildCantonLandingTitle, buildEmployerHubTitle } from '@/services/seo/job-board-titles';

const LOCALES: CantonDisplayLocale[] = ['it', 'en', 'de', 'fr'];
const HALF_CANTONS = ['AI', 'AR', 'BL', 'BS'];
const PAGE_CANTONS = [...CANTON_CODES.filter((c) => !HALF_CANTONS.includes(c)), 'BASILEA', 'APPENZELLO'];

/** Prepositions that can precede a place; `en` English «in <name>» is always right. */
const PREPOSITIONS: Record<CantonDisplayLocale, string[]> = {
  it: ['a', 'in', 'nel', 'nei'],
  en: [],
  de: ['in', 'im', 'in der'],
  fr: ['à', 'en', 'au', 'aux', 'dans le', 'canton'],
};

function wrongForms(text: string, name: string, locale: CantonDisplayLocale): string[] {
  const allowed = [cantonPlacePhrase(name, locale), cantonAtPhrase(name, locale)];
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return PREPOSITIONS[locale]
    .map((preposition) => `${preposition} ${name}`)
    .filter((form) => !allowed.some((ok) => ok.toLowerCase().endsWith(form.toLowerCase())))
    .filter((form) => new RegExp(
      // «Canton Ticino» is Italian; «le canton Vaud» is not French.
      `(?<![\\p{L}\\p{N}-])${form.slice(0, -name.length)}${escaped}(?![\\p{L}-])`,
      locale === 'fr' ? 'u' : 'iu',
    ).test(text));
}

const jobsFor = { jobs: [], localizedSlug: (job: { slug?: unknown }) => String(job.slug), baseUrl: 'https://example.test', sectionSlug: 'x', localePrefix: '' };

function editorialTexts(canton: string, locale: CantonDisplayLocale): string {
  const options = { ...jobsFor, locale, canton } as Parameters<typeof editorial.buildJobNursesHubLandingModel>[0];
  return JSON.stringify([
    editorial.buildJobTodayLandingModel(options),
    editorial.buildJobNursesHubLandingModel(options),
    editorial.buildJobPartTimeLandingModel(options),
    editorial.buildJobSectorRegionLandingModel({ ...options, sectorKey: 'health' } as Parameters<typeof editorial.buildJobSectorRegionLandingModel>[0]),
  ]);
}

const SLOTS: CantonSeoSlot[] = [
  'canton-hub', 'sectors-hub', 'companies-hub', 'company-landing', 'city-landing',
  'editorial-today', 'editorial-nursing', 'editorial-clinics', 'editorial-part-time', 'editorial-intent',
];

function proseTexts(cantonDisplay: string, locale: CantonDisplayLocale): string {
  return SLOTS.map((slot) => {
    const options = { locale, cantonDisplay, slot, countHint: 12 };
    return renderCantonSeoProse(options) + JSON.stringify(buildCantonSeoProseFaqItems(options));
  }).join('\n');
}

/** Entities the builders escape, so that «d&#39;Uri» is read as «d'Uri». */
const readable = (html: string): string => html.replace(/&#39;|&#x27;|&apos;/g, "'").replace(/<[^>]+>/g, ' ');

describe('one preposition per canton, across the callers', () => {
  it.each(LOCALES)('%s: a link to the board shared by two half-cantons names that board', (locale) => {
    for (const [one, other] of [['BL', 'BS'], ['AI', 'AR']]) {
      expect(resolveCantonSection(locale, one)).toBe(resolveCantonSection(locale, other));
      expect(cantonLocative(locale, one)).toBe(cantonLocative(locale, other));
    }
  });

  it.each(LOCALES)('%s: titles, landings, hub prose and FAQ agree for the 26 cantons', (locale) => {
    const failures: string[] = [];
    const check = (where: string, name: string, text: string) => {
      for (const form of wrongForms(readable(text), name, locale)) failures.push(`${where}: «${form}»`);
    };
    for (const code of CANTON_CODES) {
      const name = getCantonLabel(code, locale);
      check(`title ${code}`, name, buildCantonLandingTitle({ locale, cantonDisplay: name, count: 12, year: 2026 }));
      check(`employer ${code}`, name, buildEmployerHubTitle({ locale, companyDisplay: 'Acme', location: name, locationIsCanton: true, count: 3, year: 2026 }));
      check(`prose ${code}`, name, proseTexts(name, locale));
      check(`company context ${code}`, name, renderCompanyHubFrontalierContext({
        companyName: 'Acme', displayCanton: name, primaryLocation: 'Centro', companyContracts: [],
        jobCount: 3, locale, esc: (raw: string) => raw,
      }));
      const facts = {
        companyName: 'Acme', displayCanton: name, cantonCode: code, primaryLocation: 'Centro', locationsHtml: 'Centro',
        companyContracts: [], jobCount: 3, locale, esc: (raw: string) => raw,
      };
      check(`company facts ${code}`, name, renderCompanyHubAbout(facts) + renderCompanyHubFrontalierFacts(facts));
      check(`expired faq ${code}`, name, renderExpiredJobFaq({ locale, canton: name, lamalHref: '/' }));
      check(`faq ${code}`, name, JSON.stringify(buildJobPostingFaqPairs({
        title: 'Dev', hiringOrganization: { name: 'Acme' }, salary: { currency: 'CHF', minValue: 60000, maxValue: 80000 },
        employmentTypes: ['FULL_TIME'], jobLocation: { address: { addressLocality: 'Centro' } },
      } as never, {
        locale, jobUrl: 'https://example.test/job', cantonDisplay: name, isTicino: code === 'TI',
      })));
      setLocale(locale);
      check(`app ${code}`, name, getCantonI18nParams(code).cantonPrep);
    }
    for (const code of PAGE_CANTONS) {
      check(`landing ${code}`, getCantonDisplayName(code, locale), editorialTexts(code, locale));
      check(`locative ${code}`, getCantonDisplayName(code, locale), cantonLocative(locale, code));
    }
    setLocale('it');
    expect(failures).toEqual([]);
  });

  it('writes the French forms readers see', () => {
    expect(wrongForms('Emplois en Vaud', 'Vaud', 'fr')).toEqual(['en Vaud']);
    expect(wrongForms('le canton Vaud', 'Vaud', 'fr')).toEqual(['canton Vaud']);
    expect(wrongForms('dans le canton de Vaud', 'Vaud', 'fr')).toEqual([]);
    const headingFor = (canton: string) => editorial.buildJobNursesHubLandingModel({ ...jobsFor, locale: 'fr', canton }).heading;
    expect(headingFor('VD')).toBe('Infirmiers et santé dans le canton de Vaud');
    expect(headingFor('GE')).toBe('Infirmiers et santé dans le canton de Genève');
    expect(cantonLocative('fr', 'GR')).toBe('aux Grisons');
    expect(cantonLocative('fr', 'APPENZELLO')).toBe("dans le canton d'Appenzell");
    expect(buildEmployerHubTitle({ locale: 'it', companyDisplay: 'Acme', location: 'Ticino', locationIsCanton: true, count: 3, year: 2026 }))
      .toContain('in Ticino');
    expect(buildCantonLandingTitle({ locale: 'it', cantonDisplay: 'Ginevra', count: 0, year: 2026 })).toContain('a Ginevra');
  });

  // The build plugins assemble most of this copy inside closures.
  it('leaves no preposition glued to a canton variable in the sources', () => {
    const files = ['build-plugins', 'build-plugins/shared', 'services/seo'].flatMap((dir) =>
      fs.readdirSync(dir, { withFileTypes: true })
        // Regular files only: a sparse checkout leaves dangling links behind.
        .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
        .map((entry) => path.join(dir, entry.name)));
    const variable = String.raw`\$\{(?:esc\()?(?:[cC]anton[A-Za-z]*(?:Display|Label|Name)(?:Html)?|canton|displayCanton|cDisplay|eCanton|dc|edc)\b`;
    // French, German and Italian words that English never puts before a name.
    const glued = new RegExp(String.raw`(?<![\p{L}-])(?:à|\\u00e0|au|aux|en|im|nel|dans le|(?:dans le|du|le|tout le) canton(?: de| du)?) ` + variable, 'u');
    // «le canton Vaud» too: French takes the article phrase, whatever the variable is called.
    const bare = /(?<![\p{L}-])(?:au|du|[Ll]e) canton (?:de |du )?\$\{/u;
    const offenders = files.flatMap((file) => fs.readFileSync(file, 'utf8').split('\n')
      .map((line, index) => (!/^\s*(?:\/\/|\/?\*)/.test(line) && (glued.test(line) || bare.test(line)) ? `${file}:${index + 1}` : ''))
      .filter(Boolean));
    expect(offenders).toEqual([]);
  });
});
