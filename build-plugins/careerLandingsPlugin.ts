/**
 * Career quick-win SEO landings (AE-2) — Vite build plugin, template B.
 *
 * Emits 16 static HTML pages (4 IT canonicals × 4 locales). The 2026-05
 * redesign inverts the previous layout to match the mobile-first contract in
 * CLAUDE.md regola #17 (75% of traffic is mobile):
 *
 *   1. breadcrumb
 *   2. header (eyebrow · H1 · 1-line denseLede ≤120 chars)
 *   3. 3 stat tiles (per-id labels + snapshot-driven values)
 *   4. primary CTA → calculator / job-board
 *   5. featured live jobs (when applicable — concorsi + stage)
 *   6. employer grid (when applicable — agenzie + concorsi)
 *      OR curated editorial replacement (stage + contratti)
 *   7. ─── "Approfondisci" divider ───
 *   8. long-form lede + 7 H2 prose sections (existing copy)
 *   9. sources · FAQ · related · final CTAs
 *
 *   IT canonical                        EN / DE / FR variants
 *   /agenzie-del-lavoro-lugano/         /en/staffing-agencies-lugano/ …
 *   /concorsi-pubblici-lugano/          /en/public-sector-jobs-lugano/ …
 *   /stage-lugano/                      /en/internships-lugano/ …
 *   /contratti-lavoro-frontalieri/      /en/cross-border-work-contracts/ …
 *
 * Live signal comes from `careerJobsAggregate` (build-time read of
 * `data/jobs.json`). The editorial copy in `careerLandingsCopy`
 * stays unchanged — the long-form prose just moves below the divider.
 *
 * JSON-LD: BreadcrumbList + FAQPage + Article (locale-tagged).
 * Hub chrome: `{ hubKey: 'job-board', activeSubTab: 'jobs' }`.
 * Sitemap: writes `dist/sitemap-career-landings.xml`; `sitemapAliasPlugin`
 * auto-discovers it.
 *
 * Gate: `SKIP_CAREER_LANDINGS=1` fast-exits for local builds only. CI
 * (`npm run build:ci`) always exercises this plugin — exit 0 required.
 */

import { publicCompetitionsLink } from './shared/publicCompetitionsLink';
import { employerProfileHref, loadKnownEmployerProfileSlugs } from './shared/employerLinks';
import { loadArticleLinkIndex } from './shared/publishedArticleLinkIndex';
import {
  CAREER_LANDING_TOPICS,
  RELEVANT_ARTICLES_LABEL,
  renderRelevantArticlesBlock,
  selectRelevantArticles,
  type ArticleLinkIndex,
} from './shared/relevantArticleLinks';
import { reportedSalaryNote } from './shared/reportedSalaryNote';
import fs from 'node:fs';
import np from 'node:path';
import type { Plugin } from 'vite';
import { BASE_URL, MIN_INDEXABLE_WORDS, countHtmlBodyWords } from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { buildLocaleAlternateBlock } from './shared/localeAlternateBlock';
import { endOfContentMultiplexHtml } from './lib/adSlotHtml';
import { formatPageGenerationDate } from './shared/pageGenerationDate';
import { WriteCollector } from './batchWrite';
import { imageObjectLd } from '../services/seo/imageObjectLd';
import {
  CAREER_LOCALES,
  CAREER_ROUTE_IDS,
  SCHOOL_COMPETITIONS_ID,
  schoolCompetitionsLink,
  type CareerRouteId,
  buildCareerLandingPath,
  type CareerLocale,
  type CareerLandingId,
} from './careerLandingsData';
import { JOB_OFFICIAL_GAZETTE_LANDING_SLUGS } from './jobEditorialLanding';
import { buildSectorHubPath } from './shared/jobSectorPaths';
import {
  SCHOOL_COMPETITIONS_COPY, SCHOOL_COMPETITIONS_DEADLINE, SCHOOL_COMPETITIONS_OFFICIAL,
  SCHOOL_COMPETITIONS_FULL_NOTICE, SCHOOL_COMPETITIONS_PDF,
} from './schoolCompetitionsCopy';
import {
  CAREER_LANDING_COPY,
  buildCareerTemplateBCopy,
  getCareerTemplateBShell,
  getCareerCalculatorUrl,
  type CareerLandingCopy,
  type CareerTemplateBCopy,
} from './careerLandingsCopy';
import {
  aggregateCareerLandings,
  buildCareerFeaturedJobUrl,
  buildCareerJobBoardUrl,
  type CareerJobsSnapshot,
  type CareerFeaturedJob,
  type CompetitionNotice,
} from './careerJobsAggregate';
import {
  renderJobCardListHtml,
  type JobCardJob,
} from './shared/jobCardHtml';
import {
  pickEmptyState,
  pickCtaAllJobs,
} from './shared/landingMicroCopy';
import {
  renderEmployerCardListHtml,
  type EmployerCardEmployer,
} from './shared/employerCardHtml';
import {
  H1_STYLE,
  LEDE_STYLE,
  BODY_STYLE,
  H2_STYLE,
  LINK_ACCENT_STYLE,
  HERO_EYEBROW_STYLE,
  SMALL_HEADING_STYLE,
  STAT_TILE_ACCENT,
  STAT_TILE_SUCCESS,
  STAT_TILE_WARNING,
  STAT_TILE_DANGER,
  STAT_TILE_BASE,
  pickStatTileStyle,
} from './shared/seoContentTokens';
import { buildTitleWithBrand } from './shared/titleSuffix';
import { renderLandingHero, HERO_BADGES } from './shared/landingHeroPersonality';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { guardArticleJsonLdDescription } from './shared/safeTruncate';

// ── Helpers ──────────────────────────────────────────────────────

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const OG_LOCALE: Record<CareerLocale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

/**
 * Related internal links per locale. IT canonicals verified against
 * `services/router.ts` slug tables. Keeps every career landing connected to
 * the main job-board hub + salary calculator + nursing landings (cross-
 * vertical link equity).
 */
const RELATED_LINKS: Record<
  CareerLocale,
  Array<{ href: string; label: string }>
