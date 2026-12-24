// expiredArchiveIndex.ts
//
// BFS-1 (issue #20660 / #20953): an archive of the expired jobs that
// `sitemap-jobs-expired-*` lists, reachable from the language home page.
//
// Why. After F4 the expired-jobs sitemap lists ~89k EN/DE/FR URLs that nothing
// links (1.25 % are reachable from `/`, 0 of 30 sampled ones with Search
// Console impressions). The archive gives them a path of depth 4:
//   `/` (0) -> `/en/` (1) -> archive index (2) -> archive page (3) -> job (4).
//
// What this module owns (pure, no I/O, light imports: the SPA router imports
// the path helpers):
//   - the membership rule (`expiredSitemapClusterLocales`): exactly the
//     languages `buildExpiredSitemapClusterEntries` writes a `<loc>` for on the
//     same input (the test compares the two outputs). The caller then takes the
//     former addresses of a closed job out of the sitemap only
//     (`expiredJobAddressLocales`, 2026-12-24): the archive keeps linking them;
//   - the plan: rows -> groups by canton + expiry month -> pages of at most
//     250 links, with STABLE urls (a job never changes group; inside a group
//     the order is oldest expiry first, so a new expiry appends to the last
//     page instead of shifting the first one);
//   - the bridge domain: every canton x month of the window, so a group that
//     empties keeps a `noindex,follow` page at the same URL instead of a 404;
//   - the copy (4 locales, IT included even if not emitted) and the bodies.
//
// What it does NOT own: the decision of WHICH job is listed (F4:
// `expiredJobSitemapPolicy.ts` + the Search Console evidence, evaluated by
// jobsSeoPagesPlugin inside the build of each language) and any file I/O
// (`expiredArchiveIndexPlugin.ts`).

import type { AlternateLocale, LocaleClusterClaimDecision } from './localeAlternateBlock';

export type ExpiredArchiveLocale = 'en' | 'de' | 'fr';
export type ExpiredArchiveCopyLocale = 'it' | ExpiredArchiveLocale;

/** Languages with an archive: the ones whose expired `<loc>` F4 narrows by demand. */
export const EXPIRED_ARCHIVE_LOCALES: readonly ExpiredArchiveLocale[] = ['en', 'de', 'fr'];

/** At most this many job links on one archive page. */
export const EXPIRED_ARCHIVE_PAGE_SIZE = 250;

/**
 * First month of the bridge window. An emptied canton x month group keeps a
 * `noindex,follow` page at its URL from here to the current month; the expired
 * dataset has no material volume before March 2026.
 */
export const EXPIRED_ARCHIVE_FIRST_MONTH = '2026-03';

/** Canton key of a job whose canton is unknown (URL-safe, language neutral). */
export const EXPIRED_ARCHIVE_OTHER_CANTON = 'ch';

export const EXPIRED_ARCHIVE_SLUG: Readonly<Record<ExpiredArchiveCopyLocale, string>> = {
  it: 'archivio-annunci-scaduti',
  en: 'expired-jobs-archive',
  de: 'archiv-abgelaufene-stellen',
  fr: 'archives-offres-expirees',
};

/** Path segment of page N >= 2 of a group (`page-2`, `seite-2`). */
const PAGE_SEGMENT: Readonly<Record<ExpiredArchiveCopyLocale, string>> = {
  it: 'pagina',
  en: 'page',
  de: 'seite',
  fr: 'page',
};

/** Month segment of a job without a recorded expiry date. */
const UNDATED_SEGMENT: Readonly<Record<ExpiredArchiveCopyLocale, string>> = {
  it: 'senza-data',
  en: 'undated',
  de: 'ohne-datum',
  fr: 'sans-date',
};

const LOCALE_PREFIX: Readonly<Record<ExpiredArchiveCopyLocale, string>> = {
  it: '',
  en: '/en',
  de: '/de',
  fr: '/fr',
};

const MONTH_KEY_RE = /^\d{4}-(?:0[1-9]|1[0-2])$/u;

// ── Membership ────────────────────────────────────────────────────────────

/**
 * Languages of ONE expired job that get an archive row: the locales with a
 * path, still unclaimed by this cluster, that F4 keeps. The sitemap lists the
 * same ones minus former addresses (`expiredJobAddressLocales`).
 * Same three conditions, in the same terms, as `buildExpiredSitemapClusterEntries`
 * (`localeAlternateBlock.ts`); tests/expired-archive-index.test.ts asserts the
 * two agree on the same inputs.
 */
export function expiredSitemapClusterLocales(
  paths: Readonly<Partial<Record<AlternateLocale, string>>>,
  claim: Pick<LocaleClusterClaimDecision, 'unclaimedLocales'>,
  keptLocales: ReadonlySet<AlternateLocale>,
): AlternateLocale[] {
  return (['it', 'en', 'de', 'fr'] as const).filter((locale) => Boolean(paths[locale])
    && claim.unclaimedLocales.has(locale)
    && keptLocales.has(locale));
}

