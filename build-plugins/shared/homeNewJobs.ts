/**
 * Homepage "just added" block: the active jobs the site saw most recently, as
 * plain links in the prerendered HTML.
 *
 * Why. The homepage is the page Googlebot revisits most and it linked ZERO
 * single job postings (measured 2026-12-04: 151 internal links, none to a
 * posting). A posting that appears in the corpus today should be one click
 * from it. The selection is by `firstSeenAt`, i.e. when the SITE first saw the
 * posting, so the label never claims a publication date: «Appena aggiunti sul
 * sito», not «pubblicati oggi». The recency hubs keep the publication-date
 * contract (tests/job-landing-publication-provenance.test.ts).
 *
 * Who. jobsSeoPagesPlugin owns the active-detail registry, selects and renders
 * the per-locale block here and hands it over through buildSignals;
 * homeNewJobsPlugin splices it into the four homepage roots after both
 * producers flushed. Every href passes the registry, so a link can never point
 * at a noindex page, a bridge or a redirect.
 *
 * The block lives in `#homepage-discovery`, the static pre-footer that
 * StaticPrefooterSlot moves above the footer after hydration: it is below the
 * calculator, never above the fold, and it is outside React's reconciliation.
 */

import { JOB_RECENCY_LANDING_SLUGS } from '../jobRecencyLanding';
import { SECTION_LEGACY_TI_PATH, type CantonLocale } from './cantonSection';
import { expiredArchiveHomeLinkCopy, expiredArchiveIndexPath } from './expiredArchiveIndex';

export type HomeNewJobsLocale = CantonLocale;

/** Marker of the rendered block (idempotent re-runs, tests, live checks). */
export const HOME_NEW_JOBS_ID = 'hp-new-jobs';

/** How many postings the block shows. */
export const HOME_NEW_JOBS_LIMIT = 10;

/** One employer posting a batch must not own the whole block. */
export const HOME_NEW_JOBS_PER_COMPANY_LIMIT = 2;

const COPY: Record<HomeNewJobsLocale, { heading: string; lede: string; all: string }> = {
  it: {
    heading: 'Appena aggiunti sul sito',
    lede: 'Gli ultimi annunci entrati nel nostro archivio, dal più recente.',
    all: 'Vedi tutti gli annunci degli ultimi 3 giorni',
  },
  en: {
    heading: 'Just added to the site',
    lede: 'The latest openings to enter our archive, newest first.',
    all: 'See all jobs from the last 3 days',
  },
  de: {
    heading: 'Neu auf der Website',
    lede: 'Die zuletzt in unser Archiv aufgenommenen Stellen, die neuesten zuerst.',
    all: 'Alle Stellen der letzten 3 Tage ansehen',
  },
  fr: {
    heading: 'Tout juste ajoutées sur le site',
    lede: 'Les dernières offres entrées dans nos archives, les plus récentes d’abord.',
    all: 'Voir toutes les offres des 3 derniers jours',
  },
};

export interface HomeNewJob {
  title: string;
  company: string;
  location: string;
  /** Site-relative canonical detail path, leading and trailing slash. */
  href: string;
}

type JobRecord = Record<string, unknown>;

function firstSeenMs(job: JobRecord, nowMs: number): number | null {
  const raw = job.firstSeenAt;
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const ms = typeof raw === 'number' ? raw : Date.parse(raw);
  // A timestamp from the future is a data error, not "newest": ignore it.
  if (!Number.isFinite(ms) || ms <= 0 || ms > nowMs) return null;
  return ms;
}

/**
 * Pick the postings to show: newest `firstSeenAt` first, only those `hrefFor`
 * admits (the active-detail registry), at most `perCompanyLimit` per employer,
 * one entry per canonical URL. Pure, so it is unit-testable without a build.
 */