> = {
  it: [
    { href: '/cerca-lavoro-ticino/', label: 'Tutte le offerte lavoro in Ticino' },
    { href: '/cerca-lavoro-ticino/lugano/', label: 'Offerte di lavoro a Lugano' },
    { href: '/calcola-stipendio/', label: 'Calcolatore stipendio frontaliero' },
    { href: '/lavoro-infermieri-svizzera/', label: 'Lavoro infermieri in Svizzera' },
    {
      href: '/statistiche/confronta-stipendi/',
      label: 'Confronto stipendi Italia vs Svizzera',
    },
  ],
  en: [
    { href: '/en/find-jobs-ticino/', label: 'All Ticino job openings' },
    { href: '/en/find-jobs-ticino/lugano/', label: 'Jobs in Lugano' },
    { href: '/en/calculate-salary/', label: 'Cross-border salary calculator' },
    { href: '/en/nursing-jobs-switzerland/', label: 'Nursing jobs in Switzerland' },
    {
      href: '/en/statistics/compare-salaries/',
      label: 'Italy vs Switzerland salary comparison',
    },
  ],
  de: [
    { href: '/de/jobs-im-tessin/', label: 'Alle Tessin-Stellenangebote' },
    { href: '/de/jobs-im-tessin/lugano/', label: 'Stellen in Lugano' },
    { href: '/de/gehalt-berechnen/', label: 'Grenzgänger-Gehaltsrechner' },
    { href: '/de/pflegejobs-schweiz/', label: 'Pflegestellen in der Schweiz' },
    {
      href: '/de/statistiken/gehaelter-vergleichen/',
      label: 'Lohnvergleich Italien vs Schweiz',
    },
  ],
  fr: [
    { href: '/fr/trouver-emploi-tessin/', label: 'Toutes les offres Tessin' },
    { href: '/fr/trouver-emploi-tessin/lugano/', label: 'Emplois à Lugano' },
    { href: '/fr/calculer-salaire/', label: 'Calculateur salaire frontalier' },
    { href: '/fr/emplois-infirmiers-suisse/', label: 'Emplois infirmiers en Suisse' },
    {
      href: '/fr/statistiques/comparer-salaires/',
      label: 'Comparaison salaires Italie vs Suisse',
    },
  ],
};

// ── Template B renderers ─────────────────────────────────────────────────────

function toneToStyle(tone: CareerTemplateBCopy['statTile1']['tone']): string {
  switch (tone) {
    case 'success':
      return STAT_TILE_SUCCESS;
    case 'warning':
      return STAT_TILE_WARNING;
    case 'danger':
      return STAT_TILE_DANGER;
    case 'neutral':
      return STAT_TILE_BASE;
    case 'accent':
    default:
      return STAT_TILE_ACCENT;
  }
}

function renderTile(label: string, value: string, tone: CareerTemplateBCopy['statTile1']['tone']): string {
  return `<div style="${toneToStyle(tone)}">
    <div class="s-tlbl">${esc(label)}</div>
    <div class="s-tval">${esc(value)}</div>
  </div>`;
}

function renderStatTiles(
  id: CareerLandingId,
  templateB: CareerTemplateBCopy,
  snapshot: CareerJobsSnapshot,
  agencyCount: number,
  concorsiCount: number,
): string {
  // Tile 1 count source is id-deterministic — agenzie the listings of staffing agencies,
  // concorsi the open public-body listings, the rest the live jobs aggregate.
  const tile1Count =
    id === 'agenzie-lavoro-lugano'
      ? agencyCount
      : id === 'concorsi-pubblici-lugano'
        ? concorsiCount
        : snapshot.liveCount;

  const tile2Value =
    typeof templateB.statTile2.value === 'string'
      ? templateB.statTile2.value
      : templateB.statTile2.value({
          medianSalary: snapshot.medianSalaryChf,
          liveCount: snapshot.liveCount,
        });

  // Dynamic tone: tile1 tracks count (openings-style), tile3 tracks fresh.
  // tile2 is salary/accent per copy data — keep the copy-specified tone.
  const tile1DynStyle = pickStatTileStyle('openings', tile1Count);
  const tile1 = `<div style="${tile1DynStyle}">
    <div class="s-tlbl">${esc(templateB.statTile1.label)}</div>
    <div class="s-tval">${esc(templateB.statTile1.valueFromCount(tile1Count))}</div>
  </div>`;
  const tile2 = renderTile(templateB.statTile2.label, tile2Value, templateB.statTile2.tone);
  const tile3DynStyle = pickStatTileStyle('fresh', snapshot.fresh30Count);
  const tile3 = `<div style="${tile3DynStyle}">
    <div class="s-tlbl">${esc(templateB.statTile3.label)}</div>
    <div class="s-tval">${esc(templateB.statTile3.valueFromFresh(snapshot.fresh30Count))}</div>
  </div>`;

  return `<div class="s-XENO3U">${tile1}${tile2}${tile3}</div>`;
}

const ALL_INTERNSHIPS_LABEL: Record<CareerLocale, string> = {
  it: 'Tutte le offerte di stage in Ticino',
  en: 'All internships in Ticino',
  de: 'Alle Praktika im Tessin',
  fr: 'Tous les stages au Tessin',
};

/** «See all ads»: the hub that lists them when there is one, else the job board. */
function buildCareerAllJobsUrl(id: CareerLandingId, locale: CareerLocale): string {
  return id === 'stage-lugano' ? buildSectorHubPath(locale, 'stage') : buildCareerJobBoardUrl(locale);
}

function renderFeaturedJobs(
  id: CareerLandingId,
  locale: CareerLocale,
  snapshot: CareerJobsSnapshot,
  templateB: CareerTemplateBCopy,
): string {
  const shell = getCareerTemplateBShell(locale);
  const title = templateB.featuredJobsTitle ?? shell.featuredJobsTitle;
  const subtitle = templateB.featuredJobsSubtitle?.trim();
  const subtitleHtml = subtitle
    ? `<p class="s-H1Nmvo">${esc(subtitle)}</p>`
    : '';
  const items = snapshot.featured.map((j) => ({
    job: {
      id: j.id,
      slug: j.slug,
      title: j.title,
      titleByLocale: j.titleByLocale,
      company: j.company,
      companyKey: j.companyKey ?? undefined,
      companyDomain: j.companyDomain ?? undefined,
      addressLocality: j.addressLocality ?? j.city,
      canton: j.canton ?? undefined,
      contract: j.contract ?? undefined,
      salaryMin: j.salaryMin,
      salaryMax: j.salaryMax,
      salarySource: j.salarySource,
      currency: j.currency,
      postingDateSource: j.postingDateSource,
      datePosted: j.datePosted ?? undefined,
      postedDate: j.postedDate,
      firstSeenAt: j.firstSeenAt,
      url: j.url ?? undefined,
    } satisfies JobCardJob,
    href: buildCareerFeaturedJobUrl(j, locale),
  }));
  const emptyHtml = `<p class="s-card" style="color:var(--color-subtle);font-size:14px;margin:0">${esc(pickEmptyState(id, locale))}</p>`;
  const listHtml = renderJobCardListHtml(items, {
    locale,
    emptyStateHtml: emptyHtml,
  });
  const ctaHref = buildCareerAllJobsUrl(id, locale);
  // The agencies' own listings have no list page: the link opens the whole
  // board, so it must not promise their count.
  const ctaLabel = id !== 'agenzie-lavoro-lugano' && snapshot.featured.length > 0 && snapshot.liveCount > 0
    ? pickCtaAllJobs(id, locale, snapshot.liveCount)
    : shell.featuredJobsCtaAll(id === 'agenzie-lavoro-lugano' ? 0 : snapshot.liveCount);
  return `<section class="s-KZc0LQ">
    <h2 class="s-8dKmAe">${esc(title)}</h2>
    ${subtitleHtml}
    ${listHtml}
    ${snapshot.featured.length > 0 ? `<a href="${esc(ctaHref)}" style="${LINK_ACCENT_STYLE};font-weight:700;font-size:15px;display:inline-flex;align-items:center;min-height:44px;padding:8px 0;margin-top:14px">${esc(ctaLabel)}</a>` : ''}
  </section>`;
}