/** One job of the archive, as handed over by jobsSeoPagesPlugin. */
export interface ExpiredArchiveRow {
  /** Canonical site-relative path of the job page, leading and trailing slash. */
  readonly path: string;
  readonly title: string;
  readonly company: string;
  readonly location: string;
  /** Canton group code (`ZH`, `BASILEA`, ...), or '' / the aggregate key when unknown. */
  readonly canton: string;
  /** ISO timestamp of the expiry, '' when not recorded. */
  readonly expiredAt: string;
}

// ── Paths ─────────────────────────────────────────────────────────────────

export function expiredArchiveIndexPath(locale: ExpiredArchiveCopyLocale): string {
  return `${LOCALE_PREFIX[locale]}/${EXPIRED_ARCHIVE_SLUG[locale]}/`;
}

export function expiredArchiveGroupPath(
  locale: ExpiredArchiveCopyLocale,
  canton: string,
  month: string,
  page = 1,
): string {
  const base = `${expiredArchiveIndexPath(locale)}${canton}/${month}/`;
  return page > 1 ? `${base}${PAGE_SEGMENT[locale]}-${page}/` : base;
}

/** Canton URL key of a job: lower-case group code, or `ch` when unknown. */
export function expiredArchiveCantonKey(canton: string): string {
  const key = String(canton || '').trim().toLowerCase();
  return /^[a-z]{2,16}$/u.test(key) ? key : EXPIRED_ARCHIVE_OTHER_CANTON;
}

/** `2026-11` for an ISO timestamp, or the locale's undated segment. */
export function expiredArchiveMonthKey(expiredAt: string, locale: ExpiredArchiveCopyLocale): string {
  const ms = Date.parse(String(expiredAt || ''));
  if (!Number.isFinite(ms)) return UNDATED_SEGMENT[locale];
  return new Date(ms).toISOString().slice(0, 7);
}

const ARCHIVE_PATH_RE = (() => {
  const slugs = Object.values(EXPIRED_ARCHIVE_SLUG).join('|');
  return new RegExp(`^(?:/(en|de|fr))?/(${slugs})((?:/[a-z0-9-]+){0,3})/?$`, 'u');
})();

export interface ParsedExpiredArchivePath {
  readonly locale: ExpiredArchiveCopyLocale;
  readonly kind: 'index' | 'group';
  /** Lower-case canton key and month segment of a group path. */
  readonly canton?: string;
  readonly month?: string;
  /** Page number of a group path (1 when the path has no `page-N` segment). */
  readonly page?: number;
}

/**
 * Structural parse of an archive URL path (any case, with or without the
 * trailing slash). Does not know which groups exist: the bridge domain makes
 * every canton x month of the window a live URL, and the router only needs to
 * know that the static HTML owns the path.
 */
