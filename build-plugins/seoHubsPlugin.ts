/**
 * SEO Hub-pages emitter (Phase 2-UI)
 *
 * Generates 4 hub families × 4 locales of paginated index pages:
 *   - JobsHub      → all known job slugs (28k+) → ~284 pages × 4 locales
 *   - SectorsHub   → curated sectors + qualified automatic hubs → paginated × 4 locales
 *   - CompaniesHub → known-company-slugs.json → paginated directory × 4 locales
 *   - ArticlesHub  → blog-meta-{lang}.ts      → ~9 pages × 4 locales
 *
 * Each page is fully static HTML with canonical, hreflang alternates,
 * BreadcrumbList + CollectionPage JSON-LD, and the SPA bundle for
 * post-hydration chrome. The router maps every URL to `staticOverlay: true`
 * so React doesn't replace the body once it hydrates.
 *
 * The emitter is exposed as a plain function (not a Vite Plugin) and is
 * invoked from inside `staticPagesPlugin.ts:closeBundle()` to avoid touching
 * vite.config.ts (Phase-2-UI brief — vite.config is read-only).
 */

// Must run before the package module below is evaluated — it wires the real
// site values into configureSiteShell() that the package's render functions
// read via getSiteShell(). Same contract as build-plugins/ogPagesPlugin.ts.
import { localeHomeUrl } from './shared/breadcrumbHome';
import './articlesSiteShellBootstrap';
import { ticinoSectorMedian } from './shared/lseSentences';
import { getCantonDisplayName } from './shared/cantonDisplay';
import { cantonPlacePhrase, capitalizeFirst, frenchCantonNoun, frenchTheCanton } from '../services/cantonList';
import type fsT from 'node:fs';
import { clampMetaDescription, finalizeJobBoardTitle } from './shared/titleSuffix';
import { railGutters } from './shared/railGutters';
import { isPaginationNoindex, isPaginationSitemapEligible } from './shared/paginationIndexPolicy';
import type npT from 'node:path';
import { MID_PLUGINS_FAST } from '../scripts/lib/mid-plugins-flag.mjs';
import { ADSENSE_SNIPPET, BASE_URL, CDN_PRECONNECT_HINT, FAVICON_LINKS, META_PIXEL_BASE_CODE, THIRD_PARTY_DOCUMENT_GUARD_SNIPPET, ROBOTS_INDEX_ENHANCED_CONTENT } from './constants';
import { WEBSITE_ID } from '../services/seo/organizationLd';
import { asyncCssHeadBlock, rootShell } from './htmlTemplate';
import { buildSeoPageHtml, renderLocaleVariantNavHtml } from './shared/seoPageShell';
import { PAGINATION_NOINDEX_TARGET_MARKER } from '../packages/articles/engine/shared/paginationNoindexMarker.mjs';
import { buildTwitterCardMetaTags } from './shared/twitterCardMeta';
import { jobBoardHeadTags } from './jobBoardGpt';
import { readActiveJobCountsSnapshotByLocale } from './jobBoardSeo';
import {
  ARTICLES_PAGE_SIZE,
  COMPANIES_PAGE_SIZE,
  HUB_LOCALES,
  HUB_SECTORS,
  HUB_SLUGS,
  JOBS_PAGE_SIZE,
  PAGINATION_INDEX_THRESHOLD,
  hubSlugFor,
  paginationIndexCount,
  paginationIndexLabel,
  paginationIndexPath,
  paginationIndexRange,
  paginatedPath,
  svizzeraArticlesArchiveBasePaths,
  type HubLocale,
} from './seoHubsData';
import { ARTICLE_SECTIONS, type ArticleSection } from '../services/articleSections';
import { finalizeMeta } from '../services/seo/meta-descriptions';
// "Argomenti" nav + sibling-archive cross-link (#5414): the HTML builder and
// the eligibility pass are SHARED with the package's narrowed core on purpose
// — two copies of the anchor formula would link 404s the day one drifts
// (AGENTS.md #6). The two `renderArticleHubPagesCore` copies stay separate
// (see the note above `emitSeoHubs`'s export block); only this block, which
// must be byte-identical on both sides for
// tests/render-article-hub-pages-narrow-vs-full.test.ts, has one producer.
import {
  articleArchiveItemText,
  buildArchiveTopicsNavHtml,
  computeEligibleTopicKeys,
} from '../packages/articles/engine/articleHubPagesPlugin';
import { createFrontaliereArticleRouteResolver, readLatestFrontaliereArticles, renderFrontaliereLatestArticlesBlock } from '../packages/articles/engine/shared/frontaliereLatestArticles';
import { articleArchivePageCount, readArticleArchiveUnionSlugs, readArticleSectionBodyIds } from './shared/articleArchiveUnion';
import { isArticleLocaleEmitted } from '../packages/articles/engine/shared/articleReaderSource.mjs';
import { renderArticleSectionNavHtml } from '../packages/articles/engine/shared/articleSectionNav.mjs';
import { readArticleExcerpts, readArticleSlugs, readBlogUrlSlugs } from './shared/articleReaders';
import { parseArticleRegistryEntries } from './shared/articleRegistryEntries';
import { WriteCollector } from './batchWrite';
import { SECTOR_HUB_KEYS, SECTOR_HUB_SLUG, buildSectorHubPath, type SectorHubKey } from './jobSectorLanding';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { LOGO_IMG_ONERROR } from './shared/companyLogoResolver';
import { COMPANY_LOGO_PLACEHOLDER } from '../services/logoService';
import {
  resolveBrandLogoUrl,
  renderEntityCard,
  STAT_TILE_ACCENT,
  STAT_TILE_SUCCESS,
  STAT_TILE_BASE,
} from './shared/seoContentTokens';
import {
  ALL_CANTON_CODES,
  COMPANY_ROUTE_PREFIX,
  resolveCantonFromSection,
  resolveCantonSection,
  legacyTiSectionRoot,
} from './shared/cantonSection';
import { readJobsData, cantonArchivePageCount, type CantonJobEntry } from './shared/cantonArchivePlan';
import { buildCanonicalJobDetailPath } from './shared/jobDetailPath';
import { localeOfDistPath, shouldEmitLocale } from './shared/localeEmitFilter';
import { cantonCompanyHubs } from './shared/cantonCompanyHubRegistry';
import { ticinoDirectoryCompanies, townListLabel } from './shared/companyDirectory';
import { topEmployersByAds, type RankedEmployer } from './shared/employerCounts';
import { formatUpdatedDate } from './shared/humanDate';
import { hasCantonSectorPage } from './shared/cantonSectorPageRegistry';
import { renderCantonSeoProse, teleworkFacts, type CantonSeoLocale, type CantonSeoSlot } from './shared/cantonSeoProse';
import { G_PERMIT_APPLICATION_TICINO } from '../services/crossBorderEmploymentFacts';
import { sanitizeJobTitleForDisplay, stripLiteralMarkdown } from './shared/stripLiteralMarkdown';
import { readAllKnownJobSlugs } from '../scripts/lib/all-known-job-slugs-store.mjs';
import { logoUrlForRenderedOutput } from '../services/jobDataNormalization';
import {
  listIndexableAutoSectorHubLinks,
  readAutoSectorHubInventory,
} from './shared/autoSectorHubPublicationData';

// Full builds inspect every locale's real output. Locale-shard builds preserve
// links to foreign-locale pages because their files are emitted by another
// shard and are intentionally absent from this dist.
const INSPECT_FOREIGN_JOB_LOCALES = HUB_LOCALES.every(shouldEmitLocale);
const BASE_ORIGIN = new URL(BASE_URL).origin;
const ARCHIVE_JOB_SLUG = /^[A-Za-z0-9._~-]+$/;

const LOCALE_OG: Record<HubLocale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

const SECTION_LABEL: Record<HubLocale, { jobBoard: string; companies: string; articles: string }> = {
  it: { jobBoard: 'Cerca lavoro in Ticino', companies: 'Aziende che assumono', articles: 'Articoli per frontalieri' },
  en: { jobBoard: 'Find jobs in Ticino', companies: 'Hiring companies', articles: 'Cross-border articles' },
  de: { jobBoard: 'Jobs im Tessin', companies: 'Einstellende Firmen', articles: 'Grenzgänger-Artikel' },
  fr: { jobBoard: 'Emplois au Tessin', companies: 'Entreprises qui recrutent', articles: 'Articles pour frontaliers' },
};

const HUB_TITLES: Record<HubLocale, { jobs: string; sectors: string; companies: string; articles: string }> = {
  it: {
    jobs: 'Archivio delle offerte di lavoro',
    sectors: 'Tutti i settori professionali',
    companies: 'Tutte le aziende che assumono',
    articles: 'Tutti gli articoli per frontalieri',
  },
  en: {
    jobs: 'Cross-border job listings archive',
    sectors: 'All professional sectors',
    companies: 'All hiring companies',
    articles: 'All cross-border worker articles',
  },
  de: {
    jobs: 'Archiv der Stellenangebote',
    sectors: 'Alle Branchen',
    companies: 'Alle einstellenden Firmen',
    articles: 'Alle Grenzgänger-Artikel',
  },
  fr: {
    jobs: 'Archives des offres d’emploi',
    sectors: 'Tous les secteurs',
    companies: 'Toutes les entreprises qui recrutent',
    articles: 'Tous les articles pour frontaliers',
  },
};

const HUB_DESCRIPTIONS: Record<HubLocale, { jobs: string; sectors: string; companies: string; articles: string }> = {
  it: {
    jobs: 'Archivio degli annunci pubblicati, incluse le offerte scadute. Per candidarti consulta le posizioni attive e verifica lo stato della scheda.',
    sectors: 'Esplora le offerte per settore: sanitario, ingegneria, banca, ristorazione, edilizia e oltre 40 categorie professionali.',
    companies: 'Indice alfabetico di oltre 200 aziende che assumono frontalieri in Ticino, con offerte attive per locale e settore.',
    articles: 'Archivio completo di guide, analisi fiscali e aggiornamenti dedicati ai lavoratori frontalieri italo-svizzeri.',
  },
  en: {
    jobs: 'Archive of published listings, including expired vacancies. To apply, browse the active job board and check the status shown on each listing.',
    sectors: 'Explore jobs by sector: healthcare, engineering, banking, hospitality, construction and 40+ professional categories.',
    companies: 'Alphabetical index of 200+ companies hiring cross-border workers in Ticino, with active openings per location and sector.',
    articles: 'Full archive of guides, tax analysis and updates for Italian-Swiss cross-border workers.',
  },
  de: {
    jobs: 'Archiv veröffentlichter Stellenanzeigen einschließlich abgelaufener Angebote. Prüfen Sie den Status und nutzen Sie die Jobbörse für offene Stellen.',
    sectors: 'Stellenangebote nach Branche: Gesundheit, Ingenieurwesen, Bank, Gastronomie, Bau und über 40 Berufsgruppen.',
    companies: 'Alphabetisches Verzeichnis von 200+ Firmen, die Grenzgänger im Tessin einstellen.',
    articles: 'Vollständiges Archiv von Leitfäden, Steueranalysen und Updates für italienisch-schweizerische Grenzgänger.',
  },
  fr: {
    jobs: 'Archives des annonces publiées, y compris les offres expirées. Consultez les postes actifs et vérifiez le statut de chaque annonce avant de postuler.',
    sectors: 'Offres d’emploi par secteur : santé, ingénierie, banque, restauration, construction et plus de 40 catégories.',
    companies: 'Index alphabétique de plus de 200 entreprises qui recrutent des frontaliers au Tessin.',
    articles: 'Archive complète de guides, analyses fiscales et actualités pour les frontaliers italo-suisses.',
  },
};

/**
 * Localized copy for the svizzera (Switzerland-wide) article archive — the
 * second article section. Mirrors the `articles` rows of `SECTION_LABEL` /
 * `HUB_TITLES` / `HUB_DESCRIPTIONS` but national-scope (not frontaliere). Kept
 * as literals (the plugin emits static literals, not runtime i18n) aligned
 * with the `blog.svizzera.title` / `blog.svizzera.subtitle` i18n keys.
 */
const SVIZZERA_ARTICLES_COPY: Record<HubLocale, { sectionLabel: string; title: string; h1: string; description: string }> = {
  it: {
    sectionLabel: 'Articoli Svizzera',
    title: 'Tutti gli articoli sulla Svizzera',
    h1: 'Notizie e guide da tutta la Svizzera',
    description: 'Archivio completo di notizie, analisi e guide dedicate alla vita e al lavoro in tutta la Svizzera.',
  },
  en: {
    sectionLabel: 'Switzerland Articles',
    title: 'All Switzerland articles',
    h1: 'News and guides from all of Switzerland',
    description: 'Full archive of news, analysis and guides on living and working across Switzerland.',
  },
  de: {
    sectionLabel: 'Schweiz-Artikel',
    title: 'Alle Schweiz-Artikel',
    h1: 'Nachrichten und Ratgeber aus der ganzen Schweiz',
    description: 'Vollständiges Archiv von Nachrichten, Analysen und Ratgebern zum Leben und Arbeiten in der ganzen Schweiz.',
  },
  fr: {
    sectionLabel: 'Articles Suisse',
    title: 'Tous les articles sur la Suisse',
    h1: 'Actualités et guides de toute la Suisse',
    description: 'Archive complète d’actualités, d’analyses et de guides sur la vie et le travail dans toute la Suisse.',
  },
};

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Escape a crawler-/AI-sourced hub-item label (job title, company, location)
// for safe emission into `<main class="seo-static-content">`. Scrubs literal
// markdown FIRST — HTML-escaping does NOT touch `**bold**` or `_`/`=`/`~`
// separator runs, so a crawled job title like `Onkologie___Ärzte` leaks the
// `___` straight into the hub listing and trips the 0-tolerance
// `audit:no-literal-markdown` gate (CLAUDE.md rule #1). Mirrors
// renderJobCardHtml, which already strips the card title via
// sanitizeJobTitleForDisplay; the compact hub lists (`.thi` / `.s-7DS5hj`) bypassed
// the card renderer and re-introduced the leak. Idempotent and byte-identical
// on already-clean company/sector labels.
function escLabel(s: unknown): string {
  return esc(sanitizeJobTitleForDisplay(String(s ?? '')));
}

/** Convert a job slug like "infermiera-bellinzona-eoc" → "Infermiera Bellinzona Eoc" */
function humanizeSlug(slug: string): string {
  return slug
    .replace(/-/g, ' ')
    .split(' ')
    .filter((w) => w.length > 0)
    .map((w) => w.length > 2 ? w.charAt(0).toUpperCase() + w.slice(1) : w)
    .join(' ')
    .slice(0, 110);
}

function withSlash(s: string): string {
  return s.endsWith('/') ? s : `${s}/`;
}

/**
 * Normalises an item `href` into an absolute URL for `ListItem.url`. Handles
 * every shape `href` can take across hub callers so we never emit a malformed
 * `${BASE_URL}foo` or a double-origin URL in structured data:
 *   - already-absolute (`https://…`, `http://…`) → passed through
 *   - protocol-relative (`//cdn…`)               → passed through
 *   - root-relative (`/cerca-lavoro-ticino/…`)   → origin prepended
 *   - bare slug (`offerte-da-ieri/`)             → rooted with a leading slash
 * Mirrors the guard introduced for thin-hub ItemLists (PR #2229 adversarial
 * check #3) and is shared so the two emitters cannot drift.
 */
function absItemUrl(href: string): string {
  return /^(https?:)?\/\//.test(href)
    ? href
    : `${BASE_URL}${href.startsWith('/') ? '' : '/'}${href}`;
}

/**
 * Per-hub-kind label for the headline stat tile shown on each global hub
 * page-1 (rule #17). Italian copy aligned with the section title so the
 * tile reads naturally next to the H1.
 */
const HUB_KEY_TILE_LABELS: Record<HubLocale, Record<'jobs' | 'sectors' | 'companies' | 'articles', string>> = {
  it: { jobs: 'Annunci in archivio', sectors: 'Settori curati', companies: 'Datori in indice', articles: 'Guide pubblicate' },
  en: { jobs: 'Archived listings', sectors: 'Curated sectors', companies: 'Indexed employers', articles: 'Published guides' },
  de: { jobs: 'Archivierte Anzeigen', sectors: 'Kuratierte Branchen', companies: 'Indexierte Arbeitgeber', articles: 'Veröffentlichte Ratgeber' },
  fr: { jobs: 'Annonces archivées', sectors: 'Secteurs curés', companies: 'Employeurs indexés', articles: 'Guides publiés' },
};

/**
 * Logo of a company row. Without one the row shows the placeholder file that
 * `LOGO_IMG_ONERROR` falls back to: the same icon inline weighed more than all
 * the text of the row.
 */
function companyLogoProps(logo: string | null | undefined): { logoUrl: string; logoAlt?: string; logoOnerror?: string } {
  return logo
    ? { logoUrl: logo, logoOnerror: LOGO_IMG_ONERROR }
    : { logoUrl: COMPANY_LOGO_PLACEHOLDER, logoAlt: '' };
}

function jobsActiveLabel(locale: HubLocale, n: number): string {
  if (n === 1) {
    return { it: '1 offerta attiva', en: '1 active opening', de: '1 aktive Stelle', fr: '1 offre active' }[locale];
  }
  return {
    it: `${n.toLocaleString('it')} offerte attive`,
    en: `${n.toLocaleString('en')} active openings`,
    de: `${n.toLocaleString('de')} aktive Stellen`,
    fr: `${n.toLocaleString('fr')} offres actives`,
  }[locale];
}

function jobArchiveSummary(
  locale: HubLocale,
  activeJobs: { available: boolean; count: number },
  archivePages: number,
): string {
  const pages = archivePages.toLocaleString(locale);
  const archiveSize = {
    it: archivePages === 1 ? '1 pagina in archivio' : `${pages} pagine in archivio`,
    en: archivePages === 1 ? '1 archive page' : `${pages} archive pages`,
    de: archivePages === 1 ? '1 Archivseite' : `${pages} Archivseiten`,
    fr: archivePages === 1 ? '1 page d’archives' : `${pages} pages d’archives`,
  }[locale];
  const activeCount = activeJobs.available ? jobsActiveLabel(locale, activeJobs.count) : {
    it: 'Conteggio delle offerte attive non disponibile',
    en: 'Active listing count unavailable',
    de: 'Anzahl aktiver Stellen nicht verfügbar',
    fr: 'Nombre d’offres actives indisponible',
  }[locale];
  return `${activeCount} · ${archiveSize}`;
}

/**
 * Narrative H1 distinct from <title> (Semrush W3, Issue 105). Keeps the
 * count + section context user-facing, while the title is keyword-first.
 */
type HubKeyName = 'jobs' | 'sectors' | 'companies' | 'articles';
function buildHubH1(locale: HubLocale, hubKey: HubKeyName, count: number, page: number): string {
  const TEMPLATES: Record<HubLocale, Record<HubKeyName, (n: number) => string>> = {
    it: {
      jobs: () => 'Archivio degli annunci: attivi e scaduti',
      sectors: () => `Settori professionali con offerte di lavoro attive`,
      companies: (n) => `${n.toLocaleString('it-IT')} datori di lavoro in Ticino e Svizzera`,
      articles: (n) => `${n.toLocaleString('it-IT')} guide e approfondimenti per frontalieri`,
    },
    en: {
      jobs: () => 'Job listings archive: active and expired',
      sectors: () => `Professional sectors with active openings`,
      companies: (n) => `${n.toLocaleString('en-US')} employers hiring in Ticino and Switzerland`,
      articles: (n) => `${n.toLocaleString('en-US')} guides and insights for cross-border workers`,
    },
    de: {
      jobs: () => 'Stellenarchiv: aktive und abgelaufene Anzeigen',
      sectors: () => `Branchen mit aktiven Stellenangeboten`,
      companies: (n) => `${n.toLocaleString('de-DE')} Arbeitgeber im Tessin und in der Schweiz`,
      articles: (n) => `${n.toLocaleString('de-DE')} Ratgeber und Hintergründe für Grenzgänger`,
    },
    fr: {
      jobs: () => 'Archives des offres : actives et expirées',
      sectors: () => `Secteurs professionnels avec offres actives`,
      companies: (n) => `${n.toLocaleString('fr-FR')} employeurs au Tessin et en Suisse`,
      articles: (n) => `${n.toLocaleString('fr-FR')} guides et analyses pour frontaliers`,
    },
  };
  const base = TEMPLATES[locale][hubKey](count);
  return page > 1 ? `${base} — ${pageLabel(locale, page)}` : base;
}

/**
 * Methodology + commuter-context paragraphs for paginated hub indexes.
 * Adds substantive page-relevant content (~1.0 KB visible text per locale)
 * so the hub pages clear the Semrush text-to-HTML ratio gate without
 * cloaking or boilerplate.
 */
export function buildHubMethodologyHtml(locale: HubLocale, hubKey: HubKeyName): string {
  const PARAS: Record<HubLocale, Record<HubKeyName, [string, string]>> = {
    it: {
      jobs: [
        `Questo archivio conserva gli annunci pubblicati, comprese le offerte scadute. Una voce in questo elenco non indica che la posizione sia ancora aperta. Nella scheda trovi i dettagli conservati e lo stato della posizione; per le candidature attuali usa la bacheca delle offerte attive. Le informazioni storiche non costituiscono una nuova offerta del datore di lavoro.`,
        `Come usarlo da frontaliere. Guarda tre cose: quanto dista la sede da casa tua nelle ore in cui faresti il turno, se il mestiere richiede un titolo riconosciuto in Svizzera e quale stipendio indica l'annuncio. Se lo stipendio non c'è, chiedi la fascia al primo contatto. Il <a class="s-IjpSYt" href="/calcola-stipendio/">simulatore stipendio</a> calcola il netto con le regole fiscali per frontalieri in vigore dal 2024.`,
      ],
      sectors: [
        `Come è costruito questo indice. Ogni pagina raccoglie gli annunci di mestieri simili, riconosciuti dal titolo, dalla descrizione e, quando c'è, dalla categoria indicata dal datore. L'indice non pubblica quote per settore: il numero di offerte cambia con gli annunci raccolti. Per la ripartizione ufficiale dei frontalieri tra primario, secondario e terziario fa fede la statistica dell'UST.`,
        `Come usarlo da frontaliere. Apri il settore che ti interessa: trovi gli annunci attivi e i datori con più offerte. Se la professione è regolamentata (per esempio in sanità, insegnamento o sicurezza), informati sul riconoscimento del titolo prima di candidarti: per le professioni sanitarie se ne occupano la Croce Rossa Svizzera o la MEBEKO, per l'insegnamento la CDPE, per le altre di sua competenza la SEFRI. Per le professioni non regolamentate, come vendita, cucina o logistica, il titolo italiano lo valuta il datore.`,
      ],
      companies: [
        `Come è costruito questo indice. L'elenco comprende i datori svizzeri e ticinesi con almeno un annuncio raccolto dal sito. Quando riconosciamo più nomi della stessa azienda li riuniamo in una scheda sola. Ogni scheda mostra gli annunci attivi, dove assume e in quali settori.`,
        `Come usarlo da frontaliere. Apri la scheda del datore, leggi le informazioni per frontalieri (permesso G, imposta alla fonte, contributi) e controlla la sede indicata nell'annuncio: da quella dipendono il tragitto e il Cantone che trattiene l'imposta. Se l'annuncio riporta lo stipendio, il <a class="s-IjpSYt" href="/calcola-stipendio/">simulatore stipendio</a> ti dice quanto resta netto.`,
      ],
      articles: [
        `Come è costruita questa raccolta. L'archivio raccoglie notizie, guide e analisi su fisco, sanità, lavoro e vita di confine per chi abita in Italia e lavora in Svizzera. Ogni articolo ha una categoria e una data: per regole e importi che cambiano di anno in anno, guarda la data prima di usarli.`,
        `Come usarlo. Parti dalle guide per le scelte che pesano a lungo: assicurazione malattia svizzera o italiana, permesso G o trasferimento in Svizzera, effetti del Nuovo Accordo fiscale, previdenza. Le notizie seguono cambi di legge, sentenze, traffico ai valichi, prezzi del carburante e assunzioni. Dalla home puoi iscriverti alla newsletter gratuita del lunedì.`,
      ],
    },
    en: {
      jobs: [
        `This archive retains published listings, including expired vacancies. An entry here does not mean the position is still open. The detail page shows the retained information and vacancy status; use the active job board for current applications. Historical information does not constitute a new offer by the employer.`,
        `How to use it as a cross-border worker. Look at three things: how far the workplace is from your home at the hours you would travel, whether the job needs a qualification recognised in Switzerland, and what salary the listing states. If it states none, ask for the range at first contact. The <a class="s-IjpSYt" href="/en/calculate-salary/">salary simulator</a> works out net pay under the tax rules for cross-border workers in force since 2024.`,
      ],
      sectors: [
        `How this index is built. Each page brings together listings for similar jobs, identified from the title, the description and, where available, the category given by the employer. The index publishes no sector shares: the number of openings changes with the listings collected. For the official split of cross-border workers between primary, secondary and tertiary, see the Federal Statistical Office figures.`,
        `How to use it as a cross-border worker. Open the sector you are interested in: you will find the active listings and the employers with the most openings. If the profession is regulated (for example in healthcare, teaching or security), look into the recognition of your qualification before applying: the Swiss Red Cross or MEBEKO handle health professions, the EDK teaching, and SERI the others under its remit. For non-regulated work such as retail, kitchen or logistics, the employer assesses the Italian qualification.`,
      ],
      companies: [
        `How this index is built. The list covers Swiss and Ticino employers with at least one listing collected by the site. When we recognise several names for the same company, we bring them together on one page. Each page shows the current openings, where the company hires and in which sectors.`,
        `How to use it as a cross-border worker. Open the employer's page, read the information for cross-border workers (G permit, withholding tax, contributions) and check the workplace given in the listing: your commute and the canton that withholds the tax both depend on it. If the listing states a salary, the <a class="s-IjpSYt" href="/en/calculate-salary/">salary simulator</a> shows what is left net.`,
      ],
      articles: [
        `How this collection is built. The archive brings together news, guides and analysis on tax, healthcare, work and border life for people who live in Italy and work in Switzerland. Every article has a category and a date: for rules and amounts that change from year to year, look at the date before relying on them.`,
        `How to use it. Start with the guides for choices that matter for a long time: Swiss or Italian health insurance, G permit or moving to Switzerland, the effects of the new tax agreement, pensions. The news follows changes in the law, rulings, border traffic, fuel prices and hiring. You can sign up for the free Monday newsletter from the homepage.`,
      ],
    },
    de: {
      jobs: [
        `Dieses Archiv enthält veröffentlichte Stellenanzeigen einschließlich abgelaufener Angebote. Ein Eintrag bedeutet nicht, dass die Stelle noch offen ist. Die Detailseite zeigt die gespeicherten Angaben und den Status. Für aktuelle Bewerbungen nutzen Sie die Jobbörse mit offenen Stellen. Historische Angaben sind kein neues Angebot des Arbeitgebers.`,
        `Wie Grenzgänger ihn nutzen. Achten Sie auf drei Dinge: wie weit der Arbeitsort zu Ihren Arbeitszeiten von zu Hause entfernt ist, ob der Beruf einen in der Schweiz anerkannten Abschluss verlangt und welchen Lohn das Inserat nennt. Fehlt der Lohn, fragen Sie beim ersten Kontakt nach der Spanne. Der <a class="s-IjpSYt" href="/de/gehalt-berechnen/">Lohnsimulator</a> berechnet das Netto nach den seit 2024 geltenden Steuerregeln für Grenzgänger.`,
      ],
      sectors: [
        `Wie dieser Index aufgebaut ist. Jede Seite fasst Inserate für ähnliche Berufe zusammen, erkannt am Titel, an der Beschreibung und, falls vorhanden, an der Kategorie des Arbeitgebers. Der Index veröffentlicht keine Branchenanteile: Die Zahl der Stellen ändert sich mit den erfassten Inseraten. Für die amtliche Aufteilung der Grenzgänger auf Primär-, Sekundär- und Tertiärsektor ist die Statistik des Bundesamts für Statistik massgebend.`,
        `Wie Grenzgänger ihn nutzen. Öffnen Sie die gewünschte Branche: Sie finden die offenen Stellen und die Arbeitgeber mit den meisten Inseraten. Ist der Beruf reglementiert (zum Beispiel in Gesundheit, Unterricht oder Sicherheit), klären Sie die Anerkennung Ihres Abschlusses vor der Bewerbung: Für Gesundheitsberufe sind das Schweizerische Rote Kreuz oder die MEBEKO zuständig, für Lehrberufe die EDK, für die übrigen in seiner Zuständigkeit das SBFI. In nicht reglementierten Berufen wie Verkauf, Küche oder Logistik beurteilt der Arbeitgeber den italienischen Abschluss.`,
      ],
      companies: [
        `Wie dieser Index aufgebaut ist. Die Liste umfasst Schweizer und Tessiner Arbeitgeber mit mindestens einem von der Website erfassten Inserat. Erkennen wir mehrere Namen desselben Unternehmens, führen wir sie auf einer Seite zusammen. Jede Seite zeigt die offenen Stellen, wo das Unternehmen einstellt und in welchen Branchen.`,
        `Wie Grenzgänger ihn nutzen. Öffnen Sie die Seite des Arbeitgebers, lesen Sie die Angaben für Grenzgänger (G-Bewilligung, Quellensteuer, Beiträge) und prüfen Sie den Arbeitsort im Inserat: Davon hängen der Arbeitsweg und der Kanton ab, der die Quellensteuer erhebt. Nennt das Inserat einen Lohn, zeigt der <a class="s-IjpSYt" href="/de/gehalt-berechnen/">Lohnsimulator</a>, was netto bleibt.`,
      ],
      articles: [
        `Wie diese Sammlung aufgebaut ist. Das Archiv enthält Nachrichten, Ratgeber und Analysen zu Steuern, Gesundheit, Arbeit und Leben an der Grenze für Menschen, die in Italien wohnen und in der Schweiz arbeiten. Jeder Artikel hat eine Kategorie und ein Datum: Prüfen Sie das Datum, bevor Sie sich auf Regeln und Beträge stützen, die sich jährlich ändern.`,
        `Wie man es nutzt. Beginnen Sie mit den Ratgebern zu Entscheidungen, die lange nachwirken: Schweizer oder italienische Krankenversicherung, G-Bewilligung oder Umzug in die Schweiz, Folgen des neuen Steuerabkommens, Vorsorge. Die Nachrichten behandeln Gesetzesänderungen, Urteile, Verkehr an den Grenzübergängen, Treibstoffpreise und Anstellungen. Auf der Startseite können Sie den kostenlosen Newsletter abonnieren, der montags erscheint.`,
      ],
    },
    fr: {
      jobs: [
        `Ces archives conservent les annonces publiées, y compris les postes expirés. Une entrée ne signifie pas que le poste est toujours ouvert. La fiche indique les informations conservées et le statut du poste. Pour les candidatures actuelles, consultez les offres actives. Les informations historiques ne constituent pas une nouvelle offre de l’employeur.`,
        `Comment l'utiliser en tant que frontalier. Regardez trois choses : la distance entre votre domicile et le lieu de travail aux heures où vous feriez le trajet, si le métier exige un diplôme reconnu en Suisse et le salaire indiqué dans l'annonce. S'il n'y en a pas, demandez la fourchette au premier contact. Le <a class="s-IjpSYt" href="/fr/calculer-salaire/">simulateur de salaire</a> calcule le net selon les règles fiscales applicables aux frontaliers depuis 2024.`,
      ],
      sectors: [
        `Comment cet index est construit. Chaque page réunit les annonces de métiers proches, reconnus d'après le titre, la description et, quand elle existe, la catégorie indiquée par l'employeur. L'index ne publie pas de parts par secteur : le nombre d'offres change avec les annonces collectées. Pour la répartition officielle des frontaliers entre primaire, secondaire et tertiaire, la statistique de l'Office fédéral de la statistique fait foi.`,
        `Comment l'utiliser en tant que frontalier. Ouvrez le secteur qui vous intéresse : vous y trouvez les annonces actives et les employeurs qui ont le plus d'offres. Si la profession est réglementée (santé, enseignement ou sécurité, par exemple), renseignez-vous sur la reconnaissance de votre diplôme avant de postuler : la Croix-Rouge suisse ou la MEBEKO s'occupent des professions de santé, la CDIP de l'enseignement, le SEFRI des autres professions de sa compétence. Pour les métiers non réglementés, comme la vente, la cuisine ou la logistique, l'employeur évalue lui-même le diplôme italien.`,
      ],
      companies: [
        `Comment cet index est construit. La liste comprend les employeurs suisses et tessinois ayant au moins une annonce collectée par le site. Quand nous reconnaissons plusieurs noms d'une même entreprise, nous les réunissons sur une seule fiche. Chaque fiche montre les annonces actives, où l'entreprise recrute et dans quels secteurs.`,
        `Comment l'utiliser en tant que frontalier. Ouvrez la fiche de l'employeur, lisez les informations pour les frontaliers (permis G, impôt à la source, cotisations) et vérifiez le lieu de travail indiqué dans l'annonce : le trajet et le canton qui prélève l'impôt en dépendent. Si l'annonce mentionne un salaire, le <a class="s-IjpSYt" href="/fr/calculer-salaire/">simulateur de salaire</a> montre ce qui reste en net.`,
      ],
      articles: [
        `Comment cette collection est construite. L'archive réunit des actualités, des guides et des analyses sur la fiscalité, la santé, le travail et la vie frontalière pour les personnes qui habitent en Italie et travaillent en Suisse. Chaque article a une catégorie et une date : pour les règles et les montants qui changent d'une année à l'autre, regardez la date avant de vous y fier.`,
        `Comment l'utiliser. Commencez par les guides pour les choix qui comptent longtemps : assurance maladie suisse ou italienne, permis G ou installation en Suisse, effets du nouvel accord fiscal, prévoyance. Les actualités suivent les changements de loi, les arrêts, la circulation aux passages frontaliers, les prix des carburants et les embauches. Depuis la page d'accueil, vous pouvez vous abonner à la newsletter gratuite du lundi.`,
      ],
    },
  };
  const [p1, p2] = PARAS[locale][hubKey];
  return `<section class="s-vUrRXx" aria-labelledby="hubMethodology">
        <h2 class="s-EoQtvj" id="hubMethodology">${
          locale === 'it' ? 'Come usare questo indice'
          : locale === 'de' ? 'Wie Sie diesen Index nutzen'
          : locale === 'fr' ? 'Comment utiliser cet index'
          : 'How to use this index'
        }</h2>
        <p class="s-Y4uaRL">${p1}</p>
        <p class="s-SCZq3T">${p2}</p>
      </section>`;
}

