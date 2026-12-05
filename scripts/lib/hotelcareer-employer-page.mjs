/**
 * Hotelcareer employer page (`/jobs/<employer>-<id>` or its French
 * `/emploi/<employer>-<id>` equivalent): the source-proven zero of crawlers
 * that read their employer from it (vereinaklosters, blatters-hotel, Grace).
 *
 * The employer page lists every open vacancy as a link below its own path
 * (`/jobs/<employer>-<id>/<vacancy>-<id>`). When the employer has none,
 * Hotelcareer serves the same page — canonical URL, contact block, footer —
 * with an explicit sentence in the jobs box instead of the result list:
 *
 *   <div id="companyProfileJobsSmall" …> … Jobs …
 *     <div class="companyProfileContent">
 *       Dieses Unternehmen sucht aktuell nicht nach Verstärkung. …
 *
 * The French profile locale uses an explicit no-open-offer sentence in the
 * same box. The sentence is only evidence when the requested canonical
 * employer path matches and the box contains neither a result list nor any
 * vacancy link below that path.
 *
 * (hotel-vereina-52746, verified live on 2026-10-01; Blatter's page serves a
 * `<ul class="resultlist">` with its one vacancy in the same box.) That page is
 * the employer's own statement: vereinaklosters.ch/jobs links it as "offene
 * Stellen". Without reading it the crawler can only report "the parser found
 * nothing", which the health monitor cannot tell from a dead selector.
 *
 * The proof is positive and fail-closed (authoritative-empty-snapshot.mjs
 * contract): the page must be the employer's canonical page, carry the
 * explicit sentence inside the jobs box, have no result list there and no
 * vacancy link below the employer path anywhere. A challenge page, another
 * employer, a page with any vacancy link or an unknown wording is NOT a zero.
 */
import { readAttr, scanMarkupStartTags, scanMarkupStartTagGroups, scanMarkupTags } from './html-attr.mjs';
import { looksLikeAntiBotChallenge } from './jina-proxy.mjs';
import { stripScriptsAndStyles } from './strip-scripts-styles.mjs';

/** Empty-state wording of the jobs box on Hotelcareer's German and French locales. */
export const HOTELCAREER_NO_VACANCY_SENTENCES = Object.freeze([
  'Dieses Unternehmen sucht aktuell nicht nach Verstärkung',
  'Nous n\'avons aucune offre d\'emploi qui corresponde à vos critères pour le moment',
]);

const JOBS_BOX_ID = 'companyProfileJobsSmall';

