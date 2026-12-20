/**
 * The job posting behind an assisted-application order, as the AI draft sees it.
 *
 * The order only stores jobId/jobUrl/company/title. The full posting is the
 * published per-job detail file (`/data/job-detail/{id}.json`, the same file
 * the SPA lazy-loads), read over HTTP like every other site consumer; the
 * employer page is a fallback for postings that left the dataset.
 *
 * `classifyApplicationChannel` tells the operator HOW the application goes
 * out: an e-mail address the posting itself publishes, or the ATS portal
 * behind the apply link (Workday, SuccessFactors, Umantis…), which decides
 * whether the form needs an account and which quirks to expect.
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ACTIVE_JOB_IDS_FILE_NAME, JOB_ID_RE } from './assistedApplicationActiveJobIndex.js';
import { guardPosting } from './lib/postingGuard.js';
import { isPostingDocumentUrl } from './lib/postingDocumentUrl.js';
import { isExternalPostingId } from './lib/externalPostingId.js';
import { successFactorsModuleIdentity } from './lib/successFactorsRouteIdentity.js';

export const JOB_DATA_BASE = 'https://cdn.frontaliereticino.ch/data';
export const JOB_DETAIL_BASE = `${JOB_DATA_BASE}/job-detail`;
export const JOB_ACTIVE_IDS_URL = `${JOB_DATA_BASE}/${ACTIVE_JOB_IDS_FILE_NAME}`;
const FETCH_TIMEOUT_MS = 12_000;
const MAX_POSTING_CHARS = 14_000;
const MAX_PAGE_BYTES = 1_500_000;
const MAX_REDIRECTS = 3;
const JOB_ROOM_API_BASE = 'https://www.job-room.ch/jobadservice/api/jobAdvertisements';
const JOB_ROOM_HOSTS = new Set(['job-room.ch', 'arbeit.swiss', 'travail.swiss', 'lavoro.swiss', 'work.swiss']);
const JOB_ROOM_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JOB_ROOM_JOB_ID_RE = /^seco-jobroom-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function clean(value, max = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Only public https hosts: the fallback must never reach internal addresses. */
export function isFetchablePublicUrl(value) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host.includes('.') || isIP(host)) return false;
  return !/(^|\.)(localhost|local|internal|intranet|lan|home|corp)$/.test(host)
    && !host.endsWith('.goog')
    && host !== 'metadata.google.internal';
}

/** True for loopback, private, link-local, CGNAT and unique-local addresses. */
export function isPrivateAddress(address) {
  const value = String(address || '').toLowerCase();
  if (isIP(value) === 4) {
    const [a, b] = value.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (isIP(value) === 6) {
    if (value === '::' || value === '::1') return true;
    if (value.startsWith('::ffff:')) return isPrivateAddress(value.slice(7));
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(value);
  }
  return true;
}

/** The URL is public https AND every address its host resolves to is public. */
export async function resolvesToPublicHost(value, resolve = lookup) {
  if (!isFetchablePublicUrl(value)) return false;
  try {
    const addresses = await resolve(new URL(value).hostname, { all: true });
    return addresses.length > 0 && addresses.every((entry) => !isPrivateAddress(entry.address));
  } catch {
    return false;
  }
}

export function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|ul|ol|h[1-6]|tr|section|article)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isJobRoomHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return [...JOB_ROOM_HOSTS].some(domain => host === domain || host.endsWith(`.${domain}`));
}

function sourceTitleFromHtml(html) {
  const matches = [...String(html || '').slice(0, MAX_PAGE_BYTES).matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/gi)]
    .slice(0, 3)
    .map(([, content]) => clean(htmlToText(content), 300))
    .filter(Boolean);
  const distinct = [...new Set(matches)];
  return distinct.length === 1 && distinct[0].length >= 3 ? distinct[0] : '';
}

async function fetchWithTimeout(fetchImpl, url, init = {}) {
  return fetchImpl(url, {
    redirect: 'follow',
    ...init,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { 'User-Agent': 'FrontaliereTicino-AssistedApplication/1.0', ...(init.headers || {}) },
  });
}

/**
 * GET an employer page (the order's jobUrl comes from the browser at
 * checkout): redirects are followed by hand and every hop is re-validated.
 */
export async function fetchPublicPage(fetchImpl, startUrl, resolve = lookup, { accept = 'text/html' } = {}) {
  let url = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!(await resolvesToPublicHost(url, resolve))) return null;
    const response = await fetchWithTimeout(fetchImpl, url, { redirect: 'manual', headers: { Accept: accept } });
    const location = response.headers?.get?.('location');
    if (response.status >= 300 && response.status < 400 && location) {
      url = new URL(location, url).toString();
      continue;
    }
    return response;
  }
  return null;
}

// ── Workday ────────────────────────────────────────────────────────────────

// The tenant as the first label of the host, on either of Workday's two domains (the channel's own pattern,
// PORTALS, admits both), with or without the data centre («wd3»).
const WORKDAY_TENANT_HOST_RE = /^([a-z0-9-]+)\.(?:wd\d+\.)?(?:myworkdayjobs|myworkdaysite)\.com$/;
const WORKDAY_SITE_HOST_RE = /^wd\d+\.myworkdaysite\.com$/;
const WORKDAY_LOCALE_RE = /^[a-z]{2}[-_][a-z]{2}$/i;
const WORKDAY_TENANT_RE = /^[a-z0-9_-]+$/i;

/**
 * The JSON address of a Workday posting, the one its career site reads itself.
 * Workday serves a career site under two names (both read on 2026-10-07):
 *   https://{tenant}.wdN.myworkdayjobs.com/[{locale}/]{site}/job/{…}
 *   https://wdN.myworkdaysite.com/[{locale}/]recruiting/{tenant}/{site}/job/{…}
 * and the JSON of both at https://{host}/wday/cxs/{tenant}/{site}/job/{…}.
 * A host that names the tenant on myworkdaysite.com is read like the first
 * (review of #12225): an address Workday does not serve answers nothing
 * fetchWorkdayPosting reads, and the page is then read as before.
 * '' for any other address.
 */
