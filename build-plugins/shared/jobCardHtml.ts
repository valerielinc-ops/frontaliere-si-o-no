import { localizedJobDisplayTitle } from '../../scripts/lib/job-title-identity.mjs';
import { resolveRolloutPostingDate } from '../../scripts/lib/job-posting-date-rollout.mjs';
import { PART_TIME_MAX_WORKLOAD, workloadPercent } from '../../scripts/lib/employment-workload.mjs';
import { firstParsableDateStr } from './firstParsableDate';
import { formatDeadlineSentence, postingCalendarDay, renderPostedDateTime } from './jobPostedDate';
/**
 * Shared HTML renderer for job cards used across SEO landing-page plugins.
 *
 * Mirrors the in-app `<JobCard>` component (components/community/JobBoard.tsx)
 * pixel-for-pixel by reusing the same Tailwind utility classes. The static
 * pages already include the production CSS bundle (`/assets/index-*.css`)
 * which is built from the SPA source — so every class referenced here is
 * already present in that bundle. Build-plugin source files are *not* scanned
 * by the Tailwind JIT, so we must only use class names that appear at least
 * once in the SPA source (and the JobCard component covers all of them).
 *
 * Used by:
 *  - jobsSeoPagesPlugin       (employer hubs / city pages / search pages)
 *  - jobSectorPagesPlugin     (sector hubs: case-anziani, infermieri, ...)
 *  - jobRecencyPagesPlugin    (last-3-days / since-yesterday landings)
 *  - orphanQueryLandingPlugin (GSC orphan-query landings)
 */

import { escHtml } from './htmlEscape';
import {
  sanitizeJobTitleForDisplay as sanitizeJobTitleForCard,
  stripLiteralMarkdown as stripLiteralMarkdownFromTitle,
} from './stripLiteralMarkdown';
import { resolveJobLogoSrc as resolveJobCardLogo } from './companyLogoResolver';
import { LOGO_FALLBACK_SCRIPT } from './logoFallbackScript';
import { infeedAdListItemHtml } from '../lib/adSlotHtml';
import { shouldPlaceInfeedAd } from '../../services/adsenseSlots';
import { SALARY_ESTIMATE_SUFFIX, salaryProvenanceSuffix } from './salaryEstimateSuffix';

export { resolveJobCardLogo, escHtml, SALARY_ESTIMATE_SUFFIX };

export type JobCardLocale = 'it' | 'en' | 'de' | 'fr';

/**
 * Minimal shape required by the renderer. All fields are optional to keep
 * callers permissive — missing fields just hide the corresponding chip.
 */
export interface JobCardJob {
  /** With `id` the card gets the save bookmark (see `renderSaveIsland`). */
  id?: string;
  /** Canonical slug: the card's href carries the localized one. */
  slug?: string;
  category?: string;
  title?: string;
  titleByLocale?: Partial<Record<JobCardLocale, string>>;
  company?: string;
  companyKey?: string;
  municipalityKey?: string;
  companyLogoKey?: string | null;
  location?: string;
  addressLocality?: string;
  canton?: string;
  contract?: string;
  /** Workload percentages the source declares. */
  pensumMin?: number | string | null;
  pensumMax?: number | string | null;
  postingDateSource?: string;
  postedDate?: string;
  datePosted?: string;
  firstSeenAt?: string;
  salaryMin?: number | string | null;
  salaryMax?: number | string | null;
  /** Source-reported, explicitly estimated, or unverified legacy/unknown. */
  salarySource?: string;
  currency?: string;
  featured?: boolean;
  /** Fallback used when CRAWLED_COMPANY_LOGOS / favicon resolution returns null. */
  logo?: string | null;
  /** Used by `resolveCompanyLogoUrl` / `resolveCompanyWebsiteHost` for accurate
   * domain-based favicon lookup — same fields the in-app SPA `JobCard` passes. */
  companyDomain?: string;
  url?: string;
}

export interface JobCardOptions {
  /** Pre-built absolute href to the job detail page (locale-aware). */
  href: string;
  nofollow?: boolean;
  /** Locale for contract/posted/badge labels. */
  locale: JobCardLocale;
  /**
   * Optional locale-aware city linkifier. Receives the raw (unescaped)
   * location and must return *escaped* HTML. When omitted, the location
   * is rendered as escaped text only.
   */
  linkifyLocation?: (raw: string, locale: JobCardLocale) => string;
  /** Explicit logo override; bypasses the auto-resolver. */
  logoUrl?: string | null;
  /** Open application deadline stated by the source (`YYYY-MM-DD`). The caller
   *  decides that it is stated and not past; without it the card is unchanged. */
  applicationDeadline?: string;
}