function renderEmployerGrid(
  snapshot: CareerJobsSnapshot,
  templateB: CareerTemplateBCopy,
  locale: CareerLocale,
  profileSlugs?: ReadonlySet<string>,
): string {
  const employers = snapshot.topEmployers;
  if (employers.length === 0) return '';
  const shell = getCareerTemplateBShell(locale);
  const title = templateB.employerGridTitle ?? shell.employerGridTitle;

  const items = employers.map((e) => ({
    employer: {
      name: e.name,
      openings: e.count ?? undefined,
    } satisfies EmployerCardEmployer,
    href: employerProfileHref(e.name, locale, profileSlugs) ?? buildCareerJobBoardUrl(locale),
  }));

  const listHtml = renderEmployerCardListHtml(items, {
    locale,
    variant: 'compact',
  });

  return `<section class="s-KZc0LQ">
    <h2 class="s-8dKmAe">${esc(title)}</h2>
    ${listHtml}
  </section>`;
}

/** Exported for unit tests — builds minimal copy and delegates to renderEmployerGrid. */
export function renderCareerEmployerGridForTest(
  id: CareerLandingId,
  locale: CareerLocale,
  snapshot: { topEmployers: ReadonlyArray<{ name: string; count: number }> },
): string {
  const templateB = buildCareerTemplateBCopy(locale, id, {
    liveCount: snapshot.topEmployers.length,
    fresh30Count: 0,
    medianSalary: null,
    agencyCount: 0,
    concorsiCount: 0,
  });
  return renderEmployerGrid(snapshot as CareerJobsSnapshot, templateB, locale);
}

function renderEmployerGridReplacement(text: string): string {
  return `<section class="s-card" style="margin:0 0 28px;max-width:860px">
    <p class="s-0kQbve">${esc(text)}</p>
  </section>`;
}

function renderApprofondisciDivider(label: string): string {
  return `<div class="s-7V0OIo" role="separator" aria-label="${esc(label)}">
    <span class="s-EIg6N7" aria-hidden="true"></span>
    <span class="cl-divider-mark" aria-hidden="true">🧭</span>
    <span style="${SMALL_HEADING_STYLE};margin:0">${esc(label)}</span>
    <span class="s-EIg6N7" aria-hidden="true"></span>
  </div>`;
}

// ── Long-form (below-the-fold) renderers ─────────────────────────────────────

interface RenderResult {
  urlPath: string;
  html: string;
  wordCount: number;
}

function renderSection(title: string, paragraphs: string[]): string {
  const ps = paragraphs
    .map((p) => `<p style="${BODY_STYLE}">${esc(p)}</p>`)
    .join('');
  return `<section class="s-KZc0LQ"><h2 style="${H2_STYLE}">${esc(title)}</h2>${ps}</section>`;
}

function renderFaqBlock(faqs: CareerLandingCopy['faqs']): string {
  return faqs
    .map(
      (f) => `
      <details class="s-card" style="margin:0 0 10px;border-radius:12px">
        <summary class="s-ZAbW3N">${esc(f.question)}</summary>
        <p class="s-XXXebZ">${esc(f.answer)}</p>
      </details>`,
    )
    .join('');
}

// F6.3c: published article index for relevance-based reverse links (null = no block).
let articleLinkIndex: ArticleLinkIndex | null = null;

function renderRelevantArticles(locale: CareerLocale, id: CareerRouteId): string {
  const topic = CAREER_LANDING_TOPICS[id];
  if (!articleLinkIndex || !topic) return '';
  const selected = selectRelevantArticles(articleLinkIndex, {
    locale, canton: 'TI', groups: topic.groups, keywords: topic.keywords,
  });
  return renderRelevantArticlesBlock(selected, RELEVANT_ARTICLES_LABEL[locale], {
    sectionClass: 's-KZc0LQ', headingStyle: H2_STYLE, listClass: 's-Bidr8Y', itemClass: 's-Pkexk_',
    linkStyle: LINK_ACCENT_STYLE,
  }, esc);
}

/** First related link of the two landings that share a topic with another page. */
const TOPIC_LINK: Partial<Record<CareerLandingId, (locale: CareerLocale) => { href: string; label: string }>> = {
  'concorsi-pubblici-lugano': schoolCompetitionsLink,
  'stage-lugano': (locale) => ({ href: buildCareerAllJobsUrl('stage-lugano', locale), label: ALL_INTERNSHIPS_LABEL[locale] }),
};

function renderRelatedLinks(locale: CareerLocale, label: string, id: CareerLandingId): string {
  const topicLink = TOPIC_LINK[id]?.(locale);
  const links = topicLink ? [topicLink, ...RELATED_LINKS[locale]] : RELATED_LINKS[locale];
  const items = links
    .map(
      (l) =>
        `<li class="s-Pkexk_"><a href="${esc(l.href)}" style="${LINK_ACCENT_STYLE}">${esc(l.label)}</a></li>`,
    )
    .join('');
  return `<section class="s-KZc0LQ"><h2 style="${H2_STYLE}">${esc(label)}</h2><ul class="s-Bidr8Y">${items}</ul></section>`;
}

function renderSources(sources: CareerLandingCopy['sources'], label: string): string {
  const items = sources
    .map(
      (s) =>
        `<li class="s-FakRZl"><a href="${esc(s.href)}" rel="noopener" style="${LINK_ACCENT_STYLE}">${esc(s.label)}</a></li>`,
    )
    .join('');
  return `<section class="s-KZc0LQ"><h2 style="${H2_STYLE}">${esc(label)}</h2><ul class="s-T1AdGR">${items}</ul></section>`;
}

