#!/usr/bin/env node
/**
 * Swiss Medical Network public listing census and linked JobPosting reader.
 *
 * The unfiltered official board is the sole listing source. Its pagination is
 * checked end to end twice before callers use ownership labels or publish any
 * linked detail. Detail pages must be linked by a board card, remain on that
 * card's exact public posting id across redirects, and expose a complete
 * source-owned JobPosting microdata record.
 */
import { createHash } from 'node:crypto';
import { parse as parseHtml } from 'parse5';
import { fetchHtml, normalizeSpace } from './crawler-template.mjs';
import { resolveVacancyCanton } from './vacancy-canton.mjs';
import { settleVacancyLocations, VacancyLocationError } from './vacancy-location-exclusion.mjs';
import { officialLocalityPostalCode, resolveSwissLocalityCanton, resolveSwissPostalCodePlace } from './swiss-locality-directory.mjs';
import { normalizeSwissCantonCode } from './target-swiss-locations.mjs';
export const SWISS_MEDICAL_NETWORK_BOARD_ORIGIN = 'https://www.swissmedical.net';
export const SWISS_MEDICAL_NETWORK_BOARD_PATH = '/de/karriere/stellenangebote';
export const SWISS_MEDICAL_NETWORK_BOARD_URL = `${SWISS_MEDICAL_NETWORK_BOARD_ORIGIN}${SWISS_MEDICAL_NETWORK_BOARD_PATH}`;
const SMARTRECRUITERS_POSTING_ORIGIN = 'https://jobs.smartrecruiters.com';
const SMARTRECRUITERS_TENANT = 'SwissMedicalNetwork1';

function normalizeSpaceSafe(value = '') {
  return normalizeSpace(String(value || '')).normalize('NFKC');
}

export function normalizeSwissMedicalNetworkIdentity(value = '') {
  return normalizeSpaceSafe(value).toLowerCase();
}

const normalizeIdentity = normalizeSwissMedicalNetworkIdentity;

function boardPageNumber(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl, SWISS_MEDICAL_NETWORK_BOARD_ORIGIN);
  } catch {
    return null;
  }
  if (
    url.origin !== SWISS_MEDICAL_NETWORK_BOARD_ORIGIN
    || url.search
    || url.hash
    || url.username
    || url.password
  ) return null;

  const match = url.pathname.match(/^\/de\/karriere\/stellenangebote(?:\/page([1-9]\d*))?\/?$/);
  if (!match) return null;
  const page = match[1] ? Number(match[1]) : 1;
  return Number.isSafeInteger(page) ? page : null;
}

function assertAllowedBoardUrl(rawUrl, expectedPage) {
  const page = boardPageNumber(rawUrl);
  if (page === null || page !== expectedPage) {
    throw new Error(`Swiss Medical Network board URL is outside the permitted page ${expectedPage} route`);
  }
  return new URL(rawUrl, SWISS_MEDICAL_NETWORK_BOARD_ORIGIN).toString();
}

function listingUrl(page) {
  if (!Number.isSafeInteger(page) || page < 1) {
    throw new Error('Swiss Medical Network board page must be a positive integer');
  }
  return page === 1
    ? SWISS_MEDICAL_NETWORK_BOARD_URL
    : `${SWISS_MEDICAL_NETWORK_BOARD_URL}/page${page}`;
}

async function fetchBoardPage(page, rawUrl = listingUrl(page)) {
  const requestedUrl = assertAllowedBoardUrl(rawUrl, page);
  let validatedPage = null;
  const validateRedirectUrl = (candidate) => {
    const validated = assertAllowedBoardUrl(candidate, page);
    validatedPage = page;
    return validated;
  };

  // A redirect validator is intentional: crawler-template's default HTML
  // rescue can use Jina on an IP/WAF failure. Restricted source reads stay
  // direct and fail closed, with every redirect held to this exact board page.
  const html = await fetchHtml(requestedUrl, {
    timeoutMs: Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000,
    validateRedirectUrl,
  });
  if (validatedPage !== page) {
    throw new Error(`Swiss Medical Network board page ${page} was not validated`);
  }
  return String(html || '');
}

function descendants(root) {
  const found = [];
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node) continue;
    found.push(node);
    const children = Array.isArray(node.childNodes) ? node.childNodes : [];
    for (let index = children.length - 1; index >= 0; index -= 1) {
      pending.push(children[index]);
    }
  }
  return found;
}