export function parseExpiredArchivePath(pathname: string): ParsedExpiredArchivePath | null {
  const normalized = String(pathname || '').split(/[?#]/u, 1)[0].toLowerCase();
  const match = ARCHIVE_PATH_RE.exec(normalized);
  if (!match) return null;
  const locale = (match[1] ?? 'it') as ExpiredArchiveCopyLocale;
  if (EXPIRED_ARCHIVE_SLUG[locale] !== match[2]) return null;
  const rest = match[3].split('/').filter(Boolean);
  if (rest.length === 0) return { locale, kind: 'index' };
  if (rest.length === 1) return null;
  const [canton, month, pageSegment] = rest;
  if (!/^[a-z]{2,16}$/u.test(canton)) return null;
  if (!MONTH_KEY_RE.test(month) && month !== UNDATED_SEGMENT[locale]) return null;
  if (pageSegment !== undefined && !new RegExp(`^${PAGE_SEGMENT[locale]}-(?:[2-9]|[1-9]\\d+)$`, 'u').test(pageSegment)) return null;
  const page = pageSegment === undefined ? 1 : Number(pageSegment.slice(pageSegment.lastIndexOf('-') + 1));
  return { locale, kind: 'group', canton, month, page };
}

export function isExpiredArchivePath(pathname: string): boolean {
  return parseExpiredArchivePath(pathname) !== null;
}

/**
 * The guaranteed domain: the URLs the archive promises at EVERY build, that is
 * the ones the emitter always writes and the Search Console compat self-maps.
 * It is the index and page 1 of every (canton, dated month) of the bridge
 * window `firstMonth`..current month, each a full page or a `noindex,follow`
 * bridge. Not in it: `page-N` (the last page of a group can disappear) and the
 * undated group (a bridge exists only for dated months, so an empty undated
 * group has no page). `cantonKeys` are lower-case URL keys, `ch` included.
 *
 * `expiredArchiveGuaranteedDomain` enumerates it and
 * `isExpiredArchiveGuaranteedPath` is its membership test: one definition for
 * the emitter (which asserts it is emitted) and the compat (which self-maps it).
 */
export function isExpiredArchiveGuaranteedPath(
  pathname: string,
  cantonKeys: ReadonlySet<string>,
  nowMs: number = Date.now(),
  firstMonth: string = EXPIRED_ARCHIVE_FIRST_MONTH,
): boolean {
  const parsed = parseExpiredArchivePath(pathname);
  if (!parsed) return false;
  if (parsed.kind === 'index') return true;
  if (!parsed.canton || !cantonKeys.has(parsed.canton) || parsed.page !== 1) return false;
  const month = String(parsed.month);
  if (!MONTH_KEY_RE.test(month)) return false;
  return month >= firstMonth && month <= new Date(nowMs).toISOString().slice(0, 7);
}

export function expiredArchiveGuaranteedDomain(
  locale: ExpiredArchiveLocale,
  cantonKeys: readonly string[],
  nowMs: number = Date.now(),
  firstMonth: string = EXPIRED_ARCHIVE_FIRST_MONTH,
): string[] {
  const cantons = [...new Set([...cantonKeys.map((key) => expiredArchiveCantonKey(key)), EXPIRED_ARCHIVE_OTHER_CANTON])].sort();
  const months = expiredArchiveMonthWindow(firstMonth, new Date(nowMs).toISOString().slice(0, 7));
  return [
    expiredArchiveIndexPath(locale),
    ...cantons.flatMap((canton) => months.map((month) => expiredArchiveGroupPath(locale, canton, month))),
  ];
}

// ── Plan ──────────────────────────────────────────────────────────────────

export interface ExpiredArchivePage {
  readonly path: string;
  readonly page: number;
  readonly rows: readonly ExpiredArchiveRow[];
}

export interface ExpiredArchiveGroup {
  readonly canton: string;
  readonly month: string;
  readonly pages: readonly ExpiredArchivePage[];
  readonly rowCount: number;
}

export interface ExpiredArchiveBridge {
  readonly path: string;
  readonly canton: string;
  readonly month: string;
}

export interface ExpiredArchivePlan {
  readonly locale: ExpiredArchiveLocale;
  readonly indexPath: string;
  readonly groups: readonly ExpiredArchiveGroup[];
  /** Canton x month groups of the window with no job today: `noindex,follow` at the same URL. */
  readonly bridges: readonly ExpiredArchiveBridge[];
  readonly pageCount: number;
  readonly rowCount: number;
}

/** Months `from`..`to` inclusive (`YYYY-MM`), oldest first. */
export function expiredArchiveMonthWindow(from: string, to: string): string[] {
  if (!MONTH_KEY_RE.test(from) || !MONTH_KEY_RE.test(to) || from > to) return [];
  const months: string[] = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  for (;;) {
    const key = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
    if (key > to) break;
    months.push(key);
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  return months;
}

export interface PlanExpiredArchiveOptions {
  /** URL keys (lower-case) of every canton that can own a bridge. */
  readonly cantonKeys: readonly string[];
  readonly nowMs: number;
  readonly pageSize?: number;
  readonly firstMonth?: string;
}

/**
 * Group the rows of one language into pages.
 *
 * Every job lands on EXACTLY one page: rows are de-duplicated on their path,
 * grouped by (canton, expiry month) and cut into pages of `pageSize` in
 * (expiredAt, path) order. Both keys are properties of the job, so a job never
 * moves to another group; a later expiry appends to the last page of its month.
 */
export function planExpiredArchive(
  locale: ExpiredArchiveLocale,
  rows: readonly ExpiredArchiveRow[],
  options: PlanExpiredArchiveOptions,
): ExpiredArchivePlan {
  const pageSize = Math.max(1, Math.floor(options.pageSize ?? EXPIRED_ARCHIVE_PAGE_SIZE));
  const byGroup = new Map<string, { canton: string; month: string; rows: ExpiredArchiveRow[] }>();
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.path || seen.has(row.path)) continue;
    seen.add(row.path);
    const canton = expiredArchiveCantonKey(row.canton);
    const month = expiredArchiveMonthKey(row.expiredAt, locale);
    const key = `${canton}/${month}`;
    const group = byGroup.get(key);
    if (group) group.rows.push(row);
    else byGroup.set(key, { canton, month, rows: [row] });
  }

  const groups: ExpiredArchiveGroup[] = [];
  let pageCount = 0;
  let rowCount = 0;
  for (const group of [...byGroup.values()].sort((a, b) => a.canton.localeCompare(b.canton) || a.month.localeCompare(b.month))) {
    const ordered = group.rows.slice().sort((a, b) =>
      String(a.expiredAt).localeCompare(String(b.expiredAt)) || a.path.localeCompare(b.path));
    const pages: ExpiredArchivePage[] = [];
    for (let at = 0, page = 1; at < ordered.length; at += pageSize, page += 1) {
      pages.push({
        path: expiredArchiveGroupPath(locale, group.canton, group.month, page),
        page,
        rows: ordered.slice(at, at + pageSize),
      });
    }
    groups.push({ canton: group.canton, month: group.month, pages, rowCount: ordered.length });
    pageCount += pages.length;
    rowCount += ordered.length;
  }

  const currentMonth = new Date(options.nowMs).toISOString().slice(0, 7);
  const bridges: ExpiredArchiveBridge[] = [];
  const cantons = [...new Set([...options.cantonKeys.map((key) => expiredArchiveCantonKey(key)), EXPIRED_ARCHIVE_OTHER_CANTON])].sort();
  for (const canton of cantons) {
    for (const month of expiredArchiveMonthWindow(options.firstMonth ?? EXPIRED_ARCHIVE_FIRST_MONTH, currentMonth)) {
      if (byGroup.has(`${canton}/${month}`)) continue;
      bridges.push({ path: expiredArchiveGroupPath(locale, canton, month), canton, month });
    }
  }

  return { locale, indexPath: expiredArchiveIndexPath(locale), groups, bridges, pageCount, rowCount };
}

/**
 * The plan of the build that OWNS the language's pages, built on the rows whose
 * page that build really serves (index,follow, self-canonical: the dist-truth
 * check the job sitemaps go through). `rows` are every row of the F4 rule: the
 * main build, which cannot see these pages, lists the URLs of the full plan in
 * the archive sitemap. A URL of the full plan that has no real page here (its
 * rows were all filtered out, or it was a page-N beyond the last) keeps its URL
 * as a `noindex,follow` bridge, so no listed URL is ever a 404.
 */
export function planExpiredArchiveServed(
  locale: ExpiredArchiveLocale,
  rows: readonly ExpiredArchiveRow[],
  servedPaths: ReadonlySet<string>,
  options: PlanExpiredArchiveOptions,
): { plan: ExpiredArchivePlan; full: ExpiredArchivePlan; lostPaths: string[] } {
  const full = planExpiredArchive(locale, rows, options);
  const served = planExpiredArchive(locale, rows.filter((row) => servedPaths.has(row.path)), options);
  const live = new Set<string>([
    served.indexPath,
    ...served.groups.flatMap((group) => group.pages.map((page) => page.path)),
    ...served.bridges.map((bridge) => bridge.path),
  ]);
  const lost: ExpiredArchiveBridge[] = [];
  for (const group of full.groups) {
    for (const page of group.pages) {
      if (!live.has(page.path)) lost.push({ path: page.path, canton: group.canton, month: group.month });
    }
  }
  return {
    plan: { ...served, bridges: [...served.bridges, ...lost] },
    full,
    lostPaths: lost.map((bridge) => bridge.path),
  };
}

/**
 * Languages the expired sitemap lists but the archive has no row for: the
 * handoff from the producer was lost or empty. Pure, so a test can pin it.
 * `sitemapLocs` are the `<loc>` of `sitemap-jobs-expired*.xml`.
 */
export function expiredArchiveHandoffGaps(
  sitemapLocs: Iterable<string>,
  rowsByLocale: Readonly<Record<string, readonly unknown[] | undefined>> | null,
): ExpiredArchiveLocale[] {
  const listed = new Set<ExpiredArchiveLocale>();
  for (const loc of sitemapLocs) {
    let pathname = '';
    try { pathname = new URL(loc).pathname; } catch { continue; }
    for (const locale of EXPIRED_ARCHIVE_LOCALES) {
      if (pathname.startsWith(`/${locale}/`)) listed.add(locale);
    }
  }
  return [...listed].filter((locale) => (rowsByLocale?.[locale]?.length ?? 0) === 0).sort();
}

/** Every URL the language's archive sitemap lists: the index and each group page. */
export function expiredArchiveSitemapPaths(plan: ExpiredArchivePlan): string[] {
  if (plan.pageCount === 0) return [];
  return [plan.indexPath, ...plan.groups.flatMap((group) => group.pages.map((page) => page.path))];
}

/** Every URL a plan emits as a file: the index, each real page and each bridge. */
export function expiredArchiveEmittedPaths(plan: ExpiredArchivePlan): string[] {
  return [
    plan.indexPath,
    ...plan.groups.flatMap((group) => group.pages.map((page) => page.path)),
    ...plan.bridges.map((bridge) => bridge.path),
  ];
}

export function renderExpiredArchiveSitemap(
  paths: readonly string[],
  baseUrl: string,
  lastmod: string,
): string {
  const origin = baseUrl.replace(/\/+$/u, '');
  const entries = paths.map((path) =>
    `  <url>\n    <loc>${origin}${path}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.3</priority>\n  </url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join('\n')}\n</urlset>\n`;
}

/** File name of the per-language archive sitemap (auto-listed by sitemapAliasPlugin). */
export function expiredArchiveSitemapFile(locale: ExpiredArchiveLocale): string {
  return `sitemap-expired-archive-${locale}.xml`;
}

// ── Reachability (used by the tests as the depth oracle) ──────────────────

/** Site-relative links of the home -> index -> pages -> jobs chain, as a mini graph. */
export function expiredArchiveLinkGraph(
  plan: ExpiredArchivePlan,
  homePath: string,
): Map<string, string[]> {
  const graph = new Map<string, string[]>();
  graph.set(homePath, [plan.indexPath]);
  graph.set(plan.indexPath, plan.groups.flatMap((group) => group.pages.map((page) => page.path)));
  for (const group of plan.groups) {
    for (const page of group.pages) graph.set(page.path, page.rows.map((row) => row.path));
  }
  return graph;
}

// ── Copy ──────────────────────────────────────────────────────────────────

interface ArchiveCopy {
  readonly home: string;
  readonly archive: string;
  readonly otherCanton: string;
  readonly undated: string;
  readonly indexTitle: string;
  readonly indexH1: string;
  readonly indexLede: (jobs: number) => string;
  readonly indexNote: string;
  readonly indexGroupLine: (jobs: number) => string;
  readonly groupTitle: (canton: string, month: string) => string;
  readonly groupH1: (canton: string, month: string) => string;
  readonly groupLede: (canton: string, month: string, jobs: number) => string;
  readonly groupNote: string;
  readonly pageWord: string;
  readonly expiredOn: string;
  readonly pagesLabel: string;
  readonly previous: string;
  readonly next: string;
  readonly backToIndex: string;
  readonly liveJobs: string;
  readonly bridgeLede: (canton: string, month: string) => string;
  readonly homeLinkLabel: string;
  readonly homeLinkNote: string;
}

const COPY: Readonly<Record<ExpiredArchiveCopyLocale, ArchiveCopy>> = {
  it: {
    home: 'Home',
    archive: 'Archivio annunci scaduti',
    otherCanton: 'Svizzera, cantone non indicato',
    undated: 'senza data',
    indexTitle: 'Archivio degli annunci di lavoro scaduti',
    indexH1: 'Annunci di lavoro scaduti in Svizzera',
    indexLede: (jobs) => `Archivio degli annunci di lavoro non più aperti, raccolti per cantone e per mese di scadenza (${jobs} in totale). Ogni scheda resta online come archivio: titolo, datore di lavoro, luogo e data di chiusura.`,
    indexNote: 'Cerchi un posto ancora aperto? Le offerte attive sono nella bacheca principale. L’archivio serve a controllare una candidatura già inviata o a capire quali ruoli ricorrono.',
    indexGroupLine: (jobs) => `Annunci: ${jobs}`,
    groupTitle: (canton, month) => `${canton}: annunci scaduti, ${month}`,
    groupH1: (canton, month) => `Annunci archiviati: ${canton}, ${month}`,
    groupLede: (canton, month, jobs) => `Annunci di lavoro di ${canton} scaduti nel periodo: ${month} (${jobs} in totale). Le schede restano online come archivio: per ciascuna trovi titolo, datore di lavoro, luogo e data di chiusura. Per i posti ancora aperti usa la bacheca delle offerte attive.`,
    groupNote: 'L’elenco è ordinato dalla scadenza più vecchia alla più recente; i nuovi annunci scaduti si aggiungono in fondo.',
    pageWord: 'pagina',
    expiredOn: 'scaduto il',
    pagesLabel: 'Pagine dell’elenco',
    previous: 'Pagina precedente',
    next: 'Pagina successiva',
    backToIndex: 'Torna all’archivio',
    liveJobs: 'Vedi le offerte attive',
    bridgeLede: (canton, month) => `Per ${canton} non ci sono annunci scaduti archiviati a ${month}. L’elenco completo dell’archivio, per cantone e per mese, è nella pagina principale.`,
    homeLinkLabel: 'Archivio degli annunci scaduti',
    homeLinkNote: 'Annunci non più aperti, per cantone e mese',
  },
  en: {
    home: 'Home',
    archive: 'Expired jobs archive',
    otherCanton: 'Switzerland, canton not stated',
    undated: 'undated',
    indexTitle: 'Expired job postings archive',
    indexH1: 'Expired job openings in Switzerland',
    indexLede: (jobs) => `Archive of job postings that are no longer open, grouped by canton and by month of expiry (${jobs} in total). Each page stays online as a record: title, employer, place and closing date.`,
    indexNote: 'Looking for a position that is still open? Live openings are on the main job board. The archive helps you check an application you already sent or see which roles come back.',
    indexGroupLine: (jobs) => `Postings: ${jobs}`,
    groupTitle: (canton, month) => `${canton}: expired jobs, ${month}`,
    groupH1: (canton, month) => `Archived job openings: ${canton}, ${month}`,
    groupLede: (canton, month, jobs) => `Job postings in ${canton} that expired in the period: ${month} (${jobs} in total). The pages stay online as a record: for each one you see the title, the employer, the place and the closing date. For positions that are still open, use the live job board.`,
    groupNote: 'The list runs from the oldest expiry to the newest; newly expired postings are added at the end.',
    pageWord: 'page',
    expiredOn: 'expired on',
    pagesLabel: 'Pages of this list',
    previous: 'Previous page',
    next: 'Next page',
    backToIndex: 'Back to the archive',
    liveJobs: 'See live openings',
    bridgeLede: (canton, month) => `There are no archived postings for ${canton} in ${month}. The full archive, by canton and by month, is on the main archive page.`,
    homeLinkLabel: 'Expired jobs archive',
    homeLinkNote: 'Past openings, by canton and month',
  },
  de: {
    home: 'Startseite',
    archive: 'Archiv abgelaufener Stellen',
    otherCanton: 'Schweiz, Kanton nicht angegeben',
    undated: 'ohne Datum',
    indexTitle: 'Archiv abgelaufener Stellenangebote',
    indexH1: 'Abgelaufene Stellenangebote in der Schweiz',
    indexLede: (jobs) => `Archiv der Stellenangebote, die nicht mehr offen sind, geordnet nach Kanton und Ablaufmonat (${jobs} insgesamt). Jede Seite bleibt als Nachweis online: Titel, Arbeitgeber, Ort und Datum des Ablaufs.`,
    indexNote: 'Sie suchen eine Stelle, die noch offen ist? Die aktuellen Stellen finden Sie in der Jobbörse. Das Archiv hilft, eine bereits gesendete Bewerbung zu prüfen oder wiederkehrende Rollen zu erkennen.',
    indexGroupLine: (jobs) => `Stellen: ${jobs}`,
    groupTitle: (canton, month) => `${canton}: abgelaufene Stellen, ${month}`,
    groupH1: (canton, month) => `Archivierte Stellenangebote: ${canton}, ${month}`,
    groupLede: (canton, month, jobs) => `Stellenangebote aus ${canton}, die im Zeitraum ${month} abgelaufen sind (${jobs} insgesamt). Die Seiten bleiben als Nachweis online: zu jeder Stelle sehen Sie Titel, Arbeitgeber, Ort und Datum des Ablaufs. Für noch offene Stellen nutzen Sie die aktuelle Jobbörse.`,
    groupNote: 'Die Liste läuft vom ältesten zum jüngsten Ablauf; neu abgelaufene Stellen kommen am Ende hinzu.',
    pageWord: 'Seite',
    expiredOn: 'abgelaufen am',
    pagesLabel: 'Seiten dieser Liste',
    previous: 'Vorherige Seite',
    next: 'Nächste Seite',
    backToIndex: 'Zurück zum Archiv',
    liveJobs: 'Aktuelle Stellen ansehen',
    bridgeLede: (canton, month) => `Für ${canton} sind im ${month} keine Stellenangebote archiviert. Das vollständige Archiv nach Kanton und Monat finden Sie auf der Hauptseite des Archivs.`,
    homeLinkLabel: 'Archiv abgelaufener Stellen',
    homeLinkNote: 'Frühere Stellen, nach Kanton und Monat',
  },
  fr: {
    home: 'Accueil',
    archive: 'Archives des offres expirées',
    otherCanton: 'Suisse, canton non précisé',
    undated: 'sans date',
    indexTitle: 'Archives des offres d’emploi expirées',
    indexH1: 'Offres d’emploi expirées en Suisse',
    indexLede: (jobs) => `Archives des offres d’emploi qui ne sont plus ouvertes, classées par canton et par mois d’expiration (${jobs} au total). Chaque page reste en ligne comme trace : titre, employeur, lieu et date de clôture.`,
    indexNote: 'Vous cherchez un poste encore ouvert ? Les offres actives sont sur le tableau principal. Les archives servent à vérifier une candidature déjà envoyée ou à voir quels postes reviennent.',
    indexGroupLine: (jobs) => `Offres : ${jobs}`,
    groupTitle: (canton, month) => `${canton} : offres expirées, ${month}`,
    groupH1: (canton, month) => `Offres d’emploi archivées : ${canton}, ${month}`,
    groupLede: (canton, month, jobs) => `Offres d’emploi de ${canton} expirées pendant la période : ${month} (${jobs} au total). Les pages restent en ligne comme trace : pour chacune vous voyez le titre, l’employeur, le lieu et la date de clôture. Pour les postes encore ouverts, utilisez le tableau des offres actives.`,
    groupNote: 'La liste va de l’expiration la plus ancienne à la plus récente ; les offres qui expirent s’ajoutent à la fin.',
    pageWord: 'page',
    expiredOn: 'expirée le',
    pagesLabel: 'Pages de cette liste',
    previous: 'Page précédente',
    next: 'Page suivante',
    backToIndex: 'Retour aux archives',
    liveJobs: 'Voir les offres actives',
    bridgeLede: (canton, month) => `Aucune offre n’est archivée pour ${canton} en ${month}. Les archives complètes, par canton et par mois, sont sur la page principale.`,
    homeLinkLabel: 'Archives des offres expirées',
    homeLinkNote: 'Offres passées, par canton et par mois',
  },
};

/** Visible label of the home-page link, per locale (IT included although not emitted). */
export function expiredArchiveHomeLinkCopy(locale: ExpiredArchiveCopyLocale): { label: string; note: string } {
  return { label: COPY[locale].homeLinkLabel, note: COPY[locale].homeLinkNote };
}

// ── Rendering ─────────────────────────────────────────────────────────────

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const INTL_LOCALE: Readonly<Record<ExpiredArchiveCopyLocale, string>> = {
  it: 'it-CH',
  en: 'en-GB',
  de: 'de-CH',
  fr: 'fr-CH',
};

const monthFormatters = new Map<string, Intl.DateTimeFormat>();

/** `novembre 2026`, or the locale's undated label, for a month segment. */
export function expiredArchiveMonthLabel(month: string, locale: ExpiredArchiveCopyLocale): string {
  if (!MONTH_KEY_RE.test(month)) return COPY[locale].undated;
  let formatter = monthFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(INTL_LOCALE[locale], { month: 'long', year: 'numeric', timeZone: 'UTC' });
    monthFormatters.set(locale, formatter);
  }
  return formatter.format(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1));
}

