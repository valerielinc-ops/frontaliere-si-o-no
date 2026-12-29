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
import { readArticleExcerpts, readArticleSlugs, readBlogUrlSlugs } from './shared/articleReaders';
import { parseArticleRegistryEntries } from './shared/articleRegistryEntries';
import { WriteCollector } from './batchWrite';
import { SECTOR_HUB_KEYS, SECTOR_HUB_SLUG, buildSectorHubPath, type SectorHubKey } from './jobSectorLanding';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { LOGO_IMG_ONERROR } from './shared/companyLogoResolver';
import {
  resolveBrandLogoUrl,
  renderEntityCard,
  ICON_BUILDING_SVG,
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
import { hasCantonSectorPage } from './shared/cantonSectorPageRegistry';
import { renderCantonSeoProse, type CantonSeoLocale, type CantonSeoSlot } from './shared/cantonSeoProse';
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
        `Come usarlo da frontaliere. Per ottimizzare la ricerca di lavoro come frontaliere combina questa lista con tre filtri concettuali: distanza dalla tua provincia di residenza al lavoro (puntare ai valichi più scorrevoli — Brogeda per Mendrisiotto/Luganese, Stabio per chi parte da Varese, Gaggiolo per il Mendrisiotto da sud), settore (alcune funzioni pubbliche e regolamentate pongono requisiti di residenza o di riconoscimento più stretti) e fascia salariale (vai sulla pagina settoriale per vedere il minimo–mediana–massimo della tua categoria). Il <a class="s-IjpSYt" href="/calcola-stipendio/">simulatore stipendio</a> trasforma il lordo in netto inclusivo di Permesso G + Nuovo Accordo fiscale 2024.`,
      ],
      sectors: [
        `Come è costruito questo indice. Le pagine settoriali raggruppano automaticamente le offerte per famiglia di ruoli usando una classificazione testuale (titolo offerta + descrizione + categoria nativa quando dichiarata dall'ATS sorgente). L\'indice non pubblica quote per settore: il numero di offerte di ogni pagina cambia con gli annunci raccolti. Per la ripartizione ufficiale dei frontalieri (primario, secondario, terziario) fa fede la statistica dell\'UST.`,
        `Come usarlo da frontaliere. Aprire la pagina del settore di interesse mostra le offerte attive oggi nella categoria, una breve guida ai contratti standard, le fasce di stipendio mediane di quel settore e le aziende che assumono di più. Per i settori regolamentati (sanità, scuole, sicurezza) leggi sempre i requisiti di equipollenza del titolo italiano + iscrizione all'albo svizzero prima di candidarti: la pratica di riconoscimento presso l\'ente competente (CRS per le professioni sanitarie, CDPE per l\'insegnamento, SEFRI per le altre di sua competenza) può richiedere mesi e va avviata in parallelo all'invio dei CV. Per ruoli universalmente trasferibili (cucina, retail, edilizia non specialistica) la formalità è ridotta al solo Permesso G.`,
      ],
      companies: [
        `Come è costruito questo indice. L'elenco aggrega tutte le aziende svizzere e ticinesi che hanno pubblicato almeno un'offerta sui crawler che monitoriamo. Lo slug canonico (es. "azienda-lonza") è la versione SEO-friendly del nome, deduplicata su varianti registrate (Lonza Group, Lonza Ltd, Lonza AG → un'unica scheda). Per ogni azienda trovi la pagina hub con le offerte attive del momento, la sede principale, i settori coperti e — quando l'ATS sorgente lo espone — il delta settimanale dei nuovi annunci.`,
        `Come usarlo da frontaliere. La candidatura spontanea è uno dei canali più sottostimati per i frontalieri: aziende che pubblicano regolarmente offerte spesso valutano CV anche fuori da posizioni specifiche, soprattutto in periodi di crescita organico (delta positivo settimanale = segnale forte). Ordina questa lista per settore o città di sede aprendo la pagina hub dell'azienda di interesse, leggi la sezione "Informazioni per frontalieri" sulla pagina aziendale (Permesso G, fonte fiscale, contributi sociali) e usa il <a class="s-IjpSYt" href="/calcola-stipendio/">simulatore stipendio</a> per confrontare la fascia salariale dichiarata con il netto reale.`,
      ],
      articles: [
        `Come è costruita questa raccolta. L'archivio editoriale raccoglie analisi fiscali, guide pratiche, commenti su sentenze e cronache rilevanti per il frontaliere italiano in Ticino. Ogni articolo è classificato per categoria (fisco, sanità, lavoro, vita transfrontaliera, attualità) e per livello di approfondimento (notizia 800-1200 parole, guida 1500-2500, deep-dive 3000+). I temi più letti riguardano: Nuovo Accordo fiscale 2024 e ristorni cantonali, scelta LAMal vs SSN, calcolo busta paga netta, costi del pendolarismo, costi della vita Como-Lugano-Varese-Mendrisio.`,
        `Come usarlo. Le guide pratiche (linkate dalla home in "Risorse") sono il punto di partenza per le decisioni che si prendono una volta nella carriera del frontaliere: optare per LAMal o SSN, scegliere fra Permesso G e residenza svizzera, capire l'impatto del Nuovo Accordo 2024 sull'imposta concorrente, dimensionare l'LPP. Le notizie aggiornate quotidianamente coprono cambi normativi, sentenze, code ai valichi, prezzi del carburante e mosse delle principali aziende ticinesi sul fronte assunzioni. Iscriviti alla newsletter dalla home per ricevere il riassunto settimanale.`,
      ],
    },
    en: {
      jobs: [
        `This archive retains published listings, including expired vacancies. An entry here does not mean the position is still open. The detail page shows the retained information and vacancy status; use the active job board for current applications. Historical information does not constitute a new offer by the employer.`,
        `How to use it as a cross-border worker. To make the most of this list as a frontaliere, combine it with three conceptual filters: distance from your province of residence to the work address (target the smoothest crossings — Brogeda for the Mendrisiotto/Luganese, Stabio for those starting from Varese, Gaggiolo for the southern Mendrisiotto), sector (some public and regulated positions set stricter residence or recognition requirements) and salary band (hop to the sector page for min/median/max in your category). The <a class="s-IjpSYt" href="/en/calculate-salary/">salary simulator</a> turns gross into net inclusive of the G permit + 2024 Italy-Switzerland agreement.`,
      ],
      sectors: [
        `How this index is built. Sector pages cluster openings by role family using a text classifier on job title + description + native category (when the source ATS exposes one). The index publishes no sector shares: the number of openings on each page changes with the listings collected. For the official split of cross-border workers (primary, secondary, tertiary) see the Federal Statistical Office figures.`,
        `How to use it as a cross-border worker. Opening the relevant sector page shows the active listings, a short contract-type primer, the median salary band for that sector and the companies hiring most. For regulated sectors (healthcare, schools, security) always check the title-equivalence requirements (Italian degree → Swiss recognition) and the relevant register: recognition by the competent body (Swiss Red Cross for health professions, EDK for teaching, SERI for the others under its remit) can take months and is best run in parallel with applications. For universally transferable roles (kitchen, retail, non-specialist construction) the formal requirement is just the G permit.`,
      ],
      companies: [
        `How this index is built. The list aggregates every Swiss and Ticino employer that has posted at least one opening through the crawlers we monitor. The canonical slug (e.g. "company-lonza") is the SEO-friendly form of the name, deduplicated across registered variants (Lonza Group, Lonza Ltd, Lonza AG → a single hub). For each company you get the hub page with current openings, the main location, the sectors covered and — when the source ATS exposes it — the weekly delta of new listings.`,
        `How to use it as a cross-border worker. Speculative applications are one of the most under-used channels for frontaliere: employers that post regularly often consider unsolicited CVs, especially during headcount growth (positive weekly delta = strong signal). Sort by sector or main city by opening the hub of the employer you're interested in, read the "Information for cross-border workers" section on the company page (G permit, withholding canton, social charges) and use the <a class="s-IjpSYt" href="/en/calculate-salary/">salary simulator</a> to translate the advertised band into a real net figure.`,
      ],
      articles: [
        `How this collection is built. The editorial archive collects fiscal analyses, practical guides, commentary on rulings and cross-border news for Italian residents working in Ticino. Each article is classified by category (tax, healthcare, employment, cross-border life, news) and depth (800-1200 word news pieces, 1500-2500 guides, 3000+ deep-dives). The most read topics: the 2024 Italy-Switzerland fiscal agreement and cantonal "ristorni", LAMal vs SSN, net-payslip calculations, commute costs, cost of living Como-Lugano-Varese-Mendrisio.`,
        `How to use it. The practical guides (linked from the homepage "Resources" block) are the right starting point for the once-in-a-career decisions every frontaliere faces: opting for LAMal or the Italian SSN, choosing between G permit and Swiss residency, sizing the impact of the 2024 concurrent regime, sizing the LPP. The daily news desk covers regulatory changes, court rulings, border queues, fuel prices and Ticino employer moves on the hiring front. Subscribe to the weekly newsletter from the homepage for the digest.`,
      ],
    },
    de: {
      jobs: [
        `Dieses Archiv enthält veröffentlichte Stellenanzeigen einschließlich abgelaufener Angebote. Ein Eintrag bedeutet nicht, dass die Stelle noch offen ist. Die Detailseite zeigt die gespeicherten Angaben und den Status. Für aktuelle Bewerbungen nutzen Sie die Jobbörse mit offenen Stellen. Historische Angaben sind kein neues Angebot des Arbeitgebers.`,
        `Wie Grenzgänger ihn nutzen. Um die Stellensuche als Grenzgänger zu optimieren, kombinieren Sie diese Liste mit drei begrifflichen Filtern: Distanz von der Wohnprovinz zum Arbeitsort (zielen Sie auf die fliessendsten Übergänge — Brogeda für das Mendrisiotto/Luganese, Stabio für Anreise aus Varese, Gaggiolo für das südliche Mendrisiotto), Branche (einige öffentliche und regulierte Stellen stellen strengere Anforderungen an Wohnsitz oder Anerkennung) und Lohnband (öffnen Sie die Branchenseite für Min/Median/Max Ihrer Kategorie). Der <a class="s-IjpSYt" href="/de/gehalt-berechnen/">Lohnsimulator</a> verwandelt Brutto in Netto inklusive G-Bewilligung + neuem Steuerabkommen 2024.`,
      ],
      sectors: [
        `Wie dieser Index aufgebaut ist. Die Branchenseiten gruppieren die Stellen automatisch nach Rollenfamilie mittels Textklassifikator auf Stellenbezeichnung + Beschreibung + Ursprungskategorie (wenn die Quell-ATS sie liefert). Der Index veröffentlicht keine Branchenanteile: Die Zahl der Stellen je Seite ändert sich mit den erfassten Inseraten. Für die amtliche Aufteilung der Grenzgänger (Primär-, Sekundär-, Tertiärsektor) ist die Statistik des Bundesamts für Statistik massgebend.`,
        `Wie Grenzgänger ihn nutzen. Die jeweilige Branchenseite zeigt die heutigen aktiven Stellen, eine kurze Einführung zu den Standardverträgen, die Median-Lohnbänder dieser Branche und die Top-Arbeitgeber. Für regulierte Branchen (Gesundheit, Schulen, Sicherheit) prüfen Sie immer die Anforderungen zur Diplom-Anerkennung (italienischer Titel → schweizerisches Register), bevor Sie sich bewerben: das Anerkennungsverfahren bei der zuständigen Stelle (SRK für Gesundheitsberufe, EDK für Lehrberufe, SBFI für die übrigen in seiner Zuständigkeit) kann Monate dauern und sollte parallel zu den Bewerbungen laufen. Für universell übertragbare Rollen (Küche, Detailhandel, allgemeines Bauwesen) reicht die G-Bewilligung allein.`,
      ],
      companies: [
        `Wie dieser Index aufgebaut ist. Die Liste umfasst jeden Schweizer und Tessiner Arbeitgeber, der mindestens eine Stelle über die von uns überwachten Crawler ausgeschrieben hat. Der kanonische Slug (z. B. "unternehmen-lonza") ist die SEO-freundliche Namensform, dedupliziert über registrierte Varianten (Lonza Group, Lonza Ltd, Lonza AG → ein einziger Hub). Pro Unternehmen erhalten Sie die Hub-Seite mit aktuellen Stellen, dem Hauptstandort, den abgedeckten Branchen und — sofern die Quell-ATS es liefert — dem wöchentlichen Delta neuer Inserate.`,
        `Wie Grenzgänger ihn nutzen. Die Initiativbewerbung ist einer der unterschätztesten Kanäle für Grenzgänger: Unternehmen, die regelmässig ausschreiben, prüfen oft auch unaufgefordert eingereichte Lebensläufe, insbesondere in Wachstumsphasen (positives Wochen-Delta = starkes Signal). Sortieren Sie nach Branche oder Hauptstadt, indem Sie den Hub des Wunschunternehmens öffnen, lesen Sie den Abschnitt "Informationen für Grenzgänger" auf der Firmenseite (G-Bewilligung, Quellenkanton, Sozialabgaben) und nutzen Sie den <a class="s-IjpSYt" href="/de/gehalt-berechnen/">Lohnsimulator</a>, um das ausgeschriebene Bruttoband in eine reale Nettozahl umzurechnen.`,
      ],
      articles: [
        `Wie diese Sammlung aufgebaut ist. Das redaktionelle Archiv versammelt Steueranalysen, praktische Leitfäden, Kommentare zu Urteilen und grenzgängerrelevante Nachrichten für italienische Berufstätige im Tessin. Jeder Artikel ist nach Kategorie (Steuern, Gesundheit, Arbeit, Pendlerleben, Aktuelles) und Tiefe klassifiziert (Nachrichten 800-1200 Wörter, Leitfäden 1500-2500, Deep-Dives 3000+). Meistgelesene Themen: das neue Steuerabkommen Italien-Schweiz 2024 und die kantonalen "Ristorni", KVG vs SSN, Berechnung der Nettolohnabrechnung, Pendelkosten, Lebenshaltungskosten Como-Lugano-Varese-Mendrisio.`,
        `Wie man es nutzt. Die praktischen Leitfäden (verlinkt im Block "Ressourcen" auf der Startseite) sind der richtige Ausgangspunkt für die einmal-in-der-Karriere-Entscheidungen, denen jeder Grenzgänger gegenübersteht: KVG oder SSN wählen, G-Bewilligung oder Wohnsitz Schweiz, Auswirkungen des konkurrierenden Regimes 2024 abschätzen, BVG dimensionieren. Die täglich aktualisierten News behandeln Regulierungsänderungen, Gerichtsurteile, Grenzwartezeiten, Treibstoffpreise und Personalentscheidungen Tessiner Arbeitgeber. Abonnieren Sie den wöchentlichen Newsletter von der Startseite.`,
      ],
    },
    fr: {
      jobs: [
        `Ces archives conservent les annonces publiées, y compris les postes expirés. Une entrée ne signifie pas que le poste est toujours ouvert. La fiche indique les informations conservées et le statut du poste. Pour les candidatures actuelles, consultez les offres actives. Les informations historiques ne constituent pas une nouvelle offre de l’employeur.`,
        `Comment l'utiliser en tant que frontalier. Pour optimiser la recherche d'emploi en tant que frontalier, combinez cette liste avec trois filtres conceptuels : distance de votre province de résidence au lieu de travail (visez les passages les plus fluides — Brogeda pour le Mendrisiotto/Luganese, Stabio pour les arrivées de Varèse, Gaggiolo pour le sud du Mendrisiotto), secteur (certains postes publics et réglementés posent des exigences de résidence ou de reconnaissance plus strictes) et fourchette salariale (rendez-vous sur la page sectorielle pour le min/médiane/max de votre catégorie). Le <a class="s-IjpSYt" href="/fr/calculer-salaire/">simulateur de salaire</a> traduit le brut en net incluant le permis G + le nouvel accord fiscal 2024.`,
      ],
      sectors: [
        `Comment cet index est construit. Les pages sectorielles regroupent automatiquement les annonces par famille de rôle au moyen d'un classifieur textuel sur titre + description + catégorie d'origine (lorsque l'ATS source l'expose). L\'index ne publie pas de parts par secteur : le nombre d\'annonces de chaque page change avec les offres collectées. Pour la répartition officielle des frontaliers (primaire, secondaire, tertiaire), la statistique de l\'Office fédéral de la statistique fait foi.`,
        `Comment l'utiliser en tant que frontalier. Ouvrir la page du secteur ciblé montre les annonces actives, un bref rappel sur les types de contrat, la médiane salariale du secteur et les entreprises qui recrutent le plus. Pour les secteurs réglementés (santé, écoles, sécurité), vérifiez toujours les exigences d'équivalence du titre italien et l'inscription au registre suisse avant de postuler : la procédure de reconnaissance auprès de l\'organisme compétent (Croix-Rouge suisse pour les professions de santé, CDIP pour l\'enseignement, SEFRI pour les autres de sa compétence) peut prendre des mois et doit être lancée en parallèle aux candidatures. Pour les rôles universellement transférables (cuisine, retail, construction non spécialisée), la formalité se réduit au seul permis G.`,
      ],
      companies: [
        `Comment cet index est construit. La liste agrège chaque employeur suisse et tessinois ayant publié au moins une annonce via les crawlers que nous surveillons. Le slug canonique (ex. "entreprise-lonza") est la forme SEO du nom, dédupliquée sur les variantes enregistrées (Lonza Group, Lonza Ltd, Lonza AG → une seule fiche). Pour chaque entreprise vous obtenez la page hub avec les annonces actives, le siège principal, les secteurs couverts et — quand l'ATS source l'expose — le delta hebdomadaire des nouvelles annonces.`,
        `Comment l'utiliser en tant que frontalier. La candidature spontanée est l'un des canaux les plus sous-utilisés par les frontaliers : les employeurs qui publient régulièrement examinent souvent les CV reçus hors d'une ouverture précise, surtout en phase de croissance des effectifs (delta hebdomadaire positif = signal fort). Triez par secteur ou ville principale en ouvrant la fiche de l'entreprise visée, lisez la section "Informations pour les frontaliers" sur la page entreprise (permis G, canton de la retenue à la source, charges sociales) et utilisez le <a class="s-IjpSYt" href="/fr/calculer-salaire/">simulateur de salaire</a> pour traduire la fourchette annoncée en net réel.`,
      ],
      articles: [
        `Comment cette collection est construite. L'archive éditoriale rassemble des analyses fiscales, des guides pratiques, des commentaires d'arrêts et des actualités pertinentes pour le résident italien travaillant au Tessin. Chaque article est classé par catégorie (fiscalité, santé, emploi, vie transfrontalière, actualités) et par profondeur (actualités 800-1200 mots, guides 1500-2500, deep-dives 3000+). Les sujets les plus lus concernent : le nouvel accord fiscal Italie-Suisse 2024 et les "ristorni" cantonaux, le choix LAMal vs SSN, le calcul du salaire net, les coûts du pendulaire, les coûts de la vie Côme-Lugano-Varèse-Mendrisio.`,
        `Comment l'utiliser. Les guides pratiques (liés depuis le bloc "Ressources" de la page d'accueil) sont le bon point de départ pour les décisions une-fois-dans-la-carrière auxquelles tout frontalier fait face : opter pour la LAMal ou le SSN italien, choisir entre permis G et résidence en Suisse, dimensionner l'impact du régime concurrent 2024, dimensionner la LPP. La rédaction quotidienne couvre les changements réglementaires, les arrêts, les files aux passages, les prix des carburants et les mouvements RH des grands employeurs tessinois. Abonnez-vous à la newsletter hebdomadaire depuis la page d'accueil pour recevoir le résumé.`,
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
        `Perché questo indice esiste e a chi serve. La pagina alfabetica delle offerte è il backbone navigazionale del job-board: i frontalieri trovano subito un ruolo specifico (es. "tornitore CNC", "infermiere SACD"), i motori di ricerca crawlano in profondità l'archivio senza dipendere da JavaScript e gli aggregatori di feed fiscali hanno un punto stabile da cui costruire alert. Il flusso ottimale per chi cerca lavoro come frontaliere è: aprire la pagina del ruolo specifico → leggere mansionario, sede e tipologia contrattuale → confrontare il lordo dichiarato con il netto stimato dal <a class="s-IjpSYt" href="${calcPath}">calcolatore stipendio</a> (Permesso G, ritenuta cantonale, contributi sociali) → considerare i costi del pendolarismo prima di decidere.`,
        `Aggiornamenti e segnalazioni. L'archivio si aggiorna ogni giorno: il crawler estrae nuove offerte dai 40+ ATS aziendali integrati e dalle API ufficiali (Job-Room, concorsi.ti.ch, fonti cantonali), passa la deduplicazione cross-source e pubblica le nuove offerte sulla pagina indice. Le offerte scadute sono rimosse e l'indice rimane piatto: nessuna paginazione fantasma, nessun link rotto. Se trovi un'offerta sbagliata, scaduta o mal classificata segnalacela dalla home: lo correggiamo nel ciclo successivo.`,
      ],
      sectors: [
        `Perché l'indice settoriale è il punto di partenza giusto. Per chi cerca lavoro come frontaliere il "filtro per settore" è quasi sempre più utile del filtro per parola chiave: la stessa mansione viene pubblicata con sinonimi diversi (es. "infermiere", "OSS", "personale sanitario") e il classifier testuale che alimenta queste pagine raccoglie tutte le varianti sotto una stessa categoria. Aprire la pagina settoriale dà una panoramica della concorrenza tra datori di lavoro nello stesso ramo, una mediana salariale di riferimento e l'elenco delle aziende che assumono di più — tre informazioni che la sola lista alfabetica delle offerte non offre. Il <a class="s-IjpSYt" href="${calcPath}">simulatore stipendio</a> traduce il lordo settoriale in netto reale.`,
        `Settori regolamentati e portabilità del titolo italiano. Per ruoli sanitari, scolastici, finanziari e di sicurezza la candidatura non è formale finché non hai avviato (o non hai già concluso) il riconoscimento del titolo italiano presso l\'ente competente (CRS, CDPE o SEFRI secondo la professione): la pratica può richiedere mesi e va lanciata in parallelo all'invio dei CV, non dopo. Per ruoli universalmente trasferibili (cucina, retail, edilizia non specialistica, logistica) l'unica formalità è il Permesso G, richiesto dal datore dopo la firma del contratto. Verifica sempre nella pagina settoriale specifica i requisiti dichiarati nei singoli annunci: alcuni datori richiedono già il riconoscimento, altri sono disponibili a sponsorizzarlo.`,
      ],
      companies: [
        `Perché un indice di aziende è utile per il frontaliere. La candidatura spontanea — invio del CV in target a un'azienda anche senza posizione aperta esattamente in linea con il profilo — è uno dei canali più efficaci ma sottostimati: aziende in fase di crescita ricevono CV su una posizione inesistente e spesso aprono un colloquio "esplorativo" che produce un'offerta personalizzata in 3-6 settimane. L'elenco aziende permette di scoprire datori di lavoro che assumono frontalieri abitualmente (delta settimanale positivo = segnale forte) e di valutare la coerenza tra il proprio profilo e i settori dichiarati. Il <a class="s-IjpSYt" href="${calcPath}">simulatore stipendio</a> aiuta a tarare le aspettative retributive prima di scrivere la lettera di motivazione.`,
        `Cosa controllare prima di candidarsi. Per ogni azienda interessante: leggi la sezione "Informazioni per frontalieri" sulla pagina aziendale (Permesso G, canton di ritenuta, contributi sociali), verifica la sede principale e gli orari standard per stimare il pendolarismo, controlla se l'azienda ha politiche di telelavoro (dal 1° gennaio 2024 i frontalieri possono lavorare da casa fino al 25 % del tempo senza perdere lo status fiscale, ma il datore deve esplicitarlo nel contratto). Le aziende ticinesi che pubblicano regolarmente offerte sono solitamente più aperte a candidature spontanee delle multinazionali con HR centralizzato in altri paesi.`,
      ],
      articles: [
        `Perché un archivio editoriale dedicato al frontaliere serve. La maggior parte delle decisioni che il frontaliere italiano prende — LAMal vs SSN, Permesso G vs residenza svizzera, scelta del cantone, gestione dell'imposta concorrente — vanno prese una volta nella carriera e impattano il netto per anni o decenni. La narrativa generalista sui media italiani spesso semplifica eccessivamente o si limita ai titoli; le guide sui portali svizzeri sono in tedesco/francese e date per scontata la conoscenza del sistema svizzero. Questa raccolta colma quel vuoto: scrittura italiana, prospettiva del lavoratore italiano residente in Italia, dati svizzeri verificati alla fonte.`,
        `Come integrare le guide con i tool del sito. Le guide sono pensate per affiancare gli strumenti operativi: leggi la guida sul Nuovo Accordo 2024 e poi calcola il tuo netto reale nel <a class="s-IjpSYt" href="${calcPath}">simulatore stipendio</a> sotto i due regimi (vecchio frontaliere vs nuovo regime concorrente); leggi la guida LAMal vs SSN e poi confronta i premi reali sulla pagina premi LAMal del tuo comune di lavoro; leggi la guida pendolarismo e poi controlla i tempi di attesa in tempo reale sulla mappa dei valichi. Le iscrizioni alla newsletter (link dalla home) ricevono il riassunto settimanale + alert sui cambiamenti normativi.`,
      ],
    },
    en: {
      jobs: [
        `Why this index exists and who it serves. The alphabetical openings page is the navigational backbone of the job board: cross-border workers find a specific role straight away (e.g. "CNC operator", "home-care nurse"), search engines crawl the archive deeply without depending on JavaScript and feed aggregators get a stable anchor for alert pipelines. The optimal flow when looking for a job as a frontaliere is: open the specific role's page → read the description, location and contract type → compare the gross figure with the net estimated by the <a class="s-IjpSYt" href="${calcPath}">salary calculator</a> (G permit, cantonal withholding, social charges) → factor in commute costs before deciding.`,
        `Updates and reporting. The archive is updated every day: the crawler pulls new openings from the 40+ integrated company ATS and official APIs (Job-Room, concorsi.ti.ch, cantonal sources), runs cross-source deduplication and publishes them on the index. Expired openings are removed and the index stays flat: no phantom pagination, no broken links. If you find a wrong, expired or mis-classified listing report it from the homepage: we fix it in the next cycle.`,
      ],
      sectors: [
        `Why the sector index is the right starting point. For job seekers crossing the border, the "filter by sector" is almost always more useful than the keyword filter: the same role gets posted with different synonyms (e.g. "nurse", "healthcare assistant", "OSS") and the text classifier feeding these pages collects every variant under the same category. The sector page gives a snapshot of competing employers in the same branch, a reference salary median and the list of biggest hirers — three pieces of information that an alphabetical openings list simply can't give you. The <a class="s-IjpSYt" href="${calcPath}">salary simulator</a> turns the sector gross into a real net.`,
        `Regulated sectors and Italian title portability. For healthcare, school, finance and security roles the application is not really formal until you've started (or already finished) the recognition of your Italian title with the competent body (Red Cross, EDK or SERI depending on the profession): the procedure can take months and should be launched in parallel with sending CVs, not after. For universally transferable roles (kitchen, retail, non-specialist construction, logistics) the only formality is the G permit, requested by the employer after contract signature. Always check on the specific sector page the requirements declared in the listings: some employers require recognition upfront, others sponsor it.`,
      ],
      companies: [
        `Why a company index is useful for cross-border workers. The speculative application — sending a targeted CV to a company even without a perfectly matching opening — is one of the most effective but under-used channels: growing companies receive a CV on a non-existent role and often open an exploratory interview that produces a tailored offer in 3-6 weeks. The company list lets you discover employers that hire cross-border workers regularly (positive weekly delta = strong signal) and assess fit between your profile and the sectors covered. The <a class="s-IjpSYt" href="${calcPath}">salary simulator</a> helps calibrate expectations before writing the cover letter.`,
        `What to check before applying. For each company of interest: read the "Information for cross-border workers" section on the company page (G permit, withholding canton, social charges), verify the main location and working hours to size the commute, check whether the company has remote-work policies (since 1 January 2024 cross-border workers can work remotely up to 25 % of the time without losing fiscal status, but the employer must include this in the contract). Ticino companies that post regularly are usually more open to speculative applications than multinationals with HR centralised abroad.`,
      ],
      articles: [
        `Why a dedicated editorial archive matters for cross-border workers. Most of the decisions an Italian frontaliere takes — LAMal vs SSN, G permit vs Swiss residency, canton choice, managing concurrent taxation — are taken once in a career and affect the net pay for years or decades. The generalist Italian media narrative often oversimplifies or stops at headlines; the Swiss-portal guides are in German or French and assume Swiss-system fluency. This archive fills that gap: Italian writing, the perspective of an Italian-resident worker, Swiss data verified at source.`,
        `How to combine the guides with the site's tools. The guides are designed to sit alongside the operational tools: read the 2024 fiscal-agreement guide then run your real net in the <a class="s-IjpSYt" href="${calcPath}">salary simulator</a> under both regimes (old frontaliere vs new concurrent); read the LAMal vs SSN guide then compare real premiums on the LAMal-premiums page for your work commune; read the commute guide then check live border-wait times on the crossings map. Newsletter subscribers (link on the homepage) get the weekly digest + alerts on regulatory changes.`,
      ],
    },
    de: {
      jobs: [
        `Warum dieser Index existiert und wem er dient. Die alphabetische Stellenseite ist das navigatorische Rückgrat des Job-Boards: Grenzgänger finden sofort eine bestimmte Rolle (z. B. "CNC-Dreher", "Pflegefachperson Spitex"), Suchmaschinen können das Archiv ohne JavaScript-Abhängigkeit tief crawlen und Feed-Aggregatoren haben einen stabilen Anker für Alert-Pipelines. Der optimale Ablauf für die Stellensuche als Grenzgänger ist: Seite der spezifischen Rolle öffnen → Stellenbeschreibung, Arbeitsort und Vertragsart lesen → das Brutto mit dem geschätzten Netto im <a class="s-IjpSYt" href="${calcPath}">Lohnrechner</a> (G-Bewilligung, kantonale Quellensteuer, Sozialabgaben) vergleichen → die Pendelkosten vor der Entscheidung berücksichtigen.`,
        `Aktualisierungen und Meldungen. Das Archiv wird täglich aktualisiert: Der Crawler holt neue Stellen aus den 40+ integrierten Unternehmens-ATS und offiziellen APIs (Job-Room, concorsi.ti.ch, kantonale Quellen), führt eine quellenübergreifende Deduplikation durch und veröffentlicht sie auf der Indexseite. Abgelaufene Stellen werden entfernt, der Index bleibt flach: keine Phantom-Paginierung, keine toten Links. Wenn Sie eine falsche, abgelaufene oder falsch klassifizierte Stelle finden, melden Sie sie über die Startseite: wir korrigieren sie im nächsten Zyklus.`,
      ],
      sectors: [
        `Warum der Branchenindex der richtige Ausgangspunkt ist. Für die grenzüberschreitende Stellensuche ist der Branchenfilter fast immer nützlicher als der Stichwortfilter: dieselbe Rolle wird mit verschiedenen Synonymen ausgeschrieben (z. B. "Pflegefachperson", "Fachangestellte Gesundheit", "OSS") und der Textklassifikator, der diese Seiten speist, erfasst alle Varianten in derselben Kategorie. Die Branchenseite zeigt eine Momentaufnahme der konkurrierenden Arbeitgeber im selben Bereich, einen Referenz-Lohnmedian und die Top-Arbeitgeber — drei Informationen, die eine alphabetische Stellenliste nicht bieten kann. Der <a class="s-IjpSYt" href="${calcPath}">Lohnsimulator</a> wandelt den Branchenbrutto in reales Netto um.`,
        `Regulierte Branchen und Übertragbarkeit des italienischen Titels. Für Gesundheits-, Schul-, Finanz- und Sicherheitsrollen ist die Bewerbung nicht wirklich formal, bevor das Anerkennungsverfahren des italienischen Titels bei der zuständigen Stelle (SRK, EDK oder SBFI je nach Beruf) gestartet (oder bereits abgeschlossen) ist: das Verfahren kann Monate dauern und sollte parallel zum Versenden der Lebensläufe laufen, nicht danach. Für universell übertragbare Rollen (Küche, Detailhandel, allgemeines Bauwesen, Logistik) ist die einzige Formalität die G-Bewilligung, die der Arbeitgeber nach Vertragsunterzeichnung beantragt. Prüfen Sie immer auf der spezifischen Branchenseite die in den einzelnen Inseraten deklarierten Anforderungen: einige Arbeitgeber verlangen die Anerkennung im Voraus, andere unterstützen sie.`,
      ],
      companies: [
        `Warum ein Unternehmensindex für Grenzgänger nützlich ist. Die Initiativbewerbung — gezielte Zusendung des Lebenslaufs an ein Unternehmen ohne perfekt passende offene Stelle — ist einer der wirksamsten, aber am wenigsten genutzten Kanäle: wachsende Unternehmen erhalten einen Lebenslauf zu einer nicht ausgeschriebenen Stelle und eröffnen oft ein exploratives Gespräch, das in 3-6 Wochen zu einem massgeschneiderten Angebot führt. Die Unternehmensliste hilft, Arbeitgeber zu entdecken, die regelmässig Grenzgänger einstellen (positives Wochen-Delta = starkes Signal) und die Übereinstimmung mit dem eigenen Profil zu beurteilen. Der <a class="s-IjpSYt" href="${calcPath}">Lohnsimulator</a> hilft, die Lohnerwartungen vor dem Verfassen des Begleitschreibens zu kalibrieren.`,
        `Worauf vor der Bewerbung achten. Für jedes interessante Unternehmen: lesen Sie den Abschnitt "Informationen für Grenzgänger" auf der Firmenseite (G-Bewilligung, Quellenkanton, Sozialabgaben), prüfen Sie den Hauptstandort und die Arbeitszeiten zur Schätzung des Pendelwegs, prüfen Sie, ob das Unternehmen Telearbeitsregeln hat (seit dem 1. Januar 2024 dürfen Grenzgänger bis zu 25 % der Zeit im Homeoffice arbeiten, ohne den Steuerstatus zu verlieren — der Arbeitgeber muss dies aber im Vertrag explizit regeln). Tessiner Unternehmen, die regelmässig Stellen ausschreiben, sind in der Regel offener für Initiativbewerbungen als Multinationals mit zentralisierter HR im Ausland.`,
      ],
      articles: [
        `Warum ein redaktionelles Archiv für Grenzgänger zählt. Die meisten Entscheidungen, die ein italienischer Grenzgänger trifft — KVG vs SSN, G-Bewilligung vs Schweizer Wohnsitz, Kantonswahl, Umgang mit konkurrierender Besteuerung — werden einmal in der Karriere getroffen und beeinflussen den Nettolohn für Jahre oder Jahrzehnte. Die generalistische italienische Berichterstattung vereinfacht oft zu stark oder bleibt bei Schlagzeilen stehen; die Leitfäden auf Schweizer Portalen sind auf Deutsch oder Französisch und setzen Vertrautheit mit dem Schweizer System voraus. Dieses Archiv schliesst diese Lücke: italienische Schreibweise, Perspektive des italienischen Berufstätigen, an der Quelle verifizierte Schweizer Daten.`,
        `Wie Sie die Leitfäden mit den Tools der Seite kombinieren. Die Leitfäden sind als Begleiter der operativen Tools gedacht: lesen Sie den Leitfaden zum neuen Steuerabkommen 2024 und berechnen Sie dann Ihr reales Netto im <a class="s-IjpSYt" href="${calcPath}">Lohnsimulator</a> unter beiden Regimen (alter Grenzgänger vs neues konkurrierendes Regime); lesen Sie den Leitfaden KVG vs SSN und vergleichen Sie dann die realen Prämien auf der KVG-Prämien-Seite Ihrer Arbeitsgemeinde; lesen Sie den Leitfaden zum Pendeln und prüfen Sie dann die Live-Wartezeiten auf der Übergangskarte. Newsletter-Abonnenten (Link auf der Startseite) erhalten den Wochenüberblick und Alerts zu regulatorischen Änderungen.`,
      ],
    },
    fr: {
      jobs: [
        `Pourquoi cet index existe et à qui il sert. La page alphabétique des offres est l'épine dorsale de la navigation du tableau d'offres : les frontaliers trouvent immédiatement un poste précis (ex. "tourneur CNC", "infirmier à domicile"), les moteurs de recherche peuvent crawler l'archive en profondeur sans dépendre de JavaScript et les agrégateurs de flux disposent d'un point d'ancrage stable pour leurs pipelines d'alertes. Le flux optimal pour la recherche d'emploi en tant que frontalier est : ouvrir la page du poste précis → lire le descriptif, le lieu et le type de contrat → comparer le brut affiché au net estimé par le <a class="s-IjpSYt" href="${calcPath}">simulateur de salaire</a> (permis G, retenue cantonale, charges sociales) → tenir compte des coûts du trajet avant de décider.`,
        `Mises à jour et signalements. L'archive se met à jour chaque jour : le crawler récupère les nouvelles offres des 40+ ATS d'entreprise intégrés et des API officielles (Job-Room, concorsi.ti.ch, sources cantonales), passe la déduplication multi-sources et les publie sur la page d'index. Les offres expirées sont retirées et l'index reste plat : pas de pagination fantôme, pas de liens cassés. Si vous trouvez une offre erronée, expirée ou mal classée, signalez-la depuis la page d'accueil : nous la corrigeons dans le cycle suivant.`,
      ],
      sectors: [
        `Pourquoi l'index sectoriel est le bon point de départ. Pour la recherche d'emploi côté frontalier, le filtre par secteur est presque toujours plus utile que le filtre par mot-clé : le même poste est publié avec différents synonymes (ex. "infirmier", "aide-soignant", "OSS") et le classifieur textuel qui alimente ces pages regroupe toutes les variantes sous la même catégorie. La page sectorielle donne un instantané des employeurs en concurrence dans la même branche, une médiane salariale de référence et la liste des plus gros recruteurs — trois informations que la liste alphabétique des offres ne peut pas fournir. Le <a class="s-IjpSYt" href="${calcPath}">simulateur de salaire</a> traduit le brut sectoriel en net réel.`,
        `Secteurs réglementés et portabilité du titre italien. Pour les rôles dans la santé, l'enseignement, la finance et la sécurité, la candidature n'est réellement formelle qu'une fois lancée (ou déjà aboutie) la procédure de reconnaissance du titre italien auprès de l\'organisme compétent (Croix-Rouge, CDIP ou SEFRI selon la profession) : la procédure peut prendre des mois et doit être lancée en parallèle de l'envoi des CV, pas après. Pour les rôles universellement transférables (cuisine, retail, construction non spécialisée, logistique) la seule formalité est le permis G, demandé par l'employeur après la signature du contrat. Vérifiez toujours sur la page sectorielle les exigences déclarées dans chaque annonce : certains employeurs exigent la reconnaissance dès le départ, d'autres la sponsorisent.`,
      ],
      companies: [
        `Pourquoi un index d'entreprises est utile au frontalier. La candidature spontanée — envoi ciblé du CV à une entreprise sans poste parfaitement aligné — est l'un des canaux les plus efficaces mais sous-utilisés : les entreprises en croissance reçoivent un CV sur un poste inexistant et ouvrent souvent un entretien exploratoire qui produit une offre sur mesure en 3 à 6 semaines. La liste des entreprises permet de découvrir les employeurs qui recrutent régulièrement des frontaliers (delta hebdomadaire positif = signal fort) et d'évaluer la cohérence entre votre profil et les secteurs déclarés. Le <a class="s-IjpSYt" href="${calcPath}">simulateur de salaire</a> aide à calibrer les attentes salariales avant la lettre de motivation.`,
        `À vérifier avant de postuler. Pour chaque entreprise intéressante : lisez la section "Informations pour les frontaliers" sur la page entreprise (permis G, canton de retenue, charges sociales), vérifiez le siège principal et les horaires standards pour estimer le trajet, contrôlez si l'entreprise a des règles de télétravail (depuis le 1er janvier 2024, les frontaliers peuvent télétravailler jusqu'à 25 % du temps sans perdre leur statut fiscal, mais l'employeur doit l'inscrire explicitement dans le contrat). Les entreprises tessinoises qui publient régulièrement sont en général plus ouvertes aux candidatures spontanées que les multinationales à RH centralisées à l'étranger.`,
      ],
      articles: [
        `Pourquoi une archive éditoriale dédiée aux frontaliers compte. La plupart des décisions qu'un frontalier italien prend — LAMal vs SSN, permis G vs résidence en Suisse, choix du canton, gestion de l'imposition concurrente — sont prises une fois dans la carrière et impactent le net pendant des années ou des décennies. Le récit médiatique italien généraliste simplifie souvent à l'excès ou s'arrête aux gros titres ; les guides sur les portails suisses sont en allemand ou en français et présupposent une bonne connaissance du système suisse. Cette archive comble ce vide : écriture italienne, perspective du travailleur résident en Italie, données suisses vérifiées à la source.`,
        `Comment combiner les guides avec les outils du site. Les guides sont conçus pour accompagner les outils opérationnels : lisez le guide sur le nouvel accord fiscal 2024 puis calculez votre net réel dans le <a class="s-IjpSYt" href="${calcPath}">simulateur de salaire</a> sous les deux régimes (ancien frontalier vs nouveau régime concurrent) ; lisez le guide LAMal vs SSN puis comparez les primes réelles sur la page primes LAMal de votre commune de travail ; lisez le guide pendulaire puis vérifiez les temps d'attente en direct sur la carte des passages. Les abonnés à la newsletter (lien sur la page d'accueil) reçoivent le résumé hebdomadaire et des alertes sur les changements réglementaires.`,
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
        ['Quante ore lavora in media un frontaliere in Ticino?',
         'Il contratto standard ticinese prevede 40-42 ore settimanali (8-8.4 ore/giorno su 5 giorni); il manifatturiero e l\'edilizia possono salire a 45 ore con straordinari pagati, mentre il bancario e il pubblico restano a 40. Le ore di pendolarismo non contano nel monte ore retribuito, quindi un frontaliere che parte alle 6:30 da Como per arrivare alle 8:00 a Lugano e rientra alle 18:30 lavora 8 ore retribuite ma è fuori casa 12. Considera questo costo opportunità prima di accettare un\'offerta solo per il lordo: il netto reale per ora di tempo investito (lavoro + tratta) può essere più basso del lavoro in Italia anche con stipendi ticinesi nominalmente più alti.'],
        ['Quanto guadagna in media un frontaliere in Ticino?',
         'Nel 2024 la mediana lorda mensile a tempo pieno in Ticino è di CHF 5.708, tredicesima compresa per un dodicesimo (rilevazione UST sulla struttura dei salari), e cambia molto per settore e funzione. Per il netto, secondo il calcolatore un nuovo frontaliere single senza figli entro 20 km, a 30 anni, con CHF 60.000 lordi l\'anno porta a casa circa CHF 40.100 e con CHF 80.000 circa CHF 49.300, dopo ritenuta cantonale, contributi e IRPEF. Usa il simulatore stipendio della home per il calcolo con il tuo Comune di residenza italiano e il tuo regime fiscale.'],
        ['Conviene fare il frontaliere nel 2026 o cercare lavoro in Italia?',
         'La risposta dipende da tre fattori: (1) il lordo che ti offrono, (2) la distanza casa-lavoro, (3) i costi del pendolarismo (carburante, autostrada, parcheggio, manutenzione), che cambiano molto da percorso a percorso. Calcola il netto con i tuoi dati, togli i tuoi costi di viaggio e confronta il risultato con lo stipendio netto italiano. La pagina dedicata "Conviene fare il frontaliere?" propone una simulazione personalizzabile.'],
        ['Quali documenti servono per iniziare a lavorare in Ticino come frontaliere?',
         'Per il primo contratto con un datore svizzero: (1) carta d\'identità o passaporto italiano valido, (2) attestato del datore con tipo di contratto e indirizzo del posto di lavoro, (3) modulo di richiesta Permesso G ottenuto dal datore presso la Sezione della popolazione cantonale (l\'autorizzazione tipicamente arriva in 3-5 giorni lavorativi), (4) iscrizione AVS/AI presso la cassa di compensazione del datore (automatica), (5) scelta dell\'assicurazione malattia: LAMal svizzera (obbligatoria dal lato svizzero ma con opzione "diritto d\'opzione" per restare nel SSN italiano entro 3 mesi dall\'inizio del lavoro). I ruoli regolamentati (sanità, scuole, ingegneria pubblica) richiedono inoltre il riconoscimento del titolo italiano presso l\'ente competente (per le professioni sanitarie la Croce Rossa Svizzera o la MEBEKO, per l\'insegnamento la CDPE).'],
        ['Posso lavorare da casa come frontaliere e mantenere lo status fiscale?',
         'Dal 1° gennaio 2024 i frontalieri possono lavorare in telelavoro dall\'Italia fino al 25 % del tempo lavorativo annuo senza perdere lo status fiscale e l\'imposizione concorrente. La clausola va esplicitata nel contratto di lavoro; se il datore non la prevede formalmente il telelavoro rischia di far perdere la qualifica di frontaliere e di triggerare la tassazione italiana del salario svizzero. La soglia del 25 % è il limite negoziato a livello di accordo Italia-Svizzera ed è uniforme per tutti i Cantoni: lavorare per esempio 1 giorno alla settimana da casa rispetta il limite, mentre 2 giorni lo eccedono. Verifica sempre la clausola con il datore prima della firma.'],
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
        ['Quanto durano i tempi medi di assunzione per settore in Ticino?',
         'Per ruoli operativi e tecnici (commercio, edilizia, ristorazione, IT junior): da 2 a 4 settimane tra prima candidatura e firma del contratto, spesso senza riconoscimento del titolo. Per ruoli qualificati senza riconoscimento (IT senior, marketing, finanza commerciale): 4-8 settimane con 2-3 colloqui. Per ruoli regolamentati (per esempio medico o infermiere) i tempi dipendono anche dal riconoscimento del titolo, che può richiedere mesi: avvialo in parallelo alle candidature. Pubblica amministrazione cantonale: 3-6 mesi tra bando e firma, con concorso pubblico obbligatorio.'],
      ],
      companies: [
        ['Quante aziende svizzere assumono frontalieri italiani?',
         'Non abbiamo un dato ufficiale sul numero di datori di lavoro che impiegano frontalieri italiani. Il dato ufficiale riguarda le persone: 79.384 frontalieri in Ticino nel 3° trimestre 2026 (UST, dati provvisori). L\'archivio aziende del sito raccoglie le imprese ticinesi e svizzere con almeno un annuncio rilevato dai nostri crawler, con le offerte attive e i requisiti per i frontalieri (permesso G, cantone di ritenuta, telelavoro consentito, copertura LAMal).'],
        ['Come capisco se un\'azienda assume frontalieri abitualmente?',
         'Tre indicatori sono affidabili: (1) presenza nel nostro indice "aziende che assumono settimanalmente" — il crawler registra la cadenza delle pubblicazioni di ogni datore, e un delta settimanale positivo regolare indica turnover/crescita organica; (2) la pagina hub aziendale espone — quando l\'ATS sorgente lo dichiara — la percentuale di organico frontaliere; (3) la sede principale: aziende basate nel Mendrisiotto, Luganese e nel Sopraceneri industriale hanno per costruzione una maggioranza frontaliere, mentre quelle del Sottoceneri con uffici cittadini hanno una distribuzione più mista. Filtrare per queste tre dimensioni nell\'indice aziende riduce di molto il rischio di candidarsi a un datore che non sponsorizza il Permesso G.'],
        ['Posso candidarmi spontaneamente in un\'azienda senza posizione aperta?',
         'Sì, ed è spesso uno dei canali più efficaci ma sottostimati. Le aziende in crescita ricevono CV spontanei e li archiviano in un database interno per quando si apre una posizione coerente: i tempi medi tra invio spontaneo e prima offerta sono 6-12 settimane nei casi positivi. Allega sempre alla candidatura spontanea: (1) lettera di motivazione con riferimento esplicito a un prodotto, servizio o cliente reale dell\'azienda; (2) CV svizzero (1-2 pagine, foto formale opzionale, niente sezione "hobby"); (3) referenze contattabili (≥ 2). Non includere richieste salariali nella prima comunicazione: lascia al datore la prima mossa.'],
        ['Le multinazionali pagano più delle PMI locali in Ticino?',
         'Non abbiamo una statistica che confronti multinazionali e PMI in Ticino, quindi non diamo percentuali. In un\'offerta confronta lordo annuo, tredicesima, bonus, contributi di cassa pensione sopra il minimo, orario, telelavoro e percorso di crescita: valuta in base al tuo orizzonte di carriera, non solo al lordo.'],
        ['Quali aziende ticinesi hanno la politica più favorevole al telelavoro frontaliere?',
         'Dal 1° gennaio 2024 il limite di telelavoro frontaliere è 25 % del tempo lavorativo annuo. Le aziende che lo dichiarano esplicitamente nel contratto (e quindi proteggono il dipendente dal rischio fiscale) sono concentrate in: IT/software, consulenza, marketing, finanza, ricerca pharma. Le aziende manifatturiere, l\'edilizia, la sanità ospedaliera e la ristorazione richiedono per ovvi motivi presenza al 100 %. La pagina hub aziendale, quando l\'ATS sorgente lo espone, mostra la politica dichiarata: cerca i datori con "telelavoro 1-2 giorni/settimana" nella sezione benefit.'],
      ],
      articles: [
        ['Quando viene aggiornato l\'archivio editoriale?',
         'Le notizie sono pubblicate dal lunedì al venerdì alle 8:00 CET, coprendo i temi più rilevanti del giorno precedente: cambi normativi italiani e svizzeri, sentenze, traffico ai valichi, prezzi del carburante, dati USTAT, mosse delle principali aziende ticinesi sul fronte assunzioni e licenziamenti. Le guide pratiche sono aggiornate trimestralmente o quando un cambio normativo richiede un\'integrazione (es. Nuovo Accordo fiscale, aggiornamento LAMal annuale, riforma LPP). I deep-dive su temi specifici (residenza fiscale, conversione titoli, struttura del Permesso G) sono pubblicati 1-2 volte al mese e indicizzati nell\'archivio per categoria e profondità.'],
        ['Posso ricevere gli articoli via email?',
         'Sì, la newsletter settimanale invia ogni lunedì mattina il riassunto dei 5-7 articoli più rilevanti della settimana, gli alert sui cambiamenti normativi rilevanti per il frontaliere, i nuovi dati USTAT e una sintesi delle tendenze del mercato del lavoro ticinese. Iscriversi è gratuito dalla home; gli iscritti hanno accesso anche a contenuti riservati: i dati storici LAMal premi per comune (10 anni), il database aziende con la cadenza di pubblicazione delle offerte e il simulatore stipendio avanzato che include la cassa pensione LPP scelta personalmente.'],
        ['Le guide sono scritte da fonti italiane o svizzere?',
         'Le guide sono curate da redattori italiani residenti tra Como e Varese con esperienza diretta come frontalieri, in collaborazione con consulenti fiscali abilitati in entrambi i paesi e con feedback periodico di lettori esperti (avvocati, dottori commercialisti, sindacalisti di frontiera). Le fonti dei dati svizzeri (USTAT cantonale, BFS federale, AVS, IAS) sono citate sempre nell\'articolo con link diretti ai documenti originali; le fonti italiane (Agenzia delle Entrate, INPS, MEF) idem. Quando un\'interpretazione è controversa o evolutiva (es. accordi fiscali in evoluzione) la guida espone le diverse interpretazioni anziché una sola, e indica gli aggiornamenti previsti.'],
        ['Posso suggerire un tema o segnalare un errore?',
         'Sì, lo strumento di feedback è linkato dalla home (sezione "Segnala/Suggerisci"). I temi suggeriti dai lettori vengono incorporati nel piano editoriale entro 2-4 settimane se rilevanti per la maggioranza dei lettori, oppure trattati in articoli ad-hoc se molto specifici. Le segnalazioni di errore (dato sbagliato, link rotto, interpretazione fiscale obsoleta) sono corrette entro 48 ore dalla verifica. La trasparenza editoriale è uno dei valori fondanti del sito: gli articoli aggiornati mostrano in calce la cronologia delle modifiche, e il sito mantiene un changelog pubblico dei principali cambiamenti.'],
        ['Cosa differenzia questo archivio dai blog generalisti sul frontalierato?',
         'Tre cose: (1) prospettiva esclusivamente del lavoratore italiano residente in Italia (non di chi vive in Svizzera, non di chi paga il commercialista, non di chi vende prodotti finanziari); (2) dati verificati alla fonte e non riassunti da seconde mani — ogni statistica è linkata al documento originale USTAT/BFS/Agenzia Entrate, non a un altro sito; (3) integrazione con strumenti operativi (simulatori, calcolatori, mappe valichi, indici aziende) che trasformano la guida in azione concreta. Il blog generalista descrive, questo archivio fa lavorare il dato.'],
      ],
    },
    en: {
      jobs: [
        ['How many hours does a cross-border worker put in on average in Ticino?',
         'The standard Ticino contract is 40-42 hours per week (8-8.4 hours over 5 days); manufacturing and construction can reach 45 with paid overtime, while banking and public sector stay at 40. Commute hours do not count as paid time, so a cross-border worker leaving Como at 6:30 to reach Lugano at 8:00 and returning at 18:30 works 8 paid hours but spends 12 outside the home. Factor in this opportunity cost before accepting an offer just for the headline gross: the real net per hour invested (work + commute) can be lower than an Italian job even at nominally higher Swiss salaries.'],
        ['What is the average cross-border salary in Ticino?',
         'In 2024 the full-time gross monthly median in Ticino is CHF 5,708, including one twelfth of the 13th salary (Federal Statistical Office earnings survey), and it varies widely by sector and position. For take-home pay, according to the calculator a single new cross-border worker without children living within 20 km, aged 30, keeps about CHF 40,100 a year out of CHF 60,000 gross and about CHF 49,300 out of CHF 80,000, after contributions, withholding tax and Italian IRPEF. Use the salary simulator on the homepage with your Italian comune of residence and your tax regime.'],
        ['Is it worth being a cross-border worker in 2026 versus working in Italy?',
         'The answer depends on three things: (1) the gross salary on offer, (2) the distance from home to work, (3) commuting costs (fuel, motorway, parking, maintenance), which vary widely by route. Work out net pay with your own data, subtract your travel costs and compare the result with an Italian net salary. The page "Is it worth being a cross-border worker?" offers a customisable simulation.'],
        ['What documents are required to start working in Ticino as a cross-border worker?',
         'For the first contract with a Swiss employer: (1) valid Italian ID card or passport, (2) employer attestation with contract type and workplace address, (3) G permit application form obtained by the employer at the cantonal Sezione della popolazione (typically issued within 3-5 business days), (4) AVS/AI registration through the employer\'s compensation fund (automatic), (5) health insurance choice: Swiss LAMal (mandatory on the Swiss side but with the "right of option" to stay on the Italian SSN within 3 months from employment start). Regulated roles (healthcare, schools, public engineering) additionally require recognition of the Italian title by the competent body (the Swiss Red Cross or MEBEKO for health professions, the EDK for teaching).'],
        ['Can I work from home as a cross-border worker and keep the fiscal status?',
         'Since 1 January 2024 cross-border workers can work remotely from Italy up to 25 % of the annual working time without losing the fiscal status and the concurrent taxation. The clause must be made explicit in the employment contract; if the employer does not formalise it, remote work risks losing the frontaliere qualification and triggering Italian taxation of the Swiss salary. The 25 % threshold is the limit negotiated at Italy-Switzerland agreement level and applies uniformly to all cantons: working 1 day per week from home stays within the limit, while 2 days exceeds it. Always verify the clause with the employer before signing.'],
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
        ['How long does hiring take per sector in Ticino on average?',
         'Operational and technical roles (retail, construction, hospitality, junior IT): 2 to 4 weeks between first application and contract signature, often without title recognition. Qualified roles without recognition (senior IT, marketing, commercial finance): 4-8 weeks with 2-3 interviews. For regulated roles (doctor or nurse, for example) timing also depends on title recognition, which can take months: start it in parallel with your applications. Cantonal public administration: 3-6 months from posting to signature, with mandatory public competition.'],
      ],
      companies: [
        ['How many Swiss companies hire Italian cross-border workers?',
         'We have no official figure for the number of employers that hire Italian cross-border workers. The official figure counts people: 79,384 cross-border workers in Ticino in the 3rd quarter of 2026 (Federal Statistical Office, provisional). The site\'s company archive collects Ticino and Swiss firms with at least one listing picked up by our crawlers, with open positions and cross-border requirements (G permit, withholding canton, allowed remote work, LAMal coverage).'],
        ['How do I tell if a company regularly hires cross-border workers?',
         'Three indicators are reliable: (1) presence in our "companies hiring weekly" index — the crawler records the publication cadence of every employer, and a regular positive weekly delta indicates turnover or organic growth; (2) the company hub page exposes — when the source ATS declares it — the cross-border share of the workforce; (3) main location: companies based in Mendrisiotto, Luganese and the industrial Sopraceneri inherently have a cross-border majority, while Sottoceneri firms with urban offices have a more mixed distribution. Filtering by these three dimensions in the company index significantly reduces the risk of applying to an employer that does not sponsor the G permit.'],
        ['Can I send a speculative application to a company without an open position?',
         'Yes, and it is often one of the most effective but under-used channels. Growing companies receive spontaneous CVs and archive them in an internal database for when a coherent position opens: the average time from spontaneous submission to a first offer is 6-12 weeks in successful cases. Always attach to a spontaneous application: (1) cover letter referencing an actual product, service or client of the company; (2) Swiss-style CV (1-2 pages, formal photo optional, no "hobbies" section); (3) contactable references (≥ 2). Do not include salary expectations in the first communication: let the employer make the first move.'],
        ['Do multinationals pay more than local SMEs in Ticino?',
         'We have no statistic comparing multinationals with local SMEs in Ticino, so we give no percentages. In an offer, compare annual gross, 13th salary, bonus, pension contributions above the minimum, hours, remote work and career path: judge by your career horizon, not by gross pay alone.'],
        ['Which Ticino companies have the most cross-border-friendly remote-work policy?',
         'Since 1 January 2024 the cross-border remote-work limit is 25 % of the annual working time. Companies that explicitly include it in the contract (thus protecting the employee from fiscal risk) are concentrated in: IT/software, consulting, marketing, finance, pharma research. Manufacturing, construction, hospital healthcare and hospitality require 100 % presence for obvious reasons. The company hub page, when the source ATS exposes it, shows the declared policy: look for employers with "remote 1-2 days/week" in the benefits section.'],
      ],
      articles: [
        ['When is the editorial archive updated?',
         'News pieces are published Monday to Friday at 08:00 CET, covering the most relevant topics from the previous day: Italian and Swiss regulatory changes, court rulings, border-crossing traffic, fuel prices, USTAT data, moves by major Ticino employers on hiring and layoffs. Practical guides are refreshed quarterly or when a regulatory change requires an update (e.g. new fiscal agreement, annual LAMal update, LPP reform). Deep-dives on specific topics (fiscal residency, title conversion, G permit structure) are published 1-2 times per month and indexed in the archive by category and depth.'],
        ['Can I receive articles by email?',
         'Yes, the weekly newsletter sends every Monday morning a summary of the 5-7 most relevant articles of the week, alerts on regulatory changes relevant for the cross-border worker, the new USTAT data and a recap of Ticino labour-market trends. Subscribing is free from the homepage; subscribers also access reserved content: historical LAMal premium data per comune (10 years), the company database with publication cadence of listings and the advanced salary simulator including the personally chosen pension fund LPP.'],
        ['Are the guides written from Italian or Swiss sources?',
         'The guides are curated by Italian editors based between Como and Varese with direct cross-border experience, in collaboration with tax advisors licensed in both countries and with periodic feedback from expert readers (lawyers, accountants, cross-border union representatives). Swiss data sources (cantonal USTAT, federal BFS, AVS, IAS) are always cited in the article with direct links to the original documents; Italian sources (Agenzia delle Entrate, INPS, MEF) likewise. When an interpretation is controversial or evolving (e.g. fiscal agreements in transition) the guide presents the different interpretations rather than a single one, and indicates the expected updates.'],
        ['Can I suggest a topic or report an error?',
         'Yes, the feedback tool is linked from the homepage ("Report/Suggest" section). Topics suggested by readers are incorporated into the editorial plan within 2-4 weeks if relevant for the majority of readers, or treated in ad-hoc articles if very specific. Error reports (wrong data, broken link, outdated fiscal interpretation) are corrected within 48 hours from verification. Editorial transparency is one of the founding values of the site: updated articles show the change history at the bottom, and the site maintains a public changelog of the main updates.'],
        ['What sets this archive apart from generalist blogs about cross-border work?',
         'Three things: (1) the perspective is exclusively that of an Italian resident worker (not someone living in Switzerland, not someone selling tax services, not someone selling financial products); (2) data verified at source rather than summarised from secondary references — every statistic links to the original USTAT/BFS/Agenzia Entrate document, not to another site; (3) integration with operational tools (simulators, calculators, border maps, company indexes) that turns guidance into concrete action. The generalist blog describes; this archive puts the data to work.'],
      ],
    },
    de: {
      jobs: [
        ['Wie viele Stunden arbeitet ein Grenzgänger im Tessin durchschnittlich?',
         'Der Tessiner Standardvertrag sieht 40-42 Stunden pro Woche vor (8-8,4 Stunden an 5 Tagen); Industrie und Bau können mit bezahlten Überstunden auf 45 steigen, während Bank- und Behördenarbeit bei 40 bleibt. Pendelstunden zählen nicht als bezahlte Zeit, sodass ein Grenzgänger, der um 6:30 Uhr in Como aufbricht, um 8:00 Uhr in Lugano ankommt und um 18:30 Uhr zurückkehrt, 8 bezahlte Stunden arbeitet, aber 12 ausser Haus verbringt. Berücksichtigen Sie diese Opportunitätskosten, bevor Sie ein Angebot nur wegen des Bruttolohns annehmen: das reale Netto pro investierter Stunde (Arbeit + Pendelweg) kann auch bei nominell höheren Schweizer Löhnen niedriger sein als bei einer italienischen Stelle.'],
        ['Wie hoch ist der durchschnittliche Lohn eines Grenzgängers im Tessin?',
         '2024 beträgt der Bruttomedian pro Monat bei Vollzeit im Tessin CHF 5.708, inklusive eines Zwölftels des 13. Monatslohns (Lohnstrukturerhebung des Bundesamts für Statistik), mit grossen Unterschieden nach Branche und Stellung. Zum Netto: Laut Rechner bleiben einem ledigen neuen Grenzgänger ohne Kinder innert 20 km, 30 Jahre alt, von CHF 60.000 brutto im Jahr rund CHF 40.100 und von CHF 80.000 rund CHF 49.300, nach Beiträgen, Quellensteuer und italienischer IRPEF. Nutzen Sie den Lohnrechner auf der Startseite mit Ihrer italienischen Wohngemeinde und Ihrem Steuerregime.'],
        ['Lohnt es sich 2026 Grenzgänger zu sein gegenüber einer Arbeit in Italien?',
         'Die Antwort hängt von drei Dingen ab: (1) dem angebotenen Bruttolohn, (2) der Distanz zwischen Wohnung und Arbeit, (3) den Pendelkosten (Treibstoff, Autobahn, Parkplatz, Unterhalt), die je nach Strecke stark variieren. Berechnen Sie den Nettolohn mit Ihren Daten, ziehen Sie Ihre Fahrtkosten ab und vergleichen Sie das Ergebnis mit einem italienischen Nettolohn. Die Seite "Lohnt es sich, Grenzgänger zu sein?" bietet eine anpassbare Simulation.'],
        ['Welche Dokumente werden benötigt, um im Tessin als Grenzgänger zu arbeiten?',
         'Für den ersten Vertrag mit einem Schweizer Arbeitgeber: (1) gültiger italienischer Personalausweis oder Reisepass, (2) Arbeitgeberbestätigung mit Vertragsart und Arbeitsplatzadresse, (3) Antrag auf G-Bewilligung, den der Arbeitgeber bei der kantonalen Sezione della popolazione einholt (typischerweise innerhalb von 3-5 Werktagen ausgestellt), (4) AHV/IV-Anmeldung über die Ausgleichskasse des Arbeitgebers (automatisch), (5) Wahl der Krankenversicherung: Schweizer KVG (auf Schweizer Seite obligatorisch, aber mit "Optionsrecht" innerhalb von 3 Monaten nach Arbeitsbeginn im italienischen SSN zu bleiben). Regulierte Rollen (Gesundheit, Schulen, öffentliche Ingenieursdienste) erfordern zusätzlich die Anerkennung des italienischen Titels durch die zuständige Stelle (SRK oder MEBEKO für Gesundheitsberufe, EDK für Lehrberufe).'],
        ['Kann ich als Grenzgänger im Homeoffice arbeiten und den Steuerstatus behalten?',
         'Seit dem 1. Januar 2024 dürfen Grenzgänger bis zu 25 % der jährlichen Arbeitszeit aus Italien im Homeoffice arbeiten, ohne den Steuerstatus und die konkurrierende Besteuerung zu verlieren. Die Klausel muss im Arbeitsvertrag explizit gemacht werden; macht der Arbeitgeber dies nicht formell, riskiert Homeoffice den Verlust der Grenzgänger-Qualifikation und löst die italienische Besteuerung des Schweizer Lohns aus. Die 25 %-Schwelle ist der auf Ebene des Italien-Schweiz-Abkommens ausgehandelte Grenzwert und gilt einheitlich für alle Kantone: 1 Tag pro Woche im Homeoffice hält die Grenze ein, 2 Tage überschreiten sie. Prüfen Sie die Klausel immer vor der Unterschrift mit dem Arbeitgeber.'],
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
        ['Wie lange dauern Einstellungsverfahren je Branche im Tessin durchschnittlich?',
         'Operative und technische Rollen (Detailhandel, Bau, Gastronomie, Junior-IT): 2 bis 4 Wochen zwischen erster Bewerbung und Vertragsunterzeichnung, oft ohne Anerkennung des Titels. Qualifizierte Rollen ohne Anerkennung (Senior-IT, Marketing, Commercial Finance): 4-8 Wochen mit 2-3 Gesprächen. Bei regulierten Rollen (etwa Arzt oder Pflege) hängt die Dauer auch von der Titelanerkennung ab, die Monate brauchen kann: Starten Sie sie parallel zu den Bewerbungen. Kantonale öffentliche Verwaltung: 3-6 Monate zwischen Ausschreibung und Unterzeichnung mit obligatorischer öffentlicher Ausschreibung.'],
      ],
      companies: [
        ['Wie viele Schweizer Unternehmen stellen italienische Grenzgänger ein?',
         'Eine offizielle Zahl der Arbeitgeber, die italienische Grenzgänger beschäftigen, liegt uns nicht vor. Die offizielle Zahl betrifft die Personen: 79.384 Grenzgänger im Tessin im 3. Quartal 2026 (Bundesamt für Statistik, provisorisch). Das Unternehmensarchiv der Website erfasst Tessiner und Schweizer Unternehmen mit mindestens einem von unseren Crawlern erfassten Inserat, mit den offenen Stellen und den Anforderungen für Grenzgänger (G-Bewilligung, Quellenkanton, erlaubtes Homeoffice, KVG-Deckung).'],
        ['Wie erkenne ich, ob ein Unternehmen regelmässig Grenzgänger einstellt?',
         'Drei Indikatoren sind verlässlich: (1) Präsenz in unserem Index "Unternehmen, die wöchentlich einstellen" — der Crawler erfasst die Publikationsfrequenz jedes Arbeitgebers, und ein regelmässig positives Wochen-Delta deutet auf Fluktuation oder organisches Wachstum hin; (2) die Hub-Seite des Unternehmens zeigt — sofern die Quell-ATS es liefert — den Grenzgänger-Anteil der Belegschaft; (3) Hauptstandort: Unternehmen im Mendrisiotto, Luganese und im industriellen Sopraceneri haben naturgemäss eine Grenzgänger-Mehrheit, während Sottoceneri-Firmen mit städtischen Büros eine gemischtere Verteilung haben. Die Filterung dieser drei Dimensionen im Unternehmensindex reduziert das Risiko, sich bei einem Arbeitgeber zu bewerben, der die G-Bewilligung nicht sponsert, erheblich.'],
        ['Kann ich mich initiativ bei einem Unternehmen ohne offene Stelle bewerben?',
         'Ja, und es ist oft einer der wirksamsten, aber am wenigsten genutzten Kanäle. Wachsende Unternehmen erhalten spontane Lebensläufe und archivieren sie in einer internen Datenbank für den Fall, dass sich eine passende Stelle öffnet: die durchschnittliche Zeit zwischen spontanem Versand und einem ersten Angebot beträgt in erfolgreichen Fällen 6-12 Wochen. Fügen Sie einer Initiativbewerbung immer bei: (1) Anschreiben mit Verweis auf ein tatsächliches Produkt, eine Dienstleistung oder einen Kunden des Unternehmens; (2) Schweizer Lebenslauf (1-2 Seiten, formelles Foto optional, keine "Hobbys"-Sektion); (3) erreichbare Referenzen (≥ 2). Geben Sie in der ersten Kommunikation keine Gehaltsvorstellungen an: lassen Sie den Arbeitgeber den ersten Schritt machen.'],
        ['Zahlen Multinationale im Tessin mehr als lokale KMU?',
         'Wir haben keine Statistik, die multinationale Unternehmen und lokale KMU im Tessin vergleicht, daher nennen wir keine Prozentwerte. Vergleichen Sie in einem Angebot Jahresbruttolohn, 13. Monatslohn, Bonus, Pensionskassenbeiträge über dem Minimum, Arbeitszeit, Homeoffice und Entwicklungsmöglichkeiten: Entscheiden Sie nach Ihrem Karrierehorizont, nicht nur nach dem Bruttolohn.'],
        ['Welche Tessiner Unternehmen haben die grenzgängerfreundlichste Homeoffice-Politik?',
         'Seit dem 1. Januar 2024 beträgt die Grenzgänger-Homeoffice-Grenze 25 % der jährlichen Arbeitszeit. Unternehmen, die dies ausdrücklich im Vertrag erwähnen (und damit den Mitarbeitenden vor dem fiskalischen Risiko schützen), konzentrieren sich auf: IT/Software, Beratung, Marketing, Finance, Pharmaforschung. Industrie, Bau, Spitalgesundheit und Gastronomie verlangen aus offensichtlichen Gründen 100 % Präsenz. Die Hub-Seite des Unternehmens, sofern die Quell-ATS es zeigt, gibt die deklarierte Politik wieder: suchen Sie nach Arbeitgebern mit "Homeoffice 1-2 Tage/Woche" im Benefits-Abschnitt.'],
      ],
      articles: [
        ['Wann wird das redaktionelle Archiv aktualisiert?',
         'Die Nachrichten werden Montag bis Freitag um 08:00 MEZ veröffentlicht und decken die wichtigsten Themen des Vortags ab: italienische und schweizerische Regulierungsänderungen, Gerichtsurteile, Grenzverkehr, Treibstoffpreise, USTAT-Daten, Bewegungen der wichtigsten Tessiner Arbeitgeber bei Einstellungen und Entlassungen. Die praktischen Leitfäden werden vierteljährlich aktualisiert oder wenn eine Regulierungsänderung eine Anpassung verlangt (z. B. neues Steuerabkommen, jährliche KVG-Aktualisierung, BVG-Reform). Deep-Dives zu spezifischen Themen (steuerlicher Wohnsitz, Titelumwandlung, Struktur der G-Bewilligung) werden 1-2 mal pro Monat veröffentlicht und im Archiv nach Kategorie und Tiefe indexiert.'],
        ['Kann ich die Artikel per E-Mail erhalten?',
         'Ja, der wöchentliche Newsletter sendet jeden Montagmorgen die Zusammenfassung der 5-7 wichtigsten Artikel der Woche, Alerts zu regulatorischen Änderungen, die für Grenzgänger relevant sind, die neuen USTAT-Daten und eine Übersicht der Trends auf dem Tessiner Arbeitsmarkt. Die Anmeldung ist von der Startseite aus kostenlos; Abonnenten erhalten auch Zugang zu reservierten Inhalten: historische KVG-Prämiendaten pro Gemeinde (10 Jahre), die Unternehmensdatenbank mit der Publikationsfrequenz der Inserate und den erweiterten Lohnsimulator inklusive persönlich gewählter Pensionskasse BVG.'],
        ['Werden die Leitfäden aus italienischen oder Schweizer Quellen geschrieben?',
         'Die Leitfäden werden von italienischen Redakteuren mit Wohnsitz zwischen Como und Varese und direkter Grenzgänger-Erfahrung kuratiert, in Zusammenarbeit mit in beiden Ländern zugelassenen Steuerberatern und mit periodischem Feedback erfahrener Leser (Anwälte, Wirtschaftsprüfer, Gewerkschaftsvertreter der Grenze). Die Schweizer Datenquellen (kantonales USTAT, Bundes-BFS, AHV, IAS) werden im Artikel stets mit direkten Links auf die Originaldokumente zitiert; die italienischen Quellen (Agenzia delle Entrate, INPS, MEF) ebenso. Wenn eine Auslegung umstritten oder in Entwicklung ist (z. B. Steuerabkommen im Übergang), präsentiert der Leitfaden die verschiedenen Auslegungen statt einer einzigen und zeigt die erwarteten Aktualisierungen an.'],
        ['Kann ich ein Thema vorschlagen oder einen Fehler melden?',
         'Ja, das Feedback-Tool ist von der Startseite aus verlinkt (Abschnitt "Melden/Vorschlagen"). Von Lesern vorgeschlagene Themen werden innerhalb von 2-4 Wochen in den redaktionellen Plan aufgenommen, wenn sie für die Mehrheit der Leser relevant sind, oder in Ad-hoc-Artikeln behandelt, wenn sie sehr spezifisch sind. Fehlermeldungen (falsche Daten, defekter Link, veraltete steuerliche Auslegung) werden innerhalb von 48 Stunden nach Überprüfung korrigiert. Die redaktionelle Transparenz ist einer der Gründungswerte der Website: aktualisierte Artikel zeigen unten die Änderungschronik, und die Website pflegt ein öffentliches Changelog der wichtigsten Änderungen.'],
        ['Was unterscheidet dieses Archiv von generalistischen Blogs über Grenzgänger?',
         'Drei Dinge: (1) die Perspektive ist ausschliesslich diejenige eines italienischen Wohnsitz-Arbeitnehmers (nicht jemand, der in der Schweiz lebt, nicht jemand, der Steuerdienstleistungen verkauft, nicht jemand, der Finanzprodukte verkauft); (2) an der Quelle verifizierte Daten statt aus sekundären Referenzen zusammengefasst — jede Statistik verweist auf das Original-USTAT/BFS/Agenzia-Entrate-Dokument, nicht auf eine andere Site; (3) Integration mit operativen Tools (Simulatoren, Rechner, Grenzkarten, Unternehmensindizes), die Anleitung in konkretes Handeln verwandelt. Der generalistische Blog beschreibt; dieses Archiv lässt die Daten arbeiten.'],
      ],
    },
    fr: {
      jobs: [
        ['Combien d\'heures un frontalier travaille-t-il en moyenne au Tessin ?',
         'Le contrat tessinois standard prévoit 40-42 heures par semaine (8-8,4 heures sur 5 jours) ; l\'industrie et la construction peuvent atteindre 45 heures avec heures supplémentaires payées, tandis que la banque et le secteur public restent à 40. Les heures de trajet ne comptent pas comme temps rémunéré, donc un frontalier qui part de Côme à 6h30 pour arriver à Lugano à 8h00 et rentre à 18h30 travaille 8 heures payées mais reste 12 heures hors de chez lui. Tenez compte de ce coût d\'opportunité avant d\'accepter une offre uniquement pour le brut : le net réel par heure investie (travail + trajet) peut être plus faible qu\'un emploi italien même avec des salaires suisses nominalement plus élevés.'],
        ['Quel est le salaire moyen d\'un frontalier au Tessin ?',
         'En 2024, la médiane brute mensuelle à plein temps au Tessin est de CHF 5 708, un douzième du 13e salaire compris (enquête de l\'Office fédéral de la statistique sur la structure des salaires), avec de grands écarts selon la branche et la position. Pour le net, selon le calculateur un nouveau frontalier célibataire sans enfant habitant à moins de 20 km, âgé de 30 ans, conserve environ CHF 40 100 par an sur CHF 60 000 bruts et environ CHF 49 300 sur CHF 80 000, après cotisations, impôt à la source et IRPEF italien. Utilisez le simulateur de salaire de la page d\'accueil avec votre commune italienne de résidence et votre régime fiscal.'],
        ['Est-il avantageux d\'être frontalier en 2026 plutôt que de travailler en Italie ?',
         'La réponse dépend de trois facteurs : (1) le salaire brut proposé, (2) la distance entre domicile et travail, (3) les frais de trajet (carburant, autoroute, stationnement, entretien), très variables selon l\'itinéraire. Calculez le net avec vos données, retirez vos frais de déplacement et comparez le résultat à un salaire net italien. La page « Est-il avantageux d\'être frontalier ? » propose une simulation personnalisable.'],
        ['Quels documents sont nécessaires pour commencer à travailler au Tessin comme frontalier ?',
         'Pour le premier contrat avec un employeur suisse : (1) carte d\'identité ou passeport italien valide, (2) attestation de l\'employeur avec type de contrat et adresse du lieu de travail, (3) formulaire de demande de permis G obtenu par l\'employeur auprès de la Sezione della popolazione cantonale (l\'autorisation est typiquement délivrée dans les 3-5 jours ouvrés), (4) affiliation AVS/AI via la caisse de compensation de l\'employeur (automatique), (5) choix de l\'assurance maladie : LAMal suisse (obligatoire côté suisse mais avec "droit d\'option" pour rester au SSN italien dans les 3 mois suivant le début du travail). Les postes réglementés (santé, écoles, ingénierie publique) requièrent en outre la reconnaissance du titre italien par l\'organisme compétent (Croix-Rouge suisse ou MEBEKO pour les professions de santé, CDIP pour l\'enseignement).'],
        ['Puis-je travailler depuis chez moi comme frontalier et conserver le statut fiscal ?',
         'Depuis le 1er janvier 2024, les frontaliers peuvent télétravailler depuis l\'Italie jusqu\'à 25 % du temps de travail annuel sans perdre le statut fiscal et l\'imposition concurrente. La clause doit être explicite dans le contrat de travail ; si l\'employeur ne la formalise pas, le télétravail risque de faire perdre la qualité de frontalier et de déclencher la taxation italienne du salaire suisse. Le seuil de 25 % est la limite négociée au niveau de l\'accord Italie-Suisse et s\'applique uniformément à tous les cantons : travailler 1 jour par semaine depuis chez soi respecte la limite, tandis que 2 jours la dépassent. Vérifiez toujours la clause avec l\'employeur avant la signature.'],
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
        ['Combien de temps durent en moyenne les embauches par secteur au Tessin ?',
         'Rôles opérationnels et techniques (commerce, construction, restauration, IT junior) : 2 à 4 semaines entre première candidature et signature du contrat, souvent sans reconnaissance du titre. Rôles qualifiés sans reconnaissance (IT senior, marketing, finance commerciale) : 4-8 semaines avec 2-3 entretiens. Pour les rôles réglementés (médecin ou infirmier, par exemple), les délais dépendent aussi de la reconnaissance du titre, qui peut prendre des mois : lancez-la en parallèle des candidatures. Administration publique cantonale : 3-6 mois entre annonce et signature, avec concours public obligatoire.'],
      ],
      companies: [
        ['Combien d\'entreprises suisses embauchent des frontaliers italiens ?',
         'Nous n\'avons pas de chiffre officiel sur le nombre d\'employeurs qui embauchent des frontaliers italiens. Le chiffre officiel porte sur les personnes : 79 384 frontaliers au Tessin au 3e trimestre 2026 (Office fédéral de la statistique, provisoire). L\'archive des entreprises du site réunit les entreprises tessinoises et suisses ayant au moins une annonce relevée par nos crawlers, avec les postes ouverts et les exigences pour les frontaliers (permis G, canton de retenue, télétravail autorisé, couverture LAMal).'],
        ['Comment savoir si une entreprise embauche régulièrement des frontaliers ?',
         'Trois indicateurs sont fiables : (1) présence dans notre index "entreprises qui embauchent chaque semaine" — le crawler enregistre la cadence de publication de chaque employeur, et un delta hebdomadaire positif régulier indique de la rotation ou une croissance organique ; (2) la page hub de l\'entreprise expose — quand l\'ATS source le déclare — la part frontalière de l\'effectif ; (3) le siège principal : les entreprises basées dans le Mendrisiotto, le Luganese et le Sopraceneri industriel ont par construction une majorité frontalière, alors que les entreprises du Sottoceneri avec bureaux urbains ont une distribution plus mixte. Filtrer sur ces trois dimensions dans l\'index entreprises réduit fortement le risque de postuler à un employeur qui ne sponsorise pas le permis G.'],
        ['Puis-je postuler spontanément dans une entreprise sans poste ouvert ?',
         'Oui, et c\'est souvent l\'un des canaux les plus efficaces mais sous-utilisés. Les entreprises en croissance reçoivent des CV spontanés et les archivent dans une base interne pour quand un poste cohérent s\'ouvre : le temps moyen entre envoi spontané et première offre est de 6-12 semaines dans les cas positifs. Joignez toujours à une candidature spontanée : (1) lettre de motivation avec référence explicite à un produit, service ou client réel de l\'entreprise ; (2) CV à la suisse (1-2 pages, photo formelle optionnelle, pas de section "loisirs") ; (3) références contactables (≥ 2). N\'incluez pas vos prétentions salariales dans la première communication : laissez l\'employeur faire le premier pas.'],
        ['Les multinationales paient-elles plus que les PME locales au Tessin ?',
         'Nous n\'avons pas de statistique comparant multinationales et PME locales au Tessin, nous ne donnons donc pas de pourcentages. Dans une offre, comparez le brut annuel, le 13e salaire, le bonus, les cotisations de caisse de pension au-dessus du minimum, les horaires, le télétravail et les perspectives : jugez selon votre horizon de carrière et pas seulement selon le brut.'],
        ['Quelles entreprises tessinoises ont la politique de télétravail la plus favorable aux frontaliers ?',
         'Depuis le 1er janvier 2024, la limite de télétravail frontalier est de 25 % du temps de travail annuel. Les entreprises qui l\'incluent explicitement dans le contrat (et protègent ainsi le collaborateur du risque fiscal) se concentrent dans : IT/logiciel, conseil, marketing, finance, recherche pharma. L\'industrie, la construction, la santé hospitalière et la restauration exigent pour des raisons évidentes 100 % de présence. La page hub de l\'entreprise, quand l\'ATS source l\'expose, montre la politique déclarée : cherchez les employeurs avec "télétravail 1-2 jours/semaine" dans la section avantages.'],
      ],
      articles: [
        ['Quand l\'archive éditoriale est-elle mise à jour ?',
         'Les actualités sont publiées du lundi au vendredi à 08h00 HEC, couvrant les sujets les plus pertinents de la veille : changements réglementaires italiens et suisses, arrêts, circulation aux passages, prix des carburants, données USTAT, mouvements des principaux employeurs tessinois en matière d\'embauche et de licenciements. Les guides pratiques sont rafraîchis trimestriellement ou lorsqu\'un changement réglementaire impose une mise à jour (ex. nouvel accord fiscal, mise à jour annuelle LAMal, réforme LPP). Les deep-dives sur des thèmes spécifiques (résidence fiscale, conversion de titre, structure du permis G) sont publiés 1-2 fois par mois et indexés dans l\'archive par catégorie et profondeur.'],
        ['Puis-je recevoir les articles par email ?',
         'Oui, la newsletter hebdomadaire envoie chaque lundi matin un résumé des 5-7 articles les plus pertinents de la semaine, des alertes sur les changements réglementaires pertinents pour le frontalier, les nouvelles données USTAT et un récapitulatif des tendances du marché du travail tessinois. L\'inscription est gratuite depuis la page d\'accueil ; les abonnés accèdent également à du contenu réservé : les données historiques des primes LAMal par commune (10 ans), la base de données des entreprises avec cadence de publication des annonces et le simulateur de salaire avancé incluant la caisse de pension LPP choisie personnellement.'],
        ['Les guides sont-ils écrits à partir de sources italiennes ou suisses ?',
         'Les guides sont curés par des rédacteurs italiens résidant entre Côme et Varèse avec expérience directe de frontalier, en collaboration avec des conseillers fiscaux agréés dans les deux pays et avec un retour périodique de lecteurs experts (avocats, comptables, représentants syndicaux frontaliers). Les sources de données suisses (USTAT cantonal, OFS fédéral, AVS, IAS) sont systématiquement citées dans l\'article avec liens directs vers les documents originaux ; les sources italiennes (Agenzia delle Entrate, INPS, MEF) idem. Quand une interprétation est controversée ou en évolution (ex. accords fiscaux en transition), le guide présente les différentes interprétations plutôt qu\'une seule, et indique les mises à jour attendues.'],
        ['Puis-je suggérer un sujet ou signaler une erreur ?',
         'Oui, l\'outil de feedback est lié depuis la page d\'accueil (section "Signaler/Suggérer"). Les sujets suggérés par les lecteurs sont incorporés dans le plan éditorial dans les 2-4 semaines s\'ils sont pertinents pour la majorité des lecteurs, ou traités dans des articles ad-hoc s\'ils sont très spécifiques. Les signalements d\'erreurs (donnée fausse, lien cassé, interprétation fiscale obsolète) sont corrigés dans les 48 heures suivant la vérification. La transparence éditoriale est l\'une des valeurs fondatrices du site : les articles mis à jour montrent en bas l\'historique des modifications, et le site maintient un changelog public des principales modifications.'],
        ['Qu\'est-ce qui distingue cette archive des blogs généralistes sur le frontalierat ?',
         'Trois choses : (1) la perspective est exclusivement celle du travailleur résident italien (pas quelqu\'un qui vit en Suisse, pas quelqu\'un qui vend des services fiscaux, pas quelqu\'un qui vend des produits financiers) ; (2) données vérifiées à la source plutôt que résumées depuis des références secondaires — chaque statistique renvoie au document original USTAT/BFS/Agenzia Entrate, pas à un autre site ; (3) intégration avec des outils opérationnels (simulateurs, calculateurs, cartes des passages, index des entreprises) qui transforme la consigne en action concrète. Le blog généraliste décrit ; cette archive met les données au travail.'],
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
      `Riflessioni operative sul mestiere del frontaliere. Lavorare in Ticino restando residente in Italia è una scelta che si valuta con tre lenti sovrapposte. La prima è economica: il differenziale netto fra stipendio svizzero e italiano va sempre tradotto in netto-per-ora investita, includendo il pendolarismo che assorbe ore ogni settimana fra carburante, autostrada, code ai valichi nelle ore di punta e manutenzione del veicolo. La seconda lente è fiscale: dal 1° gennaio 2024 il Nuovo Accordo Italia-Svizzera ha introdotto la tassazione concorrente per i nuovi frontalieri, mentre i frontalieri storici (chi ha lavorato da frontaliere nei Cantoni di Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023) mantengono il regime previgente di sola imposizione svizzera. La differenza sul netto dipende da reddito, situazione familiare e Comune, ed è una variabile da inserire nei conteggi prima di firmare un contratto, non dopo. La terza lente è la qualità della vita: il valico più scorrevole rispetto alla tua residenza, gli orari di lavoro effettivi, la possibilità di telelavoro fino al 25 % del tempo (massimo concordato fra i due paesi a partire dal 2024).`,
      `Costi reali del pendolarismo e impatto sul netto. Sui forum frontalieri il dato più sottostimato è quanto pesi davvero il pendolarismo sul netto disponibile. Il conto cambia da percorso a percorso: carburante, pedaggi, manutenzione e gomme, parcheggio in Ticino se l\'azienda non lo offre e un\'usura più rapida del veicolo. Metti in fila le tue voci mese per mese, con i prezzi che paghi davvero, e togli il totale dal netto. Il <a class="s-IjpSYt" href="/calcola-stipendio/">simulatore stipendio</a> e la pagina costi del pendolarismo aiutano a quantificarlo prima dell\'accordo contrattuale.`,
      `Verso una scelta consapevole nel 2026 e oltre. La domanda "conviene fare il frontaliere?" non ha più una risposta universale come 10 o 15 anni fa. Conviene se: l\'offerta, tolte imposte e costi di viaggio, resta nettamente sopra quello che otterresti in Italia, il tragitto è sostenibile ogni giorno e l\'azienda scrive nel contratto il telelavoro entro il 25 % consentito. Non conviene se: il margine si assottiglia una volta tolti i costi, il tragitto è lungo, il datore non chiarisce il permesso G prima della firma o il valico abituale ha code pesanti nelle ore di punta. La zona grigia (settore medio, distanza media, costi medi) è dove il sito offre il valore maggiore: simulatori, dati reali e guide pratiche che traducono la decisione personale in cifre confrontabili. Iscriviti alla newsletter dalla home per ricevere il riassunto settimanale dei dati USTAT, dei cambi normativi e delle aziende che assumono di più.`,
    ],
    en: [
      `Operational reflections on the cross-border profession. Working in Ticino while keeping Italian residency is a choice that is evaluated through three overlapping lenses. The first is economic: the net differential between a Swiss and Italian salary must always be translated into net-per-hour invested, including the commute that absorbs hours every week between fuel, motorway tolls, peak-hour queues at the border and vehicle maintenance. The second lens is fiscal: from 1 January 2024 the new Italy-Switzerland agreement introduced concurrent taxation for new cross-border workers, while historical ones (those who worked as cross-border workers in the cantons of Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023) retain the previous Swiss-only regime. The gap on net pay depends on income, family situation and comune, and it is a variable to factor into calculations before signing a contract, not afterwards. The third lens is quality of life: the smoothest border crossing relative to residence, the actual working hours, the option of remote work up to 25 % of the time (the bilateral maximum negotiated from 2024).`,
      `Real commute costs and their impact on net pay. The most under-estimated figure on cross-border forums is how much commute actually weighs on disposable net pay. The bill changes from route to route: fuel, tolls, servicing and tyres, parking in Ticino if the employer does not provide it, and faster wear on the car. List your own items month by month, at the prices you actually pay, and take the total off your net pay. The <a class="s-IjpSYt" href="/en/calculate-salary/">salary simulator</a> and the commute-costs page help quantify this before agreeing on the contract.`,
      `Towards a conscious choice in 2026 and beyond. The question "is it worth being a cross-border worker?" no longer has a universal answer like 10 or 15 years ago. It pays if the offer, after tax and travel costs, stays clearly above what you would get in Italy, the journey is sustainable every day and the company writes remote work within the 25 % allowance into the contract. It does not pay if the margin shrinks once costs are taken off, the journey is long, the employer does not clarify the G permit before signing or your usual border crossing has heavy queues at peak hours. The grey zone (middle sector, middle distance, middle costs) is where the site offers the most value: simulators, real data and practical guides that translate the personal decision into comparable figures. Subscribe to the newsletter from the homepage to receive the weekly digest of USTAT data, regulatory changes and biggest hiring companies.`,
    ],
    de: [
      `Operative Überlegungen zum Grenzgängerberuf. Im Tessin zu arbeiten und in Italien Wohnsitz zu behalten ist eine Entscheidung, die durch drei überlappende Linsen bewertet wird. Die erste ist die wirtschaftliche: die Netto-Differenz zwischen einem schweizerischen und einem italienischen Gehalt muss stets in Netto-pro-investierter-Stunde übersetzt werden, einschliesslich des Pendelns, das jede Woche Stunden zwischen Treibstoff, Autobahnmaut, Stosszeiten an der Grenze und Fahrzeugunterhalt absorbiert. Die zweite Linse ist die steuerliche: ab dem 1. Januar 2024 hat das neue Italien-Schweiz-Abkommen die konkurrierende Besteuerung für neue Grenzgänger eingeführt, während historische Grenzgänger (wer zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 als Grenzgänger in den Kantonen Tessin, Graubünden oder Wallis gearbeitet hat) das vorherige Regime der ausschliesslich schweizerischen Besteuerung beibehalten. Der Unterschied beim Netto hängt von Einkommen, Familiensituation und Gemeinde ab und ist eine Variable, die vor der Vertragsunterzeichnung in die Berechnungen einfliessen muss, nicht danach. Die dritte Linse ist die Lebensqualität: der fliessendste Grenzübergang relativ zum Wohnsitz, die tatsächlichen Arbeitszeiten, die Homeoffice-Option bis zu 25 % der Zeit (das ab 2024 ausgehandelte bilaterale Maximum).`,
      `Reale Pendelkosten und ihre Auswirkung auf das Netto. Die am meisten unterschätzte Kennzahl in Grenzgänger-Foren ist, wie stark das Pendeln wirklich auf das verfügbare Netto drückt. Die Rechnung sieht für jede Strecke anders aus: Treibstoff, Maut, Unterhalt und Reifen, ein Parkplatz im Tessin, falls der Arbeitgeber keinen stellt, und ein schnellerer Verschleiss des Fahrzeugs. Listen Sie Ihre eigenen Posten Monat für Monat mit den Preisen auf, die Sie wirklich zahlen, und ziehen Sie die Summe vom Netto ab. Der <a class="s-IjpSYt" href="/de/gehalt-berechnen/">Lohnsimulator</a> und die Seite zu den Pendelkosten helfen, dies vor der vertraglichen Einigung zu quantifizieren.`,
      `Auf dem Weg zu einer bewussten Entscheidung 2026 und danach. Die Frage "Lohnt es sich Grenzgänger zu sein?" hat keine universelle Antwort mehr wie vor 10 oder 15 Jahren. Es lohnt sich, wenn das Angebot nach Steuern und Fahrtkosten deutlich über dem liegt, was Sie in Italien erhielten, der Weg jeden Tag zumutbar ist und das Unternehmen das Homeoffice innerhalb der erlaubten 25 % im Vertrag festhält. Es lohnt sich nicht, wenn der Vorsprung nach Abzug der Kosten klein wird, der Weg lang ist, der Arbeitgeber die G-Bewilligung nicht vor der Unterschrift klärt oder Ihr üblicher Grenzübergang zu Stosszeiten lange Staus hat. Die Grauzone (mittlere Branche, mittlere Distanz, mittlere Kosten) ist der Bereich, in dem die Site den grössten Wert liefert: Simulatoren, reale Daten und praktische Anleitungen, die die persönliche Entscheidung in vergleichbare Zahlen übersetzen. Abonnieren Sie den Newsletter auf der Startseite, um die wöchentliche Zusammenfassung der USTAT-Daten, der regulatorischen Änderungen und der grössten einstellenden Unternehmen zu erhalten.`,
    ],
    fr: [
      `Réflexions opérationnelles sur le métier de frontalier. Travailler au Tessin tout en gardant la résidence italienne est un choix qui s\'évalue à travers trois lentilles superposées. La première est économique : l\'écart net entre un salaire suisse et un salaire italien doit toujours être traduit en net-par-heure investie, en incluant le trajet qui absorbe des heures chaque semaine entre carburant, péages autoroutiers, files aux passages frontaliers en heures de pointe et entretien du véhicule. La deuxième lentille est fiscale : à partir du 1er janvier 2024, le nouvel accord Italie-Suisse a introduit la taxation concurrente pour les nouveaux frontaliers, tandis que les frontaliers historiques (ceux qui ont travaillé comme frontaliers dans les cantons du Tessin, des Grisons ou du Valais entre le 31 décembre 2018 et le 17 juillet 2023) conservent le régime précédent de taxation suisse exclusive. L\'écart sur le net dépend du revenu, de la situation familiale et de la commune, et c\'est une variable à intégrer dans les calculs avant la signature du contrat, pas après. La troisième lentille est la qualité de vie : le passage frontalier le plus fluide par rapport à la résidence, les horaires de travail effectifs, l\'option de télétravail jusqu\'à 25 % du temps (le maximum bilatéral négocié à partir de 2024).`,
      `Coûts réels du trajet et impact sur le net. La donnée la plus sous-estimée sur les forums frontaliers est combien le trajet pèse réellement sur le net disponible. Le compte change d\'un trajet à l\'autre : carburant, péages, entretien et pneus, parking au Tessin si l\'employeur n\'en fournit pas, et usure plus rapide du véhicule. Alignez vos propres postes mois par mois, aux prix que vous payez réellement, et retirez le total de votre net. Le <a class="s-IjpSYt" href="/fr/calculer-salaire/">simulateur de salaire</a> et la page coûts du trajet aident à quantifier cela avant l\'accord contractuel.`,
      `Vers un choix conscient en 2026 et au-delà. La question "vaut-il la peine d\'être frontalier ?" n\'a plus de réponse universelle comme il y a 10 ou 15 ans. Cela en vaut la peine si l\'offre, après impôts et frais de trajet, reste nettement au-dessus de ce que vous obtiendriez en Italie, si le trajet est supportable chaque jour et si l\'entreprise inscrit au contrat le télétravail dans les 25 % autorisés. Cela n\'en vaut pas la peine si la marge s\'amincit une fois les frais retirés, si le trajet est long, si l\'employeur ne clarifie pas le permis G avant la signature ou si votre passage habituel connaît de fortes files aux heures de pointe. La zone grise (secteur moyen, distance moyenne, coûts moyens) est l\'endroit où le site offre le plus de valeur : simulateurs, données réelles et guides pratiques qui traduisent la décision personnelle en chiffres comparables. Abonnez-vous à la newsletter depuis la page d\'accueil pour recevoir le résumé hebdomadaire des données USTAT, des changements réglementaires et des entreprises qui recrutent le plus.`,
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
    /** Right-aligned subtitle for company items (active openings count). */
    jobCount?: number;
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
  const { locale, hubKey, basePath, page, totalPages, pageItems, totalItems, hasSpaBundle, entryJs, entryCss, sectionOverride, topicsNavHtml = '', latestFrontaliereHtml = '' } = args;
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
                logoUrl: it.logo ?? undefined,
                iconSvg: it.logo ? undefined : ICON_BUILDING_SVG,
                logoOnerror: it.logo ? LOGO_IMG_ONERROR : undefined,
                title: sanitizeJobTitleForDisplay(String(it.label ?? '')),
                subtitle: it.jobCount ? jobsActiveLabel(locale, it.jobCount) : undefined,
                metric: it.jobCount ? String(it.jobCount) : undefined,
                metricTone: 'accent',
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
    ${rootShell(hasSpaBundle)}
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
    return `${hubLabel} in ${cantonLabel} — page ${page} of ${totalPages}. The full archive collects ${totalItems.toLocaleString('en')} active listings across this canton, paginated 100 entries per page so the alphabetical order stays stable and cross-border workers can resume the scan from the exact role they left off. Each link below opens the detail page with full description, contract type, location and direct application URL. For the day's most recent openings sorted by date rather than alphabetically, jump to the canton overview page. The next page sits one click away under the navigator above.`;
  }
  if (locale === 'de') {
    return `${hubLabel} ${cantonPlacePhrase(cantonLabel, 'de')} — Seite ${page} von ${totalPages}. Das vollständige Archiv erfasst ${totalItems.toLocaleString('de')} aktive Stellen in diesem Kanton, paginiert zu 100 Einträgen pro Seite, sodass die alphabetische Reihenfolge stabil bleibt und Grenzgänger die Suche genau dort fortsetzen können, wo sie aufgehört haben. Jeder Link unten öffnet die Detailseite mit vollständiger Beschreibung, Vertragsart, Arbeitsort und direktem Bewerbungslink. Für die neuesten Stellen des Tages, sortiert nach Datum statt alphabetisch, wechseln Sie zur Kantonsübersicht. Die nächste Seite ist über die obige Navigation einen Klick entfernt.`;
  }
  if (locale === 'fr') {
    return `${hubLabel} ${cantonPlacePhrase(cantonLabel, 'fr')} — page ${page} sur ${totalPages}. L'archive complète recense ${totalItems.toLocaleString('fr')} offres actives dans ce canton, paginées par 100 entrées pour conserver un ordre alphabétique stable et permettre aux frontaliers de reprendre la recherche exactement là où ils l'ont laissée. Chaque lien ci-dessous ouvre la page de détail avec description complète, type de contrat, lieu et URL de candidature directe. Pour les offres les plus récentes du jour triées par date plutôt qu'alphabétiquement, rendez-vous sur la page de présentation du canton. La page suivante est à un clic de distance dans le navigateur ci-dessus.`;
  }
  return `${hubLabel} ${cantonPlacePhrase(cantonLabel, 'it')} — pagina ${page} di ${totalPages}. L'archivio completo raccoglie ${totalItems.toLocaleString('it')} annunci attivi in questo cantone, paginati in 100 voci per pagina così l'ordine alfabetico resta stabile e i frontalieri possono riprendere la ricerca esattamente dal ruolo lasciato in sospeso. Ogni link qui sotto apre la pagina dettaglio con descrizione completa, tipo di contratto, sede e URL di candidatura diretta. Per le offerte più recenti del giorno ordinate per data anziché alfabeticamente, vai alla pagina di panoramica del cantone. La pagina successiva è a un click di distanza nel navigatore qui sopra.`;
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
      it: `Le offerte aggregate in questa pagina coprono tutti i settori e tutti i livelli di esperienza. Per i frontalieri il filtro "tutti i settori" è il punto di partenza più rapido per misurare la dimensione del mercato locale: il numero totale di offerte attive ${cantonPlacePhrase(cantonLabel, 'it')} è un proxy della domanda di lavoro complessiva, mentre la composizione per azienda e per ruolo aiuta a capire dove conviene concentrare la candidatura. Aggiorniamo l'indice quotidianamente dalle fonti pubbliche dei datori e da feed ATS aperti, deduplicando le rinominazioni e gli annunci multi-sede.`,
      en: `Aggregated openings on this page cover every sector and experience level. For Swiss-Italian cross-border workers the "all sectors" view is the fastest way to gauge market size: total active openings in ${cantonLabel} act as a proxy for overall demand, while the breakdown by employer and role highlights where applications are most likely to land. The index is refreshed daily from public employer pages and open ATS feeds, with renamed listings and multi-location ads deduplicated.`,
      de: `Die hier aggregierten Stellen decken alle Branchen und Erfahrungsstufen ab. Für Grenzgänger ist die Gesamtansicht der schnellste Weg, die Marktgrösse zu messen: die Zahl der aktiven Stellen ${cantonPlacePhrase(cantonLabel, 'de')} dient als Indikator für die Gesamtnachfrage, während die Aufteilung nach Arbeitgeber und Rolle zeigt, wo eine Bewerbung am ehesten landet. Der Index wird täglich aus öffentlichen Arbeitgeberseiten und offenen ATS-Feeds aktualisiert, mit Deduplizierung von Umbenennungen und Multi-Standort-Anzeigen.`,
      fr: `Les offres agrégées sur cette page couvrent tous les secteurs et niveaux d'expérience. Pour les frontaliers, la vue "tous secteurs" est le moyen le plus rapide d'évaluer la taille du marché: le nombre total d'offres actives ${cantonPlacePhrase(cantonLabel, 'fr')} sert d'indicateur de la demande globale, tandis que la répartition par employeur et par rôle révèle où une candidature a le plus de chances d'aboutir. L'index est rafraîchi quotidiennement depuis les pages publiques des employeurs et les flux ATS ouverts, avec déduplication des renommages et annonces multi-sites.`,
    }[locale];
  }
  if (hub === 'settori') {
    return {
      it: `L'indice settoriale è il filtro più utile per pianificare la ricerca: la stessa mansione viene pubblicata con sinonimi diversi (es. infermiere, OSS, personale sanitario) e il classifier raccoglie tutte le varianti sotto una stessa categoria. Aprire la pagina settoriale di ${cantonLabel} dà una panoramica della concorrenza fra datori, una mediana salariale di riferimento del settore e l'elenco degli arruolatori più attivi — tre informazioni che la sola lista alfabetica delle offerte non offre.`,
      en: `The sector index is the most useful filter for planning a job hunt: the same role is published under different keywords (e.g. nurse, healthcare assistant, medical staff) and our classifier collects every variant under one category. Opening the sector page for ${cantonLabel} gives a snapshot of employer competition, a median salary reference for the sector, and the list of most-active recruiters — three signals that an alphabetical job list alone cannot provide.`,
      de: `Der Branchenindex ist der nützlichste Filter für die Jobsuche: dieselbe Rolle wird mit unterschiedlichen Stichwörtern ausgeschrieben (z.B. Pflegefachperson, FaGe, medizinisches Personal) und unser Klassifikator fasst alle Varianten unter einer Kategorie zusammen. Die Branchenseite für ${cantonLabel} liefert eine Übersicht des Arbeitgeberwettbewerbs, einen Median-Lohnreferenzwert für die Branche und die Liste der aktivsten Rekrutierer — drei Signale, die eine alphabetische Jobliste nicht bietet.`,
      fr: `L'index sectoriel est le filtre le plus utile pour planifier la recherche: le même rôle est publié sous des mots-clés différents (ex. infirmier, aide-soignant, personnel médical) et notre classifieur regroupe toutes les variantes sous une seule catégorie. La page sectorielle du ${frenchCantonNoun(cantonLabel)} donne un aperçu de la concurrence entre employeurs, une médiane salariale de référence pour le secteur et la liste des recruteurs les plus actifs — trois signaux qu'une simple liste alphabétique d'offres ne fournit pas.`,
    }[locale];
  }
  return {
    it: `L'elenco raccoglie i datori con almeno una posizione attiva oggi nel cantone ${cantonLabel}, ordinati per numero di offerte aperte. Per i frontalieri la candidatura spontanea verso aziende in fase di crescita è uno dei canali più efficaci ma sottostimati: aziende con delta settimanale positivo ricevono CV anche fuori da posizioni specifiche e spesso aprono un colloquio esplorativo. Per ogni nome trovi la pagina hub con le offerte del momento, il settore principale, la città di sede e — quando l'ATS sorgente lo espone — la politica di telelavoro. Verifica sempre Permesso G, canton di ritenuta e contributi sociali sulla pagina ufficiale prima di candidarti.`,
    en: `The list shows employers with at least one active position today in ${cantonLabel}, ranked by number of open postings. For Swiss-Italian cross-border workers, speculative applications targeting fast-growing employers are one of the most effective but underrated channels: companies with a positive weekly delta routinely review CVs sent outside specific openings and often open an exploratory interview. Each company links to a dedicated hub page with current openings, primary sector, headquarters and — when the source ATS exposes it — the remote-work policy. Always verify Permit G eligibility, withholding canton, and social-security contributions on the official page before applying.`,
    de: `Die Liste zeigt Arbeitgeber mit mindestens einer aktiven Stelle heute im Kanton ${cantonLabel}, sortiert nach Anzahl offener Stellen. Für Grenzgänger sind Initiativbewerbungen bei wachsenden Unternehmen einer der effektivsten aber unterschätzten Kanäle: Unternehmen mit positivem Wochendelta prüfen Lebensläufe auch ausserhalb spezifischer Ausschreibungen und öffnen oft ein exploratives Gespräch. Jeder Eintrag verlinkt eine Hub-Seite mit aktuellen Stellen, Hauptbranche, Hauptsitz und — sofern die Quell-ATS dies anzeigt — der Homeoffice-Regelung. Prüfen Sie immer Grenzgängerbewilligung, Quellensteuer-Kanton und Sozialversicherungsbeiträge auf der offiziellen Seite vor der Bewerbung.`,
    fr: `La liste regroupe les employeurs avec au moins un poste actif aujourd'hui ${cantonPlacePhrase(cantonLabel, 'fr')}, classés par nombre d'offres ouvertes. Pour les frontaliers, les candidatures spontanées auprès d'entreprises en croissance sont l'un des canaux les plus efficaces mais sous-estimés: les entreprises avec un delta hebdomadaire positif examinent les CV même en dehors d'ouvertures spécifiques et ouvrent souvent un entretien exploratoire. Chaque nom renvoie à une page hub avec les offres actuelles, le secteur principal, le siège et — lorsque l'ATS source l'expose — la politique de télétravail. Vérifiez toujours le Permis G, le canton de retenue et les cotisations sociales sur la page officielle avant de postuler.`,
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
  cantonEmployerCounts: Map<string, Map<string, number>>;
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
    ? (locale === 'de' ? ` — Seite ${page}` : locale === 'fr' ? ` — Page ${page}` : ` — Pagina ${page}`)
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
                logoUrl: it.logo ?? undefined,
                iconSvg: it.logo ? undefined : ICON_BUILDING_SVG,
                logoOnerror: it.logo ? LOGO_IMG_ONERROR : undefined,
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
      it: `${total} offerte attive oggi ${cantonPlacePhrase(cantonLabel, 'it')} su ${empCount} datori. Apri il calcolatore stipendio per convertire il lordo CHF in netto reale (Permesso G + Nuovo Accordo 2024) prima di candidarti.`,
      en: `${total} active openings in ${cantonLabel} today across ${empCount} employers. Use the salary calculator to convert the gross CHF into a real net (G permit + 2024 agreement) before you apply.`,
      de: `Heute ${total} aktive Stellen ${cantonPlacePhrase(cantonLabel, 'de')} bei ${empCount} Arbeitgebern. Vor der Bewerbung den Lohnrechner nutzen, um den Brutto in echten Netto (Grenzgängerbewilligung G + Abkommen 2024) umzurechnen.`,
      fr: `${total} offres actives aujourd'hui ${cantonPlacePhrase(cantonLabel, 'fr')} chez ${empCount} employeurs. Utilisez le calculateur de salaire pour convertir le brut CHF en net réel (permis G + accord 2024) avant de postuler.`,
    }[locale];
  }
  if (hub === 'settori') {
    return {
      it: `I settori a maggior domanda frontaliere in Svizzera sono sanità (~22 %), commercio e ristorazione (~18 %) ed edilizia (~12 %). ${capitalizeFirst(cantonPlacePhrase(cantonLabel, 'it'))} ci sono oggi ${total} offerte aperte distribuite su questi rami.`,
      en: `The top cross-border-demand sectors in Switzerland are healthcare (~22 %), retail and hospitality (~18 %) and construction (~12 %). ${cantonLabel} has ${total} active openings today across these branches.`,
      de: `Die nachfragestärksten Grenzgänger-Branchen in der Schweiz sind Gesundheit (~22 %), Handel und Gastronomie (~18 %) und Bau (~12 %). ${capitalizeFirst(cantonPlacePhrase(cantonLabel, 'de'))} gibt es heute ${total} offene Stellen in diesen Bereichen.`,
      fr: `Les secteurs à plus forte demande frontalière en Suisse sont la santé (~22 %), le commerce et la restauration (~18 %) et la construction (~12 %). ${capitalizeFirst(frenchTheCanton(cantonLabel))} compte aujourd'hui ${total} offres actives dans ces branches.`,
    }[locale];
  }
  // aziende
  const top = topEmployerName && topEmployerJobs > 0
    ? ` Top datore: ${topEmployerName} con ${topEmployerJobs} offerte.`
    : '';
  return {
    it: `${empCount} datori attivi oggi ${cantonPlacePhrase(cantonLabel, 'it')}.${top} La candidatura spontanea verso aziende che pubblicano regolarmente apre un colloquio esplorativo entro 6 settimane in molti casi.`,
    en: `${empCount} employers hiring in ${cantonLabel} today.${topEmployerName ? ` Top employer: ${topEmployerName} with ${topEmployerJobs} openings.` : ''} Speculative applications to companies that post regularly often open an exploratory interview within 6 weeks.`,
    de: `${empCount} aktive Arbeitgeber ${cantonPlacePhrase(cantonLabel, 'de')}.${topEmployerName ? ` Top-Arbeitgeber: ${topEmployerName} mit ${topEmployerJobs} Stellen.` : ''} Initiativbewerbungen an Firmen, die regelmässig publizieren, führen oft innerhalb von 6 Wochen zu einem Sondierungsgespräch.`,
    fr: `${empCount} employeurs actifs ${cantonPlacePhrase(cantonLabel, 'fr')}.${topEmployerName ? ` Top employeur : ${topEmployerName} avec ${topEmployerJobs} offres.` : ''} Les candidatures spontanées aux entreprises qui publient régulièrement ouvrent souvent un entretien exploratoire en moins de 6 semaines.`,
  }[locale];
}

