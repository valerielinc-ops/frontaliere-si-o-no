import { LEGACY_LUGANO_COMPETITION_REDIRECTS } from './shared/legacyLuganoCompetitionRedirects';
/**
 * Generate static redirect pages for high-traffic legacy paths.
 * This prevents avoidable 404s and consolidates crawl signals to canonicals.
 */

import path from 'path';
import fs from 'node:fs';
import type { Plugin } from 'vite';
import { withPhaseInstrument } from './shared/phaseInstrument';
import { isUnverifiedJobArchiveHtml } from './shared/unverifiedJobArchiveHtml';
import { BASE_URL, buildCanonicalBridgePage, SPA_ACTION_REDIRECT_SCRIPT, GTAG_SNIPPET } from './constants';
import { WEBSITE_ID } from '../services/seo/organizationLd';
import {
 resolveSearchConsoleCompatTarget,
 JOB_BOARD_PAGINATION_PATTERN,
 SEARCH_COMBO_SEGMENT_PATTERN,
} from './searchConsoleCompat';
import { readCompatPaths } from '../scripts/lib/compat-paths-store.mjs';
import {
 resolveCantonSection,
 resolveJobCanton,
 isCompanyHubNamespaceSlug,
 AGGREGATE_KEY,
 type CantonLocale,
} from './shared/cantonSection';
import { buildCanonicalJobDetailPath } from './shared/jobDetailPath';
import { articleRouteFromFlatPath, emitArticleFlatBridge } from './shared/articleFlatPath';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { loadArticleRedirects, loadArticleCanonicalOverrides, assertNoCanonicalOverrideRedirectTargets, assertNoCrossSourceChains, assertNoInternalChains, ARTICLE_REDIRECTS_FILE } from './shared/articleRedirects.mjs';
import { loadJobsJson } from './shared/loadJobsJson';
import cantonSlugFile from '../data/canton-url-slugs.json';
import { isUnshippablePath, unshippableSectionPrefixes } from './shared/unshippableSections';
import { LEGACY_TI_STATIC_REDIRECTS, SECTION_LEGACY_TI } from './shared/cantonSection';
import { LEGACY_GERMAN_SECTION_ALIASES } from './shared/legacyGermanSectionAliases';
import { BORDER_WAIT_LEGACY_REDIRECTS } from './shared/borderWaitLegacyRedirects';
import {
 getSafeDistPageTargets,
 isDistPathOverFilesystemLimits,
 isSafeDistPath,
 writeDistPageSafely,
} from './shared/distPathSafety';
import { shouldEmitPath } from './shared/localeEmitFilter';
import { earlyRejectEnabled } from './shared/midPluginFlags';
import { makeStartsWithAnyPrefix } from './shared/prefixMatcher';
import { isApexHttpRedirectPath } from './shared/edgeRedirectMembership';

// These aliases were emitted by older salary landing templates and can still
// exist in an incremental dist. They must be replaced even when an older
// static page already occupies the directory: leaving that file in place
// makes the alias self-canonical and fails the salary landing contract.
const FORCE_CANONICAL_BRIDGE_PATHS = new Set([
 '/calcola-stipendio/confronta-permesso-g-vs-b/',
 '/en/calculate-salary/compare-salaries/',
 '/en/calculate-salary/what-if/',
]);

function addLegacyBridgeHead(html: string, from: string, to: string, extraHead = ''): string {
 const normalizedFrom = from === '/' ? from : `${from.replace(/\/+$/, '')}/`;
 const refresh = isApexHttpRedirectPath(normalizedFrom)
   ? ''
   : ` <meta http-equiv="refresh" content="0; url=${BASE_URL}${to}">\n`;
 return html.replace('</head>', `${refresh}${extraHead}\n </head>`);
}

function pruneRedirectedPageSitemap(sitemapPath: string, redirectedPaths: Set<string>): number {
 if (!fs.existsSync(sitemapPath)) return 0;
 const xml = fs.readFileSync(sitemapPath, 'utf-8');
 let dropped = 0;
 const pruned = xml.replace(/[ \t]*<url>[\s\S]*?<\/url>\n?/g, (block) => {
   const loc = block.match(/<loc>([^<]+)<\/loc>/)?.[1]?.trim();
   if (!loc) return block;
   let pathname = loc;
   try { pathname = new URL(loc).pathname; } catch { /* root-relative loc */ }
   const normalized = `${pathname.replace(/\/+$/, '')}/`;
   if (!redirectedPaths.has(normalized)) return block;
   dropped += 1;
   return '';
 });
 if (pruned !== xml) fs.writeFileSync(sitemapPath, pruned, 'utf-8');
 return dropped;
}

export function legacyRedirectsPlugin(rootDir: string): Plugin {
  return withPhaseInstrument('legacy-redirects', buildLegacyRedirectsPlugin(rootDir));
}