export function workdayPostingApiUrl(value) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch {
    return '';
  }
  if (url.protocol !== 'https:') return '';
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);
  if (WORKDAY_LOCALE_RE.test(parts[0] || '')) parts.shift();
  let tenant = '';
  if (WORKDAY_SITE_HOST_RE.test(host)) {
    // wdN.myworkdaysite.com names the tenant in the path, after «recruiting».
    if (parts[0] !== 'recruiting' || !WORKDAY_TENANT_RE.test(parts[1] || '')) return '';
    tenant = parts[1];
    parts.splice(0, 2);
  } else {
    tenant = WORKDAY_TENANT_HOST_RE.exec(host)?.[1] || '';
  }
  if (!tenant) return '';
  // The apply steps of a posting («…/apply», «…/apply/applyManually») are not part of its address.
  const apply = parts.indexOf('apply', 3);
  const posting = apply === -1 ? parts : parts.slice(0, apply);
  if (posting.length < 3 || posting[1] !== 'job') return '';
  return `${url.origin}/wday/cxs/${tenant}/${posting[0]}/${posting.slice(1).join('/')}`;
}

/**
 * What Workday itself says of a posting. Its page is an empty shell filled by
 * script: no text, no apply control, and HTTP 200 even for a posting that is
 * gone, so the page alone tells nothing (a real order, 2026-10-07: an open
 * posting read «expired, insufficient content»). The JSON does:
 *   - `{gone: false, info}`: the posting (`jobPostingInfo`: jobDescription,
 *     canApply, posted, startDate, location…);
 *   - `{gone: true, info: null}`: Workday answers that it does not exist (HTTP
 *     404, its error «not found: Job_Posting_Anchor_ID»), or refuses it (HTTP
 *     403) while the tenant's own search lists the requisition no more
 *     (workdayPostingUnlisted);
 *   - null: not a Workday posting, or an answer this cannot read. The caller
 *     then knows nothing more than before.
 */
export async function fetchWorkdayPosting(fetchImpl, postingUrl, resolve = lookup) {
  const api = workdayPostingApiUrl(postingUrl);
  if (!api) return null;
  const response = await fetchPublicPage(fetchImpl, api, resolve, { accept: 'application/json' });
  if (!response) return null;
  const body = await response.json().catch(() => null);
  if (response.status === 200 && body?.jobPostingInfo && typeof body.jobPostingInfo === 'object') {
    // `organization`: the employer as Workday names it for this posting (its legal entity), where the page shows a brand.
    return { gone: false, info: body.jobPostingInfo, organization: clean(body.hiringOrganization?.name, 200) };
  }
  if (response.status === 404 && /Job_Posting_Anchor_ID/.test(String(body?.message || ''))) return { gone: true, info: null };
  if (response.status === 403 && (await workdayPostingUnlisted(fetchImpl, api, resolve).catch(() => false))) return { gone: true, info: null };
  return null;
}

/**
 * A posting Workday took off its career site: its JSON answers 403 «permission denied» (a real order,
 * 2026-10-08: an apprenticeship withdrawn while the candidate was awaited). The 403 alone could be a tenant
 * refusing this client, so the tenant's own search settles it: it answers this client, and lists the
 * requisition under no address. A requisition published again under another address is not withdrawn.
 * @returns {Promise<boolean>} true: withdrawn. false: still listed, or the search did not answer (nothing known)
 */
async function workdayPostingUnlisted(fetchImpl, api, resolve) {
  const url = new URL(api);
  const segment = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
  // «…--a-_JR06989»: the requisition closes the address, after its last underscore.
  const token = segment.includes('_') ? segment.slice(segment.lastIndexOf('_') + 1).toLowerCase() : '';
  if (!/\d{3,}/.test(token)) return false;
  // «JR04622-1» is the same requisition published a second time: the search indexes «JR04622».
  const requisition = token.replace(/-\d{1,2}$/, '');
  const searchUrl = `${url.origin}${url.pathname.replace(/\/job\/.*$/, '/jobs')}`;
  if (!(await resolvesToPublicHost(searchUrl, resolve))) return false;
  for (const searchText of new Set([token, requisition])) {
    const response = await fetchWithTimeout(fetchImpl, searchUrl, {
      method: 'POST',
      redirect: 'manual',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ appliedFacets: {}, limit: 20, offset: 0, searchText }),
    });
    const body = response.status === 200 ? await response.json().catch(() => null) : null;
    if (!Array.isArray(body?.jobPostings)) return false;
    const listed = body.jobPostings.some((job) => {
      const path = String(job?.externalPath || '').toLowerCase();
      const ids = (Array.isArray(job?.bulletFields) ? job.bulletFields : []).map((id) => String(id).toLowerCase());
      return ids.includes(requisition) || path.endsWith(`_${token}`) || path.endsWith(`_${requisition}`) || path.includes(`_${requisition}-`);
    });
    if (listed) return false;
  }
  return true;
}

// ── Known portals & ATS ───────────────────────────────────────────────────

const PORTALS = [
  { id: 'workday', label: 'Workday', re: /(^|\.)(myworkdayjobs\.com|myworkdaysite\.com|workday\.com)$/, account: true },
  { id: 'successfactors', label: 'SAP SuccessFactors', re: /(^|\.)(successfactors\.(com|eu)|sapsf\.(com|eu)|jobs\.sap\.com)$/, account: true },
  { id: 'umantis', label: 'Abacus Umantis', re: /(^|\.)umantis\.com$/, account: false },
  { id: 'refline', label: 'Refline', re: /(^|\.)refline\.ch$/, account: false },
  { id: 'smartrecruiters', label: 'SmartRecruiters', re: /(^|\.)smartrecruiters\.com$/, account: false },
  { id: 'lever', label: 'Lever', re: /(^|\.)lever\.co$/, account: false },
  { id: 'greenhouse', label: 'Greenhouse', re: /(^|\.)greenhouse\.io$/, account: false },
  { id: 'personio', label: 'Personio', re: /(^|\.)personio\.(de|com)$/, account: false },
  { id: 'softgarden', label: 'softgarden', re: /(^|\.)softgarden\.(io|de)$/, account: false },
  // Career Page is the public Manatal application surface. It is a real
  // employer form even when the posting also publishes a recruiting address.
  { id: 'manatal', label: 'Career Page (Manatal)', re: /(^|\.)careers-page\.com$/, account: false },
  { id: 'jobs_ch', label: 'jobs.ch / jobup.ch', re: /(^|\.)(jobs\.ch|jobup\.ch)$/, account: false },
  { id: 'linkedin', label: 'LinkedIn', re: /(^|\.)linkedin\.com$/, account: true },
  // Coop's apprenticeships (2026-10-02): «Jetzt bewerben» opens a WhatsApp
  // chat (QR code), from the candidate's own phone. No browser can send it.
  { id: 'pastahr', label: 'PastaHR (WhatsApp)', re: /(^|\.)pastahr\.com$/, account: false },
];

