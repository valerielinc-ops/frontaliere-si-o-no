import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { exactVacancyPath, canonicalJobCanonExactVacancyPaths } from '../lib/job-canon-exact-vacancy-paths.mjs';
import { parseJsonNoDuplicates } from '../lib/json-no-duplicates.mjs';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { selectExactReleaseScope } from '../lib/job-canon-vacancy-release-scope.mjs';
import { jobCanonV2ShardKey } from '../../infra/cloudflare-worker/locale-router.js';
import { JOB_CANON_VACANCY_SHARD_PROOF } from '../../infra/cloudflare-worker/job-canon-vacancy-proof.js';

const execute = promisify(execFile);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const decode = (bytes, name) => parseJsonNoDuplicates(new TextDecoder('utf-8', { fatal: true }).decode(bytes), name);
const run = /^[1-9][0-9]*$/;
const sha = /^[a-f0-9]{40}$/;

function requireThat(value, problem) {
  if (!value) throw new Error(problem);
}

export async function prepareJobCanonVacancyPlan({ source, publisher, release, stock, readRepository }) {
  requireThat(source?.kind === 'job-canon-vacancy-source-scope-v1'
    && source.sourceRunId === publisher.sourceRunId && source.sourceRunAttempt === publisher.sourceRunAttempt
    && source.sourceCommit === publisher.sourceCommit && source.generation === publisher.generation
    && [source.sourceRunId, source.sourceRunAttempt, publisher.publisherRunId, publisher.publisherRunAttempt]
      .every(value => typeof value === 'string' && run.test(value))
    && source.sourceRunId !== publisher.publisherRunId && sha.test(publisher.publisherSha)
    && Array.isArray(source.claims) && source.claims.length, 'Unverified exact vacancy source scope');
  const scope = await selectExactReleaseScope({
    sourceClaims: source.claims, readBucket: release.readBucket, rawManifest: release.manifestRaw,
    pinnedManifestSha256: source.manifestSha256, sourceCommit: source.sourceCommit, generation: source.generation,
    canonicalJobCanonExactVacancyPaths, parseJsonNoDuplicates, exactVacancyPath, jobCanonV2ShardKey,
    requiredProof: JOB_CANON_VACANCY_SHARD_PROOF,
  });
  requireThat(scope.selectedSourceCount === source.claims.length, 'Native vacancy scope contains an unqualified claim');

  const sections = new Map();
  for (const claim of source.claims) {
    const route = exactVacancyPath(claim.destination);
    const sectionSlug = route.root.split('/').at(-2);
    const candidates = Object.entries(stock.slugs).filter(([section, slugs]) =>
      section !== 'svizzera' && slugs?.[route.locale] === sectionSlug);
    requireThat(candidates.length === 1, 'Vacancy target has no unique native section');
    const [section] = candidates[0];
    const identity = section + ':' + route.locale;
    if (sections.has(identity)) continue;
    const owner = stock.siteOwners[section] ?? stock.owners[section] ?? 'valerielinc-ops';
    requireThat(typeof owner === 'string' && /^[A-Za-z0-9-]+$/.test(owner), 'Invalid native section owner');
    const repository = `${owner}/frontaliere-${section}-${route.locale}`;
    const native = await readRepository(repository);
    requireThat(native?.full_name === repository && native.default_branch === 'main'
      && Number.isSafeInteger(native.id) && native.id > 0, 'Unexpected native section repository identity');
    sections.set(identity, { section, locale: route.locale, prefix: route.root.slice(1, -1), repository, repositoryId: native.id });
  }

  const admissionBytes = Buffer.from(JSON.stringify({
    kind: 'job-canon-vacancy-post-push-admission-v1', ...publisher, scopeSha256: scope.scopeSha,
    sections: [...sections.values()],
  }) + '\n');
  return { admissionBytes, planSha256: hash(admissionBytes), scopeBytes: scope.scopeBytes };
}

async function optionalFile(file) {
  try {
    await access(file);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  return readFile(file);
}

async function main(env) {
  const root = process.cwd();
  const sourceRaw = await optionalFile(path.join(root, '.cache/job-canon-vacancy-source.json'));
  if (!sourceRaw) return;
  requireThat(env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY_ID === '1155425496'
    && env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_JOB === 'publish-it-cdn'
    && env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_SHA === env.GITHUB_WORKFLOW_SHA
    && env.GITHUB_WORKFLOW_REF === 'valerielinc-ops/frontaliere-si-o-no/.github/workflows/deploy-publish.yml@refs/heads/main'
    && env.GH_TOKEN, 'Unsupported publisher invocation for exact vacancy evidence');
  const releaseRoot = path.join(root, 'dist/job-canon');
  const stockFile = async name => decode(await readFile(new URL('../lib/' + name, import.meta.url)), name);
  const result = await prepareJobCanonVacancyPlan({
    source: decode(sourceRaw, 'native build vacancy scope'),
    publisher: {
      sourceRunId: env.EXPECTED_SOURCE_RUN_ID, sourceRunAttempt: env.EXPECTED_SOURCE_RUN_ATTEMPT,
      sourceCommit: env.EXPECTED_SOURCE_SHA, generation: env.DEPLOY_BUILD_ID,
      publisherRunId: env.GITHUB_RUN_ID, publisherRunAttempt: env.GITHUB_RUN_ATTEMPT, publisherSha: env.GITHUB_WORKFLOW_SHA,
    },
    release: {
      manifestRaw: await readFile(path.join(releaseRoot, 'manifest.json')),
      readBucket: filename => readFile(path.join(releaseRoot, 'v2', filename)),
    },
    stock: {
      slugs: await stockFile('section-shard-slugs.json'), owners: await stockFile('section-shard-owners.json'),
      siteOwners: await stockFile('section-shard-site-owners.json'),
    },
    readRepository: async repository => {
      const { stdout } = await execute('gh', [
        'api', '--hostname', 'github.com', '--method', 'GET', 'repos/' + repository,
        '--jq', '{id,full_name,default_branch}',
      ], { timeout: 5000, maxBuffer: 4096, encoding: 'utf8',
        env: { PATH: env.PATH, GH_TOKEN: env.GH_TOKEN, GH_PROMPT_DISABLED: '1' } });
      return JSON.parse(stdout);
    },
  });
  const directory = path.join(env.RUNNER_TEMP, 'job-canon-vacancy-plan');
  await mkdir(directory, { mode: 0o700, recursive: true });
  await writeFile(path.join(directory, 'scope.json'), result.scopeBytes, { mode: 0o600, flag: 'wx' });
  await writeFile(path.join(directory, 'admission.json'), result.admissionBytes, { mode: 0o600, flag: 'wx' });
  await appendFile(env.GITHUB_OUTPUT, `vacancy_plan_sha256=${result.planSha256}\n`);
}

if (isInvokedDirectly(import.meta.url)) {
  main(process.env).catch(() => {
    console.error('Native exact vacancy plan held.');
    process.exitCode = 1;
  });
}