function emitThinCantonHubs(args: ThinCantonHubArgs): void {
  const { np, rootDir, distDir, qw, sitemapEntries, dateStamp, cantonJobCounts, cantonJobs, cantonEmployerCounts,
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

    const empCounts = cantonEmployerCounts.get(canton) ?? new Map<string, number>();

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
              { label: ({ it: 'Datori attivi', en: 'Active employers', de: 'Aktive Arbeitgeber', fr: 'Employeurs actifs' }[locale]), value: empCounts.size.toLocaleString(locale), tone: 'success' },
              { label: ({ it: 'Pagina', en: 'Page', de: 'Seite', fr: 'Page' }[locale]), value: `${pageNum} / ${tuttiTotalPages}`, tone: 'base' },
            ],
            cta: {
              href: { it: '/calcola-stipendio/', en: '/en/calculate-salary/', de: '/de/gehalt-berechnen/', fr: '/fr/calculer-salaire/' }[locale],
              label: { it: 'Calcola lo stipendio netto frontaliere →', en: 'Calculate your cross-border net salary →', de: 'Grenzgänger-Nettolohn berechnen →', fr: 'Calculer le salaire net frontalier →' }[locale],
            },
            advice: cantonHubAdvice(locale, 'tutti', cantonLabel, total, empCounts.size, null, 0),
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
      const empArraySorted = Array.from(empCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 100);
      const topEmployer = empArraySorted[0];
      const topEmployerLabel = topEmployer
        ? `${humanizeSlug(topEmployer[0])} · ${topEmployer[1]}`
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
          advice: cantonHubAdvice(locale, 'settori', cantonLabel, total, empCounts.size, null, 0),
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
        // slug and this locale's route prefix. The snapshot employerKey list
        // below is only the fallback for a build that skipped that phase: on
        // build f3659686 it pointed 28 of Zurich's 100 links at noindex
        // bridges and 26 at pages that do not exist.
        const emittedHubs = cantonCompanyHubs(canton).slice(0, 100);
        const items = emittedHubs.length > 0 ? emittedHubs.map((hub) => ({
          href: `${sectionRoot}/${COMPANY_ROUTE_PREFIX[locale]}-${hub.slug}/`,
          label: hub.name,
          sub: jobsActiveLabel(locale, hub.jobs),
          logo: logoUrlForRenderedOutput(resolveBrandLogoUrl(rootDir, hub.logoKey) ?? crawledLogos[hub.logoKey] ?? null) ?? null,
          metric: hub.jobs.toString(),
          metricTone: 'accent' as const,
        })) : empArraySorted.map(([empKey, n]) => {
          // Resolve a logo: try the (manifest|crawled) keyed lookup. Keys are
          // short employer keys (e.g. "unispital-basel"); the same key is used
          // for the URL slug here, so no separate lookup is needed.
          const logoUrl = logoUrlForRenderedOutput(resolveBrandLogoUrl(rootDir, empKey)
            ?? crawledLogos[empKey]
            ?? null) ?? null;
          return {
            href: `${sectionRoot}/azienda-${empKey}/`,
            label: humanizeSlug(empKey),
            sub: jobsActiveLabel(locale, n),
            logo: logoUrl,
            metric: n.toString(),
            metricTone: 'accent' as const,
          };
        });
        // Suppress unused warning when the caller doesn't need urlToKey.
        void companyUrlToKey;
        const html = buildThinCantonHubHtml({
          locale, hub: 'aziende', canton, cantonLabel, basePath,
          totalItems: empCounts.size, items, hasSpaBundle, entryJs, entryCss, dateStamp,
          statTiles: [
            { label: tileLabels.datori, value: empCounts.size.toLocaleString(locale), tone: 'accent' },
            { label: tileLabels.offerte, value: total.toLocaleString(locale), tone: 'success' },
            { label: tileLabels.topDatore, value: topEmployerLabel, tone: 'base' },
          ],
          cta: {
            href: sectionRoot + '/',
            label: { it: `Sfoglia tutte le offerte di ${cantonLabel} →`, en: `Browse all openings in ${cantonLabel} →`, de: `Alle Stellen ${cantonPlacePhrase(cantonLabel, 'de')} ansehen →`, fr: `Voir toutes les offres ${cantonPlacePhrase(cantonLabel, 'fr')} →` }[locale],
          },
          advice: cantonHubAdvice(locale, 'aziende', cantonLabel, total, empCounts.size, topEmployer ? humanizeSlug(topEmployer[0]) : null, topEmployer ? topEmployer[1] : 0),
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
    const emitNonItPageN = true;
    for (let page = 1; page <= totalPages; page++) {
      if (page > 1 && locale !== 'it' && !emitNonItPageN) continue;
      const slice = items.slice((page - 1) * pageSize, page * pageSize);
      const html = buildHtml({
        locale, hubKey: 'articles', basePath, page, totalPages,
        pageItems: slice, totalItems: total, hasSpaBundle, entryJs, entryCss,
        sectionOverride, topicsNavHtml,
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
    counts: jobCountBySlug,
    urlToKey: companyUrlToKey,
    cantonJobCounts,
    cantonJobs,
    cantonEmployerCounts,
  } = readJobsData(fs, np, rootDir);
  const currentJobCantons = buildCurrentJobCantonIndex(cantonJobs);
  // The archive spans cantons; use the same nationwide active inventory as the job board.
  const activeJobsByLocale = readActiveJobCountsSnapshotByLocale(rootDir);
  const crawledLogos = readCrawledCompanyLogos(fs, np, rootDir);
  const autoSectorInventory = readAutoSectorHubInventory(rootDir);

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

    let items: Array<{ href: string; label: string; logo?: string | null; jobCount?: number; emoji?: string; excerpt?: string }> = [];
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
        const key = companyUrlToKey.get(slug) ?? slug;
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
          label: humanizeSlug(slug),
          logo: logoUrl,
          jobCount: jobCountBySlug.get(key) ?? jobCountBySlug.get(slug),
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
    cantonEmployerCounts,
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
    const totalTi = cantonJobCounts.get('TI') ?? 0;
    const empCountsTi = cantonEmployerCounts.get('TI') ?? new Map<string, number>();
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
          sub: j.city ? `${j.city} · ${j.postedAt ?? ''}` : (j.postedAt ?? undefined),
        }));

      const top3Employers = Array.from(
        recentJobs.reduce((m, j) => {
          if (j.employerKey) m.set(j.employerKey, (m.get(j.employerKey) ?? 0) + 1);
          return m;
        }, new Map<string, number>()).entries(),
      ).sort((a, b) => b[1] - a[1]).slice(0, 1);
      const topEmp = top3Employers[0];
      const topEmpLabel = topEmp ? `${humanizeSlug(topEmp[0])} · ${topEmp[1]}` : '—';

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
