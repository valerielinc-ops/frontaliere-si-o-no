/**
 * `previewExternalPosting`: what the candidate sees after pasting the link of a posting, before paying.
 * POST `{ url }` with the candidate's Firebase token. Replies `{ ok, status: 'accepted', posting }` or
 * `{ ok, status: 'rejected', reason }` (every business refusal is a 200 with its reason, so the page can say it
 * in the candidate's words); 401/403/404/429 are for the call itself.
 *
 * Checks, in this order: switch on, signed-in account, address (assistedApplicationExternalPosting.js), the
 * preview allowance, a portal that needs a login, the page (readPublicPage: the one protection against internal
 * addresses, 3 redirects, 10 s, 1 MB), open, a single posting, in Switzerland, not already applied by this
 * candidate (through us, also for the catalogue's copy of the same posting). A posting of our own catalogue is
 * answered from the catalogue and keeps its id.
 */

import { db as defaultDb, verifyCaller } from './stripePublisherCore.js';
import { normalizeCandidateLinkUrl } from './lib/candidateLinks.js';
import { readPublicPage } from './assistedApplicationCandidateLinks.js';
import { fetchWorkdayPosting, htmlToText, JOB_ACTIVE_IDS_URL, JOB_DETAIL_BASE, workdayPostingApiUrl } from './assistedApplicationAiJob.js';
import { fetchActiveJobIdIndex, JOB_ID_RE } from './assistedApplicationActiveJobIndex.js';
import { classifyLiveness, classifyWorkdayLiveness, livenessPageFromHtml, postingSaysClosed } from './assistedApplicationLiveness.js';
import { ASSISTED_APPLICATIONS_COLLECTION, isAssistedApplicationOrderActive } from './assistedApplicationConstants.js';
import { acceptedConciergeApplicationFor } from './assistedApplicationCheckout.js';
import { isAutomationAgent, isCrawlerVisitorAgent } from './lib/returnVisit.js';
import {
  cleanPostingUrl, cleanText, externalPostingId, externalPostingIdentity, isLoginWallHost, isPastDate,
  isPasteLinkEnabled, jobPostingsFromHtml, postingFieldsFromJsonLd, readPostingWithModel, storeExternalPosting,
  takeExternalPreview, countryCodeOf, placeText, siteNameFromHtml,
} from './assistedApplicationExternalPosting.js';

export const EXTERNAL_PAGE_MAX_REDIRECTS = 3;
export const EXTERNAL_PAGE_TIMEOUT_MS = 10_000;
export const EXTERNAL_PAGE_MAX_BYTES = 1_000_000;
const MIN_PAGE_TEXT_CHARS = 300;
const OWN_SITE_HOSTS = new Set(['frontaliereticino.ch', 'www.frontaliereticino.ch']);
const SLUG_SHARD_COUNT = 256;
const reply = (status, body) => ({ status, body });
const rejected = (reason, extra = {}) => reply(200, { ok: true, status: 'rejected', reason, ...extra });

/**
 * Same djb2-xor as services/jobSlugShards.ts (the build writes the shards with it); the functions cannot import
 * from services/, tests/assisted-application-external-posting.test.ts pins the two together.
 */
export function jobSlugShardKeyOf(slug) {
  let hash = 5381;
  for (let index = 0; index < slug.length; index += 1) hash = ((hash * 33) ^ slug.charCodeAt(index)) >>> 0;
  return (hash % SLUG_SHARD_COUNT).toString(16).padStart(2, '0');
}

/**
 * The catalogue's copy of a posting pasted from our own site: its slug names it, the published slug map gives its
 * id and the job detail its fields. Only our own pages are known this way: the catalogue publishes no index by
 * employer address, so another site's address is read as a new posting.
 * @returns {Promise<{id:string, title:string, company:string, location:string, url:string, active:boolean|null}|null>}
 */