/** @param {string} value */
function normalizeText(value = '') {
  return String(value || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&apos;|&#0*39;|&#x0*27;/gi, "'")
    .replace(/&rsquo;|&#0*8217;|&#x0*2019;/gi, "'")
    .replace(/&agrave;|&#0*224;|&#x0*e0;/gi, 'à')
    .replace(/&egrave;|&#0*232;|&#x0*e8;/gi, 'è')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/&auml;/g, 'ä')
    .replace(/&ouml;/g, 'ö')
    .replace(/&uuml;/g, 'ü')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** @param {string} pathname */
function normalizePath(pathname = '') {
  let path = String(pathname || '').trim();
  try { path = decodeURIComponent(path); } catch { /* keep raw */ }
  return path.replace(/\/+$/, '').toLowerCase();
}

/**
 * @param {string} rawUrl
 * @returns {URL|null} a hotelcareer.ch URL, or null
 */
function hotelcareerUrl(rawUrl = '') {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.toLowerCase();
    return host === 'hotelcareer.ch' || host.endsWith('.hotelcareer.ch') ? url : null;
  } catch {
    return null;
  }
}

/**
 * The page's own canonical URL (`<link rel="canonical">`, else `og:url`).
 *
 * @param {string} html
 * @returns {string}
 */
function canonicalUrl(html) {
  const { link: linkTags, meta: metaTags } = scanMarkupStartTagGroups(html, ['link', 'meta']);
  const canonicalValues = linkTags
    .filter(({ raw }) => readAttr(raw, 'rel').toLowerCase().split(/\s+/).includes('canonical'))
    .map(({ raw }) => readAttr(raw, 'href').trim())
    .filter(Boolean);
  const uniqueCanonicalValues = [...new Set(canonicalValues)];
  if (uniqueCanonicalValues.length > 1) return '';
  if (uniqueCanonicalValues.length === 1) return uniqueCanonicalValues[0];

  const ogUrlValues = metaTags
    .filter(({ raw }) => {
      const property = readAttr(raw, 'property').toLowerCase();
      const name = readAttr(raw, 'name').toLowerCase();
      return property === 'og:url' || name === 'og:url';
    })
    .map(({ raw }) => readAttr(raw, 'content').trim())
    .filter(Boolean);
  const uniqueOgUrlValues = [...new Set(ogUrlValues)];
  return uniqueOgUrlValues.length === 1 ? uniqueOgUrlValues[0] : '';
}

/**
 * True when any anchor on the page points below the employer path, i.e. to one
 * of its vacancies (relative or absolute, any Hotelcareer host).
 *
 * @param {string} html
 * @param {string} employerPath normalised employer path
 * @param {string} baseUrl
 */
function hasVacancyLink(html, employerPath, baseUrl) {
  const alternatePath = employerPath.replace(/^\/(jobs|emploi)\//, (_, localePath) =>
    localePath === 'jobs' ? '/emploi/' : '/jobs/');
  return scanMarkupStartTags(html, 'a').some(({ raw }) => {
    const href = readAttr(raw, 'href');
    if (!href) return false;
    let url;
    try { url = new URL(href.replace(/&amp;/g, '&'), baseUrl); } catch { return false; }
    // Grace's original board links details on hotelcareer.com. This domain
    // can disprove a zero, but cannot supply the canonical proof itself.
    if (!hotelcareerUrl(url.href) && !['hotelcareer.com', 'www.hotelcareer.com'].includes(url.hostname)) return false;
    const pathname = normalizePath(url.pathname);
    return pathname.startsWith(`${employerPath}/`) || pathname.startsWith(`${alternatePath}/`);
  });
}

/**
 * Evidence that a Hotelcareer employer page states it has no open vacancy, or
 * null when the page does not prove it.
 *
 * @param {string} html page body (direct, clean-IP or browser rendered)
 * @param {string} employerPath e.g. `/jobs/hotel-vereina-52746`
 * @returns {string|null} human-readable evidence for markAuthoritativeEmptySnapshot
 */
export function hotelcareerEmptyEmployerPageEvidence(html = '', employerPath = '') {
  const source = String(html || '');
  const expectedPath = normalizePath(employerPath);
  if (!source || !expectedPath || looksLikeAntiBotChallenge(source)) return null;

  const canonical = hotelcareerUrl(canonicalUrl(source));
  if (!canonical || normalizePath(canonical.pathname) !== expectedPath) return null;

  const jobsBoxTags = scanMarkupTags(source, 'div');
  const jobsBoxes = jobsBoxTags
    .filter(({ raw, closing }) => !closing && readAttr(raw, 'id') === JOBS_BOX_ID);
  if (jobsBoxes.length !== 1 || jobsBoxes[0].selfClosing) return null;
  const jobsBoxStart = jobsBoxes[0];
  let depth = 0;
  let jobsBoxEnd = -1;
  for (const tag of jobsBoxTags) {
    if (tag.index < jobsBoxStart.index) continue;
    if (tag.closing) {
      depth -= 1;
      if (depth < 0) return null;
      if (depth === 0) {
        jobsBoxEnd = tag.end;
        break;
      }
    } else if (!tag.selfClosing) {
      depth += 1;
    }
  }
  if (jobsBoxEnd < 0) return null;
  const box = source.slice(jobsBoxStart.index, jobsBoxEnd);
  // A result list in the box is a vacancy list, whatever else the box says.
  if (/class\s*=\s*["'][^"']*\bresultlist\b/i.test(box)) return null;
  const visibleBox = stripScriptsAndStyles(box.replace(/<!--[\s\S]*?-->/g, ''));
  const boxText = normalizeText(visibleBox.replace(/<[^>]+>/g, ' '));
  const sentence = HOTELCAREER_NO_VACANCY_SENTENCES
    .find((candidate) => boxText.includes(normalizeText(candidate)));
  if (!sentence) return null;

  if (hasVacancyLink(source, expectedPath, canonical.href)) return null;

  return `Hotelcareer employer page ${canonical.origin}${canonical.pathname}: `
    + `"${sentence}", no vacancy link below ${expectedPath}/`;
}
