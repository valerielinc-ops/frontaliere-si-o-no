#!/usr/bin/env node
/**
 * Privatklinik Villa im Park (Rothrist, AG) source census.
 *
 * The clinic's official careers page points applicants to the Swiss Medical
 * Network board through its `clinic=PKV` filter. That query filter and the
 * SmartRecruiters API are disallowed by the relevant robots rules, so this
 * crawler reads only the official board's permitted unfiltered path routes.
 * The board exposes a source-owned hospital label on each card. We can prove a
 * zero for Villa im Park only after a complete, internally consistent census
 * and a second identical census. A positive Villa card fails closed until a
 * complete detail extraction from an authorized source is supported; this
 * crawler never publishes a title-only job or infers ownership from the
 * shared ATS tenant.
 */
import { createHash } from 'node:crypto';
import { parse as parseHtml } from 'parse5';
import { fetchHtml, normalizeSpace } from './crawler-template.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';

export const VILLA_IM_PARK_KEY = 'villa-im-park';
export const VILLA_IM_PARK_COMPANY_NAME = 'Privatklinik Villa im Park';
export const VILLA_IM_PARK_COMPANY_DOMAIN = 'swissmedical.net';

const BOARD_ORIGIN = 'https://www.swissmedical.net';
const BOARD_PATH = '/de/karriere/stellenangebote';
const BOARD_URL = `${BOARD_ORIGIN}${BOARD_PATH}`;
const TARGET_HOSPITAL_LABEL = normalizeIdentity(VILLA_IM_PARK_COMPANY_NAME);
const SMARTRECRUITERS_POSTING_ORIGIN = 'https://jobs.smartrecruiters.com';
const SMARTRECRUITERS_TENANT = 'SwissMedicalNetwork1';
const BRAND_VALUE_ID = 'PKV';

function normalizeSpaceSafe(value = '') {
  return normalizeSpace(String(value || '')).normalize('NFKC');
}

function normalizeIdentity(value = '') {
  return normalizeSpaceSafe(value).toLowerCase();
}

/**
 * The SmartRecruiters brand field is still used as source-owned exclusion
 * evidence by the Swiss Medical Network umbrella crawler. This is a pure
 * classifier; this Villa im Park crawler never requests the disallowed API.
 */
export function matchesVillaImParkPosting(posting) {
  const fields = Array.isArray(posting?.customField) ? posting.customField : [];
  return fields.some((field) => (
    normalizeIdentity(field?.fieldLabel) === 'brands'
    && String(field?.valueId || '') === BRAND_VALUE_ID
  ));
}

export function isVillaImParkJob(job) {
  const key = normalizeIdentity(job?.companyKey || '');
  const company = normalizeIdentity(job?.company || '');
  const keyMatches = key === VILLA_IM_PARK_KEY;
  const companyMatches = company === TARGET_HOSPITAL_LABEL;

  // If both primary identity fields are present they must agree. URLs and the
  // shared SmartRecruiters tenant do not identify which clinic owns a job.
  if (key && !keyMatches) return false;
  if (company && !companyMatches) return false;
  return keyMatches || companyMatches;
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const { hostname, protocol, port, username, password } = new URL(rawUrl);
    if (protocol !== 'https:' || port || username || password) return false;
    const host = hostname.toLowerCase();
    return host === 'swissmedical.net'
      || host === 'www.swissmedical.net'
      || host === 'jobs.smartrecruiters.com';
  } catch {
    return false;
  }
}

function boardPageNumber(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl, BOARD_ORIGIN);
  } catch {
    return null;
  }
  if (
    url.origin !== BOARD_ORIGIN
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
  return new URL(rawUrl, BOARD_ORIGIN).toString();
}

function listingUrl(page) {
  if (!Number.isSafeInteger(page) || page < 1) {
    throw new Error('Swiss Medical Network board page must be a positive integer');
  }
  return page === 1 ? BOARD_URL : `${BOARD_URL}/page${page}`;
}

