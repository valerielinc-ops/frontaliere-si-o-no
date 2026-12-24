import { describe, expect, it } from 'vitest';

import { cantonLocative } from '@/build-plugins/shared/cantonLocative';
import { AGGREGATE_KEY, ALL_CANTON_CODES, resolveCantonSection, resolveJobCanton } from '@/build-plugins/shared/cantonSection';
import { CANTON_DISPLAY } from '@/build-plugins/shared/cantonDisplay';
import { renderJobExploreLinks, resolveJobCityHub } from '@/build-plugins/shared/jobExploreLinks';
import { resolveJobLinkCanton } from '@/build-plugins/shared/jobLinkCanton';
import { SECTOR_HUB_SLUG } from '@/build-plugins/shared/jobSectorPaths';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);

describe('hub links of a job page', () => {
  it('sends a physiotherapist in Dietikon to the Zurich sector page', () => {
    const html = renderJobExploreLinks({ locale: 'it', linkCanton: 'ZH', sector: 'fisioterapisti' });
    expect(hrefs(html)).toEqual(['/cerca-lavoro-zurigo/fisioterapisti/']);
    expect(html).toContain('nel Canton Zurigo');
  });

  it('never leaves the job canton, in any locale', () => {
    for (const canton of ALL_CANTON_CODES) {
      for (const locale of LOCALES) {
        const prefix = locale === 'it' ? '' : `/${locale}`;
        const own = `${prefix}/${resolveCantonSection(locale, canton)}/${SECTOR_HUB_SLUG[locale].infermieri}/`;
        const [first, ...others] = hrefs(renderJobExploreLinks({ locale, linkCanton: canton, sector: 'infermieri' }));
        expect(first).toBe(own);
        // Ticino alone also promotes the same trade in three large markets.
        expect(others).toHaveLength(canton === 'TI' ? 3 : 0);
      }
    }
  });

  it('adds no pill row without a city or a sector', () => {
    expect(renderJobExploreLinks({ locale: 'de', linkCanton: 'ZH' })).toBe('');
  });
});

describe('the town link of a job page', () => {
  const link = (canton: string, location: string) => LOCALES.map((locale) =>
    renderJobExploreLinks({ locale, linkCanton: canton, city: resolveJobCityHub(canton, { location }) }));

  it('goes to the hub of the job town, in every canton, and says what it is', () => {
    const pages = link('ZH', 'Winterthur');
    expect(pages.map((html) => hrefs(html)[0])).toEqual([
      '/cerca-lavoro-zurigo/winterthur/', '/en/find-jobs-zurich/winterthur/',
      `/de/${resolveCantonSection('de', 'ZH')}/winterthur/`, `/fr/${resolveCantonSection('fr', 'ZH')}/winterthur/`,
    ]);
    expect(pages[0]).toContain('Offerte di lavoro a Winterthur');
    expect(pages[3]).toContain('Offres d’emploi à Winterthour');
    expect(link('TI', 'Lugano')[0]).toContain('href="/cerca-lavoro-ticino/lugano/"');
    expect(link('GE', 'Genève')[0]).toContain('Offerte di lavoro a Ginevra');
  });

  it.each([['ZH', 'Remote'], [AGGREGATE_KEY, 'Zürich'], ['LU', 'Emmenbrücke']])(
    'adds no link when the hub is not known: %s, %s', (canton, location) => {
      expect(resolveJobCityHub(canton, { location })).toBeUndefined();
    });

  it.each([['ZH', 'Lugano'], ['ZH', 'Sede di Lugano'], [AGGREGATE_KEY, 'Remote, Lugano'], ['VD', 'Chiasso']])(
    'adds no link to a town of another canton: %s, %s', (canton, location) => {
      expect(resolveJobCityHub(canton, { location, addressLocality: 'Lugano' })).toBeUndefined();
    });

  it('finds the main Ticino towns anywhere in the location of a Ticino job', () => {
    expect(resolveJobCityHub('TI', { location: 'Sede di Lugano' })).toEqual({ canton: 'TI', slug: 'lugano', display: 'Lugano' });
  });

  it.each([
    ['BE', 'Biel', 'biel-bienne'], ['BE', 'Bienne', 'biel-bienne'], ['BE', 'Biel (BE)', 'biel-bienne'], ['BE', 'Biel/Bienne', 'biel-bienne'],
    ['GR', 'Ilanz', 'ilanz-glion'], ['GR', 'Disentis', 'disentis-muster'], ['GR', 'Ems', 'domat-ems'],
    ['BASILEA', 'Biel-Benken', 'biel-benken'],
  ])('knows a town by either of its two names: %s, %s', (canton, location, slug) => {
    expect(resolveJobCityHub(canton, { location })?.slug).toBe(slug);
  });

  it.each([
    ['GE', 'Geneva', 'geneve'], ['GE', 'Genf', 'geneve'], ['GE', 'Ginevra, Svizzera', 'geneve'], ['LU', 'Lucerne', 'luzern'],
    ['NE', 'Neuenburg', 'neuchatel'], ['BASILEA', 'Bâle', 'basel'],
  ])('knows a town by its name in another language: %s, %s', (canton, location, slug) => {
    expect(resolveJobCityHub(canton, { location })?.slug).toBe(slug);
  });

  it('takes a name in another language only whole and in its own canton', () => {
    // Neuenburg am Rhein is in Germany.
    expect(resolveJobCityHub('NE', { location: 'Neuenburg am Rhein' })).toBeUndefined();
    expect(resolveJobCityHub('VD', { location: 'Geneva' })).toBeUndefined();
  });

  it('gives «Biel» without a canton no link: there is one in Bern and one in Valais', () => {
    const hub = (location: string) => resolveJobCityHub(resolveJobLinkCanton({ location }), { location })?.slug;
    expect(hub('Biel')).toBeUndefined();
    expect(hub('Bienne')).toBe('biel-bienne');
    expect(hub('Biel/Bienne')).toBe('biel-bienne');
  });

  it('does not take a town of another canton for the town its name begins with', () => {
    expect(resolveJobCityHub('BE', { location: 'Biel-Benken' })).toBeUndefined();
    expect(resolveJobCityHub('TI', { location: 'Lugano-Paradiso' })?.slug).toBe('lugano');
    expect(resolveJobCityHub('BASILEA', { location: 'Pratteln BL' })?.slug).toBe('pratteln');
  });
});