function attribute(node, name) {
  return node?.attrs?.find((item) => item.name === name)?.value || '';
}

function hasAttribute(node, name) {
  return Array.isArray(node?.attrs) && node.attrs.some((item) => item.name === name);
}

function hasClass(node, token) {
  return typeof node?.tagName === 'string'
    && attribute(node, 'class').split(/\s+/).filter(Boolean).includes(token);
}

function elementsByClass(root, token) {
  return descendants(root).filter((node) => hasClass(node, token));
}

function elementsByTag(root, tagName) {
  return descendants(root).filter((node) => node?.tagName === tagName);
}

function textOf(node) {
  if (!node) return '';
  if (node.nodeName === '#text') return String(node.value || '');
  return (Array.isArray(node.childNodes) ? node.childNodes : []).map(textOf).join('');
}

function exactlyOne(nodes, description) {
  if (nodes.length !== 1) {
    throw new Error(`Swiss Medical Network board is incomplete: expected one ${description}, found ${nodes.length}`);
  }
  return nodes[0];
}

function declaredTotal(document) {
  const matches = elementsByTag(document, 'h2')
    .map((heading) => normalizeSpaceSafe(textOf(heading)))
    .map((text) => text.match(/^Alle Stellen\s*\((\d+)\)$/i))
    .filter(Boolean);
  const match = exactlyOne(matches, 'declared total heading');
  const total = Number(match[1]);
  if (!Number.isSafeInteger(total) || total < 0) {
    throw new Error('Swiss Medical Network board has an invalid declared total');
  }
  return total;
}

function pageFromHref(rawHref, description) {
  const page = boardPageNumber(rawHref);
  if (page === null) {
    throw new Error(`Swiss Medical Network board ${description} is not a permitted same-origin path-only page`);
  }
  return page;
}

function positiveSafePageNumber(rawPage, description) {
  const page = Number(rawPage);
  if (!Number.isSafeInteger(page) || page < 1) {
    throw new Error(`Swiss Medical Network board ${description} has an invalid positive integer page number`);
  }
  return page;
}

function pageNumberFromItem(item, description) {
  const label = normalizeSpaceSafe(attribute(item, 'aria-label'));
  if (/^Page\b/i.test(label)) {
    const labelled = label.match(/^Page\s+([^\s,]+)(?:,.*)?$/i);
    if (!labelled) {
      throw new Error(`Swiss Medical Network board ${description} has a malformed page label`);
    }
    return positiveSafePageNumber(labelled[1], description);
  }
  const anchor = exactlyOne(elementsByTag(item, 'a'), `${description} link`);
  return pageFromHref(attribute(anchor, 'href'), description);
}

function pageHrefFromItem(item, description) {
  const anchor = exactlyOne(elementsByTag(item, 'a'), `${description} link`);
  const page = pageFromHref(attribute(anchor, 'href'), `${description} link`);
  return { page, url: assertAllowedBoardUrl(attribute(anchor, 'href'), page) };
}