const COMPETITION_LABELS: Record<CareerLocale, {
  entities: string;
  fetched: string;
  unknown: string;
  notice: string;
  verify: string;
  none: string;
  unverified: string;
  unverifiedIntro: string;
  role: string;
  employer: string;
  deadline: string;
  seeNotice: string;
  seen: string;
  link: string;
  source: string;
}> = {
  it: { entities: 'Enti nel campione', fetched: 'Dati acquisiti', unknown: 'data non disponibile', notice: 'Bandi aperti degli enti pubblici', verify: 'Annunci rilevati sulla fonte negli ultimi 7 giorni e con scadenza non passata. Verifica sempre il bando prima di candidarti.', none: 'Nessun annuncio verificato negli ultimi 7 giorni: controlla le fonti ufficiali.', unverified: 'Ultimo elenco disponibile, non aggiornato', unverifiedIntro: 'Queste fonti non sono state rilette negli ultimi 7 giorni: i bandi potrebbero essere chiusi.', role: 'Posizione', employer: 'Ente', deadline: 'Scadenza', seeNotice: 'vedi bando', seen: 'Rilevato il', link: 'Fonte', source: 'Fonte ufficiale' },
  en: { entities: 'Sampled employers', fetched: 'Data collected', unknown: 'date unavailable', notice: 'Open public-sector notices', verify: 'Listings seen on their source in the last 7 days whose deadline has not passed. Always check the notice before applying.', none: 'No listing has been verified in the last 7 days: check the official sources.', unverified: 'Last available list, out of date', unverifiedIntro: 'These sources have not been read again in the last 7 days: the notices may be closed.', role: 'Position', employer: 'Employer', deadline: 'Deadline', seeNotice: 'see notice', seen: 'Last seen', link: 'Source', source: 'Official source' },
  de: { entities: 'Erfasste Arbeitgeber', fetched: 'Daten abgerufen', unknown: 'Datum unbekannt', notice: 'Offene Ausschreibungen öffentlicher Arbeitgeber', verify: 'In den letzten 7 Tagen an der Quelle erfasste Stellen, deren Frist nicht abgelaufen ist. Vor der Bewerbung immer die Ausschreibung prüfen.', none: 'In den letzten 7 Tagen wurde keine Stelle bestätigt: bitte die offiziellen Quellen prüfen.', unverified: 'Letzte verfügbare Liste, nicht aktuell', unverifiedIntro: 'Diese Quellen wurden seit über 7 Tagen nicht neu gelesen: Die Ausschreibungen können geschlossen sein.', role: 'Stelle', employer: 'Arbeitgeber', deadline: 'Frist', seeNotice: 'siehe Ausschreibung', seen: 'Erfasst am', link: 'Quelle', source: 'Offizielle Quelle' },
  fr: { entities: 'Employeurs observés', fetched: 'Données acquises', unknown: 'date indisponible', notice: 'Avis ouverts des employeurs publics', verify: 'Annonces relevées à la source ces 7 derniers jours, dont l’échéance n’est pas passée. Vérifiez toujours l’avis avant de postuler.', none: 'Aucune annonce n’a été vérifiée ces 7 derniers jours : consultez les sources officielles.', unverified: 'Dernière liste disponible, non actualisée', unverifiedIntro: 'Ces sources n’ont pas été relues depuis plus de 7 jours : les avis peuvent être clos.', role: 'Poste', employer: 'Employeur', deadline: 'Échéance', seeNotice: 'voir l’avis', seen: 'Relevé le', link: 'Source', source: 'Source officielle' },
};

function formatCompetitionDate(date: string, locale: CareerLocale): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!match) return date;
  const [, year, month, day] = match;
  return locale === 'en' ? `${month}/${day}/${year}` : `${day}.${month}.${year}`;
}

const LONG_DATE_LOCALE: Record<CareerLocale, string> = { it: 'it-CH', en: 'en-GB', de: 'de-CH', fr: 'fr-CH' };

