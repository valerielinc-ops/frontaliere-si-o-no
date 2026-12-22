/** Private observational pass over the P11 slice, with no output of tenant keys. */
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { normalizePersonioJob } from '../ats-clients/personio-client.mjs';
import { extractJobPostingNodes } from '../jobposting-jsonld.mjs';
import { parseReflineListing } from '../refline-common.mjs';
import { UA } from './config.mjs';
import { parseRobots, robotsAllows } from './polite-fetch.mjs';
import { employerNameFromPage, looksLikeAggregator } from './tenant-enum.mjs';

const PERSONIO = 'personio.com';
const REFLINE = 'refline.ch';
const PROVIDERS = [PERSONIO, REFLINE];
const PERSONIO_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.jobs\.personio\.com$/;
const REFLINE_HOST = 'apply.refline.ch';
const NUMERIC_ID = /^\d{1,20}$/;
const MAX_INPUT_KEYS = 2048;
const MAX_PER_PROVIDER = 5;
const MAX_REQUESTS = 30;
const MAX_BODY = 512 * 1024;
const MAX_TOTAL_BODY = 8 * 1024 * 1024;
const MAX_TIME_MS = 90_000;
const REQUEST_MS = 8_000;
const GAP_MS = 1000;
const NEGATIVE_NAME = /spontan|initiativ|unsolicited|open application|candidatura libera|staffing|recruitment agency|stellenvermittlung|agence de placement|agenzia interinale/i;
const GENERIC_PLACE = /^(?:ch|svizzera|schweiz|switzerland|suisse|svizra|remote|home office)$/i;
const COUNTRY_CH = /^(?:ch|che|switzerland|schweiz|suisse|svizzera|svizra)$/i;
const asArray = (value) => Array.isArray(value) ? value : value == null ? [] : [value];
const normalize = (value) => typeof value === 'string'
  ? value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase() : '';

function httpsUrl(raw) {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url : null;
  } catch {
    return null;
  }
}

function keyFromUrl(raw) {
  const url = httpsUrl(raw);
  if (!url) return null;
  if (PERSONIO_HOST.test(url.hostname)) return [PERSONIO, url.hostname];
  const tenant = url.pathname.split('/')[1];
  if (url.hostname === REFLINE_HOST && NUMERIC_ID.test(tenant)) return [REFLINE, tenant];
  return null;
}

function addKnown(group, provider, key) {
  if ((provider === PERSONIO && PERSONIO_HOST.test(key))
      || (provider === REFLINE && NUMERIC_ID.test(key))) group[provider].add(key);
}

function collectRecords(group, records) {
  for (const row of records) {
    for (const raw of [row.careersUrl, ...asArray(row.careersUrls), ...asArray(row.seedUrls)]) {
      const key = typeof raw === 'string' ? keyFromUrl(raw) : null;
      if (key) addKnown(group, ...key);
    }
    // Refline is shared. A host alone cannot attest a tenant ID.
    for (const host of [row.companyHost, row.tenantHost, ...asArray(row.applyHosts)]) {
      if (typeof host === 'string') addKnown(group, PERSONIO, host.toLowerCase());
    }
  }
}

function groups() {
  return { [PERSONIO]: new Set(), [REFLINE]: new Set() };
}

/** Snapshots must contain the tracked platforms, candidates and crawler descriptors. */
export function classifyHistoricalKeys(keys, { platforms, candidates, crawlers }) {
  const registry = platforms?.platforms;
  if (!registry?.[PERSONIO] || !registry?.[REFLINE] || !candidates?.candidates
      || !Array.isArray(crawlers)) throw new Error('ATS inventory snapshots required');
  const acquired = groups();
  const candidateKnown = groups();
  const samples = groups();

  collectRecords(acquired, crawlers);
  collectRecords(candidateKnown, Object.values(candidates.candidates));
  for (const host of Object.keys(registry[PERSONIO].hostEmployers || {})) {
    if (registry[PERSONIO].hostEmployers[host]?.length) addKnown(acquired, PERSONIO, host.toLowerCase());
  }
  for (const host of asArray(registry[PERSONIO].hostSamples)) {
    if (typeof host === 'string') addKnown(samples, PERSONIO, host.toLowerCase());
  }
  // Shared hostEmployers does not bind an employer to any Refline path.
  for (const path of Object.keys(registry[REFLINE].pathHits || {})) addKnown(samples, REFLINE, path.slice(1));

  return Object.fromEntries(PROVIDERS.map((provider) => {
    const input = keys[provider];
    const valid = provider === PERSONIO ? PERSONIO_HOST : NUMERIC_ID;
    if (!Array.isArray(input) || input.length > MAX_INPUT_KEYS
        || input.some((key) => typeof key !== 'string' || !valid.test(key))) {
      throw new Error('Invalid private ATS keys');
    }
    const report = { historical_unique: 0, associated_or_crawler: 0, candidate: 0, p4_sample: 0, unseen: 0 };
    const selected = [];
    for (const key of [...new Set(input)].sort()) {
      report.historical_unique += 1;
      if (acquired[provider].has(key)) report.associated_or_crawler += 1;
      else if (candidateKnown[provider].has(key)) report.candidate += 1;
      else if (samples[provider].has(key)) report.p4_sample += 1;
      else {
        report.unseen += 1;
        if (selected.length < MAX_PER_PROVIDER) selected.push(key);
      }
    }
    return [provider, { report, selected }];
  }));
}