function readPager(document, requestedPage, declaredJobTotal, expectedLastPage = null) {
  const navs = elementsByClass(document, 'MarkupPagerNav');
  if (navs.length > 1) throw new Error('Swiss Medical Network board has ambiguous pagination navigation');

  const pagerContainers = elementsByClass(document, 'el-pager');
  if (pagerContainers.length > 1) throw new Error('Swiss Medical Network board has ambiguous pagination containers');

  let navLastPage = null;
  let navCurrentPage = null;
  let navNextPage = null;
  const pageRefs = new Map();
  const addPageRef = (rawHref, description) => {
    const page = pageFromHref(rawHref, description);
    const url = assertAllowedBoardUrl(rawHref, page);
    const existing = pageRefs.get(page);
    if (existing && new URL(existing.url).pathname.replace(/\/$/, '') !== new URL(url).pathname.replace(/\/$/, '')) {
      throw new Error(`Swiss Medical Network board has conflicting URLs for page ${page}`);
    }
    pageRefs.set(page, { page, url });
  };
  if (navs.length === 1) {
    const items = elementsByTag(navs[0], 'li');
    const currentItems = items.filter((item) => (
      attribute(item, 'aria-current') === 'true' || hasClass(item, 'MarkupPagerNavOn')
    ));
    const currentItem = exactlyOne(currentItems, 'current pagination item');
    navCurrentPage = pageNumberFromItem(currentItem, 'current pagination item');
    const currentRef = pageHrefFromItem(currentItem, 'current pagination item');
    if (currentRef.page !== navCurrentPage) {
      throw new Error('Swiss Medical Network board current page label and href disagree');
    }

    const lastItems = items.filter((item) => hasClass(item, 'MarkupPagerNavLastNum'));
    const lastItem = exactlyOne(lastItems, 'last-page pagination item');
    navLastPage = pageNumberFromItem(lastItem, 'last-page pagination item');
    const lastRef = pageHrefFromItem(lastItem, 'last-page pagination item');
    if (lastRef.page !== navLastPage) {
      throw new Error('Swiss Medical Network board last-page label and href disagree');
    }

    for (const link of elementsByTag(navs[0], 'a')) {
      addPageRef(attribute(link, 'href'), 'pagination page link');
    }

    const nextItems = items.filter((item) => hasClass(item, 'MarkupPagerNavNext'));
    if (nextItems.length > 1) throw new Error('Swiss Medical Network board has duplicate next-page links');
    if (nextItems.length === 1) {
      const link = exactlyOne(elementsByTag(nextItems[0], 'a'), 'next-page link');
      navNextPage = pageFromHref(attribute(link, 'href'), 'next-page link');
      addPageRef(attribute(link, 'href'), 'next-page link');
    }
  }

  let buttonNextPage = null;
  if (pagerContainers.length === 1) {
    const buttons = elementsByClass(pagerContainers[0], 'el-button');
    if (buttons.length > 1) throw new Error('Swiss Medical Network board has duplicate load-more controls');
    if (buttons.length === 1) {
      const links = elementsByTag(buttons[0], 'a');
      if (links.length !== 1) throw new Error('Swiss Medical Network board load-more control has no unique link');
      buttonNextPage = pageFromHref(attribute(links[0], 'href'), 'load-more link');
      addPageRef(attribute(links[0], 'href'), 'load-more link');
    }
  }

  if (navNextPage !== null && buttonNextPage !== null && navNextPage !== buttonNextPage) {
    throw new Error('Swiss Medical Network board pagination controls disagree');
  }
  const nextPage = navNextPage ?? buttonNextPage;
  let lastPage = navLastPage;

  if (lastPage === null) {
    if (expectedLastPage !== null && requestedPage === expectedLastPage) {
      lastPage = expectedLastPage;
    } else if (navs.length === 0 && requestedPage === 1) {
      // A genuinely one-page board may omit pagination. The declared total is
      // checked against all card rows after the census; a larger hidden list
      // therefore fails closed here instead of being treated as an empty page.
      lastPage = 1;
    } else {
      throw new Error(`Swiss Medical Network board page ${requestedPage} has no last-page marker`);
    }
  }

  if (expectedLastPage !== null && lastPage !== expectedLastPage) {
    throw new Error('Swiss Medical Network board pagination total changed between pages');
  }
  const maxAllowedPages = Math.max(1, declaredJobTotal);
  if (!Number.isSafeInteger(lastPage) || lastPage < 1 || lastPage > maxAllowedPages) {
    throw new Error('Swiss Medical Network board page count exceeds its declared job total');
  }
  if (navCurrentPage !== null && navCurrentPage !== requestedPage) {
    throw new Error(`Swiss Medical Network board returned page ${navCurrentPage} for requested page ${requestedPage}`);
  }
  if (requestedPage > lastPage) throw new Error('Swiss Medical Network board page exceeds its declared terminal page');
  if (requestedPage < lastPage && nextPage !== requestedPage + 1) {
    throw new Error(`Swiss Medical Network board page ${requestedPage} does not link to the next page in order`);
  }
  if (requestedPage === lastPage && nextPage !== null) {
    throw new Error('Swiss Medical Network board terminal page still exposes a next-page link');
  }

  return { lastPage, nextPage, pageRefs: [...pageRefs.values()].sort((a, b) => a.page - b.page) };
}