function formatLongDate(isoDay: string, locale: CareerLocale): string {
  return new Intl.DateTimeFormat(LONG_DATE_LOCALE[locale], { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${isoDay}T00:00:00Z`));
}

function renderCompetitionTable(
  locale: CareerLocale,
  notices: readonly CompetitionNotice[],
  { showSeen = false }: { showSeen?: boolean } = {},
): string {
  const labels = COMPETITION_LABELS[locale];
  const rows = notices.map((notice) => {
    const title = esc(notice.titleByLocale?.[locale] || notice.title || '—');
    const role = notice.slug
      ? `<a href="${esc(buildCareerFeaturedJobUrl({ slug: notice.slug, slugByLocale: notice.slugByLocale ?? {} }, locale))}" style="${LINK_ACCENT_STYLE}">${title}</a>`
      : title;
    const deadline = notice.deadline ? formatCompetitionDate(notice.deadline, locale) : labels.seeNotice;
    const seen = showSeen ? `<td>${esc(notice.verifiedOn ? formatCompetitionDate(notice.verifiedOn, locale) : labels.unknown)}</td>` : '';
    const source = notice.url && /^https:\/\//.test(notice.url)
      ? `<a href="${esc(notice.url)}" target="_blank" rel="noopener noreferrer">${esc(labels.source)}</a>`
      : '—';
    return `<tr><td>${role}</td><td>${esc(notice.organization || '—')}</td><td>${esc(deadline)}</td>${seen}<td>${source}</td></tr>`;
  }).join('');
  const heads = [labels.role, labels.employer, labels.deadline, ...(showSeen ? [labels.seen] : []), labels.link];
  return `<div class="overflow-x-auto"><table class="w-full text-sm"><thead><tr>${heads.map((head) => `<th>${esc(head)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** Title, snippet and listing tables, all built from the same notice records. */
export function buildCompetitionSummary(locale: CareerLocale, snapshot: CareerJobsSnapshot) {
  const labels = COMPETITION_LABELS[locale];
  const n = snapshot.liveCount;
  const bodies = snapshot.employerCount ?? 0;
  const copy = {
    it: n ? { title: `Concorsi pubblici Ticino e Lugano: ${n} bandi e scadenze`, lede: `${n} annunci di enti pubblici a Lugano e in Ticino; requisiti e scadenze nelle fonti ufficiali.`, count: `${n} annunci ${bodies > 1 ? `di ${bodies} enti ` : ''}pubblici a Lugano e in Ticino.` } : { title: 'Concorsi pubblici Ticino e Lugano: bandi e scadenze', lede: 'Bandi di enti pubblici a Lugano e in Ticino; requisiti e scadenze nelle fonti ufficiali.', count: 'Concorsi pubblici a Lugano e in Ticino.' },
    en: n ? { title: `Lugano and Ticino: ${n} public-sector jobs`, lede: `${n} public-sector listings in Lugano and Ticino; requirements and deadlines in official notices.`, count: `${n} public-sector jobs ${bodies > 1 ? `at ${bodies} employers ` : ''}in Lugano and Ticino.` } : { title: 'Lugano and Ticino public-sector jobs', lede: 'Public-sector notices in Lugano and Ticino; requirements and deadlines in official notices.', count: 'Public-sector jobs in Lugano and Ticino.' },
    de: n ? { title: `Lugano und Tessin: ${n} öffentliche Stellen`, lede: `${n} öffentliche Stellen in Lugano und im Tessin; Anforderungen und Fristen in den offiziellen Ausschreibungen.`, count: `${n} öffentliche Stellen ${bodies > 1 ? `bei ${bodies} Arbeitgebern ` : ''}in Lugano und im Tessin.` } : { title: 'Öffentliche Stellen in Lugano und im Tessin', lede: 'Öffentliche Stellen in Lugano und im Tessin; Anforderungen und Fristen in den offiziellen Ausschreibungen.', count: 'Öffentliche Stellen in Lugano und im Tessin.' },
    fr: n ? { title: `Lugano et Tessin : ${n} emplois publics`, lede: `${n} annonces publiques à Lugano et au Tessin ; conditions et échéances dans les avis officiels.`, count: `${n} emplois publics ${bodies > 1 ? `chez ${bodies} employeurs ` : ''}à Lugano et au Tessin.` } : { title: 'Emplois publics à Lugano et au Tessin', lede: 'Annonces publiques à Lugano et au Tessin ; conditions et échéances dans les avis officiels.', count: 'Emplois publics à Lugano et au Tessin.' },
  }[locale];
  const notices = snapshot.competitionNotices ?? [];
  const unverified = snapshot.unverifiedNotices ?? [];
  const nextDeadline = notices.map((notice) => notice.deadline)
    .filter((date): date is string => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)).sort()[0];
  const deadlineText = nextDeadline && formatLongDate(nextDeadline, locale);
  const deadlineSnippet = ({
    it: deadlineText ? `Prossima scadenza: ${deadlineText}; verifica il bando ufficiale.` : 'Scadenze e requisiti nei bandi ufficiali.',
    en: deadlineText ? `Next deadline: ${deadlineText}; check the official notice.` : 'Deadlines and requirements in official notices.',
    de: deadlineText ? `Nächste Frist: ${deadlineText}; offizielle Ausschreibung prüfen.` : 'Fristen und Anforderungen in offiziellen Ausschreibungen.',
    fr: deadlineText ? `Prochaine échéance : ${deadlineText} ; vérifiez l’avis officiel.` : 'Échéances et conditions dans les avis officiels.',
  })[locale];
  const entities = snapshot.topEmployers.slice(0, 2).map((employer) => employer.name).join(', ');
  const stamp = snapshot.dataCollectedAt ? formatCompetitionDate(snapshot.dataCollectedAt, locale) : labels.unknown;
  const section = (heading: string, intro: string, table: string) =>
    `<section class="s-KZc0LQ"><h2 style="${H2_STYLE}">${esc(heading)}</h2><p>${esc(intro)}</p>${table}</section>`;
  const html = `<p class="text-sm text-muted">${esc(labels.fetched)}: ${esc(stamp)}${entities ? ` · ${esc(labels.entities)}: ${esc(entities)}` : ''}</p>
    ${notices.length
      ? section(labels.notice, labels.verify, renderCompetitionTable(locale, notices))
      : `<p class="s-card">${esc(labels.none)}</p>`}
    ${unverified.length ? section(labels.unverified, labels.unverifiedIntro, renderCompetitionTable(locale, unverified, { showSeen: true })) : ''}`;
  return { title: copy.title, description: `${copy.count} ${deadlineSnippet}`, lede: copy.lede, html };
}

// ── Page assembly ────────────────────────────────────────────────────────────

function renderPage(opts: {
  locale: CareerLocale;
  id: CareerLandingId;
  dateStamp: string;
  distDir?: string;
  snapshot: CareerJobsSnapshot;
  profileSlugs?: ReadonlySet<string>;
  agencyCount: number;
  concorsiCount: number;
  /**
   * Locales whose page for THIS landing id the build will actually write.
   * The `MIN_INDEXABLE_WORDS` floor below is evaluated per locale, so it can
   * drop DE while keeping IT — and an hreflang block built from the full
   * `CAREER_LOCALES` list would then advertise a page nothing wrote (the
   * #5114 class). Pass 1 of the caller's two-pass render supplies the default
   * empty set: it only needs `wordCount`, computed from the body and thus
   * independent of the hreflang block.
   */
  eligibleLocales?: ReadonlySet<string>;
}): RenderResult {
  const { locale, id, dateStamp, distDir, snapshot, agencyCount, concorsiCount } = opts;
  const eligibleLocales = opts.eligibleLocales ?? new Set<string>();
  const copy = { ...CAREER_LANDING_COPY[locale][id] };
  const shell = getCareerTemplateBShell(locale);
  const templateB = buildCareerTemplateBCopy(locale, id, {
    liveCount: snapshot.liveCount,
    fresh30Count: snapshot.fresh30Count,
    medianSalary: snapshot.medianSalaryChf,
    agencyCount,
    concorsiCount,
  });
  const competitionSummary = id === 'concorsi-pubblici-lugano' ? buildCompetitionSummary(locale, snapshot) : null;
  if (competitionSummary) {
    copy.title = competitionSummary.title;
    copy.h1 = ({ it: 'Concorsi pubblici a Lugano e in Ticino', en: 'Public-sector jobs in Lugano and Ticino', de: 'Öffentliche Stellen in Lugano und im Tessin', fr: 'Emplois publics à Lugano et au Tessin' })[locale];
    copy.description = competitionSummary.description;
    copy.lede = competitionSummary.lede;
    templateB.denseLede = competitionSummary.lede;
  }
  const urlPath = buildCareerLandingPath(locale, id);
  const canonicalUrl = `${BASE_URL}${urlPath}`;
  // The newest listing crawl is the source for Article.dateModified. Use the
  // same timestamp in the visible page date so readers see the date attached
  // to the data they are evaluating, rather than only the build timestamp.
  const visibleDateStamp = id === 'concorsi-pubblici-lugano' && snapshot.dataCollectedAt
    ? snapshot.dataCollectedAt.slice(0, 10)
    : dateStamp;

  // Hreflang (4 locales + x-default), emitted only when every locale's page
  // for this landing id is actually written this build — otherwise nothing,
  // since a partial set trades audit-hreflang's [missingTarget] for [tooFew]
  // (#5114).
  const alternates = buildLocaleAlternateBlock({
    eligibleLocales,
    hrefFor: (alt) => `${BASE_URL}${buildCareerLandingPath(alt, id)}`,
    indent: '    ',
  });

  const homeUrl = locale === 'it' ? `${BASE_URL}/` : `${BASE_URL}/${locale}/`;
  const jobBoardUrl = `${BASE_URL}${buildCareerJobBoardUrl(locale)}`;
  const primaryCtaUrl = `${BASE_URL}${templateB.primaryCtaHref}`;

  // The simulator / calculator URL is also referenced by the bottom CTAs.
  const calculatorUrl = `${BASE_URL}${getCareerCalculatorUrl(locale)}`;

  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: copy.breadcrumbHome, item: homeUrl },
      { '@type': 'ListItem', position: 2, name: copy.breadcrumbJobs, item: jobBoardUrl },
      { '@type': 'ListItem', position: 3, name: copy.h1, item: canonicalUrl },
    ],
  });

  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: locale,
    mainEntity: copy.faqs.map((f) => ({
      '@type': 'Question',
      name: f.question,
      acceptedAnswer: { '@type': 'Answer', text: f.answer },
    })),
  });

  const articleLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    headline: copy.h1,
    description: guardArticleJsonLdDescription(copy.description),
    image: `${BASE_URL}/og-image.png`,
    inLanguage: locale,
    url: canonicalUrl,
    ...(id === 'concorsi-pubblici-lugano' && snapshot.dataCollectedAt
      ? { dateModified: snapshot.dataCollectedAt } : {}),
    author: { '@type': 'Organization', '@id': `${BASE_URL}/#organization`, name: 'Frontaliere Ticino', url: `${BASE_URL}/` },
    publisher: {
      '@type': 'Organization',
      '@id': `${BASE_URL}/#organization`,
      name: 'Frontaliere Ticino',
      url: `${BASE_URL}/`,
      logo: imageObjectLd({
        url: `${BASE_URL}/icons/icon-512x512.png`,
        width: 512,
        height: 512,
      }),
    },
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl },
  });

  // ── Template B header → above-the-fold ─────────────────────────────────
  // Nothing verified (every source unread): no "0 open competitions" headline.
  const noVerifiedCompetitions = Boolean(competitionSummary) && snapshot.liveCount === 0;
  const statTilesHtml = noVerifiedCompetitions
    ? ''
    : `<div class="seo-fade-in">${renderStatTiles(id, templateB, snapshot, agencyCount, concorsiCount)}</div>`;

  const primaryCtaHtml = `<div class="s-KZc0LQ"><a href="${esc(primaryCtaUrl)}" class="s-cta">${esc(templateB.primaryCtaLabel)} →</a></div>`;

  const featuredHtml = templateB.showFeaturedJobs
    ? renderFeaturedJobs(id, locale, snapshot, templateB)
    : '';

  const employerHtml = templateB.showEmployerGrid
    ? renderEmployerGrid(snapshot, templateB, locale, opts.profileSlugs)
    : templateB.employerGridReplacement
      ? renderEmployerGridReplacement(templateB.employerGridReplacement)
      : '';

  const dividerHtml = renderApprofondisciDivider(shell.approfondisciHeading);

  // ── Below-the-fold prose (legacy) ──────────────────────────────────────
  const sectionsHtml = copy.sections
    .map((s) => renderSection(s.title, s.paragraphs))
    .join('');
  const faqHtml = renderFaqBlock(copy.faqs);
  const relatedHtml = renderRelevantArticles(locale, id) + renderRelatedLinks(locale, copy.relatedLabel, id);
  const sourcesHtml = renderSources(copy.sources, copy.sourcesLabel);

  const body = `
    <nav class="s-bcr">
      <a href="${esc(homeUrl)}" class="s-bcl">${esc(copy.breadcrumbHome)}</a>
      <span> / </span>
      <a href="${esc(jobBoardUrl)}" class="s-bcl">${esc(copy.breadcrumbJobs)}</a>
      <span> / </span>
      <span>${esc(copy.h1)}</span>
    </nav>
    ${id in HERO_BADGES && !noVerifiedCompetitions
      ? renderLandingHero(id, locale, {
          openings: snapshot.liveCount,
          // Salary provenance is explained alongside the sample statistic below.
        }, copy.h1, templateB.denseLede)
      : `<header class="s-YcUNX5">
      <p style="${HERO_EYEBROW_STYLE}">${esc(templateB.eyebrow ?? '')}</p>
      <h1 style="${H1_STYLE}">${esc(copy.h1)}</h1>
      <p style="${LEDE_STYLE}">${esc(templateB.denseLede)}</p>
    </header>`}
    <p class="text-sm font-medium text-accent mt-1">${esc(formatPageGenerationDate(visibleDateStamp, locale))}</p>
    ${competitionSummary ? competitionSummary.html : ''}
    ${statTilesHtml}
    ${id === 'stage-lugano' || id === 'contratti-lavoro-frontalieri' ? reportedSalaryNote(locale, snapshot.reportedSalary) : ''}
    ${primaryCtaHtml}
    ${featuredHtml}
    ${employerHtml}
    ${dividerHtml}
    ${sectionsHtml}
    <section class="s-KZc0LQ">
      <h2 style="${H2_STYLE}">${esc(copy.faqTitle)}</h2>
      ${faqHtml}
    </section>
    ${sourcesHtml}
    ${relatedHtml}
    <section class="s-p1QaOi">
      <a href="${esc(jobBoardUrl)}" class="s-cta">${esc(copy.ctaJobs)}</a>
      <a class="s-eXgANZ" href="${esc(calculatorUrl)}">${esc(copy.ctaSimulator)}</a>
    </section>
    <section class="s-GCEyQg" aria-label="${esc(copy.h1)}">
      <p class="s-y8VKoI">${esc(copy.lede)}</p>
    </section>`;

  const wordCount = countHtmlBodyWords(body);
  // buildSeoPageHtml supplies the single crawler-facing
  // `<main class="seo-static-content">`; keep the layout class on a neutral
  // wrapper so career landings do not nest a second main landmark.
  const bodyHtml = `<div class="s-xzWvwM cl-fun">${body}${endOfContentMultiplexHtml({ indexable: wordCount >= MIN_INDEXABLE_WORDS, contentHtml: body })}</div>`;

  const html = buildSeoPageHtml({
    locale,
    title: buildTitleWithBrand(copy.title),
    description: copy.description,
    canonicalUrl,
    robots: wordCount >= MIN_INDEXABLE_WORDS ? 'index,follow' : 'noindex,follow',
    ogType: 'article',
    ogLocale: OG_LOCALE[locale],
    hreflangHtml: alternates,
    jsonLdScripts: [breadcrumbLd, faqLd, articleLd],
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'job-board', activeSubTab: 'jobs' },
  });

  return { urlPath, html, wordCount };
}