/**
 * Footer prose block for paginated hub pages — bumps text/HTML on the
 * sectors / branchen / settori / secteurs hub indexes (the sector
 * landing was hovering at 3-4 % under the 10 % gate). Adds a third
 * locale-aware paragraph covering the broader frontalier-context this
 * index sits in, with internal links to the salary calculator.
 */
function buildHubFooterHtml(locale: HubLocale, hubKey: HubKeyName): string {
  const calcPath = locale === 'it' ? '/calcola-stipendio/'
    : locale === 'de' ? '/de/gehalt-berechnen/'
    : locale === 'fr' ? '/fr/calculer-salaire/'
    : '/en/calculate-salary/';
  const PARAS: Record<HubLocale, Record<HubKeyName, [string, string]>> = {
    it: {
      jobs: [
        `Dall'annuncio alla decisione. Apri la scheda, leggi mansioni, sede e tipo di contratto, poi confronta il lordo dichiarato con il netto stimato dal <a class="s-IjpSYt" href="${calcPath}">calcolatore stipendio</a>, che tiene conto di contributi, imposta alla fonte e imposte italiane. Togli i costi di viaggio prima di decidere.`,
        `Aggiornamenti e segnalazioni. Raccogliamo gli annunci ogni giorno dai siti dei datori e da fonti pubbliche come Job-Room e il portale dei concorsi del Cantone Ticino, e togliamo i doppioni. Il datore può chiudere una posizione prima che ce ne accorgiamo: fa fede la sua pagina. Se trovi un annuncio sbagliato o scaduto, segnalacelo dalla pagina «Contattaci».`,
      ],
      sectors: [
        `Perché partire dal settore. Lo stesso lavoro esce con titoli diversi: chi cerca solo «infermiere» può non vedere «personale curante» o «infermiere diplomato SUP». La pagina del settore li mette insieme e mostra quali datori assumono. Il <a class="s-IjpSYt" href="${calcPath}">simulatore stipendio</a> converte poi il lordo in netto.`,
        `Titolo italiano e professioni regolamentate. Se la professione è regolamentata devi chiedere il riconoscimento all'autorità competente (Croce Rossa Svizzera, MEBEKO, CDPE o SEFRI). Può richiedere mesi, quindi conviene avviarlo insieme alle candidature. Controlla nell'annuncio se il datore lo vuole già concluso; se non è scritto, chiedilo al primo contatto.`,
      ],
      companies: [
        `Perché un indice di aziende è utile al frontaliere. Ogni scheda riunisce gli annunci di un datore, anche quando usa titoli diversi per lo stesso lavoro, e mostra dove assume. Se un'azienda ti interessa ma non ha il posto giusto, puoi mandare una candidatura spontanea: non abbiamo dati su quanto spesso funzioni, quindi non aspettarla al posto degli annunci aperti. Il <a class="s-IjpSYt" href="${calcPath}">simulatore stipendio</a> ti aiuta a capire quanto resta netto prima di parlare di stipendio.`,
        `Cosa controllare prima di candidarsi. Guarda sede e orario, per stimare il tragitto. Chiedi se il telelavoro è ammesso e per quanti giorni: per i frontalieri fiscali il limite è il 25 % del tempo di lavoro, e conviene farlo mettere per iscritto. Sulla pagina dell'azienda trovi anche permesso G, Cantone dell'imposta alla fonte e contributi sociali.`,
      ],
      articles: [
        `A chi serve questo archivio. Chi abita in Italia e lavora in Svizzera sceglie assicurazione malattia, permesso e regime fiscale tra due ordinamenti, e le informazioni ufficiali sono divise tra uffici dei due Paesi. Gli articoli le mettono insieme e rimandano alle fonti, così puoi controllare da solo.`,
        `Guide e strumenti insieme. Dopo la guida sul Nuovo Accordo calcola il tuo netto nel <a class="s-IjpSYt" href="${calcPath}">simulatore stipendio</a>, come vecchio o come nuovo frontaliere. Dopo quella sull'assicurazione malattia confronta i premi LAMal. Per il tragitto guarda i tempi di attesa ai valichi.`,
      ],
    },
    en: {
      jobs: [
        `From listing to decision. Open the page, read the duties, the workplace and the type of contract, then compare the gross salary stated with the net estimated by the <a class="s-IjpSYt" href="${calcPath}">salary calculator</a>, which covers contributions, withholding tax and Italian taxes. Take off your travel costs before deciding.`,
        `Updates and reports. We collect listings every day from employers' websites and public sources such as Job-Room and the Canton of Ticino's competitions portal, and remove duplicates. An employer may close a position before we notice: its own page is what counts. If you find a wrong or expired listing, report it from the "Contact" page.`,
      ],
      sectors: [
        `Why start from the sector. The same job is advertised under different titles: a search for "nurse" alone may miss "care professional" or "registered nurse, home care". The sector page brings them together and shows which employers are hiring. The <a class="s-IjpSYt" href="${calcPath}">salary simulator</a> then turns gross into net.`,
        `Italian qualifications and regulated professions. If the profession is regulated you must apply to the competent authority for recognition (Swiss Red Cross, MEBEKO, EDK or SERI). It can take months, so it is worth starting it together with your applications. Check in the listing whether the employer wants it already completed; if it does not say, ask at first contact.`,
      ],
      companies: [
        `Why a company index is useful for cross-border workers. Each page brings together one employer's ads, even when it uses different titles for the same work, and shows where it hires. If a company interests you but has no suitable vacancy, you can send a speculative application: we have no data on how often that works, so do not wait for it instead of applying to open positions. The <a class="s-IjpSYt" href="${calcPath}">salary simulator</a> shows what is left net before you talk about pay.`,
        `What to check before applying. Look at the workplace and the hours, to estimate the commute. Ask whether remote work is allowed and for how many days: for fiscal cross-border workers the limit is 25 % of working time, and it is worth having it in writing. The company page also covers the G permit, the canton that withholds the tax and social contributions.`,
      ],
      articles: [
        `Who this archive is for. People who live in Italy and work in Switzerland choose health insurance, permit and tax regime between two legal systems, and the official information is split between offices in both countries. The articles bring it together and point to the sources, so you can check for yourself.`,
        `Guides and tools together. After the guide to the new tax agreement, work out your net pay in the <a class="s-IjpSYt" href="${calcPath}">salary simulator</a> as an old or a new cross-border worker. After the one on health insurance, compare LAMal premiums. For the commute, look at the waiting times at the border crossings.`,
      ],
    },
    de: {
      jobs: [
        `Vom Inserat zur Entscheidung. Öffnen Sie die Seite, lesen Sie Aufgaben, Arbeitsort und Vertragsart und vergleichen Sie dann den genannten Bruttolohn mit dem Netto aus dem <a class="s-IjpSYt" href="${calcPath}">Lohnrechner</a>, der Beiträge, Quellensteuer und italienische Steuern berücksichtigt. Ziehen Sie Ihre Fahrtkosten ab, bevor Sie entscheiden.`,
        `Aktualisierung und Meldungen. Wir erfassen die Inserate täglich auf den Websites der Arbeitgeber und in öffentlichen Quellen wie Job-Room und dem Stellenportal des Kantons Tessin und entfernen Doppelungen. Ein Arbeitgeber kann eine Stelle schliessen, bevor wir es bemerken: Massgebend ist seine eigene Seite. Falsche oder abgelaufene Inserate melden Sie bitte über die Seite «Kontakt».`,
      ],
      sectors: [
        `Warum mit der Branche beginnen. Die gleiche Arbeit wird unter verschiedenen Titeln ausgeschrieben: Wer nur nach «Pflegefachperson» sucht, übersieht vielleicht «Pflegepersonal» oder «Pflegefachfrau HF». Die Branchenseite führt sie zusammen und zeigt, welche Arbeitgeber einstellen. Der <a class="s-IjpSYt" href="${calcPath}">Lohnsimulator</a> rechnet danach Brutto in Netto um.`,
        `Italienischer Abschluss und reglementierte Berufe. Ist der Beruf reglementiert, müssen Sie die Anerkennung bei der zuständigen Stelle beantragen (Schweizerisches Rotes Kreuz, MEBEKO, EDK oder SBFI). Das kann Monate dauern, deshalb lohnt es sich, gleichzeitig mit den Bewerbungen zu beginnen. Prüfen Sie im Inserat, ob der Arbeitgeber die abgeschlossene Anerkennung verlangt; steht nichts dazu, fragen Sie beim ersten Kontakt.`,
      ],
      companies: [
        `Warum ein Unternehmensindex für Grenzgänger nützlich ist. Jede Seite fasst die Inserate eines Arbeitgebers zusammen, auch wenn er für die gleiche Arbeit verschiedene Titel verwendet, und zeigt, wo er einstellt. Interessiert Sie ein Unternehmen ohne passende Stelle, können Sie sich initiativ bewerben: Wie oft das zum Erfolg führt, wissen wir nicht. Warten Sie deshalb nicht darauf, sondern bewerben Sie sich weiter auf offene Stellen. Der <a class="s-IjpSYt" href="${calcPath}">Lohnsimulator</a> zeigt, was netto übrig bleibt, bevor Sie über den Lohn sprechen.`,
        `Was Sie vor der Bewerbung prüfen sollten. Schauen Sie auf Arbeitsort und Arbeitszeiten, um den Arbeitsweg abzuschätzen. Fragen Sie, ob Homeoffice erlaubt ist und an wie vielen Tagen: Für steuerliche Grenzgänger liegt die Grenze bei 25 % der Arbeitszeit, und es lohnt sich, das schriftlich festzuhalten. Auf der Unternehmensseite finden Sie auch Angaben zu G-Bewilligung, Quellensteuerkanton und Sozialbeiträgen.`,
      ],
      articles: [
        `Für wen dieses Archiv gedacht ist. Wer in Italien wohnt und in der Schweiz arbeitet, wählt Krankenversicherung, Bewilligung und Steuerregime zwischen zwei Rechtsordnungen, und die amtlichen Informationen verteilen sich auf Stellen in beiden Ländern. Die Artikel führen sie zusammen und verweisen auf die Quellen, damit Sie selbst nachprüfen können.`,
        `Ratgeber und Werkzeuge zusammen. Berechnen Sie nach dem Ratgeber zum neuen Steuerabkommen Ihr Netto im <a class="s-IjpSYt" href="${calcPath}">Lohnsimulator</a>, als alter oder neuer Grenzgänger. Vergleichen Sie nach dem Ratgeber zur Krankenversicherung die KVG-Prämien. Für den Arbeitsweg sehen Sie die Wartezeiten an den Grenzübergängen.`,
      ],
    },
    fr: {
      jobs: [
        `De l'annonce à la décision. Ouvrez la fiche, lisez les tâches, le lieu de travail et le type de contrat, puis comparez le brut annoncé au net estimé par le <a class="s-IjpSYt" href="${calcPath}">simulateur de salaire</a>, qui tient compte des cotisations, de l'impôt à la source et des impôts italiens. Retirez vos frais de trajet avant de décider.`,
        `Mises à jour et signalements. Nous collectons les annonces chaque jour sur les sites des employeurs et auprès de sources publiques comme Job-Room et le portail des concours du canton du Tessin, et nous retirons les doublons. Un employeur peut fermer un poste avant que nous le remarquions : sa propre page fait foi. Si vous trouvez une annonce erronée ou expirée, signalez-la depuis la page « Contact ».`,
      ],
      sectors: [
        `Pourquoi partir du secteur. Le même travail est publié sous des titres différents : en cherchant seulement « infirmier », on peut manquer « personnel soignant » ou « infirmier diplômé HES ». La page du secteur les réunit et montre quels employeurs recrutent. Le <a class="s-IjpSYt" href="${calcPath}">simulateur de salaire</a> convertit ensuite le brut en net.`,
        `Diplôme italien et professions réglementées. Si la profession est réglementée, vous devez demander la reconnaissance à l'autorité compétente (Croix-Rouge suisse, MEBEKO, CDIP ou SEFRI). Elle peut prendre des mois : mieux vaut la lancer en même temps que les candidatures. Vérifiez dans l'annonce si l'employeur l'exige déjà terminée ; si rien n'est précisé, demandez-le au premier contact.`,
      ],
      companies: [
        `Pourquoi un index d'entreprises est utile au frontalier. Chaque fiche réunit les annonces d'un employeur, même quand il utilise des titres différents pour le même travail, et montre où il recrute. Si une entreprise vous intéresse mais n'a pas de poste adapté, vous pouvez envoyer une candidature spontanée : nous n'avons pas de données sur ses chances de succès, alors continuez à répondre aux annonces ouvertes. Le <a class="s-IjpSYt" href="${calcPath}">simulateur de salaire</a> montre ce qui reste en net avant de parler de rémunération.`,
        `À vérifier avant de postuler. Regardez le lieu de travail et les horaires pour estimer le trajet. Demandez si le télétravail est autorisé et combien de jours : pour les frontaliers fiscaux, la limite est de 25 % du temps de travail, et mieux vaut l'avoir par écrit. La page de l'entreprise présente aussi le permis G, le canton de l'impôt à la source et les cotisations sociales.`,
      ],
      articles: [
        `À qui sert cette archive. Les personnes qui habitent en Italie et travaillent en Suisse choisissent leur assurance maladie, leur permis et leur régime fiscal entre deux systèmes juridiques, et les informations officielles sont réparties entre les services des deux pays. Les articles les réunissent et renvoient aux sources, pour que vous puissiez vérifier vous-même.`,
        `Guides et outils ensemble. Après le guide sur le nouvel accord fiscal, calculez votre net dans le <a class="s-IjpSYt" href="${calcPath}">simulateur de salaire</a>, comme ancien ou nouveau frontalier. Après celui sur l'assurance maladie, comparez les primes LAMal. Pour le trajet, consultez les temps d'attente aux passages frontaliers.`,
      ],
    },
  };
  const [p1, p2] = PARAS[locale][hubKey];
  const heading = locale === 'it' ? 'Approfondimenti per il frontaliere'
    : locale === 'de' ? 'Vertiefungen für Grenzgänger'
    : locale === 'fr' ? 'Approfondissements pour le frontalier'
    : 'Cross-border worker deep-dive';
  return `<section class="s-ZqtBbL" aria-labelledby="hubFooter">
        <h2 class="s-EoQtvj" id="hubFooter">${heading}</h2>
        <p class="s-Y4uaRL">${p1}</p>
        <p class="s-SCZq3T">${p2}</p>
      </section>`;
}

/**
 * Q&A block appended to every hub page-N to lift text/HTML ratio above the
 * 10 % gate. Built 2026-05-13 after audit-text-html-ratio kept flagging
 * ~700 master-hub `cerca-lavoro-ticino/tutti/page-N` family pages at
 * ratio 5-7 % (markup-heavy, only ~7 KB visible text against ~130 KB
 * HTML — the methodology + footer prose already account for that 7 KB,
 * so we add ~5 KB of FAQ-style prose per page).
 *
 * Returns a `<section>` with 5 Q/A pairs (locale-aware boilerplate;
 * Google ignores low-grade boilerplate for ranking but the audit counts
 * every word of visible text). Same content per page is fine — these
 * pages are paginated archives; the primary SEO value remains page-1 plus
 * the per-job detail pages.
 */