function postingUrlFromHref(rawHref) {
  let url;
  try {
    url = new URL(rawHref);
  } catch {
    throw new Error('Swiss Medical Network board card has an invalid job link');
  }
  if (
    url.origin !== SMARTRECRUITERS_POSTING_ORIGIN
    || url.search
    || url.hash
    || url.username
    || url.password
  ) {
    throw new Error('Swiss Medical Network board card links outside the public posting host');
  }
  const match = url.pathname.match(new RegExp(`^/${SMARTRECRUITERS_TENANT}/(\\d+)(?:-[^/]+)?$`));
  if (!match) throw new Error('Swiss Medical Network board card has no stable SmartRecruiters posting id');
  return { id: match[1], publicUrl: url.toString() };
}

function parseCard(card) {
  const title = normalizeSpaceSafe(textOf(exactlyOne(elementsByTag(card, 'h3'), 'card title')));
  const hospital = normalizeSpaceSafe(textOf(exactlyOne(elementsByClass(card, 'hospital'), 'card hospital label')));
  const location = normalizeSpaceSafe(textOf(exactlyOne(elementsByClass(card, 'location'), 'card location')));
  if (!title || !hospital || !location) {
    throw new Error('Swiss Medical Network board card is missing its title, hospital or location');
  }

  const profiles = elementsByClass(card, 'profile');
  const profile = exactlyOne(profiles, 'card profile container');
  const links = elementsByTag(profile, 'a');
  const link = exactlyOne(links, 'public posting link');
  const { id, publicUrl } = postingUrlFromHref(attribute(link, 'href'));
  return { id, publicUrl, title, hospital, location };
}

function parseBoardPage(html, requestedPage, expectedLastPage = null) {
  const document = parseHtml(String(html || ''));
  const total = declaredTotal(document);
  const results = exactlyOne(elementsByClass(document, 'results'), 'results container');
  const cards = elementsByClass(results, 'el-job-teaser-item').map(parseCard);
  const allCards = elementsByClass(document, 'el-job-teaser-item');
  if (allCards.length !== cards.length) {
    throw new Error('Swiss Medical Network board has job cards outside its results container');
  }

  const pagination = readPager(document, requestedPage, total, expectedLastPage);
  if (total === 0 && (cards.length !== 0 || pagination.lastPage !== 1 || pagination.nextPage !== null)) {
    throw new Error('Swiss Medical Network board zero total conflicts with cards or pagination');
  }
  return { total, pageCount: pagination.lastPage, pageRefs: pagination.pageRefs, cards };
}

function mergePageRefs(...pageRefLists) {
  const merged = new Map();
  for (const refs of pageRefLists) {
    for (const ref of refs) {
      const existing = merged.get(ref.page);
      if (existing && new URL(existing.url).pathname.replace(/\/$/, '') !== new URL(ref.url).pathname.replace(/\/$/, '')) {
        throw new Error(`Swiss Medical Network board has conflicting URLs for page ${ref.page}`);
      }
      merged.set(ref.page, existing || ref);
    }
  }
  return [...merged.values()].sort((a, b) => a.page - b.page);
}

function hasCompletePageRefSet(pageRefs, pageCount) {
  if (pageRefs.length !== pageCount) return false;
  return pageRefs.every((ref, index) => ref.page === index + 1);
}

function assertPageRefsWithinCensus(pageRefs, censusPageRefs) {
  const censusPages = new Set(censusPageRefs.map((ref) => ref.page));
  if (pageRefs.some((ref) => !censusPages.has(ref.page))) {
    throw new Error('Swiss Medical Network board exposed a page link outside its preflight URL census');
  }
}

