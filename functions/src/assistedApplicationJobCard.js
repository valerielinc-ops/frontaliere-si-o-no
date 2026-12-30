/**
 * Presentation metadata for assisted-application email cards.
 *
 * New orders persist these fields at checkout. Older orders and new concierge
 * proposals can fill the same fields from the public job-detail dataset and
 * stable CDN logo paths without writing presentation data back to Firestore.
 */

import { JOB_ID_RE } from './assistedApplicationActiveJobIndex.js';
import { candidateJobIdentityUrl } from './candidateProposalLink.js';
import { isExternalPostingId } from './lib/externalPostingId.js';

const JOB_DETAIL_BASE = 'https://cdn.frontaliereticino.ch/data/job-detail';
const LOGO_BASE = 'https://cdn.frontaliereticino.ch';
const COMPANY_KEY_RE = /^[a-z0-9][a-z0-9-]{0,119}$/i;
const LOGO_PATHS = [
  '/images/brands/{key}.svg',
  '/images/brands/{key}.png',
  '/images/brands/{key}.jpg',
  '/images/brands/{key}.jpeg',
  '/images/brands/{key}.webp',
  '/images/logos/{key}.svg',
  '/images/logos/{key}.png',
  '/images/logos/{key}.jpg',
];
const FETCH_TIMEOUT_MS = 4000;

const logoLookupCache = new Map();

function timeoutSignal() {
  try {
    return typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(FETCH_TIMEOUT_MS) : undefined;
  } catch {
    return undefined;
  }
}

function safeCompanyKey(order) {
  const value = String(order?.companyKey || order?.companyId || '').trim();
  if (COMPANY_KEY_RE.test(value)) return value.toLowerCase();
  if (/[./\\]/.test(value)) return '';
  const companyName = String(order?.companyName || '').trim();
  if (value && value.toLowerCase() !== companyName.toLowerCase()) return '';
  const slug = companyName.toLowerCase().normalize('NFC')
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return COMPANY_KEY_RE.test(slug) ? slug : '';
}

function finitePositiveNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 && number <= 1_000_000_000 ? number : null;
}

function boundedText(value, max) {
  const result = String(value ?? '').replace(/\s+/g, ' ').trim();
  return result && result.length <= max ? result : '';
}

function isHttpsUrl(value) {
  try {
    return new URL(String(value || '')).protocol === 'https:';
  } catch {
    return false;
  }
}

function normalizedBaseSalary(value) {
  if (!value || typeof value !== 'object') return null;
  const rawValue = value.value && typeof value.value === 'object' ? value.value : value;
  const minValue = finitePositiveNumber(rawValue.minValue);
  const maxValue = finitePositiveNumber(rawValue.maxValue);
  if (!minValue && !maxValue) return null;
  const result = { value: {} };
  if (minValue) result.value.minValue = minValue;
  if (maxValue) result.value.maxValue = maxValue;
  const unitText = boundedText(rawValue.unitText, 20);
  const currency = boundedText(value.currency || rawValue.currency, 5).toUpperCase();
  if (unitText) result.value.unitText = unitText;
  if (currency) result.currency = currency;
  return result;
}

/**
 * The published job detail: `{ detail }`, or `{ detail: null }` when the job has none (no id, 404/410,
 * not an object). A network failure, a timeout or a server error throws: it says nothing of the job.
 */
async function readJobDetail(order, fetchImpl) {
  const jobId = String(order?.jobId || '').trim();
  // A posting pasted as a link has no published detail: nothing to ask the CDN.
  if (!JOB_ID_RE.test(jobId) || isExternalPostingId(jobId)) return { detail: null };
  const response = await fetchImpl(`${JOB_DETAIL_BASE}/${encodeURIComponent(jobId)}.json`, {
    headers: { Accept: 'application/json' },
    signal: timeoutSignal(),
  });
  if (!response?.ok) {
    if ([404, 410].includes(Number(response?.status))) return { detail: null };
    throw new Error(`job_detail_unavailable:${response?.status ?? 'no_response'}`);
  }
  const data = await response.json();
  return { detail: data && typeof data === 'object' ? data : null };
}

async function fetchJobDetail(order, fetchImpl) {
  try {
    return (await readJobDetail(order, fetchImpl)).detail;
  } catch {
    return null;
  }
}

export async function readAssistedPublicJob({ jobId, jobUrl, fetchImpl = fetch, allowPublicListingUrlMatch = false }) {
  const identity = candidateJobIdentityUrl(jobUrl);
  if (!identity) return null;
  const { detail } = await readJobDetail({ jobId }, fetchImpl);
  const urlMatches = allowPublicListingUrlMatch === true
    ? [detail?.applyUrl, detail?.url].some((url) => candidateJobIdentityUrl(url) === identity)
    : candidateJobIdentityUrl(detail?.applyUrl || detail?.url) === identity;
  if (String(detail?.publicListing?.jobId || '') !== String(jobId || '') || !urlMatches) return null;
  return detail;
}