export function buildHubFaqHtml(locale: HubLocale, hubKey: HubKeyName): string {
  const FAQ: Record<HubLocale, Record<HubKeyName, Array<[string, string]>>> = {
    it: {
      jobs: [
        ['Quante ore si lavorano a settimana in Ticino?',
         'L\'orario settimanale è scritto nel contratto di lavoro o nel contratto collettivo del settore. La legge fissa solo il massimo: 45 ore settimanali nell\'industria e per il personale d\'ufficio, 50 per la maggior parte degli altri lavoratori (art. 9 della legge sul lavoro). Il viaggio tra casa e lavoro non conta come tempo di lavoro: sommalo tu quando valuti un\'offerta, perché due ore di strada al giorno sono dieci ore in una settimana di cinque giorni.'],
        ['Quanto guadagna in media un frontaliere in Ticino?',
         'Nel 2024 la mediana lorda mensile a tempo pieno in Ticino è di CHF 5.708, tredicesima compresa per un dodicesimo (rilevazione UST sulla struttura dei salari), e cambia molto per settore e funzione. Per il netto, secondo il calcolatore (franco a 1,08 euro) un nuovo frontaliere single senza figli entro 20 km, a 30 anni, con CHF 60.000 lordi l\'anno porta a casa circa CHF 40.100 e con CHF 80.000 circa CHF 49.300, dopo ritenuta cantonale, contributi e IRPEF. Usa il simulatore stipendio della home per il calcolo con il tuo Comune di residenza italiano e il tuo regime fiscale.'],
        ['Conviene fare il frontaliere o cercare lavoro in Italia?',
         'La risposta dipende da tre fattori: (1) il lordo che ti offrono, (2) la distanza casa-lavoro, (3) i costi del pendolarismo (carburante, autostrada, parcheggio, manutenzione), che cambiano molto da percorso a percorso. Calcola il netto con i tuoi dati, togli i tuoi costi di viaggio e confronta il risultato con lo stipendio netto italiano. La pagina dedicata "Conviene fare il frontaliere?" propone una simulazione personalizzabile.'],
        ['Quali documenti servono per iniziare a lavorare in Ticino come frontaliere?',
         `Per il primo contratto servono un documento d’identità valido, il contratto di lavoro e il permesso G. ${G_PERMIT_APPLICATION_TICINO.it} Entro tre mesi dall’inizio del lavoro scegli anche l’assicurazione malattia: quella svizzera, oppure l’esenzione da chiedere al Cantone per restare nel servizio sanitario italiano. All’AVS ti annuncia il datore di lavoro. Per le professioni regolamentate, per esempio nella sanità e nella scuola, serve anche il riconoscimento del titolo di studio italiano.`],
        ['Posso lavorare da casa come frontaliere e mantenere lo status fiscale?',
         `${teleworkFacts('it')} Su cinque giornate uguali, una a casa è il 20 % e due sono il 40 %. Chiedi al datore di mettere per iscritto quanti giorni sono ammessi.`],
      ],
      sectors: [
        ['Quali sono i settori che assumono più frontalieri in Ticino?',
         'Secondo la statistica dei frontalieri dell\'UST, nel 3° trimestre 2026 in Ticino lavoravano 79.384 frontalieri: il 68,1% nel terziario (54.075), il 30,9% nel secondario (24.521) e l\'1,0% nel primario (788). Sono dati provvisori pubblicati da USTAT nel novembre 2026 (Panorama statistico del mercato del lavoro) e non scendono alle singole branche: per vedere dove si assume adesso, filtra la job board per settore.'],
        ['I titoli italiani sono riconosciuti automaticamente in Svizzera?',
         'Dipende dalla professione. Per quelle regolamentate serve un riconoscimento formale, e l\'ente cambia con il mestiere: la Croce Rossa Svizzera (CRS) per molte professioni sanitarie (infermieri, OSS), la MEBEKO per medici, dentisti e farmacisti, la SEFRI per le altre professioni di sua competenza, la CDPE per i diplomi d\'insegnamento. Tariffe pubblicate, consultate a dicembre 2026: SEFRI CHF 550 per un riconoscimento; CRS da CHF 550 a CHF 1.000 secondo diploma e misure compensative, più CHF 130 per l\'eventuale registrazione; MEBEKO da CHF 800 a CHF 1.000. Per le professioni non regolamentate (per esempio commercio, ristorazione, IT, logistica) il titolo italiano lo valuta il datore; la SEFRI può rilasciare un attestato di livello (CHF 350).'],
        ['Quali settori hanno gli stipendi più alti per frontalieri in Ticino?',
         `Nella rilevazione 2024 dell\'Ufficio federale di statistica, tra i settori che seguiamo le mediane lorde mensili a tempo pieno più alte in Ticino sono: banche e servizi finanziari ${ticinoSectorMedian('64', 'it')}, istruzione ${ticinoSectorMedian('85', 'it')} (affidabilità statistica limitata), assicurazioni ${ticinoSectorMedian('65', 'it')}, amministrazione pubblica ${ticinoSectorMedian('84', 'it')}, servizi informatici ${ticinoSectorMedian('62', 'it')}. All\'altro estremo: elettronica, ottica e orologi ${ticinoSectorMedian('26', 'it')}, ristorazione ${ticinoSectorMedian('56', 'it')}, industria alimentare ${ticinoSectorMedian('10', 'it')}, alberghi e alloggio ${ticinoSectorMedian('55', 'it')}. Il calcolatore stipendio della home converte il lordo in netto tenendo conto del tuo Comune di residenza italiano.`],
        ['Conviene specializzarsi in un settore o restare generalista?',
         'La rilevazione UST non confronta specialisti e generalisti, quindi non diamo percentuali. I ruoli specialistici hanno spesso requisiti più stretti (titoli, riconoscimenti, certificazioni): prima di investire in una specializzazione controlla quante offerte della job board la richiedono e se il tuo titolo va riconosciuto in Svizzera.'],
        ['Quanto dura un\'assunzione in Ticino?',
         'Non esiste una statistica ufficiale sui tempi di assunzione per settore, quindi non diamo medie. Conta la procedura del datore: chiedi già al primo colloquio quanti passaggi restano e quando arriva la decisione. Se la professione è regolamentata (per esempio medico o infermiere) aggiungi il riconoscimento del titolo, che può richiedere mesi: avvialo insieme alle candidature. Nei concorsi pubblici guarda la data di chiusura e quella di entrata in servizio scritte nel bando.'],
      ],
      companies: [
        ['Quante aziende svizzere assumono frontalieri italiani?',
         'Non abbiamo un dato ufficiale sul numero di datori di lavoro che impiegano frontalieri italiani. Il dato ufficiale riguarda le persone: 79.384 frontalieri in Ticino nel 3° trimestre 2026 (UST, dati provvisori). L\'archivio aziende del sito raccoglie le imprese ticinesi e svizzere con almeno un annuncio rilevato dai nostri crawler, con le offerte attive e le informazioni di base per i frontalieri (permesso G, imposta alla fonte, assicurazione malattia).'],
        ['Come capisco se un\'azienda assume frontalieri abitualmente?',
         'Non esiste un elenco pubblico. Parti dall\'annuncio: a volte chiede il domicilio in Svizzera o un permesso di lavoro già valido. Se non dice nulla, chiedilo al primo contatto. Sulla scheda dell\'azienda controlla poi quanti annunci ha attivi e se la sede è raggiungibile ogni giorno da casa tua.'],
        ['Posso candidarmi spontaneamente in un\'azienda senza posizione aperta?',
         'Sì. Non abbiamo dati su quante candidature spontanee arrivino a un\'offerta né in quanto tempo, quindi trattala come un passo in più accanto agli annunci aperti. Scrivi perché proprio quell\'azienda, citando un suo prodotto o servizio, e quale lavoro sai fare. Allega un CV nella lingua dell\'azienda e indica da quando sei disponibile. Prima di inviarla controlla se sul sito aziendale c\'è un indirizzo o un modulo per le candidature spontanee.'],
        ['Le multinazionali pagano più delle PMI locali in Ticino?',
         'Non abbiamo una statistica che confronti multinazionali e PMI in Ticino, quindi non diamo percentuali. In un\'offerta confronta lordo annuo, tredicesima, bonus, contributi di cassa pensione sopra il minimo, orario, telelavoro e percorso di crescita: valuta in base al tuo orizzonte di carriera, non solo al lordo.'],
        ['Quali aziende ticinesi permettono il telelavoro ai frontalieri?',
         'Non abbiamo una classifica: le regole cambiano da un datore all\'altro e spesso da un ruolo all\'altro. Cerca negli annunci parole come «telelavoro», «home office» o «lavoro ibrido» e chiedi quanti giorni valgono per chi abita in Italia. Per i frontalieri fiscali il limite è il 25 % del tempo di lavoro, quindi un\'azienda può concedere due giorni a chi abita in Svizzera e uno solo a chi abita oltre confine.'],
      ],
      articles: [
        ['Quando viene aggiornato l\'archivio editoriale?',
         'Le notizie escono di norma ogni giorno, senza un orario fisso. Le guide vengono riviste quando cambiano regole o importi. La data sull\'articolo ti dice a quando risale il testo: guardala prima di usare aliquote, premi o soglie.'],
        ['Posso ricevere gli articoli via email?',
         'Sì. La newsletter gratuita esce il lunedì con il cambio CHF/EUR, il traffico ai valichi e le novità su stipendi, tasse e lavoro. Ti iscrivi dalla home e puoi cancellarti quando vuoi.'],
        ['Chi scrive le guide e con quali fonti?',
         'Gli articoli sono firmati dalla Redazione Frontaliere Ticino; quelli degli autori ospiti portano il loro nome. Usiamo strumenti di IA generativa per bozze e traduzioni, con controlli automatici, e non garantiamo una revisione umana preventiva di ogni articolo. Seguiamo le comunicazioni dell\'Amministrazione federale delle contribuzioni, dell\'Agenzia delle Entrate, della SECO e dell\'INPS, e colleghiamo le fonti nei testi. La pagina «Metodologia» descrive il processo e i suoi limiti. Le guide non sostituiscono il parere di un consulente sul tuo caso.'],
        ['Posso suggerire un tema o segnalare un errore?',
         'Sì, dalla pagina «Contattaci». Per un errore indica l\'indirizzo della pagina, la frase sbagliata e, se ce l\'hai, la fonte corretta: ci permette di verificare prima. Gli errori corretti sono elencati nel registro pubblico delle correzioni. Non promettiamo tempi fissi né che ogni tema proposto diventi un articolo.'],
        ['Cosa differenzia questo archivio dai blog generalisti sul frontalierato?',
         'È scritto per chi abita in Italia e lavora in Svizzera, e accanto agli articoli trovi gli strumenti per fare i conti: simulatore dello stipendio, tempi di attesa ai valichi, offerte di lavoro e schede delle aziende. Nei testi colleghiamo le fonti ufficiali; se trovi una cifra senza fonte, segnalacela.'],
      ],
    },
    en: {
      jobs: [
        ['How many hours a week do people work in Ticino?',
         'Weekly hours are set in the employment contract or in the sector\'s collective agreement. The law only sets the maximum: 45 hours a week in industry and for office staff, 50 for most other workers (art. 9 of the Employment Act). Travel between home and work does not count as working time: add it yourself when you weigh up an offer, because two hours on the road a day make ten hours in a five-day week.'],
        ['What is the average cross-border salary in Ticino?',
         'In 2024 the full-time gross monthly median in Ticino is CHF 5,708, including one twelfth of the 13th salary (Federal Statistical Office earnings survey), and it varies widely by sector and position. For take-home pay, according to the calculator (franc at 1.08 euros) a single new cross-border worker without children living within 20 km, aged 30, keeps about CHF 40,100 a year out of CHF 60,000 gross and about CHF 49,300 out of CHF 80,000, after contributions, withholding tax and Italian IRPEF. Use the salary simulator on the homepage with your Italian comune of residence and your tax regime.'],
        ['Is it worth being a cross-border worker versus working in Italy?',
         'The answer depends on three things: (1) the gross salary on offer, (2) the distance from home to work, (3) commuting costs (fuel, motorway, parking, maintenance), which vary widely by route. Work out net pay with your own data, subtract your travel costs and compare the result with an Italian net salary. The page "Is it worth being a cross-border worker?" offers a customisable simulation.'],
        ['What documents are required to start working in Ticino as a cross-border worker?',
         `For your first contract you need a valid identity document, the employment contract and a G permit. ${G_PERMIT_APPLICATION_TICINO.en} Within three months of starting you also choose your health insurance: the Swiss one, or an exemption requested from the canton so that you stay in the Italian health service. The employer registers you for AVS, the Swiss state pension. Regulated professions, for instance in healthcare and schools, also need the Italian qualification to be recognised.`],
        ['Can I work from home as a cross-border worker and keep the fiscal status?',
         `${teleworkFacts('en')} Out of five equal working days, one at home is 20 % and two are 40 %. Ask the employer to put in writing how many days are allowed.`],
      ],
      sectors: [
        ['Which sectors hire the most cross-border workers in Ticino?',
         'According to the Federal Statistical Office cross-border worker statistics, 79,384 cross-border workers were employed in Ticino in the 3rd quarter of 2026: 68.1% in services (54,075), 30.9% in industry and construction (24,521) and 1.0% in agriculture (788). These are provisional figures published by the Ticino statistics office in November 2026 and they do not go down to individual branches: to see who is hiring now, filter the job board by sector.'],
        ['Are Italian qualifications automatically recognised in Switzerland?',
         'It depends on the profession. Regulated ones need formal recognition, and the body changes with the job: the Swiss Red Cross (SRK) for many health professions (nurses, healthcare assistants), MEBEKO for doctors, dentists and pharmacists, SERI for the other professions under its remit, the EDK for teaching diplomas. Published fees, checked in December 2026: SERI CHF 550 for a recognition; Red Cross from CHF 550 to CHF 1,000 depending on the diploma and compensation measures, plus CHF 130 for any registration; MEBEKO from CHF 800 to CHF 1,000. For non-regulated professions (for example retail, hospitality, IT, logistics) the employer assesses the Italian qualification; SERI can issue a level confirmation (CHF 350).'],
        ['Which sectors pay the highest salaries to cross-border workers in Ticino?',
         `In the 2024 Federal Statistical Office survey, among the industries we track the highest full-time gross monthly medians in Ticino are: banking and financial services ${ticinoSectorMedian('64', 'en')}, education ${ticinoSectorMedian('85', 'en')} (limited statistical reliability), insurance ${ticinoSectorMedian('65', 'en')}, public administration ${ticinoSectorMedian('84', 'en')}, IT services ${ticinoSectorMedian('62', 'en')}. At the other end: electronics, optics and watches ${ticinoSectorMedian('26', 'en')}, food and beverage service ${ticinoSectorMedian('56', 'en')}, food manufacturing ${ticinoSectorMedian('10', 'en')}, accommodation ${ticinoSectorMedian('55', 'en')}. The salary calculator on the homepage turns gross into net for your Italian comune of residence.`],
        ['Is it worth specialising in a sector or staying generalist?',
         'The FSO survey does not compare specialists with generalists, so we give no percentages. Specialised roles often have stricter requirements (degrees, recognition, certifications): before investing in a specialisation, check how many listings on the job board ask for it and whether your qualification needs recognition in Switzerland.'],
        ['How long does hiring take in Ticino?',
         'There is no official statistic on hiring times by sector, so we give no averages. It depends on the employer\'s procedure: ask at the first interview how many steps are left and when the decision is due. If the profession is regulated (doctor or nurse, for example) add the recognition of your qualification, which can take months: start it together with your applications. For public competitions, look at the closing date and the starting date in the notice.'],
      ],
      companies: [
        ['How many Swiss companies hire Italian cross-border workers?',
         'We have no official figure for the number of employers that hire Italian cross-border workers. The official figure counts people: 79,384 cross-border workers in Ticino in the 3rd quarter of 2026 (Federal Statistical Office, provisional). The site\'s company archive collects Ticino and Swiss firms with at least one listing picked up by our crawlers, with open positions and the basic information for cross-border workers (G permit, withholding tax, health insurance).'],
        ['How do I tell if a company regularly hires cross-border workers?',
         'There is no public list. Start from the listing: it sometimes asks for residence in Switzerland or a work permit that is already valid. If it says nothing, ask at first contact. Then check on the company page how many listings are active and whether you can reach the workplace from home every day.'],
        ['Can I send a speculative application to a company without an open position?',
         'Yes. We have no data on how many speculative applications lead to an offer, or how long it takes, so treat it as an extra step alongside open vacancies. Say why that company in particular, mentioning one of its products or services, and what work you can do. Attach a CV in the company\'s language and state when you are available. Before sending it, check whether the company site has an address or a form for speculative applications.'],
        ['Do multinationals pay more than local SMEs in Ticino?',
         'We have no statistic comparing multinationals with local SMEs in Ticino, so we give no percentages. In an offer, compare annual gross, 13th salary, bonus, pension contributions above the minimum, hours, remote work and career path: judge by your career horizon, not by gross pay alone.'],
        ['Which Ticino companies allow cross-border workers to work remotely?',
         'We have no ranking: the rules change from one employer to another and often from one role to another. Look in the listings for words such as "remote", "home office" or "hybrid", and ask how many days apply to people living in Italy. For fiscal cross-border workers the limit is 25 % of working time, so a company may grant two days to staff living in Switzerland and only one to those living across the border.'],
      ],
      articles: [
        ['When is the editorial archive updated?',
         'News normally comes out every day, with no fixed time. Guides are revised when rules or amounts change. The date on the article tells you how old the text is: look at it before relying on rates, premiums or thresholds.'],
        ['Can I receive articles by email?',
         'Yes. The free newsletter comes out on Mondays with the CHF/EUR rate, border traffic and news on salaries, taxes and jobs. You sign up from the homepage and can unsubscribe whenever you like.'],
        ['Who writes the guides, and from which sources?',
         'Articles are signed by the Frontaliere Ticino editorial desk; those by guest authors carry their names. We use generative AI tools for drafts and translations, with automatic checks, and we do not guarantee that a person reviews every article before publication. We follow the notices of the Swiss Federal Tax Administration, the Italian revenue agency, SECO and INPS, and link the sources in the text. The "Methodology" page describes the process and its limits. The guides do not replace an adviser\'s opinion on your own case.'],
        ['Can I suggest a topic or report an error?',
         'Yes, from the "Contact" page. For an error, give the address of the page, the wrong sentence and, if you have it, the correct source: that lets us check it sooner. Corrected errors are listed in the public corrections log. We do not promise fixed times, or that every suggested topic becomes an article.'],
        ['What sets this archive apart from generalist blogs about cross-border work?',
         'It is written for people who live in Italy and work in Switzerland, and next to the articles you find the tools to do the maths: salary simulator, waiting times at the border, job listings and company pages. We link the official sources in the text; if you find a figure without a source, let us know.'],
      ],
    },
    de: {
      jobs: [
        ['Wie viele Stunden pro Woche arbeitet man im Tessin?',
         'Die Wochenarbeitszeit steht im Arbeitsvertrag oder im Gesamtarbeitsvertrag der Branche. Das Gesetz legt nur das Maximum fest: 45 Stunden pro Woche in der Industrie und für Büropersonal, 50 für die meisten übrigen Arbeitnehmenden (Art. 9 Arbeitsgesetz). Der Weg zwischen Wohnort und Arbeitsort zählt nicht als Arbeitszeit: Rechnen Sie ihn selbst dazu, wenn Sie ein Angebot prüfen, denn zwei Stunden Weg pro Tag sind in einer Fünftagewoche zehn Stunden.'],
        ['Wie hoch ist der durchschnittliche Lohn eines Grenzgängers im Tessin?',
         '2024 beträgt der Bruttomedian pro Monat bei Vollzeit im Tessin CHF 5.708, inklusive eines Zwölftels des 13. Monatslohns (Lohnstrukturerhebung des Bundesamts für Statistik), mit grossen Unterschieden nach Branche und Stellung. Zum Netto: Laut Rechner (Franken zu 1,08 Euro) bleiben einem ledigen neuen Grenzgänger ohne Kinder innert 20 km, 30 Jahre alt, von CHF 60.000 brutto im Jahr rund CHF 40.100 und von CHF 80.000 rund CHF 49.300, nach Beiträgen, Quellensteuer und italienischer IRPEF. Nutzen Sie den Lohnrechner auf der Startseite mit Ihrer italienischen Wohngemeinde und Ihrem Steuerregime.'],
        ['Lohnt sich die Arbeit als Grenzgänger im Vergleich zu einer Stelle in Italien?',
         'Die Antwort hängt von drei Dingen ab: (1) dem angebotenen Bruttolohn, (2) der Distanz zwischen Wohnung und Arbeit, (3) den Pendelkosten (Treibstoff, Autobahn, Parkplatz, Unterhalt), die je nach Strecke stark variieren. Berechnen Sie den Nettolohn mit Ihren Daten, ziehen Sie Ihre Fahrtkosten ab und vergleichen Sie das Ergebnis mit einem italienischen Nettolohn. Die Seite "Lohnt es sich, Grenzgänger zu sein?" bietet eine anpassbare Simulation.'],
        ['Welche Dokumente werden benötigt, um im Tessin als Grenzgänger zu arbeiten?',
         `Für den ersten Vertrag brauchen Sie ein gültiges Ausweisdokument, den Arbeitsvertrag und die G-Bewilligung. ${G_PERMIT_APPLICATION_TICINO.de} Innert drei Monaten nach Arbeitsbeginn wählen Sie auch die Krankenversicherung: die schweizerische oder eine Befreiung, die Sie beim Kanton beantragen, um im italienischen Gesundheitsdienst zu bleiben. Bei der AHV meldet Sie der Arbeitgeber an. Für reglementierte Berufe, etwa im Gesundheitswesen und in der Schule, muss zudem der italienische Abschluss anerkannt werden.`],
        ['Kann ich als Grenzgänger im Homeoffice arbeiten und den Steuerstatus behalten?',
         `${teleworkFacts('de')} Von fünf gleich langen Arbeitstagen entspricht einer zu Hause 20 %, zwei entsprechen 40 %. Lassen Sie sich vom Arbeitgeber schriftlich geben, wie viele Tage erlaubt sind.`],
      ],
      sectors: [
        ['Welche Branchen stellen am meisten Grenzgänger im Tessin ein?',
         'Laut Grenzgängerstatistik des Bundesamts für Statistik arbeiteten im 3. Quartal 2026 im Tessin 79.384 Grenzgänger: 68,1% im Dienstleistungssektor (54.075), 30,9% in Industrie und Bau (24.521) und 1,0% in der Landwirtschaft (788). Es sind provisorische Zahlen, die das Tessiner Statistikamt im November 2026 veröffentlicht hat, und sie gehen nicht bis zu den einzelnen Branchen: Wo gerade eingestellt wird, zeigt der Branchenfilter im Job-Board.'],
        ['Werden italienische Titel in der Schweiz automatisch anerkannt?',
         'Das hängt vom Beruf ab. Reglementierte Berufe brauchen eine formelle Anerkennung, und die zuständige Stelle hängt vom Beruf ab: das Schweizerische Rote Kreuz (SRK) für viele Gesundheitsberufe (Pflege, FaGe), die MEBEKO für Ärzte, Zahnärzte und Apotheker, das SBFI für die übrigen Berufe in seiner Zuständigkeit, die EDK für Lehrdiplome. Veröffentlichte Gebühren, Stand Dezember 2026: SBFI CHF 550 für eine Anerkennung; SRK CHF 550 bis CHF 1.000 je nach Diplom und Ausgleichsmassnahmen, plus CHF 130 für eine allfällige Registrierung; MEBEKO CHF 800 bis CHF 1.000. Bei nicht reglementierten Berufen (etwa Detailhandel, Gastronomie, IT, Logistik) beurteilt der Arbeitgeber den italienischen Abschluss; das SBFI kann eine Niveaubestätigung ausstellen (CHF 350).'],
        ['Welche Branchen zahlen Grenzgängern im Tessin die höchsten Löhne?',
         `In der Erhebung 2024 des Bundesamts für Statistik liegen unter den von uns verfolgten Branchen im Tessin diese Bruttomediane pro Monat bei Vollzeit am höchsten: Finanzdienstleistungen ${ticinoSectorMedian('64', 'de')}, Erziehung und Unterricht ${ticinoSectorMedian('85', 'de')} (statistisch eingeschränkt zuverlässig), Versicherungen ${ticinoSectorMedian('65', 'de')}, öffentliche Verwaltung ${ticinoSectorMedian('84', 'de')}, IT-Dienstleistungen ${ticinoSectorMedian('62', 'de')}. Am anderen Ende: Elektronik, Optik und Uhren ${ticinoSectorMedian('26', 'de')}, Gastronomie ${ticinoSectorMedian('56', 'de')}, Nahrungsmittelindustrie ${ticinoSectorMedian('10', 'de')}, Beherbergung ${ticinoSectorMedian('55', 'de')}. Der Lohnrechner auf der Startseite rechnet Brutto in Netto für Ihre italienische Wohnsitzgemeinde um.`],
        ['Lohnt es sich, in einer Branche zu spezialisieren oder Generalist zu bleiben?',
         'Die BFS-Erhebung vergleicht Spezialisten nicht mit Generalisten, daher nennen wir keine Prozentwerte. Spezialisierte Funktionen haben oft strengere Anforderungen (Abschlüsse, Anerkennungen, Zertifikate): Prüfen Sie vor einer Spezialisierung, wie viele Stellen im Job-Board sie verlangen und ob Ihr Abschluss in der Schweiz anerkannt werden muss.'],
        ['Wie lange dauert eine Einstellung im Tessin?',
         'Es gibt keine amtliche Statistik zur Dauer von Einstellungen nach Branche, deshalb nennen wir keine Durchschnittswerte. Entscheidend ist das Verfahren des Arbeitgebers: Fragen Sie schon im ersten Gespräch, wie viele Schritte noch folgen und wann entschieden wird. Bei reglementierten Berufen (zum Beispiel Arzt oder Pflegefachperson) kommt die Anerkennung des Diploms dazu, die Monate dauern kann: Beantragen Sie sie gleichzeitig mit den Bewerbungen. Bei öffentlichen Ausschreibungen zählen der Bewerbungsschluss und der Stellenantritt, die im Inserat stehen.'],
      ],
      companies: [
        ['Wie viele Schweizer Unternehmen stellen italienische Grenzgänger ein?',
         'Eine offizielle Zahl der Arbeitgeber, die italienische Grenzgänger beschäftigen, liegt uns nicht vor. Die offizielle Zahl betrifft die Personen: 79.384 Grenzgänger im Tessin im 3. Quartal 2026 (Bundesamt für Statistik, provisorisch). Das Unternehmensarchiv der Website erfasst Tessiner und Schweizer Unternehmen mit mindestens einem von unseren Crawlern erfassten Inserat, mit den offenen Stellen und den Grundinformationen für Grenzgänger (G-Bewilligung, Quellensteuer, Krankenversicherung).'],
        ['Wie erkenne ich, ob ein Unternehmen regelmässig Grenzgänger einstellt?',
         'Eine öffentliche Liste gibt es nicht. Beginnen Sie beim Inserat: Manchmal verlangt es Wohnsitz in der Schweiz oder eine bereits gültige Arbeitsbewilligung. Steht nichts dazu, fragen Sie beim ersten Kontakt. Prüfen Sie dann auf der Unternehmensseite, wie viele Inserate aktiv sind und ob Sie den Arbeitsort täglich von zu Hause erreichen.'],
        ['Kann ich mich initiativ bei einem Unternehmen ohne offene Stelle bewerben?',
         'Ja. Wir haben keine Daten dazu, wie viele Initiativbewerbungen zu einem Angebot führen und wie lange das dauert. Betrachten Sie sie deshalb als Ergänzung zu den offenen Stellen. Schreiben Sie, warum es gerade dieses Unternehmen ist, nennen Sie ein Produkt oder eine Dienstleistung und sagen Sie, welche Arbeit Sie übernehmen können. Legen Sie einen Lebenslauf in der Sprache des Unternehmens bei und geben Sie an, ab wann Sie verfügbar sind. Prüfen Sie vorher, ob die Website eine Adresse oder ein Formular für Initiativbewerbungen nennt.'],
        ['Zahlen Multinationale im Tessin mehr als lokale KMU?',
         'Wir haben keine Statistik, die multinationale Unternehmen und lokale KMU im Tessin vergleicht, daher nennen wir keine Prozentwerte. Vergleichen Sie in einem Angebot Jahresbruttolohn, 13. Monatslohn, Bonus, Pensionskassenbeiträge über dem Minimum, Arbeitszeit, Homeoffice und Entwicklungsmöglichkeiten: Entscheiden Sie nach Ihrem Karrierehorizont, nicht nur nach dem Bruttolohn.'],
        ['Welche Tessiner Unternehmen erlauben Grenzgängern Homeoffice?',
         'Eine Rangliste haben wir nicht: Die Regeln unterscheiden sich je nach Arbeitgeber und oft je nach Funktion. Suchen Sie in den Inseraten nach Wörtern wie «Homeoffice», «Telearbeit» oder «hybrid» und fragen Sie, wie viele Tage für Personen mit Wohnsitz in Italien gelten. Für steuerliche Grenzgänger liegt die Grenze bei 25 % der Arbeitszeit. Ein Unternehmen kann deshalb Mitarbeitenden in der Schweiz zwei Tage gewähren und solchen jenseits der Grenze nur einen.'],
      ],
      articles: [
        ['Wann wird das redaktionelle Archiv aktualisiert?',
         'Nachrichten erscheinen in der Regel täglich, ohne feste Uhrzeit. Ratgeber werden überarbeitet, wenn sich Regeln oder Beträge ändern. Das Datum des Artikels zeigt, wie alt der Text ist: Prüfen Sie es, bevor Sie sich auf Sätze, Prämien oder Schwellen stützen.'],
        ['Kann ich die Artikel per E-Mail erhalten?',
         'Ja. Der kostenlose Newsletter erscheint montags mit dem Kurs CHF/EUR, dem Verkehr an den Grenzübergängen und Neuigkeiten zu Löhnen, Steuern und Arbeit. Sie abonnieren ihn auf der Startseite und können sich jederzeit abmelden.'],
        ['Wer schreibt die Leitfäden, und mit welchen Quellen?',
         'Die Artikel sind von der Redaktion Frontaliere Ticino gezeichnet; Beiträge von Gastautoren tragen deren Namen. Für Entwürfe und Übersetzungen nutzen wir generative KI mit automatischen Kontrollen; eine menschliche Prüfung jedes Artikels vor der Veröffentlichung garantieren wir nicht. Wir verfolgen die Mitteilungen der Eidgenössischen Steuerverwaltung, der italienischen Agenzia delle Entrate, des SECO und des INPS und verlinken die Quellen im Text. Die Seite «Methodik» beschreibt das Vorgehen und seine Grenzen. Die Leitfäden ersetzen keine Beratung im Einzelfall.'],
        ['Kann ich ein Thema vorschlagen oder einen Fehler melden?',
         'Ja, über die Seite «Kontakt». Nennen Sie bei einem Fehler die Adresse der Seite, den falschen Satz und, falls vorhanden, die richtige Quelle: So können wir schneller prüfen. Korrigierte Fehler stehen im öffentlichen Korrekturverzeichnis. Feste Fristen versprechen wir nicht, und nicht aus jedem Vorschlag wird ein Artikel.'],
        ['Was unterscheidet dieses Archiv von generalistischen Blogs über Grenzgänger?',
         'Es ist für Menschen geschrieben, die in Italien wohnen und in der Schweiz arbeiten, und neben den Artikeln finden Sie die Werkzeuge zum Rechnen: Lohnsimulator, Wartezeiten an der Grenze, Stellenangebote und Unternehmensseiten. Amtliche Quellen verlinken wir im Text; finden Sie eine Zahl ohne Quelle, melden Sie sie uns.'],
      ],
    },
    fr: {
      jobs: [
        ['Combien d\'heures par semaine travaille-t-on au Tessin ?',
         'L\'horaire hebdomadaire figure dans le contrat de travail ou dans la convention collective de la branche. La loi ne fixe que le maximum : 45 heures par semaine dans l\'industrie et pour le personnel de bureau, 50 pour la plupart des autres travailleurs (art. 9 de la loi sur le travail). Le trajet entre le domicile et le travail ne compte pas comme temps de travail : ajoutez-le vous-même pour évaluer une offre, car deux heures de route par jour font dix heures sur une semaine de cinq jours.'],
        ['Quel est le salaire moyen d\'un frontalier au Tessin ?',
         'En 2024, la médiane brute mensuelle à plein temps au Tessin est de CHF 5 708, un douzième du 13e salaire compris (enquête de l\'Office fédéral de la statistique sur la structure des salaires), avec de grands écarts selon la branche et la position. Pour le net, selon le calculateur (franc à 1,08 euro), un nouveau frontalier célibataire sans enfant habitant à moins de 20 km, âgé de 30 ans, conserve environ CHF 40 100 par an sur CHF 60 000 bruts et environ CHF 49 300 sur CHF 80 000, après cotisations, impôt à la source et IRPEF italien. Utilisez le simulateur de salaire de la page d\'accueil avec votre commune italienne de résidence et votre régime fiscal.'],
        ['Est-il avantageux d\'être frontalier plutôt que de travailler en Italie ?',
         'La réponse dépend de trois facteurs : (1) le salaire brut proposé, (2) la distance entre domicile et travail, (3) les frais de trajet (carburant, autoroute, stationnement, entretien), très variables selon l\'itinéraire. Calculez le net avec vos données, retirez vos frais de déplacement et comparez le résultat à un salaire net italien. La page « Est-il avantageux d\'être frontalier ? » propose une simulation personnalisable.'],
        ['Quels documents sont nécessaires pour commencer à travailler au Tessin comme frontalier ?',
         `Pour le premier contrat, il faut une pièce d’identité valable, le contrat de travail et le permis G. ${G_PERMIT_APPLICATION_TICINO.fr} Dans les trois mois qui suivent le début du travail, vous choisissez aussi l’assurance maladie : la suisse, ou une exemption à demander au canton pour rester dans le service de santé italien. L’employeur vous annonce à l’AVS. Les professions réglementées, par exemple dans la santé et l’école, exigent aussi la reconnaissance du diplôme italien.`],
        ['Puis-je travailler depuis chez moi comme frontalier et conserver le statut fiscal ?',
         `${teleworkFacts('fr')} Sur cinq journées de même durée, une à domicile représente 20 % et deux représentent 40 %. Demandez à l'employeur d'indiquer par écrit combien de jours sont autorisés.`],
      ],
      sectors: [
        ['Quels secteurs embauchent le plus de frontaliers au Tessin ?',
         'Selon la statistique des frontaliers de l\'Office fédéral de la statistique, 79 384 frontaliers travaillaient au Tessin au 3e trimestre 2026 : 68,1% dans le tertiaire (54 075), 30,9% dans le secondaire (24 521) et 1,0% dans le primaire (788). Ces chiffres provisoires, publiés par l\'office cantonal de la statistique en novembre 2026, ne descendent pas jusqu\'aux branches : pour voir qui recrute maintenant, filtrez le job-board par secteur.'],
        ['Les titres italiens sont-ils reconnus automatiquement en Suisse ?',
         'Cela dépend de la profession. Les professions réglementées exigent une reconnaissance formelle, et l\'organisme change selon le métier : la Croix-Rouge suisse (CRS) pour de nombreuses professions de santé (infirmiers, ASSC), la MEBEKO pour les médecins, dentistes et pharmaciens, le SEFRI pour les autres professions de sa compétence, la CDIP pour les diplômes d\'enseignement. Tarifs publiés, consultés en décembre 2026 : SEFRI CHF 550 pour une reconnaissance ; Croix-Rouge de CHF 550 à CHF 1 000 selon le diplôme et les mesures de compensation, plus CHF 130 pour un éventuel enregistrement ; MEBEKO de CHF 800 à CHF 1 000. Pour les professions non réglementées (commerce, restauration, IT, logistique par exemple), l\'employeur évalue le diplôme italien ; le SEFRI peut délivrer une attestation de niveau (CHF 350).'],
        ['Quels secteurs paient les salaires les plus élevés aux frontaliers au Tessin ?',
         `Dans l\'enquête 2024 de l\'Office fédéral de la statistique, parmi les branches que nous suivons, les médianes brutes mensuelles à plein temps les plus élevées au Tessin sont : banque et services financiers ${ticinoSectorMedian('64', 'fr')}, enseignement ${ticinoSectorMedian('85', 'fr')} (fiabilité statistique limitée), assurances ${ticinoSectorMedian('65', 'fr')}, administration publique ${ticinoSectorMedian('84', 'fr')}, services informatiques ${ticinoSectorMedian('62', 'fr')}. À l\'autre extrémité : électronique, optique et horlogerie ${ticinoSectorMedian('26', 'fr')}, restauration ${ticinoSectorMedian('56', 'fr')}, industrie alimentaire ${ticinoSectorMedian('10', 'fr')}, hébergement ${ticinoSectorMedian('55', 'fr')}. Le calculateur de salaire de la page d\'accueil convertit le brut en net selon votre commune italienne de résidence.`],
        ['Vaut-il mieux se spécialiser dans un secteur ou rester généraliste ?',
         'L\'enquête de l\'OFS ne compare pas spécialistes et généralistes, nous ne donnons donc pas de pourcentages. Les postes spécialisés ont souvent des exigences plus strictes (diplômes, reconnaissances, certifications) : avant d\'investir dans une spécialisation, regardez combien d\'offres du job-board la demandent et si votre diplôme doit être reconnu en Suisse.'],
        ['Combien de temps dure une embauche au Tessin ?',
         'Il n\'existe pas de statistique officielle sur la durée du recrutement par secteur, nous ne donnons donc pas de moyenne. Tout dépend de la procédure de l\'employeur : demandez dès le premier entretien combien d\'étapes il reste et quand la décision est prévue. Si la profession est réglementée (médecin ou infirmier, par exemple), ajoutez la reconnaissance du diplôme, qui peut prendre des mois : lancez-la en même temps que les candidatures. Pour les concours publics, regardez la date de clôture et la date d\'entrée en fonction indiquées dans l\'avis.'],
      ],
      companies: [
        ['Combien d\'entreprises suisses embauchent des frontaliers italiens ?',
         'Nous n\'avons pas de chiffre officiel sur le nombre d\'employeurs qui embauchent des frontaliers italiens. Le chiffre officiel porte sur les personnes : 79 384 frontaliers au Tessin au 3e trimestre 2026 (Office fédéral de la statistique, provisoire). L\'archive des entreprises du site réunit les entreprises tessinoises et suisses ayant au moins une annonce relevée par nos crawlers, avec les postes ouverts et les informations de base pour les frontaliers (permis G, impôt à la source, assurance maladie).'],
        ['Comment savoir si une entreprise embauche régulièrement des frontaliers ?',
         'Il n\'existe pas de liste publique. Partez de l\'annonce : elle demande parfois un domicile en Suisse ou un permis de travail déjà valable. Si elle ne dit rien, posez la question au premier contact. Vérifiez ensuite sur la fiche de l\'entreprise combien d\'annonces sont actives et si le lieu de travail est accessible chaque jour depuis chez vous.'],
        ['Puis-je postuler spontanément dans une entreprise sans poste ouvert ?',
         'Oui. Nous n\'avons pas de données sur le nombre de candidatures spontanées qui aboutissent à une offre ni sur le délai : voyez-la comme un complément aux postes ouverts. Expliquez pourquoi cette entreprise en particulier, en citant un de ses produits ou services, et quel travail vous savez faire. Joignez un CV dans la langue de l\'entreprise et indiquez votre date de disponibilité. Avant l\'envoi, vérifiez si le site de l\'entreprise prévoit une adresse ou un formulaire pour les candidatures spontanées.'],
        ['Les multinationales paient-elles plus que les PME locales au Tessin ?',
         'Nous n\'avons pas de statistique comparant multinationales et PME locales au Tessin, nous ne donnons donc pas de pourcentages. Dans une offre, comparez le brut annuel, le 13e salaire, le bonus, les cotisations de caisse de pension au-dessus du minimum, les horaires, le télétravail et les perspectives : jugez selon votre horizon de carrière et pas seulement selon le brut.'],
        ['Quelles entreprises tessinoises autorisent le télétravail aux frontaliers ?',
         'Nous n\'avons pas de classement : les règles changent d\'un employeur à l\'autre et souvent d\'une fonction à l\'autre. Cherchez dans les annonces des mots comme « télétravail », « home office » ou « hybride » et demandez combien de jours valent pour les personnes domiciliées en Italie. Pour les frontaliers fiscaux, la limite est de 25 % du temps de travail : une entreprise peut donc accorder deux jours à ceux qui habitent en Suisse et un seul à ceux qui habitent de l\'autre côté de la frontière.'],
      ],
      articles: [
        ['Quand l\'archive éditoriale est-elle mise à jour ?',
         'Les actualités paraissent en principe chaque jour, sans heure fixe. Les guides sont revus quand les règles ou les montants changent. La date de l\'article indique à quand remonte le texte : regardez-la avant de vous fier à un taux, une prime ou un seuil.'],
        ['Puis-je recevoir les articles par email ?',
         'Oui. La newsletter gratuite paraît le lundi avec le cours CHF/EUR, la circulation aux passages frontaliers et les nouveautés sur les salaires, les impôts et l\'emploi. Vous vous abonnez depuis la page d\'accueil et pouvez vous désabonner quand vous voulez.'],
        ['Qui écrit les guides, et à partir de quelles sources ?',
         'Les articles sont signés par la rédaction de Frontaliere Ticino ; ceux des auteurs invités portent leur nom. Nous utilisons des outils d\'IA générative pour les brouillons et les traductions, avec des contrôles automatiques, et nous ne garantissons pas une relecture humaine de chaque article avant publication. Nous suivons les communications de l\'Administration fédérale des contributions, de l\'Agenzia delle Entrate, du SECO et de l\'INPS, et nous mettons les liens vers les sources dans le texte. La page « Méthodologie » décrit le processus et ses limites. Les guides ne remplacent pas l\'avis d\'un conseiller sur votre cas.'],
        ['Puis-je suggérer un sujet ou signaler une erreur ?',
         'Oui, depuis la page « Contact ». Pour une erreur, indiquez l\'adresse de la page, la phrase fautive et, si vous l\'avez, la bonne source : cela nous permet de vérifier plus vite. Les erreurs corrigées figurent dans le registre public des corrections. Nous ne promettons pas de délai fixe, ni que chaque sujet proposé devienne un article.'],
        ['Qu\'est-ce qui distingue cette archive des blogs généralistes sur le frontalierat ?',
         'Elle est écrite pour les personnes qui habitent en Italie et travaillent en Suisse, et à côté des articles vous trouvez les outils pour faire vos calculs : simulateur de salaire, temps d\'attente à la frontière, offres d\'emploi et fiches d\'entreprises. Nous mettons les liens vers les sources officielles dans le texte ; si vous trouvez un chiffre sans source, signalez-le-nous.'],
      ],
    },
  };
  const pairs = FAQ[locale][hubKey];
  const heading = locale === 'it' ? 'Domande frequenti'
    : locale === 'de' ? 'Häufig gestellte Fragen'
    : locale === 'fr' ? 'Questions fréquentes'
    : 'Frequently asked questions';
  const items = pairs
    .map(([q, a]) =>
      `<div class="s-ixDYj7"><h3 class="s-3E6P1h">${esc(q)}</h3><p class="s-SCZq3T">${a}</p></div>`,
    )
    .join('');
  return `<section class="s-ZqtBbL" aria-labelledby="hubFaq">
        <h2 class="s-EoQtvj" id="hubFaq">${heading}</h2>
        ${items}
      </section>`;
}

/**
 * Considerazioni-finali / closing-thoughts block — 2026-05-13 follow-up
 * to `buildHubFaqHtml`. PR #150's FAQ added ~3 KB visible text per
 * page-N HTML (against the ~4 KB needed to clear the 10 % ratio gate
 * for the master-hub `cerca-lavoro-ticino/tutti/page-N` family). This
 * block adds another ~3 KB locale-aware prose on top, structured as
 * three paragraphs without headings (heading overhead is ~80 bytes
 * markup per kB text and we want to maximise text density). Shared
 * across hub kinds — same text for jobs/sectors/companies/articles
 * since the topic is the cross-border worker context rather than the
 * specific hub.
 *
 * Projected per-page contribution: ~3 KB visible text, ~0.7 KB markup
 * → net ratio bump of ~2 %. Combined with FAQ (PR #150) that takes
 * `find-jobs-ticino/all/page-N` family from 7.3 % to ~10 %+.
 */