// The employers' own application portals (not job boards): used even when the
// posting also names an e-mail address. PastaHR is not among them: a WhatsApp
// chat cannot be sent for the candidate, an address the posting gives can.
const APPLICANT_TRACKING_SYSTEMS = new Set(['workday', 'successfactors', 'umantis', 'refline', 'smartrecruiters', 'lever', 'greenhouse', 'personio', 'softgarden', 'manatal']);

/** The known portal an address is on, or null. */
export function portalOf(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return PORTALS.find((candidate) => candidate.re.test(host)) || null;
  } catch {
    return null;
  }
}

// ── Apply redirect ─────────────────────────────────────────────────────────

// Prospective.ch career pages (Coop's jobs.coopjobs.ch, 2026-10-02) send
// «Jetzt bewerben» through a redirect to the employer's ATS (SAP SuccessFactors).
// Jobs2Web pages (ORIOR, 2026-10-14) expose the same ATS route in their boot
// configuration when the public apply endpoint falls back to the home page.
const ATS_REDIRECT_RE = /^https:\/\/ohws\.prospective\.ch\/public\/v1\/redirect\/[0-9a-f-]{36}\/ats\/?$/i;
const ATS_REDIRECT_LINK_RE = /<a\b[^>]*\bhref=["'](https:\/\/ohws\.prospective\.ch\/public\/v1\/redirect\/([0-9a-f-]{36})\/ats\/?)["'][^>]*>([\s\S]*?)<\/a>/gi;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const SUCCESSFACTORS_HOST_RE = /(^|\.)(?:successfactors\.(?:com|eu)|sapsf\.(?:com|eu))$/i;
const APPLY_LABEL_RE = /(bewerben|\bapply\b|candidat|postuler|postulez)/i;
const APPLY_LATER_LABEL_RE = /(später|spaeter|\blater\b|più tardi|piu tardi|plus tard|merken)/i;

function javascriptConfigValue(html, key) {
  const escaped = String(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(html || '').match(new RegExp(`(?:["']${escaped}["']|\\b${escaped})\\s*:\\s*["']([^"']+)["']`, 'i'))?.[1] || '';
}

/**
 * Jobs2Web pages hosted by an employer can expose a valid SuccessFactors
 * application while their public "Apply" endpoint redirects back to the
 * employer home page. The page's own boot configuration contains the ATS
 * tenant and locale. Use the normal SuccessFactors route when the page exposes
 * its internal requisition, or when its public jobID matches the canonical
 * posting URL. Empty or untrusted config is ignored.
 *
 * @returns {string} a public SuccessFactors application URL, or ''
 */
export function successFactorsApplyUrlFromPosting(html, postingUrl = '') {
  const ssoUrl = javascriptConfigValue(html, 'ssoUrl');
  const company = javascriptConfigValue(html, 'ssoCompanyId');
  const internalId = javascriptConfigValue(html, 'internalId');
  const configuredLocale = javascriptConfigValue(html, 'locale');
  if (!ssoUrl || !company) return '';
  let host;
  try {
    const url = new URL(ssoUrl);
    if (url.protocol !== 'https:' || !SUCCESSFACTORS_HOST_RE.test(url.hostname)) return '';
    host = url.origin;
  } catch {
    return '';
  }
  if (internalId) {
    // Jobs2Web writes «<requisition>-<locale>», for example «2190-it_IT».
    const match = /^([0-9]+)-([a-z]{2}(?:[_-][A-Z]{2})?)$/i.exec(internalId.trim());
    if (!match) return '';
    const locale = (configuredLocale || match[2]).replace('-', '_');
    const params = new URLSearchParams({
      company: company.trim(),
      career_job_req_id: match[1],
      lang: locale,
      career_ns: 'job_application',
    });
    return `${host}/career?${params.toString()}`;
  }

  // Some branded SuccessFactors pages expose only the public job ID in their
  // boot config. Bind that ID to the canonical posting path before creating
  // the tenant's standard SAP application route. The branded site's
  // /talentcommunity/apply endpoint may redirect a direct request to its home.
  const jobId = javascriptConfigValue(html, 'jobID').trim();
  const localeMatch = /^([a-z]{2})[_-]([a-z]{2})$/i.exec(configuredLocale.trim());
  if (!/^[0-9]+$/.test(jobId) || !localeMatch) return '';
  const locale = `${localeMatch[1].toLowerCase()}_${localeMatch[2].toUpperCase()}`;
  try {
    const posting = new URL(postingUrl);
    if (posting.protocol !== 'https:' || posting.username || posting.password) return '';
    const postingId = posting.pathname.match(/^\/(?:[a-zA-Z0-9%._-]+\/)?job\/[^/]+\/([0-9]+)\/?$/i)?.[1];
    if (postingId !== jobId) return '';
    const params = new URLSearchParams({
      company: company.trim(),
      career_job_req_id: jobId,
      lang: locale,
      career_ns: 'job_application',
    });
    return `${host}/career?${params.toString()}`;
  } catch {
    return '';
  }
}

const ANCHOR_RE = /<a\b[^>]*\bhref=(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi;

function decodeHrefEntities(value) {
  return String(value || '').replace(/&amp;/gi, '&').replace(/&#38;|&#x26;/gi, '&').trim();
}

/**
 * Employer sites that are not Jobs2Web (Migros, 2026-11-28) put the tenant's
 * SuccessFactors module straight into their «Apply» anchors:
 * `https://career2.successfactors.eu/careers?career_ns=job_application&company=…&career_job_req_id=4723`.
 * The requisition id is not the public posting id, so the URL alone proves nothing: the posting page itself
 * is the proof, and only when EVERY SuccessFactors application link on it names the same module (a
 * «similar jobs» list with another requisition leaves it ambiguous) and one of them is labelled as the apply
 * control. Desktop and mobile repeats of one link are one entry.
 *
 * @returns {string} the module URL as the page wrote it, or ''
 */
export function successFactorsApplyUrlFromAnchors(html) {
  const modules = new Map();
  let labelled = false;
  for (const match of String(html || '').matchAll(ANCHOR_RE)) {
    let url;
    try {
      url = new URL(decodeHrefEntities(match[2]));
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' || url.username || url.password || !SUCCESSFACTORS_HOST_RE.test(url.hostname)) continue;
    const valuesFor = (key) => [...url.searchParams.entries()].filter(([name]) => name.toLowerCase() === key).map(([, value]) => value);
    const namespace = valuesFor('career_ns');
    if (namespace.length > 1) return '';
    if (namespace.length !== 1 || namespace[0].toLowerCase() !== 'job_application') continue;
    // From here the anchor is an application module. Anything the shared identity parser refuses (a fragment,
    // unproven job/jobid selector, or malformed requisition) must leave the whole page unresolved, never be
    // skipped: a skipped module of another requisition would stop making the page ambiguous.
    if (url.hash || url.port) return '';
    const moduleIdentity = successFactorsModuleIdentity(url);
    if (!moduleIdentity) return '';
    const text = htmlToText(match[3]);
    if (APPLY_LABEL_RE.test(text) && !APPLY_LATER_LABEL_RE.test(text)) labelled = true;
    modules.set(`${moduleIdentity.origin}${moduleIdentity.path}|${moduleIdentity.company}|${moduleIdentity.requisition}`, url.href);
  }
  return labelled && modules.size === 1 ? [...modules.values()][0] : '';
}

/**
 * The posting's own redirect, never another job's (a "similar jobs" list):
 * the one carrying the posting's id (Prospective uses the same UUID in both),
 * else the only one labelled as the apply button. '' when it is not clear.
 * Never the first redirect anywhere in the page (review of #10980): an
 * unrelated first redirect and the posting's link second → the second
 * (tests/assisted-application-ai-core.test.ts).
 */
export function postingAtsRedirect(postingUrl, html) {
  const links = [...String(html || '').matchAll(ATS_REDIRECT_LINK_RE)]
    .map((match) => ({ href: match[1], id: match[2].toLowerCase(), text: htmlToText(match[3]) }));
  const own = String(postingUrl || '').match(UUID_RE)?.pop()?.toLowerCase();
  if (own) return links.find((link) => link.id === own)?.href || '';
  const apply = [...new Set(links.filter((link) => APPLY_LABEL_RE.test(link.text) && !APPLY_LATER_LABEL_RE.test(link.text)).map((link) => link.href))];
  return apply.length === 1 ? apply[0] : '';
}

/** Where a redirect ends, each hop re-validated like fetchPublicPage; '' when it does not end. */
async function redirectTarget(fetchImpl, startUrl, resolve) {
  let url = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!(await resolvesToPublicHost(url, resolve))) return '';
    // An ATS reached: its page is not needed, only its address.
    if (hop > 0 && portalOf(url)) return url;
    const response = await fetchWithTimeout(fetchImpl, url, { method: 'HEAD', redirect: 'manual' });
    const location = response.headers?.get?.('location');
    if (!(response.status >= 300 && response.status < 400 && location)) return hop > 0 && response.ok ? url : '';
    url = new URL(location, url).toString();
  }
  return '';
}

/**
 * Employer pages that embed or host an ATS application (such as Next.js
 * sites with Lever, Greenhouse, etc., or direct links/iframes to the ATS):
 * when the embedded application URL belongs to a known ATS and matches the
 * posting's vacancy identity, resolve directly to the ATS form.
 *
 * @param {string} html
 * @param {string} [postingUrl]
 * @returns {{applyUrl: string, via: string}|null}
 */
export function embeddedAtsApplyUrlFromPosting(html, postingUrl = '') {
  const text = String(html || '');
  if (!text) return null;
  const ownUuid = String(postingUrl || '').match(UUID_RE)?.[0]?.toLowerCase();

  // 1. Next.js payload: check __NEXT_DATA__
  const nextDataMatch = text.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/i);
  if (nextDataMatch) {
    try {
      const data = JSON.parse(nextDataMatch[1]);
      const details = data.props?.pageProps?.data?.details || data.props?.pageProps?.details;
      const urls = details?.posting?.urls || details?.urls;
      const applyUrl = String(urls?.apply || '').trim();
      if (applyUrl) {
        const portal = portalOf(applyUrl);
        if (portal && APPLICANT_TRACKING_SYSTEMS.has(portal.id)) {
          if (!ownUuid || applyUrl.toLowerCase().includes(ownUuid) || details?.posting?.id?.toLowerCase() === ownUuid) {
            return { applyUrl, via: portal.id };
          }
        }
      }
    } catch {
      // ignore malformed JSON
    }
  }

  // 2. Direct ATS links or iframes in HTML matching the posting UUID/ID
  if (ownUuid) {
    for (const match of text.matchAll(/<(?:a|iframe)\b[^>]*\b(?:href|src)=["']([^"']+)["'][^>]*>/gi)) {
      const candidate = match[1].trim();
      const portal = portalOf(candidate);
      if (portal && APPLICANT_TRACKING_SYSTEMS.has(portal.id) && candidate.toLowerCase().includes(ownUuid)) {
        return { applyUrl: candidate, via: portal.id };
      }
    }
  }

  return null;
}

/**
 * The address «Apply» really leads to when the posting page sends it through
 * a known ATS redirect or exposes a validated Jobs2Web SuccessFactors route:
 * the channel is then the ATS's (its account, its quirks), not "Sito del
 * datore". Any problem keeps the posting's address.
 * @returns {Promise<{applyUrl:string, via:string}>} `via` is '' when nothing changed
 */
export async function resolveApplyUrl(applyUrl, { fetchImpl = fetch, resolve = lookup } = {}) {
  const url = String(applyUrl || '').trim();
  const kept = { applyUrl: url, via: '' };
  if (!isFetchablePublicUrl(url) || portalOf(url)) return kept;
  try {
    let redirect = ATS_REDIRECT_RE.test(url) ? url : '';
    if (!redirect) {
      const response = await fetchPublicPage(fetchImpl, url, resolve, {
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      });
      if (!response?.ok || !String(response.headers?.get?.('content-type') || '').includes('html')) return kept;
      const html = (await response.text()).slice(0, MAX_PAGE_BYTES);
      redirect = postingAtsRedirect(url, html);
      if (!redirect) {
        const successFactors = successFactorsApplyUrlFromPosting(html, url);
        if (successFactors && await resolvesToPublicHost(successFactors, resolve)) {
          return { applyUrl: successFactors, via: 'successfactors' };
        }
        const anchoredSuccessFactors = successFactors ? '' : successFactorsApplyUrlFromAnchors(html);
        if (anchoredSuccessFactors && await resolvesToPublicHost(anchoredSuccessFactors, resolve)) {
          return { applyUrl: anchoredSuccessFactors, via: 'successfactors' };
        }
        const embeddedAts = embeddedAtsApplyUrlFromPosting(html, url);
        if (embeddedAts && await resolvesToPublicHost(embeddedAts.applyUrl, resolve)) {
          return embeddedAts;
        }
      }
    }
    if (!redirect) return kept;
    const target = await redirectTarget(fetchImpl, redirect, resolve);
    return target ? { applyUrl: target, via: 'prospective' } : kept;
  } catch (error) {
    console.warn('[assistedApplicationAi] apply redirect not resolved', error instanceof Error ? error.message : String(error));
    return kept;
  }
}

function salaryText(baseSalary) {
  const value = baseSalary?.value;
  if (!value || typeof value !== 'object') return '';
  const min = Number(value.minValue);
  const max = Number(value.maxValue);
  const unit = clean(value.unitText, 20);
  const currency = clean(baseSalary.currency, 5);
  if (Number.isFinite(min) && Number.isFinite(max)) return `${currency} ${min}–${max} / ${unit}`.trim();
  if (Number.isFinite(min)) return `${currency} ${min} / ${unit}`.trim();
  return '';
}

export function jobRoomAdvertisementIdentity(order = {}) {
  const rawJobIdValue = order?.jobId;
  const rawJobId = typeof rawJobIdValue === 'string' ? rawJobIdValue.trim() : '';
  const jobIdMatch = JOB_ROOM_JOB_ID_RE.exec(rawJobId)?.[1]?.toLowerCase() || '';
  const jobIdClaimsJobRoom = /^seco-jobroom-/i.test(rawJobId);
  const rawJobUrlValue = order?.jobUrl;
  const rawJobUrl = typeof rawJobUrlValue === 'string' ? rawJobUrlValue.trim() : '';
  const malformedJobId = rawJobIdValue != null && rawJobIdValue !== '' && typeof rawJobIdValue !== 'string';
  const malformedJobUrl = rawJobUrlValue != null && rawJobUrlValue !== '' && typeof rawJobUrlValue !== 'string';
  let jobUrlClaimsJobRoom = false;
  let jobUrlId = '';
  try {
    const url = new URL(rawJobUrl);
    jobUrlClaimsJobRoom = isJobRoomHost(url.hostname);
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash && jobUrlClaimsJobRoom) {
      const pathId = url.pathname.match(/^\/job-search\/([^/]+)\/?$/i)?.[1] || '';
      if (JOB_ROOM_UUID_RE.test(pathId)) jobUrlId = pathId.toLowerCase();
    }
  } catch {
    // The jobId can still be the only valid source when the optional URL is absent.
  }

  if (!jobIdClaimsJobRoom && !jobUrlClaimsJobRoom) return { status: 'not_job_room', id: '' };
  if (malformedJobId || malformedJobUrl) return { status: 'unknown', id: '' };
  if (jobIdMatch && jobUrlId && jobIdMatch !== jobUrlId) return { status: 'conflict', id: '' };
  if ((jobIdClaimsJobRoom && !jobIdMatch) || (jobUrlClaimsJobRoom && !jobUrlId)) {
    return { status: 'unknown', id: '' };
  }
  if (jobIdMatch && rawJobUrl && !jobUrlId) return { status: 'unknown', id: '' };
  // A non-prefixed `jobId` is an application-record key, not a Job-Room ID.
  // The official Job-Room host + `/job-search/<uuid>` route owns that identity;
  // a `seco-jobroom-` key instead claims the same namespace and must match it.
  const id = jobIdMatch || jobUrlId;
  if (id) return { status: 'verified', id };
  return { status: 'not_job_room', id: '' };
}

function jobRoomAdvertisementId(order = {}) {
  const identity = jobRoomAdvertisementIdentity(order);
  return identity.status === 'verified' ? identity.id : '';
}

/**
 * Job-Room keeps the application channel in its public advertisement API,
 * while the published corpus deliberately strips contact data. Read only the
 * channel here, at application time, and never fall back to publicContact.
 */
async function fetchJobRoomApplicationChannel(order, { fetchImpl = fetch, resolve = lookup } = {}) {
  const advertisementId = jobRoomAdvertisementId(order);
  if (!advertisementId) return { applyUrl: '', externalUrl: '', formUrl: '' };

  try {
    const response = await fetchPublicPage(
      fetchImpl,
      `${JOB_ROOM_API_BASE}/${advertisementId}`,
      resolve,
      { accept: 'application/json' },
    );
    const contentType = String(response?.headers?.get?.('content-type') || '').toLowerCase();
    if (!response?.ok || !contentType.includes('json')) return { applyUrl: '', externalUrl: '', formUrl: '' };

    const jobContent = (await response.json())?.jobContent;
    if (!jobContent || typeof jobContent !== 'object') return { applyUrl: '', externalUrl: '', formUrl: '' };
    const applyChannel = jobContent.applyChannel && typeof jobContent.applyChannel === 'object'
      ? jobContent.applyChannel : {};

    let externalUrl = String(jobContent.externalUrl || '').trim();
    if (externalUrl && (!await resolvesToPublicHost(externalUrl, resolve)
      || isJobRoomHost(new URL(externalUrl).hostname))) externalUrl = '';

    const formUrl = String(applyChannel.formUrl || '').trim();
    if (/^mailto:/i.test(formUrl)) {
      const email = decodeURIComponent(formUrl.replace(/^mailto:/i, '').split('?')[0]).trim().toLowerCase();
      if (isPlausibleEmail(email)) return { applyUrl: `mailto:${email}`, externalUrl, formUrl };
    }
    if (formUrl && await resolvesToPublicHost(formUrl, resolve)
      && !isJobRoomHost(new URL(formUrl).hostname)) return { applyUrl: formUrl, externalUrl, formUrl };
    if (externalUrl) return { applyUrl: externalUrl, externalUrl, formUrl: '' };

    const email = String(applyChannel.emailAddress || '').replace(/\s+/g, '').trim().toLowerCase();
    return { applyUrl: isPlausibleEmail(email) ? `mailto:${email}` : '', externalUrl, formUrl: '' };
  } catch (error) {
    console.warn(
      '[assistedApplicationAi] Job-Room application channel lookup failed',
      error instanceof Error ? error.message : String(error),
    );
    return { applyUrl: '', externalUrl: '', formUrl: '' };
  }
}

function postingUrlFromDetail(detail) {
  const explicit = clean(detail?.url, 1000);
  if (explicit) return explicit;

  // Some SuccessFactors Career Site Builder details publish only the apply
  // endpoint and localized slug. Its public posting route is /job/{slug}/{id}/.
  let applyUrl;
  try {
    applyUrl = new URL(clean(detail?.applyUrl, 1000));
  } catch {
    return '';
  }
  if (applyUrl.protocol !== 'https:' || applyUrl.username || applyUrl.password) return '';
  const jobReqId = applyUrl.pathname.match(/^\/talentcommunity\/apply\/(\d+)\/?$/i)?.[1];
  if (!jobReqId) return '';

  const slugs = detail?.slugByLocale;
  if (!slugs || typeof slugs !== 'object' || Array.isArray(slugs)) return '';
  const localeFrom = (value) => String(value || '').trim().match(/^(de|en|fr|it)(?:[-_][a-z]{2})?$/i)?.[1]?.toLowerCase() || '';
  const validSlug = (value) => {
    if (typeof value !== 'string') return '';
    const slug = value.trim();
    return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(slug) ? slug : '';
  };
  const preferredLocales = [
    localeFrom(applyUrl.searchParams.get('locale')),
    localeFrom(detail?.sourceLang),
    localeFrom(detail?.language),
  ].filter(Boolean);
  const slug = preferredLocales.map((locale) => validSlug(slugs[locale])).find(Boolean)
    || Object.values(slugs).map(validSlug).find(Boolean);
  if (!slug) return '';

  return new URL(`/job/${encodeURIComponent(slug)}/${jobReqId}/`, applyUrl.origin).toString();
}

function postingFromDetail(detail, maxPostingChars = MAX_POSTING_CHARS) {
  const description = String(detail?.description || '').trim();
  const requirements = Array.isArray(detail?.requirements) ? detail.requirements.map((item) => clean(item, 400)).filter(Boolean) : [];
  const rawText = [description, requirements.length ? requirements.map((item) => `- ${item}`).join('\n') : '']
    .filter(Boolean)
    .join('\n\n');
  const guarded = guardPosting(rawText, 'auto');
  const text = guarded.cleanText;
  const titles = detail?.titleByLocale && typeof detail.titleByLocale === 'object' && !Array.isArray(detail.titleByLocale)
    ? detail.titleByLocale : {};
  const sourceLang = clean(detail?.sourceLang, 12).toLowerCase();
  const sourceLocale = sourceLang.split(/[-_]/)[0];
  const sourceTitle = clean(detail?.sourceTitle || titles[sourceLang] || titles[sourceLocale] || detail?.title || '', 300);
  return {
    text: text.slice(0, maxPostingChars),
    textTruncated: text.length > maxPostingChars,
    postingGuardVerdict: guarded.verdict,
    postingGuardClean: guarded.isClean,
    postingGuardFindings: guarded.findings,
    postingUrl: postingUrlFromDetail(detail),
    applyUrl: clean(detail?.applyUrl, 1000),
    sourceTitle,
    sourceLang,
    titles,
    location: clean([detail?.addressLocality, detail?.addressRegion].filter(Boolean).join(', '), 200),
    postalCode: clean(detail?.postalCode, 20),
    streetAddress: clean(detail?.streetAddress, 200),
    contactPerson: clean(detail?.contactPerson, 200),
    contactPhone: clean(detail?.contactPhone, 60),
    salary: salaryText(detail?.baseSalary),
    employmentType: clean(detail?.employmentType, 40),
    // Preserve publication provenance; collection history remains separate.
    datePosted: clean(detail?.datePosted, 40),
    postedDate: clean(detail?.postedDate, 40),
    postingDateSource: detail?.postingDateSource === 'reported' ? 'reported' : 'unknown',
    firstSeenAt: clean(detail?.firstSeenAt, 40),
    validThrough: clean(detail?.validThrough || detail?.applicationDeadline, 40),
  };
}

/**
 * @returns {Promise<{source:'job_detail'|'job_page'|'none', text:string, postingUrl:string, publishedPostingUrl:string, applyUrl:string, jobRoomAdvertisementId?:string, jobRoomAdvertisementIdentityStatus?:'verified'|'conflict'|'unknown', jobRoomChannelResolved?:boolean, jobRoomApplyUrl?:string, jobRoomFormUrl?:string, jobRoomExternalUrl?:string, sourceTitle:string, sourceLang:string, titles:object,
 *   location:string, postalCode:string, streetAddress:string, contactPerson:string, contactPhone:string,
 *   salary:string, employmentType:string, datePosted:string, postedDate:string, postingDateSource:string, firstSeenAt:string, validThrough:string,
 *   postingGuardVerdict?:string, postingGuardClean?:boolean, postingGuardFindings?:object}>}
 */
export async function fetchJobPosting(order, { fetchImpl = fetch, resolve = lookup, maxPostingChars = MAX_POSTING_CHARS, signal = null } = {}) {
  if (signal) {
    const fetchPosting = fetchImpl;
    fetchImpl = (url, init = {}) => {
      signal.throwIfAborted();
      return fetchPosting(url, { ...init, signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal });
    };
  }
  maxPostingChars = Math.min(60_000, Math.max(MAX_POSTING_CHARS, Number(maxPostingChars) || MAX_POSTING_CHARS));
  const jobRoomIdentity = jobRoomAdvertisementIdentity(order);
  const jobRoomOrder = jobRoomIdentity.status !== 'not_job_room';
  const empty = {
    source: 'none', text: '', postingUrl: clean(order?.jobUrl, 1000), publishedPostingUrl: '', applyUrl: clean(order?.jobUrl, 1000),
    sourceTitle: '', sourceLang: '', titles: {}, location: '', postalCode: '',
    streetAddress: '', contactPerson: '', contactPhone: '', salary: '', employmentType: '', datePosted: '', postedDate: '', postingDateSource: 'unknown', firstSeenAt: '', validThrough: '',
    postingGuardVerdict: 'posting_guard: uninspected', postingGuardClean: true, postingGuardFindings: {},
  };
  const jobId = String(order?.jobId || '');
  if (jobRoomOrder) Object.assign(empty, {
    publishedPostingUrl: empty.postingUrl,
    jobRoomAdvertisementIdentityStatus: jobRoomIdentity.status,
    ...(jobRoomIdentity.status === 'verified' ? { jobRoomAdvertisementId: jobRoomIdentity.id } : {}),
    jobRoomChannelResolved: false,
    jobRoomApplyUrl: '',
    jobRoomFormUrl: '',
    jobRoomExternalUrl: '',
  });
  if (jobRoomOrder && jobRoomIdentity.status !== 'verified') return empty;
  let jobRoomChannelPromise;
  const jobRoomChannel = () => {
    jobRoomChannelPromise ??= fetchJobRoomApplicationChannel(order, { fetchImpl, resolve }).then((channel) => {
      if (jobRoomOrder) empty.jobRoomChannelResolved = Boolean(channel.applyUrl);
      return channel;
    });
    return jobRoomChannelPromise;
  };
  if (JOB_ID_RE.test(jobId) && !isExternalPostingId(jobId)) {
    try {
      const response = await fetchWithTimeout(fetchImpl, `${JOB_DETAIL_BASE}/${encodeURIComponent(jobId)}.json`);
      if (response.ok) {
        const posting = postingFromDetail(await response.json(), maxPostingChars);
        if (posting.text) {
          const resolvedChannel = await jobRoomChannel();
          return {
            ...empty,
            ...posting,
            publishedPostingUrl: jobRoomOrder ? empty.publishedPostingUrl : posting.postingUrl,
            postingUrl: resolvedChannel.externalUrl || posting.postingUrl || empty.postingUrl,
            applyUrl: resolvedChannel.applyUrl || posting.applyUrl || empty.applyUrl,
            ...(jobRoomOrder ? {
              jobRoomChannelResolved: Boolean(resolvedChannel.applyUrl),
              jobRoomApplyUrl: resolvedChannel.applyUrl,
              jobRoomFormUrl: resolvedChannel.formUrl,
              jobRoomExternalUrl: resolvedChannel.externalUrl,
            } : {}),
            source: 'job_detail',
          };
        }
      }
    } catch (error) {
      console.warn('[assistedApplicationAi] job detail fetch failed', jobId, error instanceof Error ? error.message : String(error));
    }
  }

  if (isFetchablePublicUrl(order?.jobUrl)) {
    try {
      // A Workday page has no text of its own: the posting is in Workday's JSON.
      const workday = await fetchWorkdayPosting(fetchImpl, order.jobUrl, resolve);
      const rawDescription = workday?.info ? htmlToText(workday.info.jobDescription) : '';
      if (rawDescription.length > 200) {
        const guarded = guardPosting(rawDescription, 'text');
        const description = guarded.cleanText;
        const startDate = clean(workday.info.startDate, 40);
        return {
          ...empty, text: description.slice(0, maxPostingChars), textTruncated: description.length > maxPostingChars, source: 'job_page', location: clean(workday.info.location, 200),
          datePosted: startDate, postingDateSource: startDate ? 'reported' : 'unknown',
          postingGuardVerdict: guarded.verdict, postingGuardClean: guarded.isClean, postingGuardFindings: guarded.findings,
        };
      }
      const response = await fetchPublicPage(fetchImpl, order.jobUrl, resolve);
      const contentType = String(response?.headers?.get?.('content-type') || '');
      if (response?.ok && contentType.includes('html')) {
        const pageHtml = await response.text();
        const pageTruncated = pageHtml.length > MAX_PAGE_BYTES;
        const html = pageHtml.slice(0, MAX_PAGE_BYTES);
        const guarded = guardPosting(html, 'html');
        const fullText = guarded.cleanText || htmlToText(html);
        const text = fullText.slice(0, maxPostingChars);
        if (text.length > 200) {
          const resolvedChannel = await jobRoomChannel();
          return {
            ...empty,
            text,
            textTruncated: pageTruncated || fullText.length > maxPostingChars,
            sourceTitle: sourceTitleFromHtml(html),
            postingUrl: resolvedChannel.externalUrl || empty.postingUrl,
            applyUrl: resolvedChannel.applyUrl || empty.applyUrl,
            ...(jobRoomOrder ? {
              jobRoomChannelResolved: Boolean(resolvedChannel.applyUrl),
              jobRoomApplyUrl: resolvedChannel.applyUrl,
              jobRoomFormUrl: resolvedChannel.formUrl,
              jobRoomExternalUrl: resolvedChannel.externalUrl,
            } : {}),
            source: 'job_page',
            postingGuardVerdict: guarded.verdict,
            postingGuardClean: guarded.isClean,
            postingGuardFindings: guarded.findings,
          };
        }
      }
    } catch (error) {
      console.warn('[assistedApplicationAi] job page fetch failed', error instanceof Error ? error.message : String(error));
    }
  }
  if (jobRoomOrder) {
    const resolvedChannel = await jobRoomChannel();
    return {
      ...empty,
      postingUrl: resolvedChannel.externalUrl || empty.postingUrl,
      applyUrl: resolvedChannel.applyUrl || empty.applyUrl,
      jobRoomChannelResolved: Boolean(resolvedChannel.applyUrl),
      jobRoomApplyUrl: resolvedChannel.applyUrl,
      jobRoomFormUrl: resolvedChannel.formUrl,
      jobRoomExternalUrl: resolvedChannel.externalUrl,
    };
  }
  return empty;
}

// ── Channel ────────────────────────────────────────────────────────────────

const EMAIL_ONLY_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export function isPlausibleEmail(value) {
  return EMAIL_ONLY_RE.test(String(value || '').trim()) && String(value).length <= 254;
}

/**
 * @param {{applyUrl?:string, postingText?:string, applicationEmail?:string}} input
 *   `applicationEmail` must already be verified to appear in the posting text.
 */
export function classifyApplicationChannel({ applyUrl = '', postingText = '', applicationEmail = '' } = {}) {
  const url = String(applyUrl || '').trim();
  if (/^mailto:/i.test(url)) {
    const address = decodeURIComponent(url.replace(/^mailto:/i, '').split('?')[0]).trim();
    if (isPlausibleEmail(address)) return { type: 'email', label: 'E-mail', email: address.toLowerCase(), applyUrl: '', host: '', requiresAccount: false };
  }
  const email = isPlausibleEmail(applicationEmail) && String(postingText).toLowerCase().includes(applicationEmail.toLowerCase())
    ? applicationEmail.trim().toLowerCase()
    : '';
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    host = '';
  }
  const portal = host ? PORTALS.find((candidate) => candidate.re.test(host)) : null;
  // Owner decision 2026-09-30: the employer's application portal comes first;
  // e-mail only when the posting offers none (just its own page, a job board
  // or LinkedIn, where no employer form can be relied on).
  if (portal && APPLICANT_TRACKING_SYSTEMS.has(portal.id)) {
    return { type: portal.id, label: portal.label, email: '', applyUrl: url, host, requiresAccount: portal.account };
  }
  if (email) {
    return {
      type: 'email', label: 'E-mail', email, applyUrl: url, host,
      requiresAccount: false, portal: portal ? portal.id : null,
    };
  }
  if (portal) return { type: portal.id, label: portal.label, email: '', applyUrl: url, host, requiresAccount: portal.account };
  if (isPostingDocumentUrl(url)) {
    return { type: 'unknown', label: 'Sconosciuto', email: '', applyUrl: '', host: '', requiresAccount: false, document: true };
  }
  if (host) return { type: 'employer_site', label: 'Sito del datore', email: '', applyUrl: url, host, requiresAccount: false };
  return { type: 'unknown', label: 'Sconosciuto', email: '', applyUrl: '', host: '', requiresAccount: false };
}