function makeReader(fetchImpl, clock, sleep) {
  const started = clock();
  const robots = new Map();
  let lastStart = -Infinity;
  const metrics = { requests: 0, body_bytes: 0 };

  async function get(url, robotsRequest = false) {
    const pathname = url.pathname;
    const allowedHost = url.hostname === REFLINE_HOST || PERSONIO_HOST.test(url.hostname);
    if (!httpsUrl(url.href) || !allowedHost || url.search || url.hash) return null;
    if (!robotsRequest) {
      if (!robots.has(url.origin)) {
        const response = await get(new URL('/robots.txt', url), true);
        const text = response?.text;
        const delay = typeof text === 'string' && /^\s*crawl-delay\s*:/im.test(text);
        const html = typeof text === 'string' && /^\s*</.test(text);
        const policy = response?.status === 404 ? parseRobots('')
          : response?.status === 200 && !delay && !html ? parseRobots(text) : null;
        robots.set(url.origin, policy);
      }
      const policy = robots.get(url.origin);
      if (!policy || !robotsAllows(policy, pathname)) return null;
    }
    if (metrics.requests >= MAX_REQUESTS || metrics.body_bytes >= MAX_TOTAL_BODY) return null;
    const gap = lastStart + GAP_MS - clock();
    if (clock() - started + Math.max(0, gap) >= MAX_TIME_MS) return null;
    if (gap > 0) await sleep(gap);
    const deadline = MAX_TIME_MS - (clock() - started);
    if (deadline < 1 || clock() - lastStart < GAP_MS) return null;
    lastStart = clock();
    metrics.requests += 1;
    const signal = AbortSignal.timeout(Math.min(REQUEST_MS, deadline));
    try {
      const response = await fetchImpl(url.href, {
        method: 'GET', redirect: 'manual', signal, headers: { 'User-Agent': UA },
      });
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => {});
        return response.status === 404 && robotsRequest ? { status: 404 } : null;
      }
      const limit = Math.min(robotsRequest ? 64 * 1024 : MAX_BODY, MAX_TOTAL_BODY - metrics.body_bytes);
      const size = response.headers?.get('content-length');
      if (size != null && (!/^\d+$/.test(size) || Number(size) > limit)) {
        void response.body?.cancel().catch(() => {});
        return null;
      }
      const reader = response.body?.getReader({ mode: 'byob' });
      if (!reader) return null;
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let text = '';
      let received = 0;
      try {
        while (received < limit) {
          const window = new Uint8Array(Math.min(16 * 1024, limit - received));
          const { value, done } = await reader.read(window);
          if (done) return { status: 200, text: text + decoder.decode() };
          metrics.body_bytes += value.byteLength;
          received += value.byteLength;
          text += decoder.decode(value, { stream: true });
        }
        return null;
      } finally {
        void reader.cancel().catch(() => {});
      }
    } catch {
      return null;
    }
  }
  return { get, metrics };
}

function workplaceMatches(place, listingWorkplace) {
  const { streetAddress, addressLocality, postalCode, addressCountry } = place?.address ?? {};
  const country = typeof addressCountry === 'string' ? addressCountry : addressCountry?.name;
  const city = normalize(addressLocality);
  const seen = normalize(listingWorkplace);
  return COUNTRY_CH.test(normalize(country)) && city.length >= 2 && !GENERIC_PLACE.test(city)
    && normalize(streetAddress).length >= 3 && /^\d{4}$/.test(String(postalCode ?? ''))
    && (seen === city || seen === `${postalCode} ${city}` || seen === `${postalCode} ${city}, ch`);
}