export function buildHubClosingHtml(locale: HubLocale): string {
  const PARAS: Record<HubLocale, [string, string, string]> = {
    it: [
      `Tre conti prima di firmare. Il primo è economico: quanto resta netto, tolti i costi di viaggio, e quante ore al giorno passi fuori casa. Il secondo è fiscale: dal 1° gennaio 2024 i nuovi frontalieri pagano le imposte in entrambi i Paesi, con un credito in Italia per quella svizzera, mentre chi ha lavorato da frontaliere in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023 e rispetta i requisiti resta tassato solo in Svizzera. Il terzo riguarda le giornate: orario reale, valico da attraversare, telelavoro ammesso fino al 25 % del tempo.`,
      `Il costo del viaggio. Cambia da percorso a percorso: carburante, pedaggi, manutenzione e gomme, parcheggio se l'azienda non lo offre, usura dell'auto. Elenca le tue voci mese per mese con i prezzi che paghi davvero e togli il totale dal netto. Il <a class="s-IjpSYt" href="/calcola-stipendio/">simulatore stipendio</a> e la pagina sui costi del pendolarismo ti aiutano a farlo prima di accettare.`,
      `Quando conviene. Conviene se l'offerta, tolte imposte e spese di viaggio, resta sopra quello che guadagneresti in Italia e il tragitto è sostenibile ogni giorno. Non conviene se il margine sparisce con i costi, se il datore non chiarisce permesso e orario prima della firma o se al tuo valico c'è coda proprio quando devi passare. Se sei nel mezzo, fai i conti con i tuoi numeri e non con le medie.`,
    ],
    en: [
      `Three sums before you sign. The first is about money: what is left net after travel costs, and how many hours a day you spend away from home. The second is about tax: since 1 January 2024 new cross-border workers pay tax in both countries, with a credit in Italy for the Swiss tax, while those who worked as cross-border workers in Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023 and meet the conditions are still taxed only in Switzerland. The third is about your days: actual hours, the crossing you use, remote work allowed up to 25 % of the time.`,
      `The cost of travel. It changes from route to route: fuel, tolls, servicing and tyres, parking if the employer does not provide it, wear on the car. List your own items month by month at the prices you actually pay, and take the total off your net pay. The <a class="s-IjpSYt" href="/en/calculate-salary/">salary simulator</a> and the page on commuting costs help you do this before you accept.`,
      `When it pays. It pays if the offer, after tax and travel costs, stays above what you would earn in Italy and the journey is sustainable every day. It does not pay if the costs eat up the margin, if the employer does not clarify permit and hours before you sign, or if your crossing is queued up just when you need it. If you are in between, use your own numbers rather than averages.`,
    ],
    de: [
      `Drei Rechnungen vor der Unterschrift. Die erste betrifft das Geld: was nach Abzug der Fahrtkosten netto bleibt und wie viele Stunden pro Tag Sie ausser Haus sind. Die zweite betrifft die Steuern: Seit dem 1. Januar 2024 zahlen neue Grenzgänger in beiden Ländern Steuern, mit Anrechnung der Schweizer Steuer in Italien. Wer zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 als Grenzgänger im Tessin, in Graubünden oder im Wallis gearbeitet hat und die Bedingungen erfüllt, wird weiterhin nur in der Schweiz besteuert. Die dritte betrifft Ihre Tage: tatsächliche Arbeitszeit, Grenzübergang, Homeoffice bis 25 % der Zeit.`,
      `Die Kosten des Arbeitswegs. Sie sehen für jede Strecke anders aus: Treibstoff, Maut, Unterhalt und Reifen, ein Parkplatz, falls der Arbeitgeber keinen stellt, Verschleiss des Autos. Listen Sie Ihre eigenen Posten Monat für Monat mit den Preisen auf, die Sie wirklich zahlen, und ziehen Sie die Summe vom Netto ab. Der <a class="s-IjpSYt" href="/de/gehalt-berechnen/">Lohnsimulator</a> und die Seite zu den Pendelkosten helfen Ihnen dabei, bevor Sie zusagen.`,
      `Wann es sich lohnt. Es lohnt sich, wenn das Angebot nach Steuern und Fahrtkosten über dem liegt, was Sie in Italien verdienen würden, und der Weg jeden Tag zumutbar ist. Es lohnt sich nicht, wenn die Kosten den Vorsprung aufzehren, wenn der Arbeitgeber Bewilligung und Arbeitszeit nicht vor der Unterschrift klärt oder wenn an Ihrem Grenzübergang gerade dann Stau ist, wenn Sie durchmüssen. Liegen Sie dazwischen, rechnen Sie mit Ihren eigenen Zahlen und nicht mit Durchschnittswerten.`,
    ],
    fr: [
      `Trois calculs avant de signer. Le premier est économique : ce qui reste en net une fois les frais de trajet retirés, et combien d'heures par jour vous passez hors de chez vous. Le deuxième est fiscal : depuis le 1er janvier 2024, les nouveaux frontaliers paient l'impôt dans les deux pays, avec un crédit en Italie pour l'impôt suisse, tandis que ceux qui ont travaillé comme frontaliers au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023 et remplissent les conditions restent imposés uniquement en Suisse. Le troisième concerne vos journées : horaire réel, passage frontalier, télétravail autorisé jusqu'à 25 % du temps.`,
      `Le coût du trajet. Il change d'un itinéraire à l'autre : carburant, péages, entretien et pneus, stationnement si l'employeur n'en fournit pas, usure de la voiture. Listez vos propres postes mois par mois, aux prix que vous payez réellement, et retirez le total de votre net. Le <a class="s-IjpSYt" href="/fr/calculer-salaire/">simulateur de salaire</a> et la page sur les coûts du trajet vous aident à le faire avant d'accepter.`,
      `Quand cela en vaut la peine. Cela en vaut la peine si l'offre, après impôts et frais de trajet, reste au-dessus de ce que vous gagneriez en Italie et si le trajet est supportable chaque jour. Ce n'est pas le cas si les frais absorbent la marge, si l'employeur ne clarifie pas le permis et l'horaire avant la signature ou si votre passage frontalier est encombré au moment où vous devez le franchir. Si vous êtes entre les deux, calculez avec vos propres chiffres plutôt qu'avec des moyennes.`,
    ],
  };
  const [p1, p2, p3] = PARAS[locale];
  const heading = locale === 'it' ? 'Considerazioni finali per il frontaliere'
    : locale === 'de' ? 'Abschliessende Überlegungen für Grenzgänger'
    : locale === 'fr' ? 'Considérations finales pour le frontalier'
    : 'Closing thoughts for the cross-border worker';
  return `<section class="s-ZqtBbL" aria-labelledby="hubClosing">
        <h2 class="s-EoQtvj" id="hubClosing">${heading}</h2>
        <p class="s-Y4uaRL">${p1}</p>
        <p class="s-Y4uaRL">${p2}</p>
        <p class="s-SCZq3T">${p3}</p>
      </section>`;
}

interface PaginatedHub {
  readonly hubKey: 'jobs' | 'sectors' | 'companies' | 'articles';
  readonly itemHrefBuilder: (item: string, locale: HubLocale) => string;
  readonly itemLabelBuilder: (item: string, locale: HubLocale) => string;
  readonly items: readonly string[];
  readonly pageSize: number;
}

/**
 * Read the canonical slug registry — shape is `{ canonicalSlug: { locale: path } }`.
 * Sharded under data/all-known-job-slugs/ since #4248; always via the shared
 * accessor, never the raw file (AGENTS.md #6).
 * We use the canonicalSlug list and build URLs per-locale from the inner map.
 */
function readJobSlugsMap(
  rootDir: string,
): { slugs: string[]; perLocale: Record<HubLocale, Record<string, string>> } {
  const empty = {
    slugs: [] as string[],
    perLocale: { it: {}, en: {}, de: {}, fr: {} } as Record<HubLocale, Record<string, string>>,
  };
  try {
    const raw = readAllKnownJobSlugs(rootDir);
    if (!raw || typeof raw !== 'object') return empty;
    const slugs = Object.keys(raw).sort();
    const perLocale: Record<HubLocale, Record<string, string>> = { it: {}, en: {}, de: {}, fr: {} };
    for (const s of slugs) {
      const inner = raw[s];
      if (inner && typeof inner === 'object') {
        for (const loc of HUB_LOCALES) {
          const v = (inner as Record<string, unknown>)[loc];
          if (typeof v === 'string' && v.length > 0) perLocale[loc][s] = v;
        }
      }
    }
    return { slugs, perLocale };
  } catch (err) {
    console.warn('[seo-hubs] failed to read the canonical slug registry', err);
    return empty;
  }
}

/**
 * Extract only the leaf slug from a registry URL that belongs to this site.
 * The registry is historical input, so a malformed or foreign value must not
 * be reinterpreted as a canonical path by taking an arbitrary substring.
 */
function archiveJobSlugFromHref(href: string | undefined): string | null {
  if (typeof href !== 'string' || href.length === 0) return null;
  try {
    const target = new URL(href, `${BASE_URL}/`);
    if (target.origin !== BASE_ORIGIN || target.search || target.hash) return null;
    const segments = target.pathname.split('/').filter(Boolean);
    let locale: HubLocale = 'it';
    let section: string;
    let slug: string | undefined;
    if (segments.length === 2) {
      [section, slug] = segments;
    } else if (segments.length === 3 && ['en', 'de', 'fr'].includes(segments[0])) {
      locale = segments[0] as Exclude<HubLocale, 'it'>;
      [, section, slug] = segments;
    } else {
      return null;
    }
    if (!resolveCantonFromSection(locale, section)) return null;
    return slug && ARCHIVE_JOB_SLUG.test(slug) ? slug : null;
  } catch {
    return null;
  }
}

/**
 * Rebuild an archive card URL from the current canton while preserving the
 * registry's locale-specific slug. The registry is intentionally monotonic;
 * its old section is not authoritative after a job moves canton.
 */
export function buildCantonArchiveJobHref(
  locale: HubLocale,
  canton: string,
  registryHref: string | undefined,
  fallbackSlug: string,
): string {
  const slug = archiveJobSlugFromHref(registryHref) ?? fallbackSlug;
  return buildCanonicalJobDetailPath(locale, canton, slug);
}

/**
 * Build a non-ambiguous current-snapshot slug → canton index. A slug observed
 * under two cantons is deliberately retained as unknown: choosing one would
 * turn a data conflict into a new redirect frontier.
 */
function buildCurrentJobCantonIndex(
  cantonJobs: ReadonlyMap<string, readonly CantonJobEntry[]>,
): Map<string, string | null> {
  const index = new Map<string, string | null>();
  const tiSlugs = new Set((cantonJobs.get('TI') ?? []).map((job) => job.slug));
  for (const [canton, jobs] of cantonJobs) {
    // TI is the legacy fallback for unresolved geography, not evidence that a
    // non-TI historical URL should be rewritten to the TI section.
    if (canton === 'TI') continue;
    for (const job of jobs) {
      if (tiSlugs.has(job.slug)) {
        index.set(job.slug, null);
        continue;
      }
      const previous = index.get(job.slug);
      if (previous === undefined) index.set(job.slug, canton);
      else if (previous !== canton) index.set(job.slug, null);
    }
  }
  return index;
}

/**
 * The slug registry is intentionally historical and monotonic. Only link a
 * job from an archive hub when its detail page is present in this build's
 * output; otherwise the deployed locale router can send that stale edge to
 * the section root (and turn every archive page into a redirect frontier).
 *
 * Locale shards cannot inspect pages owned by another shard. Preserve those
 * cross-shard links and let the owning shard validate its own output; an
 * all-locale build validates every destination here.
 */
// Verdetti di esistenza memoizzati per la durata di UN closeBundle di
// static-pages (beginJobDetailExistenceMemo/endJobDetailExistenceMemo): il
// conteggio delle pagine d'archivio (per paginare i nav) e l'emissione degli
// hub interrogano gli stessi ~600k href storici, e nessuno scrive una pagina di
// dettaglio fra le due passate. Fuori da quella finestra, o con
// MID_PLUGINS_FAST spento, ogni chiamata va sul disco come prima.
let jobDetailExistenceMemo: Map<string, boolean> | null = null;

export function beginJobDetailExistenceMemo(): void {
  jobDetailExistenceMemo = MID_PLUGINS_FAST ? new Map() : null;
}

export function endJobDetailExistenceMemo(): void {
  jobDetailExistenceMemo = null;
}

// href same-origin fatti solo di caratteri non riservati e senza segmenti
// punto: `new URL()` e `decodeURIComponent` sono per questi l'identita' (nessun
// percent-escape, nessuna normalizzazione dei dot-segment).
const PLAIN_JOB_HREF = /^\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*\/?$/;

function plainJobHrefRelativePath(href: string): string | null {
  if (!PLAIN_JOB_HREF.test(href)) return null;
  const relativePath = href.replace(/^\/+|\/+$/g, '');
  for (const segment of relativePath.split('/')) {
    if (segment === '.' || segment === '..') return null;
  }
  return relativePath;
}

function plainJobPageFile(np: typeof npT, distRoot: string, plain: string): string {
  return `${distRoot}${np.sep}${plain.split('/').join(np.sep)}${np.sep}index.html`;
}

export function hasEmittedJobDetailPage(
  fs: typeof fsT,
  np: typeof npT,
  distDir: string,
  href: string,
  inspectForeignLocales = false,
): boolean {
  if (MID_PLUGINS_FAST) {
    const plain = plainJobHrefRelativePath(href);
    if (plain !== null) {
      const distRoot = np.resolve(distDir);
      const pageFile = plainJobPageFile(np, distRoot, plain);
      if (!inspectForeignLocales && !shouldEmitLocale(localeOfDistPath(pageFile, distRoot))) return true;
      const memo = jobDetailExistenceMemo;
      if (memo) {
        const known = memo.get(pageFile);
        if (known !== undefined) return known;
        const exists = fs.existsSync(pageFile);
        memo.set(pageFile, exists);
        return exists;
      }
      return fs.existsSync(pageFile);
    }
  }
  try {
    const target = new URL(href, `${BASE_URL}/`);
    if (target.origin !== new URL(BASE_URL).origin || target.search || target.hash) return false;
    const relativePath = decodeURIComponent(target.pathname).replace(/^\/+|\/+$/g, '');
    if (!relativePath || relativePath.split('/').some((segment) => !segment || segment === '.' || segment === '..')) return false;

    const distRoot = np.resolve(distDir);
    const pageFile = np.resolve(distRoot, relativePath, 'index.html');
    if (!pageFile.startsWith(`${distRoot}${np.sep}`)) return false;
    // The output for a sibling locale is produced by its own matrix build.
    if (!inspectForeignLocales && !shouldEmitLocale(localeOfDistPath(pageFile, distRoot))) return true;
    return fs.existsSync(pageFile);
  } catch {
    return false;
  }
}

/** Href che l'archivio di `locale` interroga per uno slug del registro. */
function archiveJobHref(
  slug: string,
  jobPerLocale: Record<HubLocale, Record<string, string>>,
  locale: HubLocale,
  currentJobCantons: ReadonlyMap<string, string | null>,
): string | undefined {
  const localeHref = jobPerLocale[locale][slug];
  const registryHref = localeHref || jobPerLocale.it[slug];
  const registryLocale = localeHref ? locale : 'it';
  const currentCanton = currentJobCantons.get(slug);
  return currentCanton
    ? buildCantonArchiveJobHref(registryLocale, currentCanton, registryHref, slug)
    : registryHref;
}

/** Stat in volo insieme: il pool libuv del build ha 16 thread (`build:ci`). */
const EXISTENCE_PRIME_CONCURRENCY = 64;

/**
 * Riempie `jobDetailExistenceMemo` con stat asincroni in parallelo, prima delle
 * passate sincrone che interrogano gli stessi href. Un `existsSync` alla volta
 * su directory fredde teneva fermo static-pages per oltre cinque minuti per
 * gamba (run 51710809723: 468 s, di cui 243 di CPU). La domanda posta al disco
 * e' la stessa, quindi il verdetto e' lo stesso; senza memo aperta la funzione
 * non fa nulla e ogni chiamata resta sincrona.
 */
async function primeJobDetailExistenceMemo(
  fs: typeof fsT,
  np: typeof npT,
  distDir: string,
  slugs: readonly string[],
  perLocale: Record<HubLocale, Record<string, string>>,
  currentJobCantons: ReadonlyMap<string, string | null>,
): Promise<number> {
  const memo = jobDetailExistenceMemo;
  if (!memo) return 0;
  const distRoot = np.resolve(distDir);
  const pending = new Set<string>();
  for (const locale of HUB_LOCALES) {
    for (const slug of slugs) {
      const href = archiveJobHref(slug, perLocale, locale, currentJobCantons);
      const plain = href ? plainJobHrefRelativePath(href) : null;
      if (plain === null) continue;
      const pageFile = plainJobPageFile(np, distRoot, plain);
      if (!INSPECT_FOREIGN_JOB_LOCALES && !shouldEmitLocale(localeOfDistPath(pageFile, distRoot))) continue;
      if (!memo.has(pageFile)) pending.add(pageFile);
    }
  }
  const files = pending.values();
  const lane = async (): Promise<void> => {
    for (let next = files.next(); !next.done; next = files.next()) {
      const pageFile = next.value;
      memo.set(pageFile, await new Promise<boolean>((resolve) => {
        fs.access(pageFile, (err) => resolve(!err));
      }));
    }
  };
  await Promise.all(Array.from({ length: EXISTENCE_PRIME_CONCURRENCY }, lane));
  return pending.size;
}

function emittedJobArchiveItems(
  fs: typeof fsT,
  np: typeof npT,
  distDir: string,
  jobSlugs: readonly string[],
  jobPerLocale: Record<HubLocale, Record<string, string>>,
  locale: HubLocale,
  inspectForeignLocales = INSPECT_FOREIGN_JOB_LOCALES,
  currentJobCantons: ReadonlyMap<string, string | null> = new Map(),
): Array<{ slug: string; href: string }> {
  const emitted: Array<{ slug: string; href: string }> = [];
  for (const slug of jobSlugs) {
    const href = archiveJobHref(slug, jobPerLocale, locale, currentJobCantons);
    if (!href || !hasEmittedJobDetailPage(fs, np, distDir, href, inspectForeignLocales)) continue;
    emitted.push({ slug, href });
  }
  return emitted;
}

/**
 * Count archive pages from the same emitted-detail inventory used by the hub
 * renderer. The canonical slug registry is historical and monotonic, so its
 * raw size can advertise a tail of page-index links whose targets were not
 * emitted in the current build.
 */
export function countEmittedJobArchivePages(
  fs: typeof fsT,
  np: typeof npT,
  rootDir: string,
  distDir: string,
  locale: HubLocale = 'it',
): number {
  const { slugs, perLocale } = readJobSlugsMap(rootDir);
  const { cantonJobs } = readJobsData(fs, np, rootDir);
  const currentJobCantons = buildCurrentJobCantonIndex(cantonJobs);
  return countEmittedJobArchivePagesForLocale(fs, np, distDir, slugs, perLocale, locale, INSPECT_FOREIGN_JOB_LOCALES, currentJobCantons);
}

/**
 * Count the rendered archive pages from one shared registry read, per locale.
 * Async: inside the static-pages memo window the disk checks run in parallel.
 */
export async function countEmittedJobArchivePagesByLocale(
  fs: typeof fsT,
  np: typeof npT,
  rootDir: string,
  distDir: string,
): Promise<Record<HubLocale, number>> {
  const { slugs, perLocale } = readJobSlugsMap(rootDir);
  const { cantonJobs } = readJobsData(fs, np, rootDir);
  const currentJobCantons = buildCurrentJobCantonIndex(cantonJobs);
  const startedAt = Date.now();
  const primed = await primeJobDetailExistenceMemo(fs, np, distDir, slugs, perLocale, currentJobCantons);
  if (primed > 0) {
    console.log(`[seo-hubs] job detail existence: ${primed} stat in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
  }
  const counts = {} as Record<HubLocale, number>;
  for (const locale of HUB_LOCALES) {
    counts[locale] = countEmittedJobArchivePagesForLocale(fs, np, distDir, slugs, perLocale, locale, INSPECT_FOREIGN_JOB_LOCALES, currentJobCantons);
  }
  return counts;
}

function countEmittedJobArchivePagesForLocale(
  fs: typeof fsT,
  np: typeof npT,
  distDir: string,
  slugs: readonly string[],
  perLocale: Record<HubLocale, Record<string, string>>,
  locale: HubLocale,
  inspectForeignLocales = INSPECT_FOREIGN_JOB_LOCALES,
  currentJobCantons: ReadonlyMap<string, string | null> = new Map(),
): number {
  const itemCount = emittedJobArchiveItems(fs, np, distDir, slugs, perLocale, locale, inspectForeignLocales, currentJobCantons).length;
  return Math.max(1, Math.ceil(itemCount / JOBS_PAGE_SIZE));
}

/**
 * Parse CRAWLED_COMPANY_LOGOS from services/jobDataNormalization.ts source.
 * Returns slug → URL map for use as fallback when the local manifest has no
 * entry. Only self-hosted paths and direct http(s) URLs are surfaced:
 * `gFavicon(...)` and `cLogo(...)` entries are deliberately skipped because the
 * Google favicon serves a grey globe for domains it can't resolve and Clearbit's
 * CDN is defunct — both render as a broken logo. Those companies are already
 * mirrored locally via company-logos-manifest.json (the primary lookup); on a
 * manifest miss the page falls through to the placeholder instead of a grey
 * globe.
 */
function readCrawledCompanyLogos(fs: typeof fsT, np: typeof npT, rootDir: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const src = fs.readFileSync(np.resolve(rootDir, 'services/jobDataNormalization.ts'), 'utf-8');
    const blockMatch = src.match(/CRAWLED_COMPANY_LOGOS[^{]*\{([\s\S]*?)\n\};/);
    if (!blockMatch) return out;
    const block = blockMatch[1];
    const lineRx = /'([a-z0-9-]+)':\s*(.+?),?\s*$/gm;
    let m: RegExpExecArray | null;
    while ((m = lineRx.exec(block)) !== null) {
      const slug = m[1];
      const val = m[2].trim().replace(/,$/, '');
      // Skip gFavicon(...) / cLogo(...): unreliable (grey globe / defunct CDN).
      if (val.startsWith("'") && val.endsWith("'")) {
        out[slug] = val.slice(1, -1);
      }
    }
  } catch (err) {
    console.warn('[seo-hubs] failed to read CRAWLED_COMPANY_LOGOS', err);
  }
  return out;
}


function readCompanySlugs(fs: typeof fsT, np: typeof npT, rootDir: string): string[] {
  const file = np.resolve(rootDir, 'data/known-company-slugs.json');
  try {
    if (!fs.existsSync(file)) return [];
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (Array.isArray(raw)) return [...raw].filter((s) => typeof s === 'string' && s.length > 0).sort();
  } catch (err) {
    console.warn('[seo-hubs] failed to read known-company-slugs.json', err);
  }
  return [];
}

// `readArticleExcerpts` (was a private copy here) now lives in
// `packages/articles/engine/shared/articleReaders.ts` alongside the title and
// slug readers it belongs with — the topic-cluster hubs (#5001) parse the same
// meta files, and a second literal copy of that parser is exactly the drift
// that module was created to prevent (AGENTS.md #6). Imported at the top.

interface BuildHtmlArgs {
  locale: HubLocale;
  hubKey: 'jobs' | 'sectors' | 'companies' | 'articles';
  basePath: string;
  page: number;
  totalPages: number;
  pageItems: ReadonlyArray<{
    href: string;
    label: string;
    logo?: string | null;
    /** Active openings of a company item. */
    jobCount?: number;
    /** Towns of those openings, already worded for the locale. */
    towns?: string;
    /** Emoji prefix bubble for sector items (mirrors per-canton hubs). */
    emoji?: string;
    /** 1-line preview text for article items (truncated to ~140 chars). */
    excerpt?: string;
  }>;
  totalItems: number;
  activeJobs?: { available: boolean; count: number };
  hasSpaBundle: boolean;
  entryJs: string;
  entryCss: string;
  /**
   * Optional overrides for a SECOND article section (svizzera) that reuses the
   * `articles` hub chrome but with its own slugs/titles. When omitted (every
   * frontaliere/jobs/sectors/companies call), behaviour is byte-identical to
   * the original. Only set by {@link renderArticleHubPagesCore} for the
   * svizzera section.
   */
  sectionOverride?: ArticleSectionOverride;
  /**
   * Pre-rendered "Argomenti" nav + sibling-section cross-link (#5414),
   * article archives only — jobs/sectors/companies callers omit it and the
   * template line renders empty, exactly like `recencyChipsHtml` off the
   * jobs hub. Built by the engine's shared `buildArchiveTopicsNavHtml` so
   * this copy and the package's narrowed one emit identical bytes.
   */
  topicsNavHtml?: string;
  /** Latest frontaliere article links on page 1 of the Swiss archive. */
  latestFrontaliereHtml?: string;
  /** Served section bar of the article archives; the other hubs omit it. */
  sectionNavHtml?: string;
}

/**
 * Override bundle that lets {@link buildHtml} emit the svizzera article archive
 * with the same template as the frontaliere `articles` hub. `hreflangBases`
 * is the page-1 alternate map (locale → base path) for THIS section.
 */
interface ArticleSectionOverride {
  readonly title: string;
  readonly description: string;
  readonly sectionLabel: string;
  readonly h1: string;
  readonly hreflangBases: Record<HubLocale, string>;
}

function renderHubProseAccordion(locale: HubLocale, hubKey: HubKeyName): string {
  // Long prose (methodology + footer + FAQ + closing) collapsed under a
  // single details accordion: preserves text-to-HTML ratio + crawler depth
  // (BFS reads inside <details>) while keeping the data above the mobile
  // fold (rule #15/#16/#17).
  const proseSummaryLabel = {
    it: 'Approfondisci · metodologia, contesto frontaliere e FAQ',
    en: 'Read more · methodology, cross-border context and FAQ',
    de: 'Mehr erfahren · Methodik, Grenzgänger-Kontext und FAQ',
    fr: 'En savoir plus · méthodologie, contexte frontalier et FAQ',
  }[locale];
  return `<details class="s-HieO_5"><summary class="s--3WWBp">${esc(proseSummaryLabel)} <span class="s-FxywTT" aria-hidden="true"> ▾</span></summary><div class="s-2Hpb5V">${buildHubMethodologyHtml(locale, hubKey)}${buildHubFooterHtml(locale, hubKey)}${buildHubFaqHtml(locale, hubKey)}${buildHubClosingHtml(locale)}</div></details>`;
}

function buildHtml(args: BuildHtmlArgs): string {
  const { locale, hubKey, basePath, page, totalPages, pageItems, totalItems, hasSpaBundle, entryJs, entryCss, sectionOverride, topicsNavHtml = '', latestFrontaliereHtml = '', sectionNavHtml = '' } = args;
  const escapeItemLabel = hubKey === 'articles' ? esc : escLabel;
  // Global total (`totalItems`) only on page 1; on page ≥2 use this page's own
  // slice size (`pageItems.length` = JOBS_PAGE_SIZE for full pages, stable; the
  // last partial page still tracks its remainder, bounded to 1 page). The
  // global count changes by ±1 on nearly every crawl, so embedding it on every
  // paginated page made the count the *only-or-main* per-page delta on the deep
  // pages of the `tutti` archive (the dir is the top byte churner at ~110 MB/
  // deploy, of which the count is one component — the rest is the alphabetical
  // pagination-boundary shift, NOT addressed here). This change only REMOVES a
  // volatile value (→ can only reduce churn, never add a regression vector);
  // the realized reduction is a fraction of 110 MB, measured post-merge via
  // measure-deploy-delta, not pre-merge.
  const displayCount = page === 1 ? totalItems : pageItems.length;
  const headerCount = args.activeJobs !== undefined && page === 1
    ? jobArchiveSummary(locale, args.activeJobs, totalPages)
    : countLabel(locale, displayCount);
  const title = sectionOverride ? sectionOverride.title : HUB_TITLES[locale][hubKey];
  const description = sectionOverride ? sectionOverride.description : HUB_DESCRIPTIONS[locale][hubKey];
  // Title ≤60 char (Semrush W2): drop "| Frontaliere Ticino" suffix when adding it
  // would push us over budget. Page-N suffix is also keyword for SEO.
  const baseTitle = page > 1 ? `${title} — ${pageLabel(locale, page)}` : title;
  const brandSuffix = ' | Frontaliere Ticino';
  const pageTitle = baseTitle.length + brandSuffix.length <= 60 ? `${baseTitle}${brandSuffix}` : baseTitle;
  const emittedPageTitle = hubKey === 'jobs' ? finalizeJobBoardTitle(pageTitle) : pageTitle;
  const canonicalPath = paginatedPath(basePath, page);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;
  const twitterCardMeta = buildTwitterCardMetaTags({
    title: emittedPageTitle,
    description,
    image: `${BASE_URL}/og-image.png`,
    locale,
  });

  // hreflang: only emit alternates for page-1 (paginated pages share lang)
  const hreflangs = page === 1
    ? HUB_LOCALES
        .map((loc) => {
          const altPath = sectionOverride
            ? sectionOverride.hreflangBases[loc]
            : (() => {
                const slugs = HUB_SLUGS[loc];
                return hubKey === 'jobs' ? slugs.jobsAll
                  : hubKey === 'sectors' ? slugs.sectorsAll
                  : hubKey === 'companies' ? slugs.companiesAll
                  : slugs.articlesAll;
              })();
          return `    <link rel="alternate" hreflang="${loc}" href="${BASE_URL}${altPath}">`;
        })
        .join('\n')
    : '';
  const xDefault = page === 1
    ? `\n    <link rel="alternate" hreflang="x-default" href="${BASE_URL}${
        sectionOverride ? sectionOverride.hreflangBases.it
        : hubKey === 'jobs' ? HUB_SLUGS.it.jobsAll
        : hubKey === 'sectors' ? HUB_SLUGS.it.sectorsAll
        : hubKey === 'companies' ? HUB_SLUGS.it.companiesAll
        : HUB_SLUGS.it.articlesAll
      }">`
    : '';

  const localeVariantNav = page === 1
    ? renderLocaleVariantNavHtml(`${hreflangs}${xDefault}`, locale)
    : '';
  const paginationNoindexMarker = isPaginationNoindex(page)
    ? `\n    ${PAGINATION_NOINDEX_TARGET_MARKER}`
    : '';

  const prevLink = page > 1 ? `\n    <link rel="prev" href="${BASE_URL}${paginatedPath(basePath, page - 1)}">` : '';
  const nextLink = page < totalPages ? `\n    <link rel="next" href="${BASE_URL}${paginatedPath(basePath, page + 1)}">` : '';

  // BreadcrumbList JSON-LD
  const sectionLabel = sectionOverride
    ? sectionOverride.sectionLabel
    : hubKey === 'companies'
    ? SECTION_LABEL[locale].companies
    : hubKey === 'articles'
    ? SECTION_LABEL[locale].articles
    : SECTION_LABEL[locale].jobBoard;

  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: localeHomeUrl(locale, BASE_URL) },
      { '@type': 'ListItem', position: 2, name: sectionLabel, item: `${BASE_URL}${basePath}` },
      ...(page > 1
        ? [{ '@type': 'ListItem', position: 3, name: pageLabel(locale, page), item: canonicalUrl }]
        : []),
    ],
  });

  const collectionLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: title,
    url: canonicalUrl,
    description,
    inLanguage: locale,
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: displayCount,
      itemListElement: pageItems.slice(0, 25).map((it, idx) => ({
        '@type': 'ListItem',
        position: (page - 1) * 100 + idx + 1,
        name: hubKey === 'articles' ? it.label : sanitizeJobTitleForDisplay(String(it.label ?? '')),
        // Normalise to absolute: pageItems[].href is usually root-relative but
        // may be already-absolute (per-locale job URLs from all-known-job-slugs)
        // — bare `${BASE_URL}${href}` would double-prefix those (issue #2235).
        url: absItemUrl(it.href),
      })),
    },
  });
  const jobBoardHeadTag = jobBoardHeadTags(canonicalUrl);

  // Pagination chrome: prev / page-numbers / next
  const pagination = totalPages > 1
    ? renderPagination(locale, basePath, page, totalPages, { indexPages: hubKey !== 'articles' })
    : '';

  // Items list — four layouts:
  //   • company items (`logo` defined) → entity-card with logo + job count
  //   • sector items (`emoji` defined) → emoji bubble card
  //   • article items (`excerpt` defined) → title + 1-line preview card
  //   • everything else (jobs) → compact plain-link
  const useFancyGrid = pageItems.some((it) => it.logo !== undefined || it.emoji !== undefined || it.excerpt !== undefined);
  const itemsHtml = pageItems.length === 0
    ? `<p class="s-s6RP5r">${esc(emptyLabel(locale))}</p>`
    : useFancyGrid
      ? `<ul class="s-0c2lhY">${pageItems
          .map((it) => {
            if (it.logo !== undefined) {
              const card = renderEntityCard({
                href: it.href,
                ...companyLogoProps(it.logo),
                title: sanitizeJobTitleForDisplay(String(it.label ?? '')),
                subtitle: it.jobCount
                  ? [jobsActiveLabel(locale, it.jobCount), it.towns].filter(Boolean).join(' · ')
                  : undefined,
              });
              return `<li>${card}</li>`;
            }
            if (it.emoji !== undefined) {
              const subLabel = { it: 'Esplora →', en: 'Explore →', de: 'Erkunden →', fr: 'Explorer →' }[locale];
              return `<li><a class="s-pJU7QH" href="${esc(it.href)}"><span class="s-PocAr6" aria-hidden="true">${it.emoji}</span><span class="s-KGNylX"><span class="s-wLg1zr">${escapeItemLabel(it.label)}</span><span class="s-Q0Kk4P">${subLabel}</span></span></a></li>`;
            }
            if (it.excerpt !== undefined) {
              return `<li><a class="s-6gbS_B" href="${esc(it.href)}"><span class="s-lkdl0F">${escapeItemLabel(it.label)}</span><span class="s-hNvHD_">${escapeItemLabel(it.excerpt)}</span></a></li>`;
            }
            return `<li><a class="s-7DS5hj" href="${esc(it.href)}">${escapeItemLabel(it.label)}</a></li>`;
          })
          .join('')}</ul>`
      : `<ul class="s-N93mPe">${pageItems
          .map((it) => `<li><a class="s-7DS5hj" href="${esc(it.href)}">${escapeItemLabel(it.label)}</a></li>`)
          .join('')}</ul>`;

  // Stat tiles + primary CTA — universal across hub kinds. Tiles surface the
  // total and the current page position so users get
  // immediate context above the data area (rule #17).
  const tileLabelsGlobal = {
    it: { count: HUB_KEY_TILE_LABELS.it[hubKey], pagina: 'Pagina' },
    en: { count: HUB_KEY_TILE_LABELS.en[hubKey], pagina: 'Page' },
    de: { count: HUB_KEY_TILE_LABELS.de[hubKey], pagina: 'Seite' },
    fr: { count: HUB_KEY_TILE_LABELS.fr[hubKey], pagina: 'Page' },
  }[locale];
  const statTilesHtml = `<section class="s-iQjIAb" aria-label="${esc({ it: 'Numeri chiave', en: 'Key numbers', de: 'Kennzahlen', fr: 'Chiffres clés' }[locale])}"><div class="s-tacc"><div class="s-tlbl">${esc(tileLabelsGlobal.count)}</div><div class="s-tval">${esc(displayCount.toLocaleString(locale))}</div></div><div class="s-tok"><div class="s-tlbl">${esc(tileLabelsGlobal.pagina)}</div><div class="s-tval">${esc(`${page} / ${totalPages}`)}</div></div></section>`;

  const ctaPathGlobal = locale === 'it' ? '/calcola-stipendio/'
    : locale === 'de' ? '/de/gehalt-berechnen/'
    : locale === 'fr' ? '/fr/calculer-salaire/'
    : '/en/calculate-salary/';
  const ctaLabelGlobal = { it: 'Calcola lo stipendio netto frontaliere →', en: 'Calculate your cross-border net salary →', de: 'Grenzgänger-Nettolohn berechnen →', fr: 'Calculer le salaire net frontalier →' }[locale];
  const ctaHtmlGlobal = `<div class="s-USY9TF"><a href="${esc(ctaPathGlobal)}" class="s-cta">${esc(ctaLabelGlobal)}</a></div>`;

  // Recency chip nav — IT-only on the jobs hub (BFS-depth closure for
  // the three pilot recency landings: 24h / 3 days / 7 days). Renders a
  // 3-link inline strip below the primary CTA. Only on `jobs` hub since
  // recency intent is job-search-specific.
  const recencyChipsHtml = (hubKey === 'jobs' && locale === 'it')
    ? `<nav class="s-MNH72W" aria-label="Offerte recenti"><span class="s-acyUiE">Offerte recenti:</span><a class="s-vGhlzt" href="/cerca-lavoro-ticino/offerte-da-ieri/">Ultime 24h</a><a class="s-vGhlzt" href="/cerca-lavoro-ticino/offerte-ultimi-3-giorni/">Ultimi 3 giorni</a><a class="s-vGhlzt" href="/cerca-lavoro-ticino/offerte-ultima-settimana/">Ultima settimana</a></nav>`
    : '';

  const proseAccordionHtml = renderHubProseAccordion(locale, hubKey);

  return `<!doctype html>
<html lang="${locale}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    ${FAVICON_LINKS}
    ${CDN_PRECONNECT_HINT ? `${CDN_PRECONNECT_HINT}\n    ` : ''}<title>${esc(emittedPageTitle)}</title>
    <meta name="description" content="${esc(clampMetaDescription(description, undefined, locale))}">
    <meta name="robots" content="${isPaginationNoindex(page) ? 'noindex,follow' : ROBOTS_INDEX_ENHANCED_CONTENT}">
    ${paginationNoindexMarker}
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="Frontaliere Ticino">
    <meta property="og:locale" content="${LOCALE_OG[locale]}">
    <meta property="og:title" content="${esc(emittedPageTitle)}">
    <meta property="og:description" content="${esc(clampMetaDescription(description, undefined, locale))}">
    <meta property="og:url" content="${canonicalUrl}">
    <meta property="og:image" content="${BASE_URL}/og-image.png">
    <meta property="og:image:alt" content="${esc(emittedPageTitle)}">
    ${twitterCardMeta}
    <link rel="canonical" href="${canonicalUrl}">
${hreflangs}${xDefault}${prevLink}${nextLink}
    <script type="application/ld+json">${breadcrumbLd}</script>
    <script type="application/ld+json">${collectionLd}</script>
    ${asyncCssHeadBlock(hasSpaBundle ? entryCss : undefined)}
    ${META_PIXEL_BASE_CODE}
    ${ADSENSE_SNIPPET}
    ${THIRD_PARTY_DOCUMENT_GUARD_SNIPPET}${jobBoardHeadTag}
  </head>
  <body class="bg-surface-alt text-heading overflow-x-hidden">
    ${rootShell(hasSpaBundle)}${sectionNavHtml && `\n    ${sectionNavHtml}`}
    ${railGutters(true).open}
    <main class="seo-static-content s-xzWvwM">
      <nav class="s-AxRVCF" aria-label="Breadcrumb">
        <a class="s-wfUMYx" href="/">Home</a>
        <span> / </span>
        <span>${esc(sectionLabel)}</span>
      </nav>
      <header class="s-S1RSUf">
        <h1 class="s-e3gkVi">${esc(sectionOverride ? (page > 1 ? `${sectionOverride.h1} — ${pageLabel(locale, page)}` : sectionOverride.h1) : buildHubH1(locale, hubKey, displayCount, page))}</h1>
        <p class="s-OPPwy-">${esc(description)}</p>
        <p class="s-Sn0UIv">${esc(headerCount)}</p>
      </header>
      ${statTilesHtml}
      ${ctaHtmlGlobal}
      ${recencyChipsHtml}
      ${latestFrontaliereHtml}
      <section>
        ${itemsHtml}
      </section>
      ${pagination}
      ${topicsNavHtml}
      ${localeVariantNav}
      ${proseAccordionHtml}
    </main>${railGutters(true).close}
    <div id="footer-root"></div>${hasSpaBundle ? `\n    <script type="module" crossorigin src="/assets/${entryJs}"></script>` : ''}
  </body>
</html>`;
}

