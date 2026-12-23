// seededExpiredJob.ts
//
// `window.__EXPIRED_JOB_DATA__` is baked into the static HTML of ONE expired
// job page by build-plugins/jobsSeoPagesPlugin, and — like
// `__BRIDGE_TARGET_SLUG__` — the SPA never updates or clears it. Any consumer
// that checks only whether the global EXISTS will therefore keep believing
// "this is that expired job" for every route reached by soft-navigation
// afterwards.
//
// So the slug-specific match below is the only safe way to read it, and it now
// has two consumers (hooks/useExpiredJob for the view, services/seoService for
// the metadata guard). It lives here, alone and dependency-free, so the two
// cannot drift and so importing it from a service does not drag React and the
// expired-job fetch machinery into a core chunk (AGENTS.md §6: a construct
// needed by ≥2 files → one shared module).

/** Slug-bearing shape of the build-seeded expired job blob. */
export interface SeededExpiredJobSlugs {
  slug?: string;
  slugByLocale?: Record<string, string>;
  previousSlugs?: string[];
  previousSlugsByLocale?: Record<string, string[]>;
}

// The build-seeded blob belongs to the initial document only. Capture its
// pathname while the entry bundle is loading and require the matching static
// body to still be mounted, so a later SPA navigation cannot make the old
// global look authoritative for a new route or a return to the old pathname.
const SEEDED_EXPIRED_DOCUMENT_PATHNAME: string | null =
  typeof window !== 'undefined' ? window.location.pathname : null;

/** True until the visitor opens another URL inside the app. */
export function onLandingUrl(): boolean {
 return typeof window !== 'undefined' && window.location.pathname === SEEDED_EXPIRED_DOCUMENT_PATHNAME;
}

/** True while the seeded document still owns its matching static body. */
export function onSeededExpiredDocument(): boolean {
 if (typeof document === 'undefined' || !onLandingUrl()) return false;
 const staticBody = document.querySelector<HTMLElement>('main[data-expired-static-body]');
 return staticBody?.dataset.expiredStaticPath === window.location.pathname;
}

/**
 * True when `job` is known by `slug` under ANY of its names: the canonical
 * slug, a per-locale slug, or a historic (renamed) slug, flat or locale-aware.
 *
 * Matching all four matters — an expired job page is legitimately served under
 * its locale slugs and its previous slugs, so a bare `job.slug === slug` check
 * would reject real expired pages and let their static metadata be overwritten.
 */
export function expiredJobMatchesSlug(job: SeededExpiredJobSlugs, slug: string): boolean {
  if (!job || !slug) return false;
  if (job.slug === slug) return true;
  if (job.slugByLocale && Object.values(job.slugByLocale).some((s) => s === slug)) return true;
  if (job.previousSlugs && job.previousSlugs.includes(slug)) return true;
  if (job.previousSlugsByLocale) {
    for (const arr of Object.values(job.previousSlugsByLocale)) {
      if (Array.isArray(arr) && arr.includes(slug)) return true;
    }
  }
  return false;
}

/**
 * True when the build-seeded expired job data on THIS document describes the
 * given slug. Returns false when the global is absent, malformed, or belongs to
 * a page we have since navigated away from — which is exactly the false match
 * that a presence-only check produces after an SPA soft-navigation.
 */
export function seededJobMatchesSlug(slug: string): boolean {
  try {
    if (!onSeededExpiredDocument()) return false;
    const raw = (window as unknown as Record<string, unknown>).__EXPIRED_JOB_DATA__;
    if (!raw || typeof raw !== 'object') return false;
    return expiredJobMatchesSlug(raw as SeededExpiredJobSlugs, slug);
  } catch {
    return false;
  }
}

/** Route-level guard for the static expired-job document. */
export function seededExpiredDocumentMatchesSlug(slug: string): boolean {
  return onSeededExpiredDocument() && seededJobMatchesSlug(slug);
}
