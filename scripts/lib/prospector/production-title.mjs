import { isSpontaneousApplicationTitle } from '../spontaneous-application.mjs';
import { readAttr, scanMarkupStartTags } from '../html-attr.mjs';
import { decodeEntities } from './entities.mjs';

const GENERIC_VACANCY_TITLES = new Set([
  'header', 'home', 'menu', 'navigation', 'search', 'job search', 'jobs search',
  'job', 'jobs', 'career', 'careers', 'vacancy', 'vacancies', 'details', 'open jobs',
  'open positions', 'positionen', 'offene stellen', 'stellenangebot',
  'stellenangebote', 'stellen', 'annunci', 'offerte', 'posizioni aperte',
  'offres', 'offres d emploi', 'offre d emploi', 'emplois', 'recherche',
  'mehr info', 'mehr erfahren', 'weitere informationen', 'weiterlesen', 'read more',
  'more info', 'more information',
  'learn more', 'apply now', 'jetzt bewerben', 'zum job', 'zur stelle',
  'en savoir plus', 'scopri di piu',
]);

/**
 * Read title evidence directly from the raw detail-page markup. These signals
 * remain independent of the crawler's structured-detail extractor and its
 * final output title.
 *
 * @param {string} html
 * @param {{ detailTitleLeadIn?: string }} [options]
 * @returns {{ rawH1Title: string, rawOpenGraphTitle: string, rawDocumentTitle: string, rawLeadInTitle: string }}
 */
export function rawDetailTitleEvidence(html = '', options = {}) {
  const source = String(html);
  const h1 = /<h1\b[^>]*>([\s\S]{0,1000}?)<\/h1>/i.exec(source)?.[1] || '';
  let openGraphTitle = '';
  for (const { raw: tag } of scanMarkupStartTags(source, 'meta')) {
    const property = readAttr(tag, 'property').toLowerCase();
    const name = readAttr(tag, 'name').toLowerCase();
    if (property !== 'og:title' && name !== 'og:title') continue;
    const content = readAttr(tag, 'content');
    if (content) {
      openGraphTitle = content;
      break;
    }
  }
  const documentTitle = /<title\b[^>]*>([\s\S]{0,1000}?)<\/title>/i.exec(source)?.[1] || '';
  const clean = (value) => String(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    rawH1Title: clean(h1),
    rawOpenGraphTitle: clean(openGraphTitle),
    rawDocumentTitle: clean(documentTitle),
    rawLeadInTitle: titleAfterConfiguredLeadIn(source, options.detailTitleLeadIn),
  };
}

function normalizedTitle(value) {
  return String(value || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Accessibility skip links, the first heading many CMS templates render. The
 * SBB template made `company` (elvetino) read "Navigieren auf sbb.ch" as the
 * title of five corporate pages, and the validation graded it as matching.
 */
const SKIP_LINK_TITLE_RX = /^(?:navigieren auf|skip to|skip navigation|zum (?:haupt)?inhalt|direkt zum inhalt|aller au contenu|passer au contenu|vai al contenuto|salta al contenuto)\b/;

/**
 * A title that names no opening: page chrome ("Header", "Jobs") or a standing
 * spontaneous-application container, or a skip link. Measured 2026-10-24 in production:
 * `my` published "Spontanbewerbung / 5%" and `fisba` "Spontaneous /
 * unsolicited application" as vacancies, with JobPosting markup.
 *
 * @param {unknown} value
 */
export function isGenericVacancyTitle(value, options) {
  const title = normalizedTitle(value);
  return GENERIC_VACANCY_TITLES.has(title)
    || SKIP_LINK_TITLE_RX.test(title)
    || isSpontaneousApplicationTitle(value, options);
}

/**
 * A document title often appends the site's breadcrumb after the vacancy name.
 * Use only its leading segment; a chrome-only title such as "Careers | Employer"
 * therefore remains generic and cannot become a vacancy title.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function vacancyTitleFromDocumentTitle(value) {
  const title = String(value || '').replace(/\s+/g, ' ').trim();
  if (!title) return '';
  return title.split(/\s+(?:\||–|—|-)\s+/)[0]?.trim() || '';
}

// A listing card may put its action link text after the role heading.
const CARD_ACTION_RX = /^(?:mehr info|mehr erfahren|weitere informationen|weiterlesen|read more|more info|more information|learn more|apply now|jetzt bewerben|zum job|zur stelle|en savoir plus|scopri di piu)$/;

/**
 * Extract the text that follows a source-configured label within the same
 * rendered block. Some detail pages use a section heading for H1 and place
 * the native vacancy title in the body copy instead.
 *
 * @param {string} html
 * @param {unknown} rawLeadIn
 * @returns {string}
 */
function titleAfterConfiguredLeadIn(html, rawLeadIn) {
  const leadIn = String(rawLeadIn || '').replace(/\s+/g, ' ').trim();
  if (!leadIn) return '';
  const blocks = String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(/<\/?(?:address|article|blockquote|dd|div|dt|footer|h[1-6]|header|li|main|p|section|td|th|tr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .split(/\n+/)
    .map((block) => decodeEntities(block).replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const needle = decodeEntities(leadIn).toLowerCase();
  const candidates = [];
  for (const block of blocks) {
    const index = block.toLowerCase().indexOf(needle);
    if (index < 0) continue;
    const candidate = block.slice(index + needle.length).replace(/^\s*[:–—-]?\s*/, '').trim();
    if (candidate && candidate.length <= 180) candidates.push(candidate);
  }
  const uniqueCandidates = [...new Set(candidates)];
  return uniqueCandidates.length === 1 ? uniqueCandidates[0] : '';
}

/**
 * Prefer the detail-page title only when it names a vacancy. Some sources put
 * a generic layout heading such as "Header" in the detail H1 while the listing
 * still carries the real role title; publishing the H1 would replace good
 * listing evidence with detail chrome. Raw H1 and document-title evidence are
 * later fallbacks when both extracted fields are generic calls to action.
 * A raw detail heading, configured lead-in title or Open Graph title can also
 * confirm the entire role when an extracted candidate appends a card action.
 *
 * @param {unknown} detailTitle
 * @param {unknown} listingTitle
 * @param {unknown[]} [rawDetailTitles] Raw H1, Open Graph, configured lead-in and document title evidence, in priority order
 * @returns {string}
 */
export function selectPublishableTitle(detailTitle, listingTitle, rawDetailTitles = [], options) {
  const rawTitles = Array.isArray(rawDetailTitles) ? rawDetailTitles : [];
  const documentTitle = rawTitles.at(-1);
  const cleanTitle = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const detailEvidence = rawTitles.slice(0, -1).map(cleanTitle)
    .filter((title) => title && !isGenericVacancyTitle(title, options));
  for (const value of [detailTitle, listingTitle, ...detailEvidence]) {
    const title = cleanTitle(value);
    if (!title || isGenericVacancyTitle(title, options)) continue;
    const comparable = title.normalize('NFKC').toLowerCase();
    return detailEvidence.find((evidence) => {
      const prefix = `${evidence.normalize('NFKC').toLowerCase()} `;
      return comparable.startsWith(prefix) && CARD_ACTION_RX.test(normalizedTitle(comparable.slice(prefix.length)));
    }) || title;
  }
  const documentTitleCandidate = vacancyTitleFromDocumentTitle(documentTitle);
  if (documentTitleCandidate && !isGenericVacancyTitle(documentTitleCandidate, options)) return documentTitleCandidate;
  return '';
}