async function fetchBoardPage(page) {
  const requestedUrl = listingUrl(page);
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

function pageNumberFromItem(item, description) {
  const label = attribute(item, 'aria-label');
  const labelled = label.match(/\bPage\s+(\d+)\b/i);
  if (labelled) return Number(labelled[1]);
  const anchor = exactlyOne(elementsByTag(item, 'a'), `${description} link`);
  return pageFromHref(attribute(anchor, 'href'), description);
}

function readPager(document, requestedPage, expectedLastPage = null) {
  const navs = elementsByClass(document, 'MarkupPagerNav');
  if (navs.length > 1) throw new Error('Swiss Medical Network board has ambiguous pagination navigation');

  const pagerContainers = elementsByClass(document, 'el-pager');
  if (pagerContainers.length > 1) throw new Error('Swiss Medical Network board has ambiguous pagination containers');

  let navLastPage = null;
  let navCurrentPage = null;
  let navNextPage = null;
  if (navs.length === 1) {
    const items = elementsByTag(navs[0], 'li');
    const currentItems = items.filter((item) => (
      attribute(item, 'aria-current') === 'true' || hasClass(item, 'MarkupPagerNavOn')
    ));
    const currentItem = exactlyOne(currentItems, 'current pagination item');
    navCurrentPage = pageNumberFromItem(currentItem, 'current pagination item');

    const lastItems = items.filter((item) => hasClass(item, 'MarkupPagerNavLastNum'));
    const lastItem = exactlyOne(lastItems, 'last-page pagination item');
    navLastPage = pageNumberFromItem(lastItem, 'last-page pagination item');

    const nextItems = items.filter((item) => hasClass(item, 'MarkupPagerNavNext'));
    if (nextItems.length > 1) throw new Error('Swiss Medical Network board has duplicate next-page links');
    if (nextItems.length === 1) {
      const link = exactlyOne(elementsByTag(nextItems[0], 'a'), 'next-page link');
      navNextPage = pageFromHref(attribute(link, 'href'), 'next-page link');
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

  return { lastPage, nextPage };
}

function postingIdFromHref(rawHref) {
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
  return match[1];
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
  const id = postingIdFromHref(attribute(link, 'href'));
  return { id, title, hospital, location };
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

  const pagination = readPager(document, requestedPage, expectedLastPage);
  if (total === 0 && (cards.length !== 0 || pagination.lastPage !== 1 || pagination.nextPage !== null)) {
    throw new Error('Swiss Medical Network board zero total conflicts with cards or pagination');
  }
  return { total, pageCount: pagination.lastPage, cards };
}

async function collectCompleteBoardCensus() {
  const firstPage = parseBoardPage(await fetchBoardPage(1), 1);
  const { total, pageCount } = firstPage;
  const cards = [...firstPage.cards];

  for (let page = 2; page <= pageCount; page += 1) {
    const parsed = parseBoardPage(await fetchBoardPage(page), page, pageCount);
    if (parsed.total !== total) {
      throw new Error('Swiss Medical Network board declared total changed during pagination');
    }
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
    cards: census.cards.map(({ id, title, hospital, location }) => [id, title, hospital, location]),
  };
  return createHash('sha256').update(JSON.stringify(sourceIdentity)).digest('hex');
}

export async function fetchAllVillaImParkJobs() {
  console.log('🔍 Fetching the official Swiss Medical Network unfiltered careers board');
  console.log(`   Source: ${BOARD_URL}`);

  const first = await collectCompleteBoardCensus();
  const firstMatches = first.cards.filter((card) => normalizeIdentity(card.hospital) === TARGET_HOSPITAL_LABEL);
  if (firstMatches.length > 0) {
    throw new Error(
      `The official board lists ${firstMatches.length} Villa im Park posting(s), but this crawler has no authorized complete detail source; preserving the existing slice`,
    );
  }

  const second = await collectCompleteBoardCensus();
  const firstDigest = censusDigest(first);
  if (firstDigest !== censusDigest(second)) {
    throw new Error('Swiss Medical Network board changed between the two complete censuses; preserving the existing slice');
  }
  if (second.cards.some((card) => normalizeIdentity(card.hospital) === TARGET_HOSPITAL_LABEL)) {
    throw new Error('Villa im Park appeared during the second census; preserving the existing slice');
  }

  const evidence = `Official unfiltered Swiss Medical Network board: two complete identical censuses, ${first.total} cards across ${first.pageCount} sequential page(s), unique posting ids, no exact ${VILLA_IM_PARK_COMPANY_NAME} hospital label.`;
  console.log(`   Stable source-proven zero: ${first.total} cards across ${first.pageCount} pages; no Villa im Park hospital label`);
  return markAuthoritativeEmptySnapshot([], evidence);
}