function buildLegacyRedirectsPlugin(rootDir: string): Plugin {
 // The hand-authored redirect map. `data/article-redirects.json` is merged into
 // it at closeBundle time (issue #5352) — a `from` declared here wins, and
 // tests/article-rename-redirects.test.ts fails on any key declared twice.
 const redirects: Record<string, string> = {
 ...LEGACY_LUGANO_COMPETITION_REDIRECTS,
 // Obsolete TI search-combination bridges and the verified Post ATS alias.
 // The shared map is also consumed by the generated Edge table.
 ...LEGACY_TI_STATIC_REDIRECTS,
 '/guida-frontalieri/': '/guida-frontaliere/',
 '/guida-frontalieri/calendario-fiscale/': '/tasse-e-pensione/scadenze-fiscali/',
 '/pianificatore-pensione/': '/tasse-e-pensione/calcola-previdenza/',
 '/simulatore-what-if/': '/calcola-stipendio/cosa-cambia-se/',
 '/calculator/': '/calcola-stipendio/',
 '/stats/': '/statistiche/',
 '/comparatori/': '/compara-servizi/',
 '/comparatori/cambio-valuta/': '/compara-servizi/cambio-franco-euro/',
 // Collassata (#5352, review round 3). Puntava a /statistiche/traffico-dogane/,
 // che la pulizia H.9 piu' sotto ha a sua volta reindirizzato: due hop, con il
 // primo canonical su una pagina noindex. Misurato in produzione prima della
 // fix: /comparatori/traffico-valichi/ → 200 noindex,follow canonical
 // /statistiche/traffico-dogane/ → 200 noindex,follow canonical
 // /traffico-dogane/ is the current indexable data-driven page.
 // Stessa destinazione di /guida-frontaliere/traffico-valichi/ piu' sotto.
 '/comparatori/traffico-valichi/': '/traffico-dogane/',
 '/comparatori/banche/': '/compara-servizi/confronta-banche/',
 '/comparatori/operatori-mobili/': '/compara-servizi/confronta-operatori-mobili/',
 '/comparatori/mappa-comuni/': '/guida-frontaliere/mappa-confine/',
 // Never-valid /comparatori/ sub-paths leaked into internal links (issue #2996):
 // LAMal-vs-CMI is a blog article; LAMal-vs-SSN is the health-insurance comparator.
 '/comparatori/lamal-vs-cmi/': '/articoli-frontaliere/lamal-vs-cmi-frontaliere/',
 '/comparatori/confronta-lamal-ssn/': '/compara-servizi/confronta-casse-malati/',
 // Blog articles with changed slugs (old → new canonical)
 // A.4 — NASpI duplicate consolidation (cannibalization fix).
 // Older slug /naspi-disoccupazione-frontalieri/ redirects to the
 // canonical /naspi-ex-frontalieri-2026/ hub.
 '/articoli-frontaliere/naspi-disoccupazione-frontalieri/': '/articoli-frontaliere/naspi-ex-frontalieri-2026/',
 '/fr/articles-frontalier/naspi-disoccupazione-frontalieri/': '/fr/articles-frontalier/naspi-anciens-frontaliers-2026/',
 '/articoli-frontaliere/elezioni-comunali-ticino-2026/': '/articoli-frontaliere/elezioni-comunali-ticino/',
 '/en/cross-border-articles/ticino-elections-2026/': '/en/cross-border-articles/municipal-elections-ticino/',
 '/de/grenzgaenger-artikel/gemeindewahlen-tessin-2026/': '/de/grenzgaenger-artikel/gemeindewahlen-tessin/',
 '/fr/articles-frontaliers/elections-communales-tessin-2026/': '/fr/articles-frontalier/elections-municipales-tessin/',
 '/articoli-frontaliere/a9-chiusure-notturne-chiasso-como/': '/articoli-frontaliere/chiasso-como-autostrada-a9-chiusure-notturne-cantieri/',
 // Swiss transit fee refresh 2023 → 2026 (GSC striking-distance query "switzerland transit fee 2026")
 '/articoli-frontaliere/tassa-transito-svizzera-2023/': '/articoli-frontaliere/tassa-transito-svizzera-2026/',
 '/en/cross-border-articles/transit-fee-switzerland-2023/': '/en/cross-border-articles/transit-fee-switzerland-2026/',
 '/de/grenzgaenger-artikel/transitgebuehr-schweiz-2023/': '/de/grenzgaenger-artikel/transitgebuehr-schweiz-2026/',
 '/fr/articles-frontalier/frais-de-transit-suisse-2023/': '/fr/articles-frontalier/frais-de-transit-suisse-2026/',
 '/fr/articles-frontalier/frais-de-transit-suisse/': '/fr/articles-frontalier/frais-de-transit-suisse-2026/',
 '/en/cross-border-articles/speed-controls-ticino-2026/': '/en/cross-border-articles/ticino-speed-controls-2026/',
 // Consolidated Q4 2025 frontalieri duplicates → canonical: frontalieri-ticino-dati-q4-2025
 // ex frontalieri-ticino-calo-2025
 '/articoli-frontaliere/frontalieri-ticino-calo-dati-2025/': '/articoli-frontaliere/frontalieri-ticino-dati-calo-fine-2025/',
 '/en/cross-border-articles/cross-border-workers-ticino-decline-2025-data/': '/en/cross-border-articles/cross-border-workers-ticino-data-decline-end-2025/',
 '/de/grenzgaenger-artikel/grenzgaenger-tessin-rueckgang-daten-2025/': '/de/grenzgaenger-artikel/grenzgaenger-tessin-daten-rueckgang-ende-2025/',
 '/fr/articles-frontaliers/frontaliers-tessin-baisse-donnees-2025/': '/fr/articles-frontaliers/frontaliers-tessin-donnees-baisse-fin-2025/',
 // ex frontalieri-ticino-controtendenza-2026
 '/articoli-frontaliere/frontalieri-ticino-dati-calo-q4-2025/': '/articoli-frontaliere/frontalieri-ticino-dati-calo-fine-2025/',
 '/en/cross-border-articles/cross-border-workers-ticino-data-decline-q4-2025/': '/en/cross-border-articles/cross-border-workers-ticino-data-decline-end-2025/',
 '/de/grenzgaenger-artikel/grenzgaenger-tessin-daten-rueckgang-q4-2025/': '/de/grenzgaenger-artikel/grenzgaenger-tessin-daten-rueckgang-ende-2025/',
 '/fr/articles-frontaliers/frontaliers-tessin-donnees-baisse-q4-2025/': '/fr/articles-frontaliers/frontaliers-tessin-donnees-baisse-fin-2025/',
 // ex frontalieri-ticino-calo-q4-2025
 '/articoli-frontaliere/frontalieri-ticino-calo-dati-q4-2025/': '/articoli-frontaliere/frontalieri-ticino-dati-calo-fine-2025/',
 '/en/cross-border-articles/cross-border-workers-ticino-decline-q4-2025-data/': '/en/cross-border-articles/cross-border-workers-ticino-data-decline-end-2025/',
 '/de/grenzgaenger-artikel/grenzgaenger-tessin-rueckgang-q4-2025-daten/': '/de/grenzgaenger-artikel/grenzgaenger-tessin-daten-rueckgang-ende-2025/',
 '/fr/articles-frontaliers/frontaliers-tessin-baisse-donnees-q4-2025/': '/fr/articles-frontaliers/frontaliers-tessin-donnees-baisse-fin-2025/',
 // FR articles-frontalier (without trailing 's') — Google indexed both variants
 '/fr/articles-frontalier/frontaliers-tessin-baisse-donnees-2025/': '/fr/articles-frontalier/frontaliers-tessin-donnees-baisse-fin-2025/',
 '/fr/articles-frontalier/frontaliers-tessin-donnees-baisse-q4-2025/': '/fr/articles-frontalier/frontaliers-tessin-donnees-baisse-fin-2025/',
 '/fr/articles-frontalier/frontaliers-tessin-baisse-donnees-q4-2025/': '/fr/articles-frontalier/frontaliers-tessin-donnees-baisse-fin-2025/',
 // ── Runaway `generate-article.yml` cleanup (2026-08-06) — four retired articles ──
 // A self-dispatching workflow (now deleted + disabled) wrote five articles straight
 // into the site repo. One (`rimborsi-730-sostituti-imposta`) was carried into the
 // corpus and stays; these four are withdrawn. The corpus mirror already deleted them
 // from BOTH repos, so the next shard deploy drops the pages — without an entry here
 // all 16 URLs (4 articles × 4 locales) would go from 200 to a bare 404 with no signal
 // for the crawler. Verified live 200 on the apex host on 2026-08-06.
 //
 // Why a redirect bridge and not an HTTP 410: nothing in this repo can emit one. The
 // origin is a static shard, `legacyRedirectsPlugin` emits a 200 "Pagina spostata"
 // bridge (`noindex,follow` + canonical + meta-refresh), and infra/cloudflare-worker
 // only upgrades an ALREADY-404 origin response to a 301 — it has no 410 path. The
 // bridge's `noindex` is what de-indexes the retired URL; the target only steers the
 // human. So the real choice here is the target, and it differs per retirement reason.
 //
 // (1) `prezzi-proprieta-svizzera-aumentano` — unpublishable, not merely wrong: it
 // invents five non-existent Swiss laws (LRLO, LIIS, LTI, LFL, a "1972 border law"),
 // attributes never-published prices to ImmoScout24, contradicts its own figures and
 // ends on a literal "*Un agente immobiliare*" placeholder. No article is an
 // equivalent, so pointing it at a topically-adjacent real one would launder the
 // fabrication's link equity onto a page that does not answer the query. It goes to
 // the section root instead — same treatment as the H.9 archival block below.
 '/articoli-frontaliere/prezzi-proprieta-svizzera-aumentano/': '/articoli-frontaliere/',
 '/en/cross-border-articles/swiss-property-prices-rise/': '/en/cross-border-articles/',
 '/de/grenzgaenger-artikel/schweizer-immobilienpreise-steigen/': '/de/grenzgaenger-artikel/',
 '/fr/articles-frontalier/prix-immobilier-suisse-augmentent/': '/fr/articles-frontalier/',
 // (2) `caldo-torrido-lavoro-ticino` — true duplicate: the corpus already carries
 // `caldo-lavoro-frontalieri-ticino` off the same ticinonews.ch source. Textbook
 // consolidation onto the surviving original.
 '/articoli-frontaliere/caldo-torrido-lavoro-ticino/': '/articoli-frontaliere/caldo-lavoro-frontalieri-ticino/',
 '/en/cross-border-articles/hot-weather-work-ticino/': '/en/cross-border-articles/heat-work-cross-border-ticino/',
 '/de/grenzgaenger-artikel/heisses-wetter-arbeit-tessin/': '/de/grenzgaenger-artikel/hitze-arbeitsgrenze-tessin/',
 '/fr/articles-frontalier/chaleur-torrida-travail-tessin/': '/fr/articles-frontalier/chaleur-travail-frontalier-tessin/',
 // (3) `lavoro-forzato-catene-svizzere` — true duplicate of the corpus'
 // `lavoro-forzato-svizzera`, same swissinfo.ch source. NB the EN pair differs by a
 // single letter: retired `forced-labour-…` (British) → surviving `forced-labor-…`.
 '/articoli-svizzera/lavoro-forzato-catene-svizzere/': '/articoli-svizzera/lavoro-forzato-svizzera/',
 '/en/swiss-articles/forced-labour-swiss-supply-chains/': '/en/swiss-articles/forced-labor-swiss-supply-chains/',
 '/de/schweiz-artikel/zwangsarbeit-schweizer-lieferketten/': '/de/schweiz-artikel/zwangsarbeit-in-schweizer-lieferketten/',
 '/fr/articles-suisse/travail-force-chaines-approvisionnement-suisse/': '/fr/articles-suisse/travail-force-dans-les-chaines-dapprovisionnement-suisses/',
 // (4) `vivere-maslianico-lavorare-ticino-frontaliere` — substantive tax error: it
 // presents the €10,000 / €7,500 franchigia as an exemption from the SWISS imposta
 // alla fonte, when it is an ITALIAN IRPEF exemption. The search intent ("live in
 // Maslianico, work in Ticino") is legitimate and still served — by the Maslianico
 // border-municipality page, which is generated from controlled municipality data
 // rather than LLM prose and so cannot reproduce the error.
 '/articoli-frontaliere/vivere-maslianico-lavorare-ticino-frontaliere/': '/vivere-in-ticino/comuni-di-frontiera/maslianico/',
 '/en/cross-border-articles/live-maslianico-work-ticino-cross-border/': '/en/living-in-ticino/border-municipalities/maslianico/',
 '/de/grenzgaenger-artikel/in-maslianico-wohnen-arbeiten-tessin-grenzganger/': '/de/leben-im-tessin/grenzgemeinden/maslianico/',
 '/fr/articles-frontalier/vivre-maslianico-travailler-tessin-frontalier/': '/fr/vivre-au-tessin/communes-frontiere/maslianico/',
 // ── Cross-section duplicate retirements, nanako#356 (2026-08-14) — three svizzera
 // articles retired in favour of a frontaliere-section winner chosen on GA4 (the
 // retired side was 0/0/0 pageviews/sessions/users in all three). This entry is
 // also what `scripts/lib/corpus-removal-guard.mjs` reads before it will let
 // `pull-articles-corpus.mjs` remove these ids from packages/articles/content/ —
 // without it here the next sync refuses the removal outright rather than risk an
 // undeclared deletion. See infra/cloudflare-worker/locale-router.js
 // EDGE_RETIRED_PATHS for the serving-path half.
 '/articoli-svizzera/autostrada-riapertura-ticino/': '/articoli-frontaliere/autostrada-a2-mezzovico-interrogazione/',
 '/en/swiss-articles/a2-highway-riopening-ticino/': '/en/cross-border-articles/a2-motorway-mezzovico-interpellation/',
 '/de/schweiz-artikel/a2-autobahn-wiedereroffnung-tessin/': '/de/grenzgaenger-artikel/autobahn-a2-mezzovico-anfrage/',
 '/de/schweiz-artikel/autostrada-riapertura-ticino/': '/de/grenzgaenger-artikel/autobahn-a2-mezzovico-anfrage/',
 '/fr/articles-suisse/autoroute-a2-ouverture-again-tessin/': '/fr/articles-frontalier/autoroute-a2-mezzovico-interpellation/',
 '/articoli-svizzera/effetto-domino-fallite-aziende-svizzera/': '/articoli-frontaliere/fallimenti-aziende-svizzera-1994/',
 '/en/swiss-articles/domino-effect-failed-companies-switzerland/': '/en/cross-border-articles/business-bankruptcies-switzerland-1994/',
 '/de/schweiz-artikel/domino-effekt-gefallene-unternehmen-schweiz/': '/de/grenzgaenger-artikel/unternehmenspleiten-schweiz-1994/',
 '/fr/articles-suisse/effet-domino-filiale-dentreprise-suisse/': '/fr/articles-frontalier/faillites-entreprises-suisse-1994/',
 '/articoli-svizzera/un-matrimonio-che-vale-cento-posti-di-lavoro/': '/articoli-frontaliere/matrimonio-aziendale-vallemaggia-100/',
 '/en/swiss-articles/a-union-of-four-construction-companies-in-vallemaggia/': '/en/cross-border-articles/vallemaggia-business-merger-100-jobs/',
 '/de/schweiz-artikel/eine-verbindung-von-vier-bauunternehmen-in-vallemaggia/': '/de/grenzgaenger-artikel/vallemaggia-firmenfusion-100-jobs/',
 '/fr/articles-suisse/un-mariage-entre-quatre-entreprises-de-construction-en-vallemaggia/': '/fr/articles-frontalier/fusion-entreprise-vallemaggia-100-emplois/',
 // ── Same-section duplicate retirements, nanako#915 + nanako#943 (2026-09-05) —
 // two frontaliere articles withdrawn in favour of a longer, factually correct
 // twin in the SAME section. Chosen on content, not traffic: the retired
 // Courmayeur article inverts the direction of the commute («frontalieri who live
 // in Switzerland and work in Italy») in body1, body2 and the FAQ, and the
 // retired Tovo one carries the geographic error its winner had corrected.
 // Slugs are the ones `pull-articles-corpus.mjs` printed when it refused both
 // removals as unledgered (run 33992697946, 2026-09-05T21:21Z); they also live in
 // the corpus's data/retired-articles.json, the only source that survives the
 // deletion. Locale target slugs can be renamed independently, so keep every
 // target aligned with the current BLOG_SLUGS registry; the edge-retirement
 // regression test checks the build and Worker maps against those locale rows.
 // Adding them here is what unblocks the sync: scripts/lib/corpus-removal-guard.mjs
 // refuses to let pull-articles-corpus.mjs prune the bodies and the registries
 // until the retirement is declared in this table — which is why the site half of
 // a corpus retirement is never optional. See
 // infra/cloudflare-worker/locale-router.js EDGE_RETIRED_PATHS for the
 // serving-path half: the article shard is append-only and keeps answering 200
 // without it.
 '/articoli-frontaliere/courmayeur-lavora-vallese-frontaliere/': '/articoli-frontaliere/vivere-courmayeur-e-lavorare-vallese-da-frontaliere/',
 '/en/cross-border-articles/courmayeur-work-vallese-frontalier/': '/en/cross-border-articles/living-in-courmayeur-and-working-in-valais-as-a-cross-border-worker/',
 '/de/grenzgaenger-artikel/courmayeur-arbeitet-vallese-frontalier/': '/de/grenzgaenger-artikel/wohnen-in-courmayeur-und-arbeiten-in-wallis-as-grenzganger/',
 '/fr/articles-frontalier/courmayeur-travaille-vallese-frontalier/': '/fr/articles-frontalier/vivre-a-courmayeur-et-travailler-a-valais-en-tant-que-travailleur-frontalier/',
 '/articoli-frontaliere/vivere-tovo-lavorare-grigioni/': '/articoli-frontaliere/vivere-tovo-di-sant-agata-e-lavorare-in-grigioni-da-frontaliere/',
 '/en/cross-border-articles/living-tovo-di-sant-agata-working-grisons/': '/en/cross-border-articles/living-in-tovo-di-sant-agata-and-working-in-graubunden-as-a-border-worker/',
 '/de/grenzgaenger-artikel/leben-tovo-di-sant-agata-arbeiten-graubuenden/': '/de/grenzgaenger-artikel/leben-in-tovo-di-sant-agata-und-arbeiten-in-graubunden-als-grenzarbeiter/',
 '/fr/articles-frontalier/vivre-tovo-di-sant-agata-travailler-grisons/': '/fr/articles-frontalier/vivre-a-tovo-di-sant-agata-et-travailler-a-grisons-comme-travailleur-frontalier/',
 // ── Corpus-retired Texas article (frontaliere-articles PR #3474) ────────
 // The corpus deliberately withdrew this unrelated US border-wall story on
 // all 11 surfaces; it has no equivalent page. These section-root targets are
 // retirement declarations, so EDGE_RETIRED_PATHS serves each URL as HTTP 410.
 '/articoli-svizzera/sospensione-lavori-muro-anti-migranti-big-bend-texas/': '/articoli-svizzera/',
 '/en/swiss-articles/suspension-of-work-on-anti-migrant-wall-in-big-bend-texas/': '/en/swiss-articles/',
 '/de/schweiz-artikel/arbeit-am-anti-migrant-wall-in-big-bend-texas-einstellen/': '/de/schweiz-artikel/',
 '/fr/articles-suisse/suspension-des-travaux-du-mur-anti-migrants-a-big-bend-au-texas/': '/fr/articles-suisse/',
 // ── Upstream-aborted articles (2026-10-07) — three records, 12 URLs ──
 // The corpus removed these explicit abort records after rejecting their
 // topics: Pré-Saint-Didier is outside the relevant cross-border area,
 // Saint-Nicolas is not a valid daily-frontier-worker case, and the Trump
 // health story has no Swiss relevance. None has a surviving article to
 // receive a redirect, so the section-root targets below are paired with
 // EDGE_RETIRED_PATHS 410s. Keeping the bridges here is what lets
 // pull-articles-corpus.mjs distinguish a declared retirement from an
 // undeclared upstream data loss.
 '/articoli-frontaliere/abort-topical-relevance-pre-saint-didier/': '/articoli-frontaliere/',
 '/en/cross-border-articles/living-pre-saint-didier-working-valais/': '/en/cross-border-articles/',
 '/de/grenzgaenger-artikel/leben-pre-saint-didier-arbeiten-wallis/': '/de/grenzgaenger-artikel/',
 '/fr/articles-frontalier/vivre-pre-saint-didier-travailler-valais/': '/fr/articles-frontalier/',
 '/articoli-frontaliere/abort-saint-nicolas-non-frontaliero/': '/articoli-frontaliere/',
 '/en/cross-border-articles/moving-to-saint-nicolas-as-a-cross-border-worker-pros-and-cons/': '/en/cross-border-articles/',
 '/de/grenzgaenger-artikel/umzug-nach-saint-nicolas-als-grenzgaenger-vor-und-nachteile/': '/de/grenzgaenger-artikel/',
 '/fr/articles-frontalier/demenager-a-saint-nicolas-en-tant-que-frontalier-avantages-et-inconvenients/': '/fr/articles-frontalier/',
 '/articoli-svizzera/abort-topical-relevance-trump-health/': '/articoli-svizzera/',
 '/en/swiss-articles/news-not-relevant/': '/en/swiss-articles/',
 '/de/schweiz-artikel/nicht-zutreffende-nachrichten/': '/de/schweiz-artikel/',
 '/fr/articles-suisse/information-non-pertinente/': '/fr/articles-suisse/',
 // ── GSC 404 retirement decisions (2026-10-21) ───────────────────────────
 // Search Console reported these old article URLs as not found. Each was
 // checked against the current site/corpus slug registries and the live apex
 // (404 on 2026-10-21). Six have no surviving article with the same subject or
 // safe one-hop substitute; the one documented equivalent is kept as a direct
 // 301. The other section-root targets are retirement declarations only and
 // EDGE_RETIRED_PATHS derives them as 410 rather than sending Google to a
 // soft-404 hub.
 '/articoli-frontaliere/lombardia-sport-ticino/': '/articoli-frontaliere/',
 '/fr/articles-frontalier/tesin-lombardie-manufacture/': '/fr/articles-frontalier/',
 '/fr/articles-frontalier/s%C3%A9jours-irr%C3%A9guliers-2026-mendrisio/': '/fr/articles-frontalier/baisse-sejours-irreguliers-juillet/',
 '/de/grenzgaenger-artikel/rekorde-schneefall-bosco-gurin-2026/': '/de/grenzgaenger-artikel/',
 '/de/grenzgaenger-artikel/transport-agency-como-renewed/': '/de/grenzgaenger-artikel/',
 '/fr/articles-frontalier/suisse-service-public-frais-tv/': '/fr/articles-frontalier/',
 '/en/cross-border-articles/varese-drunk-accident/': '/en/cross-border-articles/',
 // ── Bing blocked URLs (2026-03-27) — old slugs → current canonical ──
 // IT: category or slug renames
 '/compara-servizi/cambio-valuta/': '/compara-servizi/cambio-franco-euro/',
 '/vivere-in-ticino/aziende-ticino/': '/vivere-in-ticino/aziende-svizzera-italiana/',
 '/vivere-in-ticino/asili-nido-ticino/': '/vivere-in-ticino/confronta-asili-nido/',
 '/vivere-in-ticino/dialetto-ticinese/': '/dialetto-ticinese/',
 '/vivere-in-ticino/prezzi-benzina-confine/': '/statistiche/prezzi-benzina-confine/',
 '/vivere-in-ticino/permessi-lavoro-svizzera/': '/guida-frontaliere/permessi-di-lavoro/',
 '/statistiche/osservatorio-stipendi-ticino/': '/statistiche/osservatorio-stipendi-lavori-ticino/',
 // Legacy SALARY_HUB_PATH (renamed to /statistiche/confronta-stipendi/).
 // Previously linked from ~6.9k /premi-cassa-malati/{canton}/{fascia}/ pages via
 // build-plugins/shared/relatedLinks.ts. Commit ad103562c renamed the canonical,
 // but already-deployed HTML retained the broken anchor. Redirect closes the 404.
 '/stipendi-frontalieri-ticino/': '/statistiche/confronta-stipendi/',
 '/en/cross-border-salaries-ticino/': '/en/statistics/compare-salaries/',
 '/de/grenzgaenger-loehne-tessin/': '/de/statistiken/gehaelter-vergleichen/',
 '/fr/salaires-frontaliers-tessin/': '/fr/statistiques/comparer-salaires/',
 '/statistiche/panoramica-mercato-lavoro/': '/statistiche/',
 '/statistiche/tasso-disoccupazione/': '/statistiche/disoccupazione-svizzera/',
 '/tasse-e-pensione/aliquote-imposta-fonte/': '/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2026/',
 '/tasse-e-pensione/pianificazione-pensionistica/': '/tasse-e-pensione/calcola-previdenza/',
 '/tasse-e-pensione/calendario-fiscale/': '/tasse-e-pensione/scadenze-fiscali/',
 // B.1 — festivita-ticino canonical variant with year suffix (301 → evergreen slug)
 '/tasse-e-pensione/festivita-ticino-2026/': '/tasse-e-pensione/festivita-ticino/',
 '/en/taxes-and-pension/ticino-holidays-2026/': '/en/taxes-and-pension/ticino-holidays/',
 '/de/steuern-und-rente/tessiner-feiertage-2026/': '/de/steuern-und-rente/tessiner-feiertage/',
 '/fr/impots-et-retraite/jours-feries-tessin-2026/': '/fr/impots-et-retraite/jours-feries-tessin/',
 '/calcola-stipendio/simulazione-busta-paga/': '/calcola-stipendio/simula-busta-paga/',
 '/calcola-stipendio/what-if-scenario/': '/calcola-stipendio/cosa-cambia-se/',
 '/guida-frontaliere/comuni-confine/': '/vivere-in-ticino/comuni-di-frontiera/',
 '/contatti/': '/chi-siamo/',
 // H.9 (Workstream H, SEMrush issue 4) — archival cleanup of four "Pagina archiviata"
 // entries that previously resolved via SECTION_FALLBACKS to section roots. Each now
 // redirects to its active equivalent with a proper "Pagina spostata" bridge page.
 '/vivere-in-ticino/vivere-in-svizzera/': '/vivere-in-ticino/',
 '/statistiche/traffico-dogane/': '/traffico-dogane/',
 '/guida-frontaliere/comuni-di-frontiera/': '/vivere-in-ticino/comuni-di-frontiera/',
 '/calcola-stipendio/confronta-permesso-g-vs-b/': '/guida-frontaliere/confronta-permesso-g-vs-b/',
 '/en/calculate-salary/compare-salaries/': '/en/statistics/compare-salaries/',
 '/en/calculate-salary/what-if/': '/en/calculate-salary/what-if-scenarios/',
 // EN: old slugs
 '/en/salary-calculator/': '/en/calculate-salary/',
 '/en/job-search-ticino/': '/en/find-jobs-ticino/',
 '/en/compare-services/health-insurance/': '/en/service-comparison/compare-health-insurance/',
 // DE: old slugs
 '/de/gehaltsrechner/': '/de/gehalt-berechnen/',
 '/de/stellensuche-tessin/': '/de/jobs-im-tessin/',
 // FR: old slugs
 '/fr/calculateur-salaire/': '/fr/calculer-salaire/',

 // ── Bing T0→T6 frontier cleanup (#17657) ───────────────────────────────
 // These four localized event-detail aliases are still real 301s at the apex
 // Worker (the former TI fallback now belongs to Graubünden). Keep the same
 // exact pairs in the build-owned map so article renderers resolve links to
 // the final event route before Bing discovers the redirect frontier.
 '/eventi/ticino/altri-eventi/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/': '/eventi/grigioni/altri-eventi/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/',
 '/en/events/ticino/other-events/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/': '/en/events/graubunden/other-events/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/',
 '/de/veranstaltungen/tessin/weitere-veranstaltungen/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/': '/de/veranstaltungen/graubunden/weitere-veranstaltungen/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/',
 '/fr/evenements/tessin/autres-evenements/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/': '/fr/evenements/grisons/autres-evenements/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/',

 // ── Semrush 4xx (2026-04-23) — FR legacy paths reported as 404 ──
 // Cluster B: missing FR slugs + slug variants Google indexed.
 // NOTE: '/fr/salaires-frontaliers-tessin/' is already declared above; do not duplicate.
 '/fr/glossaire/': '/fr/glossaire-frontalier/',
 '/fr/comparer-services/assurance-maladie/': '/fr/comparer-services/comparer-caisses-maladie/',
 // Collassata (#5352, review round 3), stessa forma della gemella IT sopra: il
 // bersaglio /fr/primes-assurance-maladie-communes/ticino/ e' a sua volta
 // reindirizzato piu' sotto verso /fr/statistiques/primes-assurance-maladie-communes/.
 // Misurato prima della fix: 200 noindex,follow → 200 noindex,follow → 200
 // index,follow. La destinazione finale non porta il segmento /ticino/, ed e'
 // gia' dov'e' finito l'utente fin qui: collassare non cambia dove si arriva,
 // toglie solo l'hop che perde il segnale.
 '/fr/primes-assurance-maladie/ticino/': '/fr/statistiques/primes-assurance-maladie-communes/',
 '/fr/prix-diesel/aujourdhui/': '/fr/prix-gasoil-suisse/aujourd-hui/',
 '/fr/prix-diesel/aujourd-hui/': '/fr/prix-gasoil-suisse/aujourd-hui/',
 // FR recency-hub slug variant Google indexed (/3-derniers-jours/ → canonical /derniers-3-jours/)
 '/fr/trouver-emploi-tessin/3-derniers-jours/': '/fr/trouver-emploi-tessin/derniers-3-jours/',

 // ── Semrush 4xx (2026-04-25, issue 2) — 42 legacy paths reported as 404 ──
 // IT old slugs renamed/removed
 '/calcolatore/': '/calcola-stipendio/',
 '/costo-della-vita/': '/compara-servizi/costo-della-vita/',
 '/fisco-frontalieri/': '/tasse-e-pensione/',
 // Locale-agnostic legacy → CH-wide aggregator section (cathedral).
 '/job-board/': `/${resolveCantonSection('it', '_AGGREGATE_')}/`,
 '/statistiche/confronta-premi/': '/statistiche/premi-malattia-comuni/',
 '/tasse-svizzere-guida-frontaliere/': '/tasse-e-pensione/',
 '/tfr-calculator/': '/tfr-liquidazione-frontaliere/',
 '/tredicesima-svizzera/': '/calcolo-tredicesima-frontaliere/',
 // IT guida-frontaliere old/renamed sub-pages
 '/guida-frontaliere/avs-lpp-frontalieri/': '/tasse-e-pensione/calcola-previdenza/',
 '/guida-frontaliere/secondo-pilastro-frontalieri/': '/tasse-e-pensione/calcola-previdenza/',
 '/guida-frontaliere/diritto-lavoro-frontalieri/': '/guida-frontaliere/',
 '/guida-frontaliere/diritto-opzione-lamal/': '/guida-frontaliere/lamal-frontalieri/',
 '/guida-frontaliere/disoccupazione-frontalieri/': '/guida-frontaliere/disoccupazione-transfrontaliera/',
 '/guida-frontaliere/nuova-legge-frontalieri-2024/': '/guida-frontaliere/',
 '/guida-frontaliere/nuova-legge-frontalieri-2026/': '/guida-frontaliere/',
 '/guida-frontaliere/permesso-g/': '/guida-frontaliere/permessi-di-lavoro/',
 '/guida-frontaliere/permessi-lavoro/': '/guida-frontaliere/permessi-di-lavoro/',
 '/guida-frontaliere/trasferimento-auto/': '/guida-frontaliere/trasferire-auto-svizzera/',
 '/guida-frontaliere/traffico-valichi/': '/traffico-dogane/',
 '/guida-frontaliere/assegni-familiari-frontalieri/': '/guida-frontaliere/',
 // DE old/missing slugs → current DE canonicals
 '/de/dienste-vergleichen': '/de/service-vergleich/',
 '/de/glossar': '/de/grenzgaenger-glossar/',
 '/de/grenzgaenger-leitfaden/': '/de/grenzgaenger-ratgeber/',
 '/de/grenzgaenger-ratgeber/neues-grenzgaengergesetz-2026/': '/de/grenzgaenger-ratgeber/',
 '/de/krankenkassenpraemien/ticino/': '/de/statistiken/krankenkassentraemien-nach-gemeinde/',
 '/de/leitfaden/bewilligung-g/': '/de/grenzgaenger-ratgeber/arbeitsbewilligungen/',
 '/de/leitfaden/neues-grenzgaenger-gesetz-2026/': '/de/grenzgaenger-ratgeber/',
 '/de/steuern-und-rente/': '/de/grenzgaenger-besteuerung-leitfaden-2026/',
 '/de/tessin-arbeitsmarkt/': '/de/jobs-im-tessin/',
 // EN old slugs
 '/en/compare-services/': '/en/service-comparison/',
 '/en/cross-border-guide/new-frontalieri-law-2026/': '/en/new-cross-border-agreement-2026/',
 '/en/frontier-articles': '/en/cross-border-articles/',
 '/en/frontier-guide': '/en/cross-border-guide/',
 '/en/glossary': '/en/cross-border-glossary/',
 '/en/guide/new-cross-border-law-2026/': '/en/new-cross-border-agreement-2026/',
 '/en/guide/permit-g/': '/en/cross-border-guide/compare-permit-g-vs-b/',
 // FR old slugs
 '/fr/comparer-services/': '/fr/comparaison-services/',
 '/fr/guide-frontalier/nouvelle-loi-frontaliers-2026/': '/fr/guide-frontalier/',
 '/fr/guide/nouvelle-loi-frontalier-2026/': '/fr/guide-frontalier/',
 '/fr/guide/permis-g/': '/fr/guide-frontalier/comparer-permis-g-vs-b/',
 '/fr/primes-assurance-maladie-communes/ticino/': '/fr/statistiques/primes-assurance-maladie-communes/',

 // Job slugs migrated from German to Italian
 '/cerca-lavoro-ticino/detailhandelsfachfrau-mann-efz-gestalten-von-einkaufserlebnissen-coop-grigioni/': '/cerca-lavoro-ticino/specialista-del-commercio-al-dettaglio-afc-creazione-di-esperienze-di-acquisto-coop-grigioni/',
 '/cerca-lavoro-ticino/detailhandelsfachfrau-mann-efz-gestalten-von-einkaufserlebnissen-interdiscount-grigioni/': '/cerca-lavoro-ticino/specialista-del-commercio-al-dettaglio-afc-creazione-di-esperienze-di-acquisto-interdiscount-grigioni/',
 '/cerca-lavoro-ticino/logistiker-in-efz-coop-grigioni/': '/cerca-lavoro-ticino/operatore-logistico-in-afc-coop-grigioni/',
 '/cerca-lavoro-ticino/detailhandelsfachfrau-mann-efz-gestalten-von-einkaufserlebnissen-jumbo-grigioni/': '/cerca-lavoro-ticino/specialista-del-commercio-al-dettaglio-afc-creazione-di-esperienze-di-acquisto-jumbo-grigioni/',
 '/cerca-lavoro-ticino/nachwuchskader-verkauf-coop-grigioni/': '/cerca-lavoro-ticino/vendita-quadri-junior-coop-grigioni/',
 '/cerca-lavoro-ticino/galenica-amavita-pharma-assistent-w-m-d-ascona/': '/cerca-lavoro-ticino/assistente-farmaceutico-f-m-d-amavita-galenica-ascona/',
 '/cerca-lavoro-ticino/kundenbetreuer-in-customer-center-mit-begeisterungsfahigkeit-und-noch-viel-mehr-pioniergei/': '/cerca-lavoro-ticino/responsabile-dell-assistenza-clienti-nel-customer-center-con-entusiasmo-e-molto-piu-spirit/',
 // ── Cloudflare-confirmed feature-page 404s (2026-06-17 edge sweep) ──
 // Real-traffic 404s on renamed/section-root non-job pages. Destinations
 // verified 200 live. Only the OBSERVED paths are mapped (not the full
 // crossing list) — these are compatibility observations outside the four
 // published guide roots. All sitemap-backed legacy routes are generated from
 // the crossing registry above; the old slugs also dropped the d-hyphen
 // (ditalia → d-italia, dintelvi → d-intelvi), normalized here.
 '/tempi-attesa-confine/chiasso-brogeda/': '/traffico-dogane/chiasso-brogeda/oggi/',
 '/traffico-dogane/campione-ditalia-bissone/oggi/': '/traffico-dogane/campione-d-italia-bissone/oggi/',
 '/traffico-dogane/lanzo-dintelvi-arogno/oggi/': '/traffico-dogane/lanzo-d-intelvi-arogno/oggi/',
 // Fuel section-root (no index) → that fuel's localized "today" landing,
 // keeping benzina↔benzina / diesel↔diesel (never cross fuels).
 '/prezzi-benzina/': '/prezzi-benzina/oggi/',
 '/prezzi-diesel/': '/prezzi-diesel/oggi/',

 // ── SPA-only tab routes that hard-404 at the edge (2026-06-17 Googlebot sweep, #2386/#1823) ──
 // These tabs exist only in the SPA router; no build-plugin emits static HTML for
 // them, so GitHub Pages serves 404.html → hard-404 for crawlers and direct hits.
 // Owner decision: do NOT emit noindex SPA shells — REDIRECT each to the correct
 // EXISTING page that already returns 200 (verified live, all 4 locales). The whole
 // class is swept here (AGENTS.md #6): publish/dashboard/employer → live job board;
 // partner-services (thin utility) → home; press-kit → about. (Newsletter
 // preferences are DELIBERATELY excluded from this sweep — see note below.)
 // NB: the publisher section — publish (/pubblica-offerta/, /en/post-a-job/, …),
 // my-listings (/i-miei-annunci/, …) and for-employers (/per-le-aziende/, …) in
 // all 4 locales — is the ACTIVE monetization funnel (Piano Azienda checkout,
 // dashboard, employer landing). It must NOT be legacy-redirected: those routes
 // are served live by the SPA (services/router.ts). The Cathedral-era redirects
 // to the job board were removed — re-adding them takes the publish form offline.
 // Partner services (thin utility tab) → locale home.
 '/servizi-partner/': '/',
 '/en/partner-services/': '/en/',
 '/de/partner-dienste/': '/de/',
 '/fr/services-partenaires/': '/fr/',
 // Press kit → the about page (same org-info class).
 // Consolidate duplicate English utility pages and the superseded FAQ family.
 '/about/': '/en/about-us/',
 '/contact/': '/en/contact-us/',
 '/privacy-policy/': '/en/privacy/',
 // Historical Italian cookie-policy entry; the notice lives in the privacy page.
 '/cookie/': '/privacy/',
 // Exact legacy internal markers, using the same destinations as the apex Worker.
 '/nav:health/': '/compara-servizi/confronta-casse-malati/',
 '/nav:pension/': '/tasse-e-pensione/calcola-previdenza/',
 '/en/cross-border-faq/': '/en/frequently-asked-questions/',
 '/de/grenzgaenger-faq/': '/de/haeufige-fragen/',
 '/fr/faq-frontaliers/': '/fr/questions-frequentes/',
 '/stampa/': '/chi-siamo/',
 '/en/press-kit/': '/en/about-us/',
 '/de/pressekit/': '/de/ueber-uns/',
 '/fr/kit-presse/': '/fr/a-propos/',
 // NB: newsletter preferences (/preferenze-newsletter/ + locale variants) are
 // DELIBERATELY NOT redirected. They render a live, token-gated management page
 // (components/pages/NewsletterPreferences.tsx → SubscriptionPreferencesController)
 // reached from the footer + "manage alerts" links in every newsletter and
 // job-alert email (?email=&token=). Redirecting them to the morning landing
 // broke the entire "manage newsletter / job alerts" funnel (issue #2973): users
 // clicking "Gestisci alert" hit a "Pagina spostata" page instead of their
 // alerts. newsletterPreferencesPagesPlugin emits a public noindex shell at
 // each localized path, so cold visits return 200 and retain the signed query.
 // The SPA and API still enforce the token before accessing preferences.
 };

 // Border-wait pages moved from the evergreen guide to the data-driven
 // `/traffico-dogane/` vertical. Add the generated compatibility map before
 // chain validation so every old source is checked and bridged consistently.
 for (const [from, to] of BORDER_WAIT_LEGACY_REDIRECTS) {
   if (!redirects[from]) redirects[from] = to;
 }

 const normalize = (p: string): string => {
 if (!p.startsWith('/')) return `/${p.replace(/^\/+/, '')}`;
 return p;
 };
 const withSlash = (p: string): string => {
 const n = normalize(p);
 return n === '/' ? n : (n.endsWith('/') ? n : `${n}/`);
 };

 return {
 name: 'legacy-redirects',
 apply: 'build',
 // Issue #4263 item 4: this plugin has NO `enforce` field, so Vite places it in
 // its 'normal' enforce bucket — BEFORE every `enforce:'post'` plugin regardless
 // of registration line (this file is registered at vite.config.ts:241, between
 // eventsSeoPagesPlugin@235 and cantonOrphanRedirectsPlugin@249, but enforce
 // bucketing, not registration line, decides Rollup dispatch order across
 // buckets). This plugin's own gap-fill above (`fs.existsSync(targetFile)`
 // against eventsSeoPagesPlugin's dist output) assumed the opposite ("runs in
 // closeBundle() AFTER eventsSeoPagesPlugin" — see the comment near
 // isCompatResolvableUnderJobPrefix below), which was false: with no ordering
 // hook, Rollup's closeBundle is async-parallel, so this plugin's existsSync
 // check could race eventsSeoPagesPlugin's write non-deterministically.
 // `order:'post'` moves it into Rollup's later hook-order bucket (after every
 // plain-shorthand closeBundle, i.e. after eventsSeoPagesPlugin and every other
 // producer this depends on); `sequential:true` then makes Rollup await every
 // previously-queued closeBundle promise before invoking this handler. Verified
 // against the installed rollup package that this combination (order+sequential
 // on the CONSUMER only, left off the PRODUCER) is what actually enforces the
 // intended order — mirrors hreflangPostprocessPlugin.ts's pattern.
 closeBundle: {
   order: 'post',
   sequential: true,
   handler: async () => {
 // Prima di qualunque cosa, e prima che la mappa cathedral ci scriva dentro:
 // qui `redirects` e' ancora esattamente il letterale scritto a mano sopra.
 // Due delle sue voci formavano una catena a due hop (issue #5352, review
 // round 3) — un batch successivo aveva ripuntato l'anello di mezzo senza che
 // nessuno tornasse a guardare chi ci puntava dentro. Il canonical del primo
 // bridge finiva su una pagina noindex, che non inoltra il segnale.
 assertNoInternalChains(redirects);

 const distDir = path.resolve(rootDir, 'dist');
 let count = 0;
 let compatCount = 0;
 let cathedralCount = 0;
 // Prefixes routed to a shard this build does not push (see the docblock on
 // unshippableSectionPrefixes). Computed ONCE per build, not per redirect:
 // the flags cannot change mid-closeBundle, and a per-entry read would invite
 // exactly the kind of drift the derived-from-SECTION_ROUTES set avoids.
 const unshippablePrefixes = unshippableSectionPrefixes();
 let skippedUnshippable = 0;
 let skippedUnsafeDistPaths = 0;
 let skippedFilesystemLimitPaths = 0;
 let skippedWriteErrors = 0;
 // `/cerca-lavoro-ticino/azienda-{slug}/` (and per-locale equivalents) is the
 // RESERVED company-hub namespace (see isCompanyHubNamespaceSlug). A job whose
 // OWN slug happens to start with that prefix must not get a cathedral bridge
 // page canonicalizing to its foreign-canton URL there — same invariant as the
 // other 6 call sites fixed for issue #2976 (PR validate-dist-company-hub-namespace-6th-site).
 // Fall back to the Switzerland aggregator canonical; the redirect target/CTA
 // still points at the real page, so UX is unaffected.
 const redirectCanonicalOverride = new Map<string, string>();

 // ── Phase 8.4 (cathedral) — migration map ──
 // Jobs whose canton !== 'TI' are now emitted at canton-aware URLs
 // (e.g. /cerca-lavoro-zurigo/<slug>/). The pre-cathedral URLs at
 // /cerca-lavoro-ticino/<slug>/ no longer have a backing page, so emit
 // 301-style bridge pages pointing to the new canton section URL.
 // TI jobs are unaffected (byte-identical).
 try {
 const jobs = loadJobsJson<{ canton?: string; location?: string; slug?: string; slugByLocale?: Record<string, string> }>(rootDir);
 const locales: CantonLocale[] = ['it', 'en', 'de', 'fr'];
 const localePrefix: Record<CantonLocale, string> = { it: '', en: '/en', de: '/de', fr: '/fr' };
 for (const job of jobs) {
 const canton = resolveJobCanton(job);
 if (canton === 'TI') continue;
 const legacyTI: Record<CantonLocale, string> = SECTION_LEGACY_TI;
 for (const locale of locales) {
 const slug = job.slugByLocale?.[locale] || job.slug;
 if (!slug) continue;
 const from = `${localePrefix[locale]}/${legacyTI[locale]}/${slug}/`.replace(/\/+/g, '/');
 const to = buildCanonicalJobDetailPath(locale, job, slug, canton);
 if (from === to) continue;
 if (!redirects[from]) {
 redirects[from] = to;
 cathedralCount++;
 if (isCompanyHubNamespaceSlug(slug, locale)) {
 const aggregatorSection = resolveCantonSection(locale, AGGREGATE_KEY);
 const aggregatorPath = `${localePrefix[locale]}/${aggregatorSection}/`.replace(/\/+/g, '/');
 redirectCanonicalOverride.set(from, `${BASE_URL}${aggregatorPath}`);
 }
 }
 }
 }
 } catch (err) {
 console.warn('\x1b[33m[legacy-redirects]\x1b[0m cathedral migration map failed:', err);
 }

 // ── Article rename bridges (issue #5352) ──
 // `data/article-redirects.json` was created in 2026-05-27 for exactly this and
 // then never read by anything, so it stayed `{}` for its whole life. It is
 // read HERE, into the map this plugin already had, rather than by a second
 // redirect mechanism: the bridge page, the noindex+canonical shape, the
 // "never overwrite a page another plugin emitted" rule and the flat `.html`
 // twin below are all already correct, and an article rename needs none of
 // them re-invented — only a data entry point that is not a code edit.
 //
 // NOT wrapped in try/catch, unlike the cathedral block above: that map is
 // derived from live job data and a failure there means "skip an optimization",
 // while this one is hand-authored SEO state where a malformed entry means an
 // indexed URL silently keeps 404ing. The validator throws; the build stops.
 let articleRenameCount = 0;
 {
 const fromFile = loadArticleRedirects(rootDir);
 // `parseArticleRedirects` vieta le catene DENTRO il file dati, ma le due mappe
 // si fondono qui in una sola, e una catena si forma altrettanto bene a cavallo:
 // hardcoded `X → A` + dati `A → B` da' `X → A → B`, con il bridge di mezzo
 // 200 `noindex` — un canonical verso una pagina noindex perde il segnale invece
 // di inoltrarlo. Il confronto include anche la mappa cathedral costruita sopra:
 // per costruzione sono URL di job e non possono collidere con un articolo, ma
 // controllarle costa una passata su una mappa gia' in memoria.
 assertNoCrossSourceChains(redirects, fromFile);
 const existingFrom = new Set(Object.keys(redirects).map(withSlash));
 for (const [from, to] of Object.entries(fromFile)) {
 // A hand-written entry in the literal above wins — it is the older, already
 // deployed declaration. The duplicate is a data bug, not a runtime one, so
 // it is reported here and failed in tests/article-rename-redirects.test.ts
 // rather than throwing mid-build.
 if (existingFrom.has(from)) {
 console.warn(`\x1b[33m[legacy-redirects]\x1b[0m ${ARTICLE_REDIRECTS_FILE}: ${from} e' gia' dichiarata nella mappa hardcoded — voce ignorata`);
 continue;
 }
 redirects[from] = to;
 articleRenameCount++;
 }
 assertNoCanonicalOverrideRedirectTargets(redirects, loadArticleCanonicalOverrides(rootDir));
 }

 // Static fallback for aliases that do not have an edge-owned HTTP redirect.
 // The 0-second meta-refresh helps a browser reach the canonical page, but it
 // is intentionally weaker than a server-side 301; the 16 audited aliases
 // handled by the apex Worker are excluded by addLegacyBridgeHead().
 const buildCompatHtml = (from: string, to: string, kind: string) => addLegacyBridgeHead(buildCanonicalBridgePage({
 canonicalUrl: `${BASE_URL}${to}`,
 pathLabel: to,
 title: 'Pagina archiviata | Frontaliere Ticino',
 description: `Pagina spostata o non più disponibile, collegata a ${to}.`,
 body: `Questa pagina ${kind === 'company' ? "dell'azienda" : kind === 'search' ? 'di ricerca' : "dell'annuncio"} ha cambiato indirizzo. Ti stiamo portando alla pagina corretta; se non vieni reindirizzato, aprila qui sotto.`,
 ctaLabel: 'Apri la pagina corretta',
 noindex: true,
 // Stand-alone noindex,follow bridge: no canonical, no hreflang (see
 // crossPageSignals in buildCanonicalBridgePage).
 crossPageSignals: false,
 }), from, to);

 const earlyReject = earlyRejectEnabled();
 for (const [fromRaw, toRaw] of Object.entries(redirects)) {
 const from = withSlash(fromRaw);
 const to = withSlash(toRaw);
 if (from === to || from === '/') continue;
 // Il controllo di proprieta' del locale (ripetuto sotto, invariato) e' una
 // pura funzione di stringa: farlo prima dei tre controlli di sicurezza, che
 // costano path.join/resolve/regex per candidato, evita quel lavoro per i
 // ~3/4 dei bridge che questa gamba scarta comunque senza scrivere nulla.
 if (earlyReject && !shouldEmitPath(path.join(distDir, from.slice(1)), distDir)) continue;

 // Search Console and other compatibility inputs can contain dot-prefixed
 // segments. Reject them before any filesystem path is derived: a trailing
 // slash path such as `/foo/.env.bak/` would otherwise create the forbidden
 // `dist/foo/.env.bak.html` flat twin (and a hidden directory beside it).
 if (isDistPathOverFilesystemLimits(from)) { skippedFilesystemLimitPaths++; continue; }
 if (!isSafeDistPath(from)) { skippedUnsafeDistPaths++; continue; }
 if (articleRouteFromFlatPath(from)) {
   const result = emitArticleFlatBridge(distDir, from, to, unshippablePrefixes, 'legacy-redirects');
   if (result === 'written') count++;
   if (result === 'failed') skippedWriteErrors++;
   continue;
 }
 const safeTargets = getSafeDistPageTargets(distDir, from);
 if (!safeTargets) { skippedFilesystemLimitPaths++; continue; }

 // A foreign locale's missing HTML is expected on a shard, not a vacancy.
 // Do not create a noindex bridge that the shared sitemap would mistake for
 // the owning shard's real page. Gate both the directory and flat twin.
 if (!shouldEmitPath(path.join(distDir, from.slice(1)), distDir)) continue;

 // Do not emit a bridge onto a prefix this build cannot ship: the file
 // would be written, deleted by the shard rehydrate, and never served.
 // BEFORE mkdirSync on purpose — emitting nothing must also leave no
 // empty directory behind for a dist-walking audit to trip over.
 if (isUnshippablePath(from, unshippablePrefixes)) { skippedUnshippable++; continue; }

 const outDir = safeTargets.directoryPath;
 // This canonical map has declared/record-backed targets; the generic GSC
 // compatibility loop below keeps its separate, conservative ownership rule.
 // Protect real content in either served representation, including warm dist.
 const existingTargets = [safeTargets.indexPath, ...(safeTargets.flatPath ? [safeTargets.flatPath] : [])]
   .filter((file) => fs.existsSync(file));
 if (existingTargets.length
   && !LEGACY_LUGANO_COMPETITION_REDIRECTS[from]
   && !BORDER_WAIT_LEGACY_REDIRECTS.has(from)
   && !FORCE_CANONICAL_BRIDGE_PATHS.has(from)
   && !existingTargets.every((file) => {
     try { return isUnverifiedJobArchiveHtml(fs.readFileSync(file, 'utf8'), from); }
     catch { return false; } // Unreadable content does not establish an orphan.
   })) continue;
 const fromUrl = `${BASE_URL}${from}`;
 const toUrl = `${BASE_URL}${to}`;
 const redirectLd = inlineScriptJson({
 '@context': 'https://schema.org',
 '@type': 'WebPage',
 name: `Redirect ${from} → ${to}`,
 url: fromUrl,
 isPartOf: { '@type': 'WebSite', '@id': WEBSITE_ID, name: 'Frontaliere Ticino', url: `${BASE_URL}/` },
 mainEntityOfPage: toUrl,
 description: `Pagina legacy reindirizzata verso ${to}`,
 inLanguage: 'it',
 });
 const html = addLegacyBridgeHead(buildCanonicalBridgePage({
 canonicalUrl: redirectCanonicalOverride.get(fromRaw) ?? `${BASE_URL}${to}`,
 pathLabel: to,
 title: 'Pagina spostata',
 description: 'Questa URL legacy ha una pagina canonica aggiornata su Frontaliere Ticino.',
 body: 'Questa URL legacy punta a una pagina aggiornata. Ti stiamo portando alla destinazione corretta; se non vieni reindirizzato, aprila qui sotto.',
 ctaLabel: 'Apri la pagina corretta',
 noindex: true,
 // The apex Worker answers this path with a real 301 whenever the origin
 // serves this stub (EDGE_LEGACY_STUB_REDIRECTS, generated from this table),
 // so the stub itself only exists for a Worker bypass. It must not compete
 // with that 301: no canonical and no hreflang, just noindex,follow + CTA.
 crossPageSignals: false,
 // Keep a browser fallback for aliases that are not intercepted by the edge.
 // It is not a substitute for an HTTP 301; edge-owned aliases are emitted
 // without this tag by addLegacyBridgeHead().
 }), from, to, ` <script type="application/ld+json">${redirectLd}</script>`);

 // Also write a flat .html twin so GitHub Pages serves it for the extension-less
 // URL too. The SPA auth-action script is stripped from the flat file, but the
 // meta-refresh is intentionally kept for bridges that still need the static
 // fallback; edge-owned aliases are already real 301s before this HTML runs.
 const flatPath = from.replace(/\/+$/, '');
 const flatFile = flatPath ? safeTargets.flatPath : undefined;
 const flatHtml = html.replace(SPA_ACTION_REDIRECT_SCRIPT, '');
 if (!writeDistPageSafely({
   distDir,
   indexPath: safeTargets.indexPath,
   html,
   flatPath: flatFile,
   flatHtml,
   overwriteFlat: true,
   urlPath: from,
   logPrefix: 'legacy-redirects',
 })) { skippedWriteErrors++; continue; }
 count++;
 }

 // Sharded accumulator (issue #2988): read the union via the store helper.
 // Job URL patterns handled exclusively by jobsSeoPagesPlugin (active + bridge + soft-landing + self-healing).
 // Writing thin compat pages for job paths is harmful: if jobsSeoPagesPlugin's flush fails,
 // the thin compat page survives and Google indexes it instead of enriched content.
 // Canton-aware: every per-canton job-board section across all 4 locales,
 // plus the TI-legacy/DE-stellenangebote/FR-emplois historical aliases.
 // Anything starting with one of these prefixes is owned by jobsSeoPagesPlugin
 // (active job, bridge, soft-landing) and must NOT be overwritten by compat HTML.
 const JOB_SECTION_PREFIXES_DATA = (() => {
 const locales: CantonLocale[] = ['it', 'en', 'de', 'fr'];
 const prefixByLocale: Record<CantonLocale, string> = { it: '', en: '/en', de: '/de', fr: '/fr' };
 const codes = Object.keys((cantonSlugFile as { cantons: Record<string, unknown> }).cantons || {});
 const out = new Set<string>();
 const legacyGermanSectionRoots = new Set<string>();
 const legacyGermanSectionPrefixes = Array.from(
  LEGACY_GERMAN_SECTION_ALIASES.keys(),
  (section) => `${prefixByLocale.de}/${section}/`,
 );
 for (const loc of locales) {
 for (const code of [...codes, '_AGGREGATE_']) {
 const section = resolveCantonSection(loc, code);
 out.add(`${prefixByLocale[loc]}/${section}/`);
 }
 }
 for (const prefix of legacyGermanSectionPrefixes) {
  out.add(prefix);
  legacyGermanSectionRoots.add(prefix.slice(0, -1));
 }
 out.add('/de/stellenangebote-tessin/');
 out.add('/fr/emplois-tessin/');
 return {
  prefixes: Array.from(out),
  legacyGermanSectionRoots,
  legacyGermanSectionPrefixes,
 };
 })();
 const JOB_SECTION_PREFIXES = JOB_SECTION_PREFIXES_DATA.prefixes;
 const LEGACY_GERMAN_SECTION_ROOTS = JOB_SECTION_PREFIXES_DATA.legacyGermanSectionRoots;
 const LEGACY_GERMAN_SECTION_PREFIXES = JOB_SECTION_PREFIXES_DATA.legacyGermanSectionPrefixes;
 const isJobPath = (p: string): boolean =>
  LEGACY_GERMAN_SECTION_ROOTS.has(p) || JOB_SECTION_PREFIXES.some(prefix => p.startsWith(prefix));
 // Stesso verdetto di `isJobPath`, O(1) per path (vedi shared/prefixMatcher.ts).
 const isJobPathFast = makeStartsWithAnyPrefix(JOB_SECTION_PREFIXES);
 const isLegacyGermanSectionPathFast = makeStartsWithAnyPrefix(LEGACY_GERMAN_SECTION_PREFIXES);
 const isCompatResolvableUnderJobPrefix = (p: string): boolean =>
  !LEGACY_GERMAN_SECTION_ROOTS.has(p)
  && !isLegacyGermanSectionPathFast(p)
  && (SEARCH_COMBO_SEGMENT_PATTERN.test(p) || JOB_BOARD_PAGINATION_PATTERN.test(p));
 let skippedJobPaths = 0;
 {
 const compatPaths = readCompatPaths(rootDir).paths;
 for (const compatPathRaw of compatPaths) {
 const from = normalize(String(compatPathRaw || ''));
 // Stessa idea: ownership e job-board sono predicati puri di `from` che, nel
 // percorso storico, vengono dopo safety check, resolver e probe su disco ma
 // portano sempre a `continue` (nessuna scrittura). `skippedJobPaths` conta
 // quindi anche i job path che prima morivano prima (solo log).
 if (earlyReject) {
   if (!shouldEmitPath(path.join(distDir, from.slice(1)), distDir)) continue;
   if (isJobPathFast(from) && !isCompatResolvableUnderJobPrefix(from)) { skippedJobPaths++; continue; }
 }
 if (isDistPathOverFilesystemLimits(from)) { skippedFilesystemLimitPaths++; continue; }
 if (!isSafeDistPath(from)) { skippedUnsafeDistPaths++; continue; }
 const articleRoute = articleRouteFromFlatPath(from);
 if (articleRoute) {
   const result = emitArticleFlatBridge(distDir, from, articleRoute.path, unshippablePrefixes, 'legacy-redirects');
   if (result === 'written') compatCount++;
   if (result === 'failed') skippedWriteErrors++;
   continue;
 }
 const safeTargets = getSafeDistPageTargets(distDir, from);
 if (!safeTargets) { skippedFilesystemLimitPaths++; continue; }
 // Apply the same ownership guard before any target-existence/fallback probe.
 if (!shouldEmitPath(path.join(distDir, from.slice(1)), distDir)) continue;
 const resolution = resolveSearchConsoleCompatTarget(String(compatPathRaw || ''));
 if (!resolution) continue;
 // Target-existence gap-fill (PR #4252 review): a self-mapped target is not always
 // unconditionally emitted (e.g. an events canton hub only exists when that canton
 // has an upcoming event THIS build — see fallbackPath doc in searchConsoleCompat.ts).
 // This plugin's closeBundle runs AFTER eventsSeoPagesPlugin's, guaranteed by the
 // `order:'post'` + `sequential:true` on the closeBundle hook above (issue #4263
 // item 4) — registration line order in vite.config.ts alone does NOT guarantee
 // this (Rollup's closeBundle is async-parallel by default), so distDir reliably
 // reflects this build's real output only because of that hook config — verify
 // before redirecting there, falling back to the resolver-provided fallbackPath (the
 // Swiss-wide events index, unconditionally emitted whenever any event exists) rather
 // than pointing a bridge page at another 404. Must run BEFORE the self-reference
 // check below, mirroring cfHot404BridgePlugin.ts's identical gap-fill: an unresolved
 // fallback can otherwise land back on `from` itself.
 // Trailing slash on `to` is wrapped with withSlash() right at assignment (not just
 // ad-hoc at the existence-check callsite) — issue #4263 item 3: EVENTS_SECTION_PATTERN's
 // match[0] happens to always include the trailing slash by regex construction today,
 // but `to` is also consumed unwrapped further below (buildCompatHtml's canonicalUrl/
 // pathLabel), so relying on that structural coincidence instead of guaranteeing it here
 // is fragile to a future resolver change. Mirrors cfHot404BridgePlugin.ts's own
 // `let to = withSlash(resolution.canonicalPath);` for the exact same consumption.
 let to = withSlash(resolution.canonicalPath);
 if (resolution.fallbackPath) {
 const targetFile = path.join(distDir, to.slice(1), 'index.html');
 if (!fs.existsSync(targetFile)) {
 to = withSlash(resolution.fallbackPath);
 // The fallback itself is not unconditionally emitted either (e.g. the
 // Swiss-wide events index is skipped when zero events exist sitewide
 // this build, not just for one canton) — verify it too, otherwise this
 // bridges to another 404 (review finding on PR #4252's re-review round).
 const fallbackFile = path.join(distDir, to.slice(1), 'index.html');
 if (!fs.existsSync(fallbackFile)) continue;
 }
 }
 // Skip self-references (normalize strips trailing slash, canonicalPath may have it)
 const fromNorm = from.replace(/\/+$/, '');
 const toNorm = to.replace(/\/+$/, '');
 if (from === '/' || fromNorm === toNorm) continue;
 // Skip job paths — handled by jobsSeoPagesPlugin with enriched content, EXCEPT
 // search-combo/pagination shapes which no plugin ever bridges (see comment above).
 if (isJobPath(from) && !isCompatResolvableUnderJobPrefix(from)) { skippedJobPaths++; continue; }
 // Same unshippable-prefix gate as the static table above. The compat store
 // is fed by Search Console, which reports the article URLs too, so this
 // loop can land on the article sections exactly like the static map can.
 if (isUnshippablePath(from, unshippablePrefixes)) { skippedUnshippable++; continue; }
 const outDir = safeTargets.directoryPath;
 // Skip if a higher-priority plugin (e.g. soft-landing pages) already generated this page
 if (fs.existsSync(path.join(outDir, 'index.html'))) continue;
 const html = buildCompatHtml(from, to, resolution.kind);
 const flatPath = from.replace(/\/+$/, '');
 const flatFile = flatPath ? safeTargets.flatPath : undefined;
 const flatHtml = html.replace(SPA_ACTION_REDIRECT_SCRIPT, '');
 if (!writeDistPageSafely({
   distDir,
   indexPath: safeTargets.indexPath,
   html,
   flatPath: flatFile,
   flatHtml,
   overwriteFlat: false,
   urlPath: from,
   logPrefix: 'legacy-redirects',
 })) { skippedWriteErrors++; continue; }
 compatCount++;
 }
 }

 const prunedBorderSitemapUrls = pruneRedirectedPageSitemap(
   path.join(distDir, 'sitemap-pages.xml'),
   new Set(BORDER_WAIT_LEGACY_REDIRECTS.keys()),
 );
 if (prunedBorderSitemapUrls > 0) {
   console.log(`\x1b[36m[legacy-redirects]\x1b[0m Removed ${prunedBorderSitemapUrls} legacy border-wait URL(s) from sitemap-pages.xml`);
 }

 if (count > 0) {
 console.log(`\x1b[36m[legacy-redirects]\x1b[0m Generated ${count} legacy redirect pages${cathedralCount > 0 ? ` (incl. ${cathedralCount} cathedral migration entries: TI-legacy URL → canton URL for jobs whose canton !== 'TI')` : ''}${articleRenameCount > 0 ? ` (incl. ${articleRenameCount} article rename bridges from ${ARTICLE_REDIRECTS_FILE})` : ''}`);
 }
 if (compatCount > 0) {
 console.log(`\x1b[36m[legacy-redirects]\x1b[0m Generated ${compatCount} Search Console compatibility pages${skippedJobPaths > 0 ? ` (skipped ${skippedJobPaths} job paths → handled by jobs plugin)` : ''}`);
 }
 // Always logged when it fires, never silently: a bridge that is not emitted
 // is a redirect that does not exist, and the table still lists it. #5327 is
 // the whole reason this line is here rather than an unremarked `continue`.
 if (skippedUnshippable > 0) {
 console.log(
 `\x1b[33m[legacy-redirects]\x1b[0m Skipped ${skippedUnshippable} bridge page(s) under BUILD_EMIT_SKIP section prefixes (${unshippablePrefixes.join(', ')}) — this build does not push those shards, so an emitted bridge there is never served. The table entries stay; only the emission is skipped.`,
 );
 }
 if (skippedUnsafeDistPaths > 0) {
 console.log(
 `\x1b[33m[legacy-redirects]\x1b[0m Skipped ${skippedUnsafeDistPaths} bridge page(s) with unsafe URL path segments before dist emission.`,
 );
 }
 if (skippedWriteErrors > 0) {
 console.log(
 `\x1b[33m[legacy-redirects]\x1b[0m Skipped ${skippedWriteErrors} bridge page(s) whose dist write failed; the remaining build continues.`,
 );
 }
 if (skippedFilesystemLimitPaths > 0) {
 console.warn(`[legacy-redirects] skipped ${skippedFilesystemLimitPaths} paths over filesystem limits`);
 }
   },
 },
 };
}
