/**
 * «Candidati con un link» (it/en/de/fr) has its own static body.
 *
 * The generic fallback of staticPagesPlugin says «Ogni strumento è gratuito, non
 * richiede registrazione e calcola i risultati nel browser»: false on this page
 * (2,99 € a link, sign-in needed). These tests go red if one of the four pages
 * goes back to that body, if the copy loses its facts, or if the page is
 * noindex / outside the sitemap / its static head drifts from the runtime head.
 *
 * `buildPage()` is not callable on its own (see tests/spa-tab-static-content.test.ts),
 * so the wiring is pinned on the plugin source and the copy on its module.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { LOCALE_EDITORIAL } from '@/build-plugins/editorialContent';
import {
  PASTE_LINK_ITALIAN_PATH,
  PASTE_LINK_LINKED_PATHS,
  isPasteLinkStaticPage,
  renderPasteLinkEditorial,
  type PasteLinkLocale,
} from '@/build-plugins/shared/pasteLinkStaticContent';
import SEO_PAGES from '@/services/seo/seo-pages';
import itCore from '@/services/locales/it-core';
import enCore from '@/services/locales/en-core';
import deCore from '@/services/locales/de-core';
import frCore from '@/services/locales/fr-core';
import { formatAssistedApplicationPrice } from '../services/assistedApplicationPrice';

const LOCALES: readonly PasteLinkLocale[] = ['it', 'en', 'de', 'fr'];
const PATHS: Record<PasteLinkLocale, string> = {
  it: '/candidati-con-un-link/',
  en: '/en/apply-with-a-link/',
  de: '/de/mit-link-bewerben/',
  fr: '/fr/postuler-avec-un-lien/',
};
const SEO_KEYS: Record<PasteLinkLocale, string> = {
  it: 'pasteLinkApplication',
  en: 'pasteLinkApplicationEn',
  de: 'pasteLinkApplicationDe',
  fr: 'pasteLinkApplicationFr',
};
const CORE = { it: itCore, en: enCore, de: deCore, fr: frCore } as const;

const plain = (blocks: string[]) => blocks.join(' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const words = (blocks: string[]) => plain(blocks).split(' ').filter(Boolean).length;
const read = (path: string) => readFileSync(path, 'utf-8');

describe('«Candidati con un link»: own static body, in all four languages', () => {
  it('resolves the Italian source path in any slash form, and nothing else', () => {
    expect(PASTE_LINK_ITALIAN_PATH).toBe('/candidati-con-un-link');
    for (const p of ['/candidati-con-un-link', '/candidati-con-un-link/']) expect(isPasteLinkStaticPage(p), p).toBe(true);
    for (const p of ['/', '/candidati-con-un-link/extra', '/en/apply-with-a-link/', '/automatizza-ricerca-lavoro-svizzera/']) {
      expect(isPasteLinkStaticPage(p), p).toBe(false);
    }
  });

  for (const locale of LOCALES) {
    it(`${locale}: 150-250 words, price and sign-in stated, no promise of an interview or a job`, () => {
      const blocks = renderPasteLinkEditorial(locale);
      const n = words(blocks);
      expect(n).toBeGreaterThanOrEqual(150);
      expect(n).toBeLessThanOrEqual(250);
      const text = plain(blocks);
      expect(text).toMatch(/3[.,]99/);
      expect(text).not.toMatch(/[—–]|\bAI\b/);
      expect(blocks.filter((b) => /^<h2/.test(b)).length).toBe(3);
    });

    it(`${locale}: is not the generic fallback body`, () => {
      const text = plain(renderPasteLinkEditorial(locale));
      // The Italian fallback (staticPagesPlugin, last `else`) and its false claim.
      for (const phrase of ['Cosa puoi fare da qui', 'non richiede registrazione', 'calcola i risultati nel browser', 'per frontalieri Ticino']) {
        expect(text, phrase).not.toContain(phrase);
      }
      // The site-wide EN/DE/FR fallback paragraphs.
      for (const para of LOCALE_EDITORIAL[locale] ?? []) {
        expect(text, para.slice(0, 40)).not.toContain(para.slice(0, 60));
      }
    });
  }

  const CLOSED_SERVICE_NOTICE: Record<PasteLinkLocale, RegExp> = {
    it: /non è ancora aperto/i,
    en: /not open yet/i,
    de: /noch nicht geöffnet/i,
    fr: /pas encore ouvert/i,
  };

  const PRESENT_TENSE_CLAIMS: Record<PasteLinkLocale, string[]> = {
    it: ['Da qui ti candidi', 'Incolli il link', 'Controlli i dati', 'Paghi 3,99', 'Il prezzo è di', 'Va bene la pagina'],
    en: ['From here you apply', 'You paste the link', 'You check the details', 'You pay €3.99', 'The price is', 'works, on an employer'],
    de: ['Von hier aus bewirbst du dich', 'Du fügst den Link', 'Du prüfst die gelesenen', 'Du zahlst 3,99', 'Der Preis beträgt', 'Die öffentliche Seite einer einzelnen Anzeige für eine Stelle in der Schweiz funktioniert'],
    fr: ['Depuis ici, tu postules', 'Tu colles le lien', 'Tu vérifies les données', 'Tu paies 3,99', 'Le prix est de', 'convient, sur le site'],
  };

  for (const locale of LOCALES) {
    it(`${locale}: describes the open service in the present tense`, () => {
      const blocks = renderPasteLinkEditorial(locale);
      expect(blocks[0]).toMatch(/^<h2/);
      const text = plain(blocks);
      expect(text).not.toMatch(CLOSED_SERVICE_NOTICE[locale]);
      for (const phrase of PRESENT_TENSE_CLAIMS[locale]) expect(text, phrase).toContain(phrase);
    });
  }

  it('the four bodies are different texts', () => {
    expect(new Set(LOCALES.map((l) => plain(renderPasteLinkEditorial(l)))).size).toBe(LOCALES.length);
  });

  it('every link points to a seeded sitemap URL with a trailing slash, in the page language', () => {
    const sitemap = read('public/sitemap-pages.xml');
    for (const p of PASTE_LINK_LINKED_PATHS) {
      expect(p.endsWith('/'), p).toBe(true);
      expect(sitemap.includes(`href="https://frontaliereticino.ch${p}"`) || sitemap.includes(`<loc>https://frontaliereticino.ch${p}</loc>`), p).toBe(true);
    }
    for (const locale of LOCALES) {
      const hrefs = [...renderPasteLinkEditorial(locale).join('').matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
      expect(hrefs.length, locale).toBe(2);
      for (const href of hrefs) {
        expect(href.startsWith('/en/') || href.startsWith('/de/') || href.startsWith('/fr/'), `${locale} ${href}`).toBe(locale !== 'it');
        if (locale !== 'it') expect(href.startsWith(`/${locale}/`), `${locale} ${href}`).toBe(true);
      }
    }
  });
});

describe('«Candidati con un link»: wiring, indexing and head', () => {
  const plugin = read('build-plugins/staticPagesPlugin.ts');

  it('staticPagesPlugin uses the page text before the section and generic fallbacks', () => {
    expect(plugin).toContain("from './shared/pasteLinkStaticContent'");
    const own = plugin.indexOf('} else if (pasteLinkEditorial) {');
    expect(own).toBeGreaterThan(0);
    expect(plugin.indexOf('} else if (spaTabEditorial) {')).toBeLessThan(own);
    expect(plugin.indexOf('} else if (sectionKey && SECTION_EDITORIAL[sectionKey]?.[locale]) {')).toBeGreaterThan(own);
    expect(plugin.slice(own, own + 120)).toContain('editorialBlocks.push(...pasteLinkEditorial)');
  });

  it('the four paths are not in NOINDEX_CANONICAL_PATHS', () => {
    const set = plugin.slice(plugin.indexOf('const NOINDEX_CANONICAL_PATHS'), plugin.indexOf(']);', plugin.indexOf('const NOINDEX_CANONICAL_PATHS')));
    for (const locale of LOCALES) expect(set, locale).not.toContain(PATHS[locale]);
    expect(set).toContain('/servizi-partner/');
  });

  it('public/sitemap-pages.xml lists the Italian page with the four hreflang and x-default', () => {
    const sitemap = read('public/sitemap-pages.xml');
    const block = sitemap.split('<url>').find((b) => b.includes('<loc>https://frontaliereticino.ch/candidati-con-un-link/</loc>'));
    expect(block).toBeTruthy();
    for (const locale of LOCALES) {
      expect(block, locale).toContain(`hreflang="${locale}" href="https://frontaliereticino.ch${PATHS[locale]}"`);
    }
    expect(block).toContain('hreflang="x-default" href="https://frontaliereticino.ch/candidati-con-un-link/"');
    // Never listed twice, and the variants are not listed by hand (the locale-variant backfill adds them).
    expect(sitemap.split('<loc>https://frontaliereticino.ch/candidati-con-un-link/</loc>').length).toBe(2);
  });

  for (const locale of LOCALES) {
    it(`${locale}: the static head (seo-pages) is the runtime head (jobBoard.pasteLink.seo*)`, () => {
      const seo = (SEO_PAGES as Record<string, { title: string; description: string; canonicalPath: string; structuredData?: unknown }>)[SEO_KEYS[locale]];
      expect(seo.canonicalPath).toBe(PATHS[locale]);
      expect(seo.title).toBe(CORE[locale]['jobBoard.pasteLink.seoTitle']);
      // The runtime head puts the price in the string, with the no-break space of the number format.
      expect(seo.description).toBe(CORE[locale]['jobBoard.pasteLink.seoDescription']
        .replace('{price}', formatAssistedApplicationPrice(locale).replace(/\u00a0|\u202f/g, ' ')));
      // Title names Switzerland (how the page is searched) and stays inside the 66-character cap.
      expect(seo.title).toMatch(/Svizzera|Swiss|Schweiz|Suisse/);
      expect(seo.title.length).toBeLessThanOrEqual(66);
      // No structured data on purpose: the postings are other sites' and are never ours to describe.
      expect(seo.structuredData).toBeUndefined();
    });
  }
});
