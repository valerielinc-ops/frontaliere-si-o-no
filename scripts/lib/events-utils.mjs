/**
 * Channel-agnostic helpers shared by the events crawlers, the events dataset
 * assembler, the `eventsSeoPagesPlugin` build plugin and the vitest suite.
 *
 * The events feature mirrors the jobs pipeline: each crawler writes a per-source
 * slice (`data/events/by-source/<key>.json`), the assembler merges the slices
 * into `data/events.json` (deduped by stable id, stale events pruned), and the
 * build plugin emits per-comune + canton-hub static pages from the assembled
 * dataset.
 *
 * Everything here is pure data/string logic (no Facebook / Reddit / channel
 * specifics and no DOM), so it is importable from both `.mjs` runtime scripts
 * and `.ts` build plugins (project rule AGENTS.md §6: a helper/constant
 * duplicated literally across ≥2 files MUST live in ONE shared module).
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { decode as decodeHtmlEntities } from 'html-entities';
import { truncateSlugAtWordBoundary } from './slug-truncate.mjs';
import { EVENTS_UNRESOLVED_CANTON_SEGMENT } from './eventsSections.mjs';
import CANTON_URL_SLUGS from '../../data/canton-url-slugs.json' with { type: 'json' };
import { MUNICIPALITIES } from '../../data/municipalities.ts';
import { freeTranslateWithRetryDetailed, asTranslationResult } from './free-translate.mjs';
import { hasUsableContentText } from './usable-content-text.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

// ── Canton scope ─────────────────────────────────────────────
// Legacy single-canton constant, kept for the TI-only call sites that predate
// nationwide sourcing (FB poster, weekend-digest article generator). New code
// should be canton-agnostic (see `resolveComuneNationwide` / `eventsBasePathForCanton`
// below) — the pipeline is canton-keyed, so nationwide sources are data-only
// (a new EVENT_SOURCES entry with `canton: null`), no structural change.
export const EVENTS_CANTON = 'TI';

// ── Feasibility: individual comune sites as a source (#3047 item 1) ──────
// Researched 2026-07-02 (follow-up chained on #2963 → #3044 → #3047). The
// #3044 PR body flagged two gaps: "altri cantoni" (other cantons) and
// "crawler siti comunali singoli" (individual comune sites), both blocked on
// "richiedono mappa comune→URL ufficiale (assente nei dataset)".
//
// Verdict, split by sub-item:
//   - "altri cantoni" — RESOLVED, moot. #3125 (guidle + myswitzerland below,
//     `canton: null`) already went nationwide via aggregator PLATFORMS, not
//     per-comune scraping — no comune→URL map was ever needed for this half.
//   - "crawler siti comunali singoli" — genuinely NOT feasible with existing
//     data, confirmed live:
//       * data/canton-municipalities.json (built by
//         generate-canton-municipalities.mjs from the official BFS AGV
//         Communes API, agvchapp.bfs.admin.ch/api/communes/snapshot) has
//         columns HistoricalCode/BfsCode/ValidFrom/ValidTo/Level/Parent/
//         Name/ShortName/Inscription/Radiation/Rec_Type_fr/Rec_Type_de —
//         no website/URL column (checked the live CSV response directly).
//       * data/municipalities.ts (Italian frontier comuni) has no URL field
//         either, and is a different country's comuni anyway (not a Swiss
//         events source).
//       * No data/*.json in the repo maps comune → website.
//       * Checked the two most plausible FREE external registries: Canton
//         Ticino's own comuni registry (www4.ti.ch/di/sel/comuni/elenco-comuni)
//         only offers a downloadable Excel of comuni-per-district counts, no
//         website column; ch.ch's federal portal claims ~2100 communes but
//         only via its own per-page search UI — no bulk CSV/JSON export. The
//         only way to get a comune→URL map would be scraping ~100 (TI) to
//         ~2100 (nationwide) individual undocumented pages just to bootstrap
//         a seed list for ANOTHER crawler — a new project of its own, not a
//         "build from existing data" win, AND even then each comune site
//         would need its own scraper/selectors (no shared platform like
//         guidle's), an unbounded maintenance burden for the frontier-comuni
//         audience this site already reaches well via guidle/myswitzerland.
// Not forcing a fake per-comune crawler here. Re-open only if a genuine bulk
// comune→URL dataset shows up (re-check ch.ch / opendata.swiss periodically).
//
// ── Source registry ──────────────────────────────────────────
// One entry per crawler. `key` is the slice filename + stable-id prefix.
// `canton: null` means the source is nationwide (event canton resolved
// per-event from the matched comune, see `resolveComuneNationwide`).
export const EVENT_SOURCES = {
  'tio-agenda': {
    key: 'tio-agenda',
    label: 'Tio.ch Agenda',
    homepage: 'https://www.tio.ch/agenda',
    canton: 'TI',
  },
  guidle: {
    key: 'guidle',
    label: 'Guidle',
    homepage: 'https://www.guidle.com/de',
    canton: null,
  },
  // The same portal's sports calendar: one event per sport, hall and day, with
  // its matches (scripts/lib/guidle-sport.mjs). Facts only, no texts, no images.
  'guidle-sport': {
    key: 'guidle-sport',
    label: 'Guidle',
    homepage: 'https://www.guidle.com/de',
    canton: null,
  },
  myswitzerland: {
    key: 'myswitzerland',
    label: 'MySwitzerland',
    homepage: 'https://www.myswitzerland.com/en/',
    canton: null,
  },
  // Pilot non-TI source-canton crawler (issue #3644, F2 of #3125) — validates
  // the createAgendaCrawler factory (scripts/lib/agenda-crawler-factory.mjs)
  // on a second canton. City of Geneva's own official events listing
  // (Drupal "Views" pager, `?page=N`, no API/key) — see scripts/crawl-ge-agenda.mjs.
  'ge-agenda': {
    key: 'ge-agenda',
    label: 'Ville de Genève Agenda',
    homepage: 'https://www.geneve.ch/agenda',
    canton: 'GE',
  },
  // Cantonal agendas from the P9a source survey (2026-10-05), on the same
  // createAgendaCrawler factory. Structured feeds only: an agenda that is
  // reachable only as listing HTML is not added here.
  'fr-agenda': {
    key: 'fr-agenda',
    label: 'Etat de Fribourg — Evénements',
    homepage: 'https://www.fr.ch/evenements',
    canton: 'FR',
  },
  // iCMS platform agendas (scripts/crawl-icms-agenda.mjs). `canton` is the
  // agenda's own canton: a row whose locality names a comune elsewhere is
  // attributed to that comune's canton instead (scripts/lib/icms-agenda.mjs).
  'nw-agenda': {
    key: 'nw-agenda',
    label: 'Kanton Nidwalden — Veranstaltungskalender',
    homepage: 'https://www.nw.ch/',
    canton: 'NW',
  },
  'ow-agenda': {
    key: 'ow-agenda',
    label: 'Kanton Obwalden — Anlässe',
    homepage: 'https://www.ow.ch/',
    canton: 'OW',
  },
  'lu-stadt-agenda': {
    key: 'lu-stadt-agenda',
    label: 'Stadt Luzern — Termine',
    homepage: 'https://www.stadtluzern.ch/aktuelles',
    canton: 'LU',
  },
  'chur-agenda': {
    key: 'chur-agenda',
    label: 'Stadt Chur — Veranstaltungen',
    homepage: 'https://www.chur.ch/anlaesseaktuelles',
    canton: 'GR',
  },
  'herisau-agenda': {
    key: 'herisau-agenda',
    label: 'Gemeinde Herisau — Anlässe',
    homepage: 'https://www.herisau.ch/anlaesseaktuelles',
    canton: 'AR',
  },
  'schwyz-agenda': {
    key: 'schwyz-agenda',
    label: 'Gemeinde Schwyz — Anlässe',
    homepage: 'https://www.gemeindeschwyz.ch/anlaesseaktuelles',
    canton: 'SZ',
  },
  // Organizer JSON-LD (owner decision D3, 2026-10-05): the Settimane Musicali
  // di Ascona publish a schema.org MusicEvent per concert. No licence and no
  // prohibition, so only facts are kept (title, date, venue, price, link):
  // no organizer description, no images (scripts/crawl-classicascona-events.mjs).
  classicascona: {
    key: 'classicascona',
    label: 'classicAscona — Settimane Musicali di Ascona',
    homepage: 'https://classicascona.ch/concerti/',
    canton: 'TI',
  },
  // OpenAgenda API v2 (scripts/crawl-openagenda-events.mjs): Ville de Genève,
  // Association des communes genevoises and Région de Nyon, under the Licence
  // Ouverte 2.0. `canton: null` — the canton comes from the venue's comune or,
  // failing that, from the coordinates in assemble (rule 4b).
  openagenda: {
    key: 'openagenda',
    label: 'OpenAgenda',
    homepage: 'https://openagenda.com/fr',
    canton: null,
  },
};

// A source event can outlive the official agenda detail page. Keep the
// replacement source-backed and explicit: silently guessing a different URL
// would be worse than preserving the evidence. The mapped event details were
// verified as expired (404/410) in the 2026-10-27 and 2026-10-29 audits; each
// official source homepage is the live fallback for the rendered CTA and
// structured data.
const STALE_EVENT_SOURCE_URL_ENTRIES = [
  ['ge-agenda|https://www.geneve.ch/agenda/cafe-quartier-initiation-gout-pain-pain-artisanal-industriel-differences', 'https://www.geneve.ch/agenda'],
  ['ge-agenda|https://www.geneve.ch/agenda/dirty-three', 'https://www.geneve.ch/agenda'],
  ['guidle|https://www.guidle.com/it/veranstaltungen/musik/zuerich/don-toliver-nitrous-octane-world-tour-leg-2_A2e1GAw', 'https://www.guidle.com/de'],
  ['guidle|https://www.guidle.com/it/veranstaltungen/kleinkunst/aarau/comedy-im-kiff-lisa-christ-ideal_AHMN7rq', 'https://www.guidle.com/de'],
  ['guidle|https://www.guidle.com/it/veranstaltungen/musik/interlaken/konzert-quartetto-belena_AmiYMk3', 'https://www.guidle.com/de'],
  ['guidle|https://www.guidle.com/it/veranstaltungen/musik/bellinzona/floating-notes-festival-day-1-jeff-mills_ALnQrva', 'https://www.guidle.com/de'],
  ['guidle|https://www.guidle.com/it/veranstaltungen/musik/bellinzona/floating-notes-festival-day-2_AXwCr2Y', 'https://www.guidle.com/de'],
  ['nw-agenda|https://www.nw.ch/anlaesseaktuelles/94120', 'https://www.nw.ch/'],
  ['nw-agenda|https://www.nw.ch/anlaesseaktuelles/94123', 'https://www.nw.ch/'],
];

/**
 * Fail closed if two source records claim different fallbacks for one raw URL.
 * A map keyed by `source|url` cannot detect that collision because both keys
 * remain distinct; carried digest blocks may omit sourceKey and must not guess.
 */
export function assertUniqueEventFallbacks(entries = STALE_EVENT_SOURCE_URL_ENTRIES) {
  const fallbackByRawUrl = new Map();
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2) throw new TypeError('invalid stale event fallback entry');
    const [scopedKey, fallback] = entry;
    const separator = typeof scopedKey === 'string' ? scopedKey.indexOf('|') : -1;
    const rawUrl = separator >= 0 ? scopedKey.slice(separator + 1) : '';
    if (!rawUrl || typeof fallback !== 'string' || !fallback) throw new TypeError('invalid stale event fallback record');
    const previous = fallbackByRawUrl.get(rawUrl);
    if (previous && previous !== fallback) throw new Error(`ambiguous stale event fallback for ${rawUrl}`);
    fallbackByRawUrl.set(rawUrl, fallback);
  }
  return true;
}

assertUniqueEventFallbacks();
const STALE_EVENT_SOURCE_URLS = new Map(STALE_EVENT_SOURCE_URL_ENTRIES);

function unscopedStaleEventSourceUrl(rawUrl) {
  let replacement = '';
  for (const [key, candidate] of STALE_EVENT_SOURCE_URLS) {
    if (key.slice(key.indexOf('|') + 1) !== rawUrl) continue;
    if (replacement && replacement !== candidate) return '';
    replacement = candidate;
  }
  return replacement;
}

/** Return a live, source-backed URL for rendered event links. */
export function eventSourceUrl(rawUrl, event) {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  const normalizedUrl = rawUrl.trim();
  const sourceKey = String(event?.sourceKey || '').trim();
  if (sourceKey) return STALE_EVENT_SOURCE_URLS.get(`${sourceKey}|${normalizedUrl}`) || rawUrl;
  // Carried hub blocks contain the rendered item URL but not sourceKey. Only
  // use a raw-URL fallback when it is unique in the registry; ambiguity must
  // preserve the original URL rather than guess a different source.
  return unscopedStaleEventSourceUrl(normalizedUrl) || rawUrl;
}

// ── Event-image licence policy ───────────────────────────────
// Event facts may be aggregated from many public agendas, but a public URL is
// not an image licence. Keep the allowlist as a single registry so crawlers,
// the assembler, the renderer and the CDN uploader cannot drift apart.
//
// OpenAgenda is the only admitted source at present: its public announcements
// are reusable under the Licence Ouverte 2.0, and its image crawler additionally
// requires an agenda-declared licence plus a non-rights-reserved credit before
// mirroring an individual image (see crawl-openagenda-events.mjs).
export const EVENT_IMAGE_LICENSES = Object.freeze({
  openagenda: Object.freeze({
    name: 'Licence Ouverte 2.0',
    termsUrl: 'https://doc.openagenda.com/fr/article/conditions-generales-dutilisation-xq325m/',
  }),
});

export function isEventImageSourceAllowed(sourceKey) {
  return typeof sourceKey === 'string' && Object.prototype.hasOwnProperty.call(EVENT_IMAGE_LICENSES, sourceKey);
}

/** True for a safe mirrored filename whose stable-id prefix is allowlisted. */
export function isEventImageSafeIdAllowed(safeId) {
  return typeof safeId === 'string' && Object.keys(EVENT_IMAGE_LICENSES).some((sourceKey) => safeId.startsWith(`${sourceKey}-`));
}

// ── Localized URL path config (single source of truth, §6) ───
// The events SSG pages live under a LOCALIZED base segment per locale (en/de/fr
// translate "events/ticino"). The build plugin AND any script that deep-links to
// these pages (the FB poster, the weekend-digest article generator) MUST use
// these exact values — duplicating them is what made the digest article emit
// /en/eventi/ticino/… (404) instead of /en/events/ticino/… (PR #3088 review).
export const EVENTS_BASE_PATH = {
  it: '/eventi/ticino',
  en: '/en/events/ticino',
  de: '/de/veranstaltungen/tessin',
  fr: '/fr/evenements/tessin',
};