/** Exported to exercise both sides of the cutoff without a full site build. */
export function renderSchoolCompetitions(
  locale: CareerLocale,
  now: Date,
  eligibleLocales: ReadonlySet<string> = new Set(CAREER_LOCALES),
  distDir?: string,
): RenderResult {
  const copy = SCHOOL_COMPETITIONS_COPY[locale];
  const closed = now.getTime() >= Date.parse(SCHOOL_COMPETITIONS_DEADLINE);
  const title = closed ? copy.closedTitle : copy.openTitle;
  const urlPath = buildCareerLandingPath(locale, SCHOOL_COMPETITIONS_ID);
  const canonicalUrl = `${BASE_URL}${urlPath}`;
  const homeUrl = locale === 'it' ? '/' : `/${locale}/`;
  const jobBoardUrl = buildCareerJobBoardUrl(locale);
  const gazetteUrl = `${jobBoardUrl}${JOB_OFFICIAL_GAZETTE_LANDING_SLUGS[locale]}/`;
  const guide = publicCompetitionsLink(locale);
  const navigationCopy = CAREER_LANDING_COPY[locale]['concorsi-pubblici-lugano'];
  const breadcrumbs = [
    { label: navigationCopy.breadcrumbHome, href: homeUrl },
    { label: navigationCopy.breadcrumbJobs, href: jobBoardUrl },
    { label: schoolCompetitionsLink(locale).label, href: urlPath },
  ];

  const closedStatus = `<p class="text-lg">${esc(copy.closed)}</p><p class="mt-2">${esc(copy.next)}</p>`;
  const openStatus = `<p class="text-lg"><time datetime="${SCHOOL_COMPETITIONS_DEADLINE}">${esc(copy.deadline)}</time></p>`;
  const description = closed
    ? `${copy.closed} ${copy.official}.`
    : `${copy.deadline}. ${copy.official}.`;

  // Cached HTML can outlive the cutoff. Update the visible status in place
  // even for a tab left open, while the next build refreshes crawler metadata.
  const liveStatus = closed ? '' : `
    <template id="school-competitions-closed" data-title="${esc(copy.closedTitle)}">${closedStatus}</template>
    <script>
    (() => {
      const status = document.getElementById('school-competitions-status');
      const template = document.getElementById('school-competitions-closed');
      const heading = document.getElementById('school-competitions-heading');
      const time = status.querySelector('time');
      let timeout;
      function updateStatus() {
        window.clearTimeout(timeout);
        const remaining = Date.parse(time.dateTime) - Date.now();
        if (remaining > 0) {
          timeout = window.setTimeout(updateStatus, Math.min(remaining, 2147483647));
          return;
        }
        heading.textContent = template.dataset.title;
        status.replaceChildren(template.content.cloneNode(true));
        window.removeEventListener('pageshow', onPageShow);
      }
      function onPageShow(event) {
        if (event.persisted) updateStatus();
      }
      window.addEventListener('pageshow', onPageShow);
      updateStatus();
    })();
    </script>`;

  const body = `
    <nav class="s-bcr" aria-label="${esc(navigationCopy.breadcrumbJobs)}">
      <a class="s-bcl" href="${homeUrl}">${esc(breadcrumbs[0].label)}</a>
      <span> / </span>
      <a class="s-bcl" href="${jobBoardUrl}">${esc(breadcrumbs[1].label)}</a>
      <span> / </span>
      <span aria-current="page">${esc(breadcrumbs[2].label)}</span>
    </nav>
    <header class="s-YcUNX5">
      <h1 id="school-competitions-heading" style="${H1_STYLE}">${esc(title)}</h1>
      <div id="school-competitions-status" aria-live="polite">${closed ? closedStatus : openStatus}</div>
    </header>
    <div class="s-KZc0LQ">
      <a class="s-cta" href="${SCHOOL_COMPETITIONS_OFFICIAL}">${esc(copy.official)}</a>
      <p class="mt-3"><a class="underline" href="${gazetteUrl}">${esc(copy.gazette)}</a></p>
      <p class="mt-3"><a class="underline" href="${guide.href}">${esc(guide.label)}</a></p>
    </div>
    <div class="s-KZc0LQ space-y-4">
      <p>${esc(copy.categories)}</p>
      <p>${esc(copy.duration)}</p>
      <p>${esc(copy.apply)}</p>
    </div>
    <ul class="s-KZc0LQ space-y-2">
      <li><a class="underline" href="${SCHOOL_COMPETITIONS_FULL_NOTICE}">${esc(copy.fullNotice)}</a></li>
      <li><a class="underline" href="${SCHOOL_COMPETITIONS_PDF}">${esc(copy.pdf)}</a></li>
    </ul>
    ${renderRelevantArticles(locale, SCHOOL_COMPETITIONS_ID)}`;
  const wordCount = countHtmlBodyWords(body);
  const html = buildSeoPageHtml({
    locale,
    title: buildTitleWithBrand(title),
    description,
    canonicalUrl,
    robots: 'index,follow',
    ogType: 'website',
    ogLocale: OG_LOCALE[locale],
    hreflangHtml: buildLocaleAlternateBlock({
      eligibleLocales,
      hrefFor: (alt) => `${BASE_URL}${buildCareerLandingPath(alt, SCHOOL_COMPETITIONS_ID)}`,
    }),
    jsonLdScripts: [inlineScriptJson({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: breadcrumbs.map(({ label, href }, index) => ({
        '@type': 'ListItem', position: index + 1, name: label, item: `${BASE_URL}${href}`,
      })),
    })],
    bodyHtml: `<div class="s-xzWvwM cl-fun">${body}${endOfContentMultiplexHtml({
      indexable: wordCount >= MIN_INDEXABLE_WORDS, contentHtml: body,
    })}${liveStatus}</div>`,
    distDir,
    hubChrome: { hubKey: 'job-board', activeSubTab: 'jobs' },
  });
  return { urlPath, html, wordCount };
}