export function selectHomeNewJobs(options: {
  jobs: ReadonlyArray<JobRecord>;
  /** Absolute or site-relative canonical href, or null when not linkable. */
  hrefFor: (job: JobRecord) => string | null;
  titleFor: (job: JobRecord) => string;
  baseUrl: string;
  now?: Date;
  limit?: number;
  perCompanyLimit?: number;
}): HomeNewJob[] {
  const nowMs = (options.now ?? new Date()).getTime();
  const limit = options.limit ?? HOME_NEW_JOBS_LIMIT;
  const perCompany = options.perCompanyLimit ?? HOME_NEW_JOBS_PER_COMPANY_LIMIT;
  const origin = options.baseUrl.replace(/\/+$/, '');

  const dated: Array<{ job: JobRecord; ms: number }> = [];
  for (const job of options.jobs) {
    const ms = firstSeenMs(job, nowMs);
    if (ms !== null) dated.push({ job, ms });
  }
  // Newest first; ties broken on id/slug, then on the canonical URL, so the
  // output is deterministic whatever the input order.
  const stableKey = (job: JobRecord) => String(job.id ?? job.slug ?? '');
  const hrefKey = (job: JobRecord) => options.hrefFor(job) ?? '';
  dated.sort((a, b) => b.ms - a.ms
    || stableKey(a.job).localeCompare(stableKey(b.job))
    || hrefKey(a.job).localeCompare(hrefKey(b.job)));

  const picked: HomeNewJob[] = [];
  const seenHrefs = new Set<string>();
  const perCompanyCount = new Map<string, number>();
  for (const { job } of dated) {
    if (picked.length >= limit) break;
    const absolute = options.hrefFor(job);
    if (!absolute) continue;
    let href = absolute.startsWith(origin) ? absolute.slice(origin.length) : absolute;
    if (!href.startsWith('/')) continue;
    if (!href.endsWith('/')) href = `${href}/`;
    if (seenHrefs.has(href)) continue;
    const companyKey = String(job.company ?? '').trim().toLowerCase();
    if (companyKey) {
      const count = perCompanyCount.get(companyKey) ?? 0;
      if (count >= perCompany) continue;
      perCompanyCount.set(companyKey, count + 1);
    }
    seenHrefs.add(href);
    picked.push({
      title: options.titleFor(job).replace(/\s+/g, ' ').trim(),
      company: String(job.company ?? '').replace(/\s+/g, ' ').trim(),
      location: String(job.location ?? '').replace(/\s+/g, ' ').trim(),
      href,
    });
  }
  return picked;
}

/** `/cerca-lavoro-ticino/ultimi-3-giorni/` and its locale twins. */
export function homeRecencyHubHref(locale: HomeNewJobsLocale): string {
  return `${SECTION_LEGACY_TI_PATH[locale]}${JOB_RECENCY_LANDING_SLUGS['last-3-days'][locale]}/`;
}

