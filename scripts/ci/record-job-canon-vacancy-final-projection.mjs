import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { projectFinalNativeVacancyManifest } from '../lib/job-canon-vacancy-final-projection.mjs';
import { parseJsonNoDuplicates } from '../lib/json-no-duplicates.mjs';

const sha = /^[a-f0-9]{64}$/;
const decimal = /^[1-9][0-9]*$/;
const repository = 'valerielinc-ops/frontaliere-si-o-no';
const parse = (raw, label) => parseJsonNoDuplicates(new TextDecoder('utf-8', { fatal: true }).decode(raw), label);

function nativeUpload(output) {
  const id = output?.['artifact-id'];
  const value = output?.['artifact-digest'];
  const digest = typeof value === 'string' ? value.replace(/^sha256:/, '') : '';
  if (typeof id !== 'string' || !decimal.test(id) || typeof digest !== 'string' || !sha.test(digest)) {
    throw new Error('Missing selected successful upload identity');
  }
  return { id, digest };
}

async function record(env) {
  if (!env.VACANCY_PLAN_SHA256) return;
  const locale = env.VACANCY_LOCALE;
  const validJob = locale === 'it' ? env.GITHUB_JOB === 'finalize-it-publish'
    : ['de', 'en', 'fr'].includes(locale) && env.GITHUB_JOB === 'publish-nonit-shards';
  if (!validJob || env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REPOSITORY_ID !== '1155425496'
    || env.GITHUB_EVENT_NAME !== 'workflow_dispatch'
    || env.GITHUB_WORKFLOW_REF !== `${repository}/.github/workflows/deploy-publish.yml@refs/heads/main`
    || !sha.test(env.VACANCY_PLAN_SHA256)) throw new Error('Wrong exact native manifest publisher invocation');

  const directory = path.join(env.RUNNER_TEMP, 'job-canon-vacancy-plan');
  const planBytes = await readFile(path.join(directory, 'admission.json'));
  if (createHash('sha256').update(planBytes).digest('hex') !== env.VACANCY_PLAN_SHA256) {
    throw new Error('Native manifest selection plan pin changed');
  }
  const plan = parse(planBytes, 'exact native final selection plan');
  if (!plan.sections.some(section => section.locale === locale)) return;
  const originals = new Map();
  for (const { section, locale: sectionLocale } of plan.sections) {
    if (sectionLocale !== locale) continue;
    if (typeof section !== 'string' || !/^[a-z-]+$/.test(section) || originals.has(section)) {
      throw new Error('Wrong exact native section');
    }
    originals.set(section, await readFile(path.join(env.RUNNER_TEMP, 'shard-content-manifests', locale, section + '.json')));
  }

  const finalBytes = await readFile(path.join(env.RUNNER_TEMP, 'section-page-manifest-' + locale + '.json'));
  const batches = parse(Buffer.from(env.VACANCY_BATCH_UPLOAD_OUTPUTS), 'successful native batch upload outputs');
  if (!Array.isArray(batches) || batches.length !== 6) throw new Error('Invalid native output roster');
  const nativeBatches = new Map(batches.flatMap((output, index) => output?.['artifact-id']
    ? [[index + 1, nativeUpload(output)]] : []));
  const projection = projectFinalNativeVacancyManifest({
    finalBytes,
    finalManifest: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(finalBytes)),
    publisher: {
      sourceRunId: env.VACANCY_SOURCE_RUN_ID, sourceRunAttempt: env.VACANCY_SOURCE_RUN_ATTEMPT,
      sourceCommit: env.VACANCY_SOURCE_SHA, generation: env.VACANCY_BUILD_ID,
      publisherRunId: env.GITHUB_RUN_ID, publisherRunAttempt: env.GITHUB_RUN_ATTEMPT, publisherSha: env.GITHUB_WORKFLOW_SHA,
    },
    planSha256: env.VACANCY_PLAN_SHA256,
    planBytes, scopeBytes: await readFile(path.join(directory, 'scope.json')),
    rawOriginalBySection: originals, nativeBatches,
  });
  if (!projection) return;
  const nativeManifest = nativeUpload(parse(Buffer.from(env.VACANCY_MANIFEST_UPLOAD_OUTPUT), 'successful native manifest upload output'));
  const output = path.join(env.RUNNER_TEMP, 'job-canon-vacancy-final');
  await mkdir(output, { mode: 0o700 });
  await writeFile(path.join(output, 'projection.json'), JSON.stringify({ projection, nativeManifest }) + '\n',
    { mode: 0o600, flag: 'wx' });
  await appendFile(env.GITHUB_OUTPUT, 'has_projection=true\n');
}

record(process.env).catch(() => {
  console.error('Exact final native vacancy metadata held.');
  process.exitCode = 1;
});