// ── Localized base path, any canton ────────────────────────────
// Generalization of EVENTS_BASE_PATH for nationwide rollout (F3). Reuses
// `data/canton-url-slugs.json` — the SAME slug table the job board uses (§6,
// no second canton→slug dictionary) — so a canton's events URL segment matches
// its job-board URL segment. Verified byte-identical to the literal
// EVENTS_BASE_PATH above for TI (ticino/ticino/tessin/tessin) — see
// tests/events-utils.test.ts.
const EVENTS_LOCALIZED_SEGMENT = {
  it: (slug) => `/eventi/${slug}`,
  // locale-segment-ok: per-locale branch keyed by its own locale, each arm only ever emits its own segment
  en: (slug) => `/en/events/${slug}`,
  // locale-segment-ok: per-locale branch keyed by its own locale, each arm only ever emits its own segment
  de: (slug) => `/de/veranstaltungen/${slug}`,
  // locale-segment-ok: per-locale branch keyed by its own locale, each arm only ever emits its own segment
  fr: (slug) => `/fr/evenements/${slug}`,
};

// ── Swiss-wide events index hub (issue #3645, F3) ───────────────────────
// Canton-less base path for the `/eventi/` (+ locale variants) index hub that
// sits one level above every per-canton hub built from
// `EVENTS_LOCALIZED_SEGMENT`. DERIVED from the same builders (calling each
// with an empty slug and trimming the trailing slash) rather than a second
// literal copy of the "eventi"/"events"/"veranstaltungen"/"evenements"
// strings — the exact duplication bug §6 exists to prevent (issue #3088).
export const EVENTS_INDEX_PATH = Object.fromEntries(
  Object.entries(EVENTS_LOCALIZED_SEGMENT).map(([locale, segmentFor]) => [locale, segmentFor('').replace(/\/$/, '')]),
);

/**
 * Localized events base path for any of the 26 cantons (half-cantons AI/AR and
 * BL/BS collapse onto their URL group, same as the job board — see
 * `services/cantonList.ts` / `services/router.ts` resolveCantonGroup). Falls
 * back to the literal `EVENTS_BASE_PATH` (TI) for an unknown/blank canton so
 * callers that don't resolve a canton degrade to the original MVP behavior.
 */
/**
 * Resolve a real canton BFS code (or half-canton member) to the URL group key
 * used by `data/canton-url-slugs.json` (e.g. `AI`/`AR` → `APPENZELLO`,
 * `BL`/`BS` → `BASILEA`, everything else → itself unchanged). Extracted so
 * both `eventsBasePathForCanton` and `germanCantonPreposition` share one
 * canton→URL-key resolver (§6). Returns the uppercased input unchanged when
 * it is not a recognised group member.
 */
export function resolveCantonUrlKey(canton) {
  const code = String(canton || '').toUpperCase().trim();
  if (!code) return code;
  const groups = CANTON_URL_SLUGS.cantonGroups ?? {};
  for (const [groupKey, def] of Object.entries(groups)) {
    if ((def?.members ?? []).map((m) => String(m).toUpperCase()).includes(code)) {
      return groupKey;
    }
  }
  return code;
}

export function eventsBasePathForCanton(canton) {
  const code = String(canton || '').toUpperCase().trim();
  // Additive-only (issue #3739): a brand-new sentinel none of this function's
  // existing callers (FB poster, job/events crosslink, digest content) ever
  // pass — every pre-existing branch below is untouched.
  if (code === UNRESOLVED_CANTON_KEY) {
    const out = {};
    for (const locale of Object.keys(EVENTS_LOCALIZED_SEGMENT)) {
      out[locale] = EVENTS_LOCALIZED_SEGMENT[locale](UNRESOLVED_CANTON_SEGMENT[locale]);
    }
    return out;
  }
  if (!code) return EVENTS_BASE_PATH;
  const urlKey = resolveCantonUrlKey(code);
  const record = CANTON_URL_SLUGS.cantons?.[urlKey];
  if (!record) return EVENTS_BASE_PATH;
  const out = {};
  for (const locale of Object.keys(EVENTS_LOCALIZED_SEGMENT)) {
    out[locale] = EVENTS_LOCALIZED_SEGMENT[locale](record[locale] || record.it);
  }
  return out;
}

/**
 * German preposition for "<preposition> <canton display name>" prose (e.g.
 * "im Tessin", "im Aargau", "in der Waadt", "in Zürich") for any of the 26
 * cantons — used by the events SSG plugin's canton-agnostic (non-TI) copy
 * generator. Reuses the SAME `dePrefix` override table the job board URL
 * slugs use (`data/canton-url-slugs.json`, §6 — no second grammar table):
 * `jobs-im-` → "im", `jobs-in-der-` → "in der", no override → "in" (correct
 * for the majority of cantons whose German name takes no article, e.g.
 * Zürich, Bern, Genf, Basel). TI itself is NOT routed through this helper —
 * the legacy literal copy hardcodes "im Tessin" — this only serves the other
 * 23 cantons/groups.
 */
export function germanCantonPreposition(canton) {
  const urlKey = resolveCantonUrlKey(canton);
  const record = CANTON_URL_SLUGS.cantons?.[urlKey];
  if (record?.dePrefix === 'jobs-im-') return 'im';
  if (record?.dePrefix === 'jobs-in-der-') return 'in der';
  return 'in';
}

/** Localized slug of the two digest landing pages, per locale. */
export const EVENTS_DIGEST_SLUGS = {
  weekend: { it: 'questo-weekend', en: 'this-weekend', de: 'dieses-wochenende', fr: 'ce-week-end' },
  week: { it: 'questa-settimana', en: 'this-week', de: 'diese-woche', fr: 'cette-semaine' },
};

/**
 * Localized slug for the catch-all "other events" bucket page — events whose
 * comune could not be confidently resolved (`comune === null`, see
 * `resolveComune`/`resolveComuneNationwide`) still get their own internal
 * detail page here instead of falling back to a raw external link (the
 * "detail page doesn't open" bug: `groupByComune` intentionally drops
 * comune-less events, so they never got a `detailSlugs` entry before this
 * bucket existed). Never a substitute for a real comune — an honest label,
 * not a fabricated one.
 */
export const OTHER_EVENTS_SEGMENT = {
  it: 'altri-eventi',
  en: 'other-events',
  de: 'weitere-veranstaltungen',
  fr: 'autres-evenements',
};

/**
 * Sentinel `comune` value used ONLY by the build plugin's `detailSlugs`/routing
 * layer to represent the catch-all "other events" bucket (never written into
 * the dataset itself, never passed to `groupByComune` — that function's
 * contract of dropping `comune == null` events is intentional and untouched,
 * see `tests/events-pipeline.test.ts`). The plugin computes comune-less events
 * separately and keys them under this sentinel so they still resolve to an
 * internal detail page instead of falling back to the raw crawled URL. Never
 * render this raw string to a human — always map it through
 * `OTHER_EVENTS_SEGMENT` (routing) or a canton display name (copy).
 */
export const OTHER_EVENTS_COMUNE_KEY = '__other-events__';

// ── Canton-neutral bucket (issue #3739) ────────────────────────
// Sentinel canton key used ONLY by the build plugin's grouping/routing layer
// when a nationwide-source event's canton could not be resolved at all
// (`event.canton === ''`). Before this existed, every unresolved-canton event
// was silently folded into the Ticino hub via `event.canton || 'TI'` — a real
// event with an unknown location got mislabeled as a Ticino one. Never
// written into the dataset itself (crawlers leave `event.canton` blank when
// unresolved) and never rendered raw — always mapped through
// `UNRESOLVED_CANTON_SEGMENT` (routing) or a dedicated display label (copy).
// Already uppercase so every `.toUpperCase()` call in the canton-resolution
// chain is a no-op on it.
export const UNRESOLVED_CANTON_KEY = '__UNRESOLVED-CANTON__';

/** Localized URL segment for the canton-neutral bucket's hub page. */
export const UNRESOLVED_CANTON_SEGMENT = EVENTS_UNRESOLVED_CANTON_SEGMENT;

/**
 * Localized display copy for the canton-neutral bucket (issue #3739) — the
 * getCantonLabel()/CANTON_NAME_BY_CODE lookups every caller normally uses
 * only know the 26 real BFS codes, so they'd otherwise echo the raw
 * `UNRESOLVED_CANTON_KEY` sentinel back into rendered HTML/copy. Shared
 * between the build plugin and the FB events poster (AGENTS.md §6 — single
 * source instead of a copy-pasted literal per caller).
 */
export const UNRESOLVED_CANTON_LABEL = {
  it: 'altri cantoni',
  en: 'other cantons',
  de: 'weiteren Kantonen',
  fr: 'autres cantons',
};

// ── Ticino agenda regions → representative comune ────────────
// tio.ch tags every event with a tourism region adjective ("Luganese",
// "Locarnese", …). When no exact comune name is found in the venue/title we
// attribute the event to the region's main comune (medium confidence) so the
// comune page still surfaces genuinely local events. Keep keys diacritic-free
// and lowercase — matched via `normalizeText`.
export const REGION_TO_COMUNE = {
  luganese: 'Lugano',
  locarnese: 'Locarno',
  mendrisiotto: 'Mendrisio',
  bellinzonese: 'Bellinzona',
  'tre valli': 'Biasca',
  'tre-valli': 'Biasca',
  vallemaggia: 'Maggia',
  'valle maggia': 'Maggia',
  leventina: 'Faido',
  bleniese: 'Blenio',
  blenio: 'Blenio',
  riviera: 'Biasca',
  malcantone: 'Caslano',

  // ── Genève agenda quartiers/region fallback (issue #3644 pilot) ───────
  // geneve.ch/agenda's card listing doesn't print a quartier name inline
  // (only a sidebar facet does), so scripts/crawl-ge-agenda.mjs passes the
  // literal region hint 'Genève' for every event — the whole source is
  // scoped to the single municipality "Genève", so this always resolves.
  // The 7 real quartier names are also mapped (same 'Genève' comune, since
  // canton GE's municipality list has one "Genève" entry) for forward
  // compatibility if a future pass starts reading the quartier facet.
  geneve: 'Genève',
  champel: 'Genève',
  'eaux-vives cite': 'Genève',
  'grottes saint-gervais': 'Genève',
  'paquis secheron': 'Genève',
  'plainpalais jonction': 'Genève',
  'saint-jean charmilles': 'Genève',
  'servette petit-saconnex': 'Genève',
};