export type ExpiredArchiveCantonLabel = (cantonKey: string, locale: ExpiredArchiveCopyLocale) => string;

function cantonLabelOf(cantonKey: string, locale: ExpiredArchiveCopyLocale, labelFor: ExpiredArchiveCantonLabel): string {
  if (cantonKey === EXPIRED_ARCHIVE_OTHER_CANTON) return COPY[locale].otherCanton;
  return labelFor(cantonKey, locale) || cantonKey.toUpperCase();
}

export interface ExpiredArchivePageMeta {
  readonly title: string;
  readonly h1: string;
  readonly description: string;
  readonly robots: 'index,follow' | 'noindex,follow';
  readonly path: string;
  readonly bodyHtml: string;
  readonly breadcrumb: ReadonlyArray<{ readonly name: string; readonly path: string }>;
}

const BREADCRUMB_CLASS = 'mb-4 text-sm text-muted';
const LINK_CLASS = 'text-link hover:text-link-hover';
const CARD_CLASS = 'rounded-md border border-edge bg-surface p-5';

function breadcrumbHtml(items: ReadonlyArray<{ name: string; path?: string }>): string {
  const parts = items.map((item) => item.path
    ? `<a class="${LINK_CLASS}" href="${esc(item.path)}">${esc(item.name)}</a>`
    : `<span>${esc(item.name)}</span>`);
  return `<nav class="${BREADCRUMB_CLASS}" aria-label="Breadcrumb">${parts.join('<span class="mx-2">/</span>')}</nav>`;
}