export async function readAssistedJobListingPath(jobId, locale, jobUrl, fetchImpl = fetch) {
  try {
    const detail = await readAssistedPublicJob({ jobId, jobUrl, fetchImpl });
    const paths = detail?.publicListing?.paths;
    return Object.hasOwn(paths || {}, locale) ? paths[locale] : null;
  } catch {
    return null;
  }
}

async function resolveCompanyLogo(order, fetchImpl) {
  const key = safeCompanyKey(order);
  if (!key) return '';
  if (!logoLookupCache.has(key)) {
    const lookup = (async () => {
      const candidates = LOGO_PATHS.map((path) => `${LOGO_BASE}${path.replace('{key}', encodeURIComponent(key))}`);
      const available = await Promise.all(candidates.map(async (url) => {
        try {
          const response = await fetchImpl(url, { method: 'HEAD', signal: timeoutSignal() });
          return Boolean(response?.ok);
        } catch {
          return false;
        }
      }));
      return candidates[available.findIndex(Boolean)] || '';
    })();
    logoLookupCache.set(key, lookup);
  }
  return logoLookupCache.get(key);
}

/** Resolve a verified company logo for email cards without fetching job details. */
export async function resolveAssistedCompanyLogo(order, fetchImpl = fetch) {
  try {
    return await resolveCompanyLogo(order, fetchImpl);
  } catch {
    return '';
  }
}

function detailSalaryFields(detail) {
  const baseSalary = normalizedBaseSalary(detail?.baseSalary);
  const min = finitePositiveNumber(detail?.salaryMin) || finitePositiveNumber(baseSalary?.value?.minValue);
  const max = finitePositiveNumber(detail?.salaryMax) || finitePositiveNumber(baseSalary?.value?.maxValue);
  return { baseSalary, min, max };
}

/** Enrich one order without writing anything back to Firestore. */
export async function enrichAssistedApplicationOrder(order, { fetchImpl = fetch } = {}) {
  if (!order || typeof order !== 'object') return order;
  const needsDetail = !order.location || !order.canton || !order.contract
    || !order.baseSalary || !order.salaryMin || !order.salaryMax
    || !order.salaryCurrency || !order.postedDate || !order.firstSeenAt;
  const needsLogo = !isHttpsUrl(order.companyLogo);
  if (!needsDetail && !needsLogo) return order;

  const [detail, logoUrl] = await Promise.all([
    needsDetail ? fetchJobDetail(order, fetchImpl) : null,
    needsLogo ? resolveCompanyLogo(order, fetchImpl) : '',
  ]);
  if (!detail && !logoUrl) return order;

  const enriched = { ...order };
  if (logoUrl && !isHttpsUrl(enriched.companyLogo)) enriched.companyLogo = logoUrl;
  const location = boundedText(detail?.addressLocality || detail?.location, 200);
  const canton = boundedText(detail?.addressRegion || detail?.canton, 80);
  if (!enriched.companyKey && safeCompanyKey(order)) enriched.companyKey = safeCompanyKey(order);
  if (!enriched.location && location) enriched.location = location;
  if (!enriched.canton && canton) enriched.canton = canton;
  if (!enriched.contract && detail?.employmentType) enriched.contract = boundedText(detail.employmentType, 80);

  const salary = detailSalaryFields(detail);
  if (!enriched.baseSalary && salary.baseSalary) enriched.baseSalary = salary.baseSalary;
  if (!enriched.salaryMin && salary.min) enriched.salaryMin = salary.min;
  if (!enriched.salaryMax && salary.max) enriched.salaryMax = salary.max;
  if (!enriched.salaryCurrency && salary.baseSalary?.currency) enriched.salaryCurrency = salary.baseSalary.currency;
  if (!enriched.postedDate && detail?.postedDate) enriched.postedDate = boundedText(detail.postedDate, 40);
  if (!enriched.firstSeenAt && detail?.firstSeenAt) enriched.firstSeenAt = boundedText(detail.firstSeenAt, 40);
  if (!enriched.sector && detail?.sector) enriched.sector = boundedText(detail.sector, 100);
  return enriched;
}

/**
 * The salary estimate of the order's job, to store on an order that has none
 * (concierge applications, older checkouts): the platform answers the salary
 * expectation with its maximum (owner decision 2026-11-09). null when the
 * published job has no estimate.
 */
export async function orderSalaryEstimatePatch(order, { fetchImpl = fetch, strict = false } = {}) {
  if (!order || typeof order !== 'object' || finitePositiveNumber(order.salaryMax)) return null;
  // strict: a transient failure throws, so the caller can retry instead of recording «no estimate».
  const detail = strict ? (await readJobDetail(order, fetchImpl)).detail : await fetchJobDetail(order, fetchImpl);
  const salary = detailSalaryFields(detail);
  if (!salary.max) return null;
  return {
    salaryMax: salary.max,
    ...(salary.min ? { salaryMin: salary.min } : {}),
    ...(salary.baseSalary ? { baseSalary: salary.baseSalary } : {}),
    ...(salary.baseSalary?.currency ? { salaryCurrency: salary.baseSalary.currency } : {}),
    salarySource: order.salarySource || 'estimated',
  };
}

