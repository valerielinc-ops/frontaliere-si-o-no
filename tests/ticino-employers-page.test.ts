import { describe, expect, it } from 'vitest';
import {
  TICINO_BUSINESSES,
  TICINO_EMPLOYERS_PATH,
  rankTicinoEmployers,
  renderTicinoEmployers,
  ticinoEmployerAd,
  type TicinoEmployerAd,
} from '../build-plugins/shared/ticinoEmployers';
import { TICINO_EMPLOYERS_METADATA } from '../services/seo/ticinoEmployersMetadata.mjs';
import SEO_PAGES from '../services/seo/seo-pages';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

let serial = 0;
function ad(company: string, fields: Record<string, unknown> = {}): TicinoEmployerAd {
  serial += 1;
  const kept = ticinoEmployerAd({
    id: `prova-${serial}`,
    slug: `impiegato-${serial}`,
    title: `Impiegato ${serial}`,
    url: `https://lavoro.example/annunci/${serial}`,
    company,
    companyKey: company.toLowerCase().replace(/\s+/g, '-'),
    location: 'Lugano',
    canton: 'TI',
    datePosted: daysAgo(3),
    description: 'Testo che la classifica non legge',
    ...fields,
  });
  if (!kept) throw new Error('annuncio di prova scaduto');
  return kept;
}

describe('classifica dei datori ticinesi', () => {
  it('conta ogni annuncio una volta e ordina per numero', () => {
    const twin = ad('Officina Prova', { location: 'Stabio' });
    const ranking = rankTicinoEmployers([
      ad('Cantiere Prova'), twin, twin, ad('Officina Prova', { location: 'Stabio' }), ad('Officina Prova', { location: 'Chiasso' }),
    ]);
    expect(ranking.map(({ name, ads }) => [name, ads])).toEqual([['Officina Prova', 3], ['Cantiere Prova', 1]]);
    expect(ranking[0].cities).toEqual(['Stabio', 'Chiasso']);
  });

  it('nomina solo località del Ticino', () => {
    const [employer] = rankTicinoEmployers([
      ad('Moda Prova', { location: 'EMEA > CHE > Stabio > Stabio - Campus' }),
      ad('Moda Prova', { location: 'TI-Ticino' }),
      ad('Moda Prova', { location: 'Genève' }),
    ]);
    expect(employer.ads).toBe(3);
    expect(employer.cities).toEqual(['Stabio']);
  });

  it('lascia fuori gli annunci chiusi e tiene solo i campi che servono', () => {
    expect(ticinoEmployerAd({ id: 'x', company: 'Prova', url: 'https://lavoro.example/x', expired: true })).toBeNull();
    expect(ad('Officina Prova')).not.toHaveProperty('description');
  });

  it('lascia fuori un annuncio senza nome dell’azienda, come le pagine dei datori', () => {
    const nameless = [{ id: '1', companyKey: 'employer-without-name', url: 'https://lavoro.example/1' }, ad('  ', { companyKey: 'spazi' })];
    expect(rankTicinoEmployers(nameless)).toEqual([]);
    expect(rankTicinoEmployers([...nameless, ad('Officina Prova')]).map(({ name }) => name)).toEqual(['Officina Prova']);
  });

  it('si ferma a trenta datori', () => {
    const many = Array.from({ length: 34 }, (_, index) => ad(`Ditta Prova ${String.fromCharCode(65 + index % 26)}${index}`));
    expect(rankTicinoEmployers(many)).toHaveLength(30);
  });
});

describe('pagina delle aziende in Ticino', () => {
  const employers = rankTicinoEmployers([ad('Officina <Prova>'), ad('Officina <Prova>'), ad('Cantiere Prova')]);

  it.each(LOCALES)('elenca datori, distretti e stipendi in %s', (locale) => {
    const html = renderTicinoEmployers(employers, locale, new Set([employers[0].slug])).join('\n');
    expect(html).toContain('Officina &lt;Prova&gt;');
    expect(html).not.toContain('<Prova>');
    expect(html.match(/<table\b/g)).toHaveLength(3);
    expect(html).toMatch(new RegExp(`<a [^>]*href="[^"]*${employers[0].slug}/"`));
    expect(html).not.toMatch(new RegExp(`href="[^"]*${employers[1].slug}/"`));
    expect(html).toContain('19');
    expect(html).toContain('https://www3.ti.ch/');
    expect(html).toContain(`https://www.sem.admin.ch/${locale}/`);
  });

  it('senza annunci tiene il resto della pagina', () => {
    const html = renderTicinoEmployers([], 'it', new Set()).join('\n');
    expect(html.match(/<table\b/g)).toHaveLength(2);
  });

  it('i distretti sommano al totale pubblicato da USTAT', () => {
    expect(TICINO_BUSINESSES).toBe(40_669);
  });

  it('titolo e descrizione stanno nei limiti e non ripetono l’H1', () => {
    for (const locale of LOCALES) {
      const { title, h1, description } = TICINO_EMPLOYERS_METADATA[locale];
      expect(title.length, locale).toBeLessThanOrEqual(60);
      expect(description.length, locale).toBeLessThanOrEqual(155);
      expect(h1, locale).not.toBe(title);
    }
    const italian = SEO_PAGES.companies;
    expect(italian.canonicalPath).toBe(`${TICINO_EMPLOYERS_PATH}/`);
    expect({ title: italian.title, h1: italian.h1, description: italian.description }).toEqual(TICINO_EMPLOYERS_METADATA.it);
  });
});