async function collectCompleteBoardCensus() {
  const firstPage = parseBoardPage(await fetchBoardPage(1), 1);
  const { total, pageCount } = firstPage;
  const cachedPages = new Map([[1, firstPage]]);
  let pageRefs = firstPage.pageRefs;

  if (pageCount === 1 && pageRefs.length === 0) {
    pageRefs = [{ page: 1, url: SWISS_MEDICAL_NETWORK_BOARD_URL }];
  }
  while (!hasCompletePageRefSet(pageRefs, pageCount)) {
    const firstGap = pageRefs.findIndex((ref, index) => ref.page !== index + 1);
    const contiguousRefs = firstGap < 0 ? pageRefs : pageRefs.slice(0, firstGap);
    const frontier = contiguousRefs.at(-1);
    const missingBeforeTerminal = pageCount - (frontier?.page ?? 1) - 1;
    // Follow the edge of the observed pager window. Each probe must extend
    // the contiguous prefix; the declared terminal page bounds the traversal.
    if (!frontier || frontier.page <= 1 || frontier.page >= pageCount
      || missingBeforeTerminal > contiguousRefs.length) {
      throw new Error('Swiss Medical Network board pager links do not provide a finite complete page URL census');
    }
    const probePage = parseBoardPage(
      await fetchBoardPage(frontier.page, frontier.url),
      frontier.page,
      pageCount,
    );
    if (probePage.total !== total) {
      throw new Error('Swiss Medical Network board declared total changed during pager URL preflight');
    }
    cachedPages.set(frontier.page, probePage);
    pageRefs = mergePageRefs(pageRefs, probePage.pageRefs);
    if (pageRefs[frontier.page]?.page !== frontier.page + 1) {
      throw new Error('Swiss Medical Network board pager links do not cover every page contiguously');
    }
  }

  const cards = [];
  for (const pageRef of pageRefs) {
    const page = pageRef.page;
    const parsed = cachedPages.get(page) || parseBoardPage(
      await fetchBoardPage(page, pageRef.url),
      page,
      pageCount,
    );
    if (parsed.total !== total) {
      throw new Error('Swiss Medical Network board declared total changed during pagination');
    }
    assertPageRefsWithinCensus(parsed.pageRefs, pageRefs);
    cards.push(...parsed.cards);
  }

  if (cards.length !== total) {
    throw new Error(`Swiss Medical Network board census is incomplete: declared ${total}, observed ${cards.length}`);
  }
  const ids = cards.map((card) => card.id);
  if (new Set(ids).size !== ids.length) {
    throw new Error('Swiss Medical Network board census contains duplicate posting ids');
  }
  return { total, pageCount, cards };
}

function censusDigest(census) {
  const sourceIdentity = {
    total: census.total,
    pageCount: census.pageCount,
    cards: census.cards.map(({ id, publicUrl, title, hospital, location }) => [id, publicUrl, title, hospital, location]),
  };
  return createHash('sha256').update(JSON.stringify(sourceIdentity)).digest('hex');
}

export class SwissMedicalNetworkPublicDetailError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'SwissMedicalNetworkPublicDetailError';
    this.code = code;
  }
}

export function normalizeSwissMedicalNetworkEmploymentType(value = '') {
  const text = normalizeIdentity(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const partTime = /part[\s_-]?time|teilzeit|temps\s+partiel|tempo\s+parziale|a\s+tempo\s+parziale/.test(text);
  const fullTime = /full[\s_-]?time|vollzeit|temps\s+(?:plein|complet)|tempo\s+pieno|a\s+tempo\s+pieno/.test(text);
  if (partTime !== fullTime) return partTime ? 'PART_TIME' : 'FULL_TIME';
  if (text === 'stage') return 'INTERN';
  if (text === 'werkvertrag') return 'CONTRACTOR';
  return 'OTHER';
}

/**
 * A zero or positive result is usable only when the same complete board is
 * observed twice in order. This is shared by the Villa crawler and the
 * Swiss Medical Network umbrella crawler; neither may use an ATS API or a
 * query-filtered clinic page to establish listing ownership.
 */
export async function fetchCompleteSwissMedicalNetworkBoardCensus() {
  const first = await collectCompleteBoardCensus();
  const second = await collectCompleteBoardCensus();
  if (censusDigest(first) !== censusDigest(second)) {
    throw new Error('Swiss Medical Network board changed between the two complete censuses; preserving the existing slice');
  }
  return second;
}

function itempropNodes(root, name) {
  return descendants(root).filter((node) => attribute(node, 'itemprop').split(/\s+/).includes(name));
}

function propertyValue(node) {
  return normalizeSpaceSafe(attribute(node, 'content') || textOf(node));
}

function detailText(node) {
  if (!node) return '';
  if (node.nodeName === '#text') return String(node.value || '');
  const tag = String(node.tagName || '').toLowerCase();
  if (tag === 'script' || tag === 'style' || tag === 'noscript') return '';
  const children = Array.isArray(node.childNodes) ? node.childNodes : [];
  const content = children.map(detailText).join('');
  if (['p', 'li', 'h2', 'h3', 'h4', 'div', 'section'].includes(tag)) {
    return `\n${tag === 'li' ? '- ' : ''}${content}\n`;
  }
  return content;
}

function detailFailure(code, message, cause) {
  return new SwissMedicalNetworkPublicDetailError(code, message, cause ? { cause } : undefined);
}

function validatePublicPostingUrl(rawUrl, expectedId) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch (error) {
    throw detailFailure('invalid-posting-url', 'Official board card has an invalid public posting URL', error);
  }
  const match = url.pathname.match(new RegExp(`^/${SMARTRECRUITERS_TENANT}/(\\d+)(?:-[^/]+)?$`));
  if (
    url.origin !== SMARTRECRUITERS_POSTING_ORIGIN
    || url.search
    || url.hash
    || url.username
    || url.password
    || !match
    || match[1] !== String(expectedId)
  ) {
    throw detailFailure('invalid-posting-url', 'Official board card does not link to its same-id public SmartRecruiters posting');
  }
  return url.toString();
}

