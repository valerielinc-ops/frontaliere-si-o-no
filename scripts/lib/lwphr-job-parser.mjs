import { truncateSlugAtWordBoundary } from './slug-truncate.mjs';
import { JSDOM } from 'jsdom';
import { titleOverlap, MIN_TITLE_OVERLAP } from './title-utils.mjs';
export { titleOverlap, MIN_TITLE_OVERLAP };
import { inferAnyCanton, rescueSwissCityFromText } from './target-swiss-locations.mjs';

function normalize(value = '') {
  return String(value || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Maximum character length for a line to be considered a job title (not a body paragraph). */
const MAX_PDF_TITLE_LEN = 80;

/**
 * Extract the first meaningful title-like line from normalized PDF text.
 *
 * A valid title candidate must:
 *   - be short (<= MAX_PDF_TITLE_LEN chars)
 *   - contain at least 2 words
 *   - not start with a bullet marker (-, •, *, –)
 *   - not be a URL
 *   - not be fully uppercase (company header)
 *
 * @param {string} pdfText - Normalized plain-text content from the PDF
 * @returns {string} The first title candidate, or empty string if none found
 */
export function extractTitleFromPdfText(pdfText = '') {
  if (!pdfText) return '';
  const paragraphs = String(pdfText).split('\n\n').map((p) => p.trim()).filter(Boolean);
  for (const para of paragraphs) {
    const firstLine = para.split('\n')[0].trim();
    if (firstLine.length > MAX_PDF_TITLE_LEN) continue;
    const wordList = firstLine.split(/\s+/).filter(Boolean);
    if (wordList.length < 2) continue;
    if (/^[-•*–]/.test(firstLine)) continue;
    if (/^https?:\/\//i.test(firstLine)) continue;
    // Skip all-uppercase company headers (e.g. "LWP LEDERMANN WIETING & PARTNERS")
    if (firstLine === firstLine.toUpperCase() && /[A-Z]/.test(firstLine)) continue;
    return firstLine;
  }
  return '';
}

/**
 * Reconcile the page-extracted title with the PDF-extracted heading.
 *
 * - If pdfTitle is empty, fall back to pageTitle.
 * - If overlap >= MIN_TITLE_OVERLAP (0.7), the two refer to the same role → keep pageTitle.
 * - Otherwise pdfTitle wins only when it is a heading that refines the same role:
 *   no closing punctuation and at least one word of four letters or more in
 *   common with pageTitle. The real heading is usually in capitals, so the
 *   first short mixed-case line can be an intro, a section label or a wrapped
 *   sentence («Mansioni principali:», «gruppi di capacità.»).
 * - A generic page label («Open position», «PDF») always yields to pdfTitle.
 *
 * @param {string} pageTitle - Title from the HTML careers page link text
 * @param {string} pdfTitle  - Title candidate extracted from the PDF body
 * @returns {string}
 */
export function reconcilePdfTitle(pageTitle = '', pdfTitle = '') {
  if (!pdfTitle) return pageTitle;
  if (titleOverlap(pageTitle, pdfTitle) >= MIN_TITLE_OVERLAP) return pageTitle;
  if (LWPHR_GENERIC_PAGE_TITLE_RE.test(normalize(pageTitle).replace(/\u200b/g, ''))) return pdfTitle;
  if (/[.:;,]$/.test(normalize(pdfTitle))) return pageTitle;
  const roleWords = new Set(titleWords(pageTitle));
  return titleWords(pdfTitle).some((word) => roleWords.has(word)) ? pdfTitle : pageTitle;
}

const LWPHR_GENERIC_PAGE_TITLE_RE = /^(?:open positions?|posizion[ei] apert[ae]|apply|download|scarica|pdf)?$/iu;

function titleWords(value = '') {
  return String(value).toLowerCase().split(/[^\p{L}]+/u).filter((word) => word.length >= 4);
}

/**
 * A listing is mergeable only when its PDF produced real text. Failed,
 * image-only, and empty extractions must not become boilerplate jobs whose
 * source URL is validated only after the merge.
 *
 * @param {{ error?: string, thin?: boolean, text?: string }|null} pdf
 * @returns {boolean}
 */
export function isUsableLwphrPdf(pdf = {}) {
  return Boolean(
    pdf
      && !String(pdf.error || '').trim()
      && !pdf.thin
      && String(pdf.text || '').trim(),
  );
}

function decodeHtml(value = '') {
  return String(value || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#8203;/g, '')
    .replace(/\u00a0/g, ' ');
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

export function absoluteLwphrUrl(rawHref = '') {
  const href = String(rawHref || '').trim();
  if (!href) return '';
  if (/^https?:\/\//i.test(href)) return href;
  return `https://www.lwphr.ch${href.startsWith('/') ? '' : '/'}${href}`;
}

const LWPHR_OPEN_SECTION_RE = /\b(?:posizioni?\s+aperte|open\s+positio)/iu;
const LWPHR_ARCHIVED_SECTION_RE = /\b(?:posizioni?\s+archiviate|archived\s+positions?)/iu;
const LWPHR_PDF_HREF_RE = /\.pdf(?:[?#]|$)/iu;

function isPdfLink(link) {
  return LWPHR_PDF_HREF_RE.test(String(link.getAttribute('href') || '').trim());
}

function pdfLinksWithin(scope) {
  return [...scope.querySelectorAll('a[href]')].filter(isPdfLink);
}

function sectionMarkerKind(element) {
  const text = normalize(element.textContent || '').replace(/\u200b/g, ' ');
  if (!text) return '';

  const isOpen = LWPHR_OPEN_SECTION_RE.test(text);
  const isArchived = LWPHR_ARCHIVED_SECTION_RE.test(text);
  if (isOpen === isArchived) return '';
  return isOpen ? 'open' : 'archived';
}

function collectSectionMarkers(document) {
  return [...document.querySelectorAll('*')]
    .map((element) => ({ element, kind: sectionMarkerKind(element) }))
    .filter(({ kind }) => kind);
}

function collectOpenSectionLinks(document, documentPositionFollowing) {
  const accordionItems = [...document.querySelectorAll('.accordion__item')];
  const openItem = accordionItems.find((item) => {
    const text = normalize(item.textContent || '').replace(/\u200b/g, ' ');
    return LWPHR_OPEN_SECTION_RE.test(text) && !LWPHR_ARCHIVED_SECTION_RE.test(text);
  });
  if (openItem) return pdfLinksWithin(openItem);

  const markers = collectSectionMarkers(document);
  if (!markers.some(({ kind }) => kind === 'open')) {
    throw new Error('Could not find LWPHR open positions section');
  }

  return pdfLinksWithin(document).filter((link) => {
    let lastMarker = null;
    for (const marker of markers) {
      if (marker.element.compareDocumentPosition(link) & documentPositionFollowing) {
        lastMarker = marker;
      }
    }
    return lastMarker?.kind === 'open';
  });
}

export function parseLwphrOpenJobs(html = '') {
  const dom = new JSDOM(html);
  const document = dom.window.document;
  const jobs = [];
  const openLinks = collectOpenSectionLinks(document, dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  for (const link of openLinks) {
    const title = normalize(decodeHtml(link.textContent || ''));
    const pdfUrl = absoluteLwphrUrl(link.getAttribute('href') || '');
    if (!title || title === ')' || title === '​') continue;
    jobs.push({ title, pdfUrl });
  }

  const deduped = [];
  const seen = new Set();
  for (const job of jobs) {
    const key = `${job.title.toLowerCase()}|${job.pdfUrl.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(job);
  }

  return deduped;
}

/**
 * Resolve the location named by an LWP publication.
 *
 * City rescue is limited to the title, explicit work-location labels, and
 * canton-qualified parentheticals. A canton or country without a resolvable
 * city leaves the locality empty so the crawler cannot fabricate an address.
 *
 * A PDF that names no workplace at all falls back on where it places the client
 * it recruits for, or the area the candidate has to know (owner decision,
 * 2026-12-22: a region written in prose counts, and the employer seat is used
 * only when the posting gives no workplace). See `extractLwphrClientArea`.
 */
// A PDF line can break inside the label itself («Sede di / lavoro: Lugano»), never across a blank line.
const LWPHR_LABEL_GAP = '(?:[^\\S\\n]+|[^\\S\\n]*\\n[^\\S\\n]*)';
const LWPHR_LOCATION_LABEL_RE = new RegExp(
  String.raw`\b(?:luogo di lavoro|sede di lavoro|posto di lavoro|localit[aà] di lavoro|arbeitsort|arbeitsplatz|standort|lieu de travail|work(?:ing)? location|based (?:in|at)|office in)\b`
    .replaceAll(' ', LWPHR_LABEL_GAP) + String.raw`[^\S\n]*[:\-–]?[^\S\n]*([^\n]*)(?=(?:\n([^\n]*))?)`,
  'giu',
);
const LWPHR_OPERATIONAL_WORKSITE_RE = /\b(?:presso|per|nella|nello|nel|nella|nei|nelle|alla|allo|all[’']?interno)\s+(?:(?:la|il|una|un|della|dello|delle|dei|degli|del)\s+)?(?:(?:nostr[oaie]|propri[oaie]|su[oaie]|vostr[oaie]|loro)\s+)?(?:l[’']|dell[’'])?(?:sede(?:\s+(?:operativa|prestigiosa|di\s+lavoro))?|ufficio|filiale|studio|stabilimento|struttura)\s+(?:a|ad|in|nel|nella|nei|nelle|di)\s+((?:\bSt\.|[^,;:.!?\n])+?)(?=\s*(?:[,;:.!?]|$))/iu;
const LWPHR_CONTRACTED_WORKSITE_RE = /\b(?:nell|all)[’'](?:sede(?:\s+(?:operativa|prestigiosa|di\s+lavoro))?|ufficio|filiale|studio|stabilimento|struttura)\s+(?:a|ad|in|nel|nella|nei|nelle|di)\s+((?:\bSt\.|[^,;:.!?\n])+?)(?=\s*(?:[,;:.!?]|$))/iu;
const LWPHR_OPERATIONAL_MANDATE_RE = /\b(?:siamo\s+stati|ci\s+ha(?:nno)?|siamo)\s+incaricat\w*\b|\bsiamo\s+alla\s+ricerca\b/iu;
const LWPHR_SEARCH_RE = new RegExp(`${LWPHR_OPERATIONAL_MANDATE_RE.source}|\\bricerchiamo\\b`, 'iu');
const LWPHR_CLIENT_SEAT_RE = /\b(?:con\s+sede(?:\s+(?:principale|operativa))?|sit[oa]|(?:societ[aà]|azienda|banca|studio|fiduciaria)(?:\s+\p{L}+){0,3}?)\s+(?:a|ad|in|nel|nella)\s+((?:\bSt\.|[^,;:.!?\n]){2,60})/giu;
const LWPHR_RECRUITER_RE = /\bLWP\b|\bsiamo\s+un[ao'’]?|\bnostr[ao]\s+(?:agenzia|societ[aà]|azienda|studio)(?!\s+client)/giu;
const LWPHR_CLIENT_INTRO_RE = /\bper\s+(?:conto\b|un[ao'’]?|(?:il\s+|la\s+)?nostr[oa]\b|(?:important|prestigios|primari|solid)\w+)|\bnostr[oaie]\s+client/iu;
const LWPHR_SALES_AREA_RE = /\bconoscenza\s+del\s+territorio\s+(?:in\s+particolare?\s+)?((?:del\s+)?(?:luganese|mendrisiotto|locarnese|bellinzonese)\b)/iu;
const LWPHR_PARENTHETICAL_RE = /\(([^()\n]{2,100})\)/gu;

function pdfParagraphs(pdfText = '') {
  return String(pdfText || '')
    .split(/\r?\n\s*\r?\n/)
    .map((paragraph) => paragraph.replace(/-\s*\r?\n\s*/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/** The place a text starts with: what follows the full stop belongs to another sentence. */
function firstSentence(text = '') {
  return text.replace(/^[\s.:–-]+/u, '').match(/^(?:\bSt\.|[^.!?])*/u)[0].trim();
}

/** What the PDF writes after each workplace label: the rest of the line, else the next one. */
function workplaceLabelValues(pdfText = '') {
  return [...String(pdfText || '').replace(/\r\n?/g, '\n').matchAll(LWPHR_LOCATION_LABEL_RE)]
    .map((match) => firstSentence(match[1]) || firstSentence(match[2] ?? ''));
}

/**
 * Whether the seat that follows `before` can be the client's. Once the text has
 * named the recruiter («LWP, con sede a Lugano, ricerchiamo per una banca con
 * sede a Zurigo»), only a client introduced after it can own the next seat.
 */
function isClientSeat(before = '') {
  const recruiter = [...before.matchAll(LWPHR_RECRUITER_RE)].pop();
  return !recruiter || LWPHR_CLIENT_INTRO_RE.test(before.slice(recruiter.index + recruiter[0].length));
}

/**
 * Where the PDF places the client that is hiring («Banca Svizzera sita nel
 * luganese, ci ha incaricato di selezionare»), else the area the candidate has
 * to know. The seat must share the paragraph with the search itself: a company
 * described anywhere else is not the one the reader would work for. A PDF with
 * a workplace label never gets here, even when the label names no city.
 */
function extractLwphrClientArea(pdfText = '') {
  if (workplaceLabelValues(pdfText).length > 0) return '';
  const paragraphs = pdfParagraphs(pdfText);
  for (const paragraph of paragraphs) {
    if (!LWPHR_SEARCH_RE.test(paragraph)) continue;
    const seat = [...paragraph.matchAll(LWPHR_CLIENT_SEAT_RE)]
      .find((match) => isClientSeat(paragraph.slice(0, match.index)) && cityOfContext(match[1]));
    if (seat) return seat[1];
  }
  for (const paragraph of paragraphs) {
    const area = paragraph.match(LWPHR_SALES_AREA_RE);
    if (area && cityOfContext(area[1])) return area[1];
  }
  return '';
}

/** The texts that can name the workplace, the most explicit first. */
function extractLwphrLocationContexts(title = '', pdfText = '') {
  const labelled = workplaceLabelValues(pdfText);
  const hasExplicitWorksiteLabel = labelled.length > 0;
  const contexts = labelled.filter(Boolean);
  const titleText = String(title || '').trim();
  if (titleText) contexts.push(titleText);

  // LWP PDFs sometimes state an operational worksite in narrative prose
  // (for example "Per la sede prestigiosa di St. Moritz, siamo stati
  // incaricati..."). Require both the operational relation and the exact
  // mandate wording: employer-seat prose such as "con sede a Lugano ricerca"
  // is not a worksite signal, and an explicit worksite label always wins.
  for (const paragraph of pdfParagraphs(pdfText)) {
    if (hasExplicitWorksiteLabel || !LWPHR_OPERATIONAL_MANDATE_RE.test(paragraph)) continue;
    const match = paragraph.match(LWPHR_OPERATIONAL_WORKSITE_RE)
      || paragraph.match(LWPHR_CONTRACTED_WORKSITE_RE);
    if (match?.[1]) contexts.push(match[1].trim());
  }

  // A few LWP PDFs put the work city in the heading as "City/CANTON". Only
  // accept a parenthetical that resolves to both a Swiss city and a canton;
  // a bare city mentioned in body prose is deliberately ignored.
  for (const match of String(pdfText || '').matchAll(LWPHR_PARENTHETICAL_RE)) {
    const value = match[1].trim();
    if (rescueSwissCityFromText(value) && inferAnyCanton(value)) contexts.push(value);
  }

  return contexts;
}

export function inferLwphrLocation(title = '', pdfText = '') {
  for (const context of extractLwphrLocationContexts(title, pdfText)) {
    const city = cityOfContext(context);
    if (city) return city;
  }
  return cityOfContext(extractLwphrClientArea(pdfText));
}

function cityOfContext(locationContext = '') {
  const explicitCity = rescueSwissCityFromText(locationContext);
  if (explicitCity) return explicitCity;

  // Preserve the known city aliases used in LWP location contexts, but never
  // turn a city mentioned in ordinary PDF prose into a locality. Each
  // returned alias is checked through the shared all-canton registry before
  // it becomes a locality.
  const text = locationContext.toLowerCase();
  const cityAliases = [
    ['Locarno', /locarnese|locarno/],
    ['Bellinzona', /bellinzonese|bellinzona/],
    ['Mendrisio', /mendrisiotto|mendrisio/],
    ['Lugano', /luganese|lugano/],
    // Italian names the shared free-text lookup does not know. «Canton Berna» is not a city.
    ...['Zurigo', 'Basilea', 'Berna', 'Lucerna', 'San Gallo'].map((city) => [
      city, new RegExp(`(?<!\\bcanton[a-z]*\\s+(?:di\\s+)?)\\b${city.toLowerCase()}\\b(?!\\s+campagna)`),
    ]),
  ];
  // «Luganese e Mendrisiotto»: the area named first is the main one.
  const [first] = cityAliases
    .map(([city, pattern]) => ({ city, at: text.search(pattern) }))
    .filter(({ city, at }) => at >= 0 && inferAnyCanton(city))
    .sort((a, b) => a.at - b.at);
  return first?.city ?? '';
}

export function inferLwphrCanton(title = '', pdfText = '') {
  const location = inferLwphrLocation(title, pdfText);
  if (location) return inferAnyCanton(location);

  return inferAnyCanton(extractLwphrLocationContexts(title, pdfText).join('\n'));
}

export function inferLwphrCategory(title = '', pdfText = '') {
  const text = `${title} ${pdfText}`.toLowerCase();
  if (/(security|developer|software|web|it|architect)/.test(text)) return 'tech';
  if (/(banker|patrimoniale|asset|analyst|contabile|accountant|cfo|financial|procurement)/.test(text)) return 'finance';
  if (/(marketing|business development|vendita|key account|customer service)/.test(text)) return 'sales';
  if (/(hr specialist|human resources|segretaria|assistant|office)/.test(text)) return 'admin';
  if (/(ingegneri civili|responsabile tecnico|metal costruzione)/.test(text)) return 'engineering';
  return 'other';
}

/**
 * Titles and slugs of one LWP posting (kept identical in the four locales, as
 * the published slugs are). The description is not part of this payload: the
 * runner publishes the PDF text alone, in its own language. This payload used
 * to wrap that text, untranslated, in four intros of its own ("LWP Ledermann
 * Wieting & Partners pubblica questa opportunita…", "… lists this role…",
 * "… veroeffentlicht diese Stelle…", "… publie cette opportunite…"), a
 * "Sede indicativa…" sentence and a "PDF ufficiale: …" line.
 */
export function buildLwphrLocalizedPayload({ title = '', location = '' } = {}) {
  const locationForSlug = String(location || '').trim() || 'Switzerland';
  const titles = {
    en: title,
    it: title,
    de: title,
    fr: title,
  };
  const slugs = {
    en: slugify(`${title} lwp ledermann wieting partners ${locationForSlug}`),
    it: slugify(`${title} lwp ledermann wieting partners ${locationForSlug}`),
    de: slugify(`${title} lwp ledermann wieting partners ${locationForSlug}`),
    fr: slugify(`${title} lwp ledermann wieting partners ${locationForSlug}`),
  };
  return { titles, slugs };
}

/**
 * Fragments only the crawler once wrote around the PDF text (the four
 * localized intros of `buildLwphrLocalizedPayload` and the runner's own
 * intro/footer). Used to clean jobs stored before the PDF text was published
 * alone.
 */
export const LWPHR_FABRICATED_DESCRIPTION_RE =
  /LWP Ledermann Wieting & Partners (?:pubblica questa opportunita|lists this role on its Swiss|veroeffentlicht diese Stelle|publie cette opportunite)|(?:^|\n)(?:PDF ufficiale|Official PDF|Offizielles PDF|PDF officiel|Portale careers): https?:/;
