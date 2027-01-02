/** Private observational pass over the P11 slice, with no output of tenant keys. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetch as undiciFetch } from 'undici';
import { isInvokedDirectly } from '../is-invoked-directly.mjs';
import { openAttemptRegistry, registryWarning } from './ats-attempt-registry.mjs';
import { createSpecUrlPolicy } from './public-fetch-policy.mjs';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { normalizePersonioJob } from '../ats-clients/personio-client.mjs';
import { extractJobPostingNodes } from '../jobposting-jsonld.mjs';
import { robotsEnforced } from '../robots-policy.mjs';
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
export function classifyHistoricalKeys(keys, { platforms, candidates, crawlers }, sampling) {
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
    const excluded = sampling?.excluded?.[provider];
    if (sampling !== undefined && (typeof sampling?.period !== 'string'
        || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(sampling.period) || !(excluded instanceof Set))) {
      throw new Error('Invalid ATS sampling options');
    }
    const report = { historical_unique: 0, associated_or_crawler: 0, candidate: 0, p4_sample: 0, unseen: 0 };
    if (sampling) report.excluded = 0;
    const eligible = [];
    for (const key of [...new Set(input)].sort()) {
      report.historical_unique += 1;
      if (acquired[provider].has(key)) report.associated_or_crawler += 1;
      else if (candidateKnown[provider].has(key)) report.candidate += 1;
      else if (samples[provider].has(key)) report.p4_sample += 1;
      else {
        report.unseen += 1;
        if (excluded?.has(key)) report.excluded += 1;
        else eligible.push(key);
      }
    }
    const ordered = sampling ? eligible
      .map((key) => ({
        key,
        rank: createHash('sha256').update(JSON.stringify([sampling.period, provider, key])).digest(),
      }))
      .sort((a, b) => Buffer.compare(a.rank, b.rank))
      .map(({ key }) => key) : eligible;
    return [provider, { report, selected: ordered.slice(0, MAX_PER_PROVIDER) }];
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
    if (!httpsUrl(url.href) || !allowedHost || url.search || url.hash) return { reason: 'url_policy' };
    if (!robotsRequest && robotsEnforced()) {
      if (!robots.has(url.origin)) {
        const response = await get(new URL('/robots.txt', url), true);
        const text = response?.text;
        const delay = typeof text === 'string' && /^\s*crawl-delay\s*:/im.test(text);
        const html = typeof text === 'string' && /^\s*</.test(text);
        const policy = response?.status === 404 ? parseRobots('')
          : response?.status === 200 && !delay && !html ? parseRobots(text) : null;
        robots.set(url.origin, { policy, reason: response.reason ?? 'robots_policy' });
      }
      const { policy, reason } = robots.get(url.origin);
      if (!policy) return { reason };
      if (!robotsAllows(policy, pathname)) return { reason: 'robots_denied' };
    }
    if (metrics.requests >= MAX_REQUESTS || metrics.body_bytes >= MAX_TOTAL_BODY) return { reason: 'resource_limit' };
    const gap = lastStart + GAP_MS - clock();
    if (clock() - started + Math.max(0, gap) >= MAX_TIME_MS) return { reason: 'resource_limit' };
    if (gap > 0) await sleep(gap);
    const deadline = MAX_TIME_MS - (clock() - started);
    if (deadline < 1 || clock() - lastStart < GAP_MS) return { reason: 'resource_limit' };
    lastStart = clock();
    metrics.requests += 1;
    const signal = AbortSignal.timeout(Math.min(REQUEST_MS, deadline));
    try {
      const response = await fetchImpl(url.href, {
        method: 'GET', redirect: 'manual', signal, headers: { 'User-Agent': UA },
      });
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 404 && robotsRequest) return { status: 404 };
        return { reason: response.status >= 300 && response.status < 400 ? 'redirect' : 'http_error' };
      }
      const limit = Math.min(robotsRequest ? 64 * 1024 : MAX_BODY, MAX_TOTAL_BODY - metrics.body_bytes);
      const size = response.headers?.get('content-length');
      if (size != null && (!/^\d+$/.test(size) || Number(size) > limit)) {
        void response.body?.cancel().catch(() => {});
        return { reason: /^\d+$/.test(size) ? 'resource_limit' : 'invalid_format' };
      }
      let reader;
      try {
        reader = response.body?.getReader({ mode: 'byob' });
      } catch {
        return { reason: 'invalid_format' };
      }
      if (!reader) return { reason: 'invalid_format' };
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let text = '';
      let received = 0;
      try {
        while (received < limit) {
          const window = new Uint8Array(Math.min(16 * 1024, limit - received));
          const { value, done } = await reader.read(window);
          try {
            if (done) return { status: 200, text: text + decoder.decode() };
            metrics.body_bytes += value.byteLength;
            received += value.byteLength;
            text += decoder.decode(value, { stream: true });
          } catch {
            return { reason: 'invalid_format' };
          }
        }
        return { reason: 'resource_limit' };
      } finally {
        void reader.cancel().catch(() => {});
      }
    } catch (error) {
      return { reason: signal.aborted || error?.name === 'TimeoutError' ? 'timeout' : 'network_error' };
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

const insufficientProof = { outcome: 'inconclusive', reason: 'insufficient_proof' };

function detailOutcome(detail, url, offer, employer, now) {
  if (detail.reason) return { outcome: 'inconclusive', reason: detail.reason };
  return confirmsDetail(detail.text, url, offer, employer, now)
    ? { outcome: 'confirmed_ch', reason: 'confirmed_ch' } : insufficientProof;
}

async function personioProbe(host, read, now) {
  const feed = await read(new URL(`https://${host}/xml`));
  if (feed.reason) return { outcome: 'unavailable', reason: feed.reason };
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(feed.text) || XMLValidator.validate(feed.text) !== true) {
    return { outcome: 'unavailable', reason: 'invalid_format' };
  }
  const parser = new XMLParser({ parseTagValue: false, processEntities: false });
  const positions = asArray(parser.parse(feed.text)?.['workzag-jobs']?.position);
  if (!positions.length) return insufficientProof;
  const employers = positions.map((position) => normalize(position?.subcompany));
  if (looksLikeAggregator(employers.map((company) => ({ company })), host).aggregator) return { outcome: 'aggregator', reason: 'aggregator' };
  const employer = employers[0];
  if (!employer || employers.some((name) => name !== employer) || NEGATIVE_NAME.test(employer)) return insufficientProof;
  const job = positions.map((position) => normalizePersonioJob(position)).find((entry) =>
    NUMERIC_ID.test(entry.jobReqId) && entry.title && entry.location && !NEGATIVE_NAME.test(entry.title));
  if (!job) return insufficientProof;
  const url = new URL(`https://${host}/job/${job.jobReqId}`);
  return detailOutcome(await read(url), url, { title: job.title, workplace: job.location }, employer, now);
}

async function reflineProbe(tenant, read, now) {
  const host = REFLINE_HOST;
  const listing = await read(new URL(`https://${host}/${tenant}/positions.html`));
  if (listing.reason) return { outcome: 'unavailable', reason: listing.reason };
  const recognizableEmployer = /<title\b/i.test(listing.text) || /og:site_name/i.test(listing.text);
  const employer = recognizableEmployer ? employerNameFromPage(listing.text, host) : '';
  if (!employer || ['apply', 'refline', host].includes(normalize(employer))
      || NEGATIVE_NAME.test(employer)) return insufficientProof;
  const offer = parseReflineListing(listing.text, { listingHost: host, tenant }).find((entry) =>
    entry.title && entry.workplace && !NEGATIVE_NAME.test(entry.title));
  if (!offer) return insufficientProof;
  const url = httpsUrl(offer.url);
  if (!url || url.hostname !== host || url.search || url.hash
      || !new RegExp(`^/${tenant}/[A-Za-z0-9]+/pub/\\d+(?:/index\\.html)?$`).test(url.pathname)) return insufficientProof;
  return detailOutcome(await read(url), url, offer, employer, now);
}

/** Fixture-first API. The caller must supply a vetted one-attempt transport. */
export async function observeHistoricalAtsKeys(keys, snapshots, {
  fetchImpl, sampling, onAttempt, clock = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('Vetted observer transport required');
  const selected = classifyHistoricalKeys(keys, snapshots, sampling);
  const { get, metrics } = makeReader(fetchImpl, clock, sleep);
  const providers = {};
  for (const provider of PROVIDERS) {
    const { report, selected: candidates } = selected[provider];
    const outcomes = { confirmed_ch: 0, inconclusive: 0, unavailable: 0, aggregator: 0 };
    const terminalReasons = {};
    const probe = provider === PERSONIO ? personioProbe : reflineProbe;
    for (const key of candidates) {
      const before = metrics.requests;
      const { outcome, reason } = await probe(key, get, clock())
        .catch(() => ({ outcome: 'inconclusive', reason: 'probe_error' }));
      outcomes[outcome] += 1;
      terminalReasons[reason] = (terminalReasons[reason] ?? 0) + 1;
      // A tenant skipped by the run budget was not attempted.
      if (metrics.requests > before) onAttempt?.({ provider, key, outcome, reason });
    }
    providers[provider] = { ...report, selected: candidates.length, ...outcomes, terminal_reasons: terminalReasons };
  }
  return { providers, ...metrics };
}

const LOCATOR_RUN = '50923451028';
const PRIVATE_EXTRACTOR = fileURLToPath(new URL('./commoncrawl_parquet_pilot.py', import.meta.url));
const MAX_PRIVATE_BYTES = 256 * 1024;
const EXTRACTOR_TIMEOUT_MS = 420_000;
const INDEX_FIELDS = ['groups', 'requests', 'manifest_bytes', 'metadata_range_bytes', 'chunk_bytes', 'total_http_body_bytes'];

function requireLocator(locatorRun) {
  if (locatorRun !== LOCATOR_RUN) throw new Error('Unknown observation locator');
}

/** Capture only the private descriptor. Child stdout/stderr are discarded. */
export function readPrivateObservation(locatorRun, {
  executable = 'python', args = ['-B', PRIVATE_EXTRACTOR, '--locator-run', locatorRun, '--private-observer'],
} = {}) {
  requireLocator(locatorRun);
  return new Promise((resolve, reject) => {
    const failed = () => new Error('Private ATS extraction failed');
    let child;
    try {
      child = spawn(executable, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
    } catch {
      reject(failed());
      return;
    }
    const pipe = child.stdio[3];
    const chunks = [];
    let received = 0;
    const stop = () => {
      clearTimeout(timer);
      pipe.destroy();
      child.kill('SIGKILL');
      reject(failed());
    };
    const timer = setTimeout(stop, EXTRACTOR_TIMEOUT_MS);
    pipe.on('data', (chunk) => {
      received += chunk.length;
      if (received > MAX_PRIVATE_BYTES) stop();
      else chunks.push(chunk);
    });
    pipe.once('error', stop);
    child.once('error', stop);
    child.once('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 || received > MAX_PRIVATE_BYTES) {
        reject(failed());
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(failed());
      }
    });
  });
}