describe('a job whose canton is not stated', () => {
  const sectorLinks = (job: { canton?: string; location?: string }) => LOCALES.map((locale) =>
    hrefs(renderJobExploreLinks({ locale, linkCanton: resolveJobLinkCanton(job), sector: 'infermieri' })));
  const sectorPage = (canton: string) => LOCALES.map((locale) => [
    `${locale === 'it' ? '' : `/${locale}`}/${resolveCantonSection(locale, canton)}/${SECTOR_HUB_SLUG[locale].infermieri}/`,
  ]);

  it.each([
    ['Svizzera'], ['Switzerland'], ['Schweiz'], ['Suisse'], ['Romandia'], ['Remote'], [''], [undefined],
  ])('links the national sector page, never Ticino, for location %j', (location) => {
    expect(resolveJobLinkCanton({ location })).toBe(AGGREGATE_KEY);
    // One link: no Ticino page and none of the Ticino-only promotions.
    expect(sectorLinks({ location })).toEqual(sectorPage(AGGREGATE_KEY));
    // The address of the job page itself does not move.
    expect(resolveJobCanton({ location })).toBe('TI');
  });

  it('says Switzerland in the link text', () => {
    const texts = LOCALES.map((locale) => renderJobExploreLinks({
      locale, linkCanton: resolveJobLinkCanton({ location: 'Remote' }), sector: 'infermieri',
    }));
    ['in Svizzera', 'in Switzerland', 'in der Schweiz', 'en Suisse']
      .forEach((where, index) => expect(texts[index]).toContain(where));
  });

  it.each([
    ['Canton Vaud', 'VD'], ['Canton Vaud, Svizzera', 'VD'], ['Kanton Zürich', 'ZH'],
    ['Canton de Genève', 'GE'], ['Cantone dei Grigioni', 'GR'], ['Ticino', 'TI'],
    ['Svizzera, Canton Vaud', 'VD'], ['Basel-Landschaft', 'BASILEA'], ['Basel-Land', 'BASILEA'], ['Bâle-Ville', 'BASILEA'],
  ])('reads the canton named in words: %s', (location, canton) => {
    expect(resolveJobLinkCanton({ location })).toBe(canton);
    expect(sectorLinks({ location }).map(([own]) => [own])).toEqual(sectorPage(canton));
  });

  it.each([
    ['Emmenbrücke', 'LU'], ['Fleurier', 'NE'], ['Brunnen', 'SZ'], ['Gampel', 'VS'], ['Trübbach', 'SG'], ['Jona', 'SG'],
  ])('places a locality that is no municipality: %s', (location, canton) => {
    expect(resolveJobLinkCanton({ location })).toBe(canton);
    // The address of the job page itself does not move.
    expect(resolveJobCanton({ location })).toBe('TI');
  });

  it('reads every canton name in the four languages', () => {
    for (const [canton, names] of Object.entries(CANTON_DISPLAY)) {
      const { it: italian, en, de, fr } = names;
      for (const location of [
        `Canton ${italian}`, `Cantone di ${italian}`, `Canton of ${en}`, `Kanton ${de}`, `Canton de ${fr}`, `Canton d'${fr}`, de,
      ]) expect(resolveJobLinkCanton({ location }), location).toBe(canton);
    }
  });

  it('does not guess when the recorded canton is unreadable', () => {
    expect(resolveJobLinkCanton({ canton: 'XX', location: 'Canton Vaud' })).toBe(AGGREGATE_KEY);
    expect(resolveJobLinkCanton({ canton: 'BS', location: 'Remote' })).toBe('BASILEA');
    expect(resolveJobLinkCanton({ location: 'Canton Vaud, Canton Jura' })).toBe(AGGREGATE_KEY);
  });

  it('reads a full canton name in the canton field, however short', () => {
    expect(['Vaud', 'Jura', 'Uri', 'Zürich'].map((canton) => resolveJobLinkCanton({ canton })))
      .toEqual(['VD', 'JU', 'UR', 'ZH']);
  });
});

describe('cantonLocative', () => {
  it('reads naturally in the four languages', () => {
    expect(LOCALES.map((locale) => cantonLocative(locale, 'TI')))
      .toEqual(['in Ticino', 'in Ticino', 'im Tessin', 'au Tessin']);
    expect(LOCALES.map((locale) => cantonLocative(locale, 'AG')))
      .toEqual(['nel Canton Argovia', 'in the canton of Aargau', 'im Kanton Aargau', "dans le canton d'Argovie"]);
  });

  it('names the URL group of a half-canton and Switzerland for an unknown code', () => {
    expect(cantonLocative('fr', 'BS')).toBe('à Bâle');
    expect(cantonLocative('it', '_AGGREGATE_')).toBe('in Svizzera');
    expect(cantonLocative('de', 'XX')).toBe('in der Schweiz');
  });
});
