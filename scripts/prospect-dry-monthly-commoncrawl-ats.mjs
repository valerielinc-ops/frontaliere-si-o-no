import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { getServiceAccountAccessToken } from './lib/google-service-account-token.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { currentHistoricalAts } from './lib/prospector/sources/commoncrawl-ats-publication.mjs';
import { digest } from './lib/prospector/sources/overture.mjs';
import { runMonthlyAtsLocator } from './prospect-refresh-commoncrawl-ats.mjs';
import { googleStorage } from './prospect-refresh-overture.mjs';

const HISTORICAL_PREFIX = 'prospector/commoncrawl-ats/historical/';
const STORAGE_READ_ONLY = 'https://www.googleapis.com/auth/devstorage.read_only';
const READER = fileURLToPath(new URL('./lib/prospector/commoncrawl_parquet_census.py', import.meta.url));

export async function historicalReadStore(credentials, { accessToken = getServiceAccountAccessToken, storage = googleStorage } = {}) {
  const backend = storage(await accessToken(credentials, STORAGE_READ_ONLY));
  return {
    read(key, ...args) {
      if (!key.startsWith(HISTORICAL_PREFIX)) throw new Error('Oggetto fuori dal prefisso storico ATS');
      return backend.read(key, ...args);
    },
  };
}

export async function readMonthlyAtsSlice(plan, execute = execFile) {
  const payload = Buffer.from(JSON.stringify(plan.receipt));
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

export async function dryMonthlyHistoricalAts({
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
  if (plan.outcome !== 'ready') return { ...plan, requests };

  const observed = await readSlice(plan);
  requests.reader = observed.report.requests;
  const { receipt, ...summary } = plan;
  return { ...summary, ...observed, requests };
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main'
      || process.env.GITHUB_REPOSITORY !== 'valerielinc-ops/frontaliere-si-o-no'
      || process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch') {
      throw new Error('Dry mensile riservato al workflow manuale su main');
    }
    const credentials = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON ?? '{}');
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    const registry = JSON.parse(await readFile(new URL('../data/prospector/platforms.json', import.meta.url), 'utf8'));
    const readPublication = async () => currentHistoricalAts(await historicalReadStore(credentials));
    console.log(JSON.stringify(await dryMonthlyHistoricalAts({ registry, readPublication })));
  } catch (error) {
    // Child, credentials and source errors may contain paths or raw data.
    console.error('Dry ATS mensile non riuscito (' + error.name + ')');
    process.exitCode = 1;
  }
}