/** The archive index: every group, and a direct link to every page of every group. */
export function renderExpiredArchiveIndex(
  plan: ExpiredArchivePlan,
  cantonLabel: ExpiredArchiveCantonLabel,
  liveJobsPath: string,
): ExpiredArchivePageMeta {
  const locale = plan.locale;
  const c = COPY[locale];
  const homePath = `/${locale}/`;
  const byCanton = new Map<string, ExpiredArchiveGroup[]>();
  for (const group of plan.groups) {
    const list = byCanton.get(group.canton);
    if (list) list.push(group);
    else byCanton.set(group.canton, [group]);
  }
  const cantons = [...byCanton.keys()]
    .map((key) => ({ key, label: cantonLabelOf(key, locale, cantonLabel) }))
    .sort((a, b) => a.label.localeCompare(b.label, INTL_LOCALE[locale]));
  const sections = cantons.map(({ key, label }) => {
    const months = (byCanton.get(key) ?? []).slice().sort((a, b) => b.month.localeCompare(a.month));
    const items = months.map((group) => {
      const monthLabel = expiredArchiveMonthLabel(group.month, locale);
      const pageLinks = group.pages.map((page) =>
        `<a class="${LINK_CLASS} mr-3" href="${esc(page.path)}">${esc(`${c.pageWord} ${page.page}`)}</a>`).join('');
      return `<li class="py-2">`
        + `<a class="${LINK_CLASS} font-semibold" href="${esc(group.pages[0].path)}">${esc(monthLabel)}</a>`
        + `<span class="ml-2 text-sm text-muted">${esc(c.indexGroupLine(group.rowCount))}</span>`
        + (group.pages.length > 1 ? `<span class="mt-1 block text-sm">${pageLinks}</span>` : '')
        + `</li>`;
    }).join('');
    return `<section class="mt-6 ${CARD_CLASS}"><h2 class="text-xl font-bold text-heading">${esc(label)}</h2>`
      + `<ul class="mt-3 list-none divide-y divide-edge p-0">${items}</ul></section>`;
  }).join('');

  const bodyHtml = `<div class="mx-auto max-w-4xl px-4 py-6 sm:px-6 lg:px-8">`
    + breadcrumbHtml([{ name: c.home, path: homePath }, { name: c.archive }])
    + `<header class="${CARD_CLASS} sm:p-7">`
    + `<h1 class="text-3xl font-bold leading-tight text-heading sm:text-4xl">${esc(c.indexH1)}</h1>`
    + `<p class="mt-3 max-w-3xl text-base leading-7 text-body">${esc(c.indexLede(plan.rowCount))}</p>`
    + `<p class="mt-3 max-w-3xl text-sm leading-6 text-muted">${esc(c.indexNote)}</p>`
    + `<p class="mt-4"><a class="${LINK_CLASS} font-semibold" href="${esc(liveJobsPath)}">${esc(c.liveJobs)} →</a></p>`
    + `</header>`
    + sections
    + `</div>`;

  return {
    title: c.indexTitle,
    h1: c.indexH1,
    description: c.indexLede(plan.rowCount).slice(0, 300),
    // An index with no page behind it (every job of the language is filtered out
    // of this build) keeps its URL, but is not a page to index.
    robots: plan.pageCount > 0 ? 'index,follow' : 'noindex,follow',
    path: plan.indexPath,
    bodyHtml,
    breadcrumb: [{ name: c.home, path: homePath }, { name: c.archive, path: plan.indexPath }],
  };
}