/** Parse source-owned Schema.org JobPosting microdata from a linked public page. */
export function parseSwissMedicalNetworkPublicPostingDetail(html, card) {
  const document = parseHtml(String(html || ''));
  const postingRoots = descendants(document).filter((node) => {
    if (!hasAttribute(node, 'itemscope')) return false;
    const itemtype = attribute(node, 'itemtype').replace(/\/$/, '').toLowerCase();
    return itemtype === 'http://schema.org/jobposting' || itemtype === 'https://schema.org/jobposting';
  });
  if (postingRoots.length !== 1) {
    throw detailFailure('jobposting-shape', `Public detail ${card?.id || '?'} has no unique JobPosting scope`);
  }
  const root = postingRoots[0];
  const exactlyOneDetailNode = (nodes, label) => {
    if (nodes.length !== 1) {
      throw detailFailure('missing-required-field', `Public detail ${card?.id || '?'} has ${nodes.length} ${label} fields`);
    }
    return nodes[0];
  };
  const one = (name, label) => {
    return exactlyOneDetailNode(itempropNodes(root, name), label);
  };

  const title = propertyValue(one('title', 'title'));
  const datePosted = propertyValue(one('datePosted', 'datePosted'));
  const hiringOrganization = one('hiringOrganization', 'hiringOrganization');
  const hiringOrganizationName = propertyValue(exactlyOneDetailNode(
    itempropNodes(hiringOrganization, 'name'),
    'hiringOrganization.name',
  ));
  const employmentNodes = itempropNodes(root, 'employmentType');
  const employmentType = employmentNodes.length === 1
    ? normalizeSwissMedicalNetworkEmploymentType(propertyValue(employmentNodes[0]))
    : 'OTHER';
  const location = exactlyOneDetailNode(itempropNodes(root, 'jobLocation'), 'jobLocation');
  const address = exactlyOneDetailNode(itempropNodes(location, 'address'), 'jobLocation.address');
  const addressValue = (name) => {
    const nodes = itempropNodes(address, name);
    if (nodes.length > 1) {
      throw detailFailure('ambiguous-address', `Public detail ${card.id} has duplicate ${name} fields`);
    }
    return nodes.length === 1 ? propertyValue(nodes[0]) : '';
  };
  const descriptionNode = one('description', 'description');
  const description = normalizeSpaceSafe(detailText(descriptionNode)).replace(/\s*\n\s*/g, '\n').trim();
  const descriptionWords = description.split(/\s+/).filter(Boolean).length;
  let addressLocality = addressValue('addressLocality') || normalizeSpaceSafe(card.location);
  const addressRegion = addressValue('addressRegion');
  let postalCode = addressValue('postalCode');
  // The ATS occasionally transposes these two fields. Require the board
  // locality and the unique official postal locality to agree before repair.
  if (/^\d{4}$/.test(addressLocality) && postalCode) {
    const indexedPlace = resolveSwissPostalCodePlace(addressLocality);
    const region = normalizeSwissCantonCode(addressRegion.replace(/^Canton\s+(?:de|du|of)\s+/iu, ''));
    const boardLocation = normalizeIdentity(card.location);
    const sameBoardLocality = boardLocation === normalizeIdentity(postalCode);
    const sameBoardPostalCode = boardLocation === addressLocality && region === indexedPlace?.canton;
    if (indexedPlace && (!addressRegion || region === indexedPlace.canton)
      && normalizeIdentity(indexedPlace.locality) === normalizeIdentity(postalCode)
      && (sameBoardLocality || sameBoardPostalCode)) {
      [addressLocality, postalCode] = [postalCode, addressLocality];
    }
  }
  const streetAddress = addressValue('streetAddress');
  const addressCountry = addressValue('addressCountry');

  const missingFields = [
    ['title', title],
    ['datePosted', datePosted],
    ['hiringOrganization.name', hiringOrganizationName],
    ['streetAddress', streetAddress],
  ].filter(([, value]) => !value).map(([field]) => field);
  if (missingFields.length > 0) {
    throw detailFailure(
      'missing-required-field',
      `Public detail ${card.id} omits required JobPosting field(s): ${missingFields.join(', ')}`,
    );
  }
  if (postalCode && !/^\d{4}$/.test(postalCode)) {
    throw detailFailure('malformed-address', `Public detail ${card.id} has an incomplete PostalAddress`);
  }
  if (normalizeIdentity(title) !== normalizeIdentity(card.title)) {
    throw detailFailure('source-drift', `Public detail ${card.id} title differs from its official board card`);
  }
  if (descriptionWords < 50) {
    throw detailFailure('thin-description', `Public detail ${card.id} has only ${descriptionWords} source description words`);
  }
  if (addressCountry && !/^(?:ch|switzerland|suisse|schweiz|svizzera)$/i.test(addressCountry)) {
    throw detailFailure('non-swiss-location', `Public detail ${card.id} does not declare a Swiss job location`);
  }

  let resolvedCanton;
  if (!postalCode || !addressLocality) {
    let canton;
    try {
      canton = resolveVacancyCanton(addressLocality, { fallbackCanton: null, inferCanton: resolveSwissLocalityCanton });
    } catch (error) {
      if (!(error instanceof VacancyLocationError)) throw error;
    }
    if (!canton) throw new VacancyLocationError(card.id, 'unverifiable', { sourceLocation: addressLocality });
    postalCode ||= officialLocalityPostalCode(addressLocality, canton);
    if (!postalCode) throw new VacancyLocationError(card.id, 'unverifiable', { sourceLocation: addressLocality });
    resolvedCanton = canton;
  }

  return {
    ...card,
    ...(resolvedCanton ? { resolvedCanton } : {}),
    title,
    description,
    datePosted,
    employmentType,
    hiringOrganizationName,
    addressLocality,
    addressRegion,
    postalCode,
    streetAddress,
    addressCountry: 'CH',
  };
}

