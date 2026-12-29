/**
 * Search copy of the hubs whose label is not what people type, the year of the
 * apprenticeships, and the links between the ad lists and their guide pages.
 */
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SECTOR_HUB_DISPLAY,
  buildSectorHubPath,
  buildSectorHubSeo,
  loadSectorProseData,
  type SectorCountableJob,
  type SectorHubKey,
} from '../build-plugins/jobSectorLanding';
import { buildSectorLandingHtml } from '../build-plugins/jobSectorPagesPlugin';
import { apprenticeshipStartYear, sectorHubEvidence } from '../build-plugins/shared/sectorHubEvidence';
import { SECTOR_HUB_SIBLINGS } from '../build-plugins/shared/sectorHubClusters';
import { buildProfessionLandingPath, type ProfessionId } from '../build-plugins/professionLandingsData';
import { buildProfessionLandingCopy } from '../build-plugins/professionLandingsCopy';
import { renderProfessionLandingForJourneyTest } from '../build-plugins/professionLandingsPlugin';
import { buildCareerLandingPath } from '../build-plugins/careerLandingsData';
import { CAREER_LANDING_COPY } from '../build-plugins/careerLandingsCopy';
import { renderCareerPageForTest } from '../build-plugins/careerLandingsPlugin';
import { META_DESCRIPTION_MAX_CHARS } from '../build-plugins/shared/titleSuffix';
import { ROLLOVER_PATHS } from '../scripts/check-year-rollover.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const WITH_COPY = ['apprendistato', 'commercio', 'impiegati', 'stage', 'operai', 'giardinieri'] as const;
const NO_ADS = { it: 'nessuna offerta oggi', en: 'no openings today', de: 'heute keine Stellen', fr: 'aucune offre ouverte' };
const YEAR = new Date().getFullYear();
const NEXT = YEAR + 1;
const SNAPSHOT = { liveCount: 0, fresh30Count: 0, medianSalaryChf: null, medianSalary: null, featured: [], jobs: [], topEmployers: [] };

function ads(titles: readonly string[]): SectorCountableJob[] {
  return titles.map((title, index) => ({
    id: `ad-${index}`, slug: `ad-${index}`, title, company: `Esempio ${index} SA`, location: 'Lugano', canton: 'TI',
  }) as SectorCountableJob);
}

function hubHtml(sector: SectorHubKey, locale: (typeof LOCALES)[number], titles: readonly string[]): string {
  const matchingJobs = ads(titles);
  return buildSectorLandingHtml({
    sector, locale, matchingJobs, count: matchingJobs.length, year: YEAR,
    dateStamp: `${YEAR}-01-01`, sectorProseData: loadSectorProseData(resolve(__dirname, '..')),
  });
}

const titleOf = (html: string) => html.match(/<title>([^<]*)<\/title>/)![1];

describe('copy of the reworked hubs', () => {
  it('fits the search result and says the count, with no ads, one and many', () => {
    for (const sector of WITH_COPY) for (const locale of LOCALES) for (const count of [0, 1, 48, 1048]) {
      const evidence = { ...sectorHubEvidence([]), startYear: NEXT };
      const seo = buildSectorHubSeo(locale, sector, count, YEAR, evidence);
      const where = `${locale} ${sector} ${count}`;
      expect(seo.title.length, `${where}: ${seo.title}`).toBeLessThanOrEqual(60);
      expect(seo.desc.length, `${where}: ${seo.desc}`).toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
      expect(seo.h1).not.toBe(seo.title);
      expect(`${seo.title} ${seo.desc} ${seo.h1} ${seo.intro}`).not.toMatch(/undefined|NaN|ß/);
      if (count > 0) for (const text of [seo.title, seo.desc, seo.h1]) expect(text, where).toContain(`${count} `);
      else {
        expect(`${seo.title}${seo.desc}${seo.h1}`, where).not.toMatch(/(?<!\d)0 /);
        for (const text of [seo.desc, seo.h1]) expect(text, where).toContain(NO_ADS[locale]);
      }
    }
  });

  it('uses the words shop staff search for', () => {
    const { title, h1, intro } = buildSectorHubSeo('it', 'commercio', 31, YEAR);
    for (const text of [title, h1, intro]) {
      for (const word of ['commessa', 'venditrice', 'cassiera']) expect(text.toLowerCase()).toContain(word);
    }
    expect(buildSectorHubSeo('de', 'commercio', 31, YEAR).title).toContain('Verkäuferin');
    expect(buildSectorHubSeo('fr', 'commercio', 31, YEAR).title).toContain('vendeuse');
    expect(buildSectorHubSeo('en', 'commercio', 31, YEAR).title).toContain('Shop assistant');
  });

  it('has its own prose in every language', () => {
    const data = loadSectorProseData(resolve(__dirname, '..'));
    for (const sector of WITH_COPY) for (const locale of LOCALES) {
      expect(data[sector]?.[locale]?.intro, `${sector} ${locale}`).toBeTruthy();
      expect(JSON.stringify(data[sector]![locale]), `${sector} ${locale}`).not.toContain('ß');
    }
  });
});