function formatDay(expiredAt: string): string {
  const ms = Date.parse(expiredAt);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : '';
}

/** One archive page of a group: at most `EXPIRED_ARCHIVE_PAGE_SIZE` job links. */
export function renderExpiredArchiveGroupPage(
  plan: ExpiredArchivePlan,
  group: ExpiredArchiveGroup,
  page: ExpiredArchivePage,
  cantonLabel: ExpiredArchiveCantonLabel,
  liveJobsPath: string,
): ExpiredArchivePageMeta {
  const locale = plan.locale;
  const c = COPY[locale];
  const homePath = `/${locale}/`;
  const canton = cantonLabelOf(group.canton, locale, cantonLabel);
  const month = expiredArchiveMonthLabel(group.month, locale);
  const suffix = page.page > 1 ? ` – ${c.pageWord} ${page.page}` : '';
  const title = `${c.groupTitle(canton, month)}${suffix}`;
  const h1 = `${c.groupH1(canton, month)}${suffix}`;
  const lede = c.groupLede(canton, month, group.rowCount);

  const items = page.rows.map((row) => {
    const day = formatDay(row.expiredAt);
    const meta = [row.company, row.location].filter(Boolean).map(esc).join(' · ');
    return `<li class="py-3">`
      + `<a class="${LINK_CLASS} font-semibold" href="${esc(row.path)}">${esc(row.title)}</a>`
      + (meta ? `<span class="block text-sm text-body">${meta}</span>` : '')
      + (day ? `<span class="block text-xs text-muted">${esc(c.expiredOn)} <time datetime="${day}">${day}</time></span>` : '')
      + `</li>`;
  }).join('');

  const pager = group.pages.length > 1
    ? `<nav class="mt-6" aria-label="${esc(c.pagesLabel)}"><h2 class="text-base font-bold text-heading">${esc(c.pagesLabel)}</h2><p class="mt-2 text-sm">`
      + group.pages.map((other) => other.page === page.page
        ? `<span class="mr-3 font-semibold text-heading">${other.page}</span>`
        : `<a class="${LINK_CLASS} mr-3" href="${esc(other.path)}">${other.page}</a>`).join('')
      + `</p><p class="mt-2 text-sm">`
      + (page.page > 1 ? `<a class="${LINK_CLASS} mr-4" rel="prev" href="${esc(group.pages[page.page - 2].path)}">← ${esc(c.previous)}</a>` : '')
      + (page.page < group.pages.length ? `<a class="${LINK_CLASS}" rel="next" href="${esc(group.pages[page.page].path)}">${esc(c.next)} →</a>` : '')
      + `</p></nav>`
    : '';

  const bodyHtml = `<div class="mx-auto max-w-4xl px-4 py-6 sm:px-6 lg:px-8">`
    + breadcrumbHtml([
      { name: c.home, path: homePath },
      { name: c.archive, path: plan.indexPath },
      { name: `${canton}, ${month}` },
    ])
    + `<header class="${CARD_CLASS} sm:p-7">`
    + `<h1 class="text-2xl font-bold leading-tight text-heading sm:text-3xl">${esc(h1)}</h1>`
    + `<p class="mt-3 max-w-3xl text-base leading-7 text-body">${esc(lede)}</p>`
    + `<p class="mt-3 max-w-3xl text-sm leading-6 text-muted">${esc(c.groupNote)}</p>`
    + `</header>`
    + `<section class="mt-6 ${CARD_CLASS}"><ul class="list-none divide-y divide-edge p-0">${items}</ul></section>`
    + pager
    + `<p class="mt-6 text-sm"><a class="${LINK_CLASS} font-semibold" href="${esc(plan.indexPath)}">← ${esc(c.backToIndex)}</a>`
    + ` <a class="${LINK_CLASS} ml-4 font-semibold" href="${esc(liveJobsPath)}">${esc(c.liveJobs)} →</a></p>`
    + `</div>`;

  return {
    title,
    h1,
    description: lede.slice(0, 300),
    robots: 'index,follow',
    path: page.path,
    bodyHtml,
    breadcrumb: [
      { name: c.home, path: homePath },
      { name: c.archive, path: plan.indexPath },
      { name: `${canton}, ${month}`, path: page.path },
    ],
  };
}