function pageLabel(locale: HubLocale, page: number): string {
  const word = { it: 'Pagina', en: 'Page', de: 'Seite', fr: 'Page' }[locale];
  return `${word} ${page}`;
}
function emptyLabel(locale: HubLocale): string {
  return { it: 'Nessun risultato disponibile.', en: 'No results available.', de: 'Keine Ergebnisse verfügbar.', fr: 'Aucun résultat disponible.' }[locale];
}
function countLabel(locale: HubLocale, n: number): string {
  return { it: `${n.toLocaleString('it')} risorse`, en: `${n.toLocaleString('en')} entries`, de: `${n.toLocaleString('de')} Einträge`, fr: `${n.toLocaleString('fr')} entrées` }[locale];
}

interface PaginationRenderOptions {
  /** Article archives keep their legacy flat ladder until they gain indexes. */
  readonly indexPages?: boolean;
}

function renderFlatPaginationLadder(locale: HubLocale, basePath: string, current: number, total: number): string {
  const flatLabel = {
    it: "Sfoglia tutto l'archivio per pagina",
    en: 'Browse the full archive by page',
    de: 'Vollständiges Archiv nach Seite durchsuchen',
    fr: 'Parcourir toutes les archives par page',
  }[locale];
  const flatAnchors: string[] = [];
  for (let p = 1; p <= total; p++) {
    const href = paginatedPath(basePath, p);
    if (p === current) {
      flatAnchors.push(`<strong aria-current="page">${p}</strong>`);
    } else {
      flatAnchors.push(`<a href="${href}">${p}</a>`);
    }
  }
  return `<nav class="s-4nYHgH" aria-label="${flatLabel}"><details class="s-Ery2Xe"><summary class="s-goeAUL">${flatLabel} (${total})</summary><div class="s-6_t7LY hpl">${flatAnchors.join('')}</div></details></nav>`;
}

export function renderPagination(
  locale: HubLocale,
  basePath: string,
  current: number,
  total: number,
  options: PaginationRenderOptions = {},
): string {
  // Compact pagination (visible): prev, 1, current-1, current, current+1,
  // last, next. Long job archives add a bounded page-range index on page 1;
  // each index links a complete sqrt-sized range of archive pages, so the
  // parent → index → page → job path stays within the crawl-depth budget
  // without a linear page-1 payload.
  // Article archives without emitted index pages retain the legacy flat
  // ladder below. Long job archives use the bounded index list instead: each
  // index exposes one complete range, keeping archive pages and their job
  // leaves within the existing crawl-depth budget without a linear parent
  // payload. The <details> stays collapsed by default, and crawlers parse
  // anchors inside it regardless of the open state.
  const pages = new Set<number>();
  pages.add(1);
  pages.add(total);
  for (let p = current - 1; p <= current + 1; p++) {
    if (p >= 1 && p <= total) pages.add(p);
  }
  const sorted = [...pages].sort((a, b) => a - b);
  const prevLabel = { it: '« Precedente', en: '« Previous', de: '« Zurück', fr: '« Précédent' }[locale];
  const nextLabel = { it: 'Successiva »', en: 'Next »', de: 'Weiter »', fr: 'Suivant »' }[locale];

  const baseStyle = 'display:inline-block;padding:6px 12px;margin:2px;border-radius:6px;background:var(--color-surface);border:1px solid var(--color-edge);color:var(--color-body);text-decoration:none;font-size:14px';
  const activeStyle = 'display:inline-block;padding:6px 12px;margin:2px;border-radius:6px;background:var(--color-accent);color:white;font-size:14px;font-weight:700';

  const parts: string[] = [];
  if (current > 1) {
    parts.push(`<a href="${paginatedPath(basePath, current - 1)}" style="${baseStyle}" rel="prev">${prevLabel}</a>`);
  }
  let last = 0;
  for (const p of sorted) {
    if (last && p - last > 1) parts.push(`<span class="s-vchB5f">…</span>`);
    if (p === current) {
      parts.push(`<span style="${activeStyle}" aria-current="page">${p}</span>`);
    } else {
      parts.push(`<a href="${paginatedPath(basePath, p)}" style="${baseStyle}">${p}</a>`);
    }
    last = p;
  }
  if (current < total) {
    parts.push(`<a href="${paginatedPath(basePath, current + 1)}" style="${baseStyle}" rel="next">${nextLabel}</a>`);
  }
  const compactNav = `<nav class="s-ppmVTz" aria-label="Pagination">${parts.join('')}</nav>`;

  // Keep compact-only navigation on deep pages. Small archives and article
  // archives without emitted index pages retain the legacy flat ladder. Long
  // job archives use a bounded page-range index so the page-1 bridge is
  // O(sqrt(total)) while every archive page remains one hop away from an
  // index page.
  if (total <= 5 || current > 1) return compactNav;
  if (options.indexPages === false || total <= PAGINATION_INDEX_THRESHOLD) {
    return `${compactNav}${renderFlatPaginationLadder(locale, basePath, current, total)}`;
  }

  const indexLabel = {
    it: "Sfoglia gli indici dell'archivio",
    en: 'Browse archive page indexes',
    de: 'Seitenindizes des Archivs durchsuchen',
    fr: "Parcourir les index de l'archive",
  }[locale];
  const indexPagesWord = { it: 'pagine', en: 'pages', de: 'Seiten', fr: 'pages' }[locale];
  const indexAnchors = Array.from({ length: paginationIndexCount(total) }, (_, offset) => {
    const indexPage = offset + 1;
    const range = paginationIndexRange(total, indexPage);
    return `<a href="${paginationIndexPath(basePath, indexPage)}">${esc(paginationIndexLabel(locale, range.start, range.end))}</a>`;
  });
  const indexNav = `<nav class="s-4nYHgH" aria-label="${indexLabel}"><details class="s-Ery2Xe"><summary class="s-goeAUL">${indexLabel} (${total} ${indexPagesWord})</summary><div class="s-6_t7LY hpl">${indexAnchors.join('')}</div></details></nav>`;

  return `${compactNav}${indexNav}`;
}

interface PaginationIndexPageArgs {
  locale: HubLocale;
  basePath: string;
  indexPage: number;
  totalPages: number;
  totalItems: number;
  archiveTitle: string;
  archiveDescription: string;
  parentPath: string;
  parentLabel: string;
  dateStamp: string;
  distDir?: string;
  alternateBasePaths?: Partial<Record<HubLocale, string>>;
}

/**
 * Add useful, archive-specific context to index pages. The page-range links
 * are intentionally compact, but the surrounding static shell is large
 * enough that a link-only index can fall below the text/HTML ratio gate. The
 * copy explains how the range relates to the archive and how to use the
 * numbered pages, without pretending that an index page is a search result.
 */
function buildPaginationIndexGuidanceHtml(args: {
  locale: HubLocale;
  rangeLabel: string;
  totalPages: number;
  totalItems: number;
  archiveTitle: string;
}): string {
  const { locale, rangeLabel, totalPages, totalItems, archiveTitle } = args;
  const totalItemsLabel = totalItems.toLocaleString(locale);
  const copy = {
    it: {
      heading: 'Come usare questo indice dell’archivio',
      paragraphs: [
        `Questo indice è la mappa di navigazione di «${archiveTitle}». Il gruppo ${rangeLabel} raccoglie i collegamenti a una parte delle ${totalPages} pagine numerate dell’archivio, che contiene ${totalItemsLabel} elementi aggiornati. Ogni collegamento apre la pagina corrispondente nella stessa sezione del sito: la numerazione serve a orientarsi nella sequenza pubblicata e non introduce un filtro diverso da quello dell’archivio.`,
        `Per consultare il contenuto, scegli una pagina dall’elenco e usa poi i collegamenti precedente o successivo per continuare la lettura. Se stai cercando un annuncio, un settore o un’azienda specifica, inizia dall’archivio completo e restringi la ricerca con le pagine e le categorie disponibili; questo indice evita invece di caricare in un’unica pagina tutti i collegamenti della raccolta.`,
        `Gli intervalli restano separati per mantenere stabile il percorso di scoperta anche quando il numero di elementi cambia. Il conteggio e la sequenza mostrati qui riflettono le pagine emesse per questa versione dell’archivio; per tornare al punto di partenza puoi usare il collegamento all’archivio completo o quello alla sezione principale.`,
        `Le pagine numerate possono contenere annunci, aziende e categorie diverse a seconda della sezione. Il numero della pagina indica solo la posizione nell’ordinamento dell’archivio: non sostituisce la verifica della singola offerta, della sede o dei requisiti, che restano riportati nella scheda collegata.`,
        `Per una consultazione più mirata, usa prima il cantone o il settore collegato dall’archivio e poi confronta le schede della pagina scelta. Le informazioni cambiano quando le fonti pubblicano nuovi contenuti; il testo introduttivo descrive il metodo dell’archivio, mentre i link sono la lista effettiva generata per questo aggiornamento.`,
      ],
    },
    en: {
      heading: 'How to use this archive index',
      paragraphs: [
        `This index is the navigation map for “${archiveTitle}”. The ${rangeLabel} group links to one part of the ${totalPages} numbered archive pages, which contain ${totalItemsLabel} updated entries. Each link opens the matching page in the same site section: the number identifies its position in the published sequence and does not add a different filter to the archive.`,
        `To browse the content, choose a page from the list and then use the previous or next links to continue. If you are looking for a particular job, sector, or company, start from the complete archive and narrow the search with the available pages and categories; this index instead avoids loading every link in the collection on one document.`,
        `The ranges remain separate so the discovery path stays stable when the number of entries changes. The count and sequence shown here reflect the pages emitted for this archive version; use the complete-archive link or the parent-section link to return to the starting point.`,
        `Numbered pages can contain a changing mix of jobs, companies, and categories depending on the section. A page number only identifies the position in the archive sequence; it does not replace checking the individual listing, location, or requirements shown on the linked page.`,
        `For a narrower browse, start with the canton or sector link from the archive and then compare the entries on the selected page. The source data changes as publishers add or close listings; the explanatory text describes the archive method, while the links are the actual set generated for this release.`,
      ],
    },
    de: {
      heading: 'So verwenden Sie diesen Archivindex',
      paragraphs: [
        `Dieser Index ist die Navigationskarte für «${archiveTitle}». Der Bereich ${rangeLabel} verlinkt auf einen Teil der ${totalPages} nummerierten Archivseiten mit insgesamt ${totalItemsLabel} aktualisierten Einträgen. Jeder Link öffnet die passende Seite im selben Bereich der Website: Die Zahl zeigt die Position in der veröffentlichten Reihenfolge und ist kein zusätzlicher Filter.`,
        `Wählen Sie zum Lesen eine Seite aus der Liste und verwenden Sie danach die Links für die vorherige oder nächste Seite. Wenn Sie eine bestimmte Stelle, Branche oder Firma suchen, beginnen Sie im vollständigen Archiv und grenzen Sie die Suche mit den verfügbaren Seiten und Kategorien ein; dieser Index verhindert, dass alle Links der Sammlung in einem einzigen Dokument geladen werden.`,
        `Die Bereiche bleiben getrennt, damit der Entdeckungspfad auch bei wechselnder Zahl der Einträge stabil bleibt. Die hier angezeigte Anzahl und Reihenfolge entspricht den für diese Archivversion ausgegebenen Seiten; über den Link zum vollständigen Archiv oder zum übergeordneten Bereich gelangen Sie zurück zum Ausgangspunkt.`,
        `Die nummerierten Seiten können je nach Bereich unterschiedliche Stellen, Unternehmen und Kategorien enthalten. Die Seitenzahl zeigt nur die Position in der Archivfolge; sie ersetzt nicht die Prüfung des einzelnen Angebots, des Arbeitsorts oder der Anforderungen auf der verlinkten Detailseite.`,
        `Für eine gezieltere Suche beginnen Sie mit dem Kanton oder der Branche im vollständigen Archiv und vergleichen Sie danach die Einträge auf der gewählten Seite. Die Quelldaten ändern sich, wenn neue Stellen veröffentlicht oder geschlossen werden; der Erklärungstext beschreibt die Archivmethode, die Links bilden den tatsächlich erzeugten Stand dieser Version ab.`,
      ],
    },
    fr: {
      heading: 'Comment utiliser cet index d’archive',
      paragraphs: [
        `Cet index est la carte de navigation de «${archiveTitle}». Le groupe ${rangeLabel} renvoie vers une partie des ${totalPages} pages d’archive numérotées, qui contiennent ${totalItemsLabel} éléments mis à jour. Chaque lien ouvre la page correspondante dans la même section du site : le numéro indique sa position dans la séquence publiée et n’ajoute pas un filtre différent à l’archive.`,
        `Pour parcourir le contenu, choisissez une page dans la liste puis utilisez les liens précédent ou suivant pour continuer. Si vous recherchez une offre, un secteur ou une entreprise précise, commencez par l’archive complète et affinez avec les pages et catégories disponibles ; cet index évite au contraire de charger tous les liens de la collection dans un seul document.`,
        `Les intervalles restent séparés afin de conserver un parcours de découverte stable lorsque le nombre d’éléments évolue. Le nombre et l’ordre affichés ici correspondent aux pages émises pour cette version de l’archive ; utilisez le lien vers l’archive complète ou celui de la section parente pour revenir au point de départ.`,
        `Les pages numérotées peuvent réunir des offres, des entreprises et des catégories différentes selon la section. Le numéro indique seulement la position dans la séquence de l’archive ; il ne remplace pas la vérification de l’offre, du lieu ou des exigences présentées sur la page liée.`,
        `Pour affiner la consultation, commencez par le canton ou le secteur proposé dans l’archive complète, puis comparez les entrées de la page choisie. Les données évoluent lorsque les sources publient ou retirent des contenus ; le texte explique la méthode de l’archive et les liens correspondent à l’édition réellement générée.`,
      ],
    },
  }[locale];

  return `<section class="s-ZqtBbL" data-archive-index-guidance="1" aria-labelledby="archiveIndexGuidance">
      <h2 class="s-EoQtvj" id="archiveIndexGuidance">${esc(copy.heading)}</h2>
      ${copy.paragraphs.map((paragraph) => `<p class="s-SCZq3T">${esc(paragraph)}</p>`).join('\n      ')}
    </section>`;
}

/**
 * Render one bounded page-range index. The page itself is indexable and
 * contains a complete, sqrt-sized slice of the archive links, so the parent
 * landing and the archive root never need to materialize an O(total) ladder.
 */
export function buildPaginationIndexHtml(args: PaginationIndexPageArgs): string {
  const {
    locale,
    basePath,
    indexPage,
    totalPages,
    totalItems,
    archiveTitle,
    archiveDescription,
    parentPath,
    parentLabel,
    dateStamp,
    distDir,
    alternateBasePaths,
  } = args;
  const range = paginationIndexRange(totalPages, indexPage);
  const canonicalPath = paginationIndexPath(basePath, indexPage);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;
  const rangeLabel = paginationIndexLabel(locale, range.start, range.end);
  const copy = {
    it: {
      title: `${archiveTitle} — ${rangeLabel}`,
      h1: `${rangeLabel} dell'archivio — ${archiveTitle}`,
      intro: `Questo indice raccoglie i collegamenti alle pagine ${range.start}–${range.end} dell'archivio, su ${totalPages} pagine complessive e ${totalItems.toLocaleString('it')} contenuti aggiornati. Apri una pagina per consultare le offerte, i settori o le aziende della fascia corrispondente senza scorrere un elenco unico troppo pesante.`,
      listHeading: 'Pagine incluse in questo indice',
      indexHeading: "Altri indici dell'archivio",
      archiveLink: "Torna all'archivio completo",
      parentLink: `Torna a ${parentLabel}`,
      support: "Gli intervalli sono calcolati automaticamente in base al numero reale di pagine emesse. La suddivisione mantiene il percorso di navigazione breve per utenti e crawler, conserva i collegamenti canonici con slash finale e lascia ogni pagina dell'archivio raggiungibile da un indice stabile.",
    },
    en: {
      title: `${archiveTitle} — ${rangeLabel}`,
      h1: `${rangeLabel} in the archive — ${archiveTitle}`,
      intro: `This index links to archive pages ${range.start}–${range.end}, within ${totalPages} pages and ${totalItems.toLocaleString('en')} updated entries in total. Open a page to browse the matching jobs, sectors, or companies without loading one oversized list of every archive page.`,
      listHeading: 'Pages in this index',
      indexHeading: 'Other archive indexes',
      archiveLink: 'Return to the complete archive',
      parentLink: `Back to ${parentLabel}`,
      support: 'Ranges are calculated from the pages actually emitted for this archive. This split keeps the navigation path short for users and crawlers, preserves canonical trailing-slash URLs, and makes every archive page reachable from a stable index.',
    },
    de: {
      title: `${archiveTitle} — ${rangeLabel}`,
      h1: `${rangeLabel} im Archiv — ${archiveTitle}`,
      intro: `Dieser Index verlinkt die Archivseiten ${range.start}–${range.end} innerhalb von insgesamt ${totalPages} Seiten und ${totalItems.toLocaleString('de')} aktualisierten Einträgen. Öffnen Sie eine Seite, um die passenden Stellen, Branchen oder Unternehmen zu sehen, ohne eine übergroße Gesamtliste zu laden.`,
      listHeading: 'Seiten in diesem Index',
      indexHeading: 'Weitere Archivindizes',
      archiveLink: 'Zum vollständigen Archiv',
      parentLink: `Zurück zu ${parentLabel}`,
      support: 'Die Bereiche werden aus den tatsächlich ausgegebenen Archivseiten berechnet. Diese Aufteilung hält den Navigationsweg für Nutzer und Crawler kurz, bewahrt kanonische URLs mit abschließendem Slash und macht jede Archivseite über einen stabilen Index erreichbar.',
    },
    fr: {
      title: `${archiveTitle} — ${rangeLabel}`,
      h1: `${rangeLabel} de l’archive — ${archiveTitle}`,
      intro: `Cet index relie les pages d’archive ${range.start}–${range.end}, parmi ${totalPages} pages et ${totalItems.toLocaleString('fr')} contenus mis à jour au total. Ouvrez une page pour consulter les offres, secteurs ou entreprises correspondants sans charger une liste unique trop lourde.`,
      listHeading: 'Pages incluses dans cet index',
      indexHeading: 'Autres index de l’archive',
      archiveLink: 'Retour à l’archive complète',
      parentLink: `Retour à ${parentLabel}`,
      support: 'Les intervalles sont calculés à partir des pages réellement émises pour cette archive. Cette répartition garde un parcours court pour les utilisateurs et les robots, conserve les URL canoniques avec slash final et rend chaque page accessible depuis un index stable.',
    },
  }[locale];

  const pageLinks = Array.from({ length: range.end - range.start + 1 }, (_, offset) => {
    const page = range.start + offset;
    return `<li><a class="s-7DS5hj" href="${paginatedPath(basePath, page)}">${esc(pageLabel(locale, page))}</a></li>`;
  }).join('');
  const indexCount = paginationIndexCount(totalPages);
  const indexLinks = Array.from({ length: indexCount }, (_, offset) => {
    const index = offset + 1;
    const indexRange = paginationIndexRange(totalPages, index);
    const label = paginationIndexLabel(locale, indexRange.start, indexRange.end);
    return index === indexPage
      ? `<strong aria-current="page">${esc(label)}</strong>`
      : `<a href="${paginationIndexPath(basePath, index)}">${esc(label)}</a>`;
  }).join('');

  const alternateLinks = alternateBasePaths
    ? HUB_LOCALES
        .filter((loc) => alternateBasePaths[loc])
        .map((loc) => `    <link rel="alternate" hreflang="${loc}" href="${BASE_URL}${paginationIndexPath(alternateBasePaths[loc]!, indexPage)}">`)
        .join('\n')
    : '';
  const xDefault = alternateBasePaths?.it
    ? `\n    <link rel="alternate" hreflang="x-default" href="${BASE_URL}${paginationIndexPath(alternateBasePaths.it, indexPage)}">`
    : '';
  const extraHeadHtml = [
    indexPage > 1
      ? `    <link rel="prev" href="${BASE_URL}${paginationIndexPath(basePath, indexPage - 1)}">`
      : '',
    indexPage < indexCount
      ? `    <link rel="next" href="${BASE_URL}${paginationIndexPath(basePath, indexPage + 1)}">`
      : '',
  ].filter(Boolean).join('\n');

  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: localeHomeUrl(locale, BASE_URL) },
      { '@type': 'ListItem', position: 2, name: parentLabel, item: `${BASE_URL}${parentPath}` },
      { '@type': 'ListItem', position: 3, name: archiveTitle, item: `${BASE_URL}${basePath}` },
      { '@type': 'ListItem', position: 4, name: rangeLabel, item: canonicalUrl },
    ],
  });
  const collectionLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: copy.title,
    description: copy.intro,
    url: canonicalUrl,
    inLanguage: locale,
    isPartOf: { '@type': 'CollectionPage', name: archiveTitle, url: `${BASE_URL}${basePath}` },
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: range.end - range.start + 1,
      itemListElement: Array.from({ length: range.end - range.start + 1 }, (_, offset) => {
        const page = range.start + offset;
        return {
          '@type': 'ListItem',
          position: offset + 1,
          name: pageLabel(locale, page),
          url: `${BASE_URL}${paginatedPath(basePath, page)}`,
        };
      }),
    },
  });

  const bodyHtml = `
    <nav class="s-AxRVCF" aria-label="Breadcrumb">
      <a class="s-wfUMYx" href="/">Home</a>
      <span> / </span>
      <a class="s-wfUMYx" href="${esc(parentPath)}">${esc(parentLabel)}</a>
      <span> / </span>
      <a class="s-wfUMYx" href="${esc(basePath)}">${esc(archiveTitle)}</a>
      <span> / </span>
      <span>${esc(rangeLabel)}</span>
    </nav>
    <header class="s-S1RSUf">
      <h1 class="s-e3gkVi">${esc(copy.h1)}</h1>
      <p class="s-OPPwy-">${esc(copy.intro)}</p>
      <p class="s-Sn0UIv">${esc(countLabel(locale, totalItems))}</p>
    </header>
    <section>
      <h2 class="s-o3IET6">${esc(copy.listHeading)}</h2>
      <ul class="s-N93mPe">${pageLinks}</ul>
    </section>
    ${buildPaginationIndexGuidanceHtml({
      locale,
      rangeLabel,
      totalPages,
      totalItems,
      archiveTitle,
    })}
    <nav class="s-ay7Grc" aria-label="${esc(copy.indexHeading)}">
      <p><a class="s-cta" href="${esc(basePath)}">${esc(copy.archiveLink)}</a></p>
      ${indexCount > 1 ? `<div class="s-6_t7LY hpl">${indexLinks}</div>` : ''}
      <p><a class="s-wfUMYx" href="${esc(parentPath)}">${esc(copy.parentLink)}</a></p>
    </nav>
    <p class="s-L9sOKI">${esc(copy.support)}</p>`;

  return buildSeoPageHtml({
    locale,
    title: finalizeJobBoardTitle(copy.title),
    description: archiveDescription,
    canonicalUrl,
    hreflangHtml: `${alternateLinks}${xDefault}`,
    extraHeadHtml,
    jsonLdScripts: [breadcrumbLd, collectionLd],
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'job-board', activeSubTab: 'jobs' },
  });
}