function confirmsDetail(html, url, offer, employer, now) {
  const postings = extractJobPostingNodes(html);
  if (postings.length !== 1) return false;
  const posting = postings[0];
  const company = normalize(posting.hiringOrganization?.name);
  const title = normalize(posting.title);
  if (!company || company !== normalize(employer) || !title || title !== normalize(offer.title)
      || NEGATIVE_NAME.test(company) || NEGATIVE_NAME.test(title)) return false;
  if (posting.url != null && httpsUrl(posting.url)?.href !== url.href) return false;
  if (posting.validThrough != null && !(Date.parse(posting.validThrough) >= now)) return false;
  if (posting.datePosted != null && !(Date.parse(posting.datePosted) <= now)) return false;
  const places = asArray(posting.jobLocation);
  return places.length === 1 && workplaceMatches(places[0], offer.workplace);
}

async function personioProbe(host, read, now) {
  const feed = await read(new URL(`https://${host}/xml`));
  if (!feed || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(feed.text)
      || XMLValidator.validate(feed.text) !== true) return 'unavailable';
  const parser = new XMLParser({ parseTagValue: false, processEntities: false });
  const positions = asArray(parser.parse(feed.text)?.['workzag-jobs']?.position);
  if (!positions.length) return 'inconclusive';
  const employers = positions.map((position) => normalize(position?.subcompany));
  if (looksLikeAggregator(employers.map((company) => ({ company })), host).aggregator) return 'aggregator';
  const employer = employers[0];
  if (!employer || employers.some((name) => name !== employer) || NEGATIVE_NAME.test(employer)) return 'inconclusive';
  const job = positions.map((position) => normalizePersonioJob(position)).find((entry) =>
    NUMERIC_ID.test(entry.jobReqId) && entry.title && entry.location && !NEGATIVE_NAME.test(entry.title));
  if (!job) return 'inconclusive';
  const url = new URL(`https://${host}/job/${job.jobReqId}`);
  const detail = await read(url);
  return detail && confirmsDetail(detail.text, url, { title: job.title, workplace: job.location }, employer, now)
    ? 'confirmed_ch' : 'inconclusive';
}

async function reflineProbe(tenant, read, now) {
  const host = REFLINE_HOST;
  const listing = await read(new URL(`https://${host}/${tenant}/positions.html`));
  if (!listing) return 'unavailable';
  const recognizableEmployer = /<title\b/i.test(listing.text) || /og:site_name/i.test(listing.text);
  const employer = recognizableEmployer ? employerNameFromPage(listing.text, host) : '';
  if (!employer || ['apply', 'refline', host].includes(normalize(employer))
      || NEGATIVE_NAME.test(employer)) return 'inconclusive';
  const offer = parseReflineListing(listing.text, { listingHost: host, tenant }).find((entry) =>
    entry.title && entry.workplace && !NEGATIVE_NAME.test(entry.title));
  if (!offer) return 'inconclusive';
  const url = httpsUrl(offer.url);
  if (!url || url.hostname !== host || url.search || url.hash
      || !new RegExp(`^/${tenant}/[A-Za-z0-9]+/pub/\\d+(?:/index\\.html)?$`).test(url.pathname)) return 'inconclusive';
  const detail = await read(url);
  return detail && confirmsDetail(detail.text, url, offer, employer, now)
    ? 'confirmed_ch' : 'inconclusive';
}

/** Fixture-first API. The caller must supply a vetted one-attempt transport. */
export async function observeHistoricalAtsKeys(keys, snapshots, {
  fetchImpl, clock = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('Vetted observer transport required');
  const selected = classifyHistoricalKeys(keys, snapshots);
  const { get, metrics } = makeReader(fetchImpl, clock, sleep);
  const providers = {};
  for (const provider of PROVIDERS) {
    const { report, selected: candidates } = selected[provider];
    const outcomes = { confirmed_ch: 0, inconclusive: 0, unavailable: 0, aggregator: 0 };
    for (const key of candidates) {
      const probe = provider === PERSONIO ? personioProbe : reflineProbe;
      let outcome;
      try {
        outcome = await probe(key, get, clock());
      } catch {
        outcome = 'inconclusive';
      }
      outcomes[outcome] += 1;
    }
    providers[provider] = { ...report, selected: candidates.length, ...outcomes };
  }
  return { providers, ...metrics };
}
