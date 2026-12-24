/**
 * La pagina delle scadenze mostra gli anni di `TAX_CALENDAR_YEARS`: title, H1 e description
 * devono nominarli tutti, nelle quattro lingue. Un anno aggiunto al calendario e non ai testi
 * fa fallire questo file.
 */
import { describe, expect, it } from 'vitest';
import { META_DESCRIPTION_MAX_CHARS, TITLE_MAX_CHARS } from '@/build-plugins/shared/titleSuffix';
import { ITALIAN_TAX_DEADLINES, TAX_CALENDAR_YEARS, formatDeadline } from '@/services/italianTaxDeadlines';
import { getFaqTranslation } from '@/services/seo/faq-translations';
import { HOWTO_TRANSLATIONS } from '@/services/seo/howto-translations';
import { ARTICLE_TRANSLATIONS } from '@/services/seo/article-translations';
import SEO_PAGES_METADATA from '@/services/seo/seo-pages';
import { emitStaticPages } from './utils/emitStaticPages';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const PATH = '/tasse-e-pensione/scadenze-fiscali/';
const ROUTES = {
  it: PATH,
  en: '/en/taxes-and-pension/tax-deadlines/',
  de: '/de/steuern-und-vorsorge/steuerfristen/',
  fr: '/fr/impots-et-retraite/echeances-fiscales/',
} as const;

const decode = (text: string) => text.replace(/&#39;|&#x27;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const pick = (html: string, pattern: RegExp) => decode(pattern.exec(html)?.[1] ?? '');

describe('scadenze fiscali: gli anni del calendario nei testi della pagina', () => {
  it('title, H1 e description della pagina emessa li nominano tutti, entro i limiti', async () => {
    const pages = await emitStaticPages(PATH, Object.values(ROUTES));
    for (const locale of LOCALES) {
      const html = pages[ROUTES[locale]];
      const title = pick(html, /<title>([^<]*)<\/title>/);
      const description = pick(html, /<meta name="description" content="([^"]*)"/);
      const h1 = pick(html, /<h1[^>]*>([^<]*)<\/h1>/);
      for (const year of TAX_CALENDAR_YEARS) {
        for (const text of [title, description, h1]) expect(text, locale).toContain(String(year));
        expect(html, locale).toContain(formatDeadline(ITALIAN_TAX_DEADLINES[year].redditiPF, locale));
      }
      expect(title.length, title).toBeLessThanOrEqual(TITLE_MAX_CHARS);
      expect(description.length, description).toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
    }
  });

  it.each(LOCALES)('%s: anche H1 e description della SPA', async (locale) => {
    const fisco = Object.values(await import(`../services/locales/${locale}-fisco.ts`))[0] as Record<string, string>;
    const core = Object.values(await import(`../services/locales/${locale}-core.ts`))[0] as Record<string, string>;
    for (const year of TAX_CALENDAR_YEARS) {
      expect(fisco['calendar.title']).toContain(String(year));
      expect(core['seo.calendar.description']).toContain(String(year));
    }
    expect(core['seo.calendar.description'].length).toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
  });
});

describe('scadenze fiscali: titolo dei dati strutturati', () => {
  it('ha una traduzione: la chiave è il titolo italiano di seo-pages, non quello di un articolo del corpus', () => {
    const article = ([SEO_PAGES_METADATA.calendar.structuredData].flat() as { '@type'?: string; headline?: string }[])
      .find((node) => node['@type'] === 'Article')!;
    const translations = ARTICLE_TRANSLATIONS[article.headline!];
    for (const headline of [article.headline!, translations?.en.headline, translations?.de.headline, translations?.fr.headline]) {
      for (const year of TAX_CALENDAR_YEARS) expect(headline).toContain(String(year));
    }
  });
});

describe('guida alla dichiarazione: modello e date nelle traduzioni', () => {
  const GUIDES = ['Compilare la Dichiarazione dei Redditi da Frontaliere', 'Compilare la Dichiarazione dei Redditi in Italia da Frontaliere'];

  it.each(GUIDES)('%s: 730 nel rigo G4 e date del 2026', (guide) => {
    const { modello730, redditiPF } = ITALIAN_TAX_DEADLINES[2026];
    for (const locale of ['en', 'de', 'fr'] as const) {
      const text = HOWTO_TRANSLATIONS[guide][locale].steps.map((step) => step.text).join(' ');
      expect(text, locale).toContain('G4');
      for (const date of [modello730, redditiPF]) expect(text, locale).toContain(formatDeadline(date, locale).replace(' 2026', ''));
      expect(text, locale).not.toMatch(/30[/.]0[69]|3[ .,]200 ?EUR|EUR 3,200/);
    }
  });

  it.each(GUIDES)('%s: il passo sulla compilazione nomina il quadro RW solo per l\'IVAFE, in quattro lingue', (guide) => {
    type Step = { text: string };
    const italian = Object.values(SEO_PAGES_METADATA)
      .flatMap((page) => [page.structuredData ?? []].flat() as { '@type'?: string; name?: string; step?: Step[] }[])
      .find((node) => node['@type'] === 'HowTo' && node.name === guide)!.step!;
    const guides = [italian, ...(['en', 'de', 'fr'] as const).map((locale) => HOWTO_TRANSLATIONS[guide][locale].steps)];
    for (const steps of guides) {
      const last = steps.at(-1)!.text;
      expect(last).toMatch(/\bRC\b.*\bCE\b/);
      const rw = last.split(/(?<=\.)\s+/).filter((sentence) => /\bRW\b/.test(sentence));
      expect(rw).toHaveLength(1);
      expect(rw[0]).toMatch(/5[., ]?000/);
      expect(rw[0]).toContain('IVAFE');
    }
  });

  it('il reddito svizzero non va nel quadro RW e il vecchio frontaliere non lo dichiara', () => {
    const question = 'Devo dichiarare il reddito svizzero in Italia?';
    const italian = /"name":"Devo dichiarare il reddito svizzero in Italia\?","acceptedAnswer":\{"@type":"Answer","text":"([^"]*)"/
      .exec(JSON.stringify(SEO_PAGES_METADATA))![1];
    const answers = [italian, ...(['en', 'de', 'fr'] as const).map((locale) => getFaqTranslation(question, locale)!.a)];
    for (const answer of answers) {
      expect(answer).toContain('G4');
      expect(answer).not.toContain('RW');
    }
  });
});
