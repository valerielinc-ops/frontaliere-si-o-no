import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { getServiceAccountAccessToken } from './lib/google-service-account-token.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import {
  currentHistoricalAts, publishHistoricalAts, validateHistoricalAtsReport,
} from './lib/prospector/sources/commoncrawl-ats-publication.mjs';
import {
  FULL_MAX_METADATA_BYTES, FULL_MAX_REQUESTS, FULL_MAX_SHARDS,
} from './lib/prospector/sources/commoncrawl-ats.mjs';
import { digest } from './lib/prospector/sources/overture.mjs';
import { runMonthlyAtsLocator } from './prospect-refresh-commoncrawl-ats.mjs';
import { googleStorage } from './prospect-refresh-overture.mjs';

const HISTORICAL_PREFIX = 'prospector/commoncrawl-ats/historical/';
const STORAGE_READ_ONLY = 'https://www.googleapis.com/auth/devstorage.read_only';
const STORAGE_READ_WRITE = 'https://www.googleapis.com/auth/devstorage.read_write';
const READER = fileURLToPath(new URL('./lib/prospector/commoncrawl_parquet_census.py', import.meta.url));

function historicalKey(key) {
  if (!key.startsWith(HISTORICAL_PREFIX)) throw new Error('Oggetto fuori dal prefisso storico ATS');
  return key;
}

export async function historicalReadStore(credentials, { accessToken = getServiceAccountAccessToken, storage = googleStorage } = {}) {
  const backend = storage(await accessToken(credentials, STORAGE_READ_ONLY));
  return { read: (key, ...args) => backend.read(historicalKey(key), ...args) };
}

function monthlyReceiptBytes(plan) {
  return Buffer.from(JSON.stringify(plan.receipt));
}

export async function readMonthlyAtsSlice(plan, execute = execFile) {
  const payload = monthlyReceiptBytes(plan);
  const checksum = digest(payload);
  const result = await new Promise((resolve, reject) => {
    const child = execute('python3', ['-B', READER, '--expected-crawls', ...plan.crawls], {
      timeout: 420_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
      env: { PATH: process.env.PATH, RECEIPT_SHA256: checksum },
    }, (error, stdout) => {
      if (error) reject(new Error('Reader ATS mensile non riuscito'));
      else resolve(stdout);
    });
    child.stdin.on('error', () => reject(new Error('Ricevuta ATS non consegnata al reader')));
    child.stdin.end(payload);
  });
  const observed = JSON.parse(result);
  if (observed.receipt_sha256 !== checksum) throw new Error('Digest del reader ATS discordante');
  return observed;
}

async function observeMonthlyHistoricalAts({
  registry, readPublication, fetcher = fetch, readSlice = readMonthlyAtsSlice, intervalMs = undefined, decode = undefined,
}) {
  const requests = { catalog: 0, locatorManifest: 0, locatorRange: 0, reader: 0 };
  const countFetch = (url, options) => {
    if (new Headers(options?.headers).has('range')) requests.locatorRange++;
    else if (String(url).endsWith('/collinfo.json')) requests.catalog++;
    else requests.locatorManifest++;
    return fetcher(url, options);
  };
  const plan = await runMonthlyAtsLocator({ registry, readPublication, fetcher: countFetch, intervalMs, decode });
  if (plan.outcome !== 'ready') return { summary: { ...plan, requests }, plan, observed: null };

  const observed = await readSlice(plan);
  requests.reader = observed.report.requests;
  const { receipt, ...summary } = plan;
  return { summary: { ...summary, requests }, plan, observed };
}

export async function dryMonthlyHistoricalAts(options) {
  const { summary, observed } = await observeMonthlyHistoricalAts(options);
  return { ...summary, ...observed, requests: summary.requests };
}

