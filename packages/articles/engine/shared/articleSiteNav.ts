/**
 * Site links at the foot of a static article, in the language of the page.
 *
 * Jobs come first: they carry most of the searches and an article is one of the
 * most common ways into the site. An article of a canton section links the job
 * board of that canton, one about the whole country the national board, the
 * cross-border ones the Ticino board.
 *
 * Labels and paths are the ones of the site's own static menu (`NAV_LABELS` in
 * build-plugins/staticPagesPlugin.ts). They are written again here because this
 * package must not reach back into the site; `tests/article-site-nav.test.ts`
 * keeps the two equal.
 */
type NavLocale = 'it' | 'en' | 'de' | 'fr';
type NavLink = { href: string; label: string };

const JOBS_LABEL: Record<NavLocale, string> = { it: 'Lavoro', en: 'Jobs', de: 'Jobs', fr: 'Emploi' };
const ARTICLES_LABEL: Record<NavLocale, string> = { it: 'Articoli', en: 'Articles', de: 'Artikel', fr: 'Articles' };

const TICINO_JOBS: Record<NavLocale, string> = {
  it: '/cerca-lavoro-ticino/', // cathedral-allow: TI board, the historical one
  en: '/en/find-jobs-ticino/', // cathedral-allow: TI board, the historical one
  de: '/de/jobs-im-tessin/', // cathedral-allow: TI board, the historical one
  fr: '/fr/trouver-emploi-tessin/', // cathedral-allow: TI board, the historical one
};
const NATIONAL_JOBS: Record<NavLocale, string> = {
  it: '/cerca-lavoro-svizzera/',
  en: '/en/find-jobs-switzerland/',
  de: '/de/jobs-in-schweiz/',
  fr: '/fr/trouver-emploi-suisse/',
};
const CANTON_JOBS_PREFIX: Record<NavLocale, string> = {
  it: '/cerca-lavoro-',
  en: '/en/find-jobs-',
  de: '/de/jobs-in-',
  fr: '/fr/trouver-emploi-',
};
/** Cantons whose German name takes an article: im Aargau, in der Waadt. */
const GERMAN_JOBS_PREFIX: Record<string, string> = {
  AG: '/de/jobs-im-',
  JU: '/de/jobs-im-',
  TG: '/de/jobs-im-',
  VS: '/de/jobs-im-',
  VD: '/de/jobs-in-der-',
};

const SITE_LINKS: Record<NavLocale, readonly NavLink[]> = {
  it: [
    { href: '/', label: 'Simulatore Fiscale' },
    { href: '/compara-servizi/', label: 'Confronta Servizi' },
    { href: '/tasse-e-pensione/', label: 'Tasse e Pensione' },
    { href: '/guida-frontaliere/', label: 'Guida Frontaliere' },
    { href: '/domande-frequenti-frontalieri/', label: 'FAQ' },
    { href: '/glossario-frontaliere/', label: 'Glossario' },
  ],
  en: [
    { href: '/en/', label: 'Tax Simulator' },
    { href: '/en/service-comparison/', label: 'Compare Services' },
    { href: '/en/taxes-and-pension/', label: 'Taxes & Pensions' },
    { href: '/en/cross-border-guide/', label: 'Cross-Border Guide' },
    { href: '/en/frequently-asked-questions/', label: 'FAQ' },
    { href: '/en/cross-border-glossary/', label: 'Glossary' },
  ],
  de: [
    { href: '/de/', label: 'Steuersimulator' },
    { href: '/de/service-vergleich/', label: 'Dienste Vergleichen' },
    { href: '/de/grenzgaenger-besteuerung-leitfaden-2026/', label: 'Steuern & Vorsorge' },
    { href: '/de/grenzgaenger-ratgeber/', label: 'Grenzgänger-Leitfaden' },
    { href: '/de/haeufige-fragen/', label: 'FAQ' },
    { href: '/de/grenzgaenger-glossar/', label: 'Glossar' },
  ],
  fr: [
    { href: '/fr/', label: 'Simulateur Fiscal' },
    { href: '/fr/comparaison-services/', label: 'Comparer les Services' },
    { href: '/fr/impots-et-retraite/', label: 'Impôts & Retraite' },
    { href: '/fr/guide-frontalier/', label: 'Guide Frontalier' },
    { href: '/fr/questions-frequentes/', label: 'FAQ' },
    { href: '/fr/glossaire-frontalier/', label: 'Glossaire' },
  ],
};

/** What the nav needs to know of an article section (`articleSectionCore.mjs`). */
export interface ArticleNavSection {
  kind?: string;
  canton?: string;
  indexSlug: Record<string, string>;
}

/** Job board of the section's canton: `articoli-zurigo` → `/cerca-lavoro-zurigo/`. */
export function articleJobsPath(section: ArticleNavSection, locale: NavLocale): string {
  if (section.kind === 'national') return NATIONAL_JOBS[locale];
  if (section.kind !== 'canton' || section.canton === 'TI') return TICINO_JOBS[locale];
  const slug = (section.indexSlug[locale] || '').replace(/^(?:articoli|articles)-|-(?:articles|artikel)$/, '');
  if (!slug) return TICINO_JOBS[locale];
  const prefix = (locale === 'de' && GERMAN_JOBS_PREFIX[section.canton ?? '']) || CANTON_JOBS_PREFIX[locale];
  return `${prefix}${slug}/`;
}

export function articleSiteLinks(section: ArticleNavSection, pageLocale: string, articlesPath: string): NavLink[] {
  const locale = (pageLocale in SITE_LINKS ? pageLocale : 'it') as NavLocale;
  return [
    { href: articleJobsPath(section, locale), label: JOBS_LABEL[locale] },
    ...SITE_LINKS[locale],
    { href: articlesPath, label: ARTICLES_LABEL[locale] },
  ];
}

export function renderArticleSiteNav(section: ArticleNavSection, locale: string, articlesPath: string): string {
  const links = articleSiteLinks(section, locale, articlesPath);
  return `<nav>${links.map(({ href, label }) => `<a href="${href}">${label.replace(/&/g, '&amp;')}</a>`).join(' | ')}</nav>`;
}
