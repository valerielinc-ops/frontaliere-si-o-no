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

/** Replace `content` in every `<meta>` named `key`; false when the page has none. */
const setMeta = (html: string, key: string, escaped: string): { html: string; found: boolean } => {
  let found = false;
  const out = html.replace(
    new RegExp(`<meta\\b(?=[^>]*\\b(?:name|property)=["']?${key}["'\\s/>])[^>]*>`, 'gi'),
    (tag) => tag.replace(/\bcontent=(?:"[^"]*"|'[^']*'|[^\s>]+)/i, () => {
      found = true;
      return `content="${escaped}"`;
    }),
  );
  return { html: out, found };
};

/**
 * Text tags of the head and of the hero. The lede is found by position, as the
 * paragraph right after the H1 (comments aside): its class is a build hash that
 * changes with the styles. A paragraph with `itemprop` there is the byline.
 */
const TEXT_TAGS = [
  ['<title>', /(<title\b[^>]*>)[\s\S]*?(<\/title>)/i, 'title'],
  ['<h1>', /(<h1\b[^>]*>)[\s\S]*?(<\/h1>)/i, 'h1'],
  ['paragrafo dopo <h1>', /(<\/h1>\s*(?:<!--[\s\S]*?-->\s*)*<p\b(?![^>]*\bitemprop=)[^>]*>)[\s\S]*?(<\/p>)/i, 'description'],
] as const;

/**
 * Write the current head, H1 and lede into a landing taken from the online copy.
 * A tag the page does not have is not added: the shell stays the site's own, and
 * the other tags are still written. Each missing one is reported, because its old
 * text stays online.
 */
export function applyArticleHubLandingHead(
  html: string,
  section: string,
  locale: string,
  onMissing: (tag: string) => void = (tag) =>
    console.error(`[article-hub-head] ${section}/${locale}: manca ${tag}, resta il testo della copia online`),
): string {
  const copy = articleHubLandingHead(section, locale);
  if (!copy) return html;
  const { esc } = getSiteShell();
  let out = String(html);
  for (const [tag, pattern, field] of TEXT_TAGS) {
    if (pattern.test(out)) out = out.replace(pattern, (_, open, close) => `${open}${esc(copy[field])}${close}`);
    else onMissing(tag);
  }
  for (const [key, value] of [
    ['description', copy.description],
    ['og:title', copy.ogTitle],
    ['og:description', copy.ogDescription],
    ['twitter:title', copy.title],
    ['twitter:description', copy.ogDescription],
  ] as const) {
    const written = setMeta(out, key, esc(value));
    out = written.html;
    if (!written.found) onMissing(`<meta ${key}>`);
  }
  return out;
}
