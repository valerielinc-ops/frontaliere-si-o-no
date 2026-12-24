import { describe, expect, it } from 'vitest';
import { getTermsLegalDocument } from '../services/legal/terms';
import SEO_PAGES_METADATA from '../services/seo/seo-pages';

const BY = 'https://creativecommons.org/licenses/by/4.0/';

type Dataset = {
  '@type': 'Dataset';
  name: string;
  license: string;
  creator: { name: string; url: string };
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

  it('dà CC BY 4.0 ai dati elaborati dal sito', () => {
    const ours = datasets.filter((d) => d.license === BY);
    expect(ours).toHaveLength(6);
    for (const dataset of ours) expect(dataset.creator.name, dataset.name).toBe('Frontaliere Ticino');
  });

  it('lascia ai dati di terzi le condizioni della fonte', () => {
    const external = datasets.filter((d) => new URL(d.creator.url).hostname !== 'frontaliereticino.ch');
    expect(external.map((d) => d.license).sort()).toEqual([
      'https://opendata.swiss/terms-of-use',
      'https://www.arbeit.swiss/it/avvertenze-giuridiche',
    ]);
    // Prezzi di MIMIT e TCS confrontati dal sito: nessuna licenza nostra sulle cifre altrui.
    const fuel = datasets.find((d) => d.name === 'Prezzi benzina al confine Italia-Svizzera');
    expect(fuel?.license).toBe('https://frontaliereticino.ch/termini-di-servizio/#licenza-dati');
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('i termini in %s dicono la licenza e come citare', (locale) => {
    const html = JSON.stringify(getTermsLegalDocument(locale).sections);
    expect(html).toContain('licenza-dati');
    expect(html).toContain(`${BY}deed.${locale}`);
    expect(html).toContain('Frontaliere Ticino (');
  });
});