export async function findCatalogJobByOwnUrl(rawUrl, { fetchImpl = fetch, nowMs = Date.now() } = {}) {
  let url;
  try { url = new URL(rawUrl); } catch { return null; }
  if (!OWN_SITE_HOSTS.has(url.hostname.toLowerCase())) return null;
  const segments = url.pathname.split('/').filter(Boolean);
  const slug = segments.length >= 2 ? segments[segments.length - 1].toLowerCase() : '';
  if (!/^[a-z0-9][a-z0-9-]{2,200}$/.test(slug)) return null;
  const json = async (address) => {
    const response = await fetchImpl(address, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8_000) });
    if (!response?.ok) return null;
    const data = await response.json();
    return data && typeof data === 'object' ? data : null;
  };
  try {
    const shard = await json(`https://cdn.frontaliereticino.ch/data/jobs-slug-map/${jobSlugShardKeyOf(slug)}.json`);
    const id = String(shard?.[slug]?._id || '');
    if (!JOB_ID_RE.test(id)) return null;
    const detail = await json(`${JOB_DETAIL_BASE}/${encodeURIComponent(id)}.json`);
    if (!detail) return null;
    const titles = detail.titleByLocale && typeof detail.titleByLocale === 'object' ? detail.titleByLocale : {};
    const title = cleanText(titles.it || titles.en || titles.de || titles.fr || Object.values(titles)[0] || detail.sourceTitle || detail.title, 300);
    const organization = detail.hiringOrganization;
    const company = cleanText(detail.company || (typeof organization === 'string' ? organization : organization?.name), 200);
    const address = cleanText(detail.applyUrl || detail.url, 500);
    if (!title || !company || !address) return null;
    const activeIds = await fetchActiveJobIdIndex(JOB_ACTIVE_IDS_URL, { fetchImpl, nowMs });
    return {
      id, title, company, url: address,
      location: placeText([detail.addressLocality, detail.addressRegion], 200),
      active: activeIds ? activeIds.has(id) : null,
    };
  } catch {
    return null;
  }
}

/** An order of this candidate that is worked on (or paid) for the same posting. */
export async function candidateAlreadyApplied({ db, userId, identities, jobIds, jobUrl = '' }) {
  const wantedIdentities = new Set(identities.filter(Boolean));
  const wantedIds = new Set(jobIds.filter(Boolean));
  const snapshot = await db.collection(ASSISTED_APPLICATIONS_COLLECTION).where('userId', '==', userId).get();
  for (const doc of snapshot.docs || []) {
    const order = doc.data() || {};
    if (order.userId !== userId || !isAssistedApplicationOrderActive(order)) continue;
    if (wantedIds.has(String(order.jobId || '')) || wantedIdentities.has(externalPostingIdentity(order.jobUrl))) return true;
  }
  return Boolean(await acceptedConciergeApplicationFor({ firestore: db, userId, jobId: [...wantedIds][0] || '', jobUrl }));
}

const GONE_STATUSES = new Set([404, 410]);
// 401 and LinkedIn's 999 ask for a sign-in. A 403 is more often a site's automatic block of a visitor it does not
// know (Umantis answers every server so): the candidate is not asked for an account the page may not need.
const LOGIN_STATUSES = new Set([401, 999]);

/** Why the page could not be read, in the candidate's terms. */
function readFailureReason(error) {
  if (error?.code === 'link_page_blocked') return 'blocked';
  if (error?.code === 'link_page_not_public') return 'not_public';
  if (GONE_STATUSES.has(error?.status)) return 'closed';
  if (LOGIN_STATUSES.has(error?.status)) return 'login_required';
  return 'unreadable';
}

/** Open / not closed, from the page and the posting's own closing date. */
function stateOfPage({ html, status, requestedUrl, finalUrl, validThrough, nowMs }) {
  const page = classifyLiveness({
    status, requestedUrl, finalUrl, ...livenessPageFromHtml(html),
  });
  if (isPastDate(validThrough, nowMs) || postingSaysClosed({ page })) return { closed: true, page };
  return { closed: false, page, open: page.result === 'active' || (Boolean(validThrough) && !isPastDate(validThrough, nowMs)) };
}

/** The tenant of a Workday address as a name to read: «acme-retail» is «Acme Retail». */
function readableWorkdayTenant(url) {
  const tenant = decodeURIComponent(new URL(workdayPostingApiUrl(url)).pathname.split('/')[3] || '');
  return tenant.split(/[-_\s]+/).filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');
}

/**
 * A Workday posting by what Workday's own JSON says of it: its page is an empty shell, so the page tells nothing.
 * null when the address is not a Workday posting or the JSON says nothing (the page is then read as for any site).
 * @returns {Promise<{gone:boolean, fields?:object, page?:object}|null>}
 */