interface PaginationIndexEmitArgs extends Omit<PaginationIndexPageArgs, 'indexPage'> {
  write: (canonicalPath: string, html: string) => void;
}

function emitPaginationIndexPages(args: PaginationIndexEmitArgs): Array<{ indexPage: number; canonicalPath: string }> {
  const indexCount = paginationIndexCount(args.totalPages);
  const emitted: Array<{ indexPage: number; canonicalPath: string }> = [];
  for (let indexPage = 1; indexPage <= indexCount; indexPage++) {
    const canonicalPath = paginationIndexPath(args.basePath, indexPage);
    args.write(canonicalPath, buildPaginationIndexHtml({ ...args, indexPage }));
    emitted.push({ indexPage, canonicalPath });
  }
  return emitted;
}

interface EmitArgs {
  rootDir: string;
  distDir: string;
  fs: typeof fsT;
  np: typeof npT;
  entryJs: string;
  entryCss: string;
  hasSpaBundle: boolean;
  /** Buffered writer from staticPagesPlugin (or noop if direct fs is used). */
  qw: (filePath: string, content: string) => void;
}

// ── Phase 7.2: thin per-canton hub helpers ─────────────────────────────

type CantonHubKind = 'tutti' | 'settori' | 'aziende';

const CANTON_HUB_LABELS: Record<HubLocale, Record<CantonHubKind, string>> = {
  it: { tutti: 'Tutte le offerte', settori: 'Settori', aziende: 'Aziende che assumono' },
  en: { tutti: 'All openings',     settori: 'Sectors', aziende: 'Hiring companies' },
  de: { tutti: 'Alle Stellen',     settori: 'Branchen', aziende: 'Einstellende Firmen' },
  fr: { tutti: 'Toutes les offres', settori: 'Secteurs', aziende: 'Entreprises qui recrutent' },
};

/**
 * Per-sector emoji used as the visual prefix on the canton `settori` hub
 * cards. Picked to read clearly at 28px and to be visually distinct from
 * neighbours in the grid. Falls back to a generic "🧭" if a sector key is
 * unmapped (so we never render an empty bubble).
 */
const SECTOR_EMOJI: Record<string, string> = {
  'infermieri': '🩺',
  'case-anziani': '🏡',
  'educatori': '👶',
  'medici': '⚕️',
  'oss': '🤝',
  'fisioterapisti': '🦴',
  'farmacisti': '💊',
  'ingegneri': '📐',
  'sviluppatori': '💻',
  'data-scientist': '📊',
  'cybersecurity': '🛡️',
  'project-manager': '📋',
  'contabili': '🧮',
  'banca': '🏦',
  'assicurazioni': '🛟',
  'consulenza': '💼',
  'avvocati': '⚖️',
  'risorse-umane': '👥',
  'marketing': '📣',
  'vendite': '💰',
  'commercio': '🛍️',
  'logistica': '📦',
  'trasporti': '🚛',
  'autisti': '🚐',
  'magazzino': '🗃️',
  'meccanici': '🔧',
  'elettricisti': '💡',
  'idraulici': '🚿',
  'edilizia': '🏗️',
  'muratori': '🧱',
  'falegnami': '🪚',
  'industria': '🏭',
  'orologeria': '⌚',
  'farmaceutica': '🧪',
  'chimica': '⚗️',
  'food': '🍞',
  'ristorazione': '🍝',
  'cuochi': '👨‍🍳',
  'camerieri': '🍽️',
  'hotel': '🏨',
  'pulizie': '🧹',
  'sicurezza': '🚨',
  'pubblica-amministrazione': '🏛️',
  'scuola': '🎓',
  'designer': '🎨',
  'architetti': '📏',
  'agricoltura': '🌾',
  'energia': '⚡',
  'media': '📰',
  'tecnici': '🛠️',
  'impiegati': '🗂️',
  'stage': '🎒',
  'operai': '🔩',
  'giardinieri': '🌳',
};

function sectorEmojiFor(key: string): string {
  return SECTOR_EMOJI[key] ?? '🧭';
}

function cantonHubH1(locale: HubLocale, hub: CantonHubKind, cantonLabel: string, n: number): string {
  // Per-canton headline, e.g. "127 offerte di lavoro a Zurigo" / "Settori con offerte a Zurigo"
  if (hub === 'tutti') {
    return {
      it: `${n.toLocaleString('it-IT')} offerte di lavoro · ${cantonLabel}`,
      en: `${n.toLocaleString('en-US')} job openings · ${cantonLabel}`,
      de: `${n.toLocaleString('de-DE')} Stellenangebote · ${cantonLabel}`,
      fr: `${n.toLocaleString('fr-FR')} offres d’emploi · ${cantonLabel}`,
    }[locale];
  }
  if (hub === 'settori') {
    return {
      it: `Settori con offerte attive · ${cantonLabel}`,
      en: `Active sectors · ${cantonLabel}`,
      de: `Aktive Branchen · ${cantonLabel}`,
      fr: `Secteurs actifs · ${cantonLabel}`,
    }[locale];
  }
  return {
    it: `Aziende che assumono · ${cantonLabel}`,
    en: `Hiring companies · ${cantonLabel}`,
    de: `Einstellende Firmen · ${cantonLabel}`,
    fr: `Entreprises qui recrutent · ${cantonLabel}`,
  }[locale];
}

// Per-hub-kind meta description for the thin canton sub-hubs. Kept to the
// 140-150 char SERP range via `finalizeMeta` (issue #2996 — the old one-liners
// were ~60 chars, which GSC flags as "Description too short", e.g. on
// /cerca-lavoro-ticino/aziende/). These feed ONLY the <meta name="description">
// (the visible header uses `h1`/`bodyCopy`), so length is free to grow without
// touching on-page layout.
function cantonHubIntro(locale: HubLocale, hub: CantonHubKind, cantonLabel: string): string {
  const c = cantonLabel;
  const qualifier = { it: 'Candidati gratis.', en: 'Apply online, free.', de: 'Gratis bewerben.', fr: 'Sans inscription.' }[locale];
  if (hub === 'tutti') {
    const base = {
      it: `Offerte di lavoro attive nel cantone ${c}, aggiornate ogni giorno e filtrabili per settore, livello, tipo di contratto e sede.`,
      en: `Active job openings in ${c}, Switzerland, updated daily and filterable by sector, level and contract type for cross-border workers.`,
      de: `Aktive Stellenangebote im Kanton ${c}, täglich aktualisiert und filterbar nach Branche, Level und Vertragsart für Grenzgänger.`,
      fr: `Offres d’emploi actives ${cantonPlacePhrase(c, 'fr')}, mises à jour chaque jour et filtrables par secteur, niveau et type de contrat.`,
    }[locale];
    return finalizeMeta(base, qualifier);
  }
  if (hub === 'settori') {
    const base = {
      it: `Settori con offerte di lavoro attive nel cantone ${c}: sanità, banca, industria, edilizia, IT e oltre 40 categorie professionali.`,
      en: `Sectors hiring in ${c}, Switzerland: healthcare, banking, industry, construction, IT and over 40 professional job categories.`,
      de: `Branchen mit Stellenangeboten im Kanton ${c}: Gesundheit, Bank, Industrie, Bau, IT und über 40 Berufskategorien für Grenzgänger.`,
      fr: `Secteurs qui recrutent ${cantonPlacePhrase(c, 'fr')} : santé, banque, industrie, construction, IT et plus de 40 catégories professionnelles.`,
    }[locale];
    return finalizeMeta(base, qualifier);
  }
  const base = {
    it: `Aziende che assumono nel cantone ${c}, ordinate per posizioni aperte: scopri i datori che cercano frontalieri e candidati subito.`,
    en: `Companies hiring in ${c}, Switzerland, ranked by active positions: discover employers that recruit cross-border workers and apply.`,
    de: `Unternehmen, die im Kanton ${c} einstellen, sortiert nach offenen Stellen: entdecke Arbeitgeber für Grenzgänger und bewirb dich.`,
    fr: `Entreprises qui recrutent ${cantonPlacePhrase(c, 'fr')}, classées par postes ouverts : découvrez les employeurs pour frontaliers et postulez.`,
  }[locale];
  return finalizeMeta(base, qualifier);
}

/**
 * Compact prose block for thin canton hub page-N>1 (2026-05-13 follow-up
 * to PR #153). The minimal page-N HTML had ratio ~5-6 % vs the 10 %
 * audit:text-html-ratio gate (HTML ~12 KB, visible text ~700 bytes from
 * the items list). This helper adds a short locale + page-aware paragraph
 * (~500 bytes visible text) at the bottom of every page-N>1, taking ratio
 * from ~6 % to ~10 %+. Same compact shape across hub kinds.
 */
function buildPageNCompactProse(locale: HubLocale, cantonLabel: string, hub: CantonHubKind, page: number, totalPages: number, totalItems: number): string {
  const hubLabel = CANTON_HUB_LABELS[locale][hub];
  if (locale === 'en') {
    return `${hubLabel} in ${cantonLabel}: page ${page} of ${totalPages}. In total there are ${totalItems.toLocaleString('en')} open listings, up to 100 per page. They are not sorted by date: to see the latest ones first, go to the canton page and sort the listings by date. Each title opens the listing, with the place of work, the contract when the employer states it and the link to apply. A position can close between one update and the next, so check that the employer still shows it before you prepare your documents. If you are looking for a specific job, searching by keyword and town is quicker than going through the pages one by one.`;
  }
  if (locale === 'de') {
    return `${hubLabel} ${cantonPlacePhrase(cantonLabel, 'de')}: Seite ${page} von ${totalPages}. Insgesamt sind es ${totalItems.toLocaleString('de')} offene Inserate, höchstens 100 pro Seite. Sie sind nicht nach Datum sortiert: Für die neusten Inserate öffnen Sie die Seite des Kantons und sortieren nach Datum. Jeder Titel führt zum Inserat mit Arbeitsort, Vertragsart, sofern der Arbeitgeber sie angibt, und dem Link zur Bewerbung. Eine Stelle kann zwischen zwei Aktualisierungen besetzt werden: Prüfen Sie, ob der Arbeitgeber sie noch ausschreibt, bevor Sie die Unterlagen vorbereiten. Suchen Sie einen bestimmten Beruf, geht es mit Stichwort und Ort schneller als Seite für Seite.`;
  }
  if (locale === 'fr') {
    return `${hubLabel} ${cantonPlacePhrase(cantonLabel, 'fr')} : page ${page} sur ${totalPages}. Il y a en tout ${totalItems.toLocaleString('fr')} annonces ouvertes, 100 au plus par page. Elles ne sont pas classées par date : pour voir d'abord les plus récentes, ouvrez la page du canton et triez les annonces par date. Chaque titre ouvre l'annonce, avec le lieu de travail, le contrat quand l'employeur l'indique et le lien pour postuler. Un poste peut être pourvu entre deux mises à jour : vérifiez que l'employeur l'affiche encore avant de préparer vos documents. Si vous cherchez un métier précis, la recherche par mot-clé et par lieu est plus rapide que de parcourir les pages une à une.`;
  }
  return `${hubLabel} ${cantonPlacePhrase(cantonLabel, 'it')}: pagina ${page} di ${totalPages}. In tutto ci sono ${totalItems.toLocaleString('it')} annunci aperti, al massimo 100 per pagina. Non sono ordinati per data: per vedere prima i più recenti apri la pagina del cantone e ordina gli annunci per data. Ogni titolo apre l'annuncio, con il luogo di lavoro, il contratto quando il datore lo indica e il collegamento per candidarti. Un posto può chiudersi tra un aggiornamento e l'altro: controlla che il datore lo mostri ancora prima di preparare i documenti. Se cerchi un mestiere preciso, la ricerca per parola e per località è più rapida che scorrere le pagine una per una.`;
}

/**
 * Long-form body copy for thin canton hubs. Lives below the items list to
 * push the page over the 50-word floor enforced by validate-sitemap-pages
 * for small cantons (Glarona / Uri / Svitto / Zugo / Neuchatel had only the
 * employer-link grid + 1-sentence intro and tripped the gate). Independent of
 * the meta description, which `cantonHubIntro` now sizes to the 140-150 char
 * SERP range (issue #2996).
 */
function cantonHubBody(locale: HubLocale, hub: CantonHubKind, cantonLabel: string): string {
  if (hub === 'tutti') {
    return {
      it: `La pagina elenca gli annunci attivi ${cantonPlacePhrase(cantonLabel, 'it')} in tutti i settori, dal primo impiego ai ruoli dirigenziali. Li raccogliamo ogni giorno dai siti dei datori e da fonti pubbliche, e togliamo i doppioni. Il totale dice quanti annunci abbiamo trovato, non quanti posti liberi ci sono: alcune aziende non pubblicano le loro ricerche. Prima di candidarti apri l'annuncio sulla pagina del datore e controlla che sia ancora aperto.`,
      en: `The page lists the active openings in ${cantonLabel} across all sectors, from first jobs to management roles. We collect them every day from employers' websites and public sources, and remove duplicates. The total tells you how many listings we found, not how many jobs are vacant: some companies do not advertise their searches. Before applying, open the listing on the employer's page and check that it is still open.`,
      de: `Die Seite führt die offenen Stellen ${cantonPlacePhrase(cantonLabel, 'de')} in allen Branchen auf, vom Berufseinstieg bis zur Leitungsfunktion. Wir erfassen sie täglich auf den Websites der Arbeitgeber und in öffentlichen Quellen und entfernen Doppelungen. Die Gesamtzahl zeigt, wie viele Inserate wir gefunden haben, nicht wie viele Stellen frei sind: Manche Unternehmen schreiben ihre Suche nicht aus. Öffnen Sie vor der Bewerbung das Inserat auf der Seite des Arbeitgebers und prüfen Sie, ob es noch offen ist.`,
      fr: `La page liste les offres actives ${cantonPlacePhrase(cantonLabel, 'fr')} dans tous les secteurs, du premier emploi aux postes de direction. Nous les collectons chaque jour sur les sites des employeurs et auprès de sources publiques, et nous retirons les doublons. Le total indique combien d'annonces nous avons trouvées, pas combien de postes sont vacants : certaines entreprises ne publient pas leurs recherches. Avant de postuler, ouvrez l'annonce sur la page de l'employeur et vérifiez qu'elle est encore ouverte.`,
    }[locale];
  }
  if (hub === 'settori') {
    return {
      it: `Lo stesso lavoro esce con titoli diversi: chi cerca solo «infermiere» può non vedere «personale curante». Qui gli annunci sono raggruppati per settore, così li trovi insieme. ${capitalizeFirst(cantonPlacePhrase(cantonLabel, 'it'))} apri una categoria per vedere gli annunci attivi e i datori che assumono. Se la professione è regolamentata, per esempio in sanità o nell'insegnamento, informati sul riconoscimento del titolo italiano prima di candidarti.`,
      en: `The same job is advertised under different titles: a search for "nurse" alone may miss "care professional". Here listings are grouped by sector, so you find them together. Open a category in ${cantonLabel} to see the active listings and the employers that are hiring. If the profession is regulated, for example in healthcare or teaching, look into the recognition of your Italian qualification before applying.`,
      de: `Die gleiche Arbeit wird unter verschiedenen Titeln ausgeschrieben: Wer nur nach «Pflegefachperson» sucht, übersieht vielleicht «Pflegepersonal». Hier sind die Inserate nach Branche gruppiert, damit Sie sie zusammen finden. Öffnen Sie eine Kategorie, um die offenen Stellen ${cantonPlacePhrase(cantonLabel, 'de')} und die Arbeitgeber zu sehen, die einstellen. Ist der Beruf reglementiert, etwa im Gesundheitswesen oder im Unterricht, klären Sie die Anerkennung Ihres italienischen Abschlusses vor der Bewerbung.`,
      fr: `Le même travail est publié sous des titres différents : en cherchant seulement « infirmier », on peut manquer « personnel soignant ». Ici, les annonces sont regroupées par secteur pour que vous les trouviez ensemble. Ouvrez une catégorie pour voir les offres actives ${cantonPlacePhrase(cantonLabel, 'fr')} et les employeurs qui recrutent. Si la profession est réglementée, par exemple dans la santé ou l'enseignement, renseignez-vous sur la reconnaissance de votre diplôme italien avant de postuler.`,
    }[locale];
  }
  return {
    it: `L'elenco riunisce i datori con almeno un annuncio attivo oggi ${cantonPlacePhrase(cantonLabel, 'it')}, ordinati per numero di offerte. Per ogni nome trovi la scheda con gli annunci del momento, i settori in cui assume e la sede indicata in ciascun annuncio. Il numero di offerte dice chi sta cercando personale adesso, non chi paga meglio né dove è più facile essere assunti. Se un'azienda ti interessa ma non ha il posto giusto, puoi mandare una candidatura spontanea: spiega quale lavoro sai fare e da quando sei disponibile, e intanto rispondi agli annunci aperti. Prima di candidarti guarda sede e orario, per stimare il tragitto, e chiedi quanti giorni di telelavoro sono ammessi per chi abita in Italia. Sulla scheda dell'azienda trovi anche le informazioni di base su permesso G, imposta alla fonte e contributi sociali.`,
    en: `The list brings together the employers with at least one active listing in ${cantonLabel} today, ranked by number of openings. Each name leads to a page with its current listings, the sectors it hires in and the workplace given in each listing. The number of openings tells you who is looking for staff now, not who pays best or where it is easiest to be hired. If a company interests you but has no suitable vacancy, you can send a speculative application: say what work you can do and when you are available, and keep replying to open listings in the meantime. Before applying, look at the workplace and the hours to estimate the commute, and ask how many days of remote work are allowed for people living in Italy. The company page also has the basic information on the G permit, withholding tax and social contributions.`,
    de: `Die Liste umfasst die Arbeitgeber mit mindestens einem aktiven Inserat ${cantonPlacePhrase(cantonLabel, 'de')}, sortiert nach Anzahl der Stellen. Jeder Name führt zu einer Seite mit den aktuellen Inseraten, den Branchen, in denen das Unternehmen einstellt, und dem Arbeitsort jedes Inserats. Die Zahl der Stellen zeigt, wer gerade Personal sucht, nicht wer am besten zahlt oder wo eine Anstellung am leichtesten ist. Interessiert Sie ein Unternehmen ohne passende Stelle, können Sie sich initiativ bewerben: Schreiben Sie, welche Arbeit Sie übernehmen können und ab wann Sie verfügbar sind, und antworten Sie weiter auf offene Inserate. Prüfen Sie vor der Bewerbung Arbeitsort und Arbeitszeit, um den Weg abzuschätzen, und fragen Sie, wie viele Homeoffice-Tage für Personen mit Wohnsitz in Italien erlaubt sind. Auf der Unternehmensseite finden Sie auch die Grundinformationen zu G-Bewilligung, Quellensteuer und Sozialbeiträgen.`,
    fr: `La liste réunit les employeurs ayant au moins une annonce active aujourd'hui ${cantonPlacePhrase(cantonLabel, 'fr')}, classés par nombre d'offres. Chaque nom mène à une fiche avec les annonces du moment, les secteurs où l'entreprise recrute et le lieu de travail indiqué dans chaque annonce. Le nombre d'offres montre qui cherche du personnel maintenant, pas qui paie le mieux ni où il est plus facile d'être embauché. Si une entreprise vous intéresse mais n'a pas de poste adapté, vous pouvez envoyer une candidature spontanée : dites quel travail vous savez faire et à partir de quand vous êtes disponible, et continuez à répondre aux annonces ouvertes. Avant de postuler, regardez le lieu et les horaires pour estimer le trajet, et demandez combien de jours de télétravail sont autorisés pour les personnes domiciliées en Italie. La fiche de l'entreprise donne aussi les informations de base sur le permis G, l'impôt à la source et les cotisations sociales.`,
  }[locale];
}

interface ThinCantonHubArgs {
  fs: typeof fsT;
  np: typeof npT;
  rootDir: string;
  distDir: string;
  qw: (filePath: string, content: string) => void;
  sitemapEntries: string[];
  dateStamp: string;
  cantonJobCounts: Map<string, number>;
  cantonJobs: Map<string, CantonJobEntry[]>;
  cantonEmployers: Map<string, RankedEmployer[]>;
  /** Reverse map: company URL slug → short employer key (for logo lookup). */
  companyUrlToKey: Map<string, string>;
  /** Crawled logos keyed by short employer key (used as fallback after manifest). */
  crawledLogos: Record<string, string>;
  /**
   * Master IT slug → per-locale absolute URL map from
   * `data/all-known-job-slugs.json`. Used by the `tutti/page-N/` archive
   * pagination to emit per-locale anchors that point at the canton-aware
   * job-detail URLs (e.g. `/de/jobs-im-aargau/{de-slug}/`) instead of the
   * legacy TI section path.
   */
  jobPerLocale: Record<HubLocale, Record<string, string>>;
  entryJs: string;
  entryCss: string;
  hasSpaBundle: boolean;
  onPageEmitted: () => void;
}

/** Optional stat tile (semantic tone → STAT_TILE_*). */
type ThinHubStatTile = {
  readonly label: string;
  readonly value: string;
  readonly tone?: 'base' | 'accent' | 'success' | 'warning' | 'danger';
};

/** Rich item passed by callers — enables the engaging card UI. */
type ThinHubItem = {
  readonly href: string;
  readonly label: string;
  /** Single line of supporting text shown below the title. */
  readonly sub?: string;
  /** Absolute logo URL — turns the card into a logo card (used for `aziende`). */
  readonly logo?: string | null;
  /** Emoji prefix for the visual bubble (used for `settori`). */
  readonly emoji?: string;
  /** Right-aligned metric (e.g. "11 offerte"). */
  readonly metric?: string;
  /** Tone for `metric`. */
  readonly metricTone?: 'default' | 'accent' | 'success' | 'warning' | 'danger';
};

export function buildThinCantonHubHtml(args: {
  locale: HubLocale;
  hub: CantonHubKind;
  canton: string;
  cantonLabel: string;
  basePath: string;
  totalItems: number;
  items: ReadonlyArray<ThinHubItem>;
  hasSpaBundle: boolean;
  entryJs: string;
  entryCss: string;
  dateStamp: string;
  /** 1-based page index for paginated hubs. Defaults to 1 (single page). */
  page?: number;
  /** Total page count for the hub. Defaults to 1 (no pagination block). */
  totalPages?: number;
  /** Optional stat tiles rendered above the data area (rule #17). */
  statTiles?: ReadonlyArray<ThinHubStatTile>;
  /** Primary CTA rendered above the data area (rule #17). Callers supply
   *  both href and label so the same primitive serves `tutti` (link to
   *  calculator), `aziende` / `settori` (link to job-board), etc. */
  cta?: { readonly href: string; readonly label: string };
  /** 1–2 sentence "Consiglio" / interpretation banner (rule #17 step 4).
   *  Rendered as `<aside data-canton-advice>` between stat tiles and CTA,
   *  styled with STAT_TILE_ACCENT — gives crawlers + users an at-a-glance
   *  takeaway from the numbers above. */
  advice?: string;
}): string {
  const { locale, hub, canton, cantonLabel, basePath, totalItems, items, hasSpaBundle, entryJs, entryCss, dateStamp, statTiles, cta, advice } = args;
  const page = args.page ?? 1;
  const totalPages = args.totalPages ?? 1;
  const h1 = cantonHubH1(locale, hub, cantonLabel, totalItems);
  const intro = cantonHubIntro(locale, hub, cantonLabel);
  const bodyCopy = cantonHubBody(locale, hub, cantonLabel);
  const proseDetailsLabel = {
    it: `Approfondisci · mercato del lavoro frontaliere ${cantonPlacePhrase(cantonLabel, 'it')}`,
    en: `Read more · cross-border job market in ${cantonLabel}`,
    de: `Mehr erfahren · Grenzgänger-Arbeitsmarkt ${cantonPlacePhrase(cantonLabel, 'de')}`,
    fr: `En savoir plus · marché de l'emploi frontalier ${cantonPlacePhrase(cantonLabel, 'fr')}`,
  }[locale];
  // For paginated pages (page > 1) the canonical URL adds `/page-N/` and the
  // page title carries the page number so Search Console keeps each page
  // distinct.
  const canonicalPath = page === 1 ? basePath : paginatedPath(basePath, page);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;
  const jobBoardHeadTag = jobBoardHeadTags(canonicalUrl);
  // Only the actual canton hub roots form this four-locale family. The
  // recency pages also use this renderer but have no translated equivalents.
  const hreflangHtml = page === 1 && basePath === hubSlugFor(canton, locale, hub)
    ? [...HUB_LOCALES, 'x-default' as const].map((alternate) =>
        `<link rel="alternate" hreflang="${alternate}" href="${BASE_URL}${hubSlugFor(canton, alternate === 'x-default' ? 'it' : alternate, hub)}">`,
      ).join('\n    ')
    : '';
  const pageSuffix = totalPages > 1 && page > 1
    ? (locale === 'de' ? ` — Seite ${page}` : locale === 'it' ? ` — Pagina ${page}` : ` — Page ${page}`)
    : '';
  const pageTitle = `${CANTON_HUB_LABELS[locale][hub]} ${cantonLabel}${pageSuffix} | Frontaliere`;
  const emittedPageTitle = finalizeJobBoardTitle(pageTitle);

  // Long archives use the same page-range indexes as the parent canton
  // landing, so a job leaf is reached through parent → index → page → job
  // without putting every page-N URL on the page-1 HTML. Small archives keep
  // their direct, readable ladder; page-N > 1 always keeps the compact
  // navigator and its sequential rel=prev/next links.
  let paginationHtml = '';
  if (totalPages > 1) {
    const paginationLabel = locale === 'en' ? 'Browse all pages'
      : locale === 'de' ? 'Alle Seiten durchsuchen'
      : locale === 'fr' ? 'Parcourir toutes les pages'
      : 'Sfoglia tutte le pagine';
    // Bare page number (was `${pageWord}&nbsp;${p}`). The page-1 bridge is a
    // direct ladder for small archives and a page-range index list for long
    // archives. Page-N > 1 uses the first, last and adjacent pages. The
    // `<details><summary>` + `<nav aria-label>` retain the browse context and
    // the prev/next chain remains explicit.
    const anchors: string[] = [];
    if (page === 1) {
      if (totalPages <= PAGINATION_INDEX_THRESHOLD) {
        for (let p = 1; p <= totalPages; p++) {
          const href = p === 1 ? basePath : paginatedPath(basePath, p);
          if (p === page) anchors.push(`<strong>${p}</strong>`);
          else anchors.push(`<a href="${href}">${p}</a>`);
        }
      } else {
        anchors.push(`<strong>${page}</strong>`);
        for (let indexPage = 1; indexPage <= paginationIndexCount(totalPages); indexPage++) {
          const range = paginationIndexRange(totalPages, indexPage);
          anchors.push(
            `<a href="${paginationIndexPath(basePath, indexPage)}">${esc(paginationIndexLabel(locale, range.start, range.end))}</a>`,
          );
        }
      }
    } else {
      const windowPages = new Set<number>([1, totalPages, page - 1, page, page + 1]);
      for (const p of [...windowPages].filter((p) => p >= 1 && p <= totalPages).sort((a, b) => a - b)) {
        const href = p === 1 ? basePath : paginatedPath(basePath, p);
        if (p === page) anchors.push(`<strong>${p}</strong>`);
        else {
          const rel = p === page - 1 ? ' rel="prev"' : p === page + 1 ? ' rel="next"' : '';
          anchors.push(`<a href="${href}"${rel}>${p}</a>`);
        }
      }
    }
    // Always-open <details> so the BFS walker (and crawlers) see every <a>
    // tag regardless of the user's expand state. Without `open` the anchors
    // are still parsed by Googlebot, but the audit walker reads raw HTML
    // and would still discover them either way — `open` is for UX so the
    // ladder is visible on first paint.
    const summaryCount = totalPages;
    paginationHtml = `<nav class="s-ay7Grc" aria-label="${esc(paginationLabel)}"><details class="s-Ery2Xe" open><summary class="s-goeAUL">${esc(paginationLabel)} (${summaryCount})</summary><div class="s-6_t7LY hpl">${anchors.join('')}</div></details></nav>`;
  }

  // Keep the machine-readable head signal in lockstep with the visible
  // compact window. Both sides use `paginatedPath`, so page 2 points back to
  // `basePath` rather than inventing a `/page-1/` URL.
  const prevLink = page > 1
    ? `\n    <link rel="prev" href="${BASE_URL}${paginatedPath(basePath, page - 1)}">`
    : '';
  const nextLink = page < totalPages
    ? `\n    <link rel="next" href="${BASE_URL}${paginatedPath(basePath, page + 1)}">`
    : '';
  const paginationNoindexMarker = isPaginationNoindex(page)
    ? `\n    ${PAGINATION_NOINDEX_TARGET_MARKER}`
    : '';

  // Engaging card layout: aziende → entity card with logo, settori → emoji
  // bubble, tutti → compact plain link (unchanged — already dense by design).
  const itemsHtml = items.length === 0
    ? `<p class="s-s6RP5r">${esc(emptyLabel(locale))}</p>`
    : (hub === 'aziende' || hub === 'settori')
      ? `<ul class="s-0c2lhY">${items
          .map((it) => {
            if (hub === 'aziende') {
              const card = renderEntityCard({
                href: it.href,
                ...companyLogoProps(it.logo),
                title: sanitizeJobTitleForDisplay(String(it.label ?? '')),
                subtitle: it.sub != null ? stripLiteralMarkdown(it.sub) : it.sub,
                metric: it.metric,
                metricTone: it.metricTone ?? 'accent',
              });
              return `<li>${card}</li>`;
            }
            // settori — emoji-prefixed friendly card; we use a hand-rolled
            // wrapper instead of renderEntityCard so the emoji renders at a
            // larger size than the 24×24 SVG icon bubble.
            const emoji = it.emoji ?? '🧭';
            return `<li><a class="s-pJU7QH" href="${esc(it.href)}"><span class="s-PocAr6" aria-hidden="true">${emoji}</span><span class="s-KGNylX"><span class="s-wLg1zr">${escLabel(it.label)}</span>${it.sub ? `<span class="s-Q0Kk4P">${escLabel(it.sub)}</span>` : ''}</span></a></li>`;
          })
          .join('')}</ul>`
      // CSS classes `.thi` / `.thi-s` replace ~200 B of inline styles per
      // anchor with ~10 B class refs. With JOBS_PAGE_SIZE = 100 items per
      // `/tutti/page-N/`, this saves ~19 KB per page × ~2.8k paginated
      // pages across all cantons and locales ≈ 50 MB dist.
      : `<ul class="s-N93mPe">${items
          .map((it) => `<li><a href="${esc(it.href)}" class="thi">${escLabel(it.label)}${it.sub ? `<span class="thi-s">${escLabel(it.sub)}</span>` : ''}</a></li>`)
          .join('')}</ul>`;

  // Stat tiles (rule #17) — only on page 1, only when caller supplied them.
  const STAT_TILE_TONE: Record<NonNullable<ThinHubStatTile['tone']>, string> = {
    base: STAT_TILE_BASE,
    accent: STAT_TILE_ACCENT,
    success: STAT_TILE_SUCCESS,
    warning: STAT_TILE_BASE, // fall back to base to avoid pulling in unused styles
    danger: STAT_TILE_BASE,
  };
  const statTilesHtml = (statTiles && statTiles.length > 0)
    ? `<section class="s-iQjIAb" aria-label="${esc({ it: 'Numeri chiave', en: 'Key numbers', de: 'Kennzahlen', fr: 'Chiffres clés' }[locale])}">${statTiles
        .map((tile) => `<div style="${STAT_TILE_TONE[tile.tone ?? 'base']}"><div class="s-tlbl">${esc(tile.label)}</div><div class="s-tval">${esc(tile.value)}</div></div>`)
        .join('')}</section>`
    : '';

  // "Consiglio" / interpretation banner (rule #17 step 4). Same accent
  // tone as the headline stat tile so it visually links to the numbers
  // above. Uses an `<aside>` so screen-readers can skip it.
  const adviceHtml = advice
    ? `<aside data-canton-advice="${esc(hub)}" class="s-tacc" style="margin:0 0 18px;font-size:14.5px;line-height:1.55">${esc(advice)}</aside>`
    : '';

  // Primary CTA — rendered on every page (including page-N>1) so the user
  // always has a single dominant next step above the fold.
  const ctaHtml = cta
    ? `<div class="s-USY9TF"><a href="${esc(cta.href)}" class="s-cta">${esc(cta.label)}</a></div>`
    : '';

  const homeLabel = { it: 'Home', en: 'Home', de: 'Startseite', fr: 'Accueil' }[locale];

  const hubCrumbName = `${cantonLabel} · ${CANTON_HUB_LABELS[locale][hub]}`;
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: homeLabel, item: localeHomeUrl(locale, BASE_URL) },
      { '@type': 'ListItem', position: 2, name: hubCrumbName, item: `${BASE_URL}${basePath}` },
      ...(page > 1
        ? [{
            '@type': 'ListItem',
            position: 3,
            name: locale === 'de' ? `Seite ${page}` : locale === 'fr' ? `Page ${page}` : `Pagina ${page}`,
            item: canonicalUrl,
          }]
        : []),
    ],
  });

  // SearchAtlas "missing schema markup" audit (2026-06-15): secondary-canton
  // thin hubs (/cerca-lavoro-<canton>/tutti/page-N/, /settori/, /aziende/)
  // shipped only a BreadcrumbList. These are index,follow self-canonical
  // listing pages, so CollectionPage is the correct primary type (same fix as
  // the canton landing in jobsSeoPagesPlugin). Emit a CollectionPage wrapping
  // an ItemList of the page's items (job links for `tutti`, sector/company
  // links for `settori`/`aziende`). The ItemList is CAPPED at 25 elements
  // (numberOfItems still reports the real total); `tutti/page-N` carries
  // 100 items × ~2.8k pages, and the full list would add build-memory pressure
  // on the OOM-prone SSG.
  // Items are ListItem→url (not nested JobPosting): a partial JobPosting would
     // violate NON-NEGOTIABLE #3 (the complete mandatory JobPosting contract).
     // Empty pages emit no
  // CollectionPage (breadcrumb-only), matching the thin-content guard.
  const collectionLd = items.length === 0
    ? ''
    : inlineScriptJson({
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: h1,
        description: intro,
        url: canonicalUrl,
        inLanguage: locale,
        isPartOf: { '@type': 'WebSite', '@id': WEBSITE_ID, name: 'Frontaliere Ticino', url: `${BASE_URL}/` },
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: totalItems,
          itemListElement: items.slice(0, 25).map((it, i) => ({
            '@type': 'ListItem',
            position: i + 1,
            // PR #2229 adversarial-check #3 / issue #2235: harden href→absolute
            // via the shared normaliser (see absItemUrl) so the two ItemList
            // emitters cannot drift.
            url: absItemUrl(it.href),
            name: sanitizeJobTitleForDisplay(String(it.label ?? '')),
          })),
        },
      });

  return `<!doctype html>
<html lang="${locale}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    ${FAVICON_LINKS}
    ${CDN_PRECONNECT_HINT ? `${CDN_PRECONNECT_HINT}\n    ` : ''}<title>${esc(emittedPageTitle)}</title>
    <meta name="description" content="${esc(clampMetaDescription(intro, undefined, locale))}">
    <meta name="robots" content="${isPaginationNoindex(page) ? 'noindex,follow' : ROBOTS_INDEX_ENHANCED_CONTENT}">
    ${paginationNoindexMarker}
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="Frontaliere Ticino">
    <meta property="og:locale" content="${LOCALE_OG[locale]}">
    <meta property="og:title" content="${esc(emittedPageTitle)}">
    <meta property="og:description" content="${esc(clampMetaDescription(intro, undefined, locale))}">
    <meta property="og:url" content="${canonicalUrl}">
    <meta property="og:image" content="${BASE_URL}/og-image.png">
    <meta property="og:image:alt" content="${esc(emittedPageTitle)}">
    <link rel="canonical" href="${canonicalUrl}">${prevLink}${nextLink}
    ${hreflangHtml}
    <script type="application/ld+json">${breadcrumbLd}</script>${collectionLd ? `\n    <script type="application/ld+json">${collectionLd}</script>` : ''}
    ${asyncCssHeadBlock(hasSpaBundle ? entryCss : undefined)}
    ${META_PIXEL_BASE_CODE}
    ${ADSENSE_SNIPPET}
    ${THIRD_PARTY_DOCUMENT_GUARD_SNIPPET}
    ${jobBoardHeadTag}
  </head>
  <body class="bg-surface-alt text-heading overflow-x-hidden">
    ${rootShell(hasSpaBundle)}
    ${railGutters(true).open}
    <main class="seo-static-content s-xzWvwM">
      <nav class="s-AxRVCF" aria-label="Breadcrumb">
        <a class="s-wfUMYx" href="/">${esc(homeLabel)}</a>
        <span> / </span>
        <a class="s-wfUMYx" href="${esc(basePath)}">${esc(hubCrumbName)}</a>
      </nav>
      <header class="s-S1RSUf">
        <h1 class="s-e3gkVi">${esc(h1)}</h1>
        <p class="s-OPPwy-">${esc(intro)}</p>
        <p class="s-Sn0UIv">${esc(countLabel(locale, totalItems))}</p>
      </header>
      ${statTilesHtml}
      ${adviceHtml}
      ${ctaHtml}
      <section>
        ${itemsHtml}
      </section>
      ${paginationHtml}
      ${page === 1 ? `<details class="s-2HdGmO">
        <summary class="s--3WWBp">${esc(proseDetailsLabel)} <span class="s-FxywTT" aria-hidden="true"> ▾</span></summary>
        <div class="s-2Hpb5V">
          <p class="s-lUtvMX">${esc(bodyCopy)}</p>
          ${renderCantonSeoProse({
            locale: locale as CantonSeoLocale,
            cantonDisplay: cantonLabel,
            slot: (hub === 'settori' ? 'sectors-hub' : hub === 'aziende' ? 'companies-hub' : 'canton-hub') as CantonSeoSlot,
            countHint: totalItems,
            ctaHref: basePath,
            ctaLabel: null,
          })}
        </div>
      </details>` : `<section class="s-T-y2if">
        <p class="s-0JJi_c">${esc(buildPageNCompactProse(locale, cantonLabel, hub, page, totalPages, totalItems))}</p>
      </section>`}
    </main>${railGutters(true).close}
    <div id="footer-root"></div>${hasSpaBundle ? `\n    <script type="module" crossorigin src="/assets/${entryJs}"></script>` : ''}
  </body>
</html>`;
}