// ── Sitemap ───────────────────────────────────────────────────────

function buildSitemapXml(
  entries: Array<{ canonical: string; alternates: string[] }>,
  today: string,
): string {
  const urls = entries
    .map(({ canonical, alternates }) => {
      const alts = alternates
        .map(
          (a) =>
            `    <xhtml:link rel="alternate" hreflang="${a.split('|')[0]}" href="${a.split('|').slice(1).join('|')}" />`,
        )
        .join('\n');
      return `  <url>\n    <loc>${BASE_URL}${canonical}</loc>\n${alts}\n    <changefreq>monthly</changefreq>\n    <priority>0.7</priority>\n  </url>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls}\n</urlset>\n`;
}

function patchSitemapIndex(distDir: string, dateStamp: string): void {
  const indexPath = np.join(distDir, 'sitemap.xml');
  if (!fs.existsSync(indexPath)) return;
  try {
    let idx = fs.readFileSync(indexPath, 'utf-8');
    if (!idx.includes('sitemap-career-landings.xml')) {
      idx = idx.replace(
        '</sitemapindex>',
        `  <sitemap>\n    <loc>${BASE_URL}/sitemap-career-landings.xml</loc>\n    <lastmod>${dateStamp}</lastmod>\n  </sitemap>\n</sitemapindex>`,
      );
    } else {
      idx = idx.replace(
        /(<loc>https:\/\/frontaliereticino\.ch\/sitemap-career-landings\.xml<\/loc>\s*<lastmod>)\d{4}-\d{2}-\d{2}(<\/lastmod>)/,
        `$1${dateStamp}$2`,
      );
    }
    fs.writeFileSync(indexPath, idx, 'utf-8');
  } catch (err) {
    console.warn('[career-landings] failed to patch sitemap index', err);
  }
}

// ── Plugin entry ──────────────────────────────────────────────────

export function careerLandingsPlugin(rootDir: string): Plugin {
  return {
    name: 'career-landings',
    apply: 'build',
    async closeBundle() {
      if (process.env.SKIP_CAREER_LANDINGS === '1') {
        console.log(
          '\x1b[33m[career-landings]\x1b[0m Skipped (SKIP_CAREER_LANDINGS=1)',
        );
        return;
      }

      const distDir = np.resolve(rootDir, 'dist');
      if (!fs.existsSync(distDir)) return;

      const now = new Date();
      const dateStamp = now.toISOString().slice(0, 10);

      articleLinkIndex = await loadArticleLinkIndex();

      // Aggregate live signal once per build (module-level cached).
      const snapshots = aggregateCareerLandings(rootDir);
      const profileSlugs = loadKnownEmployerProfileSlugs(rootDir);
      const agencyCount = snapshots['agenzie-lavoro-lugano'].liveCount;
      const concorsiCount = snapshots['concorsi-pubblici-lugano'].liveCount;

      const collector = new WriteCollector({
        distDir,
        pluginName: 'careerLandingsPlugin',
      });
      const sitemapEntries: Array<{
        canonical: string;
        alternates: string[];
      }> = [];

      let pagesWritten = 0;
      let thinSkipped = 0;

      for (const id of CAREER_ROUTE_IDS) {
        const render = (locale: CareerLocale, eligibleLocales?: ReadonlySet<string>) =>
          id === SCHOOL_COMPETITIONS_ID
            ? renderSchoolCompetitions(locale, now, eligibleLocales, distDir)
            : renderPage({
                locale, id, dateStamp, distDir, snapshot: snapshots[id], profileSlugs,
                agencyCount, concorsiCount, eligibleLocales,
              });
        // ── Pass 1: which locales clear the indexability floor for this id? ──
        // The floor is per-locale AND per-landing-id, so it can drop DE while
        // keeping IT on the same id. Settling the set BEFORE any page is
        // rendered for real is what makes it impossible to advertise a landing
        // that never gets written (#5114 class). `wordCount` is derived from
        // the body alone, so this pass is unaffected by the empty hreflang
        // block it renders with.
        const eligibleLocales = new Set<string>(
          CAREER_LOCALES.filter(
            (alt) =>
              render(alt).wordCount >= MIN_INDEXABLE_WORDS,
          ),
        );

        // Sitemap alternates track the same set: an ineligible locale has no
        // page, so advertising it would point the crawler at a 404.
        const alternates = CAREER_LOCALES.filter((alt) => eligibleLocales.has(alt)).map(
          (alt) => `${alt}|${BASE_URL}${buildCareerLandingPath(alt, id)}`,
        );
        if (eligibleLocales.has('it')) {
          alternates.push(
            `x-default|${BASE_URL}${buildCareerLandingPath('it', id)}`,
          );
        }

        let itWasWritten = false;

        // ── Pass 2: render for real, with the settled alternate set ─────────
        for (const locale of CAREER_LOCALES) {
          const rendered = render(locale, eligibleLocales);

          if (rendered.wordCount < MIN_INDEXABLE_WORDS) {
            thinSkipped++;
            console.warn(
              `\x1b[33m[career-landings]\x1b[0m ${locale}/${id} below MIN_INDEXABLE_WORDS (${rendered.wordCount}) — skipping`,
            );
            continue;
          }

          const indexPath = np.join(distDir, rendered.urlPath, 'index.html');
          const flatPath = np.join(
            distDir,
            rendered.urlPath.replace(/\/+$/, '') + '.html',
          );
          collector.add(indexPath, rendered.html);
          collector.add(flatPath, rendered.html);

          // Per-locale push (#3499): each locale that was actually written
          // gets its own <url> entry, sharing the group's IT-anchored
          // alternates, so non-IT pages survive
          // sanitizeSitemapHreflangReciprocity instead of being
          // referenced-but-never-listed. Non-IT pushes require the IT
          // anchor itself to have been written this run (CAREER_LOCALES
          // starts with 'it', so itWasWritten is settled before en/de/fr) —
          // an unconditional push would leave a dangling IT alternate when
          // the IT render is itself thin-skipped above.
          if (locale === 'it') {
            itWasWritten = true;
            sitemapEntries.push({ canonical: rendered.urlPath, alternates });
          } else if (itWasWritten) {
            sitemapEntries.push({ canonical: rendered.urlPath, alternates });
          }

          pagesWritten++;
        }
      }

      if (sitemapEntries.length > 0) {
        try {
          const xml = buildSitemapXml(sitemapEntries, dateStamp);
          fs.mkdirSync(distDir, { recursive: true });
          const sitemapPath = np.join(distDir, 'sitemap-career-landings.xml');
          fs.writeFileSync(sitemapPath, xml, 'utf-8');
        } catch (err) {
          console.warn(
            '\x1b[33m[career-landings]\x1b[0m sitemap write failed:',
            err,
          );
        }
      }

      const t0 = Date.now();
      const written = await collector.flush();
      console.log(
        `\x1b[36m[career-landings]\x1b[0m Generated ${pagesWritten} pages (${thinSkipped} skipped as thin) — flushed ${written} files in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
      );

      // Always-run: patch sitemap.xml index lastmod (regenerated each build).
      if (fs.existsSync(np.join(distDir, 'sitemap-career-landings.xml'))) {
        try {
          patchSitemapIndex(distDir, dateStamp);
        } catch (err) {
          console.warn(
            '\x1b[33m[career-landings]\x1b[0m sitemap-index patch failed:',
            err,
          );
        }
      }
    },
  };
}

// Test-only export: allows tests/build-plugins/job-card-canonical-adoption.test.ts
// to verify the migrated renderer emits canonical job-card markers.
export function renderCareerFeaturedJobsForTest(
  id: CareerLandingId,
  locale: CareerLocale,
  snapshot: CareerJobsSnapshot,
): string {
  const templateB = buildCareerTemplateBCopy(locale, id, {
    liveCount: snapshot.liveCount,
    fresh30Count: snapshot.fresh30Count,
    medianSalary: snapshot.medianSalaryChf,
    agencyCount: 0,
    concorsiCount: 0,
  });
  return renderFeaturedJobs(id, locale, snapshot, templateB);
}

/** Public renderer seam used to verify visible statistics and provenance. */
export { renderPage as renderCareerPageForTest };