/** Fetch only the public posting linked by the permitted unfiltered board. */
export async function fetchSwissMedicalNetworkPublicPostingDetail(card) {
  const requestedUrl = validatePublicPostingUrl(card?.publicUrl, card?.id);
  let validated = false;
  const validateRedirectUrl = (candidate) => {
    const target = validatePublicPostingUrl(candidate, card.id);
    validated = true;
    return target;
  };
  let html;
  try {
    html = await fetchHtml(requestedUrl, {
      timeoutMs: Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000,
      validateRedirectUrl,
    });
  } catch (error) {
    throw detailFailure('detail-fetch-failed', `Could not read official public detail ${card.id}`, error);
  }
  if (!validated) {
    throw detailFailure('detail-redirect-unverified', `Official public detail ${card.id} did not pass its redirect validator`);
  }
  return parseSwissMedicalNetworkPublicPostingDetail(html, card);
}

/** Keep source-wide failures atomic and apply the exclusion budget only to known vacancy defects. */
export async function fetchSwissMedicalNetworkPublicDetails(cards, crawler) {
  const settled = [];
  for (const card of cards) {
    try {
      const value = await fetchSwissMedicalNetworkPublicPostingDetail(card);
      settled.push({ status: 'fulfilled', value });
    } catch (reason) {
      if (!(reason instanceof VacancyLocationError)) throw reason;
      settled.push({ status: 'rejected', reason, url: card.publicUrl });
    }
    if (settled.length < cards.length) await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (settled.length === 0) return { values: [] };
  return settleVacancyLocations(crawler, settled);
}