/**
 * Refresh the Job-Room channel of a persisted draft immediately before
 * submission. Drafts can outlive a posting's published channel, so this is
 * deliberately fail-open and only trusts the same posting reader used during
 * drafting.
 */
export async function refreshApplicationChannel(draft, order, {
  fetchPosting = fetchJobPosting,
  fetchImpl = fetch,
  resolve = lookup,
} = {}) {
  const current = draft && typeof draft === 'object' ? draft : {};
  const identity = jobRoomAdvertisementIdentity(order);
  if (identity.status === 'not_job_room') return current;
  const currentJob = current.job && typeof current.job === 'object' ? current.job : {};
  const currentIdentityMatches = identity.status === 'verified'
    && currentJob.jobRoomAdvertisementIdentityStatus === 'verified'
    && currentJob.jobRoomAdvertisementId === identity.id;
  const withoutUnboundChannel = (status) => ({
    ...current,
    job: {
      ...currentJob,
      jobRoomAdvertisementIdentityStatus: status,
      jobRoomAdvertisementId: '',
      jobRoomChannelResolved: false,
      jobRoomApplyUrl: '',
      jobRoomFormUrl: '',
      jobRoomExternalUrl: '',
    },
  });
  if (identity.status !== 'verified') return withoutUnboundChannel(identity.status);
  let posting;
  try {
    posting = await fetchPosting(order, { fetchImpl, resolve });
  } catch {
    return currentIdentityMatches ? current : withoutUnboundChannel('unknown');
  }
  const postingIdentityMatches = posting?.jobRoomAdvertisementIdentityStatus === 'verified'
    && posting.jobRoomAdvertisementId === identity.id;
  if (!postingIdentityMatches || posting.jobRoomChannelResolved !== true) {
    return currentIdentityMatches ? current : withoutUnboundChannel('unknown');
  }

  const liveApplyUrl = String(posting.applyUrl || '').trim();
  if (!liveApplyUrl) return currentIdentityMatches ? current : withoutUnboundChannel('unknown');
  // A failed Job-Room API lookup leaves fetchJobPosting's apply URL at the
  // order's posting URL. That is not evidence of a changed channel.
  if (liveApplyUrl === String(order?.jobUrl || '').trim()) return currentIdentityMatches ? current : withoutUnboundChannel('unknown');
  let channel;
  try {
    channel = classifyApplicationChannel({ applyUrl: liveApplyUrl, postingText: posting.text });
  } catch {
    return currentIdentityMatches ? current : withoutUnboundChannel('unknown');
  }
  if (channel.type === 'unknown') return currentIdentityMatches ? current : withoutUnboundChannel('unknown');

  const jobApplyUrl = channel.type === 'email'
    ? posting.postingUrl || currentJob.applyUrl || order?.jobUrl || ''
    : channel.applyUrl || posting.applyUrl || currentJob.applyUrl || order?.jobUrl || '';
  const liveTitles = Object.fromEntries(Object.entries(posting.titles || {})
    .filter(([locale, title]) => ['it', 'en', 'de', 'fr'].includes(String(locale).toLowerCase().split(/[-_]/)[0])
      && typeof title === 'string' && title.trim())
    .map(([locale, title]) => [String(locale).toLowerCase().split(/[-_]/)[0], title.trim().slice(0, 300)]));
  const currentTitles = currentJob.titleByLocale && typeof currentJob.titleByLocale === 'object' && !Array.isArray(currentJob.titleByLocale)
    ? currentJob.titleByLocale : {};
  return {
    ...current,
    job: {
      ...currentJob,
      ...(posting.publishedPostingUrl ? { publishedPostingUrl: posting.publishedPostingUrl } : {}),
      ...(posting.postingUrl ? { postingUrl: posting.postingUrl } : {}),
      ...(posting.sourceTitle ? { sourceTitle: posting.sourceTitle, postingTitle: posting.sourceTitle } : {}),
      ...(posting.sourceLang ? { sourceLang: posting.sourceLang } : {}),
      ...(Object.keys(liveTitles).length ? { titleByLocale: { ...currentTitles, ...liveTitles } } : {}),
      ...(postingIdentityMatches ? {
        jobRoomAdvertisementIdentityStatus: 'verified',
        jobRoomAdvertisementId: identity.id,
        jobRoomChannelResolved: true,
        jobRoomApplyUrl: posting.jobRoomApplyUrl || liveApplyUrl,
        jobRoomFormUrl: posting.jobRoomFormUrl || '',
        jobRoomExternalUrl: posting.jobRoomExternalUrl || '',
      } : {}),
      applyUrl: jobApplyUrl,
    },
    channel: { ...(current.channel || {}), ...channel },
    applicationEmail: {
      ...(current.applicationEmail || {}),
      to: channel.type === 'email' ? channel.email : '',
    },
  };
}