/**
 * Invariant of every order (owner decision 2026-11-09): an order of a published
 * job carries the job's salary estimate, whatever created it (checkout, an
 * accepted concierge proposal, the owner). Called by the order's write trigger;
 * an order whose job has no estimate is marked checked so the trigger does not
 * fetch again on each write.
 * @param {{order:object, write:(patch:object)=>Promise<unknown>, fetchImpl?:typeof fetch, nowMs?:number}} input
 * @returns {Promise<'estimated'|'unavailable'|null>}
 */
export async function ensureOrderSalaryEstimate({ order, write, fetchImpl = fetch, nowMs = Date.now() }) {
  if (!order || typeof order !== 'object' || !JOB_ID_RE.test(String(order.jobId || '').trim())
    || isExternalPostingId(order.jobId)) return null;
  if (finitePositiveNumber(order.salaryMax) || order.salaryEstimateCheckedAt) return null;
  // A network or server failure throws before anything is written: the order stays retryable.
  const patch = await orderSalaryEstimatePatch(order, { fetchImpl, strict: true });
  await write(patch ? { ...patch, salaryEstimateCheckedAt: nowMs } : { salaryEstimateCheckedAt: nowMs });
  return patch ? 'estimated' : 'unavailable';
}

/**
 * The order as the automation must read it: with the salary estimate just written, not the snapshot the
 * trigger received before the write.
 * @returns {Promise<{order:object, salary:'estimated'|'unavailable'|null}>}
 */
export async function orderWithSalaryEstimate({ order, write, fetchImpl = fetch, nowMs = Date.now() }) {
  let written = {};
  const salary = await ensureOrderSalaryEstimate({
    order, fetchImpl, nowMs,
    write: async (patch) => { await write(patch); written = { ...written, ...patch }; },
  });
  return { order: { ...(order || {}), ...written }, salary };
}

const SITE_ORIGIN = 'https://frontaliereticino.ch';
const JOB_BOARD_ROOT_BY_LOCALE = {
  it: '/cerca-lavoro-ticino/', // cathedral-allow: fallback site job-board root for published detail URL
  en: '/en/find-jobs-ticino/', // cathedral-allow: fallback site job-board root for published detail URL
  de: '/de/jobs-tessin/', // cathedral-allow: fallback site job-board root for published detail URL
  fr: '/fr/trouver-emploi-tessin/', // cathedral-allow: fallback site job-board root for published detail URL
};
const siteJobUrlCache = new Map();

/**
 * Resolve our own site's published job URL (`https://frontaliereticino.ch/...`) for an indexed `jobId`.
 * Returns `''` when the job has no published detail JSON or no site path. Cached per `(jobId, locale)`.
 */
export async function readAssistedSiteJobUrl({ jobId, locale = 'it', fetchImpl = fetch } = {}) {
  const cleanId = String(jobId || '').trim();
  const cleanLocale = Object.hasOwn(JOB_BOARD_ROOT_BY_LOCALE, locale) ? locale : 'it';
  if (!JOB_ID_RE.test(cleanId) || isExternalPostingId(cleanId)) return '';
  const cacheKey = `${cleanId}:${cleanLocale}`;
  if (fetchImpl === fetch && siteJobUrlCache.has(cacheKey)) {
    return siteJobUrlCache.get(cacheKey);
  }
  const resolveUrl = async () => {
    try {
      const { detail } = await readJobDetail({ jobId: cleanId }, fetchImpl);
      if (!detail) return '';
      const paths = detail.publicListing?.paths;
      const rawPath = (paths && typeof paths === 'object'
        && (paths[cleanLocale] || paths.it || Object.values(paths).find((p) => typeof p === 'string' && p.startsWith('/')))) || '';
      if (typeof rawPath === 'string' && rawPath.startsWith('/')) {
        return `${SITE_ORIGIN}${rawPath}`;
      }
      const slug = detail.slugByLocale?.[cleanLocale] || detail.slugByLocale?.it || detail.slug;
      if (typeof slug === 'string' && /^[a-z0-9][a-z0-9-]{0,200}$/i.test(slug.trim())) {
        return `${SITE_ORIGIN}${JOB_BOARD_ROOT_BY_LOCALE[cleanLocale]}${slug.trim()}/`;
      }
      return '';
    } catch {
      return '';
    }
  };
  if (fetchImpl !== fetch) return resolveUrl();
  const pending = resolveUrl().then((url) => {
    if (!url) siteJobUrlCache.delete(cacheKey);
    return url;
  });
  if (siteJobUrlCache.size >= 500) siteJobUrlCache.clear();
  siteJobUrlCache.set(cacheKey, pending);
  return pending;
}

export async function enrichAssistedApplicationOrders(orders, options = {}) {
  const list = Array.isArray(orders) ? orders : [];
  return Promise.all(list.map((order) => enrichAssistedApplicationOrder(order, options)));
}