async function readTrackedJson(path, limit) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > limit) throw new Error('Invalid tracked ATS inventory');
  return JSON.parse(await readFile(path, 'utf8'));
}

/** Read only the three tracked inventories in this Actions checkout. */
export async function loadTrackedAtsInventory(repo, checkoutSha) {
  if (!/^[a-f0-9]{40}$/.test(checkoutSha ?? '')) throw new Error('Missing inventory checkout SHA');
  const root = join(repo, 'data', 'prospector');
  const crawlDir = join(root, 'crawlers');
  const filenames = (await readdir(crawlDir, { withFileTypes: true }))
    .filter((entry) => entry.name.endsWith('.json'));
  if (!filenames.length || filenames.length > 4096 || filenames.some((entry) => !entry.isFile())) {
    throw new Error('Invalid crawler descriptor inventory');
  }
  const platforms = await readTrackedJson(join(root, 'platforms.json'), 16 * 1024 * 1024);
  const candidates = await readTrackedJson(join(root, 'candidates.json'), 128 * 1024 * 1024);
  const crawlers = [];
  for (const file of filenames) {
    crawlers.push(await readTrackedJson(join(crawlDir, file.name), 128 * 1024));
  }
  if (!candidates?.candidates || !Object.keys(candidates.candidates).length) {
    throw new Error('Empty tracked candidate inventory');
  }
  return { platforms, candidates, crawlers, checkoutSha };
}