function verifyMonthlyReport(plan, observed, requests) {
  if (observed.receipt_sha256 !== digest(monthlyReceiptBytes(plan))) {
    throw new Error('Digest del reader ATS discordante');
  }
  const report = validateHistoricalAtsReport(observed.report);
  const receipts = plan.receipt.receipts;
  const collections = receipts.map(row => ({
    crawl: row.crawl, manifest_sha256: row.manifest_sha256, inventory_shards: row.shard_count,
    read_shards: new Set(row.locators.map(locator => locator.filename)).size, groups: row.locators.length,
  }));
  const providers = [...new Set(receipts.flatMap(row => row.locators.map(locator => locator.provider)))];
  const coverage = Object.fromEntries(receipts.map(row => [
    row.crawl, Object.fromEntries(providers.map(provider => [
      provider, row.locators.filter(locator => locator.provider === provider).length,
    ])),
  ]));
  if (!isDeepStrictEqual(collections.map(row => row.crawl), plan.crawls)
    || !isDeepStrictEqual(collections.toReversed(), report.collections)
    || !isDeepStrictEqual(coverage, observed.groups_by_provider_and_collection)
    || !providers.every(provider => report.providers[provider]?.groups
      === Object.values(coverage).reduce((sum, counts) => sum + counts[provider], 0))) {
    throw new Error('Copertura del reader ATS discordante dalla ricevuta');
  }

  const { metadata, slice } = plan;
  if (metadata.shards !== collections.reduce((sum, row) => sum + row.inventory_shards, 0)
    || metadata.shards > FULL_MAX_SHARDS || metadata.requests > FULL_MAX_REQUESTS
    || metadata.bytes > FULL_MAX_METADATA_BYTES
    || metadata.requests !== requests.catalog + requests.locatorManifest + requests.locatorRange
    || requests.catalog !== 1 || requests.locatorManifest !== receipts.length
    || report.max_bytes !== slice.maxBytes || report.chunk_bytes !== slice.projectedBytes
    || report.manifest_bytes + report.metadata_range_bytes > slice.reservedBytes) {
    throw new Error('Contatori del censimento mensile ATS discordanti');
  }
  return { report, coverage };
}

async function historicalWriteStore(credentials, { accessToken, storage }) {
  const backend = storage(await accessToken(credentials, STORAGE_READ_WRITE));
  const { bucketPermissions } = await backend.inspectAccess();
  if (!['storage.objects.get', 'storage.objects.create', 'storage.objects.delete']
    .every(permission => bucketPermissions?.includes(permission))) {
    throw new Error('Permessi GCS per la pubblicazione storica non attestati');
  }
  return {
    async read(key, ...args) {
      const object = await backend.read(historicalKey(key), ...args);
      if (key === HISTORICAL_PREFIX + 'latest.json' && !object) {
        throw new Error('Puntatore storico ATS corrente assente');
      }
      return object;
    },
    putImmutable: (key, ...args) => backend.putImmutable(historicalKey(key), ...args),
    write: (key, ...args) => backend.write(historicalKey(key), ...args),
  };
}

export async function publishScheduledHistoricalAts({
  credentials, accessToken = getServiceAccountAccessToken, storage = googleStorage, ...options
}) {
  const auth = { accessToken, storage };
  const readonly = await historicalReadStore(credentials, auth);
  const prior = await currentHistoricalAts(readonly, { requireCurrent: true });
  if (!prior.manifest) throw new Error('Puntatore storico ATS corrente assente');

  const { plan, summary, observed } = await observeMonthlyHistoricalAts({
    ...options, readPublication: async () => prior,
  });
  if (plan.outcome !== 'ready') return summary;

  const { report, coverage } = verifyMonthlyReport(plan, observed, summary.requests);
  const store = await historicalWriteStore(credentials, auth);
  const publication = await publishHistoricalAts(store, report);
  const state = publication.outcome === 'not-newer'
    ? publication
    : await currentHistoricalAts(store, { requireCurrent: true });
  if (!state.manifest || state.key !== publication.key) {
    throw new Error('Manifest ATS schedulato non attestato dal puntatore');
  }
  const { payloadGeneration, sha256: payloadSha256 } = state.manifest;
  return {
    ...summary, outcome: publication.outcome, receipt_sha256: observed.receipt_sha256,
    groups_by_provider_and_collection: coverage, report,
    publication: { manifest: state.key, payloadGeneration, payloadSha256 },
  };
}

if (isInvokedDirectly(import.meta.url)) {
  const event = process.env.GITHUB_EVENT_NAME;
  const scheduled = event === 'schedule';
  try {
    if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main'
      || process.env.GITHUB_REPOSITORY !== 'valerielinc-ops/frontaliere-si-o-no'
      || (!scheduled && event !== 'workflow_dispatch')) {
      throw new Error('Censimento mensile ATS riservato al workflow su main');
    }
    const credentials = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON ?? '{}');
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    const registry = JSON.parse(await readFile(new URL('../data/prospector/platforms.json', import.meta.url), 'utf8'));
    if (scheduled) {
      console.log(JSON.stringify(await publishScheduledHistoricalAts({ credentials, registry })));
    } else {
      const readPublication = async () => currentHistoricalAts(await historicalReadStore(credentials));
      console.log(JSON.stringify(await dryMonthlyHistoricalAts({ registry, readPublication })));
    }
  } catch (error) {
    // Child, credentials and source errors may contain paths or raw data.
    const failure = scheduled ? 'Censimento ATS schedulato non riuscito' : 'Dry ATS mensile non riuscito';
    console.error(failure + ' (' + error.name + ')');
    process.exitCode = 1;
  }
}