// ── Locale labels ────────────────────────────────────────────────────

const CONTRACT_LABEL: Record<JobCardLocale, Record<string, string>> = {
  it: {
    'full-time': 'Tempo pieno',
    'part-time': 'Part-time',
    temporary: 'Temporaneo',
    'fixed-term': 'Tempo determinato',
    permanent: 'Tempo indeterminato',
    internship: 'Stage',
    contract: 'Contratto',
    other: 'Altro',
  },
  en: {
    'full-time': 'Full-time',
    'part-time': 'Part-time',
    temporary: 'Temporary',
    'fixed-term': 'Fixed-term',
    permanent: 'Permanent',
    internship: 'Internship',
    contract: 'Contract',
    other: 'Other',
  },
  de: {
    'full-time': 'Vollzeit',
    'part-time': 'Teilzeit',
    temporary: 'Befristet',
    'fixed-term': 'Befristet',
    permanent: 'Unbefristet',
    internship: 'Praktikum',
    contract: 'Vertrag',
    other: 'Sonstige',
  },
  fr: {
    'full-time': 'Temps plein',
    'part-time': 'Temps partiel',
    temporary: 'Temporaire',
    'fixed-term': 'Durée déterminée',
    permanent: 'Durée indéterminée',
    internship: 'Stage',
    contract: 'Contrat',
    other: 'Autre',
  },
};

/** Spellings some German portals hand over as they are. */
const CONTRACT_ALIAS: Readonly<Record<string, string>> = { befristet: 'fixed-term', unbefristet: 'permanent' };

const NEW_BADGE_LABEL: Record<JobCardLocale, string> = {
  it: 'Nuovo',
  en: 'New',
  de: 'Neu',
  fr: 'Nouveau',
};

export function localizedContract(
  contract: string | undefined,
  locale: JobCardLocale,
): string {
  const raw = String(contract || '').toLowerCase().trim();
  const key = CONTRACT_ALIAS[raw] ?? raw;
  if (!key) return '';
  return CONTRACT_LABEL[locale][key] || CONTRACT_LABEL[locale].other;
}

/** Declared workload of the posting and the contract type it implies. */
export function declaredWorkload(
  job: Pick<JobCardJob, 'pensumMin' | 'pensumMax' | 'contract'>,
  title: string,
): { pensum: string; contract: string | undefined } {
  const pensumMin = Number(job.pensumMin);
  const pensumMax = Number(job.pensumMax);
  const pensum = pensumMin > 0 && pensumMin <= pensumMax && pensumMax <= 100
    ? (pensumMin === pensumMax ? `${pensumMax}%` : `${pensumMin}–${pensumMax}%`)
    : '';
  // A declared degree outranks a "full-time" guess, unless the title names a
  // higher one: some parsers read «80% - 100%» as 80.
  const contract = pensum && Math.max(pensumMax, workloadPercent(title) || 0) < PART_TIME_MAX_WORKLOAD
    && job.contract === 'full-time'
    ? 'part-time'
    : job.contract;
  return { pensum, contract };
}

export function isJobNew(
  dateStr: string | undefined,
  now: Date = new Date(),
): boolean {
  if (!dateStr) return false;
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return false;
  const diffDays = (now.getTime() - d.getTime()) / 86400000;
  return diffDays >= 0 && diffDays < 7;
}

// ── Logo resolution ──────────────────────────────────────────────────
// Helpers live in ./companyLogoResolver.ts (imported above).

// ── Inline icons (lucide-react parity, SVG-symbol form) ─────────────
//
// Pre-2026-05-27 each card emitted ~5 full <svg>…</svg> blocks (~500 B
// each) inline. Across ~30 k pages × ~30 cards × ~4 icons/card the wire
// cost was ~1.5 GB of identical SVG markup. The new form emits the symbol
// DEFS once per page (`JOB_CARD_ICON_SYMBOLS`, prepended by
// `renderJobCardListHtml`), and each card uses `<svg …><use href="#i-jc-…"/></svg>`
// (~150 B vs ~500 B). Net save ≈ 350 B × ~100 icons/page × ~30 k pages
// ≈ ~1 GB on the dist artifact. Computed render is identical: `<use>` pulls
// in the path elements from the matching `<symbol>` and inherits stroke,
// fill, etc. from the parent `<svg>` — same visual output as the prior
// inline form.