function validatedIndexReceipt(index) {
  if (index?.locator_run !== LOCATOR_RUN || index?.crawl !== 'CC-MAIN-2026-51'
      || INDEX_FIELDS.some((field) => !Number.isSafeInteger(index[field]) || index[field] <= 0)
      || index.groups !== 2 || index.requests !== 13
      || index.total_http_body_bytes > 64 * 1024 * 1024
      || index.total_http_body_bytes !== index.manifest_bytes + index.metadata_range_bytes + index.chunk_bytes) {
    throw new Error('Invalid ATS index receipt');
  }
  return {
    locator_run: LOCATOR_RUN,
    crawl: 'CC-MAIN-2026-51',
    ...Object.fromEntries(INDEX_FIELDS.map((field) => [field, index[field]])),
  };
}

export async function runVerifyCh(locatorRun, {
  loadInventory, extract = readPrivateObservation, observe, openRegistry = openAttemptRegistry,
} = {}) {
  requireLocator(locatorRun);
  const snapshots = await loadInventory();
  // Validate inventory presence before opening the Parquet fetch.
  classifyHistoricalKeys({ [PERSONIO]: [], [REFLINE]: [] }, snapshots);
  const { keys, index } = await extract(locatorRun);
  const receipt = validatedIndexReceipt(index);
  const registry = await openRegistry(keys, { checkpoint: receipt.crawl });
  // Without a readable registry the selection stays the historical one.
  const { sampling } = registry;
  const selected = classifyHistoricalKeys(keys, snapshots, sampling);
  const attempts = [];
  const observed = await observe(keys, snapshots, selected, {
    sampling, onAttempt: (attempt) => attempts.push(attempt),
  });
  await registry.record(attempts);
  return {
    mode: 'verify-ch',
    parquet: receipt,
    inventory: {
      git_sha: snapshots.checkoutSha,
      candidates: Object.keys(snapshots.candidates.candidates).length,
      crawler_descriptors: snapshots.crawlers.length,
      scope: 'tracked_checkout_only',
      complete_production_inventory: false,
      novelty: 'unseen_in_loaded_inventories_only',
    },
    registry: registry.report,
    live: observed,
    candidate_writes: 0,
  };
}

