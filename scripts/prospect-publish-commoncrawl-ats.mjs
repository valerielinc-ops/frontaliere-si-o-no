import { execFile } from 'node:child_process';
import { promisify, isDeepStrictEqual } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { getServiceAccountAccessToken } from './lib/google-service-account-token.mjs';
import { currentHistoricalAts, publishHistoricalAts } from './lib/prospector/sources/commoncrawl-ats-publication.mjs';
import { googleStorage } from './prospect-refresh-overture.mjs';

const REPOSITORY = 'valerielinc-ops/frontaliere-si-o-no';
const SOURCE = Object.freeze({
  runId: 50954218221,
  attempt: 1,
  workflowId: 463297934,
  jobId: 157300865853,
  job: 'historical-dry',
  step: 'Read historical aggregates from the pinned receipts',
  stepNumber: 6,
  sha: '4d97639011d8946717c102592ff0ef19e2e4efc7',
  receiptSha256: '714170bc695eb2c03df126895b4ec7a054e821f2389c29eb691d37c634f4226e',
});
const COVERAGE = {
  'CC-MAIN-2026-47': { 'personio.com': 1, 'refline.ch': 1 },
  'CC-MAIN-2026-51': { 'personio.com': 1, 'refline.ch': 0 },
};
const PREFIX = 'prospector/commoncrawl-ats/historical/';
const LOG_LIMIT = 512 * 1024;
const runFile = promisify(execFile);

async function readGh(args) {
  const { stdout } = await runFile('gh', args, {
    timeout: 45_000,
    maxBuffer: LOG_LIMIT,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GH_TOKEN: process.env.GH_TOKEN,
      GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
  });
  return stdout;
}

function verifyRun(run) {
  const validRun = run?.databaseId === SOURCE.runId && run.attempt === SOURCE.attempt
    && run.workflowDatabaseId === SOURCE.workflowId && run.headSha === SOURCE.sha
    && run.url === 'https://github.com/' + REPOSITORY + '/actions/runs/' + SOURCE.runId + '/attempts/' + SOURCE.attempt
    && run.headBranch === 'main' && run.event === 'workflow_dispatch'
    && run.status === 'completed' && run.conclusion === 'success';
  const jobs = Array.isArray(run?.jobs) ? run.jobs.filter(job => job.name === SOURCE.job) : [];
  const steps = Array.isArray(jobs[0]?.steps) ? jobs[0].steps.filter(step => step.name === SOURCE.step) : [];
  if (!validRun || jobs.length !== 1 || jobs[0].databaseId !== SOURCE.jobId || jobs[0].conclusion !== 'success'
    || steps.length !== 1 || steps[0].number !== SOURCE.stepNumber || steps[0].conclusion !== 'success') {
    throw new Error('fonte del censimento storico discordante');
  }
}

function readReport(log) {
  if (Buffer.byteLength(log) > LOG_LIMIT) throw new Error('log storico oltre limite');
  const prefix = SOURCE.job + '\t' + SOURCE.step + '\t';
  const reports = [];
  for (const line of log.split(/\r?\n/u)) {
    if (!line.startsWith(prefix)) continue;
    const message = line.slice(prefix.length).replace(/^\S+\s+/u, '').trim();
    // The step also logs a multiline RECEIPT_JSON environment value.
    if (message.startsWith('{"groups_by_provider_and_collection":')) reports.push(JSON.parse(message));
  }
  if (reports.length !== 1) throw new Error('attesa una sola riga aggregata dal dry storico');

  const observed = reports[0];
  const report = observed.report;
  if (observed.receipt_sha256 !== SOURCE.receiptSha256
    || !isDeepStrictEqual(observed.groups_by_provider_and_collection, COVERAGE)
    || report?.groups !== 3 || report.requests !== 20 || report.chunk_bytes !== 64_394_657
    || report.providers?.['personio.com']?.groups !== 2 || report.providers?.['refline.ch']?.groups !== 1
    || !Array.isArray(report.collections) || report.collections.length !== 2
    || !report.collections.some(row => row.crawl === 'CC-MAIN-2026-47' && row.groups === 2)
    || !report.collections.some(row => row.crawl === 'CC-MAIN-2026-51' && row.groups === 1)) {
    throw new Error('ricevuta o copertura del censimento storico discordante');
  }
  return report;
}

function scopedStore(store) {
  function key(name) {
    if (!name.startsWith(PREFIX)) throw new Error('oggetto fuori dal prefisso storico ATS');
    return name;
  }
  return {
    read: (name, ...args) => store.read(key(name), ...args),
    putImmutable: (name, ...args) => store.putImmutable(key(name), ...args),
    write: (name, ...args) => store.write(key(name), ...args),
  };
}

async function getStore() {
  const credentials = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON ?? '{}');
  const token = await getServiceAccountAccessToken(credentials, 'https://www.googleapis.com/auth/devstorage.read_write');
  return googleStorage(token);
}

export async function publishObservedHistoricalAts({ gh = readGh, openStore = getStore } = {}) {
  const args = ['run', 'view', String(SOURCE.runId), '--repo', REPOSITORY, '--attempt', String(SOURCE.attempt)];
  verifyRun(JSON.parse(await gh([...args, '--json',
    'databaseId,attempt,workflowDatabaseId,headSha,headBranch,event,status,conclusion,url,jobs'])));
  const report = readReport(await gh([...args, '--job', String(SOURCE.jobId), '--log']));

  const backend = await openStore();
  const { bucketPermissions } = await backend.inspectAccess();
  if (!['storage.objects.get', 'storage.objects.create', 'storage.objects.delete']
    .every(permission => bucketPermissions?.includes(permission))) {
    throw new Error('permessi GCS per la pubblicazione storica non attestati');
  }
  const store = scopedStore(backend);
  const publication = await publishHistoricalAts(store, report);
  const state = publication.outcome === 'not-newer'
    ? publication
    : await currentHistoricalAts(store, { requireCurrent: true });
  if (!state.manifest || state.key !== publication.key) {
    throw new Error('manifest pubblicato non attestato dal puntatore storico');
  }
  const { payload, bytes, payloadGeneration, sha256 } = state.manifest;
  if (publication.outcome !== 'not-newer') {
    const published = await store.read(payload, bytes, payloadGeneration);
    const collections = [...report.collections].sort((a, b) => a.crawl < b.crawl ? -1 : 1);
    if (!published || !isDeepStrictEqual(
      JSON.parse(gunzipSync(published.bytes, { maxOutputLength: 16 * 1024 }).toString('utf8')),
      { ...report, collections },
    )) {
      throw new Error('aggregato pubblicato discordante');
    }
  }
  return {
    runId: SOURCE.runId, attempt: SOURCE.attempt, sourceSha: SOURCE.sha, receiptSha256: SOURCE.receiptSha256,
    result: publication.outcome, manifest: state.key, payloadGeneration, payloadSha256: sha256,
  };
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main'
      || process.env.GITHUB_REPOSITORY !== REPOSITORY || process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch') {
      throw new Error('pubblicazione storica riservata al workflow manuale su main');
    }
    console.log(JSON.stringify(await publishObservedHistoricalAts()));
  } catch {
    // Gli errori dei sottoprocessi e del backend possono contenere dati grezzi.
    console.error('Pubblicazione storica ATS non riuscita.');
    process.exitCode = 1;
  }
}
