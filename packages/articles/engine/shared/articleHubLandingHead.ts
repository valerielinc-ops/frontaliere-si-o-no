/**
 * Title, H1 and descriptions of the `/articoli-frontaliere/` and
 * `/articoli-svizzera/` landings, in the four languages.
 *
 * Why one module. The full build writes these heads, but it skips the landings
 * whose section is published by the corpus: from then on the page is refreshed
 * from the copy already online, and only the article grid was replaced. A title
 * changed in the site therefore never reached production («2026» stayed on
 * screen after the switch to 2027). Build and refresh now read the same copy.
 *
 * `frontaliere.it` repeats the `blog` entry of `services/seo/seo-pages.ts`, which
 * the engine cannot import: `tests/article-hub-landing-head.test.ts` pins the two
 * equal. EN/DE/FR carry no year, so they cannot go stale.
 */
import { getSiteShell } from '../siteShell';

export type ArticleHubLandingLocale = 'it' | 'en' | 'de' | 'fr';

export interface ArticleHubLandingHead {
  readonly title: string;
  readonly ogTitle: string;
  readonly h1: string;
  readonly description: string;
  readonly ogDescription: string;
}

const BRAND = ' | Frontaliere Ticino';

const head = (headline: string, h1: string, description: string): ArticleHubLandingHead => ({
  title: `${headline}${BRAND}`,
  ogTitle: `${headline}${BRAND}`,
  h1,
  description,
  ogDescription: description,
});

export const ARTICLE_HUB_LANDING_HEAD: Readonly<
  Record<'frontaliere' | 'svizzera', Readonly<Record<ArticleHubLandingLocale, ArticleHubLandingHead>>>
> = {
  frontaliere: {
    it: {
      title: 'Articoli Frontaliere 2027 | Guide Pratiche Svizzera-Italia',
      ogTitle: 'Articoli Frontaliere 2027 | Guide Pratiche',
      h1: 'Articoli Frontaliere 2027 — Guide Pratiche',
      description: 'Articoli e guide per frontalieri: stipendio netto, accordo fiscale, LAMal o SSN, terzo pilastro 3a, comuni di confine e costo della vita.',
      ogDescription: 'Articoli aggiornati per frontalieri: stipendio netto, tasse, assicurazioni, pensione e vita pratica per chi lavora in Svizzera.',
    },
    en: head(
      'Cross-Border Worker Articles',
      'Articles and guides for cross-border workers',
      'Practical articles and guides for cross-border workers between Switzerland and Italy: net salary, tax, health insurance, pensions and daily life.',
    ),
    de: head(
      'Grenzgänger-Artikel Schweiz-Italien',
      'Artikel und Ratgeber für Grenzgänger',
      'Praktische Artikel und Ratgeber für Grenzgänger zwischen der Schweiz und Italien: Nettolohn, Steuern, Krankenversicherung, Vorsorge und Alltag.',
    ),
    fr: head(
      'Articles pour frontaliers Suisse-Italie',
      'Articles et guides pour les frontaliers',
      'Articles et guides pratiques pour les frontaliers entre la Suisse et l’Italie : salaire net, impôts, assurance maladie, retraite et vie quotidienne.',
    ),
  },
  svizzera: {
    it: head(
      'Articoli sulla Svizzera 2027',
      'Articoli sulla Svizzera 2027: notizie e guide',
      'Notizie, analisi e guide aggiornate sulla Svizzera per frontalieri: lavoro, fisco, previdenza, trasporti, vita quotidiana e opportunità nei cantoni.',
    ),
    en: head(
      'Swiss Articles for Cross-Border Workers',
      'Articles about Switzerland: news and guides',
      'News, analysis and guides about Switzerland for cross-border workers: jobs, tax, pensions, transport, daily life and opportunities in the cantons.',
    ),
    de: head(
      'Schweiz-Artikel für Grenzgänger',
      'Artikel über die Schweiz: Nachrichten und Ratgeber',
      'Nachrichten, Analysen und Ratgeber zur Schweiz für Grenzgänger: Arbeit, Steuern, Vorsorge, Verkehr, Alltag und Chancen in den Kantonen.',
    ),
    fr: head(
      'Articles sur la Suisse pour frontaliers',
      'Articles sur la Suisse : actualités et guides',
      'Actualités, analyses et guides sur la Suisse pour les frontaliers : emploi, impôts, prévoyance, transports, vie quotidienne et cantons.',
    ),
  },
};

/** Copy of a landing, or null for the sections that render their own head (cantons). */
export function articleHubLandingHead(section: string, locale: string): ArticleHubLandingHead | null {
  const bySection = ARTICLE_HUB_LANDING_HEAD as Readonly<Record<string, Readonly<Record<string, ArticleHubLandingHead>>>>;
  return bySection[section]?.[locale] ?? null;
}

const setMeta = (html: string, key: string, escaped: string): string =>
  html.replace(
    new RegExp(`<meta\\b(?=[^>]*\\b(?:name|property)=["']?${key}["'\\s/>])[^>]*>`, 'gi'),
    (tag) => tag.replace(/\bcontent=(?:"[^"]*"|'[^']*'|[^\s>]+)/i, () => `content="${escaped}"`),
  );

/**
 * Write the current head, H1 and lede into a landing taken from the online copy.
 * A tag the page does not have is not added: the shell stays the site's own.
 */
export function applyArticleHubLandingHead(html: string, section: string, locale: string): string {
  const copy = articleHubLandingHead(section, locale);
  if (!copy) return html;
  const { esc } = getSiteShell();
  let out = String(html)
    .replace(/(<title\b[^>]*>)[\s\S]*?(<\/title>)/i, (_, open, close) => `${open}${esc(copy.title)}${close}`)
    .replace(/(<h1\b[^>]*>)[\s\S]*?(<\/h1>)/i, (_, open, close) => `${open}${esc(copy.h1)}${close}`)
    // The lede is the paragraph right after the H1, with the class the site gives it.
    .replace(/(<\/h1>\s*<p\b[^>]*\bclass=["']?s-zvDmuv\b[^>]*>)[\s\S]*?(<\/p>)/i, (_, open, close) => `${open}${esc(copy.description)}${close}`);
  for (const [key, value] of [
    ['description', copy.description],
    ['og:title', copy.ogTitle],
    ['og:description', copy.ogDescription],
    ['twitter:title', copy.title],
    ['twitter:description', copy.ogDescription],
  ] as const) out = setMeta(out, key, esc(value));
  return out;
}