/** `noindex,follow` page at the URL of a canton x month group that is empty today. */
export function renderExpiredArchiveBridge(
  plan: ExpiredArchivePlan,
  bridge: ExpiredArchiveBridge,
  cantonLabel: ExpiredArchiveCantonLabel,
): ExpiredArchivePageMeta {
  const locale = plan.locale;
  const c = COPY[locale];
  const homePath = `/${locale}/`;
  const canton = cantonLabelOf(bridge.canton, locale, cantonLabel);
  const month = expiredArchiveMonthLabel(bridge.month, locale);
  const h1 = c.groupH1(canton, month);
  const lede = c.bridgeLede(canton, month);
  const bodyHtml = `<div class="mx-auto max-w-4xl px-4 py-6 sm:px-6 lg:px-8">`
    + breadcrumbHtml([{ name: c.home, path: homePath }, { name: c.archive, path: plan.indexPath }, { name: `${canton}, ${month}` }])
    + `<header class="${CARD_CLASS} sm:p-7">`
    + `<h1 class="text-2xl font-bold leading-tight text-heading sm:text-3xl">${esc(h1)}</h1>`
    + `<p class="mt-3 max-w-3xl text-base leading-7 text-body">${esc(lede)}</p>`
    + `<p class="mt-4"><a class="${LINK_CLASS} font-semibold" href="${esc(plan.indexPath)}">← ${esc(c.backToIndex)}</a></p>`
    + `</header></div>`;
  return {
    title: c.groupTitle(canton, month),
    h1,
    description: lede.slice(0, 300),
    robots: 'noindex,follow',
    path: bridge.path,
    bodyHtml,
    breadcrumb: [{ name: c.home, path: homePath }, { name: c.archive, path: plan.indexPath }],
  };
}