async function readWorkdayPosting(url, { fetchImpl, resolve }) {
  if (!workdayPostingApiUrl(url)) return null;
  const posting = await fetchWorkdayPosting(fetchImpl, url, resolve).catch(() => null);
  const page = classifyWorkdayLiveness(posting);
  if (!posting || !page) return null;
  if (posting.gone) return { gone: true, page };
  const info = posting.info || {};
  const country = info.country && typeof info.country === 'object' ? (info.country.alpha2Code || info.country.descriptor) : info.country;
  let location = placeText([info.location], 200);
  // Workday's «Zurich, Switzerland»: a place that names its country says it, when the country field is empty.
  const namesSwitzerland = (place) => String(place).split(/\s+[-–—]\s+|[,|]/).some((part) => countryCodeOf(part) === 'CH');
  let code = countryCodeOf(country) || (namesSwitzerland(location) ? 'CH' : '');
  if (code !== 'CH') {
    // A posting open in several places, one of them in Switzerland, is Swiss: that place is the one shown.
    const swiss = (Array.isArray(info.additionalLocations) ? info.additionalLocations : []).map((place) => placeText([place], 200)).find(namesSwitzerland);
    if (swiss) { location = swiss; code = 'CH'; }
  }
  return {
    gone: false,
    page,
    fields: {
      title: cleanText(info.title, 300),
      company: cleanText(posting.organization, 200) || readableWorkdayTenant(url),
      location,
      country: code,
      validThrough: '',
    },
  };
}

/**
 * @param {object} req
 * @param {object} [deps] injected for tests
 */
