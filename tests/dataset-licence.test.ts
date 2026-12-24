import { describe, expect, it } from 'vitest';
import { getTermsLegalDocument } from '../services/legal/terms';
import SEO_PAGES_METADATA from '../services/seo/seo-pages';
import { translateSchema } from '../services/seo/schema-translators';

const BY = 'https://creativecommons.org/licenses/by/4.0/';

type Dataset = {
  '@type': 'Dataset';
  name: string;
  license: string;
  creator: { name: string; url: string };
  isBasedOn?: unknown;
};

const datasets: Dataset[] = [];
const collect = (value: unknown): void => {
  if (Array.isArray(value)) value.forEach(collect);
  else if (value && typeof value === 'object') {
    if ((value as { '@type'?: unknown })['@type'] === 'Dataset') datasets.push(value as Dataset);
    Object.values(value).forEach(collect);
  }
};
collect(Object.values(SEO_PAGES_METADATA).map((page) => (page as { structuredData?: unknown }).structuredData));

describe('licenza dei Dataset delle pagine SEO', () => {
  it('non dichiara più nessuna licenza non commerciale', () => {
    expect(datasets.length).toBeGreaterThanOrEqual(9);
    expect(JSON.stringify(datasets)).not.toContain('by-nc');
  });

  it('dà CC BY 4.0 solo ai dati che il sito misura da sé', () => {
    expect(datasets.filter((d) => d.license === BY).map((d) => d.name)).toEqual(['Osservatorio stipendi e lavori in Ticino']);
  });

  it('dove le cifre sono di terzi rimanda alla fonte o alla sezione 3.3', () => {
    const external = datasets.filter((d) => new URL(d.creator.url).hostname !== 'frontaliereticino.ch');
    expect(external.map((d) => d.license).sort()).toEqual([
      'https://opendata.swiss/terms-of-use',
      'https://www.arbeit.swiss/it/avvertenze-giuridiche',
    ]);
    const mixed = datasets.filter((d) => d.license === 'https://frontaliereticino.ch/termini-di-servizio/#licenza-dati');
    expect(mixed).toHaveLength(6);
    for (const dataset of mixed) expect(dataset.isBasedOn, dataset.name).toBeTruthy();
  });

  it.each([
    ['en', '/en/terms-of-service/'],
    ['de', '/de/nutzungsbedingungen/'],
    ['fr', '/fr/conditions-utilisation/'],
  ] as const)('le varianti %s rimandano ai termini nella loro lingua', (locale, path) => {
    for (const italian of datasets.filter((d) => d.license.endsWith('#licenza-dati'))) {
      const variant = structuredClone(italian);
      translateSchema(variant, locale);
      expect(variant.license, italian.name).toBe(`https://frontaliereticino.ch${path}#licenza-dati`);
    }
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('i termini in %s dicono la licenza e come citare', (locale) => {
    const html = JSON.stringify(getTermsLegalDocument(locale).sections);
    expect(html).toContain('licenza-dati');
    expect(html).toContain(`${BY}deed.${locale}`);
    expect(html).toContain('Frontaliere Ticino (');
  });
});
