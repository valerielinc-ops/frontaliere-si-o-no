import { truncateSlugAtWordBoundary } from './slug-truncate.mjs';
import { JSDOM } from 'jsdom';
import { inferAnyCanton } from './target-swiss-locations.mjs';
import { getCantonDisplayName } from './crawler-location-config.mjs';
import { splitSwissLocalitySentences } from './swiss-locality-sentence-split.mjs';
import { isLocationExplicitlyForeign } from './dedicated-crawler-common.mjs';
import { hasExplicitEmptyJobListing } from './job-listing-evidence.mjs';

function compact(text = '') {
  return String(text || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

const ALTEN_LOCALE_PATH_RE = /^(?:it|en|de|fr)(?:-[a-z]{2})?$/i;

function altenRouteSegments(pathname = '') {
  const rawSegments = String(pathname || '').split('/');
  const start = rawSegments[0] === '' ? 1 : 0;
  const end = rawSegments.at(-1) === '' ? -1 : rawSegments.length;
  const segments = rawSegments.slice(start, end);
  return segments.some((segment) => segment === '') ? null : segments;
}

function altenJobRoute(pathname, isApply) {
  const segments = altenRouteSegments(pathname);
  if (!segments) return null;
  if (isApply && segments.pop()?.toLowerCase() !== 'apply') return null;
  if (segments.length < 2 || segments.at(-2)?.toLowerCase() !== 'jobs') return null;
  const slug = segments.at(-1);
  return slug ? { prefix: segments.slice(0, -2), slug } : null;
}

function sameAltenRoutePrefix(first, second) {
  if (first.length === second.length && first.every((segment, index) => segment === second[index])) return true;
  const withoutLeadingLocale = (prefix) => ALTEN_LOCALE_PATH_RE.test(prefix[0] || '')
    ? prefix.slice(1)
    : prefix;
  const firstBase = withoutLeadingLocale(first);
  const secondBase = withoutLeadingLocale(second);
  return Boolean(firstBase && secondBase)
    && firstBase.length === secondBase.length
    && firstBase.every((segment, index) => segment === secondBase[index]);
}

/**
 * ALTEN has emitted both `/apply` and `/apply/`, sometimes with a locale
 * query. Select only an apply route for this detail page: a generic first
 * `Apply` link or another job's route must not become the posting's target.
 */
function altenApplyHref(document, pageUrl) {
  let detail;
  try {
    detail = new URL(String(pageUrl || ''));
  } catch {
    return '';
  }
  const detailRoute = altenJobRoute(detail.pathname, false);
  if (!detailRoute) return '';

  const matches = new Map();
  for (const anchor of Array.from(document.querySelectorAll('a[href]'))) {
    const rawHref = String(anchor.getAttribute('href') || '').trim();
    if (!rawHref) continue;
    let target;
    try {
      target = new URL(rawHref, detail);
    } catch {
      continue;
    }
    if (target.origin !== detail.origin) continue;
    const targetRoute = altenJobRoute(target.pathname, true);
    if (!targetRoute
      || targetRoute.slug !== detailRoute.slug
      || !sameAltenRoutePrefix(targetRoute.prefix, detailRoute.prefix)) continue;
    matches.set(target.href, target.href);
  }
  return matches.size === 1 ? matches.keys().next().value : '';
}

function slugify(value = '') {
  return truncateSlugAtWordBoundary(String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-'), 180);
}

const ALTEN_TITLE_TRANSLATIONS = {
  'full stack .net developer': {
    it: 'Sviluppatore Full Stack .NET',
    de: 'Full-Stack-.NET-Entwickler',
    fr: 'Developpeur Full Stack .NET',
  },
  'cloud engineer – google cloud platform': {
    it: 'Ingegnere Cloud - Google Cloud Platform',
    de: 'Cloud-Ingenieur - Google Cloud Platform',
    fr: 'Ingenieur Cloud - Google Cloud Platform',
  },
  'cloud engineer - google cloud platform': {
    it: 'Ingegnere Cloud - Google Cloud Platform',
    de: 'Cloud-Ingenieur - Google Cloud Platform',
    fr: 'Ingenieur Cloud - Google Cloud Platform',
  },
  'senior java developer (full-stack)': {
    it: 'Sviluppatore Java Senior (Full Stack)',
    de: 'Senior Java Entwickler (Full-Stack)',
    fr: 'Developpeur Java Senior (Full Stack)',
  },
};

// ALTEN Switzerland is a national engineering consultancy — collect jobs
// across all 26 cantons. A listing is kept iff its location string resolves
// to a Swiss canton (CH-wide via inferAnyCanton). Foreign or canton-less
// rows (e.g. a bare "Switzerland" with no city/region) stay unresolved and
// are dropped — we never default an unresolved job to a canton.
export function isAltenSwissLocation(location = '') {
  const value = compact(location);
  return !isLocationExplicitlyForeign(value) && Boolean(inferAnyCanton(value));
}

export function inferAltenCategory(title = '', description = '') {
  const haystack = `${compact(title)} ${compact(description)}`.toLowerCase();
  if (/(developer|engineer|cloud|java|\.net|software|devops|full stack|full-stack)/i.test(haystack)) return 'engineering';
  if (/(business analyst|program manager|project manager|test manager|test engineer|crm)/i.test(haystack)) return 'it';
  return 'other';
}

export function parseAltenListingHtml(html = '') {
  const dom = new JSDOM(html);
  const document = dom.window.document;
  const cards = Array.from(document.querySelectorAll('.wp-block-webfactory-card .card-inner.offer-item'));
  const listingContainer = document.querySelector('.wp-block-webfactory-card');
  const rawRows = cards
    .map((card) => {
      const anchor = card.querySelector('a.card-title[href*="/jobs/"]');
      const title = compact(anchor?.textContent || '');
      const href = anchor?.getAttribute('href') || '';
      const location = compact(card.querySelector('.card-location .location-list')?.textContent || '');
      const postedDate = compact(card.querySelector('.card-date .mx-2')?.textContent || '');
      return { title, href, location, postedDate };
    });
  const rows = rawRows.filter((item) => item.title && item.href);
  Object.defineProperties(rows, {
    altenListingMarkupSeen: { value: Boolean(listingContainer), enumerable: false },
    altenListingRecordCount: { value: rawRows.length, enumerable: false },
    altenListingSkippedMalformedRows: { value: rawRows.length - rows.length, enumerable: false },
    altenListingEmptyStateObserved: {
      value: hasExplicitEmptyJobListing(listingContainer, {
        scopedToListing: Boolean(listingContainer),
      }),
      enumerable: false,
    },
  });
  return rows;
}

function altenListingSnapshotSignature(sourceRows) {
  return JSON.stringify({
    rows: sourceRows.map(({ title, href, location, postedDate }) => ({
      title,
      href,
      location,
      postedDate,
    })),
    markupSeen: sourceRows.altenListingMarkupSeen === true,
    recordCount: sourceRows.altenListingRecordCount || 0,
    skippedMalformedRows: sourceRows.altenListingSkippedMalformedRows || 0,
    emptyStateObserved: sourceRows.altenListingEmptyStateObserved === true,
  });
}

/**
 * Capture the source evidence used to decide whether an ALTEN listing page is
 * ready. A single parsed card is only an intermediate DOM state; callers must
 * compare this snapshot with the preceding poll before accepting it.
 */
export function getAltenListingSnapshot({ html = '', title = '', content = '' } = {}) {
  const sourceRows = parseAltenListingHtml(html);
  return {
    html,
    title,
    content,
    sourceRows,
    sourceSignature: altenListingSnapshotSignature(sourceRows),
    hasSourceEvidence: sourceRows.length > 0 || sourceRows.altenListingEmptyStateObserved === true,
  };
}

/**
 * Decide whether the browser has reached a stable ALTEN listing page. The page
 * title and localized copy are presentation details, not source identity. A
 * source snapshot is accepted only after the same evidence was observed by
 * two consecutive polls, preventing a still-hydrating first card (or empty
 * marker) from being treated as a terminal listing.
 */
export function isAltenListingPageReady({
  html = '',
  title = '',
  content = '',
  snapshot = null,
  previousSnapshot = null,
} = {}) {
  const currentSnapshot = snapshot || getAltenListingSnapshot({ html, title, content });
  return currentSnapshot.hasSourceEvidence === true
    && previousSnapshot?.sourceSignature === currentSnapshot.sourceSignature;
}

/**
 * Text of a `<strong>Label:</strong> value` field, taken from the label's own
 * parent element so that neighbouring fields never leak into the value.
 */
function readLabelledField(document, labelRe) {
  for (const strong of Array.from(document.querySelectorAll('strong, b'))) {
    const label = compact(strong.textContent || '').replace(/\s*:\s*$/, '');
    if (!labelRe.test(label)) continue;
    const parent = strong.parentElement;
    if (!parent) continue;
    const value = compact((parent.textContent || '').replace(strong.textContent || '', ''))
      .replace(/^\s*:\s*/, '');
    if (value && value.length <= 120) return value;
  }
  return '';
}

export function parseAltenDetailHtml(html = '', pageUrl = '') {
  const dom = new JSDOM(html);
  const document = dom.window.document;
  const root = document.querySelector('.wp-block-jobboard-offer') || document.querySelector('.entry-content') || document.body;
  const title = compact(document.querySelector('h1')?.textContent || document.querySelector('h2.wp-block-post-title')?.textContent || '');
  const applyUrl = altenApplyHref(document, pageUrl);
  // Strip the leading "Location" label and ANY trailing prose:
  //   1. `[class*="location"]` selector (loose) sometimes matches the
  //      requirements <p> when ALTEN inlines "Location: Zürich, Switzerland."
  //      mid-paragraph (no newline before the next sentence). Without a
  //      sentence-boundary cut, the previous parser took the entire trailing
  //      paragraph as the city ("Ticino, Switzerland.Availability to work
  //      on-site is required. What we offer you…", 450 char). That broken
  //      field then leaked into addressLocality, the SEO slug, and the
  //      <title> downstream — caught 2026-04-28 on the
  //      java-software-ingegnere-alten-switzerland-… page.
  //   2. The label can be `Location:Ticino` (no space) → strip the optional
  //      colon explicitly so we don't keep a leading `:` in the value.
  //   3. Cut at the first sentence boundary (`;`, newline, sentence-ending
  //      `.`) so a compact city string survives even when the surrounding
  //      markup runs prose into the same node — but preserve "St."/"Ste."
  //      abbreviation periods in Swiss city names (St. Moritz, St. Gallen,
  //      Ste. Croix), which a blanket "." split truncated to "St"/"Ste".
  // Markup 2026-12: the offer meta block holds `<div><strong>Location:</strong>
  // Geneva</div><div><strong>Contract:</strong> …</div>` followed by the
  // description. `textContent` of the whole block glues the siblings together
  // ("GenevaContract: Permanent contract…"), so the labelled field is read from
  // its OWN element first; the legacy whole-node cut below stays as fallback.
  const labelledLocation = readLabelledField(document, /^Location$/i);
  const rawLocationNode = labelledLocation && isAltenSwissLocation(labelledLocation)
    ? `Location: ${labelledLocation}`
    : compact(
    Array.from(document.querySelectorAll('.block--inner, .wp-block-jobboard-offer-sidebar, .card-location, [class*="location"]'))
      .map((el) => compact(el.textContent || ''))
      .find((text) => /Location/i.test(text) && isAltenSwissLocation(text)) || ''
  );
  const location = splitSwissLocalitySentences(
    rawLocationNode.replace(/^.*?Location\s*[:.]?\s*/i, ''),
  )[0]
    // Shared cut with sanitizeJobLocationField in scripts/assemble-jobs-dataset.mjs:
    // preserves "St."/"Ste." locality abbreviations. See swiss-locality-sentence-split.mjs.
    .trim();
  const postedDate =
    compact(
      Array.from(document.querySelectorAll('.block--inner, .card-date, [class*="date"]'))
        .map((el) => compact(el.textContent || ''))
        .find((text) => /\b\d{2}\/\d{2}\/\d{4}\b/.test(text)) || ''
    ).match(/\b\d{2}\/\d{2}\/\d{4}\b/)?.[0] || '';

  const sections = Array.from(root.querySelectorAll('.wp-block-jobboard-offer-meta .block--inner'))
    .map((block) => ({
      titleAttr: compact(block.getAttribute('title') || ''),
      body: compact(block.textContent || ''),
    }))
    .filter((section) => section.body);

  const descriptionParts = [];
  for (const section of sections) {
    const heading = section.titleAttr
      ? section.titleAttr.charAt(0).toUpperCase() + section.titleAttr.slice(1)
      : '';
    if (heading && !new RegExp(`^${heading}\\b`, 'i').test(section.body)) {
      descriptionParts.push(`## ${heading}\n${section.body}`);
    } else {
      descriptionParts.push(section.body);
    }
  }

  const description = descriptionParts.join('\n\n').trim();
  const overrides = ALTEN_TITLE_TRANSLATIONS[compact(title).toLowerCase()] || {};
  const titleByLocale = {
    it: overrides.it || title,
    en: title,
    de: overrides.de || title,
    fr: overrides.fr || title,
  };
  const descriptionByLocale = description ? { en: description } : {};
  // CH-wide fallback label for the slug when no city string was extracted:
  // use the resolved canton's display name (any of the 26 cantons), never a
  // hard-coded TI/GR default. If the canton cannot be resolved, fall back to
  // the neutral "Switzerland" rather than guessing a canton.
  const fallbackCanton = inferAnyCanton(location);
  const regionFallback = fallbackCanton
    ? getCantonDisplayName(fallbackCanton, 'en') || 'Switzerland'
    : 'Switzerland';
  const slugByLocale = {
    it: slugify(`${titleByLocale.it} Alten Switzerland ${location || regionFallback}`),
    en: slugify(`${titleByLocale.en} Alten Switzerland ${location || regionFallback}`),
    de: slugify(`${titleByLocale.de} Alten Switzerland ${location || regionFallback}`),
    fr: slugify(`${titleByLocale.fr} Alten Switzerland ${location || regionFallback}`),
  };

  return {
    title,
    slug: slugByLocale.it,
    pageUrl,
    applyUrl,
    location: location || regionFallback,
    postedDate,
    description,
    titleByLocale,
    descriptionByLocale,
    slugByLocale,
  };
}