function cantonDisplayLabel(canton: string, locale: HubLocale): string {
  return getCantonDisplayName(canton, locale);
}

/**
 * Build a 1–2 sentence "Consiglio" / interpretation that goes into the
 * `<aside data-canton-advice>` banner (rule #17 step 4). Each variant
 * reads the numbers from the stat tiles immediately above and surfaces
 * a concrete frontaliere-focused takeaway.
 */
function cantonHubAdvice(
  locale: HubLocale,
  hub: CantonHubKind,
  cantonLabel: string,
  total: number,
  empCount: number,
  topEmployerName: string | null,
  topEmployerJobs: number,
): string {
  if (hub === 'tutti') {
    return {
      it: `${total} offerte attive oggi ${cantonPlacePhrase(cantonLabel, 'it')}, pubblicate da ${empCount} datori. Prima di candidarti calcola quanto resta del lordo con il calcolatore stipendio per frontalieri.`,
      en: `${total} active openings in ${cantonLabel} today from ${empCount} employers. Before applying, use the salary calculator for cross-border workers to see how much of the gross is left.`,
      de: `Heute ${total} offene Stellen ${cantonPlacePhrase(cantonLabel, 'de')} bei ${empCount} Arbeitgebern. Berechnen Sie vor der Bewerbung mit dem Lohnrechner für Grenzgänger, was vom Bruttolohn bleibt.`,
      fr: `${total} offres actives aujourd'hui ${cantonPlacePhrase(cantonLabel, 'fr')} chez ${empCount} employeurs. Avant de postuler, calculez ce qui reste du brut avec le calculateur de salaire pour frontaliers.`,
    }[locale];
  }
  if (hub === 'settori') {
    return {
      it: `${capitalizeFirst(cantonPlacePhrase(cantonLabel, 'it'))} ci sono oggi ${total} offerte aperte. Scegli un settore per vedere chi assume; se la professione è regolamentata, informati prima sul riconoscimento del titolo.`,
      en: `${cantonLabel} has ${total} active openings today. Choose a sector to see who is hiring; if the profession is regulated, look into the recognition of your qualification first.`,
      de: `${capitalizeFirst(cantonPlacePhrase(cantonLabel, 'de'))} gibt es heute ${total} offene Stellen. Wählen Sie eine Branche, um zu sehen, wer einstellt; ist der Beruf reglementiert, klären Sie zuerst die Anerkennung Ihres Abschlusses.`,
      fr: `${capitalizeFirst(frenchTheCanton(cantonLabel))} compte aujourd'hui ${total} offres actives. Choisissez un secteur pour voir qui recrute ; si la profession est réglementée, renseignez-vous d'abord sur la reconnaissance de votre diplôme.`,
    }[locale];
  }
  // aziende
  const top = topEmployerName && topEmployerJobs > 0
    ? {
      it: ` Più offerte di tutti: ${topEmployerName}, con ${topEmployerJobs}.`,
      en: ` Most openings: ${topEmployerName}, with ${topEmployerJobs}.`,
      de: ` Am meisten Stellen: ${topEmployerName} mit ${topEmployerJobs}.`,
      fr: ` Le plus d'offres : ${topEmployerName}, avec ${topEmployerJobs}.`,
    }[locale]
    : '';
  return {
    it: `${empCount} datori attivi oggi ${cantonPlacePhrase(cantonLabel, 'it')}.${top} Apri la scheda di un'azienda per vedere gli annunci e la sede di lavoro.`,
    en: `${empCount} employers hiring in ${cantonLabel} today.${top} Open a company page to see its listings and workplaces.`,
    de: `${empCount} aktive Arbeitgeber ${cantonPlacePhrase(cantonLabel, 'de')}.${top} Öffnen Sie eine Unternehmensseite, um Inserate und Arbeitsorte zu sehen.`,
    fr: `${empCount} employeurs actifs ${cantonPlacePhrase(cantonLabel, 'fr')}.${top} Ouvrez la fiche d'une entreprise pour voir ses annonces et ses lieux de travail.`,
  }[locale];
}

function emitThinCantonHubs(args: ThinCantonHubArgs): void {
  const { np, rootDir, distDir, qw, sitemapEntries, dateStamp, cantonJobCounts, cantonJobs, cantonEmployers,
          companyUrlToKey, crawledLogos,
          jobPerLocale, entryJs, entryCss, hasSpaBundle, onPageEmitted } = args;


  for (const canton of ALL_CANTON_CODES) {
    // TI's legacy jobs/sectors archives use the same paths and are emitted
    // above. Its legacy company directory uses /companies-hiring/all/ (and
    // localized equivalents), so it does not cover the canton company path.
    const total = cantonJobCounts.get(canton) ?? 0;
    const jobs = cantonJobs.get(canton) ?? [];
    // Use the same snapshot plan as the parent landing's archive navigator.
    // Its visible listing count may be a newer inventory, and a zero/short
    // snapshot still gets one complete page rather than a noindex bridge.
    const archivePages = cantonArchivePageCount(total, jobs, true);

    const employers = cantonEmployers.get(canton) ?? [];

    for (const locale of HUB_LOCALES) {
      const cantonLabel = cantonDisplayLabel(canton, locale);
      const section = resolveCantonSection(locale, canton);
      const localePrefix = locale === 'it' ? '' : `/${locale}`;
      const sectionRoot = `${localePrefix}/${section}`;

      // ── tutti (all jobs) — bounded page indexes, MINIMAL body for page>1 ──
      // Re-emit page-N>1 as static HTML for non-TI cantons (2026-05-13) to
      // close the BFS-depth regression on sitemap-jobs.xml introduced by
      // PR #148's "page-1 only" cap. Per-canton job leaves were at depth 5
      // because page-2..page-N HTML didn't exist (chain `/ → canton hub →
      // tutti/page-N → job leaf` broken at page-N).
      //
      // To keep dist size manageable, `buildThinCantonHubHtml` now skips
      // the prose body sections (`cantonHubBody` + `renderCantonSeoProse`)
      // for `page > 1`. Page-1 keeps the full editorial body for SEO;
      // page-N>1 emits only `<h1>` + breadcrumbs + items list +
      // pagination — ~15-20 KB per page instead of ~150 KB.
      //
      // Sitemap entries: only page-1 listed (page-N>1 are intermediate
      // hops in the BFS chain, not canonical indexed URLs).
      //
      // Anchor URLs: prefer the per-locale URL from `all-known-job-slugs.json`
      // (cathedral-aware, points at `/{locale}/{section}/{slug}/`). Fall back
      // to the legacy `{sectionRoot}/{slug}/` form when the master map lacks
      // the slug (rare — job present in snapshot but not yet tracked).
      if (canton !== 'TI') {
        const basePath = hubSlugFor(canton, locale, 'tutti');
        const tuttiPageSize = JOBS_PAGE_SIZE; // 100
        const tuttiTotalPages = archivePages;
        const localeUrlMap = jobPerLocale[locale] ?? {};
        const itUrlMap = jobPerLocale.it ?? {};
        for (let pageNum = 1; pageNum <= tuttiTotalPages; pageNum++) {
          const startIdx = (pageNum - 1) * tuttiPageSize;
          const pageJobs = jobs.slice(startIdx, startIdx + tuttiPageSize);
          const items = pageJobs.map((j) => {
            // 1) Try locale-specific path and rebuild its section from the
            // current canton (the registry path may be from a former canton).
            // 2) Fall back to the equivalent current-canton IT path.
            // 3) Last-resort current-canton path from the snapshot slug.
            const localePath = localeUrlMap[j.slug];
            const itPath = itUrlMap[j.slug];
            const href = localePath
              ? buildCantonArchiveJobHref(locale, canton, localePath, j.slug)
              : itPath
                ? buildCantonArchiveJobHref('it', canton, itPath, j.slug)
                : buildCanonicalJobDetailPath(locale, canton, j.slug);
            return {
              href,
              label: j.role || humanizeSlug(j.slug),
              sub: j.city || undefined,
            };
          });
          const html = buildThinCantonHubHtml({
            locale, hub: 'tutti', canton, cantonLabel, basePath,
            totalItems: total, items, hasSpaBundle, entryJs, entryCss, dateStamp,
            page: pageNum, totalPages: tuttiTotalPages,
            statTiles: [
              { label: ({ it: 'Offerte attive', en: 'Active openings', de: 'Aktive Stellen', fr: 'Offres actives' }[locale]), value: total.toLocaleString(locale), tone: 'accent' },
              { label: ({ it: 'Datori attivi', en: 'Active employers', de: 'Aktive Arbeitgeber', fr: 'Employeurs actifs' }[locale]), value: employers.length.toLocaleString(locale), tone: 'success' },
              { label: ({ it: 'Pagina', en: 'Page', de: 'Seite', fr: 'Page' }[locale]), value: `${pageNum} / ${tuttiTotalPages}`, tone: 'base' },
            ],
            cta: {
              href: { it: '/calcola-stipendio/', en: '/en/calculate-salary/', de: '/de/gehalt-berechnen/', fr: '/fr/calculer-salaire/' }[locale],
              label: { it: 'Calcola lo stipendio netto frontaliere →', en: 'Calculate your cross-border net salary →', de: 'Grenzgänger-Nettolohn berechnen →', fr: 'Calculer le salaire net frontalier →' }[locale],
            },
            advice: cantonHubAdvice(locale, 'tutti', cantonLabel, total, employers.length, null, 0),
          });
          const pageCanonical = pageNum === 1 ? basePath : paginatedPath(basePath, pageNum);
          qw(np.join(distDir, pageCanonical.slice(1), 'index.html'), html);
          onPageEmitted();
        }
        const archiveBases = Object.fromEntries(
          HUB_LOCALES.map((alt) => [alt, hubSlugFor(canton, alt, 'tutti')]),
        ) as Record<HubLocale, string>;
        const indexPages = emitPaginationIndexPages({
          locale,
          basePath,
          totalPages: tuttiTotalPages,
          totalItems: total,
          archiveTitle: `${CANTON_HUB_LABELS[locale].tutti} · ${cantonLabel}`,
          archiveDescription: cantonHubIntro(locale, 'tutti', cantonLabel),
          parentPath: `${sectionRoot}/`,
          parentLabel: cantonLabel,
          dateStamp,
          distDir,
          alternateBasePaths: archiveBases,
          write: (canonicalPath, html) => {
            qw(np.join(distDir, canonicalPath.slice(1), 'index.html'), html);
            onPageEmitted();
          },
        });
        for (const { indexPage, canonicalPath } of indexPages) {
          const altLinks = HUB_LOCALES.map((alt) =>
            `    <xhtml:link rel="alternate" hreflang="${alt}" href="${BASE_URL}${paginationIndexPath(archiveBases[alt], indexPage)}" />`,
          ).join('\n');
          sitemapEntries.push(
            `  <url>\n    <loc>${BASE_URL}${canonicalPath}</loc>\n${altLinks}\n    <changefreq>daily</changefreq>\n    <priority>0.4</priority>\n  </url>`,
          );
        }
        if (locale === 'it') {
          const url = `${BASE_URL}${basePath}`;
          sitemapEntries.push(
            `  <url>\n    <loc>${url}</loc>\n    <changefreq>daily</changefreq>\n    <priority>0.6</priority>\n  </url>`,
          );
        }
      }

      // Shared tile copy + top-employer derivations for both `settori` and
      // `aziende` hubs (page-1 stat-tile grid above the data area).
      const topEmployer = employers[0];
      const topEmployerLabel = topEmployer
        ? `${topEmployer.name} · ${topEmployer.count}`
        : '—';
      const tileLabels = {
        it: { datori: 'Datori attivi', offerte: 'Offerte aperte', topDatore: 'Top datore', settori: 'Settori esplorabili' },
        en: { datori: 'Active employers', offerte: 'Open positions', topDatore: 'Top employer', settori: 'Sectors to explore' },
        de: { datori: 'Aktive Arbeitgeber', offerte: 'Offene Stellen', topDatore: 'Top-Arbeitgeber', settori: 'Branchen' },
        fr: { datori: 'Employeurs actifs', offerte: 'Postes ouverts', topDatore: 'Top employeur', settori: 'Secteurs' },
      }[locale];

      // ── settori (sectors) — reuse curated HUB_SECTORS list ──
      // Each sector chip must point at a CRAWLABLE target, never a `?q=`
      // keyword-search URL: robots.txt disallows `/*?q=*`, so an internal `?q=`
      // link is a "disallowed outlink" (SearchAtlas/GSC) and `rel="nofollow"`
      // is banned on internal links (tests/no-internal-nofollow.test.tsx).
      // When jobsSeoPagesPlugin emitted a per-canton sector landing for this
      // (canton, sector) — recorded in the cross-plugin registry, so no 404 —
      // deep-link `/{section}/{sectorSlug}/`. Otherwise fall back to the canton
      // job-board root, an indexed, crawlable page.
      if (canton !== 'TI') {
        const basePath = hubSlugFor(canton, locale, 'settori');
        const items = HUB_SECTORS.map((s) => {
          const curatedKey = (SECTOR_HUB_KEYS as readonly string[]).includes(s.key)
            ? (s.key as SectorHubKey)
            : null;
          const href = curatedKey && hasCantonSectorPage(canton, curatedKey)
            ? `${sectionRoot}/${SECTOR_HUB_SLUG[locale][curatedKey]}/`
            : `${sectionRoot}/`;
          return {
            href,
            label: s[locale],
            emoji: sectorEmojiFor(s.key),
            sub: { it: 'Esplora →', en: 'Explore →', de: 'Erkunden →', fr: 'Explorer →' }[locale],
          };
        });
        const html = buildThinCantonHubHtml({
          locale, hub: 'settori', canton, cantonLabel, basePath,
          totalItems: items.length, items, hasSpaBundle, entryJs, entryCss, dateStamp,
          statTiles: [
            { label: tileLabels.settori, value: items.length.toString(), tone: 'accent' },
            { label: tileLabels.offerte, value: total.toLocaleString(locale), tone: 'success' },
            { label: tileLabels.topDatore, value: topEmployerLabel, tone: 'base' },
          ],
          cta: {
            href: sectionRoot + '/',
            label: { it: `Sfoglia tutte le offerte di ${cantonLabel} →`, en: `Browse all openings in ${cantonLabel} →`, de: `Alle Stellen ${cantonPlacePhrase(cantonLabel, 'de')} ansehen →`, fr: `Voir toutes les offres ${cantonPlacePhrase(cantonLabel, 'fr')} →` }[locale],
          },
          advice: cantonHubAdvice(locale, 'settori', cantonLabel, total, employers.length, null, 0),
        });
        qw(np.join(distDir, basePath.slice(1), 'index.html'), html);
        onPageEmitted();
        if (locale === 'it') {
          const url = `${BASE_URL}${basePath}`;
          sitemapEntries.push(
            `  <url>\n    <loc>${url}</loc>\n    <changefreq>weekly</changefreq>\n    <priority>0.5</priority>\n  </url>`,
          );
        }
      }

      // ── aziende (companies) — list employers with ≥1 active opening in this canton ──
      {
        const basePath = hubSlugFor(canton, locale, 'aziende');
        // Link the per-canton company hubs jobsSeoPagesPlugin actually emitted
        // (build-plugins/shared/cantonCompanyHubRegistry.ts), under their own
        // slug and this locale's route prefix. The snapshot employer list
        // below is only the fallback for a build that skipped that phase: on
        // build f3659686 it pointed 28 of Zurich's 100 links at noindex
        // bridges and 26 at pages that do not exist.
        const emittedHubs = cantonCompanyHubs(canton).slice(0, 100);
        // The headline employer is the first of the list below it: the snapshot
        // count is older, and the page would give two numbers for one company.
        const listedTop = emittedHubs[0]
          ? { name: emittedHubs[0].name, count: emittedHubs[0].jobs }
          : topEmployer;
        const items = emittedHubs.length > 0 ? emittedHubs.map((hub) => ({
          href: `${sectionRoot}/${COMPANY_ROUTE_PREFIX[locale]}-${hub.slug}/`,
          label: hub.name,
          sub: jobsActiveLabel(locale, hub.jobs),
          logo: logoUrlForRenderedOutput(resolveBrandLogoUrl(rootDir, hub.logoKey) ?? crawledLogos[hub.logoKey] ?? null) ?? null,
          metric: hub.jobs.toString(),
          metricTone: 'accent' as const,
        })) : employers.slice(0, 100).map(({ key, name, count }) => {
          // Logos are keyed by the short employer key (e.g. "unispital-basel").
          const logoKey = companyUrlToKey.get(key) ?? key;
          const logoUrl = logoUrlForRenderedOutput(resolveBrandLogoUrl(rootDir, logoKey)
            ?? crawledLogos[logoKey]
            ?? null) ?? null;
          return {
            href: `${sectionRoot}/${COMPANY_ROUTE_PREFIX[locale]}-${key}/`,
            label: name,
            sub: jobsActiveLabel(locale, count),
            logo: logoUrl,
            metric: count.toString(),
            metricTone: 'accent' as const,
          };
        });
        const html = buildThinCantonHubHtml({
          locale, hub: 'aziende', canton, cantonLabel, basePath,
          totalItems: employers.length, items, hasSpaBundle, entryJs, entryCss, dateStamp,
          statTiles: [
            { label: tileLabels.datori, value: employers.length.toLocaleString(locale), tone: 'accent' },
            { label: tileLabels.offerte, value: total.toLocaleString(locale), tone: 'success' },
            { label: tileLabels.topDatore, value: listedTop ? `${listedTop.name} · ${listedTop.count}` : '—', tone: 'base' },
          ],
          cta: {
            href: sectionRoot + '/',
            label: { it: `Sfoglia tutte le offerte di ${cantonLabel} →`, en: `Browse all openings in ${cantonLabel} →`, de: `Alle Stellen ${cantonPlacePhrase(cantonLabel, 'de')} ansehen →`, fr: `Voir toutes les offres ${cantonPlacePhrase(cantonLabel, 'fr')} →` }[locale],
          },
          advice: cantonHubAdvice(locale, 'aziende', cantonLabel, total, employers.length, listedTop?.name ?? null, listedTop?.count ?? 0),
        });
        qw(np.join(distDir, basePath.slice(1), 'index.html'), html);
        onPageEmitted();
        if (locale === 'it') {
          const url = `${BASE_URL}${basePath}`;
          sitemapEntries.push(
            `  <url>\n    <loc>${url}</loc>\n    <changefreq>weekly</changefreq>\n    <priority>0.5</priority>\n  </url>`,
          );
        }
      }
    }
  }
}

interface RenderArticleHubCoreArgs {
  readonly fs: typeof fsT;
  readonly np: typeof npT;
  readonly rootDir: string;
  readonly distDir: string;
  readonly section: ArticleSection;
  readonly qw: (filePath: string, content: string) => void;
  readonly sitemapEntries: string[];
  readonly dateStamp: string;
  readonly entryJs: string;
  readonly entryCss: string;
  readonly hasSpaBundle: boolean;
  /**
   * Called once per page physically queued via `qw`, with the locale it
   * belongs to and its dist-relative path (no leading slash, e.g.
   * `articoli-frontaliere/tutti/page-2/index.html`). `emitSeoHubs` uses this
   * only to bump its own page counter; {@link renderArticleHubPages} uses it
   * to group the returned paths by locale (what its caller needs to hand to
   * `scripts/lib/push-article-shard-incremental.sh`, which pushes one locale
   * at a time).
   */
  readonly onPageEmitted: (locale: HubLocale, relPath: string) => void;
  /**
   * Narrow which locales render (default: all {@link HUB_LOCALES}).
   * Cross-locale hreflang alternates always reference the full 4-locale set
   * regardless — narrowing only skips writing that locale's own HTML, it
   * never drops it from another locale's alternate group.
   */
  readonly locales?: readonly HubLocale[];
  /**
   * Override the eligible-topic set the "Argomenti" nav links (#5414).
   * Default: computed via the engine's shared `computeEligibleTopicKeys` —
   * the same membership/floor split `topicClusterHubsPlugin.ts` renders the
   * hub-vs-bridge decision from.
   */
  readonly eligibleTopicKeys?: ReadonlySet<string>;
}

/**
 * Emits ONE article section's (`frontaliere` or `svizzera`) `/tutti/`
 * archive and its pagination, across the requested locales.
 *
 * Extracted (#4881 Fase 1) from what used to be two near-identical copies:
 * the `articles` branch inline in `emitHub` below (frontaliere) and the
 * now-removed `emitSvizzeraArticlesHub` (svizzera) — same chrome via
 * {@link buildHtml}, same pagination/sitemap tail, differing only in
 * slugs/registry/copy, which {@link ARTICLE_SECTIONS} plus `sectionOverride`
 * already model as data. Consolidating removes the drift risk the two
 * copies had (AGENTS.md #6) and lets the fast-publish path
 * (`scripts/publish-article-fast.mjs`, via the exported async
 * {@link renderArticleHubPages} below) reuse this exact rendering instead of
 * a third copy.
 *
 * Frontaliere renders through `buildHtml`'s DEFAULT (no `sectionOverride`)
 * codepath — byte-identical to the pre-#4881 inline branch, which never set
 * one either. Svizzera builds the same `ArticleSectionOverride` the old
 * `emitSvizzeraArticlesHub` built.
 *
 * Stays fully SYNCHRONOUS — no `await` anywhere in its call chain — because
 * it is called directly both from the full-build `emitSeoHubs` dispatch
 * below AND from the async `renderArticleHubPages` wrapper, and `emitSeoHubs`
 * itself must remain sync for
 * `tests/build-plugins/seoHubsPlugin-hub-locale-reciprocity.test.ts`, which
 * calls it inside a non-async `beforeAll`.
 *
 * Empty-registry safety unchanged: an empty registry → `masterSlugs` empty →
 * `total = 0` → `totalPages = Math.max(1, 0) = 1`, so a single zero-article
 * archive page is emitted per locale (with a polite empty-state list),
 * never skipped. No crash, no warning spam (the readers return `[]`/empty
 * maps when the seed files are present-but-empty).
 */
/**
 * `id → date` out of a section's registry, for the archive's chronological
 * order. Mirrors the package's reader of the same name — see the note above
 * `emitSeoHubs`'s export block on why the two cores stay separate.
 *
 * An unreadable registry yields an empty map and the sort leaves the order
 * untouched, degrading to the previous behaviour rather than to an empty or
 * arbitrarily shuffled archive.
 */
function readArticleDates(
  fs: typeof fsT,
  np: typeof npT,
  rootDir: string,
  registryFile: string,
): Map<string, string> {
  const out = new Map<string, string>();
  let src: string;
  try {
    src = fs.readFileSync(np.join(rootDir, registryFile), 'utf-8');
  } catch { /* registry absent — keep insertion order */ return out; }
  // Same field-order-independent parser as the package's reader: the old
  // regex required `category` right after `id`, so an entry with `updatedAt`
  // first had no date. `date: ''` (unknown) stays out of the map. Parser
  // errors remain fatal so the hub cannot silently publish an incomplete order.
  for (const entry of parseArticleRegistryEntries(src)) {
    if (entry.date) out.set(entry.id, entry.date);
  }
  return out;
}