function esc(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Render the block, or '' when there is nothing to link (the patcher then
 * leaves the homepage as it was: never an empty heading). Markup reuses the
 * discovery rail classes index.css already styles (`hp-discovery-block`,
 * `hp-discovery-heading`, `hp-discovery-links`, `hp-discovery-pill`, 44px tap
 * target); only the two-line job row is new (`hp-discovery-pill--job`).
 */
export function renderHomeNewJobsBlock(input: {
  locale: HomeNewJobsLocale;
  jobs: ReadonlyArray<HomeNewJob>;
}): string {
  if (input.jobs.length === 0) return '';
  const c = COPY[input.locale];
  const rows = input.jobs.map((job) => {
    const meta = [job.company, job.location].filter(Boolean).join(' · ');
    return `<a class="hp-discovery-pill hp-discovery-pill--job" href="${esc(job.href)}">`
      + `<span class="hp-new-job-title">${esc(job.title)}</span>`
      + (meta ? `<span class="hp-new-job-meta">${esc(meta)}</span>` : '')
      + `</a>`;
  }).join('');
  return `<aside class="hp-discovery-block hp-discovery-block--new-jobs" id="${HOME_NEW_JOBS_ID}" aria-labelledby="hpNewJobsTitle">`
    + `<h2 class="hp-discovery-heading" id="hpNewJobsTitle">${esc(c.heading)}</h2>`
    + `<p class="hp-new-jobs-lede">${esc(c.lede)}</p>`
    + `<nav class="hp-discovery-links hp-new-jobs-links" aria-label="${esc(c.heading)}">${rows}</nav>`
    + `<a class="hp-new-jobs-all" href="${esc(homeRecencyHubHref(input.locale))}">${esc(c.all)}</a>`
    + `</aside>`;
}

export type HomeNewJobsOutcome = 'inserted' | 'replaced' | 'cleared' | 'unchanged' | 'no-anchor';

const BLOCK_RE = new RegExp(`<aside\\b[^>]*\\bid="${HOME_NEW_JOBS_ID}"[^>]*>[\\s\\S]*?</aside>`);
const DISCOVERY_OPEN_RE = /<section\b[^>]*\bid="homepage-discovery"[^>]*>/;
const LANG_SWITCH_RE = /<nav\b[^>]*\bid="hp-lang-switch"[^>]*>[\s\S]*?<\/nav>/;

/**
 * Splice `block` into a homepage document: replace an existing block, else
 * insert it right after the language switch inside `#homepage-discovery` (or
 * right after the section opening when the switch is absent). An empty `block`
 * removes a stale one. `no-anchor` = the homepage carries no discovery section.
 */
export function applyHomeNewJobsBlock(html: string, block: string): { html: string; outcome: HomeNewJobsOutcome } {
  const existing = BLOCK_RE.exec(html);
  if (existing) {
    if (existing[0] === block) return { html, outcome: 'unchanged' };
    return {
      html: `${html.slice(0, existing.index)}${block}${html.slice(existing.index + existing[0].length)}`,
      outcome: block ? 'replaced' : 'cleared',
    };
  }
  if (!block) return { html, outcome: 'unchanged' };
  const open = DISCOVERY_OPEN_RE.exec(html);
  if (!open) return { html, outcome: 'no-anchor' };
  const afterOpen = open.index + open[0].length;
  const rest = html.slice(afterOpen);
  const sw = LANG_SWITCH_RE.exec(rest);
  // The switch must be the section's own first child, not a later element.
  const at = sw && rest.slice(0, sw.index).trim() === '' ? afterOpen + sw.index + sw[0].length : afterOpen;
  return { html: `${html.slice(0, at)}${block}${html.slice(at)}`, outcome: 'inserted' };
}

/** Marker of the archive link (idempotent re-runs, tests, live checks). */
export const HOME_EXPIRED_ARCHIVE_ID = 'hp-expired-archive';

/**
 * Link from a language home page to the expired-jobs archive index (BFS-1):
 * the first hop of `/` -> `/en/` -> archive index -> archive page -> job. The
 * text is translated for the four locales (IT included although the archive is
 * emitted for EN/DE/FR only); the markup reuses `hp-new-jobs-all`, already
 * styled with a 44px tap target.
 */
export function renderHomeExpiredArchiveLink(locale: HomeNewJobsLocale): string {
  const copy = expiredArchiveHomeLinkCopy(locale);
  return `<p class="hp-new-jobs-archive" id="${HOME_EXPIRED_ARCHIVE_ID}">`
    + `<a class="hp-new-jobs-all" href="${esc(expiredArchiveIndexPath(locale))}">${esc(copy.label)}</a>`
    + `<span class="hp-new-jobs-lede"> ${esc(copy.note)}</span>`
    + `</p>`;
}

const ARCHIVE_LINK_RE = new RegExp(`<p\\b[^>]*\\bid="${HOME_EXPIRED_ARCHIVE_ID}"[^>]*>[\\s\\S]*?</p>`);

/**
 * Splice `link` into a homepage document: replace an existing one, else insert
 * it right after the "just added" block, else (no block today) right after the
 * language switch / the opening of `#homepage-discovery`, exactly where that
 * block would go. An empty `link` removes a stale one.
 */
export function applyHomeExpiredArchiveLink(html: string, link: string): { html: string; outcome: HomeNewJobsOutcome } {
  const existing = ARCHIVE_LINK_RE.exec(html);
  if (existing) {
    if (existing[0] === link) return { html, outcome: 'unchanged' };
    return {
      html: `${html.slice(0, existing.index)}${link}${html.slice(existing.index + existing[0].length)}`,
      outcome: link ? 'replaced' : 'cleared',
    };
  }
  if (!link) return { html, outcome: 'unchanged' };
  const block = BLOCK_RE.exec(html);
  if (block) {
    const at = block.index + block[0].length;
    return { html: `${html.slice(0, at)}${link}${html.slice(at)}`, outcome: 'inserted' };
  }
  const open = DISCOVERY_OPEN_RE.exec(html);
  if (!open) return { html, outcome: 'no-anchor' };
  const afterOpen = open.index + open[0].length;
  const rest = html.slice(afterOpen);
  const sw = LANG_SWITCH_RE.exec(rest);
  const at = sw && rest.slice(0, sw.index).trim() === '' ? afterOpen + sw.index + sw[0].length : afterOpen;
  return { html: `${html.slice(0, at)}${link}${html.slice(at)}`, outcome: 'inserted' };
}