// The deterministic coloured-initials logo fallback used to be inlined in
// every card's `onerror` (~586 B/card). It now lives in the shared
// `LOGO_FALLBACK_SCRIPT` (see logoFallbackScript.ts), appended once to the
// icon DEFS below so every page that injects the symbols also defines `jcLF`,
// the global the per-card `onerror="jcLF(this)"` calls. Shared with
// employerCardHtml.ts so the client logic exists in exactly one place.
export const JOB_CARD_ICON_SYMBOLS = '<svg class="hidden" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><symbol id="i-jc-bkn" viewBox="0 0 24 24"><rect width="20" height="12" x="2" y="6" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01"/><path d="M18 12h.01"/></symbol><symbol id="i-jc-mp" viewBox="0 0 24 24"><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/></symbol><symbol id="i-jc-cl" viewBox="0 0 24 24"><path d="M12 6v6l4 2"/><circle cx="12" cy="12" r="10"/></symbol><symbol id="i-jc-st" viewBox="0 0 24 24"><path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/></symbol><symbol id="i-jc-sp" viewBox="0 0 24 24"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></symbol></svg>' + LOGO_FALLBACK_SCRIPT;

// Currency-neutral banknote (lucide `banknote`) — the salary values are CHF,
// so the previous euro glyph (lucide `euro`) was factually wrong. Same wrapper
// dims (14×14, w-3.5 h-3.5) and stroke pattern as every other card icon.
const ICON_BANKNOTE = '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-banknote w-3.5 h-3.5" aria-hidden="true"><use href="#i-jc-bkn"/></svg>';
const ICON_MAPPIN = '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-map-pin w-3 h-3" aria-hidden="true"><use href="#i-jc-mp"/></svg>';
const ICON_CLOCK = '<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-clock w-3 h-3" aria-hidden="true"><use href="#i-jc-cl"/></svg>';
const ICON_STAR = '<svg width="14" height="14" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-star inline-block w-3.5 h-3.5 ml-1.5 text-warning fill-warning" aria-hidden="true"><use href="#i-jc-st"/></svg>';
const ICON_SPARKLES = '<svg width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-sparkles w-2.5 h-2.5" aria-hidden="true"><use href="#i-jc-sp"/></svg>';

// ── Salary formatting ────────────────────────────────────────────────

/**
 * Per-locale suffix appended to the salary range when `salarySource` is
 * `'estimated'` — declares the band as a sector estimate, not a real offer.
 */
function formatSalary(
  rawMin: number | string | null | undefined,
  rawMax: number | string | null | undefined,
  currency?: string,
): string {
  const min = Number(rawMin);
  const max = Number(rawMax);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return '';
  if (min <= 0 || max < min) return '';
  const unit = String(currency || 'CHF').toUpperCase();
  if (!/^[A-Z]{3}$/.test(unit)) return '';
  return `${unit} ${Math.round(min / 1000)}k – ${Math.round(max / 1000)}k`;
}

// ── Locality display ─────────────────────────────────────────────────

/**
 * Defensive display-only title-casing for crawler localities persisted in
 * slug-style lowercase («quartino», «castel san pietro»). Applies ONLY when
 * the string contains no uppercase letter at all — anything already
 * capitalised («Lugano», «SUPSI / DTI», «S. Antonino») passes through
 * byte-identical. Word boundaries include spaces, hyphens, apostrophes,
 * dots and slashes so «s. antonino» → «S. Antonino» and
 * «lugano-besso» → «Lugano-Besso». Data is never mutated — this runs at
 * render time only.
 */