// ── Text normalization ───────────────────────────────────────
/** Lowercase + strip diacritics (NFD) for robust, accent-insensitive matching. */
export function normalizeText(value) {
  if (!value || typeof value !== 'string') return '';
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

/** Safe plain-text boundary for crawler fields that may contain rich HTML.
 * Keeps the event source data usable by crawlers and static renderers alike,
 * including escaped tags such as `&lt;b&gt;...&lt;/b&gt;`. */
export function cleanEventText(value) {
  if (typeof value !== 'string') return '';
  let text = value;
  // Crawler feeds occasionally encode the same field more than once
  // (`&amp;auml;`). Decode until stable so a visible entity cannot survive
  // solely because it was wrapped in another entity.
  for (let pass = 0; pass < 3; pass += 1) {
    const withoutRawTags = text
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?\s*>/gi, ' ')
      .replace(/<\/?[a-z][^>]*>/gi, ' ');
    const decoded = decodeHtmlEntities(withoutRawTags, { level: 'html5', scope: 'body' })
      .replace(/<\/?[a-z][^>]*>/gi, ' ');
    text = decoded;
    if (decoded === withoutRawTags) break;
  }

  // The source fields are plain text in the rendered event cards. Remove the
  // small Markdown subset that appears in agenda feeds while preserving
  // ordinary hashtags such as `#batterypower` and names containing `*`.
  text = text
    .replace(/(^|\s)#{1,6}(?=\s)/g, '$1')
    .replace(/(^|[\s([{\"'“‘])(\*{1,3}|_{1,3})(?=\S)([\s\S]*?\S)\2(?=$|[\s)\]}.,!?;:'\"”’])/g, '$1$3')
    .replace(/(^|\s)(?:\*{3,}|_{3,})(?=\s|$)/g, '$1');

  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Segment shape the events tree reserves for its own overflow ladder:
 * `overflowLadderPath()` mints `<bucket-path>page-N/`, and the bucket path is
 * `<canton-base>/` when the bucket has no comune, so a comune whose name
 * normalizes to `page-N` would land on the very URL of ladder page N of the
 * canton. The same shape is reachable from an event detail slug whose date part
 * is empty. Both `slugifyComune()` and `slugifyEvent()` disambiguate a finished
 * segment that lands on this shape, so the collision is closed by construction
 * rather than by convention.
 */
export const RESERVED_EVENTS_SEGMENT_RE = /^page-\d+$/;
export const EVENT_SLUG_MAX_LENGTH = 60;

/** Append `suffix` to a freshly minted segment that lands on the reserved
 *  ladder shape. No comune of `data/canton-municipalities.json` (0 of 2110) and
 *  no crawled event title normalizes to `page-N` today, so this never rewrites
 *  a live URL — it only makes the collision unrepresentable.
 *
 *  Exported because the minter is not the only place a segment is FINISHED:
 *  `assignEventSlugs()` (build-plugins/eventsSeoPagesPlugin.ts) breaks ties
 *  with an incrementing `-N` suffix AFTER `slugifyEvent()`, so a dateless
 *  event titled `Page` (base `page`, correctly not reserved) would otherwise
 *  hand its second peer-group sibling the slug `page-2` — exactly
 *  `overflowLadderPath(locale, canton, comune, 2)`. A guard that only runs in
 *  the minter is a guard the dedup step walks around. */
export function reserveLadderShape(slug, suffix) {
  return RESERVED_EVENTS_SEGMENT_RE.test(slug) ? `${slug}-${suffix}` : slug;
}

export function disambiguateEventSlug(base, n) {
  const tie = `-${n}`;
  let baseBudget = EVENT_SLUG_MAX_LENGTH - tie.length;
  for (;;) {
    const shortenedBase = truncateSlugAtWordBoundary(base, Math.max(1, baseBudget)).replace(/-+$/, '');
    const candidate = reserveLadderShape(`${shortenedBase}${tie}`, 'evento');
    if (candidate.length <= EVENT_SLUG_MAX_LENGTH) return candidate;
    baseBudget -= candidate.length - EVENT_SLUG_MAX_LENGTH;
  }
}

/** Shared normalization: diacritic-free, lowercase, hyphenated, ascii. Kept
 *  separate from `slugifyComune()` so the reservation applies to a FINISHED
 *  URL segment — an event title is only a fragment of one. */
function normalizeSlug(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Canonical URL slug for a comune name (diacritic-free, hyphenated, ascii). */
export function slugifyComune(value) {
  return reserveLadderShape(normalizeSlug(value), 'comune');
}

/**
 * Stable, URL-safe slug for a single event detail page: `<title>-<YYYY-MM-DD>`
 * (title truncated at a word boundary). Deterministic from title+startDate so
 * the detail-page URL is stable across crawl runs. Collisions (same title+date
 * in the same comune) are disambiguated by the caller (the SSG emit loop).
 *
 * The reserved ladder shape is checked on the ASSEMBLED slug, not on the title:
 * an event without a `startDate` has an empty date part, so the slug is the
 * title alone — and the word-boundary truncation can cut a longer title down to
 * the reserved shape. Checking the title alone would also tag `Page 2` events
 * that a date already disambiguates.
 */
function slugifyEventWithTitleBudget(event, titleBudget) {
  const datePart = String(event?.startDate || '').slice(0, 10);
  const titlePart = truncateSlugAtWordBoundary(normalizeSlug(event?.title || ''), titleBudget).replace(/-+$/, '');
  const base = reserveLadderShape([titlePart, datePart].filter(Boolean).join('-'), 'evento');
  return base || `evento-${normalizeSlug(event?.id || 'senza-data')}`;
}

export function slugifyEvent(event) {
  const datePart = String(event?.startDate || '').slice(0, 10);
  const titleBudget = Math.max(1, EVENT_SLUG_MAX_LENGTH - (datePart ? datePart.length + 1 : 0));
  return slugifyEventWithTitleBudget(event, titleBudget);
}

/** Reproduce the pre-budget slug shape so published URLs can be bridged. */
export function slugifyLegacyEvent(event) {
  return slugifyEventWithTitleBudget(event, EVENT_SLUG_MAX_LENGTH);
}

// ── Comuni loader ────────────────────────────────────────────
let _comuniCache = null;

/**
 * Load the canonical list of comuni for a canton from
 * `data/canton-municipalities.json`. Returns an array of canonical names.
 */
export function loadCantonComuni(canton = EVENTS_CANTON) {
  if (_comuniCache && _comuniCache.canton === canton) return _comuniCache.list;
  const file = path.join(REPO_ROOT, 'data', 'canton-municipalities.json');
  let list = [];
  try {
    const raw = JSON.parse(readFileSync(file, 'utf-8'));
    list = raw?.cantons?.[canton]?.municipalities ?? [];
  } catch {
    list = [];
  }
  _comuniCache = { canton, list };
  return list;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Scan `haystack` for every entry in `ranked` (already longest-name-first)
 * whose name appears as a whole word/token. Shared by `resolveComune` and
 * `resolveComuneNationwide` so the word-boundary regex and the "which
 * candidate wins" rule can't drift between the canton-scoped and nationwide
 * matchers (AGENTS.md §6 — one construct, one place).
 *
 * Returns ALL matches, not just the winner: callers use `hits[0]` as the
 * chosen comune (existing longest-wins behavior) and `hits.length > 1` to
 * detect an ambiguous card (the venue/title text names more than one comune).
 */
function matchComuneNames(haystack, ranked, nameOf = (entry) => entry) {
  const hits = [];
  for (const entry of ranked) {
    const norm = normalizeText(nameOf(entry));
    if (!norm) continue;
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegExp(norm)}([^a-z0-9]|$)`);
    if (re.test(haystack)) hits.push(entry);
  }
  return hits;
}

/**
 * Log an "uncertain match" warning when a card's venue/title text names more
 * than one comune (ambiguous — item 4 of issue #3036: a card that parses fine
 * but could plausibly be assigned the wrong comune). Caps the listed
 * candidates so a pathological card can't flood the log.
 */
function warnIfAmbiguousComuneMatch({ venue, title }, hits, nameOf = (entry) => entry) {
  if (hits.length <= 1) return;
  const chosen = nameOf(hits[0]);
  const others = hits.slice(1, 4).map(nameOf);
  console.warn(
    `[events] resolveComune: uncertain match — chose "${chosen}" over ${others.length} other ` +
      `candidate(s) [${others.join(', ')}] for venue="${venue || ''}" title="${title || ''}"`,
  );
}

/**
 * Resolve an event to a canonical comune name.
 *
 * Strategy (highest confidence first):
 *   1. exact — a comune name token appears as a word in `venue`/`title`
 *      (e.g. "Teatro Sociale Bellinzona" → Bellinzona). If more than one
 *      comune name matches (ambiguous card), the longest name still wins but
 *      a warning is logged so the case is observable/countable, not silent.
 *   2. region — the tio.ch region adjective maps to a main comune
 *      (e.g. region "Luganese" → Lugano). Lower confidence: the venue/title
 *      text never named a specific comune, so events genuinely local to a
 *      smaller comune in the region get attributed to the region's main
 *      comune instead. The crawler entrypoint aggregates this method's share
 *      across a run and warns when it dominates (see crawl-tio-agenda.mjs).
 *   3. null — no confident attribution (event shown on the canton hub only).
 *
 * Returns `{ comune, method }` where method is 'exact' | 'region' | null.
 */
export function resolveComune({ venue, title, region }, comuni = loadCantonComuni()) {
  const haystack = `${normalizeText(venue)} ${normalizeText(title)}`;
  // Longest names first so "Riva San Vitale" wins over "Riviera".
  const ranked = [...comuni].sort((a, b) => b.length - a.length);
  const hits = matchComuneNames(haystack, ranked);
  if (hits.length) {
    warnIfAmbiguousComuneMatch({ venue, title }, hits);
    return { comune: hits[0], method: 'exact' };
  }
  const regionKey = normalizeText(region);
  if (regionKey && REGION_TO_COMUNE[regionKey]) {
    const mapped = REGION_TO_COMUNE[regionKey];
    if (comuni.includes(mapped)) return { comune: mapped, method: 'region' };
  }
  return { comune: null, method: null };
}

// ── Nationwide comuni (all 26 cantons) ────────────────────────
let _allComuniCache = null;

/**
 * Flatten `data/canton-municipalities.json` into `{ name, canton }` records
 * across every canton (2110 comuni). Used by `resolveComuneNationwide` for
 * sources that are not canton-scoped (guidle, myswitzerland). Cached once —
 * the file is static data, not a live crawl input.
 */
export function loadAllComuni() {
  if (_allComuniCache) return _allComuniCache;
  const file = path.join(REPO_ROOT, 'data', 'canton-municipalities.json');
  let out = [];
  try {
    const raw = JSON.parse(readFileSync(file, 'utf-8'));
    for (const [canton, def] of Object.entries(raw?.cantons ?? {})) {
      for (const name of def?.municipalities ?? []) out.push({ name, canton });
    }
  } catch {
    out = [];
  }
  _allComuniCache = out;
  return out;
}

/**
 * Nationwide generalization of `resolveComune` for sources without a fixed
 * canton (guidle, myswitzerland — see EVENT_SOURCES `canton: null`).
 *
 * Strategy (highest confidence first):
 *   1. `cantonHint` given (e.g. resolved from a source's `address.addressLocality`
 *      postal-code lookup, or an upstream canton facet) — scope the exact-match
 *      search to that canton's comuni first (identical to `resolveComune`).
 *   2. Nationwide exact — same word-boundary token match as `resolveComune`,
 *      but ranked across all 2110 comuni (longest name first, so multi-word
 *      comuni like "Riva San Vitale" win over a shorter substring elsewhere).
 *      Duplicate comune names across cantons (e.g. two cantons both have a
 *      "Buchs") resolve to whichever is matched first in the length-ranked
 *      scan — ambiguous but rare, and never worse than no attribution.
 *   3. TI region fallback — only applies when `cantonHint === 'TI'` (or no
 *      hint) and the region string is a known tio.ch-style adjective; region
 *      vocabulary is TI-specific, not meaningful for other cantons.
 *   4. Canton-hint retention (issue #3739) — comune text-matching found
 *      nothing at all, but `cantonHint` is itself a real, recognized canton
 *      code (e.g. myswitzerland's `addressRegion`, exact for fused post-2011
 *      comuni like "Niederurnen" or non-comune toponyms like "Petersplatz"
 *      that never text-match a municipality name) — keep that known-good
 *      canton signal instead of discarding it to null.
 *   5. null — no confident attribution at all.
 *
 * Returns `{ comune, canton, method }`, method one of
 * 'exact' | 'exact-nationwide' | 'region' | 'canton-hint' | null.
 */
let _validCantonCodesCache = null;

/** True when `code` is one of the 26 real canton BFS codes in data/canton-municipalities.json. */
function isValidCantonCode(code) {
  if (!_validCantonCodesCache) {
    _validCantonCodesCache = new Set(loadAllComuni().map((entry) => entry.canton));
  }
  return _validCantonCodesCache.has(code);
}

export function resolveComuneNationwide({ venue, title, region }, cantonHint) {
  const hint = String(cantonHint || '').toUpperCase().trim();
  if (hint) {
    const scoped = resolveComune({ venue, title, region }, loadCantonComuni(hint));
    if (scoped.comune) return { ...scoped, canton: hint };
  }

  const haystack = `${normalizeText(venue)} ${normalizeText(title)}`;
  const ranked = [...loadAllComuni()].sort((a, b) => b.name.length - a.name.length);
  const hits = matchComuneNames(haystack, ranked, (entry) => entry.name);
  if (hits.length) {
    warnIfAmbiguousComuneMatch({ venue, title }, hits, (entry) => entry.name);
    const winner = hits[0];
    return { comune: winner.name, canton: winner.canton, method: 'exact-nationwide' };
  }

  if (!hint || hint === 'TI') {
    const regionKey = normalizeText(region);
    if (regionKey && REGION_TO_COMUNE[regionKey]) {
      const mapped = REGION_TO_COMUNE[regionKey];
      if (loadCantonComuni('TI').includes(mapped)) return { comune: mapped, canton: 'TI', method: 'region' };
    }
  }
  // #3739: comune text-matching failed entirely, but the caller supplied a
  // high-confidence canton signal that IS a real canton — keep it rather
  // than discarding a known-good signal (previously this fell all the way
  // through to canton: null too, so a resolvable canton with just an
  // unmatched venue string still hit the SSG plugin's `|| 'TI'` default and
  // got mislabeled as a Ticino event).
  if (hint && isValidCantonCode(hint)) {
    return { comune: null, canton: hint, method: 'canton-hint' };
  }
  return { comune: null, canton: null, method: null };
}

// ── Italian frontier comuni geo-matching ──────────────────────
// haversineKm now lives in ./haversine.mjs, a leaf with no imports. Imported
// AND re-exported, not `export ... from`: this module calls it itself, and a
// bare re-export forwards the name without binding it in local scope, so the
// internal callers would hit a ReferenceError. Import it from the leaf directly
// when you only need the distance and not this module's canton-slug dependency
// (issue #4974 item 3).
import { haversineKm } from './haversine.mjs';
export { haversineKm };

/**
 * Italian border comuni (data/municipalities.ts, 518 comuni across 11
 * provinces) do not have their own crawled event source — guidle and
 * myswitzerland only index Swiss events. Instead, a CH event near the border
 * IS relevant to a frontaliere living there ("eventi vicino a te"), so events
 * with known geo-coordinates are geo-linked to nearby Italian frontier comuni
 * at assemble time.
 *
 * Returns up to 5 comune names within `maxKm` (nearest first), or `[]` when
 * the event has no geo or nothing is within range.
 */
export function resolveItalianFrontierComuni(geo, { maxKm = 15 } = {}) {
  const lat = geo?.lat;
  const lng = geo?.lng;
  if (typeof lat !== 'number' || typeof lng !== 'number' || Number.isNaN(lat) || Number.isNaN(lng)) return [];
  return MUNICIPALITIES.map((m) => ({ name: m.name, km: haversineKm(lat, lng, m.lat, m.lng) }))
    .filter((m) => m.km <= maxKm)
    .sort((a, b) => a.km - b.km)
    .slice(0, 5)
    .map((m) => m.name);
}

// ── Event image mirroring ──────────────────────────────────────
// Crawled event images MUST NOT be hotlinked (the source site must never see
// a request originating from a real visitor's browser) — download once at
// crawl time, store under public/images/events/, and let the existing CDN
// offload pipeline (scripts/offload-generated-images-cdn.mjs,
// services/cdnImageBase.ts) serve them from our own domain, same as
// brand/provider logos. Idempotent: skips the network fetch for anything the
// manifest below already lists, so re-running a crawler doesn't re-download
// unchanged images.
//
// The images are written under public/images/events/ but are NOT committed
// (#6163, .gitignore): the directory holds ONLY what the current run mirrored,
// which is exactly what crawl-events.yml uploads to the CDN before it exits.
const EVENT_IMAGE_DIR = path.join(REPO_ROOT, 'public', 'images', 'events');
// Resolved LAZILY and honours EVENTS_IMAGE_DIR, like the manifest path below:
// the tests mirror into a tmpdir instead of creating (and then deleting) image
// files under public/images/events/ in the checkout.
function eventImageDir() {
  const override = process.env.EVENTS_IMAGE_DIR;
  return override ? path.resolve(override) : EVENT_IMAGE_DIR;
}
// Committed index of every image already mirrored to the CDN, `<stableId>` ->
// `<ext>` (issue #6163). It replaces the existsSync() probe below as the
// authoritative "do we already have this one?" answer, because the 5'568
// mirrored files are no longer in git: they are 4'108 MB — 59% of the tracked
// tree — and every one of them is already served from
// cdn.frontaliereticino.ch (verified exhaustively, all 5'568 → 200 image/*,
// not sampled). Without an index that survives without the bytes, the probe
// would miss on every event every night and the crawler would re-download the
// whole catalogue from the source sites daily — the exact traffic the
// no-hotlink requirement exists to prevent, and it would re-fill the directory
// in git, undoing the removal.
//
// Path is resolved LAZILY and honours EVENTS_IMAGE_MANIFEST_PATH so a test can
// point it at a temp file: a module-scope const would make every mirror test
// rewrite the tracked 294 KB manifest as a side effect, and a crashed test
// would leave it dirty for whatever stages `data/` next.
const EVENT_IMAGE_MANIFEST_REL = path.join('data', 'events-image-manifest.json');
function eventImageManifestPath() {
  const override = process.env.EVENTS_IMAGE_MANIFEST_PATH;
  return override ? path.resolve(override) : path.join(REPO_ROOT, EVENT_IMAGE_MANIFEST_REL);
}

// `null` = not loaded yet; `false` = load FAILED (see loadEventImageManifest).
let eventImageManifest = null;
let eventImageManifestFile = null;

/**
 * Read the manifest once per process, keyed by the resolved path so a test that
 * re-points EVENTS_IMAGE_MANIFEST_PATH gets a fresh read instead of the
 * previous file's cache.
 *
 * A missing or unparseable manifest returns `false`, NOT an empty object, and
 * that distinction is the whole safety property: an empty object is a perfectly
 * valid manifest that happens to know nothing, so recording into it and writing
 * it back would replace a 5'568-entry tracked index with today's handful of
 * entries — and the next run would then re-download every image the truncated
 * manifest forgot. Fail-closed: no index, no write. The run still works (it
 * falls through to the existsSync probe and, failing that, re-downloads), it
 * just refuses to persist a file it cannot have merged correctly.
 */
function loadEventImageManifest() {
  const file = eventImageManifestPath();
  if (eventImageManifest !== null && eventImageManifestFile === file) return eventImageManifest;
  eventImageManifestFile = file;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not a JSON object');
    eventImageManifest = parsed;
  } catch (err) {
    console.warn(
      `::warning::[events] image manifest unreadable at ${file} (${err?.message || err}) — ` +
        'mirrored images cannot be deduped this run and the manifest will NOT be rewritten ' +
        '(refusing to truncate a tracked index)',
    );
    eventImageManifest = false;
  }
  return eventImageManifest;
}

/**
 * Record one newly mirrored image and persist immediately.
 *
 * Written per image rather than once at the end of the run on purpose: this
 * job has a documented history of being killed by `timeout-minutes` before its
 * final commit step (see the two "survives downstream failures" steps in
 * .github/workflows/crawl-events.yml — myswitzerland lost a month of progress
 * to exactly that). A manifest flushed only at the end would be lost the same
 * way, and the cost of losing it is re-downloading the whole catalogue. At
 * ~300 KB and a few hundred new images a night the rewrite is not worth
 * optimising away.
 */
function recordEventImage(safeId, ext) {
  const manifest = loadEventImageManifest();
  if (manifest === false) return;
  if (manifest[safeId] === ext) return;
  manifest[safeId] = ext;
  const sorted = {};
  for (const key of Object.keys(manifest).sort()) sorted[key] = manifest[key];
  eventImageManifest = sorted;
  try {
    const file = eventImageManifestPath();
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
  } catch (err) {
    console.warn(`::warning::[events] could not write image manifest: ${err?.message || err}`);
  }
}

/** Test seam: drop the in-process manifest cache. */
export function resetEventImageManifestCache() {
  eventImageManifest = null;
  eventImageManifestFile = null;
}
// Accept print-resolution source files before the bounded 1600x1600 re-encode
// below. The previous 4 MiB guard dropped valid MySwitzerland originals (the
// affected catalog examples are 5.2 MiB and 17.5 MiB); 20 MiB still rejects
// clearly mis-served assets without allowing unbounded downloads.
export const EVENT_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
const EVENT_IMAGE_USER_AGENT = 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch)';

// Re-encode before storing: the source sites serve print-resolution originals
// (measured 2026-08-20 over the whole folder: 4'089 jpg/png averaging 936-1'226 KB,
// the largest 4.1 MB), and this crawler runs daily, so storing the bytes verbatim
// added 3'154 MB to the repo in 30 days — 46% of the entire tracked tree in a
// single month. 1600px is deliberately above what any layout requests, so the
// saving comes from the format and not from throwing away resolution: on a
// 12-file sample spanning the size distribution, most sources are already
// <=1600px wide and are not resized at all, yet the sample still comes down 87%.
const EVENT_IMAGE_MAX_WIDTH = 1600;
// Portrait sources (extreme aspect ratio) had no bound on the resulting
// height: `resize({ width })` alone only constrains the horizontal axis, so a
// very tall source stayed very tall after re-encoding. Same cap as the width
// — `fit: 'inside'` only applies whichever bound is actually the binding one
// for a given source, so ordinary landscape photos resize exactly as before.
const EVENT_IMAGE_MAX_HEIGHT = 1600;
const EVENT_IMAGE_WEBP_QUALITY = 82;
const EVENT_IMAGE_WEBP_EFFORT = 6;
// Body cancellation is cleanup, not part of the response verdict. Keep a
// source that stops acknowledging a broken upstream instead of letting one
// stalled cancel hold the serial crawler forever.
const EVENT_IMAGE_CANCEL_TIMEOUT_MS = 1_000;

/**
 * Read a response body without ever accumulating more than maxBytes.
 * Content-Length is an early rejection; chunked responses and lying lengths
 * are still bounded while the stream is consumed. The body is cancelled on
 * every oversize path so a rejected image cannot strand a crawler connection.
 *
 * Allocation follows what the upstream declared or actually sent, never the
 * cap: a declared length (already <= maxBytes) is preallocated exactly; a
 * chunked response keeps its chunks and concatenates them once, so an image
 * served without Content-Length no longer reserves the full 20 MiB cap. The
 * per-response cap is unchanged. This bounds the reserved ArrayBuffer memory,
 * not RSS: the old uninitialised cap buffer was mostly never paged in (before
 * and after measurements are in corpus PR
 * nanakokyobashi-rgb/frontaliere-articles#1770; ported to the site in #9729).
 */
async function readEventImageBody(response, maxBytes) {
  const rawContentLength = response.headers.get('content-length');
  const parsedContentLength = rawContentLength === null ? NaN : Number(rawContentLength);
  const declaredLength = Number.isSafeInteger(parsedContentLength) && parsedContentLength >= 0
    ? parsedContentLength
    : null;
  if (declaredLength !== null && declaredLength > maxBytes) {
    await cancelEventImageResponse(response);
    return null;
  }

  const reader = response.body?.getReader?.();
  if (!reader) {
    await cancelEventImageResponse(response);
    return null;
  }

  const capacity = declaredLength ?? maxBytes;
  const buffer = declaredLength === null ? null : Buffer.allocUnsafe(capacity);
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const chunkBytes = value?.byteLength;
      if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 0
        || totalBytes > maxBytes - chunkBytes || totalBytes > capacity - chunkBytes) {
        await awaitEventImageCleanup(() => reader.cancel('event image exceeds byte limit'));
        return null;
      }
      if (chunkBytes === 0) continue;

      // The chunk's bytes as a view: over a bare ArrayBuffer `buffer.set(value)`
      // copied nothing (no `length`) and `Buffer.from(value)` shared the
      // producer's memory; a typed array other than Uint8Array would be copied
      // element by element instead of byte by byte.
      const bytes = value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      if (buffer) buffer.set(bytes, totalBytes);
      // A copy, not the chunk itself: a reader may hand back the same buffer
      // on every read (corpus nanakokyobashi-rgb/frontaliere-articles#1906).
      else chunks.push(Buffer.from(bytes));
      totalBytes += chunkBytes;
    }
    return buffer ? buffer.subarray(0, totalBytes) : Buffer.concat(chunks, totalBytes);
  } catch (error) {
    await awaitEventImageCleanup(() => reader.cancel());
    throw error;
  } finally {
    releaseEventImageReader(reader);
  }
}

/**
 * Releasing the reader lock is cleanup, like the cancel above: it must never
 * replace the verdict already reached. Current Node/undici streams reject any
 * pending read instead of throwing, but older WHATWG implementations and
 * polyfilled bodies throw a TypeError from `releaseLock()` (pending read, or
 * a stream left mid-cancel by the bounded cleanup timeout). Thrown from the
 * `finally`, that error would turn a fully read image into `null`.
 */
function releaseEventImageReader(reader) {
  try {
    reader.releaseLock?.();
  } catch {
    // The byte/size verdict stays authoritative.
  }
}

function extFromContentType(contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('png')) return 'png';
  if (ct.includes('webp')) return 'webp';
  if (ct.includes('gif')) return 'gif';
  if (ct.includes('avif')) return 'avif';
  return 'jpg';
}

/**
 * Re-encode a downloaded event image to WebP, capped at EVENT_IMAGE_MAX_WIDTH
 * x EVENT_IMAGE_MAX_HEIGHT (whichever bound is binding for the source's
 * aspect ratio).
 * Returns `{ buf, ext }` — always something storable, never throws.
 *
 * Two deliberate fallbacks to the original bytes, both of which keep the image
 * rather than losing it:
 *   • sharp unavailable or unable to decode → store the source as-is. The job of
 *     this function is to mirror the image; an optimiser that fails must not cost
 *     the events funnel its picture. It logs, because a silent fallback here means
 *     the growth quietly resumes.
 *   • re-encode came out no smaller → keep the original. Sources that already
 *     serve an optimised WebP (ge-agenda ships 2.5-5 KB files) would otherwise be
 *     made bigger by a pointless round-trip. Same guard as
 *     scripts/backfill-blog-webp.mjs.
 */
async function encodeEventImage(buf, contentType) {
  const originalExt = extFromContentType(contentType);
  try {
    const sharp = (await import('sharp')).default;
    const out = await sharp(buf)
      .resize({ width: EVENT_IMAGE_MAX_WIDTH, height: EVENT_IMAGE_MAX_HEIGHT, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: EVENT_IMAGE_WEBP_QUALITY, effort: EVENT_IMAGE_WEBP_EFFORT })
      .toBuffer();
    if (out.length >= buf.length) return { buf, ext: originalExt };
    return { buf: out, ext: 'webp' };
  } catch (err) {
    console.warn(`[events] image re-encode failed, storing original: ${err?.message || err}`);
    return { buf, ext: originalExt };
  }
}

async function awaitEventImageCleanup(cleanup) {
  let timer;
  try {
    await Promise.race([
      Promise.resolve().then(cleanup),
      new Promise((resolve) => {
        timer = setTimeout(resolve, EVENT_IMAGE_CANCEL_TIMEOUT_MS);
      }),
    ]);
  } catch {
    // The size/type verdict remains authoritative even if cleanup rejects.
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function cancelEventImageResponse(response) {
  await awaitEventImageCleanup(() => response?.body?.cancel?.());
}

/**
 * Download an allowlisted event source image once and store it locally under
 * `public/images/events/<sourceKey>-<rawId>.<ext>`. Returns the site-relative
 * path (e.g. `/images/events/openagenda-Acv6rYJ.webp`) on success, or `null` on any
 * failure (unlicensed source, missing URL, network error, oversized/non-image
 * response) — callers
 * MUST treat a null return as "no image" (never fall back to the original
 * remote URL, that would defeat the no-hotlink requirement).
 *
 * The stored extension is normally `webp` — encodeEventImage re-encodes what
 * was downloaded; the source's own extension survives only when that is
 * skipped.
 *
 * @param {string} sourceKey - source registry key checked against the image licence policy
 */
export async function mirrorEventImage(sourceUrl, stableId, sourceKey) {
  // Gate before manifest/disk probes: a stale entry from a previously allowed
  // run must not resurrect an image after its source licence is revoked.
  if (!isEventImageSourceAllowed(sourceKey)) return null;
  if (!sourceUrl || !/^https?:\/\//i.test(sourceUrl)) return null;
  const safeId = String(stableId || '').replace(/[^a-zA-Z0-9:_-]/g, '').replace(/:/g, '-');
  if (!safeId) return null;

  const imageDir = eventImageDir();
  mkdirSync(imageDir, { recursive: true });
  // 1. The committed manifest — the only probe that still works now that the
  //    mirrored bytes live on the CDN instead of in git.
  const manifest = loadEventImageManifest();
  const knownExt = manifest === false ? null : manifest[safeId];
  if (typeof knownExt === 'string' && knownExt) return `/images/events/${safeId}.${knownExt}`;
  // 2. On-disk fallback, kept deliberately: within a single run the crawler
  //    writes real files (which the CDN push step then uploads), and a manifest
  //    that failed to load leaves this as the only dedup left. It costs four
  //    stat() calls and is the difference between "re-download one image" and
  //    "re-download the catalogue".
  const existingMatch = ['jpg', 'jpeg', 'png', 'webp']
    .map((ext) => path.join(imageDir, `${safeId}.${ext}`))
    .find((p) => existsSync(p));
  if (existingMatch) return `/images/events/${path.basename(existingMatch)}`;

  try {
    const res = await fetch(sourceUrl, { headers: { 'User-Agent': EVENT_IMAGE_USER_AGENT } });
    if (!res.ok) {
      await cancelEventImageResponse(res);
      return null;
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.startsWith('image/')) {
      await cancelEventImageResponse(res);
      return null;
    }
    const raw = await readEventImageBody(res, EVENT_IMAGE_MAX_BYTES);
    if (!raw || raw.byteLength === 0) return null;
    const { buf, ext } = await encodeEventImage(raw, contentType);
    const fileName = `${safeId}.${ext}`;
    writeFileSync(path.join(imageDir, fileName), buf);
    recordEventImage(safeId, ext);
    return `/images/events/${fileName}`;
  } catch {
    return null;
  }
}

// ── Referral tracking ────────────────────────────────────────
/**
 * Outbound "official site" CTA URL with UTM referral tagging — same shape as
 * `build-plugins/jobsSeoPagesPlugin.ts`'s `referralUrl()` for job postings
 * (§6: one UTM-tagging convention, not a copy per feature), campaign renamed
 * for events. A verified expired source detail may resolve to its official
 * source homepage via `eventSourceUrl`; all other URLs are preserved. On a
 * malformed `rawUrl` it is returned unchanged rather than dropped.
 */
export function eventReferralUrl(rawUrl, event) {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  const sourceUrl = eventSourceUrl(rawUrl, event);
  try {
    const u = new URL(sourceUrl);
    u.searchParams.set('utm_source', 'frontaliereticino');
    u.searchParams.set('utm_medium', 'referral');
    u.searchParams.set('utm_campaign', 'events');
    u.searchParams.set('utm_content', String(event?.id || event?.sourceKey || '').trim());
    return u.toString();
  } catch {
    return sourceUrl;
  }
}

// ── Free geocoding (OpenStreetMap Nominatim, cached) ──────────
// tio-agenda cards never carry `geo`/`address` (only guidle/myswitzerland do),
// so a detail page for a tio-agenda event previously had nothing to put on a
// map. Nominatim is free (no API key) but requires a custom User-Agent and a
// polite ≤1 req/s rate — the caller (crawl-tio-agenda.mjs) is responsible for
// pacing; this module only owns the disk cache so a venue already resolved on
// a previous crawl run never re-hits the network.
const GEOCODE_CACHE_PATH = path.join(REPO_ROOT, 'data', 'events-geocode-cache.json');
const NOMINATIM_USER_AGENT = 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch)';

/**
 * True when a HTTP-200 Nominatim body is a server-side failure rather than an
 * answer: the API replies to an internal error with `{"error": "Unable to
 * geocode"}` (or `{"error": {code, message}}`), which parses as a perfectly
 * ordinary JSON object. Both cached geocoders below persist their negatives to
 * disk (`data/events-geocode-cache.json`, committed by crawl-events.yml), so
 * reading such a body as "no match" would turn a transient hiccup into a
 * PERMANENT null: that venue/coordinate would never be looked up again. Treat
 * it like a non-200 — return null WITHOUT caching, retry next run.
 */
function isNominatimErrorPayload(data) {
  return !data || typeof data !== 'object' || 'error' in data;
}

/** Load the on-disk geocode cache (`{ [normalizedQuery]: {lat,lng} | null }`). */
export function loadGeocodeCache() {
  try {
    if (!existsSync(GEOCODE_CACHE_PATH)) return {};
    const raw = JSON.parse(readFileSync(GEOCODE_CACHE_PATH, 'utf-8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

/** Persist the geocode cache back to disk (pretty-printed, stable diffs). */
export function saveGeocodeCache(cache) {
  writeFileSync(GEOCODE_CACHE_PATH, `${JSON.stringify(cache, null, 2)}\n`, 'utf-8');
}

/**
 * Resolve a free-text location query (e.g. "Teatro Sociale, Bellinzona,
 * Ticino, Switzerland") to `{lat, lng}` via the free OpenStreetMap Nominatim
 * search API, restricted to Switzerland. Cached in `cache` (pass the object
 * returned by `loadGeocodeCache`, mutated in place — caller saves it once
 * after a run, not per-call). A cached `null` (no match found previously) is
 * honored without a repeat network call. Never fabricates coordinates: a
 * genuine no-result caches `null`, while a failure (non-200, error payload,
 * network/timeout) returns `null` WITHOUT caching, so it is retried.
 */
export async function geocodeVenue(query, cache, fetchImpl = fetch) {
  const key = normalizeText(query);
  if (!key) return null;
  if (Object.prototype.hasOwnProperty.call(cache, key)) return cache[key];

  try {
    const params = new URLSearchParams({ q: query, format: 'json', limit: '1', countrycodes: 'ch' });
    const res = await fetchImpl(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      headers: { 'User-Agent': NOMINATIM_USER_AGENT },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null; // transient failure — don't cache, retry next run
    const data = await res.json();
    // 200 + error payload (or any non-array body): a failure, not a no-match.
    if (isNominatimErrorPayload(data) || !Array.isArray(data)) return null;
    const hit = data[0] ?? null;
    const lat = hit ? Number.parseFloat(hit.lat) : NaN;
    const lng = hit ? Number.parseFloat(hit.lon) : NaN;
    const geo = Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
    cache[key] = geo;
    return geo;
  } catch {
    return null; // network/timeout — don't cache, retry next run
  }
}
// ── Reverse geocoding: geo → comune/canton (issue #7328) ──────
// `resolveComuneNationwide` attributes an event by TEXT-MATCHING venue/title
// against the current BFS comune list, plus the source's canton hint. That
// misses a whole class of perfectly real Swiss locations: comuni fused after
// the names in the list were minted ("Schwende" → Schwende-Rüte, AI, 2022),
// frazioni that are not comuni themselves ("Bichwil" → Oberuzwil, SG) and
// plain non-municipal toponyms ("Gondelbahn Rothorn 1"). Measured on
// data/events.json (2026-09-04): 1235 future events had neither comune nor
// canton — and 1234 of them carried perfectly good `geo.lat/lng`. They all
// land in the UNRESOLVED_CANTON_KEY bucket instead of on the cantonal/comunal
// hub they belong to.
//
// So: when text-matching finds nothing, ASK THE COORDINATES. The free
// OpenStreetMap Nominatim REVERSE endpoint at `zoom=10` answers at exactly
// the Swiss municipality admin level (the Schwende point above resolves to
// "Schwende-Rüte" with `ISO3166-2-lvl4: CH-AI`), and the result is kept ONLY
// when the canton is a real canton code and the returned name is a real BFS
// comune of that canton — otherwise just the canton survives, which is still
// the difference between a cantonal hub and the junk bucket.
//
// Cached on disk in the SAME file as `geocodeVenue` (crawl-events.yml already
// commits `data/events-geocode-cache.json` after both nationwide crawlers),
// namespaced by the `#revgeo@` key prefix so the two lookup directions cannot
// collide: forward keys are `normalizeText(query)` output, which never starts
// with that prefix. Never fabricates anything — a non-CH point, an unknown
// canton, no match or any network failure leaves the event exactly as it is
// today.
const REVERSE_GEOCODE_KEY_PREFIX = '#revgeo@';

/** Nominatim usage policy caps free/anonymous use at ~1 request/second. */
export const REVERSE_GEOCODE_DELAY_MS = 1100;

/**
 * Cache key for a coordinate pair, rounded to 4 decimals (~11 m): two events
 * in the same building must share one lookup, or the cache never converges.
 */
export function reverseGeocodeCacheKey(lat, lng) {
  return `${REVERSE_GEOCODE_KEY_PREFIX}${lat.toFixed(4)},${lng.toFixed(4)}`;
}

let _comuneByCantonIndex = null;

/**
 * Map a free-text municipality name (as OSM spells it) to the canonical BFS
 * comune name of `canton`, or null when that canton has no such comune —
 * the guard that keeps a Nominatim answer from inventing a municipality.
 */
function bfsComuneName(canton, name) {
  if (!_comuneByCantonIndex) {
    _comuneByCantonIndex = new Map();
    for (const entry of loadAllComuni()) {
      _comuneByCantonIndex.set(`${entry.canton}|${normalizeText(entry.name)}`, entry.name);
    }
  }
  const key = normalizeText(name);
  return key ? _comuneByCantonIndex.get(`${canton}|${key}`) ?? null : null;
}

/**
 * Resolve `{lat, lng}` to `{ comune, canton }` via Nominatim reverse geocoding,
 * cached in `cache` (the object returned by `loadGeocodeCache`, mutated in
 * place — the caller saves it once after a run, not per-call). `comune` is
 * null when the point is inside a known canton but its municipality does not
 * match any BFS comune name; the whole result is null when nothing usable
 * came back. A cached null is honoured without a repeat network call.
 */
export async function reverseGeocodeComune(geo, cache, fetchImpl = fetch) {
  const lat = geo?.lat;
  const lng = geo?.lng;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const key = reverseGeocodeCacheKey(lat, lng);
  if (Object.prototype.hasOwnProperty.call(cache, key)) return cache[key];

  try {
    const params = new URLSearchParams({
      lat: String(lat),
      lon: String(lng),
      format: 'jsonv2',
      addressdetails: '1',
      zoom: '10',
    });
    const res = await fetchImpl(`https://nominatim.openstreetmap.org/reverse?${params.toString()}`, {
      headers: { 'User-Agent': NOMINATIM_USER_AGENT },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null; // transient failure — don't cache, retry next run
    const data = await res.json();
    // 200 + error payload, or a body without `addressdetails` at all: the
    // lookup failed server-side. Checked BEFORE the country branch below,
    // which would otherwise read an empty address as "not in Switzerland"
    // and cache that null forever.
    if (isNominatimErrorPayload(data) || !data.address || typeof data.address !== 'object') {
      return null; // transient failure — don't cache, retry next run
    }
    const address = data.address;
    // Events abroad exist in these feeds (guidle indexes border regions): a
    // non-CH point has no canton, and must never be forced into one.
    if (String(address.country_code || '').toLowerCase() !== 'ch') {
      cache[key] = null;
      return null;
    }
    const canton = String(address['ISO3166-2-lvl4'] || '').replace(/^CH-/i, '').toUpperCase();
    if (!canton || !isValidCantonCode(canton)) {
      cache[key] = null;
      return null;
    }
    const osmName =
      address.municipality || address.city || address.town || address.village || address.hamlet || data?.name || '';
    const hit = { comune: bfsComuneName(canton, osmName), canton };
    cache[key] = hit;
    return hit;
  } catch {
    return null; // network/timeout — don't cache, retry next run
  }
}

/**
 * Fill `comune`/`canton` from `geo` on every event the text-matching stage
 * left with neither (see the section header above). MUTATES `events` in
 * place and returns `{ lookups, comuneFilled, cantonFilled }` for the crawler
 * log line.
 *
 * Paced and budgeted, because at ≤1 req/s the first-ever pass over a backlog
 * of ~1200 coordinates would eat the crawl workflow's whole wall clock:
 * `maxLookups`/`deadline` bound the NETWORK calls of a single run (cached
 * coordinates are free and never counted), and whatever is left over is
 * picked up by the next run against a warmer cache. Events that already have
 * an attribution, or no usable coordinates, are never touched.
 *
 * `reverseFn` is injectable so tests verify the enrichment without network.
 */
export async function enrichEventsWithGeoComune(
  events,
  cache,
  { reverseFn = reverseGeocodeComune, deadline = Infinity, maxLookups = Infinity, delayMs = REVERSE_GEOCODE_DELAY_MS } = {},
) {
  let lookups = 0;
  let comuneFilled = 0;
  let cantonFilled = 0;
  for (const ev of events) {
    if (ev.comune || ev.canton) continue;
    const lat = ev.geo?.lat;
    const lng = ev.geo?.lng;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const cached = Object.prototype.hasOwnProperty.call(cache, reverseGeocodeCacheKey(lat, lng));
    if (!cached && (lookups >= maxLookups || Date.now() >= deadline)) continue; // resumes next run
    const hit = await reverseFn(ev.geo, cache);
    if (!cached) {
      lookups += 1;
      if (delayMs > 0) await sleep(delayMs);
    }
    if (!hit?.canton) continue;
    ev.canton = hit.canton;
    cantonFilled += 1;
    if (hit.comune) {
      ev.comune = hit.comune;
      comuneFilled += 1;
    }
  }
  return { lookups, comuneFilled, cantonFilled };
}

// ── Title translation cache ────────────────────────────────────
// tio-agenda cards carry no `titleByLocale` at all (unlike guidle/
// myswitzerland — see file header), so every en/de/fr locale falls back to
// the raw Italian title. Translating is cheap (free-translate.mjs cascade)
// but the crawler rewrites its whole slice from scratch every run (no
// historical merge — see crawl-tio-agenda.mjs main()), so without a disk
// cache the SAME recurring event title would be re-translated every single
// day forever. Cached here by normalized Italian title so only genuinely new
// titles cost a network call.
const TRANSLATION_CACHE_REL = path.join('data', 'events-translation-cache.json');
function eventTranslationCachePath() {
  const override = process.env.EVENTS_TRANSLATION_CACHE_PATH;
  return override ? path.resolve(override) : path.join(REPO_ROOT, TRANSLATION_CACHE_REL);
}

// `null` = not loaded yet; `false` = an existing cache could not be read and
// must never be replaced with a smaller fallback object on this run.
let eventTranslationCache = null;
let eventTranslationCacheFile = null;
let eventTranslationCacheWritable = true;

/**
 * Load the on-disk title translation cache
 * (`{ [normalizedItTitle]: {en?,de?,fr?} }`). Un valore `null` in uno slot e'
 * il memo di un passthrough: la cascata ha gia' stabilito che la sorgente e'
 * identica in quella lingua, quindi non va ripagata (vedi `fillLocaleGaps`).
 */
export function loadEventTitleTranslationCache() {
  const file = eventTranslationCachePath();
  if (eventTranslationCache !== null && eventTranslationCacheFile === file) return eventTranslationCache;
  eventTranslationCacheFile = file;
  eventTranslationCacheWritable = true;
  try {
    if (!existsSync(file)) {
      eventTranslationCache = {};
      return eventTranslationCache;
    }
    const raw = JSON.parse(readFileSync(file, 'utf-8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not a JSON object');
    eventTranslationCache = raw;
  } catch (err) {
    eventTranslationCacheWritable = false;
    eventTranslationCache = {};
    console.warn(
      `::warning::[events] translation cache unreadable at ${file} (${err?.message || err}) — ` +
        'fallback translations remain usable, but the cache will NOT be rewritten',
    );
  }
  return eventTranslationCache;
}

/** Test seam: drop the in-process translation-cache state. */
export function resetEventTitleTranslationCache() {
  eventTranslationCache = null;
  eventTranslationCacheFile = null;
  eventTranslationCacheWritable = true;
}

/**
 * Persist the title translation cache back to disk (pretty-printed, stable
 * diffs). A cache that existed but could not be read is not safe to overwrite:
 * `{}` is a valid fallback for continuing the crawl, but it is not evidence
 * that the tracked cache was empty.
 */
export function saveEventTitleTranslationCache(cache) {
  const file = eventTranslationCachePath();
  if (!cache || typeof cache !== 'object' || Array.isArray(cache)) {
    console.warn(`::warning::[events] refusing to write invalid translation cache at ${file}`);
    return false;
  }
  // Do not rely on callers having loaded first: a direct save must also
  // preserve an existing malformed/truncated file instead of replacing it.
  if (eventTranslationCache === null || eventTranslationCacheFile !== file) {
    loadEventTitleTranslationCache();
  }
  if (eventTranslationCacheFile === file && eventTranslationCacheWritable === false) {
    console.warn(`::warning::[events] refusing to overwrite unreadable translation cache at ${file}`);
    return false;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(cache, null, 2)}\n`, 'utf-8');
  eventTranslationCache = cache;
  eventTranslationCacheFile = file;
  eventTranslationCacheWritable = true;
  return true;
}

// ── Cross-locale fallback translation (issue #3741) ──────────────────────
// tio-agenda (crawl-tio-agenda.mjs `enrichEventsWithTranslations`) already
// runs the free-translate.mjs cascade for its own locale-less IT-only cards.
// The two nationwide sources (guidle, myswitzerland) DO ship real per-locale
// `titleByLocale`/`descriptionByLocale` text, but the organizer very often
// leaves it duplicated verbatim across locales instead of translating it —
// verified live: 699/854 myswitzerland events and 89/97 guidle events carry
// identical text in every present locale (vs 0/133 for tio-agenda). A locale
// slot counts as "untranslated" when it is missing OR its normalized text
// collides with another present locale's normalized text; those slots get
// machine-translated from the first present, non-colliding locale (in
// `locales` priority order), or from the first present locale if ALL of them
// collide. Shared here (not copy-pasted into both crawlers, AGENTS.md §6) and
// reuses the SAME on-disk cache as `loadEventTitleTranslationCache` — a
// compound key (`fieldType::sourceLocale::normalizedSourceText`) keeps new
// entries collision-free against tio-agenda's own bare-title keys.
const LOCALE_FALLBACK_DELAY_MS = 200;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Variante che riporta anche il MOTIVO della stringa vuota (passthrough vs
// motore giu'), necessaria per memoizzare solo il primo. Il seam iniettabile
// dei test resta a stringa: `asTranslationResult` accetta entrambe le forme.
const DEFAULT_TRANSLATE_FN = freeTranslateWithRetryDetailed;

/**
 * Which locales in `byLocale` (a `titleByLocale`/`descriptionByLocale`-shaped
 * map) need a machine translation: missing, or textually identical (after
 * accent/case/whitespace normalization) to another present locale. Pure — no
 * network, no mutation. Exported for direct unit testing.
 */
export function localesNeedingTranslation(byLocale, locales = ['it', 'en', 'de', 'fr']) {
  // Predicato severo: un motore MT o un export CSV che scrive `NULL` nella
  // colonna vuota conterebbe come locale PRESENTE e il titolo `null` resterebbe
  // nel record pubblicato.
  const present = locales.filter((l) => hasUsableContentText(byLocale?.[l]));
  const normalized = new Map();
  const counts = new Map();
  for (const l of present) {
    const n = normalizeText(byLocale[l]).replace(/\s+/g, ' ');
    normalized.set(l, n);
    counts.set(n, (counts.get(n) || 0) + 1);
  }
  const needing = [];
  for (const l of locales) {
    if (!present.includes(l)) {
      needing.push(l);
    } else if ((counts.get(normalized.get(l)) || 0) > 1) {
      needing.push(l); // duplicate of another present locale — treat as untranslated
    }
  }
  return needing;
}

/**
 * Fill in missing/duplicate locales of ONE `titleByLocale`/
 * `descriptionByLocale` map via the free translation cascade, memoized on
 * disk in `cache` (caller loads/saves once per run, same convention as
 * `loadEventTitleTranslationCache`). Returns a NEW map — never mutates
 * `byLocale` — or the SAME reference when nothing needs translating.
 *
 * Memoizza DUE esiti, non uno: la traduzione riuscita e il passthrough (la
 * cascata rende `''` perche' la sorgente e' gia' identica nella lingua
 * target). Senza il secondo, dal #7750 in poi ogni titolo legittimamente
 * uguale fra it/en ripagava l'intera cascata a ogni run, per sempre.
 */
async function fillLocaleGaps(byLocale, cache, { fieldType, locales, delayMs, translateFn }) {
  const needing = localesNeedingTranslation(byLocale, locales);
  if (needing.length === 0) return byLocale;

  const present = locales.filter((l) => hasUsableContentText(byLocale?.[l]));
  if (present.length === 0) return byLocale;
  const sourceLocale = present.find((l) => !needing.includes(l)) || present[0];
  const sourceText = byLocale[sourceLocale];
  const normalizedSource = normalizeText(sourceText).replace(/\s+/g, ' ');

  const updated = { ...byLocale };
  for (const target of needing) {
    if (target === sourceLocale) continue;
    // La traduzione e' pura rispetto a tipo, lingua e testo: mantenere la
    // chiave condivisa fra eventi deduplica titoli identici senza includere un
    // id evento o un sourceKey costante del crawler.
    const cacheKey = `${fieldType}::${sourceLocale}::${normalizedSource}`;
    const entry = cache[cacheKey] || {};
    if (Object.prototype.hasOwnProperty.call(entry, target)) {
      // `null` = passthrough memoizzato (vedi sotto): esito noto, nessuna rete.
      const memo = entry[target];
      if (memo === null) continue;
      // Solo testo non vuoto e utilizzabile e' un memo positivo autoritativo.
      // Un valore vuoto/legacy non deve congelare lo slot duplicato alla
      // sorgente: si ritenta e si sostituisce il memo corrotto.
      if (hasUsableContentText(memo)) {
        updated[target] = memo;
        continue;
      }
    }
    const { text: translated, passthrough } = asTranslationResult(
      await translateFn({ text: sourceText, sourceLang: sourceLocale, targetLang: target, fieldType, maxRetries: 1 }),
    );
    if (hasUsableContentText(translated)) {
      cache[cacheKey] = { ...entry, [target]: translated };
      updated[target] = translated;
      if (translateFn === DEFAULT_TRANSLATE_FN) await sleep(delayMs);
    } else if (passthrough) {
      // La cascata ha stabilito che la sorgente e' gia' identica in `target`
      // («Locarno Film Festival», i toponimi): esito deterministico, si
      // memoizza come `null` cosi' il prossimo run non ripaga l'intera
      // cascata sulla stessa stringa. Marker e non la sorgente di proposito:
      // scrivere la sorgente riempirebbe uno slot MANCANTE con testo italiano
      // pubblicato sotto /de/, cioe' il difetto che la guardia #7750 esiste
      // per impedire. Lo slot resta com'era — zero byte pubblicati cambiano.
      cache[cacheKey] = { ...entry, [target]: null };
    }
  }
  return updated;
}

/**
 * Enrich a batch of SiteEvent-shaped records — fills gaps in both
 * `titleByLocale` and `descriptionByLocale` for every event, memoized via
 * `cache` (load once, mutate, save once — see
 * `loadEventTitleTranslationCache`/`saveEventTitleTranslationCache`). Returns
 * a NEW array; events are shallow-copied, never mutated in place. Used by
 * `crawl-myswitzerland-events.mjs` and `crawl-guidle-events.mjs`; `translateFn`
 * is injectable so tests never hit the network.
 *
 * `deadline` (epoch ms, opt-in) caps this stage's wall clock. Past it the
 * remaining events are passed through untranslated — they keep the
 * source-locale text they already carry, and their gaps are refilled on a
 * later run from the persisted cache. Unbounded, this is the single longest
 * thing either nationwide crawler does: one sequential network round trip per
 * missing locale per field, so a few hundred events cost thousands of
 * requests, and neither crawler's RUN_BUDGET_MS covered it — that cap stops
 * the VISIT loop and nothing after it.
 *
 * That gap is what cancelled crawl-events every day from 2026-07-07 on. The
 * budgeted visit loop stopped on time, this stage then ate the remainder of
 * timeout-minutes, and the job was killed before saveCursor() and
 * mergeEventsIntoSlice() ever ran — so the myswitzerland checkpoint froze at
 * index 1331/21314, every run redid the same 320 records and threw them away,
 * and the "Commit dataset" step was never reached at all. It is the same
 * failure mode as tio-agenda's 2026-07-03 backlog pass (run 28683305065),
 * one stage further down, which is why raising timeout-minutes to 60 then did
 * not prevent it: an unbounded stage expands to whatever budget it is given.
 */
export async function enrichEventsWithLocaleFallbackTranslations(events, cache, options = {}) {
  const {
    locales = ['it', 'en', 'de', 'fr'],
    delayMs = LOCALE_FALLBACK_DELAY_MS,
    translateFn = DEFAULT_TRANSLATE_FN,
    deadline = null,
  } = options;
  const out = [];
  let skipped = 0;
  for (const event of events) {
    const next = { ...event };
    if (deadline !== null && Date.now() >= deadline) {
      // Shallow-copied like every other element, so the "new array, never
      // mutated in place" contract holds on the timed-out tail too.
      out.push(next);
      skipped += 1;
      continue;
    }
    if (event.titleByLocale) {
      next.titleByLocale = await fillLocaleGaps(event.titleByLocale, cache, { fieldType: 'title', locales, delayMs, translateFn });
    }
    if (event.descriptionByLocale) {
      next.descriptionByLocale = await fillLocaleGaps(event.descriptionByLocale, cache, {
        fieldType: 'description',
        locales,
        delayMs,
        translateFn,
      });
    }
    out.push(next);
  }
  if (skipped) {
    console.log(
      `[events] locale-fallback translation: budget reached — ${skipped}/${events.length} event(s) passed through ` +
        `untranslated (source-locale text kept), gaps retried next run`,
    );
  }
  return out;
}

// ── Stable identity ──────────────────────────────────────────
/** Stable event id: `<sourceKey>:<rawId>`. Used for dedup across crawl runs. */
export function eventStableId(sourceKey, rawId) {
  return `${sourceKey}:${String(rawId).trim()}`;
}

// ── Price parsing ────────────────────────────────────────────
// Shared by every crawler that scrapes a free-text price field (guidle's
// price accordion, tio-agenda's "Prezzo:" label) — one regex pair, not a
// copy per crawler (AGENTS.md §6: literal duplicate regex across ≥2 files
// must live in one shared module).
const PRICE_FREE_RE = /\b(gratis|gratuit(?:[aioe]|i|es|s)?|free(?:\s+(?:entry|admission|entrance))?|kostenlos|freier\s+eintritt|eintritt\s+frei|(?:ingresso|entrata)\s+(?:libero|gratuit(?:[aioe]|i|es|s)?|libera)|entr[ée]e?s?\s+(?:libre?s?|gratuite?s?))\b/iu;
const PRICE_CHILD_FREE_RE = /(?:children|kids|bambini|enfants|kinder)(?:\s+(?:(?:under|below|moins\s+de|unter)\s+\d{1,2}|\d{1,2}\s*[–—-]\s*\d{1,2}))?\s*(?:[:,;-]\s*)?(?:are|is|sono|sont|sind)?\s*(?:free|gratis|gratuit(?:[aioe]|i|es|s)?|kostenlos|frei|liber[oa])/iu;
const PRICE_CHILD_FREE_FOR_RE = /(?:free|gratis|gratuit(?:[aioe]|i|es|s)?|kostenlos|frei|liber[oa])\s+(?:for|pour|per|für)\s+(?:children|kids|bambini|enfants|kinder)(?:\s+(?:under|below|moins\s+de|unter)\s+\d{1,2})?/iu;
const PRICE_CHILD_AGE_RANGE_RE = /\b(?:children|kids|bambini|enfants|kinder)\b[^,.;\n]*?\b\d{1,2}\s*[–—-]\s*\d{1,2}\b/giu;
const PRICE_AMOUNT_TOKEN = String.raw`(?:\d{1,3}(?:['’\s]\d{3})+|\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+)(?:[.,]\d{1,2})?`;
const PRICE_AMOUNT_RE = new RegExp(String.raw`(?<![\p{L}\p{N}])${PRICE_AMOUNT_TOKEN}(?![\p{L}\p{N}])`, 'gu');
const PRICE_ADJACENT_AMOUNT_RE = new RegExp(String.raw`(?:(?<![\p{L}\p{N}])(CHF|EUR|€|S?Fr\.?)(${PRICE_AMOUNT_TOKEN})(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(${PRICE_AMOUNT_TOKEN})(CHF|EUR|€|S?Fr\.?)(?![\p{L}\p{N}]))`, 'giu');
const PRICE_RANGE_POSTFIX_RE = new RegExp(String.raw`(${PRICE_AMOUNT_TOKEN})\s*[–—-]\s*${PRICE_AMOUNT_TOKEN}\s*(CHF|EUR|€|S?Fr\.?|francs?|franchi|franken)`, 'iu');
const PRICE_CURRENCY_BEFORE_RE = /(?:CHF|EUR|EUROS?|€|S?Fr\.?|francs?|franchi|franken)\s*$/iu;
const PRICE_CURRENCY_AFTER_RE = /^\s*(?:[.]\s*[–—-]{1,2}\s*)?(?:CHF|EUR|EUROS?|€|S?Fr\.?|francs?|franchi|franken)(?=$|\s|[.,;:)/])/iu;
const PRICE_LABEL_BEFORE_RE = /(?:price|prices|prezz[oi]|preise?|prix|tariff[ae]|tarif|admission|entry|entrance|ingresso|entrata|eintritt|pro\s+person|per\s+person|par\s+personne|per\s+persona)\s*[:=]?\s*$/iu;
const PRICE_LABEL_AFTER_RE = /^\s*(?:price|prices|prezzo|preise?|prix|tariffa|tarif|pro\s+person|per\s+person|par\s+personne|per\s+persona)\b/iu;
const PRICE_AUDIENCE_BEFORE_RE = /(?:adult(?:s|es)?|adulti|erwachsene)\s*$/iu;
const PRICE_AUDIENCE_AFTER_RE = /^\s*(?:adult(?:s|es)?|adulti|erwachsene)\b/iu;
const PRICE_CONTEXT_RE = /(?:\b(?:price|prices|prezz[oi]|preise?|prix|tariff[ae]|tarif|admission|entry|entrance|entr[ée]e|ingresso|entrata|eintritt|accesso?|acc[eè]s|pro\s+person|per\s+person|par\s+personne|per\s+persona)\b|(?:CHF|EUR|EUROS?|€|S?Fr\.?|francs?|franchi|franken)|\d[.,]?\s*[–—-]{1,2})/iu;
const PRICE_DATE_OR_PHONE_RE = /(?:\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b|\b(?:19|20)\d{2}[./-]\d{1,2}[./-]\d{1,2}\b|\+?\d[\d\s()./-]{6,}\d\b)/u;
const PRICE_DATE_RE = /(?:\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b|\b(?:19|20)\d{2}[./-]\d{1,2}[./-]\d{1,2}\b)/gu;
const PRICE_PHONE_RE = /\+?\d[\d\s()./-]{6,}\d/u;
const PRICE_PHONE_ALL_RE = /\+?\d[\d\s()./-]{6,}\d/gu;
const PRICE_TIME_RE = /\b\d{1,2}:\d{2}\b/gu;
const PRICE_FREE_ONLY_RE = /^(?:gratis|free|kostenlos|gratuit(?:[aioe]|i|es|s)?|gratuit(?:e|s|es)?\s+(?:pour|per|for)\s+(?:tous|tutte|tutti|all)|gratis\s+per\s+tutti|free\s+for\s+all|freier\s+eintritt|eintritt\s+frei|(?:ingresso|entrata)\s+(?:libero|gratuit(?:[aioe]|i|es|s)?|libera)|entr[ée]e?s?\s+(?:libre?s?|gratuite?s?))\s*[.!]?$/iu;
const PRICE_ACCESS_FREE_RE = /(?:\b(?:eintritt|ingresso|entrata|entr[ée]e|admission|entry|entrance|access|accesso|acc[eè]s)\b[^,;.\n]*\b(?:gratis|free|kostenlos|frei|liber[oa]|gratuit(?:[aioe]|i|es|s)?)\b|\b(?:gratis|free|kostenlos|frei|liber[oa]|gratuit(?:[aioe]|i|es|s)?)\b[^,;.\n]*\b(?:eintritt|ingresso|entrata|entr[ée]e|admission|entry|entrance|access|accesso|acc[eè]s)\b)/iu;
const PRICE_ALL_AUDIENCES_FREE_RE = /\b(?:adult(?:s|es)?|adulti|erwachsene)\b[^,.;]*\b(?:free|gratis|kostenlos|frei|liber[oa]|gratuit(?:[aioe]|i|es|s)?)\b/iu;
const PRICE_NON_ACCESS_FREE_RE = /\b(?:parking|parcheggio|parkplatz|stationnement)\b/iu;
const PRICE_PARKING_BEFORE_RE = /(?:parking|parcheggio|parkplatz|stationnement)\s*[:=,-]?\s*(?:CHF|EUR|€|S?Fr\.?)?\s*$/iu;

function priceResult(value, evidence) {
  Object.defineProperty(value, 'evidence', { value: evidence, enumerable: false, configurable: true });
  return value;
}

function normalizePriceAmount(raw) {
  const normalized = raw.replace(/['’\s]/g, '').replace(/\.(?=\d{3}(?:\D|$))/g, '').replace(/,(?=\d{3}(?:\D|$))/g, '').replace(',', '.');
  return Number.parseFloat(normalized);
}

function canonicalPriceCurrency(raw) {
  return /EUR|EUROS?|€/iu.test(raw) ? 'EUR' : 'CHF';
}

function overlapsDate(text, start, length) {
  PRICE_DATE_RE.lastIndex = 0;
  let match;
  while ((match = PRICE_DATE_RE.exec(text))) {
    if (start < match.index + match[0].length && start + length > match.index) return true;
  }
  return false;
}

function overlapsPhone(text, start, length) {
  PRICE_PHONE_ALL_RE.lastIndex = 0;
  let match;
  while ((match = PRICE_PHONE_ALL_RE.exec(text))) {
    if (start < match.index + match[0].length && start + length > match.index) return true;
  }
  return false;
}

function collectPriceCandidates(text) {
  const candidates = [];
  const defaultCurrency = canonicalPriceCurrency(text);
  const candidateText = text.replace(PRICE_TIME_RE, ' ');
  PRICE_AMOUNT_RE.lastIndex = 0;
  let match;
  while ((match = PRICE_AMOUNT_RE.exec(candidateText))) {
    const before = candidateText.slice(Math.max(0, match.index - 32), match.index);
    const after = candidateText.slice(match.index + match[0].length, match.index + match[0].length + 32);
    const currency = before.match(PRICE_CURRENCY_BEFORE_RE)?.[0] || after.match(PRICE_CURRENCY_AFTER_RE)?.[0];
    const hasPriceLabel = PRICE_LABEL_BEFORE_RE.test(before) || PRICE_LABEL_AFTER_RE.test(after) || PRICE_AUDIENCE_BEFORE_RE.test(before);
    if (currency && PRICE_PARKING_BEFORE_RE.test(before)) continue;
    if (!currency && !hasPriceLabel) continue;
    if (overlapsDate(candidateText, match.index, match[0].length) || overlapsPhone(candidateText, match.index, match[0].length) || (!currency && PRICE_AUDIENCE_AFTER_RE.test(after))) continue;
    const amount = normalizePriceAmount(match[0]);
    if (Number.isFinite(amount) && amount >= 0) candidates.push({ amount, currency: canonicalPriceCurrency(currency || defaultCurrency) });
  }
  PRICE_ADJACENT_AMOUNT_RE.lastIndex = 0;
  while ((match = PRICE_ADJACENT_AMOUNT_RE.exec(candidateText))) {
    const rawAmount = match[2] || match[3];
    const rawCurrency = match[1] || match[4];
    const before = candidateText.slice(Math.max(0, match.index - 32), match.index);
    if (PRICE_PARKING_BEFORE_RE.test(before) || /^(?:19|20)\d{2}$/u.test(rawAmount)) continue;
    const amountStart = match.index + match[0].indexOf(rawAmount);
    if (overlapsDate(candidateText, amountStart, rawAmount.length) || overlapsPhone(candidateText, amountStart, rawAmount.length)) continue;
    const amount = normalizePriceAmount(rawAmount);
    if (Number.isFinite(amount) && amount >= 0) candidates.push({ amount, currency: canonicalPriceCurrency(rawCurrency) });
  }
  const range = PRICE_RANGE_POSTFIX_RE.exec(candidateText);
  if (range) {
    const amount = normalizePriceAmount(range[1]);
    if (Number.isFinite(amount) && amount >= 0) candidates.push({ amount, currency: canonicalPriceCurrency(range[2]) });
  }
  return candidates;
}

/**
 * Parse a free-text price snippet (e.g. "CHF 10.00 pro Person", "Ingresso 20
 * franchi, Bambini gratis", "Eintritt frei") into `{amount, currency, isFree}`.
 * Takes the CHEAPEST number found when several are present. Falls back to a
 * free-keyword match when no number is present, and to `amount: null` (price
 * info exists but isn't machine-parseable, e.g. "su richiesta" / "on
 * request") otherwise. Returns `undefined` for empty/missing input — callers
 * treat that as "no price signal at all", never as "free".
 */
export function parsePriceText(rawText) {
  const t = typeof rawText === 'string' ? rawText.replace(/\s+/g, ' ').trim() : '';
  if (!t) return undefined;
  const free = PRICE_FREE_RE.test(t);
  const conditionalFree = PRICE_CHILD_FREE_RE.test(t) || /(?:free|gratis|gratuit(?:[aioe]|i|es|s)?|kostenlos|frei|liber[oa])\s+(?:for|pour|per|für)\s+(?:children|kids|bambini|enfants|kinder)/iu.test(t);
  if (free && conditionalFree) {
    // Remove the child-free clause first, then explicitly mask age ranges as
    // well. A source can spell the same condition in a way that does not fit
    // PRICE_CHILD_FREE_RE exactly; 0–5 is an eligibility range, never an
    // admission amount, so it must not win over the adult tariff.
    const conditionalText = t
      .replace(PRICE_CHILD_FREE_RE, ' ')
      .replace(PRICE_CHILD_AGE_RANGE_RE, (segment) => segment.replace(PRICE_AMOUNT_RE, ' '));
    const conditionalAmounts = collectPriceCandidates(conditionalText.replace(PRICE_CHILD_FREE_FOR_RE, ' '));
    if (conditionalAmounts.length) {
      const cheapest = conditionalAmounts.reduce((min, candidate) => candidate.amount < min.amount ? candidate : min);
      return priceResult({ amount: cheapest.amount, currency: cheapest.currency, isFree: false }, 'numeric');
    }
    if (PRICE_ALL_AUDIENCES_FREE_RE.test(t)) {
      return priceResult({ amount: 0, currency: 'CHF', isFree: true }, 'label-free');
    }
    return priceResult({ amount: null, currency: 'CHF', isFree: false }, 'unknown');
  }
  if (/^0(?:[.,]0{1,2}|[.][–—-]{1,2})?$/u.test(t)) return priceResult({ amount: 0, currency: 'CHF', isFree: true }, 'numeric');
  if (/^(?:\d{1,3}(?:['’\s]\d{3})+|\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d{1,5})(?:[.,]\d{1,2})?$/u.test(t)) {
    const normalized = t.replace(/['’\s]/g, '').replace(/\.(?=\d{3}(?:\D|$))/g, '').replace(/,(?=\d{3}(?:\D|$))/g, '').replace(',', '.');
    const amount = Number.parseFloat(normalized);
    if (Number.isFinite(amount)) return priceResult({ amount, currency: 'CHF', isFree: amount === 0 }, 'numeric');
  }
  if (free && PRICE_FREE_ONLY_RE.test(t)) {
    return priceResult({ amount: 0, currency: 'CHF', isFree: true }, 'label-free');
  }
  if (!PRICE_CONTEXT_RE.test(t)) {
    return priceResult({ amount: null, currency: 'CHF', isFree: false }, 'unknown');
  }
  const candidates = collectPriceCandidates(t);
  if (candidates.length) {
    const cheapest = candidates.reduce((min, candidate) => candidate.amount < min.amount ? candidate : min);
    return priceResult({ amount: cheapest.amount, currency: cheapest.currency, isFree: cheapest.amount === 0 }, 'numeric');
  }
  if (free && (PRICE_FREE_ONLY_RE.test(t) || PRICE_ACCESS_FREE_RE.test(t))) {
    return priceResult({ amount: 0, currency: 'CHF', isFree: true }, 'label-free');
  }
  return priceResult({ amount: null, currency: 'CHF', isFree: false }, 'unknown');
}

/**
 * Whether a parsed `{amount, currency, isFree}` price carries a value at all —
 * `isFree: true` or a real parsed `amount`. Excludes the `amount: null`
 * ambiguous bucket (price mentioned but not machine-parseable, e.g. "su
 * richiesta"). This is the crawler-internal candidate test ("did this field
 * yield a tariff?"); it says nothing about provenance, so it must never decide
 * publication — that is `hasConfidentPrice()`.
 */
export function hasParsedPrice(price) {
  return Boolean(price) && (price.isFree === true || typeof price.amount === 'number');
}

const TEXT_EXACT = { free: 'never', from: false, text: true, currency: 'CHF' };
const TEXT_TARIFF = { free: 'any', from: true, text: true };

/**
 * Registry of publishable tariffs (rule H5): for each admitted source, the
 * structured fields whose value may be shown, and how. A price is published
 * only when its `priceSource` is a key here AND its `priceField` is one of
 * that source's fields — the pair, not the two lists separately, so an
 * Eventfrog record can never publish an `offers.price` and a classicAscona
 * record never a `gratuit`.
 *
 * Owner decisions:
 *   - 2026-10-04 (FU-2026-10-03-002): MySwitzerland, then Guidle — schema.org
 *     JSON-LD `offers[].price` and `isAccessibleForFree`.
 *   - 2026-10-05 (D4):
 *     - classicAscona: JSON-LD `Offer.price` (single price) and
 *       `AggregateOffer.lowPrice` (shown as «from CHF X»). Never «free»: a
 *       concert without a structured price stays without a price.
 *     - Eventfrog Public API: `lowestTicketPrice`, shown as «from CHF X». The
 *       field carries no currency: it is CHF only because the event location
 *       is in Switzerland (`currencySource: 'location.country'`).
 *     - OpenAgenda: the boolean `gratuit`, shown only as «free», never as an
 *       amount.
 *   - 2027-01-01: the prices are always published, whatever the source, also
 *     when the organizer wrote them as text. `eventTariffPrice()` in
 *     event-metadata.mjs reads that text: `<field>-exact` is one CHF price and
 *     nothing else, `<field>-tariff` the lowest price of the text, shown as
 *     «from CHF X» or as free. A text it cannot read for sure gives no amount.
 *
 * A bare `price-accordion`, or a price without `priceField`, was written by a
 * reader that took «CHF 2» from «97.90 CHF / 2. Kategorie»: it stays out until
 * the page is read again (`needsPriceRead` in crawl-guidle-events.mjs).
 *
 * Per-field rule:
 *   - `free`: 'only' (the field can only assert free admission), 'never'
 *     (a zero or free value from it is discarded), 'any'.
 *   - `from`: the amount is a minimum («from CHF X», AggregateOffer.lowPrice).
 *   - `text`: a tariff read from prose. A structured field of any source comes
 *     before it (`hasStructuredPrice`).
 *   - `currency` / `currencySource`: required on the price object when the
 *     source field itself has no currency.
 *
 * Key order is the precedence among duplicates (assemble-events-dataset.mjs).
 * A source outside this registry never makes a price reliable.
 */
export const EVENT_PRICE_FIELD_RULES = deepFreeze({
  myswitzerland: {
    'offers.price': { free: 'any', from: false },
    isAccessibleForFree: { free: 'only', from: false },
    'detail-table-exact': TEXT_EXACT,
    'detail-table-tariff': TEXT_TARIFF,
    'index-content': TEXT_TARIFF,
    'booking-page': { free: 'never', from: true, text: true },
  },
  guidle: {
    'offers.price': { free: 'any', from: false },
    isAccessibleForFree: { free: 'only', from: false },
    'price-accordion-exact': TEXT_EXACT,
    'price-accordion-tariff': TEXT_TARIFF,
    'booking-page': { free: 'never', from: true, text: true },
  },
  classicascona: {
    'offers.price': { free: 'never', from: false },
    'offers.lowPrice': { free: 'never', from: true },
  },
  eventfrog: {
    lowestTicketPrice: { free: 'never', from: true, currency: 'CHF', currencySource: 'location.country' },
  },
  openagenda: {
    gratuit: { free: 'only', from: false },
    'conditions-exact': TEXT_EXACT,
    'conditions-tariff': TEXT_TARIFF,
  },
  'tio-agenda': {
    'price-label-exact': TEXT_EXACT,
    'price-label-tariff': TEXT_TARIFF,
    'description-free': { free: 'only', from: false, text: true },
  },
  ...Object.fromEntries(['nw-agenda', 'ow-agenda', 'chur-agenda', 'herisau-agenda', 'schwyz-agenda']
    .map((source) => [source, { 'preis-exact': TEXT_EXACT, 'preis-tariff': TEXT_TARIFF }])),
});

function deepFreeze(value) {
  for (const inner of Object.values(value)) {
    if (inner && typeof inner === 'object') deepFreeze(inner);
  }
  return Object.freeze(value);
}

/** Admitted tariff sources, in precedence order (keys of EVENT_PRICE_FIELD_RULES). */
export const EVENT_PRICE_SOURCES = Object.freeze(Object.keys(EVENT_PRICE_FIELD_RULES));

/**
 * Every structured field admitted for at least one source: the tariff texts are
 * admitted too, but not listed here. Publication is decided per source by
 * `hasConfidentPrice`.
 */
export const STRUCTURED_EVENT_PRICE_FIELDS = Object.freeze([
  ...new Set(Object.values(EVENT_PRICE_FIELD_RULES)
    .flatMap((fields) => Object.keys(fields).filter((field) => !fields[field].text))),
]);

/** The rule for a price's (source, field) pair, or undefined when not admitted. */
export function eventPriceFieldRule(price) {
  const fields = Object.hasOwn(EVENT_PRICE_FIELD_RULES, price?.priceSource || '')
    ? EVENT_PRICE_FIELD_RULES[price.priceSource]
    : undefined;
  return fields && Object.hasOwn(fields, price?.priceField || '') ? fields[price.priceField] : undefined;
}

/** Stamp a parsed price with the source and the field it was read from. */
export function withEventPriceSource(price, priceSource, priceField) {
  if (!price || typeof price !== 'object') return price;
  return { ...price, priceSource, priceField };
}

/**
 * Whether a price is reliable enough to publish (schema.org `offers`,
 * `isAccessibleForFree`, the visible price line): it carries a value AND was
 * read from a field admitted for its source (`EVENT_PRICE_FIELD_RULES`),
 * within that field's rule. A legacy record without `priceSource`/`priceField`
 * stays in the data but is not reliable.
 */
export function hasConfidentPrice(price) {
  if (!hasParsedPrice(price)) return false;
  const rule = eventPriceFieldRule(price);
  if (!rule) return false;
  const free = price.isFree === true || price.amount === 0;
  if (rule.free === 'only' && !(price.isFree === true && (price.amount === 0 || price.amount == null))) return false;
  if (rule.free === 'never' && (free || !(Number.isFinite(price.amount) && price.amount > 0))) return false;
  if (rule.currency && price.currency !== rule.currency) return false;
  if (rule.currencySource && price.currencySource !== rule.currencySource) return false;
  return true;
}

/** Whether a reliable price comes from a structured field and not from a tariff text. */
export function hasStructuredPrice(price) {
  return hasConfidentPrice(price) && eventPriceFieldRule(price).text !== true;
}

/** Whether a reliable price is a minimum («from CHF X», AggregateOffer.lowPrice). Free admission is not. */
export function isFromEventPrice(price) {
  return hasConfidentPrice(price) && eventPriceFieldRule(price).from === true
    && price.isFree !== true && price.amount !== 0;
}

/**
 * OpenAgenda `gratuit` → a «free» price with its provenance, or undefined.
 * Only the boolean `true` counts (D4, 2026-10-05).
 */
export function openAgendaGratuitPrice(event) {
  if (event?.gratuit !== true) return undefined;
  return withEventPriceSource({ amount: 0, currency: 'CHF', isFree: true }, 'openagenda', 'gratuit');
}

/** Currency of an Eventfrog amount, from the location country (the API field has none). */
const EVENTFROG_CURRENCY_BY_COUNTRY = Object.freeze({ CH: 'CHF' });

/**
 * Eventfrog `lowestTicketPrice` → a «from CHF X» price with its provenance,
 * or undefined. The API amount carries no currency, so it is CHF only when
 * the event location is in Switzerland (`location.country === 'CH'`); any
 * other or missing country gives no price. Also required: a positive amount,
 * a ticketed event (`agendaEntryOnly === false`) that is not cancelled.
 *
 * @param {{ lowestTicketPrice?: unknown, agendaEntryOnly?: unknown, cancelled?: unknown }} event
 * @param {{ country?: unknown } | undefined} location - the event's Eventfrog location record.
 */
export function eventfrogLowestTicketPrice(event, location) {
  const amount = event?.lowestTicketPrice;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return undefined;
  if (event?.agendaEntryOnly !== false || event?.cancelled === true) return undefined;
  const country = typeof location?.country === 'string' ? location.country.trim().toUpperCase() : '';
  const currency = Object.hasOwn(EVENTFROG_CURRENCY_BY_COUNTRY, country) ? EVENTFROG_CURRENCY_BY_COUNTRY[country] : undefined;
  if (!currency) return undefined;
  return withEventPriceSource(
    { amount, currency, isFree: false, currencySource: 'location.country' },
    'eventfrog',
    'lowestTicketPrice',
  );
}

// ── Date helpers ─────────────────────────────────────────────
/** Convert "YYYYMMDD" → "YYYY-MM-DD". Returns '' on malformed input. */
export function isoFromCompactDate(compact) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(compact ?? '').trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}

/** "YYYY-MM-DD" string for a Date, in UTC (stable across runners). */
export function isoDay(date) {
  return date.toISOString().slice(0, 10);
}

// ── Dataset I/O ──────────────────────────────────────────────
export const EVENTS_DATASET_PATH = path.join(REPO_ROOT, 'data', 'events.json');
export const EVENTS_SLICE_DIR = path.join(REPO_ROOT, 'data', 'events', 'by-source');
// Next to events.json, NOT inside data/events/: the loader answers an absent
// file with an empty cache, so a wrong path here silently hides every rewrite.
export const EVENT_DESCRIPTION_REWRITE_CACHE_PATH = path.join(REPO_ROOT, 'data', 'events-description-rewrites.json');

/**
 * A start time the source did not give must not be shown (#S10). Two
 * placeholders reach the dataset: a plain `00:00` (date-only records, mostly
 * multi-day ones) and, for MySwitzerland, midnight UTC rendered in local time
 * (`01:00` in winter, `02:00` in summer).
 */
export function isPlaceholderStartTime(event) {
  const time = event?.startTime;
  if (!time) return false;
  if (time === '00:00') return true;
  if (event.sourceKey !== 'myswitzerland') return false;
  const utcMidnight = Date.parse(`${event.startDate}T00:00:00Z`);
  if (!Number.isFinite(utcMidnight)) return false;
  return time === zurichClock.format(utcMidnight);
}

const zurichClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** The record without a placeholder start time; any other record unchanged. */
export function withKnownStartTime(event) {
  if (!isPlaceholderStartTime(event)) return event;
  const { startTime: _startTime, ...rest } = event;
  return rest;
}

function emptyEventsDataset() {
  return { schemaVersion: 1, generatedAt: null, events: [] };
}

function datasetFileFor(rootDirOrFile = REPO_ROOT) {
  const input = path.resolve(rootDirOrFile);
  return path.extname(input).toLowerCase() === '.json'
    ? input
    : path.join(input, 'data', 'events.json');
}

const MISSING_EVENTS_JSON = Symbol('missing-events-json');

function readDatasetJson(file, label = 'events dataset') {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return MISSING_EVENTS_JSON;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid ${label} JSON at ${file}: ${error.message}`, { cause: error });
  }
}

function partFileFor(dataDir, relativePath, indexFile) {
  if (typeof relativePath !== 'string' || !relativePath || relativePath.includes('\\')) {
    throw new Error(`Invalid events part path: ${String(relativePath)}`);
  }
  const segments = relativePath.split('/');
  if (
    path.posix.isAbsolute(relativePath)
    || path.win32.isAbsolute(relativePath)
    || segments.length < 2
    || segments[0] !== 'events-parti'
    || segments.some((segment) => !segment || segment === '.' || segment === '..')
    || path.posix.normalize(relativePath) !== relativePath
  ) {
    throw new Error(`Events part path must stay under data/events-parti/: ${relativePath}`);
  }

  const partsDir = path.join(dataDir, 'events-parti');
  const partFile = path.resolve(dataDir, ...segments);
  const lexicalRelative = path.relative(partsDir, partFile);
  if (!lexicalRelative || lexicalRelative.startsWith(`..${path.sep}`) || lexicalRelative === '..' || path.isAbsolute(lexicalRelative)) {
    throw new Error(`Events part path escapes data/events-parti/: ${relativePath}`);
  }

  try {
    // Parts are regular JSON blobs. Reject symlinks at every level so index
    // entries cannot escape the directory or alias the same physical part.
    const partsDirStats = lstatSync(partsDir);
    if (partsDirStats.isSymbolicLink() || !partsDirStats.isDirectory()) {
      throw new Error(`Events parts directory must be a regular directory: ${partsDir}`);
    }
    let currentPath = partsDir;
    let partStats;
    const relativeSegments = segments.slice(1);
    for (const [index, segment] of relativeSegments.entries()) {
      currentPath = path.join(currentPath, segment);
      partStats = lstatSync(currentPath);
      if (partStats.isSymbolicLink()) throw new Error(`Events part path must not contain symlinks: ${relativePath}`);
      const isFile = index === relativeSegments.length - 1;
      if (isFile ? !partStats.isFile() : !partStats.isDirectory()) {
        throw new Error(`Events part path has an invalid file or directory component: ${relativePath}`);
      }
    }
    const realPartsDir = realpathSync(partsDir);
    const realPartFile = realpathSync(currentPath);
    const realRelative = path.relative(realPartsDir, realPartFile);
    if (realRelative.startsWith(`..${path.sep}`) || realRelative === '..' || path.isAbsolute(realRelative)) {
      throw new Error(`Events part path escapes data/events-parti/: ${relativePath}`);
    }
    return { file: realPartFile, identity: `${partStats.dev}:${partStats.ino}` };
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`Missing events part ${relativePath} referenced by ${indexFile}`, { cause: error });
    throw error;
  }
}

function expandEventsParts(index, dataDir, indexFile, normalizeStartTimes) {
  if (!Array.isArray(index.parts)) throw new Error(`Invalid events parts index at ${indexFile}: parts must be an array`);
  if (!Number.isSafeInteger(index.totalEvents) || index.totalEvents < 0) {
    throw new Error(`Invalid events parts index at ${indexFile}: totalEvents must be a non-negative integer`);
  }

  const seenPaths = new Set();
  const seenPartIdentities = new Set();
  const events = [];
  const orderedEvents = new Array(index.totalEvents);
  const seenOrderPositions = new Set();
  let usesOrder = null;
  let declaredTotal = 0;
  for (const [partIndex, partRef] of index.parts.entries()) {
    if (!partRef || typeof partRef !== 'object' || Array.isArray(partRef)) {
      throw new Error(`Invalid events parts index at ${indexFile}: parts[${partIndex}] must be an object`);
    }
    if (!Number.isSafeInteger(partRef.count) || partRef.count < 0) {
      throw new Error(`Invalid events parts index at ${indexFile}: parts[${partIndex}].count must be a non-negative integer`);
    }
    const hasOrder = Object.hasOwn(partRef, 'order');
    if (hasOrder && !Array.isArray(partRef.order)) {
      throw new Error(`Invalid events parts index at ${indexFile}: parts[${partIndex}].order must be an array`);
    }
    if (usesOrder !== null && usesOrder !== hasOrder) {
      throw new Error(`Invalid events parts index at ${indexFile}: every part must either declare order or omit it`);
    }
    usesOrder = hasOrder;
    if (hasOrder && partRef.order.length !== partRef.count) {
      throw new Error(`Invalid events parts index at ${indexFile}: parts[${partIndex}].order length does not match count`);
    }
    if (seenPaths.has(partRef.path)) throw new Error(`Duplicate events part path in ${indexFile}: ${partRef.path}`);
    seenPaths.add(partRef.path);

    const { file: partFile, identity } = partFileFor(dataDir, partRef.path, indexFile);
    if (seenPartIdentities.has(identity)) {
      throw new Error(`Duplicate physical events part referenced by ${indexFile}: ${partRef.path}`);
    }
    seenPartIdentities.add(identity);
    const part = readDatasetJson(partFile, 'events part');
    if (part === MISSING_EVENTS_JSON) throw new Error(`Missing events part ${partRef.path} referenced by ${indexFile}`);
    if (!part || typeof part !== 'object' || Array.isArray(part)) {
      throw new Error(`Invalid events part at ${partFile}: expected a JSON object`);
    }
    if (part.schemaVersion !== 1 || !Array.isArray(part.events)) {
      throw new Error(`Invalid events part at ${partFile}: schemaVersion 1 and an events array are required`);
    }
    if (part.events.length !== partRef.count) {
      throw new Error(`Invalid events part at ${partFile}: index count ${partRef.count} does not match events.length ${part.events.length}`);
    }
    declaredTotal += partRef.count;
    if (!Number.isSafeInteger(declaredTotal)) throw new Error(`Invalid events parts index at ${indexFile}: part counts exceed safe integer range`);
    if (hasOrder) {
      for (const [eventIndex, event] of part.events.entries()) {
        const position = partRef.order[eventIndex];
        if (!Number.isSafeInteger(position) || position < 0 || position >= index.totalEvents) {
          throw new Error(`Invalid events parts index at ${indexFile}: parts[${partIndex}].order[${eventIndex}] is outside totalEvents`);
        }
        if (seenOrderPositions.has(position)) {
          throw new Error(`Invalid events parts index at ${indexFile}: duplicate global event order ${position}`);
        }
        seenOrderPositions.add(position);
        orderedEvents[position] = event;
      }
    } else {
      for (const event of part.events) events.push(event);
    }
  }
  const expandedEvents = usesOrder ? orderedEvents : events;
  if (
    declaredTotal !== index.totalEvents
    || expandedEvents.length !== index.totalEvents
    || (usesOrder && seenOrderPositions.size !== index.totalEvents)
  ) {
    throw new Error(`Invalid events parts index at ${indexFile}: totalEvents ${index.totalEvents} does not match part total ${declaredTotal}`);
  }

  const { parts: _parts, ...metadata } = index;
  return { ...metadata, events: normalizeStartTimes ? expandedEvents.map(withKnownStartTime) : expandedEvents };
}

/**
 * Read a monolithic events dataset or expand an index with ordered parts.
 * Callers may pass either a repository root or a dataset JSON path. A missing
 * monolithic input remains an empty optional dataset; malformed present data
 * and broken part indexes fail explicitly.
 */
export function loadEventsDataset(rootDirOrFile = REPO_ROOT, { normalizeStartTimes = true } = {}) {
  const file = datasetFileFor(rootDirOrFile);
  const raw = readDatasetJson(file);
  if (raw === MISSING_EVENTS_JSON) return emptyEventsDataset();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Invalid events dataset at ${file}: expected a JSON object`);
  }
  if (Object.hasOwn(raw, 'parts')) return expandEventsParts(raw, path.dirname(file), file, normalizeStartTimes);
  if (!Array.isArray(raw.events)) throw new Error(`Invalid events dataset at ${file}: events must be an array`);
  return { ...raw, events: normalizeStartTimes ? raw.events.map(withKnownStartTime) : raw.events };
}

/**
 * Filter to upcoming events (startDate >= `todayIso`) and sort ascending by
 * date then title. `todayIso` defaults to undefined — callers pass the build's
 * day stamp so the result is deterministic.
 */
export function upcomingEvents(events, todayIso) {
  const today = todayIso || isoDay(new Date());
  return [...events]
    .filter((e) => e && typeof e.startDate === 'string' && (e.endDate || e.startDate) >= today)
    .sort(
      (a, b) =>
        (a.startDate || '').localeCompare(b.startDate || '') ||
        (a.title || '').localeCompare(b.title || '') ||
        (a.id || '').localeCompare(b.id || ''),
    );
}

/**
 * Grace-window default for `recentlyEndedEvents` — how many days after an
 * event ends it still gets an (orphaned, noindex) detail bridge page instead
 * of vanishing outright on the next rebuild.
 */
export const EVENT_PAST_GRACE_DAYS = 14;

/**
 * Events that ended within the last `graceDays` days (default
 * `EVENT_PAST_GRACE_DAYS`), sorted descending (most recently ended first).
 * Used only to emit orphaned `noindex,follow` bridge pages for a short
 * window — NOT part of `upcomingEvents`'s indexable/sitemap set.
 */
export function recentlyEndedEvents(events, todayIso, graceDays = EVENT_PAST_GRACE_DAYS) {
  const today = todayIso || isoDay(new Date());
  const cutoffDate = new Date(`${today}T00:00:00.000Z`);
  cutoffDate.setUTCDate(cutoffDate.getUTCDate() - graceDays);
  const cutoff = isoDay(cutoffDate);
  return [...events]
    .filter((e) => {
      if (!e || typeof e.startDate !== 'string') return false;
      const end = e.endDate || e.startDate;
      return end < today && end >= cutoff;
    })
    .sort(
      (a, b) =>
        (b.endDate || b.startDate || '').localeCompare(a.endDate || a.startDate || '') ||
        (a.title || '').localeCompare(b.title || '') ||
        (a.id || '').localeCompare(b.id || ''),
    );
}

/** Group events by their resolved comune (events without a comune are dropped). */
export function groupByComune(events) {
  const map = new Map();
  for (const e of events) {
    if (!e?.comune) continue;
    if (!map.has(e.comune)) map.set(e.comune, []);
    map.get(e.comune).push(e);
  }
  return map;
}

// ── Date windows (shared by the SSG digest plugin, the FB digest poster and the
//    weekly digest article generator — single source of truth, no drift, §6) ──

/**
 * True when an event's [startDate, endDate] span overlaps the inclusive
 * [startIso, endIso] window. Multi-day events count for every day they touch.
 */
export function overlapsWindow(event, startIso, endIso) {
  const s = event?.startDate;
  if (typeof s !== 'string') return false;
  const end = event.endDate || event.startDate;
  return s <= endIso && end >= startIso;
}

/**
 * The current/upcoming weekend as a SINGLE contiguous [start, end] window,
 * clipped to `todayIso` (never includes a past Saturday).
 * - Mon–Fri → upcoming Saturday + Sunday.
 * - Saturday → today + tomorrow (Sun).
 * - Sunday → today only (the weekend's Saturday already past).
 * Must NOT use min/max of an 8-day weekend scan (on Sat/Sun that picks up the
 * FOLLOWING Saturday → a non-contiguous span covering the whole week).
 */
export function weekendWindow(todayIso) {
  const day = todayIso || isoDay(new Date());
  const today = new Date(`${day}T00:00:00Z`);
  const dow = today.getUTCDay(); // 0=Sun … 6=Sat
  const sat =
    dow === 6
      ? today
      : dow === 0
        ? new Date(today.getTime() - 86400000)
        : new Date(today.getTime() + (6 - dow) * 86400000);
  const sun = new Date(sat.getTime() + 86400000);
  const startMs = Math.max(sat.getTime(), today.getTime()); // never include a past Saturday
  return { start: new Date(startMs).toISOString().slice(0, 10), end: sun.toISOString().slice(0, 10) };
}

/** Inclusive [todayIso, todayIso + days) window for the "this week" digest. */
export function weekWindow(todayIso, days = 7) {
  const start = todayIso || isoDay(new Date());
  const end = new Date(`${start}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + days);
  return { start, end: end.toISOString().slice(0, 10) };
}

/** Upcoming events overlapping the current/upcoming weekend, date-sorted. */
export function weekendEvents(events, todayIso) {
  const { start, end } = weekendWindow(todayIso);
  return upcomingEvents(events, todayIso).filter((e) => overlapsWindow(e, start, end));
}

export { serializeEventsDataset } from './event-data-json.mjs';
