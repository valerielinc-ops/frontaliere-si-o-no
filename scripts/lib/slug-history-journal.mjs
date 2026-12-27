/**
 * scripts/lib/slug-history-journal.mjs
 *
 * In-memory append-only log and mutation boundary for previousSlugs /
 * previousSlugsByLocale changes during a single crawler run.
 *
 * Why this exists: when a crawl drops or rewrites a slug we lose the SEO
 * bridge. To debug WHICH function changed WHICH slug we tag every mutation
 * with a source string, then expose a one-shot summary at process exit
 * that the commit script appends to the commit message body.
 *
 * Surface:
 *   recordSlugMutation({ jobId, locale, slug, action, source, reason? })
 *   applyAttestedSlugOwnershipCorrection(job, correction)
 *   removePreviousSlugRoutes(job, routes, options?)
 *   replaceSlugRouteEverywhere(job, fromRoute, toRoute, options?)
 *   summarize()      → { total, captured, dropped, restored, capTrimmed, capExceeded, sources, jobs }
 *   formatSummary()  → human-readable string for commit message body
 *   writeSummaryOnExit(path?) → registers process.on('exit') hook
 *   clear()          → reset (for tests)
 *
 * Storage: zero on-disk footprint by default. The summary is written to a
 * temp file (default: $SLUG_HISTORY_SUMMARY_FILE or
 * /tmp/slug-history-summary-$$.txt) and consumed by git-commit-data.sh.
 * The file is single-use and unlinked after read by the commit script.
 */
import fs from 'node:fs';
import { diffLocaleKeys } from './locale-map-diff.mjs';

const SITE_LOCALES = ['it', 'en', 'de', 'fr'];

/**
 * Canonical previous-slug bucket cap. Same value as `DEFAULT_PREV_SLUG_CAP` in
 * `dedicated-crawler-common.mjs` and as the `cap = 20` default of
 * `mergePreviousSlugsCapped` below; duplicated here only because that module
 * imports this one. Callers in the archive pass `DEFAULT_PREV_SLUG_CAP` explicitly.
 */
const DEFAULT_SLUG_ARRAY_CAP = 20;

/** Drop repeated entries from an array in place, keeping the first of each. */
function dedupeInPlace(list) {
  const seen = new Set();
  let write = 0;
  for (let read = 0; read < list.length; read += 1) {
    const value = list[read];
    if (seen.has(value)) continue;
    seen.add(value);
    list[write++] = value;
  }
  list.length = write;
}

/**
 * How many event objects stay in memory. The journal used to retain EVERY
 * event for the whole process, but the only bulk consumer is `summarize()`,
 * which needs counters and not the objects: measured on a 5000-job slice with
 * all four locales restored, `restoreExistingSlugIdentity` pushed 25 000
 * events (~5.6 MB retained) to render a 116-char summary, and
 * `assemble-jobs-dataset.mjs` walks every crawler slice inside ONE process, so
 * that cost is paid once per slice and never released (follow-up #7633). The
 * counters are now folded in at record time, so they stay EXACT for the whole
 * run regardless of retention; only the tail kept for debugging is bounded.
 * `SLUG_JOURNAL_MAX_EVENTS` raises/lowers it when a run needs a deeper trace.
 */