export function titleCaseLocalityIfLowercase(raw: string): string {
  if (!raw || raw !== raw.toLowerCase()) return raw;
  return raw.replace(
    /(^|[\s\-'’./(])(\p{Ll})/gu,
    (_m, sep: string, ch: string) => sep + ch.toUpperCase(),
  );
}

// ── Logo image markup ────────────────────────────────────────────────

function renderLogoSlot(job: JobCardJob, logoSrc: string): string {
  const company = String(job.company || '');
  const altText = company ? `Logo ${company}` : 'Logo azienda';
  const safeAlt = escHtml(altText);
  const safeSrc = escHtml(logoSrc);
  // Runtime fallback when the primary src 404s (Google favicons sometimes miss
  // for less-known domains) — mirrors the SPA `handleCompanyLogoError` chain so
  // the user never sees a broken-image icon.
  //
  // Previously the full deterministic initials data URI was inlined verbatim in
  // the handler (`onerror="this.onerror=null;this.src=&quot;data:…543 B…&quot;"`
  // ≈ 586 B/card; ~314 k cards ⇒ ~184 MB of byte-near-identical markup). The
  // handler now calls the tiny global `jcLF()` (defined once per page in
  // JOB_CARD_ICON_SYMBOLS) which rebuilds the *same* initials SVG client-side
  // from the company name carried in `alt="Logo {company}"` — byte-identical
  // visual output, ~565 B/card saved on the dist artifact.
  //
  // Company-less cards already resolve their primary src to the static
  // `LOGO_FALLBACK_SRC` (see `resolveJobLogoSrc`), so an onerror that re-points
  // to the same file would be a no-op — we omit it there.
  const onerror = company ? ' onerror="jcLF(this)"' : '';
  // Atom classes defined in index.css (`.jc-logoslot`, `.jc-logoimg`) — see
  // there for the Tailwind @apply mapping. Saves ~180 B per card vs verbatim
  // utility strings.
  return `<div class="jc-logoslot"><img alt="${safeAlt}" class="jc-logoimg" width="40" height="40" loading="lazy" src="${safeSrc}"${onerror}></div>`;
}

// ── Save bookmark island ─────────────────────────────────────────────

/**
 * Placeholder hydrated by components/community/JobSaveMount.tsx, which portals
 * the real button in — the save needs an account, so it has no no-JS form.
 * Empty and unstyled on purpose: it takes no space until then, and the button
 * positions itself against `.jc-card`. Sibling of the card's link, never nested
 * in it. Title is not repeated here: the island reads it off `.jc-title`.
 */
function renderSaveIsland(job: JobCardJob, company: string): string {
  const id = typeof job.id === 'string' ? job.id.trim() : '';
  if (!id) return '';
  const attr = (name: string, value: unknown) =>
    typeof value === 'string' && value ? ` data-${name}="${escHtml(value)}"` : '';
  return `<span data-job-save="${escHtml(id)}"${attr('slug', job.slug)}${attr('company', company)}${attr('company-key', job.companyKey)}${attr('canton', job.canton)}${attr('category', job.category)}></span>`;
}

/**
 * Same data for the plain `<a>` job links the orphan page turns into cards
 * (`extractActiveJobLinks` in components/community/JobOrphanView.tsx).
 */
export function jobSaveLinkAttrs(job: JobCardJob): string {
  const id = typeof job.id === 'string' ? job.id.trim() : '';
  if (!id) return '';
  const attr = (name: string, value: unknown) =>
    typeof value === 'string' && value ? ` data-job-${name}="${escHtml(value)}"` : '';
  return `${attr('id', id)}${attr('slug', job.slug)}${attr('company', job.company)}${attr('canton', job.canton)}${attr('category', job.category)}`;
}

// ── Main renderer ────────────────────────────────────────────────────

/**
 * Render a single SPA-matching job card as HTML. Returns an `<article>`
 * element ready to be wrapped in a `<li>` (or used standalone).
 */
export function renderJobCardHtml(
  job: JobCardJob,
  opts: JobCardOptions,
): string {
  const { href, locale } = opts;

  // Title in the card's language (scripts/lib/job-title-identity.mjs).
  const titleSource = localizedJobDisplayTitle(job, locale);
  const title = sanitizeJobTitleForCard(
    String(titleSource).replace(/\s+/g, ' ').trim(),
  );
  // Company + location are crawler-/AI-sourced free text rendered into the
  // indexed `<main class="seo-static-content">` (jc-sub / jc-chip) on every
  // hub / sector / recency page. HTML-escaping does NOT touch `**bold**` or
  // `_`/`=`/`~` separator runs, so — exactly like the title above — they must
  // be scrubbed or a company like `ACME___GmbH` trips the 0-tolerance
  // audit:no-literal-markdown gate (CLAUDE.md rule #1). Idempotent /
  // byte-identical on the clean-string majority.
  const company = stripLiteralMarkdownFromTitle(String(job.company || '').trim());
  // Display-only title-case for all-lowercase crawler localities; already
  // capitalised strings pass through untouched (byte-identical output). The
  // city linkifiers downstream match case-insensitively, so handing them the
  // cased string is safe.
  const rawLocation = titleCaseLocalityIfLowercase(
    stripLiteralMarkdownFromTitle(String(job.location || job.addressLocality || '').trim()),
  );
  const cantonStr = job.canton ? ` (${escHtml(String(job.canton))})` : '';

  const locationDisplay = opts.linkifyLocation
    ? opts.linkifyLocation(rawLocation, locale)
    : escHtml(rawLocation);

  const salary = formatSalary(job.salaryMin, job.salaryMax, job.currency);
  const suffix = salaryProvenanceSuffix(job.salarySource, locale);
  const salaryLabel = salary && suffix ? `${salary} ${suffix}` : salary;
  const { pensum, contract } = declaredWorkload(job, title);
  // «Other» tells a reader nothing: the row goes without the chip.
  const contractName = localizedContract(contract, locale);
  const contractLbl = contractName === CONTRACT_LABEL[locale].other ? '' : contractName;
  // First PARSEABLE date string, not first truthy: a malformed postedDate must
  // not shadow a valid datePosted and feed "Invalid Date" into the posted-date
  // label / "new" freshness badge on indexed job cards.
  const postedRaw = resolveRolloutPostingDate(job, () => firstParsableDateStr(job.postedDate, job.datePosted).trim()) || '';
  // Absolute date only: a relative "N giorni fa" chip went false the day after
  // the build and rewrote every listing page at every build.
  const postedIso = postingCalendarDay(postedRaw);
  const postedTimeHtml = renderPostedDateTime(postedRaw, locale, { sentence: true });
  const fresh = isJobNew(postedRaw);
  const featured = Boolean(job.featured);

  const logoSrc = opts.logoUrl !== undefined && opts.logoUrl !== null
    ? opts.logoUrl
    : resolveJobCardLogo(job);

  // Atom class names — see index.css `@layer components` block for the
  // Tailwind @apply mapping. Verbatim utility strings emitted ~900 B per
  // card; atom names ~70 B. Across ~16k hub pages × ~12 cards/page that's
  // ~150 MB of artifact saved at byte-identical visual output (Tailwind v4
  // expands @apply into the same utility CSS already in the SPA bundle).
  const articleClasses = featured ? 'jc-card jc-card-fea' : 'jc-card';

  const featuredBadge = featured ? ICON_STAR : '';
  const newBadge = fresh
    ? `<span class="jc-newbadge">${ICON_SPARKLES}${escHtml(NEW_BADGE_LABEL[locale])}</span>`
    : '';

  const salaryHtml = salaryLabel
    ? `<span class="jc-salary">${ICON_BANKNOTE}${escHtml(salaryLabel)}</span>`
    : '';

  const companyAndLocation = (() => {
    const parts: string[] = [];
    if (company) parts.push(escHtml(company));
    if (locationDisplay) parts.push(`${locationDisplay}${cantonStr}`);
    return parts.join(' · ');
  })();

  const locChip = rawLocation
    ? `<span class="jc-chip">${ICON_MAPPIN}${escHtml(rawLocation)}</span>`
    : '';
  const contractChip = contractLbl
    ? `<span class="jc-chip-pill">${escHtml(contractLbl)}</span>`
    : '';
  const pensumChip = pensum && !/\d\s*%/.test(title)
    ? `<span class="jc-chip-pill">${pensum}</span>`
    : '';
  const postedChip = postedIso && postedTimeHtml
    ? `<span class="jc-chip" data-posted="${escHtml(postedIso)}">${ICON_CLOCK}${postedTimeHtml}</span>`
    : '';

  const deadline = opts.applicationDeadline;
  const deadlineChip = deadline
    ? `<span class="jc-chip"><time datetime="${escHtml(deadline)}">${escHtml(formatDeadlineSentence(deadline, locale))}</time></span>`
    : '';

  // No `aria-label`: WCAG 2.5.3 (Label in Name) requires the accessible name
  // to contain the visible text. Letting the browser compute the name from
  // the visible content (title, company/location, chips) yields a richer,
  // compliant name than a hand-built label that omits parts of the visible
  // text and uses a separator (—) the visible UI does not show.

  // Site-relative href in the body anchor (browser resolves against the
  // current document URL → same destination). Spec-required absolute URLs
  // (canonical, OG, JSON-LD `@id`/`url`, hreflang) live in the page <head>
  // and are unaffected. Saves ~28 B × ~30 cards/page × ~30 k pages
  // ≈ ~25 MB on the dist artifact.
  const relativeHref = href.replace(/^https:\/\/frontaliereticino\.ch/, '');

 // Job cards are direct children of the page's listing sections on many SEO
 // landings. Use h2 so a card title never skips from the page h1 to h3 when
 // the listing has no separate section heading; the class keeps the visual
 // treatment unchanged wherever the card is reused.
 return `<article class="${articleClasses}"><a href="${escHtml(relativeHref)}" class="jc-link"${opts.nofollow ? ' rel="nofollow"' : ''}><div class="jc-row">${renderLogoSlot(job, logoSrc)}<div class="jc-meta"><h2 class="jc-title">${escHtml(title)}${featuredBadge}${newBadge}</h2><p class="jc-sub">${companyAndLocation}</p>${salaryHtml}</div></div><div class="jc-chips">${locChip}${contractChip}${pensumChip}${postedChip}${deadlineChip}</div></a>${renderSaveIsland(job, company)}</article>`;
}

// ── List renderer ────────────────────────────────────────────────────

export interface JobCardListItem {
  nofollow?: boolean;
  /** Safe HTML for sibling links, outside the primary card anchor. */
  afterCardHtml?: string;
  job: JobCardJob;
  href: string;
  /** Source-stated open application deadline for this card only. */
  applicationDeadline?: string;
}

export interface JobCardListOptions {
  locale: JobCardLocale;
  linkifyLocation?: (raw: string, locale: JobCardLocale) => string;
  /** Optional CSS class applied to the wrapping <ul>. */
  ulClassName?: string;
  /** Empty-state HTML when `items` is empty (must be safe HTML). */
  emptyStateHtml?: string;
  /** Inject a device-split in-feed ad after every Nth card (`JOBLIST_AD_EVERY_N`).
   *  Defaults `true` so every static job-list surface (sector / profession /
   *  recency / orphan-query / nursing / career landings) gets between-card ads,
   *  matching the SPA JobBoard. Set `false` to opt a list out. */
  interleaveInfeedAds?: boolean;
  /** When the list renders as a multi-column grid, make each ad item span every
   *  column so the ad keeps full width. Default `false` (single-column lists). */
  adSpanFullGrid?: boolean;
  /** Absolute number of cards rendered before this block. Keeps shared in-feed
   *  cadence stable when one logical result list is split by editorial content. */
  positionOffset?: number;
  /** Treat the final card in this block as non-final because another result
   *  block follows. Default `false`, preserving the no-ad-after-list rule. */
  hasFollowingItems?: boolean;
}

const DEFAULT_UL_CLASS = 'list-none p-0 m-0 grid gap-3';

/**
 * Render a list of jobs as `<ul role="list">` of `<li>` containing the SPA
 * job cards. Returns the `emptyStateHtml` when the list is empty.
 */
export function renderJobCardListHtml(
  items: ReadonlyArray<JobCardListItem>,
  opts: JobCardListOptions,
): string {
  if (items.length === 0) return opts.emptyStateHtml ?? '';
  const ulClass = opts.ulClassName ?? DEFAULT_UL_CLASS;
  const interleave = opts.interleaveInfeedAds ?? true;
  const positionOffset = opts.positionOffset ?? 0;
  const cards = items
    .map(({ job, href, applicationDeadline, nofollow, afterCardHtml }, i) => {
      const card = `<li>${renderJobCardHtml(job, {
        href,
        locale: opts.locale,
        linkifyLocation: opts.linkifyLocation,
        applicationDeadline,
        nofollow,
      })}${afterCardHtml ?? ''}</li>`;
      // In-feed ad after every Nth card, never after the last one (the
      // end-of-list multiplex already sits there). A split logical list can
      // declare that more cards follow in a later block and retain the same
      // absolute cadence through `positionOffset`.
      const position = positionOffset + i + 1;
      const hasLaterItem = i + 1 < items.length || !!opts.hasFollowingItems;
      const ad =
        interleave && hasLaterItem && shouldPlaceInfeedAd(position)
          ? infeedAdListItemHtml({ spanFull: opts.adSpanFullGrid })
          : '';
      return card + ad;
    })
    .join('');
  // Prepend the SVG symbol DEFS once per list. Each card's `<svg><use>` then
  // references these symbols by ID. If a page contains more than one card
  // list the defs appear multiple times — duplicate <symbol> IDs are
  // tolerated by browsers (first match wins, all are identical) but
  // increase wire by ~700 B per extra list. The vast majority of hub pages
  // emit a single list so the cost is one-off per page.
  return `${JOB_CARD_ICON_SYMBOLS}<ul role="list" class="${escHtml(ulClass)}">${cards}</ul>`;
}