async function observeWithPinnedDns(keys, snapshots, selected, options) {
  const seedUrls = [
    ...selected[PERSONIO].selected.map((host) => `https://${host}/`),
    `https://${REFLINE_HOST}/`,
  ];
  const policy = createSpecUrlPolicy({ seedUrls });
  try {
    return await observeHistoricalAtsKeys(keys, snapshots, {
      ...options,
      fetchImpl: async (url, init) => undiciFetch(await policy(url), {
        ...init, headers: { ...init.headers, Connection: 'close' },
        dispatcher: policy.dispatcher, redirect: 'manual',
      }),
    });
  } finally {
    await policy.dispatcher.destroy();
  }
}

function parseCredentials(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main'
        || process.argv.length !== 4 || process.argv[2] !== '--locator-run') {
      throw new Error('Invalid runner invocation');
    }
    const credentials = parseCredentials(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    // The extractor child inherits the environment.
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    const report = await runVerifyCh(process.argv[3], {
      loadInventory: () => loadTrackedAtsInventory(process.cwd(), process.env.GITHUB_SHA),
      observe: observeWithPinnedDns,
      openRegistry: (keys, options) => openAttemptRegistry(keys, { ...options, credentials }),
    });
    console.log(JSON.stringify(report));
    const warning = registryWarning(report.registry);
    if (warning) console.log(`::warning title=Registro tentativi ATS::${warning}`);
  } catch {
    console.error('P11 CH observation failed');
    process.exitCode = 1;
  }
}