export async function handlePreviewExternalPosting(req, deps = {}) {
  const {
    db = defaultDb, verify = verifyCaller, readFlag = isPasteLinkEnabled, readPage = readPublicPage,
    generate = null, findCatalogJob = findCatalogJobByOwnUrl, now = Date.now, fetchImpl = fetch, resolve,
  } = deps;
  if (req.method !== 'POST') return reply(405, { ok: false, error: 'method_not_allowed' });
  if (!(await readFlag())) return reply(404, { ok: false, error: 'paste_link_unavailable' });
  const userAgent = typeof req?.get === 'function' ? req.get('user-agent') : req?.headers?.['user-agent'];
  if (isCrawlerVisitorAgent(String(userAgent || '')) || isAutomationAgent(String(userAgent || ''))) {
    return reply(403, { ok: false, error: 'automation_not_allowed' });
  }
  const decoded = await verify(req);
  const userId = String(decoded?.uid || '');
  if (!userId) return reply(401, { ok: false, error: 'unauthenticated' });
  // An anonymous visitor costs a page read and a model call: the preview is for a signed-in account.
  if (decoded?.firebase?.sign_in_provider === 'anonymous') return reply(403, { ok: false, error: 'sign_in_required' });

  const nowMs = now();
  const normalized = normalizeCandidateLinkUrl(req.body?.url, { maxLength: 500 });
  if (!normalized.url) return rejected(['empty', 'invalid'].includes(normalized.error) ? 'invalid_link' : normalized.error);
  const pastedUrl = cleanPostingUrl(normalized.url);
  if (!pastedUrl || isLoginWallHost(new URL(pastedUrl).hostname)) return rejected('login_required');

  const firestore = db();
  const allowance = await takeExternalPreview({ db: firestore, userId, nowMs });
  if (!allowance.ok) return reply(429, { ok: false, error: 'too_many_requests', retryAfterMs: allowance.retryAfterMs });

  // Our own catalogue first: the posting is already known, its id is kept and nothing is read from the web.
  const catalog = await findCatalogJob(pastedUrl, { fetchImpl, nowMs });
  if (catalog) {
    if (catalog.active === false) return rejected('closed');
    if (await candidateAlreadyApplied({
      db: firestore, userId, identities: [externalPostingIdentity(catalog.url), externalPostingIdentity(pastedUrl)], jobIds: [catalog.id],
      jobUrl: catalog.url,
    })) return rejected('already_applied');
    return reply(200, { ok: true, status: 'accepted', posting: {
      source: 'catalog', jobId: catalog.id, jobUrl: catalog.url, title: catalog.title, company: catalog.company,
      location: catalog.location, state: catalog.active ? 'open' : 'not_closed',
    } });
  }

  // A page of our own site that the catalogue does not know is no posting to buy: it is not read as one.
  if (OWN_SITE_HOSTS.has(new URL(pastedUrl).hostname.toLowerCase())) return rejected('unreadable');

  // A Workday page is an empty shell: its own JSON is read first, through the same guarded fetch (its address is
  // derived, only Workday's hosts, every redirect checked). Without an answer the page is read like any other.
  const workday = await readWorkdayPosting(pastedUrl, { fetchImpl, resolve });
  let finalUrl;
  let fields;
  let readBy;
  let state;
  let siteName = '';
  if (workday) {
    finalUrl = cleanPostingUrl(pastedUrl) || pastedUrl;
    if (workday.gone || postingSaysClosed({ page: workday.page })) return rejected('closed');
    fields = workday.fields;
    readBy = 'workday';
    state = { open: workday.page.result === 'active' };
  } else {
    let page;
    try {
      page = await readPage(pastedUrl, {
        retryBlocked: true,
        maxRedirects: EXTERNAL_PAGE_MAX_REDIRECTS, maxBytes: EXTERNAL_PAGE_MAX_BYTES,
        signal: AbortSignal.timeout(EXTERNAL_PAGE_TIMEOUT_MS),
      });
    } catch (error) {
      return rejected(readFailureReason(error));
    }
    finalUrl = cleanPostingUrl(page.finalUrl) || pastedUrl;
    if (isLoginWallHost(new URL(finalUrl).hostname)) return rejected('login_required');
    if (finalUrl.length > 500) return rejected('too_long');
    siteName = siteNameFromHtml(page.html);

    // One posting, from its JSON-LD or, without it, from a model that may only copy what the page says.
    const { postings, hasItemList } = jobPostingsFromHtml(page.html);
    if (postings.length > 1 || (hasItemList && postings.length !== 1)) return rejected('list_page');
    if (postings.length === 1) {
      fields = postingFieldsFromJsonLd(postings[0]);
      readBy = 'json_ld';
    } else {
      const pageText = htmlToText(page.html);
      if (pageText.replace(/\s+/g, ' ').length < MIN_PAGE_TEXT_CHARS) return rejected('unreadable');
      let generator = generate;
      if (!generator) generator = (await import('./geminiGenerate.js')).generateServerText;
      const read = await readPostingWithModel({ pageText, url: finalUrl, generate: generator });
      if (!read) return rejected('unreadable');
      if (read.kind === 'other') return rejected('not_a_posting');
      if (read.kind === 'list') return rejected('list_page');
      if (read.closed) return rejected('closed');
      fields = { title: read.title, company: read.company, location: read.location, country: read.country, validThrough: '' };
      readBy = 'ai';
    }
    state = stateOfPage({
      html: page.html, status: 200, requestedUrl: pastedUrl, finalUrl, validThrough: fields.validThrough, nowMs,
    });
    if (state.closed) return rejected('closed');
    if (state.page.code === 'listing_page') return rejected('list_page');
  }
  if (!fields.title) return rejected('unreadable');
  // An employer the page does not name is the site's own name (og:site_name, else the host): the daily limit per
  // employer then holds per site.
  const host = new URL(finalUrl).hostname.replace(/^www\./, '');
  const company = fields.company || siteName || host;

  const country = countryCodeOf(fields.country);
  if (country && country !== 'CH') return rejected('not_switzerland');
  if (!country && !host.endsWith('.ch')) return rejected('country_unknown');

  const identity = externalPostingIdentity(finalUrl);
  const jobId = externalPostingId(identity);
  if (await candidateAlreadyApplied({
    db: firestore, userId, identities: [identity, externalPostingIdentity(pastedUrl)], jobIds: [jobId], jobUrl: finalUrl,
  })) return rejected('already_applied');

  const posting = {
    jobId, jobUrl: finalUrl, title: fields.title, company, location: fields.location, readBy, validThrough: fields.validThrough,
  };
  const kept = await storeExternalPosting({ db: firestore, userId, posting, nowMs });
  return reply(200, { ok: true, status: 'accepted', posting: {
    source: 'external', jobId, jobUrl: finalUrl, title: posting.title, company, location: posting.location,
    state: state.open ? 'open' : 'not_closed', host, expiresAtMs: kept.expiresAtMs,
  } });
}