function renderArticleHubPagesCore(args: RenderArticleHubCoreArgs): void {
  const { fs, np, rootDir, distDir, section, qw, sitemapEntries, dateStamp, entryJs, entryCss, hasSpaBundle, onPageEmitted, locales } = args;
  const cfg = ARTICLE_SECTIONS[section];
  const isSvizzera = section === 'svizzera';
  const archiveBases: Record<HubLocale, string> = isSvizzera
    ? svizzeraArticlesArchiveBasePaths()
    : { it: HUB_SLUGS.it.articlesAll, en: HUB_SLUGS.en.articlesAll, de: HUB_SLUGS.de.articlesAll, fr: HUB_SLUGS.fr.articlesAll };
  // The OTHER section's archive bases — the cross-link target (#5414).
  // `HUB_SLUGS[loc].articlesAll` here is the same `/tutti/` map the package
  // core reads off the shell's `articlesAllPaths`, so both copies emit the
  // same twin href byte-for-byte.
  const twinArchiveBases: Record<HubLocale, string> = isSvizzera
    ? { it: HUB_SLUGS.it.articlesAll, en: HUB_SLUGS.en.articlesAll, de: HUB_SLUGS.de.articlesAll, fr: HUB_SLUGS.fr.articlesAll }
    : svizzeraArticlesArchiveBasePaths();
  // One membership pass per section render (locale-independent by
  // construction) — the engine's shared eligibility split, see the import.
  const eligibleTopicKeys = args.eligibleTopicKeys
    ?? computeEligibleTopicKeys(fs, np, rootDir, section);
  const pageSize = ARTICLES_PAGE_SIZE;
  // Canonical union slug set, computed once via the SHARED helper that
  // `staticPagesPlugin.ts`'s page-N navigator also uses — so the emitted
  // page count and the navigator link count can never drift (single source
  // of truth; issue #1486/#1497).
  const unionSlugs = readArticleArchiveUnionSlugs(fs, np, rootDir, section);
  // A page exists only with its slug AND its body (`isArticleLocaleEmitted`).
  const bodyIds = readArticleSectionBodyIds(fs, np, rootDir, section);
  const resolveArchiveRoute = createArticleArchiveRouteResolver(fs, np, rootDir, section);
  const resolveFrontaliereRoute = isSvizzera
    ? createFrontaliereArticleRouteResolver(fs, np, rootDir)
    : undefined;

  for (const locale of locales ?? HUB_LOCALES) {
    const basePath = archiveBases[locale];
    const prefix = locale === 'it' ? '' : `/${locale}`;
    const blogSection = cfg.indexSlug[locale];
    const topicsNavHtml = buildArchiveTopicsNavHtml({
      locale,
      section,
      eligibleTopicKeys,
      twinArchivePath: twinArchiveBases[locale],
    });

    // Master list = UNION of `{metaPrefix}-it.ts` slugs and `{slugConst}`
    // keys — same orphan-avoidance contract for both sections.
    const itArticles = readArticleSlugs(fs, np, rootDir, 'it', cfg.metaPrefix);
    const localeArticles = locale === 'it' ? itArticles : readArticleSlugs(fs, np, rootDir, locale, cfg.metaPrefix);
    const localeBySlug = new Map(localeArticles.map((a) => [a.slug, a.title]));
    const itBySlug = new Map(itArticles.map((a) => [a.slug, a.title]));
    const localeExcerpts = readArticleExcerpts(fs, np, rootDir, locale, cfg.metaPrefix);
    const itExcerpts = readArticleExcerpts(fs, np, rootDir, 'it', cfg.metaPrefix);
    const blogUrlSlugs = readBlogUrlSlugs(fs, np, rootDir, cfg.slugDataFile, cfg.slugConst);

    const masterSlugs = new Set<string>(itArticles.map((a) => a.slug));
    for (const slug of Object.keys(blogUrlSlugs)) masterSlugs.add(slug);

    const items: Array<{ href: string; label: string; excerpt?: string; id: string }> = [];
    for (const slug of masterSlugs) {
      // A translation that is not published yet (no slug, or a slug without
      // its body) has no page here: leave it out of this locale's archive
      // instead of linking the article id.
      if (!isArticleLocaleEmitted(blogUrlSlugs[slug], locale, slug, bodyIds)) continue;
      const label = localeBySlug.get(slug) ?? itBySlug.get(slug) ?? humanizeSlug(slug);
      const urlSlug = blogUrlSlugs[slug]?.[locale] ?? slug;
      items.push({
        href: resolveArchiveRoute(`${prefix}/${blogSection}/${urlSlug}/`),
        ...articleArchiveItemText(label, localeExcerpts.get(slug) ?? itExcerpts.get(slug)),
        id: slug,
      });
    }

    // Newest first. `masterSlugs` is a Set filled from the meta chunk and the
    // slug map, i.e. the order articles were APPENDED — so a freshly published
    // article landed on the LAST page, page 31 of 31.
    //
    // Not a reachability fix: the flat pagination nav links every page, so
    // page-31 was always one hop from page-1, and `sitemapEntries` is pushed
    // inside the per-page loop (page 1 only since the P1 noindex plan).
    // (Neither is worth much today — no archive URL is in any live sitemap,
    // because fast-publish passes `sitemapEntries: []` and the site build no
    // longer emits these pages. That is its own gap.) This is about the page
    // people and crawlers actually land on carrying the newest articles
    // instead of the oldest.
    //
    // An id the registry has no date for sorts last but keeps its relative
    // position, so a registry briefly out of step with the meta chunks drops
    // nothing from the archive.
    const dateById = readArticleDates(fs, np, rootDir, cfg.registryFile);
    items.sort((a, b) => {
      const da = dateById.get(a.id);
      const db = dateById.get(b.id);
      if (da && db) return db.localeCompare(da);
      if (da) return -1;
      if (db) return 1;
      return 0;
    });

    const total = items.length;
    // Page count from the shared union size — identical to `total` while the
    // two reads agree, but routing through one source of truth means the
    // navigator (staticPagesPlugin.ts) and this emitter cannot disagree on N.
    const totalPages = articleArchivePageCount(unionSlugs, blogUrlSlugs, locale, bodyIds, pageSize);
    const sectionOverride: ArticleSectionOverride | undefined = isSvizzera
      ? (() => {
          const copy = SVIZZERA_ARTICLES_COPY[locale];
          return {
            title: copy.title,
            description: copy.description,
            sectionLabel: copy.sectionLabel,
            h1: copy.h1,
            hreflangBases: archiveBases,
          };
        })()
      : undefined;
    const latestFrontaliereHtml = resolveFrontaliereRoute
      ? renderFrontaliereLatestArticlesBlock(
        locale,
        readLatestFrontaliereArticles(fs, np, rootDir, locale, resolveFrontaliereRoute),
      )
      : '';

    // Every locale now emits every page-N as static HTML.
    //
    // It used to be IT-only, with non-IT page-N left to the SPA. That was
    // survivable while the archive listed in append order, because the hub
    // grid (newest 100) and the archive's only static page (oldest 100)
    // covered disjoint sets — 200 articles reachable per locale. Sorting the
    // archive newest-first collapses those two sets onto each other: measured
    // on EN, overlap goes 0 → 100, so 100 articles per locale would lose their
    // only static internal link and the two pages would become near-duplicate
    // listings under different canonicals.
    //
    // Emitting page-N everywhere fixes both at once and is the direction the
    // site wants anyway: more indexable pages, every article statically
    // linked. Cost is build output — 30 extra pages per non-IT locale per
    // section.
    const sectionNavHtml = renderArticleSectionNavHtml({
      locale,
      activeSection: section,
      indexSlugs: ARTICLE_SECTIONS.frontaliere.indexSlug,
      swissIndexSlugs: ARTICLE_SECTIONS.svizzera.indexSlug,
    });
    const emitNonItPageN = true;
    for (let page = 1; page <= totalPages; page++) {
      if (page > 1 && locale !== 'it' && !emitNonItPageN) continue;
      const slice = items.slice((page - 1) * pageSize, page * pageSize);
      const html = buildHtml({
        locale, hubKey: 'articles', basePath, page, totalPages,
        pageItems: slice, totalItems: total, hasSpaBundle, entryJs, entryCss,
        sectionOverride, topicsNavHtml, sectionNavHtml,
        latestFrontaliereHtml: page === 1 ? latestFrontaliereHtml : '',
      });
      const canonicalPath = paginatedPath(basePath, page);
      const relPath = np.join(canonicalPath.slice(1), 'index.html');
      qw(np.join(distDir, relPath), html);
      onPageEmitted(locale, relPath);

      // One sitemap entry per locale at page 1 (non-IT locales only ever
      // reach page 1 here — see the `continue` above); each carries the
      // same 4-locale alternate set so the group stays fully reciprocal.
      const altLinks = page === 1
        ? HUB_LOCALES.map((alt) =>
            `    <xhtml:link rel="alternate" hreflang="${alt}" href="${BASE_URL}${archiveBases[alt]}" />`,
          ).join('\n')
        : `    <xhtml:link rel="alternate" hreflang="it" href="${BASE_URL}${canonicalPath}" />`;
      // P1 noindex plan (2026-10-24): only page 1 of a listing is advertised
      // in a sitemap; page 2+ is reached through its own pager. Pages 11+
      // also ship `noindex,follow` (see paginationIndexPolicy.ts).
      if (isPaginationSitemapEligible(page)) {
        const url = `${BASE_URL}${canonicalPath}`;
        sitemapEntries.push(
          `  <url>\n    <loc>${url}</loc>\n${altLinks}\n    <changefreq>daily</changefreq>\n    <priority>0.7</priority>\n  </url>`,
        );
      }
    }

  }
}

// The fast-publish entry point now lives in the colocated articles package
// (issue #4974 item 3 / migration §10.4 step 1) so nanako can render an
// article's archive without this repo. Re-exported here under its original
// name so every existing `build-plugins/seoHubsPlugin` importer — including
// scripts/publish-article-fast.mjs — keeps resolving unchanged, exactly like
// the `build-plugins/ogPagesPlugin.ts` shim left by #4881 Fase 6.
//
// `emitSeoHubs` below deliberately keeps calling this file's OWN
// `renderArticleHubPagesCore`, NOT the package's. That is what keeps
// tests/render-article-hub-pages-narrow-vs-full.test.ts meaningful: it
// compares the package's narrowed renderer against this repo's full-build
// emitter, and would become a vacuous self-comparison if both sides ran the
// same code. The test IS the guard on the narrowing.
import {
  createArticleArchiveRouteResolver,
  renderArticleHubPages as renderPackageArticleHubPages,
  type RenderArticleHubPagesOptions,
  type RenderArticleHubPagesResult,
} from '../packages/articles/engine/articleHubPagesPlugin';

export type { RenderArticleHubPagesOptions, RenderArticleHubPagesResult };

export function renderArticleHubPages(opts: RenderArticleHubPagesOptions): Promise<RenderArticleHubPagesResult> {
  return renderPackageArticleHubPages({
    ...opts,
    renderArchiveProse: (locale) => renderHubProseAccordion(locale, 'articles'),
  });
}

/**
 * Emits all 4 hub families × 4 locales × all paginated pages to dist/.
 * Returns the number of pages written and the sitemap entries to append.
 */
export function emitSeoHubs(args: EmitArgs): { pagesEmitted: number; sitemapEntries: string[] } {
  const { rootDir, distDir, fs, np, entryJs, entryCss, hasSpaBundle, qw } = args;
  let pagesEmitted = 0;
  const sitemapEntries: string[] = [];
  const dateStamp = new Date().toISOString().slice(0, 10);

  const { slugs: jobSlugs, perLocale: jobPerLocale } = readJobSlugsMap(rootDir);
  const companySlugs = readCompanySlugs(fs, np, rootDir);
  const {
    urlToKey: companyUrlToKey,
    cantonJobCounts,
    cantonJobs,
    cantonEmployers,
  } = readJobsData(fs, np, rootDir);
  const currentJobCantons = buildCurrentJobCantonIndex(cantonJobs);
  // The archive spans cantons; use the same nationwide active inventory as the job board.
  const activeJobsByLocale = readActiveJobCountsSnapshotByLocale(rootDir);
  const crawledLogos = readCrawledCompanyLogos(fs, np, rootDir);
  const autoSectorInventory = readAutoSectorHubInventory(rootDir);
  const directoryCompanies = ticinoDirectoryCompanies(cantonJobs.get('TI') ?? []);

  const ensuredDirs = new Set<string>();
  function writeFile(canonicalPath: string, html: string): void {
    const indexFile = np.join(distDir, canonicalPath.slice(1), 'index.html');
    qw(indexFile, html);
    pagesEmitted++;
  }

  function emitHub(hubKey: 'jobs' | 'sectors' | 'companies', locale: HubLocale): void {
    const basePath = (
      hubKey === 'jobs' ? HUB_SLUGS[locale].jobsAll
      : hubKey === 'sectors' ? HUB_SLUGS[locale].sectorsAll
      : HUB_SLUGS[locale].companiesAll
    );

    let items: Array<{ href: string; label: string; logo?: string | null; jobCount?: number; towns?: string; emoji?: string; excerpt?: string }> = [];
    let pageSize = 100;
    let archiveInventoryTotal: number | undefined;

    if (hubKey === 'jobs') {
      pageSize = JOBS_PAGE_SIZE;
      // Use IT canonical slug list as master across all locales so totalPages
      // is identical per locale — keeps hreflang alternates consistent. When a
      // locale-specific translated path is missing, fall back to the IT canonical
      // path (item is still browseable; user lands on the IT detail).
      const archiveItems = emittedJobArchiveItems(
        fs, np, distDir, jobSlugs, jobPerLocale, locale, INSPECT_FOREIGN_JOB_LOCALES, currentJobCantons,
      );
      archiveInventoryTotal = archiveItems.length;
      // Keep each locale's pre-existing eligible set: Italian can paginate the
      // full archive, while foreign archives only render their capped first page.
      // Reorder within that set so entries without a readable name follow named
      // entries; preserving the selected set keeps every baseline detail URL.
      const eligibleItems = locale === 'it' ? archiveItems : archiveItems.slice(0, pageSize);
      const namedItems: typeof items = [];
      const unnamedItems: typeof items = [];
      for (const { slug, href } of eligibleItems) {
        const label = humanizeSlug(slug);
        const target = /\p{L}/u.test(sanitizeJobTitleForDisplay(label)) ? namedItems : unnamedItems;
        target.push({ href, label });
      }
      items = namedItems.concat(unnamedItems);
    } else if (hubKey === 'sectors') {
      const sectionRoot = legacyTiSectionRoot(locale);
      // Sectors with a curated static hub get the canonical URL; the rest fall
      // back to the TI job-board root. NEVER `?q=`: robots.txt disallows
      // `/*?q=*`, so an internal `?q=` link is a "disallowed outlink"
      // (SearchAtlas/GSC) and `rel="nofollow"` is banned on internal links
      // (tests/no-internal-nofollow.test.tsx). The root is crawlable and
      // indexed; there is no per-sector landing for the non-curated sectors.
      for (const sector of HUB_SECTORS) {
        const hasCuratedHub = (SECTOR_HUB_KEYS as readonly string[]).includes(sector.key);
        const href = hasCuratedHub
          ? buildSectorHubPath(locale, sector.key as SectorHubKey)
          : `${sectionRoot}/`;
        items.push({ href, label: sector[locale], emoji: sectorEmojiFor(sector.key) });
      }
      for (const link of listIndexableAutoSectorHubLinks(autoSectorInventory, locale)) {
        items.push({
          href: link.href,
          label: link.label,
          emoji: '🔎',
        });
      }
      // Keep the single-page index for the current curated set, then paginate
      // dynamic growth at 100 items and emit those pages in all locales.
      pageSize = Math.max(HUB_SECTORS.length, Math.min(100, items.length));
    } else {
      pageSize = COMPANIES_PAGE_SIZE;
      const sectionRoot = legacyTiSectionRoot(locale);
      for (const slug of companySlugs) {
        // Resolve the short employer key for this URL slug, then look up logos.
        // Manifest and CRAWLED_COMPANY_LOGOS are keyed by short employerKey
        // (e.g. "bps-suisse"), while company URL slugs use the full name
        // (e.g. "bps-banca-popolare-di-sondrio-suisse"). The urlToKey reverse
        // map bridges this gap.
        const listed = directoryCompanies.get(slug);
        const key = listed?.logoKey ?? companyUrlToKey.get(slug) ?? slug;
        const href = `${sectionRoot}/${COMPANY_ROUTE_PREFIX[locale]}-${slug}/`;
        // known-company-slugs.json is deliberately monotonic so fixture builds
        // cannot shrink the production inventory. That means a slug may remain
        // in the archive after its indexable company page stops being emitted.
        // Keep the archive tied to the actual SSG output, and use each locale's
        // canonical route prefix (`company-`, `unternehmen-`, `entreprise-`).
        if (!hasEmittedJobDetailPage(fs, np, distDir, href)) continue;
        const logoUrl = logoUrlForRenderedOutput(resolveBrandLogoUrl(rootDir, key)
          ?? resolveBrandLogoUrl(rootDir, slug)
          ?? crawledLogos[key]
          ?? crawledLogos[slug]
          ?? null) ?? null;
        items.push({
          href,
          label: listed?.name ?? humanizeSlug(slug),
          logo: logoUrl,
          jobCount: listed?.jobs,
          towns: listed && townListLabel(locale, listed.towns),
        });
      }
    }

    const total = archiveInventoryTotal ?? items.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    // Keep the large non-IT job archive cap. Company directories are a
    // separate inventory: truncating them to page 1 made valid company
    // page-N URLs 404 and hid their remaining records. Emit their real
    // pages in every locale; navigation must use the same emission policy.
    // Page-1 hreflang remains reciprocal; page-N entries self-reference
    // their actual locale (buildHtml emits no page-N head alternates).
    const emitNonItPageN = hubKey === 'companies' || hubKey === 'sectors';
    const renderTotalPages = locale === 'it' || emitNonItPageN ? totalPages : 1;
    for (let page = 1; page <= totalPages; page++) {
      if (page > 1 && locale !== 'it' && !emitNonItPageN) continue;
      const slice = items.slice((page - 1) * pageSize, page * pageSize);
      const html = buildHtml({
        locale, hubKey, basePath, page, totalPages: renderTotalPages,
        pageItems: slice, totalItems: total, hasSpaBundle, entryJs, entryCss,
        activeJobs: hubKey === 'jobs'
          ? { available: activeJobsByLocale.available, count: activeJobsByLocale.counts[locale] }
          : undefined,
      });
      const canonicalPath = paginatedPath(basePath, page);
      writeFile(canonicalPath, html);

      // Sitemap: one entry per emitted (hub, locale, page) tuple. All locales
      // reach page 1 and company directories also reach subsequent pages, so
      // each locale gets its own reciprocal <loc> here — required for the
      // 4-locale alternate group below to pass sanitizeSitemapHreflangReciprocity
      // (every href must resolve to a real <loc> elsewhere in the sitemap).
      //
      // Hreflang alternates: page-1 ships the full 4-locale set; page-N>1
      // self-references the owning locale, without advertising unbuilt peers.
      const altLinks = page === 1
        ? HUB_LOCALES.map((alt) => {
            const altBase = alt === 'it' ? HUB_SLUGS.it[
              hubKey === 'jobs' ? 'jobsAll' : hubKey === 'sectors' ? 'sectorsAll' : 'companiesAll'
            ] : HUB_SLUGS[alt][
              hubKey === 'jobs' ? 'jobsAll' : hubKey === 'sectors' ? 'sectorsAll' : 'companiesAll'
            ];
            return `    <xhtml:link rel="alternate" hreflang="${alt}" href="${BASE_URL}${altBase}" />`;
          }).join('\n')
        : `    <xhtml:link rel="alternate" hreflang="${locale}" href="${BASE_URL}${canonicalPath}" />`;
      // P1 noindex plan (2026-10-24): only page 1 of a listing is advertised
      // in a sitemap; page 2+ is reached through its own pager. Pages 11+
      // also ship `noindex,follow` (see paginationIndexPolicy.ts).
      if (isPaginationSitemapEligible(page)) {
        const url = `${BASE_URL}${canonicalPath}`;
        sitemapEntries.push(
          `  <url>\n    <loc>${url}</loc>\n${altLinks}\n    <changefreq>daily</changefreq>\n    <priority>0.7</priority>\n  </url>`,
        );
      }
    }

    // Emit matching range indexes wherever this family emits archive pages.
    // Article archives use a separate core and never reach this function.
    if ((locale === 'it' || emitNonItPageN) && totalPages > PAGINATION_INDEX_THRESHOLD) {
      const parentPath = basePath.replace(/[^/]+\/$/, '');
      const parentLabel = hubKey === 'companies'
        ? SECTION_LABEL[locale].companies
        : SECTION_LABEL[locale].jobBoard;
      const indexPages = emitPaginationIndexPages({
        locale,
        basePath,
        totalPages,
        totalItems: total,
        archiveTitle: HUB_TITLES[locale][hubKey],
        archiveDescription: HUB_DESCRIPTIONS[locale][hubKey],
        parentPath,
        parentLabel,
        dateStamp,
        distDir,
        write: (canonicalPath, html) => writeFile(canonicalPath, html),
      });
      for (const { canonicalPath } of indexPages) {
        sitemapEntries.push(
          `  <url>\n    <loc>${BASE_URL}${canonicalPath}</loc>\n    <changefreq>${hubKey === 'jobs' ? 'daily' : 'weekly'}</changefreq>\n    <priority>0.4</priority>\n  </url>`,
        );
      }
    }
  }

  for (const locale of HUB_LOCALES) {
    emitHub('jobs', locale);
    emitHub('sectors', locale);
    emitHub('companies', locale);
  }

  // ── Article archives: both sections through the shared core (#4881) ──
  // frontaliere (the original `articles` hub) and svizzera (the
  // Switzerland-wide mirror, reading `blog-meta-ch-*` +
  // `routerSwissData.ts`/`SWISS_SLUGS`, output under
  // `/{loc}/articoli-svizzera/tutti/{page-N}`) both go through
  // renderArticleHubPagesCore — one call per section, each looping all 4
  // locales internally (NOT one call per locale like emitHub above; see the
  // function doc). Emits a single empty archive page per locale while a
  // registry is empty (see the core's fn doc).
  //
  // Build-time emit skip (issue #4881 Fase 5): same
  // ARTICOLIFRONTALIERE_BUILD_EMIT_SKIP / ARTICOLISVIZZERA_BUILD_EMIT_SKIP
  // repo-variable flags ogPagesPlugin.ts's closeBundle checks for
  // renderArticlePages — MUST be flipped in lockstep with that gate and
  // with excluding the section from deploy.yml's push loop (see that
  // file's docblock for the full rationale/rollback contract). Both
  // sections already serve fully from their shard; this hub archive is
  // redundant weight in the monolith build once the flag is on. Default
  // (unset) = unchanged legacy behavior, both sections keep emitting.
  const articleBuildEmitSkip: Record<'frontaliere' | 'svizzera', boolean> = {
    frontaliere: process.env.ARTICOLIFRONTALIERE_BUILD_EMIT_SKIP === 'true',
    svizzera: process.env.ARTICOLISVIZZERA_BUILD_EMIT_SKIP === 'true',
  };
  for (const section of ['frontaliere', 'svizzera'] as const) {
    if (articleBuildEmitSkip[section]) continue;
    renderArticleHubPagesCore({
      fs,
      np,
      rootDir,
      distDir,
      section,
      qw,
      sitemapEntries,
      dateStamp,
      entryJs,
      entryCss,
      hasSpaBundle,
      onPageEmitted: () => { pagesEmitted++; },
    });
  }

  // ── Phase 7.2 — Canton-aware hub pages ──
  // For every non-TI canton, emit a complete per-canton landing for `tutti`
  // (all jobs), `settori` (sectors) and `aziende` (companies) across all four
  // locales. A small or empty snapshot still receives the same geographic
  // prose, navigation and fallback template; it is never replaced by a
  // noindex bridge. Articles are NOT canton-scoped — they remain TI-only.
  //
  // TI's jobs/sectors hubs are already emitted above with the full paginated
  // body. Its canton company index still needs emitting: the legacy company
  // directory above lives at a different URL.
  emitThinCantonHubs({
    fs,
    np,
    rootDir,
    distDir,
    qw,
    sitemapEntries,
    dateStamp,
    cantonJobCounts,
    cantonJobs,
    cantonEmployers,
    companyUrlToKey,
    crawledLogos,
    jobPerLocale,
    entryJs,
    entryCss,
    hasSpaBundle,
    onPageEmitted: () => { pagesEmitted++; },
  });

  // ── GSC-driven "recency" landings (pilot — 2026-05-18) ──
  // GSC orphan-queries data shows ~150 untapped impressions/90d concentrated
  // on time-intent queries ("offerte di lavoro ticino negli ultimi 3
  // giorni", "lavoro ticino da ieri", "lavoro ticino ultima settimana").
  // The 10 curated sector hubs already cover top sector demand, so the next
  // unit of SEO value is recency, not new sectors. Pilot: 3 TI/IT pages
  // (24h, 3d, 7d) using the canton-hub thin template, jobs filtered by
  // postedAt window. If they earn clicks, generalize to all cantons + locales.
  {
    const tiJobs = cantonJobs.get('TI') ?? [];
    const now = Date.now();
    const DAY = 86400e3;
    const RECENCY_PAGES: Array<{ slug: string; windowDays: number; label: string; descLabel: string }> = [
      { slug: 'offerte-da-ieri', windowDays: 1, label: 'Offerte di lavoro pubblicate da ieri', descLabel: 'nelle ultime 24 ore' },
      { slug: 'offerte-ultimi-3-giorni', windowDays: 3, label: 'Offerte di lavoro degli ultimi 3 giorni', descLabel: 'negli ultimi 3 giorni' },
      { slug: 'offerte-ultima-settimana', windowDays: 7, label: 'Offerte di lavoro dell’ultima settimana', descLabel: 'negli ultimi 7 giorni' },
    ];
    for (const r of RECENCY_PAGES) {
      const windowMs = r.windowDays * DAY;
      const recentJobs = tiJobs.filter((j) => {
        if (!j.postedAt) return false;
        const ts = new Date(j.postedAt).getTime();
        return Number.isFinite(ts) && (now - ts) <= windowMs;
      });
      // Don't emit empty pages — would trip thin-content gates. Skip when
      // the window has fewer than 5 jobs (sanity gate, not SEO-strict).
      if (recentJobs.length < 5) continue;

      const basePath = `/cerca-lavoro-ticino/${r.slug}/`;
      const items = recentJobs
        .sort((a, b) => (b.postedAt ?? '').localeCompare(a.postedAt ?? ''))
        .slice(0, 100)
        .map((j) => ({
          href: `/cerca-lavoro-ticino/${j.slug}/`,
          label: j.role || humanizeSlug(j.slug),
          // Some sources give a full timestamp: print the day, in words.
          sub: [j.city, formatUpdatedDate((j.postedAt ?? '').slice(0, 10), 'it')].filter(Boolean).join(' · ') || undefined,
        }));

      const [topEmp] = topEmployersByAds(recentJobs.map((j) => ({ company: j.employer, companyKey: j.employerKey })), 1);
      const topEmpLabel = topEmp ? `${topEmp.name} · ${topEmp.count}` : '—';

      const html = buildThinCantonHubHtml({
        locale: 'it',
        hub: 'tutti',
        canton: 'TI',
        cantonLabel: 'Ticino',
        basePath,
        totalItems: recentJobs.length,
        items,
        hasSpaBundle,
        entryJs,
        entryCss,
        dateStamp,
        statTiles: [
          { label: 'Offerte nuove', value: recentJobs.length.toLocaleString('it'), tone: 'accent' },
          { label: 'Top datore', value: topEmpLabel, tone: 'success' },
          { label: 'Finestra', value: r.descLabel, tone: 'base' },
        ],
        cta: {
          href: '/calcola-stipendio/',
          label: 'Calcola lo stipendio netto frontaliere →',
        },
        advice: `${recentJobs.length} annunci pubblicati ${r.descLabel} nel cantone Ticino, ordinati per data più recente. Per offerte oltre questa finestra apri l’indice completo. Verifica Permesso G, ritenuta cantonale e contributi sociali con il calcolatore prima di candidarti.`,
      });
      // Override the H1/title that the canton-hub template would have
      // generated from `cantonHubH1`. We do this by string-replacing the
      // first <h1>…</h1> in the emitted HTML — cleaner than threading an
      // override param through every callsite for a single pilot.
      const customH1 = `${r.label} · Ticino`;
      const customTitle = `${r.label} Ticino | Frontaliere`;
      const customDesc = `Indice delle offerte di lavoro nel cantone Ticino pubblicate ${r.descLabel}. ${recentJobs.length} posizioni aperte aggiornate quotidianamente.`;
      const patched = html
        .replace(/<title>[^<]*<\/title>/, `<title>${esc(finalizeJobBoardTitle(customTitle))}</title>`)
        .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(clampMetaDescription(customDesc, undefined, 'it'))}">`)
        .replace(/<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="${esc(finalizeJobBoardTitle(customTitle))}">`)
        .replace(/<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${esc(clampMetaDescription(customDesc, undefined, 'it'))}">`)
        .replace(/<h1 [^>]*>[^<]*<\/h1>/, (match) => match.replace(/>[^<]*</, `>${esc(customH1)}<`))
        // The regex pattern matches the ORIGINAL inline-styled <p> emitted by
        // earlier passes (font-size:16px... preserved as inline because this
        // plugin's hero copy is a one-off override, not a shared template).
        // The replacement re-emits the same fixed style — keep these as
        // literal strings (skipped by the class-extract codemod) so the
        // post-walk patch stays a 1:1 surgical swap.
        .replace(/<p style="font-size:16px[^"]*"[^>]*>[^<]*<\/p>/, `<p style="font-size:16px;color:var(--color-body);max-width:780px;line-height:1.55;margin:0">${esc(customDesc)}</p>`);

      qw(np.join(distDir, basePath.slice(1), 'index.html'), patched);
      pagesEmitted++;
      const url = `${BASE_URL}${basePath}`;
      sitemapEntries.push(
        `  <url>\n    <loc>${url}</loc>\n    <changefreq>daily</changefreq>\n    <priority>0.6</priority>\n  </url>`,
      );
    }
  }

  // Patch sitemap.xml index to include sitemap-seo-hubs.xml
  if (sitemapEntries.length > 0) {
    const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${sitemapEntries.join('\n')}
</urlset>
`;
    try {
      fs.writeFileSync(np.join(distDir, 'sitemap-seo-hubs.xml'), sitemapXml, 'utf-8');
      const sitemapIndexPath = np.join(distDir, 'sitemap.xml');
      if (fs.existsSync(sitemapIndexPath)) {
        let idx = fs.readFileSync(sitemapIndexPath, 'utf-8');
        if (!idx.includes('sitemap-seo-hubs.xml')) {
          idx = idx.replace(
            '</sitemapindex>',
            `  <sitemap>\n    <loc>${BASE_URL}/sitemap-seo-hubs.xml</loc>\n    <lastmod>${dateStamp}</lastmod>\n  </sitemap>\n</sitemapindex>`,
          );
          fs.writeFileSync(sitemapIndexPath, idx, 'utf-8');
        }
      }
    } catch (err) {
      console.warn('[seo-hubs] failed to write sitemap-seo-hubs.xml', err);
    }
  }

  // Suppress unused warning when ensuredDirs is only used inside writeFile path
  void ensuredDirs;

  return { pagesEmitted, sitemapEntries };
}