describe('year of the apprenticeships', () => {
  it('reads the start from the ads, not the calendar', () => {
    expect(apprenticeshipStartYear(ads([
      `Apprendista cuoco AFC, dal 30 agosto ${NEXT} al 29 agosto ${NEXT + 3}`,
      `Lehrstelle Schreinerin EFZ ${NEXT}`,
      `Apprenti logisticien CFC (01.08.${NEXT}-31.07.${NEXT + 3})`,
      'Apprendista muratore AFC',
    ]), YEAR)).toBe(NEXT);
  });

  it('says nothing with too few dated ads, no majority or old ads', () => {
    expect(apprenticeshipStartYear(ads([`Apprendista ${NEXT}`, `Apprendistato ${NEXT}`, 'Apprendista']), YEAR)).toBeUndefined();
    expect(apprenticeshipStartYear(ads([`A ${NEXT}`, `B ${NEXT}`, `C ${YEAR}`, `D ${YEAR}`]), YEAR)).toBeUndefined();
    expect(apprenticeshipStartYear(ads([1, 2, 3].map((n) => `Apprendista ${n} ${YEAR - 1}`)), YEAR)).toBeUndefined();
    expect(apprenticeshipStartYear(ads([1, 2, 3].map((n) => `Apprendista ${n} rif. 120${NEXT}7`)), YEAR)).toBeUndefined();
  });

  it('puts that year in the title, or none', () => {
    const dated = [1, 2, 3].map((n) => `Apprendista ${n} AFC ${NEXT}`);
    expect(titleOf(hubHtml('apprendistato', 'it', dated))).toContain(`Apprendistato Ticino ${NEXT}`);
    expect(titleOf(hubHtml('apprendistato', 'de', dated))).toContain(`Lehrstellen Tessin ${NEXT}`);
    expect(titleOf(hubHtml('apprendistato', 'fr', dated))).toContain(`Apprentissage Tessin ${NEXT}`);
    expect(titleOf(hubHtml('apprendistato', 'en', dated))).toContain(`Apprenticeships Ticino ${NEXT}`);
    expect(titleOf(hubHtml('apprendistato', 'it', ['Apprendista cuoco AFC']))).not.toMatch(/20\d\d/);
    // The other hubs keep the calendar year.
    expect(titleOf(hubHtml('stage', 'it', dated))).toContain(`Stage Ticino ${YEAR}`);
  });

  it('is watched by the January check', () => {
    expect(ROLLOVER_PATHS).toContain(buildSectorHubPath('it', 'apprendistato'));
  });
});

describe('ad lists and guide pages', () => {
  const PAIRS: ReadonlyArray<[SectorHubKey, ProfessionId]> = [['impiegati', 'impiegato'], ['operai', 'operaio']];

  it.each(PAIRS)('%s and /lavoro-ticino-%s/ link each other, with different titles', (sector, profession) => {
    for (const locale of LOCALES) {
      const hub = hubHtml(sector, locale, ['Esempio']);
      const guide = renderProfessionLandingForJourneyTest(profession, locale, SNAPSHOT as any);
      expect(hub).toContain(`href="${buildProfessionLandingPath(locale, profession)}#profession-requirements"`);
      expect(guide).toContain(buildSectorHubPath(locale, sector));
      const guideCopy = buildProfessionLandingCopy(locale, profession, { liveCount: 1, fresh30Count: 0 } as any);
      expect(titleOf(hub)).not.toBe(guideCopy.title);
    }
  });

  it('stage and /stage-lugano/ link each other, with different titles', () => {
    for (const locale of LOCALES) {
      const hub = hubHtml('stage', locale, ['Esempio']);
      const guide = renderCareerPageForTest({
        locale, id: 'stage-lugano', dateStamp: `${YEAR}-01-01`, snapshot: SNAPSHOT as any, agencyCount: 0, concorsiCount: 0,
      });
      expect(hub).toContain(`href="${buildCareerLandingPath(locale, 'stage-lugano')}"`);
      expect(guide.html).toContain(`href="${buildSectorHubPath(locale, 'stage')}"`);
      expect(titleOf(hub)).not.toContain(CAREER_LANDING_COPY[locale]['stage-lugano'].title);
    }
  });

  it('connects every new hub to neighbours that exist', () => {
    for (const sector of ['apprendistato', 'impiegati', 'stage', 'operai', 'giardinieri'] as const) {
      const siblings = SECTOR_HUB_SIBLINGS[sector] ?? [];
      expect(siblings.length, sector).toBeGreaterThanOrEqual(3);
      expect(siblings).not.toContain(sector);
      for (const sibling of siblings) expect(SECTOR_HUB_DISPLAY.it[sibling], `${sector} → ${sibling}`).toBeTruthy();
    }
    expect(SECTOR_HUB_SIBLINGS.stage).toContain('apprendistato');
    expect(SECTOR_HUB_SIBLINGS.apprendistato).toContain('stage');
  });
});