export const RETAINED_EVENTS_CAP = (() => {
  const raw = Number(process.env.SLUG_JOURNAL_MAX_EVENTS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 2000;
})();

/**
 * Circular buffer of the newest `RETAINED_EVENTS_CAP` events. A ring (rather
 * than `push` + `shift`) keeps recording O(1) on the hot path of a full
 * corpus pass.
 * @type {Array<{ts:number,jobId:string,locale:string|null,slug:string,action:string,source:string,reason?:string}>}
 */
const _events = [];
let _writeIdx = 0;
let _wrapped = false;

/** Running aggregates — independent of retention, never truncated. */
const _byAction = { capture: 0, drop: 0, restore: 0, 'cap-trim': 0, 'cap-exceeded': 0, sync: 0 };
const _bySource = new Map();
const _jobs = new Set();
let _total = 0;

let _exitHookRegistered = false;

// 'cap-exceeded' is the NON-destructive sibling of 'cap-trim': a bucket grew past the
// canonical cap and nothing was removed. It only makes the growth visible.
const VALID_ACTIONS = new Set(['capture', 'drop', 'cap-trim', 'cap-exceeded', 'restore', 'sync']);

/**
 * Record a single slug mutation. Best-effort: missing/invalid input is
 * dropped silently to avoid breaking the crawl on instrumentation bugs.
 */
export function recordSlugMutation({ jobId, locale, slug, action, source, reason } = {}) {
  if (!jobId || !slug || !action || !source) return;
  if (!VALID_ACTIONS.has(action)) return;
  const id = String(jobId);
  const src = String(source);

  _total++;
  _byAction[action] = (_byAction[action] || 0) + 1;
  _bySource.set(src, (_bySource.get(src) || 0) + 1);
  _jobs.add(id);

  const event = {
    ts: Date.now(),
    jobId: id,
    locale: locale ? String(locale) : null,
    slug: String(slug),
    action,
    source: src,
    reason: reason ? String(reason) : undefined,
  };
  _events[_writeIdx] = event;
  _writeIdx = (_writeIdx + 1) % RETAINED_EVENTS_CAP;
  if (_writeIdx === 0) _wrapped = true;
}

/**
 * Give one locale of a record another active slug, when the one it has just
 * been given belongs to a second posting (unique-slug-guard.mjs).
 *
 * The outgoing slug is journaled as `drop` and is NOT captured as history: it
 * is the other posting's address, or one no run has written yet. `to` leaves
 * the locale's history, being the live address again.
 *
 * @param {object} job
 * @param {string} locale
 * @param {string} to
 * @param {{source?: string, reason?: string}} [options]
 * @returns {boolean} whether the slug changed
 */
export function moveActiveLocaleSlug(job, locale, to, {
  source = 'moveActiveLocaleSlug',
  reason = 'the slug belongs to another posting',
} = {}) {
  const from = job?.slugByLocale?.[locale];
  if (!from || !to || from === to) return false;
  job.slugByLocale[locale] = to;
  if (job.slug === from) job.slug = to;
  const history = job.previousSlugsByLocale?.[locale];
  if (Array.isArray(history)) {
    job.previousSlugsByLocale[locale] = history.filter((entry) => entry !== to);
  }
  recordSlugMutation({ jobId: job.id || '<unkeyed>', locale, slug: from, action: 'drop', source, reason });
  return true;
}

/**
 * Apply a source-posting correction after the caller has verified ownership.
 * The replaced claims belong outside this job's active and historical URLs.
 * @param {Record<string, any>} job
 * @param {import('./slug-registry-corrections.mjs').SlugRegistryCorrection} correction
 */
export function applyAttestedSlugOwnershipCorrection(job, correction) {
  const { locales } = correction;
  const slots = Object.values(locales);
  const matches = (slug, slot) => [slot.from].flat().includes(slug);
  let changed = false;
  const recordDrop = (slug, locale) => recordSlugMutation({
    jobId: job.id || correction.key,
    locale,
    slug,
    action: 'drop',
    source: 'repairSourcePostingSlugOwnership',
    reason: correction.reason,
  });
  const replacement = slots.find((slot) => matches(job.slug, slot));
  if (replacement) {
    recordDrop(job.slug, null);
    job.slug = (locales.it || replacement).to;
    changed = true;
  }
  for (const [locale, slot] of Object.entries(locales)) {
    if (!matches(job.slugByLocale?.[locale], slot)) continue;
    recordDrop(job.slugByLocale[locale], locale);
    job.slugByLocale[locale] = slot.to;
    changed = true;
  }
  const cleanHistory = (owner, key, locale) => {
    const history = owner[key];
    if (!Array.isArray(history)) return;
    const clean = history.filter((slug) => {
      if (!slots.some((slot) => matches(slug, slot))) return true;
      recordDrop(slug, locale);
      return false;
    });
    if (clean.length === history.length) return;
    owner[key] = clean;
    changed = true;
  };
  cleanHistory(job, 'previousSlugs', null);
  for (const locale of Object.keys(job.previousSlugsByLocale || {})) {
    cleanHistory(job.previousSlugsByLocale, locale, locale);
  }
  return changed;
}

/**
 * Remove previous-slug routes only at the shared journaling boundary.
 * `routes` may be a Set/array of slugs or a Map from slug to its proven owner.
 * Both the locale-aware history and the legacy flat view are filtered so they
 * cannot reintroduce a route whose ownership has moved elsewhere.
 *
 * @param {object} job
 * @param {Set<string>|string[]|Map<string,string>} routes
 * @param {{source?:string,reason?:string}} [options]
 * @returns {number} number of stored entries removed
 */
export function removePreviousSlugRoutes(job, routes, {
  source = 'removePreviousSlugRoutes',
  reason = 'route ownership moved outside this job',
} = {}) {
  if (!job || typeof job !== 'object' || !routes) return 0;
  const routeSet = routes instanceof Map
    ? new Set(routes.keys())
    : new Set(routes);
  if (routeSet.size === 0) return 0;

  const ownerFor = (slug) => routes instanceof Map ? routes.get(slug) : undefined;
  const recordDrop = (slug, locale) => {
    const owner = ownerFor(slug);
    recordSlugMutation({
      jobId: job.id,
      locale,
      slug,
      action: 'drop',
      source,
      reason: owner ? `route is uniquely owned by ${owner}` : reason,
    });
  };

  let removed = 0;
  const locales = job.previousSlugsByLocale;
  if (locales && typeof locales === 'object' && !Array.isArray(locales)) {
    const next = { ...locales };
    for (const [locale, slugs] of Object.entries(locales)) {
      if (!Array.isArray(slugs)) continue;
      const kept = [];
      for (const value of slugs) {
        const slug = String(value ?? '').trim();
        if (routeSet.has(slug)) {
          recordDrop(slug, locale);
          removed += 1;
        } else {
          kept.push(value);
        }
      }
      if (kept.length > 0) next[locale] = kept;
      else delete next[locale];
    }
    if (Object.keys(next).length > 0) job.previousSlugsByLocale = next;
    else delete job.previousSlugsByLocale;
  }

  if (Array.isArray(job.previousSlugs)) {
    const kept = [];
    for (const value of job.previousSlugs) {
      const slug = String(value ?? '').trim();
      if (routeSet.has(slug)) {
        recordDrop(slug, null);
        removed += 1;
      } else {
        kept.push(value);
      }
    }
    if (kept.length > 0) job.previousSlugs = kept;
    else delete job.previousSlugs;
  }

  return removed;
}

/**
 * Rename a proven route collision across every route-bearing field in one
 * record. This is deliberately a journal primitive: a collision repair must
 * not leave the old route in a locale map or in either historical mirror,
 * while direct writes to those fields outside the authorized mutation
 * boundaries are forbidden by the slug-write encapsulation ratchet.
 *
 * Idempotent when the record already holds `toRoute`: the old token is then
 * dropped from each array instead of renamed into a duplicate, so the second
 * application of the same repair leaves the record byte-identical.
 *
 * `cap` NEVER removes a route. A flat previous slug is served under every locale;
 * repairing one locale copies it into the other three locale lists. That growth is
 * limited by idempotence and by the dedupe above, not by truncation: an expired page
 * that is served today must not turn into a 404 because a list reached 21 entries.
 * When a list this call modified is longer than `cap` the call records a
 * non-destructive `cap-exceeded` event (job, locale, length) so the growth is visible
 * in the journal summary; nothing is trimmed (contrast with `capSlugArray`).
 *
 * @param {object} job
 * @param {string} fromRoute
 * @param {string} toRoute
 * @param {{source?: string, reason?: string, locale?: string, path?: string, cap?: number}} [options]
 * @returns {number} number of route occurrences renamed
 */
export function replaceSlugRouteEverywhere(job, fromRoute, toRoute, {
  source = 'replaceSlugRouteEverywhere',
  reason = 'route ownership moved to a distinct posting',
  locale: targetLocale = null,
  path: targetPath = null,
  cap = DEFAULT_SLUG_ARRAY_CAP,
} = {}) {
  if (!job || typeof job !== 'object') return 0;
  const from = String(fromRoute ?? '').trim();
  const to = String(toRoute ?? '').trim();
  if (!from || !to || from === to) return 0;

  const scopedLocale = targetLocale == null ? null : String(targetLocale).trim();
  if (scopedLocale === '') return 0;

  const matchingRouteOwners = (Array.isArray(job.routeOwners) ? job.routeOwners : [])
    .filter((owner) => owner?.locale === scopedLocale && owner?.slug === from);
  const normalizePath = (value) => String(value ?? '').trim().replace(/^\/+|\/+$/g, '');
  const matchingPathOwners = targetPath == null
    ? []
    : matchingRouteOwners.filter((owner) => normalizePath(owner.path) === normalizePath(targetPath));
  if (matchingPathOwners.length > 1) {
    const error = new Error(`replaceSlugRouteEverywhere: duplicate exact route-owner claims for ${targetPath}`);
    error.code = 'UNRESOLVED_ROUTE_OWNERSHIP';
    throw error;
  }
  if (matchingPathOwners.length === 1) {
    const owner = matchingPathOwners[0];
    const expectedSuffix = `/${from}`;
    if (typeof owner.path !== 'string' || !owner.path.endsWith(expectedSuffix)
      || typeof owner.canton !== 'string' || !owner.canton.trim()) {
      const error = new Error(`replaceSlugRouteEverywhere: exact route-owner proof is malformed for ${targetPath}`);
      error.code = 'UNRESOLVED_ROUTE_OWNERSHIP';
      throw error;
    }
    const renamedPath = `${owner.path.slice(0, -from.length)}${to}`;
    const duplicateOwner = (Array.isArray(job.routeOwners) ? job.routeOwners : [])
      .find((candidate) => candidate !== owner
        && normalizePath(candidate?.path) === normalizePath(renamedPath));
    if (duplicateOwner) {
      if (duplicateOwner.locale !== owner.locale || duplicateOwner.slug !== to
        || duplicateOwner.canton !== owner.canton) {
        const error = new Error(`replaceSlugRouteEverywhere: rename would collide with route owner ${renamedPath}`);
        error.code = 'UNRESOLVED_ROUTE_OWNERSHIP';
        throw error;
      }
      const ownerIndex = job.routeOwners.indexOf(owner);
      if (ownerIndex >= 0) job.routeOwners.splice(ownerIndex, 1);
    } else {
      owner.slug = to;
      owner.path = renamedPath;
    }
    recordSlugMutation({
      jobId: job.id || '<unkeyed>', locale: scopedLocale, slug: from,
      action: 'drop', source, reason,
    });
    return 1;
  }
  if (targetPath == null && matchingRouteOwners.length > 0) {
    const error = new Error(`replaceSlugRouteEverywhere: route-owner rewrite requires an exact path for ${scopedLocale}:${from}`);
    error.code = 'UNRESOLVED_ROUTE_OWNERSHIP';
    throw error;
  }

  let replaced = 0;
  // `toRoute` already held in the flat view is served under EVERY locale. A flat slug
  // that also sits in a per-locale bucket is read as attributed to that bucket only
  // (getPreviousSlugsForLocale), so copying `to` into one locale's list would narrow an
  // alias the record serves everywhere and lose it in the other locales. In that case the
  // old token is simply removed from the scoped list and `to` is left in the flat view.
  const flatAlreadyServesTo = Array.isArray(job.previousSlugs) && job.previousSlugs.includes(to);
  const touchedArrays = new Set();
  const noteCapExceeded = (locale, length) => {
    recordSlugMutation({
      jobId: job.id || '<unkeyed>',
      locale,
      slug: '<none>',
      action: 'cap-exceeded',
      source,
      reason: `cap=${cap}, length=${length}, nothing trimmed`,
    });
  };
  const recordDrop = (locale) => {
    recordSlugMutation({
      jobId: job.id || '<unkeyed>',
      locale,
      slug: from,
      action: 'drop',
      source,
      reason,
    });
  };
  const replace = (value, assign, locale) => {
    if (value !== from) return;
    assign(to);
    replaced += 1;
    recordDrop(locale);
  };

  if (scopedLocale == null || scopedLocale === 'it') {
    replace(job.slug, (value) => { job.slug = value; }, 'it');
  }

  if (job.slugByLocale && typeof job.slugByLocale === 'object' && !Array.isArray(job.slugByLocale)) {
    for (const [locale, value] of Object.entries(job.slugByLocale)) {
      if (scopedLocale != null && locale !== scopedLocale) continue;
      replace(value, (next) => { job.slugByLocale[locale] = next; }, locale);
    }
  }

  if (Array.isArray(job.previousSlugs)) {
    if (scopedLocale == null) {
      for (let index = 0; index < job.previousSlugs.length; index += 1) {
        replace(job.previousSlugs[index], (next) => { job.previousSlugs[index] = next; }, null);
      }
      touchedArrays.add(job.previousSlugs);
    } else {
      // A flat previous slug is served under every locale. When only one
      // locale collides, expand the untouched copies into explicit locale
      // history before removing the shared token; otherwise repairing `it`
      // would silently delete the valid `de/en/fr` routes too.
      const retained = [];
      let flatRouteFound = false;
      for (const value of job.previousSlugs) {
        if (value !== from) {
          retained.push(value);
          continue;
        }
        flatRouteFound = true;
        replaced += 1;
        recordDrop(scopedLocale);
      }
      if (flatRouteFound) {
        if (!job.previousSlugsByLocale || typeof job.previousSlugsByLocale !== 'object' || Array.isArray(job.previousSlugsByLocale)) {
          job.previousSlugsByLocale = {};
        }
        for (const locale of SITE_LOCALES) {
          const list = Array.isArray(job.previousSlugsByLocale[locale])
            ? job.previousSlugsByLocale[locale]
            : (job.previousSlugsByLocale[locale] = []);
          const preserved = locale === scopedLocale ? to : from;
          if (locale === scopedLocale) {
            for (let index = 0; index < list.length; index += 1) {
              if (list[index] === from) {
                if (flatAlreadyServesTo) { list.splice(index, 1); index -= 1; } else list[index] = to;
              }
            }
            dedupeInPlace(list);
          }
          if (!list.includes(preserved) && !(locale === scopedLocale && flatAlreadyServesTo)) list.push(preserved);
          if (list.length > cap) noteCapExceeded(locale, list.length);
        }
      }
      if (retained.length > 0) job.previousSlugs = retained;
      else delete job.previousSlugs;
    }
  }

  if (
    job.previousSlugsByLocale
    && typeof job.previousSlugsByLocale === 'object'
    && !Array.isArray(job.previousSlugsByLocale)
  ) {
    for (const [locale, slugs] of Object.entries(job.previousSlugsByLocale)) {
      if (scopedLocale != null && locale !== scopedLocale) continue;
      if (!Array.isArray(slugs)) continue;
      for (let index = 0; index < slugs.length; index += 1) {
        if (flatAlreadyServesTo && slugs[index] === from) {
          slugs.splice(index, 1);
          index -= 1;
          replaced += 1;
          recordDrop(locale);
          continue;
        }
        replace(slugs[index], (next) => { slugs[index] = next; }, locale);
      }
      touchedArrays.add(slugs);
    }
  }

  // Renaming into a route the record already holds must not leave it twice.
  for (const list of touchedArrays) dedupeInPlace(list);

  return replaced;
}

/**
 * Add routes to a record's per-locale history WITHOUT ever removing one.
 *
 * The non-destructive counterpart of `addPreviousSlugForLocale`/`capSlugArray`, for a
 * caller that must merge routes into a record that is already served and may already
 * be over the cap (an expired Denner record holds 1 029 entries in `it`): trimming it
 * to the cap would turn served expired pages into 404s. Each addition is journaled as
 * `capture`; a list that ends up longer than `cap` is noted as `cap-exceeded`.
 *
 * @param {object} job
 * @param {Record<string, string[]>} routesByLocale
 * @param {{source?: string, reason?: string, cap?: number, keepMasterSlug?: boolean}} [options]
 *   `keepMasterSlug`: when `slugByLocale.it` is set, `job.slug` is not by itself an Italian
 *   route (`localeRouteKeys`), so a master that differs from it may enter the history.
 * @returns {number} routes added
 */
export function addPreviousSlugRoutesKeepAll(job, routesByLocale, {
  source = 'addPreviousSlugRoutesKeepAll',
  reason = 'route merged into the record that already represents this posting',
  cap = DEFAULT_SLUG_ARRAY_CAP,
  keepMasterSlug = false,
} = {}) {
  if (!job || typeof job !== 'object' || !routesByLocale || typeof routesByLocale !== 'object') return 0;
  let added = 0;
  for (const [locale, routes] of Object.entries(routesByLocale)) {
    if (!Array.isArray(routes) || routes.length === 0) continue;
    if (!job.previousSlugsByLocale || typeof job.previousSlugsByLocale !== 'object' || Array.isArray(job.previousSlugsByLocale)) {
      job.previousSlugsByLocale = {};
    }
    const list = Array.isArray(job.previousSlugsByLocale[locale])
      ? job.previousSlugsByLocale[locale]
      : (job.previousSlugsByLocale[locale] = []);
    const current = locale === 'it' && !(keepMasterSlug && job.slugByLocale?.it) ? job.slug : undefined;
    for (const value of routes) {
      const route = String(value ?? '').trim();
      if (!route || list.includes(route) || route === job.slugByLocale?.[locale] || route === current) continue;
      list.push(route);
      added += 1;
      recordSlugMutation({ jobId: job.id || '<unkeyed>', locale, slug: route, action: 'capture', source, reason });
    }
    if (list.length > cap) {
      recordSlugMutation({
        jobId: job.id || '<unkeyed>', locale, slug: '<none>', action: 'cap-exceeded', source,
        reason: `cap=${cap}, length=${list.length}, nothing trimmed`,
      });
    }
  }
  return added;
}

/**
 * Add an unattributed legacy route without trimming the flat history list.
 * Expired archive merges use this when the legacy route union is deeper than
 * the active-job payload cap. The route remains flat so readers keep serving
 * it under every locale prefix, and the existing active/general helper keeps
 * its strict cap contract.
 *
 * @param {object} job
 * @param {string} slug
 * @param {{source?: string, reason?: string}} [options]
 * @returns {boolean} whether a route was added
 */
export function addPreviousSlugToLegacyKeepAll(job, slug, {
  source = 'addPreviousSlugToLegacyKeepAll',
  reason = 'unattributed expired route preserved without trimming',
} = {}) {
  if (!job || typeof job !== 'object' || Array.isArray(job)) {
    throw new TypeError('addPreviousSlugToLegacyKeepAll: job must be an object');
  }
  if (job.previousSlugs != null && !Array.isArray(job.previousSlugs)) {
    throw new TypeError('addPreviousSlugToLegacyKeepAll: job.previousSlugs must be an array');
  }
  const route = String(slug ?? '').trim();
  if (!route) return false;
  if (!Array.isArray(job.previousSlugs)) job.previousSlugs = [];
  if (job.previousSlugs.includes(route)) return false;

  job.previousSlugs.push(route);
  recordSlugMutation({
    jobId: job.id || '<unkeyed>',
    locale: 'legacy',
    slug: route,
    action: 'capture',
    source,
    reason,
  });
  return true;
}

/**
 * Get a defensive copy of the retained events, oldest-first. Bounded by
 * `RETAINED_EVENTS_CAP`: on a run that exceeds it this is the newest slice of
 * the trace, not the whole history — `summarize()` stays exact either way.
 */
export function getEvents() {
  if (!_wrapped) return _events.slice(0, _writeIdx);
  return [..._events.slice(_writeIdx), ..._events.slice(0, _writeIdx)];
}

/**
 * Cap an already-deduplicated slug array, keeping the NEWEST `cap` entries
 * and journaling any overflow as a 'cap-trim' mutation instead of silently
 * dropping it. This is the single shared primitive every previousSlugs cap
 * site must delegate to (issue #3377: every one of the ~6 independent
 * `.slice(0, cap)` call sites across the codebase — including the original
 * `mergePreviousSlugsCapped` below — kept the OLDEST `cap` entries instead
 * of the newest. Once a job's accumulated slug history exceeded `cap`
 * (default 20), every subsequent capture silently discarded the NEWEST
 * slug instead of the oldest: an inverted LRU. Low-churn jobs never notice;
 * high-churn jobs (frequent title/translation regen) cross the threshold
 * and start losing freshly-captured slugs, which is exactly the "4193
 * losses in 24h" spike the issue reported — many jobs crossing the
 * 20-entry mark around the same time due to ongoing churn). Single shared
 * implementation so the direction can't drift back out of sync per-site.
 */
export function capSlugArray(union, cap, { jobId, locale = null, source } = {}) {
  const list = Array.isArray(union) ? union : [];
  const capped = list.length > cap ? list.slice(-cap) : list;
  if (list.length > capped.length) {
    recordSlugMutation({
      jobId, locale, slug: '<oldest>', action: 'cap-trim',
      source, reason: `cap=${cap}, trimmed=${list.length - capped.length}`,
    });
  }
  return capped;
}

/**
 * Union two previousSlugs arrays and cap the result, journaling any overflow
 * as a 'cap-trim' mutation instead of silently dropping it (issue class
 * #3284/#3313/#3314: bare `.slice(0, cap)` calls scattered across
 * company-specific crawler scripts each independently re-implemented this
 * union+trim with no journal, so history losses beyond the cap went
 * unrecorded per-script). Single shared implementation so the pattern can't
 * drift back into copy-pasted per-file trims.
 */
export function mergePreviousSlugsCapped(oldSlugs, newSlugs, { jobId, source, cap = 20 } = {}) {
  const union = [...new Set([...(Array.isArray(oldSlugs) ? oldSlugs : []), ...(Array.isArray(newSlugs) ? newSlugs : [])])];
  return capSlugArray(union, cap, { jobId, source });
}

/**
 * Restore the active slug identity of jobs already present in a crawler slice.
 *
 * This lives HERE, in the journal, and nowhere else (issue #6908). It is the
 * one operation that writes `slug` / `slugByLocale` / `previousSlugs` /
 * `previousSlugsByLocale` *backwards* — from the previous on-disk version onto
 * the freshly parsed one — so it is the exact shape of write the #5157
 * encapsulation invariant exists to contain. As a copy inside
 * `scripts/lib/crawler-template.mjs` it was six unjournaled direct writes
 * pinned in `tests/slug-write-encapsulation.test.ts`; as a journal primitive
 * every restore is recorded with `action: 'restore'` and the ratchet no longer
 * has to carry the debt. `crawler-template.mjs` re-exports this symbol, so all
 * callers reach the same implementation and a second copy cannot appear
 * without the ratchet noticing.
 *
 * Semantics (unchanged from the crawler-template original): this is
 * intentionally opt-in. Most crawlers should let a material title/location
 * correction mint a new slug and retain the old one as a redirect. A crawler
 * uses this stricter policy when the corrected field is display metadata and
 * changing an already-published URL would be needless.
 *
 * Matching is by the stable job ID that `mergePreserveLocaleData` has already
 * carried forward, and is fail-closed on duplicate IDs. Fresh jobs are
 * untouched. Existing history is restored verbatim so an intermediate
 * hardening pass cannot turn a transient derived slug into a permanent
 * redirect. The one deliberate exception is a fresh, different
 * `slugDisambiguator`: that field is the parser's explicit request to migrate
 * a collision-prone live route, so the new route stays active and the old one
 * remains in the merged history as a redirect.
 *
 * @param {object[]} existingJobs
 * @param {object[]} currentJobs
 * @param {{ source?: string }} [options] journal attribution for the mutations
 * @returns {{ jobs: object[], restored: number }}
 */
export function restoreExistingSlugIdentity(existingJobs = [], currentJobs = [], { source = 'restoreExistingSlugIdentity' } = {}) {
  const counts = new Map();
  for (const job of existingJobs) {
    const id = String(job?.id || '').trim();
    if (id) counts.set(id, (counts.get(id) || 0) + 1);
  }
  const existingById = new Map();
  for (const job of existingJobs) {
    const id = String(job?.id || '').trim();
    if (id && counts.get(id) === 1) existingById.set(id, job);
  }

  let restored = 0;
  const jobs = currentJobs.map((job) => {
    const id = String(job?.id || '').trim();
    const old = id ? existingById.get(id) : null;
    if (!old) return job;

    const next = { ...job };
    const oldSlug = String(old.slug || '').trim();
    const oldDisambiguator = String(old.slugDisambiguator || '').trim();
    const nextDisambiguator = String(next.slugDisambiguator || '').trim();
    const disambiguatorMigration = Boolean(
      nextDisambiguator && nextDisambiguator !== oldDisambiguator,
    );

    if (!disambiguatorMigration && oldSlug && oldSlug !== String(next.slug || '').trim()) {
      next.slug = oldSlug;
      restored++;
      recordSlugMutation({
        jobId: id, locale: null, slug: oldSlug, action: 'restore', source,
        reason: `active slug reverted to the published value (was ${String(job.slug || '') || '<empty>'})`,
      });
    }
    if (!disambiguatorMigration && old.slugByLocale && typeof old.slugByLocale === 'object') {
      const currentByLocale = next.slugByLocale && typeof next.slugByLocale === 'object'
        ? next.slugByLocale
        : {};
      const restoredByLocale = { ...old.slugByLocale };
      for (const [locale, slug] of Object.entries(currentByLocale)) {
        if (!(locale in restoredByLocale)) restoredByLocale[locale] = slug;
      }
      // Counter and journal must come from ONE comparison. `JSON.stringify(a)
      // !== JSON.stringify(b)` is key-order sensitive, so a map rebuilt as
      // `{ ...old }` + the current-only keys could serialise differently while
      // holding the identical pairs: `restored` incremented and the per-locale
      // loop below, which compares field by field, recorded nothing — the two
      // telling contradictory stories about the same restore (follow-up #7492).
      const changedLocales = diffLocaleKeys(restoredByLocale, currentByLocale);
      if (changedLocales.length > 0) {
        restored++;
        for (const locale of changedLocales) {
          recordSlugMutation({
            jobId: id, locale, slug: restoredByLocale[locale], action: 'restore', source,
            reason: `per-locale slug reverted to the published value (was ${String(currentByLocale[locale] || '') || '<absent>'})`,
          });
        }
      }
      next.slugByLocale = restoredByLocale;
    }

    if (disambiguatorMigration) {
      // `mergePreserveLocaleData` normally records the old route before this
      // optional restore step. Keep that capture, merge any legacy history
      // from disk, and add the old active locale routes defensively so the
      // migration remains redirect-safe even if an intermediate hardener
      // omitted one of them.
      const previous = new Set([
        ...(Array.isArray(old.previousSlugs) ? old.previousSlugs : []),
        ...(Array.isArray(next.previousSlugs) ? next.previousSlugs : []),
      ].filter(Boolean));
      if (oldSlug && oldSlug !== String(next.slug || '').trim()) previous.add(oldSlug);
      if (previous.size > 0) next.previousSlugs = [...previous];
      else delete next.previousSlugs;

      const previousByLocale = {};
      const addLocaleHistory = (locale, slugs) => {
        if (!Array.isArray(slugs)) return;
        const bucket = previousByLocale[locale] || (previousByLocale[locale] = []);
        for (const slug of slugs) {
          if (slug && !bucket.includes(slug)) bucket.push(slug);
        }
      };
      if (old.previousSlugsByLocale && typeof old.previousSlugsByLocale === 'object') {
        for (const [locale, slugs] of Object.entries(old.previousSlugsByLocale)) {
          addLocaleHistory(locale, slugs);
        }
      }
      if (next.previousSlugsByLocale && typeof next.previousSlugsByLocale === 'object') {
        for (const [locale, slugs] of Object.entries(next.previousSlugsByLocale)) {
          addLocaleHistory(locale, slugs);
        }
      }
      if (old.slugByLocale && typeof old.slugByLocale === 'object') {
        for (const [locale, slug] of Object.entries(old.slugByLocale)) {
          if (slug && slug !== next.slugByLocale?.[locale]) addLocaleHistory(locale, [slug]);
        }
      }
      if (Object.keys(previousByLocale).length > 0) next.previousSlugsByLocale = previousByLocale;
      else delete next.previousSlugsByLocale;
    } else {
      if (Array.isArray(old.previousSlugs)) next.previousSlugs = [...old.previousSlugs];
      else delete next.previousSlugs;
      if (old.previousSlugsByLocale && typeof old.previousSlugsByLocale === 'object') {
        next.previousSlugsByLocale = Object.fromEntries(
          Object.entries(old.previousSlugsByLocale).map(([locale, slugs]) => [
            locale,
            Array.isArray(slugs) ? [...slugs] : slugs,
          ]),
        );
      } else {
        delete next.previousSlugsByLocale;
      }
    }
    return next;
  });

  return { jobs, restored };
}

/** Reset the journal. Tests only. */
export function clear() {
  _events.length = 0;
  _writeIdx = 0;
  _wrapped = false;
  for (const key of Object.keys(_byAction)) _byAction[key] = 0;
  _bySource.clear();
  _jobs.clear();
  _total = 0;
}

/**
 * Read the aggregate counts per action, per source, per job.
 *
 * Folded in at record time rather than recomputed from the retained events:
 * the retained tail is capped (`RETAINED_EVENTS_CAP`), so recounting it would
 * make the commit-message numbers silently under-report the moment a run
 * crossed the cap — the counters must describe the RUN, not the buffer.
 */
export function summarize() {
  return {
    total: _total,
    captured: _byAction.capture,
    dropped: _byAction.drop,
    restored: _byAction.restore,
    capTrimmed: _byAction['cap-trim'],
    capExceeded: _byAction['cap-exceeded'],
    synced: _byAction.sync,
    sources: [..._bySource.entries()].sort((a, b) => b[1] - a[1]),
    jobsAffected: _jobs.size,
    net: _byAction.capture + _byAction.restore - _byAction.drop - _byAction['cap-trim'],
    retained: _wrapped ? RETAINED_EVENTS_CAP : _writeIdx,
    truncated: Math.max(0, _total - (_wrapped ? RETAINED_EVENTS_CAP : _writeIdx)),
  };
}

/**
 * Render the summary as commit-message body lines.
 * Returns '' when nothing happened (caller may skip the section entirely).
 */
export function formatSummary() {
  const s = summarize();
  if (s.total === 0) return '';
  const lines = [];
  lines.push('📜 previousSlugs delta:');
  const action = (k, n) => n > 0 ? `${k}: ${n}` : null;
  const head = [
    action('capture', s.captured),
    action('drop', s.dropped),
    action('restore', s.restored),
    action('cap-trim', s.capTrimmed),
    action('cap-exceeded', s.capExceeded),
  ].filter(Boolean).join(', ');
  lines.push(`  ${head || 'no net change'}`);
  // Top-3 sources by event count (full attribution map would bloat the commit).
  if (s.sources.length > 0) {
    const top = s.sources.slice(0, 4).map(([src, n]) => `${src}:${n}`).join(', ');
    lines.push(`  sources: ${top}${s.sources.length > 4 ? ` (+${s.sources.length - 4} more)` : ''}`);
  }
  lines.push(`  net: ${s.net >= 0 ? '+' : ''}${s.net} across ${s.jobsAffected} jobs`);
  return lines.join('\n');
}

/**
 * Default summary file location. Stable per process so the commit script
 * can find it without env coupling.
 */
export function defaultSummaryPath() {
  return process.env.SLUG_HISTORY_SUMMARY_FILE
    || `/tmp/slug-history-summary-${process.pid}.txt`;
}

/**
 * Register a process-exit hook that writes the summary to the temp file.
 * Idempotent. Skips writing if zero events were recorded.
 */
export function writeSummaryOnExit(path = defaultSummaryPath()) {
  if (_exitHookRegistered) return;
  _exitHookRegistered = true;
  process.on('exit', () => {
    const body = formatSummary();
    if (!body) return;
    try {
      fs.writeFileSync(path, body + '\n', 'utf8');
    } catch {
      /* best-effort; never fail the crawler on telemetry write */
    }
  });
}

// Auto-register the exit hook on first import so every crawler picks this up
// without per-script changes. Safe: writes only when there are events.
writeSummaryOnExit();
