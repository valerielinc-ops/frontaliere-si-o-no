import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { admitNativeVacancyInputs } from '../lib/job-canon-vacancy-native-inputs.mjs';
import { parseJsonNoDuplicates } from '../lib/json-no-duplicates.mjs';

const execute = promisify(execFile);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sha = /^[a-f0-9]{64}$/;
const decimal = /^[1-9][0-9]*$/;
const repository = 'valerielinc-ops/frontaliere-si-o-no';
const repositoryId = 1155425496;
const decode = (bytes, name) => parseJsonNoDuplicates(new TextDecoder('utf-8', { fatal: true }).decode(bytes), name);

function requireThat(value, problem) {
  if (!value) throw new Error(problem);
}

function exactJob(jobs, name, publisher) {
  const matches = jobs.filter(job => job.name === name && job.status === 'completed' && job.conclusion === 'success'
    && job.head_sha === publisher.publisherSha && job.run_id === Number(publisher.publisherRunId)
    && job.run_attempt === Number(publisher.publisherRunAttempt));
  requireThat(matches.length === 1, 'Native exact vacancy artifact did not have a unique successful job');
  return matches[0];
}

function stepUploadTime(job, artifact, name) {
  const steps = job.steps.filter(step => (step.name === name || step.name === 'Retry ' + name) && step.status === 'completed' && step.conclusion === 'success');
  const at = Date.parse(artifact.created_at);
  requireThat(steps.length === 1 && Date.parse(job.started_at) <= Date.parse(steps[0].started_at)
    && Date.parse(steps[0].started_at) <= at && at <= Date.parse(steps[0].completed_at)
    && Date.parse(steps[0].completed_at) <= Date.parse(job.completed_at),
  'Native exact vacancy upload not observed in its expected step');
}

async function main(env) {
  requireThat(env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY_ID === String(repositoryId)
    && env.GITHUB_WORKFLOW_REF === `${repository}/.github/workflows/deploy-publish.yml@refs/heads/main`
    && env.GITHUB_JOB === 'publish' && env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GH_TOKEN
    && sha.test(env.VACANCY_PLAN_SHA256 ?? '') && /^[0-9]{13}$/.test(env.VACANCY_BUILD_ID ?? '')
    && [env.GITHUB_RUN_ID, env.GITHUB_RUN_ATTEMPT, env.VACANCY_SOURCE_RUN_ID, env.VACANCY_SOURCE_RUN_ATTEMPT]
      .every(value => typeof value === 'string' && decimal.test(value))
    && /^[a-f0-9]{40}$/.test(env.GITHUB_WORKFLOW_SHA ?? '') && /^[a-f0-9]{40}$/.test(env.VACANCY_SOURCE_SHA ?? ''),
  'Unverified native vacancy late reader invocation');
  const publisher = {
    sourceRunId: env.VACANCY_SOURCE_RUN_ID, sourceRunAttempt: env.VACANCY_SOURCE_RUN_ATTEMPT,
    sourceCommit: env.VACANCY_SOURCE_SHA, generation: env.VACANCY_BUILD_ID,
    publisherRunId: env.GITHUB_RUN_ID, publisherRunAttempt: env.GITHUB_RUN_ATTEMPT, publisherSha: env.GITHUB_WORKFLOW_SHA,
  };
  const suffix = `-${publisher.publisherRunId}-${publisher.publisherRunAttempt}`;
  const cliEnv = { PATH: env.PATH, GH_TOKEN: env.GH_TOKEN, GH_PROMPT_DISABLED: '1' };
  const deadline = Date.now() + 90000;
  const run = async (command, args, options = {}) => {
    const timeout = Math.min(10000, deadline - Date.now());
    requireThat(timeout > 0, 'Timed out reading native vacancy inputs');
    return (await execute(command, args, {
      timeout, killSignal: 'SIGKILL', maxBuffer: 262144, encoding: 'buffer', ...options,
    })).stdout;
  };
  const provider = (endpoint, args = [], options = {}) => run('gh', [
    'api', '--hostname', 'github.com', '--method', 'GET', 'repos/' + repository + '/' + endpoint, ...args,
  ], { env: cliEnv, ...options });
  const runRoot = 'actions/runs/' + publisher.publisherRunId;
  const [rawArtifacts, rawJobs] = await Promise.all([
    provider(runRoot + '/artifacts?per_page=100', ['--paginate', '--slurp'], { maxBuffer: 4194304 }),
    provider(runRoot + '/attempts/' + publisher.publisherRunAttempt + '/jobs?per_page=100',
      ['--paginate', '--slurp'], { maxBuffer: 4194304 }),
  ]);
  const artifacts = decode(rawArtifacts, 'native scoped artifact listing').flatMap(page => page.artifacts);
  const jobs = decode(rawJobs, 'native publisher attempt jobs').flatMap(page => page.jobs);

  const findArtifact = (name, compact = true) => {
    const candidates = artifacts.filter(artifact => artifact.name === name && artifact.expired === false);
    requireThat(candidates.length === 1, 'Expected unique exact-attempt vacancy artifact');
    const artifact = candidates[0];
    requireThat(Number.isSafeInteger(artifact.id) && artifact.id > 0 && Number.isSafeInteger(artifact.size_in_bytes)
      && artifact.size_in_bytes > 0 && (!compact || artifact.size_in_bytes <= 262144) && /^sha256:[a-f0-9]{64}$/.test(artifact.digest)
      && artifact.workflow_run?.id === Number(publisher.publisherRunId)
      && artifact.workflow_run.repository_id === repositoryId && artifact.workflow_run.head_sha === publisher.publisherSha,
    'Native vacancy artifact identity or metadata size differs');
    return artifact;
  };
  const scratch = await mkdtemp(path.join(env.RUNNER_TEMP, 'vacancy-native-inputs-'));
  try {
    const inspectZip = async artifact => {
      const raw = await provider(`actions/artifacts/${artifact.id}/zip`);
      requireThat(raw.length === artifact.size_in_bytes && 'sha256:' + digest(raw) === artifact.digest,
        'Exact native vacancy ZIP differs from provider digest');
      const zip = path.join(scratch, artifact.id + '.zip');
      await writeFile(zip, raw, { mode: 0o600, flag: 'wx' });
      const nativeEnv = { PATH: env.PATH, LC_ALL: 'C' };
      const entries = (await run('unzip', ['-Z1', zip], { env: nativeEnv })).toString('utf8').trim().split('\n');
      const members = entries.filter(member => !member.endsWith('/'));
      requireThat(entries.length === new Set(entries).size
        && entries.filter(member => member.endsWith('/')).every(directory =>
          /^[a-z-]+-(?:it|de|en|fr)\/$/.test(directory) && members.some(member => member.startsWith(directory)))
        && members.every(member => /^(?:[a-z-]+-(?:it|de|en|fr)\/)?[a-z-]+\.json$/.test(member)),
      'Unexpected vacancy ZIP metadata member');
      return { members, member: name => run('unzip', ['-p', zip, name], { env: nativeEnv }) };
    };
    const planZip = await inspectZip(findArtifact('job-canon-vacancy-plan' + suffix));
    requireThat(JSON.stringify([...planZip.members].sort()) === JSON.stringify(['admission.json', 'scope.json']),
      'Wrong exact vacancy plan roster');
    const [planBytes, scopeBytes] = await Promise.all([planZip.member('admission.json'), planZip.member('scope.json')]);
    requireThat(digest(planBytes) === env.VACANCY_PLAN_SHA256, 'Native source plan digest differs');
    const seenEvidence = [];
    const receiptNames = artifacts.filter(artifact => typeof artifact.name === 'string'
      && artifact.name.startsWith('job-canon-vacancy-upload-') && artifact.name.endsWith(suffix) && artifact.expired === false);
    requireThat(receiptNames.length > 0 && receiptNames.length <= 9, 'Exact native vacancy evidence incomplete');
    for (const row of receiptNames) {
      const label = row.name.slice('job-canon-vacancy-upload-'.length, -suffix.length);
      requireThat(/^(?:it-(?:zurigo|svizzera|small-[1-4])|en|de|fr)$/.test(label), 'Unapproved vacancy witness group');
      const name = label.startsWith('it-') ? `Push IT section group (${label.slice(3)})` : `Publish non-IT shard tail (${label})`;
      const job = exactJob(jobs, name, publisher);
      const uploadRecord = findArtifact(row.name);
      stepUploadTime(job, uploadRecord, 'Upload exact vacancy native upload identity');
      const uploadZip = await inspectZip(uploadRecord);
      requireThat(uploadZip.members.length === 1 && uploadZip.members[0] === 'upload.json', 'Unexpected upload receipt roster');
      const receipt = decode(await uploadZip.member('upload.json'), 'native vacancy upload output');
      const artifact = findArtifact('job-canon-vacancy-witness-' + label + suffix);
      requireThat(receipt?.kind === 'job-canon-vacancy-native-upload-output-v1' && receipt.label === label
        && receipt.id === String(artifact.id) && artifact.digest === 'sha256:' + receipt.sha256
        && ['publisherRunId', 'publisherRunAttempt', 'publisherSha'].every(key => receipt[key] === publisher[key]),
      'Native vacancy witness disagrees with exact upload output');
      stepUploadTime(job, artifact, 'Upload compact exact vacancy pack and accepted Git evidence');
      const witnessZip = await inspectZip(artifact);
      const sections = new Set(witnessZip.members.map(member => member.split('/')[0]));
      requireThat(witnessZip.members.length === 2 * sections.size, 'Incomplete section proof archive');
      for (const sectionLocale of sections) {
        requireThat(witnessZip.members.includes(sectionLocale + '/custody.json')
          && witnessZip.members.includes(sectionLocale + '/pack-witness.json'), 'Missing explicit custody or pack member');
        const [custodyRaw, witnessRaw] = await Promise.all([
          witnessZip.member(sectionLocale + '/custody.json'), witnessZip.member(sectionLocale + '/pack-witness.json'),
        ]);
        seenEvidence.push({ sectionLocale, custodyRaw, witnessRaw, transportArtifactId: receipt.id, transportSha256: receipt.sha256 });
      }
    }
    const inputs = admitNativeVacancyInputs({ planSha256: env.VACANCY_PLAN_SHA256, planBytes, scopeBytes, publisher, evidence: seenEvidence });
    const plan = decode(planBytes, 'same-attempt native vacancy plan');
    const sectionsByLocale = new Map();
    for (const entry of plan.sections) {
      const subset = sectionsByLocale.get(entry.locale) ?? [];
      subset.push(entry);
      sectionsByLocale.set(entry.locale, subset);
    }
    const finalEvidence = [];
    for (const [locale, sections] of sectionsByLocale) {
      const jobName = locale === 'it' ? 'Finalize IT section manifests and Pages artifact' : `Publish non-IT shard tail (${locale})`;
      const job = exactJob(jobs, jobName, publisher);
      const compact = findArtifact('job-canon-vacancy-final-' + locale + suffix);
      stepUploadTime(job, compact, 'Upload selected final native vacancy metadata');
      const zip = await inspectZip(compact);
      requireThat(zip.members.length === 1 && zip.members[0] === 'projection.json', 'Wrong exact final projection roster');
      const raw = await zip.member('projection.json');
      const { projection, nativeManifest } = decode(raw, 'exact final native vacancy projection');
      const manifestName = 'section-page-manifest-' + locale + '-' + publisher.publisherRunId;
      requireThat(projection?.kind === 'job-canon-vacancy-final-native-projection-v1' && projection.locale === locale
        && Object.keys(publisher).every(field => projection[field] === publisher[field])
        && projection.planSha256 === env.VACANCY_PLAN_SHA256 && projection.scopeSha256 === plan.scopeSha256
        && projection.finalManifestName === manifestName && sha.test(projection.finalManifestSha256)
        && Array.isArray(projection.entries) && projection.entries.length === sections.length,
      'Unadmitted final native vacancy projection');
      const parentManifest = findArtifact(manifestName, false);
      const manifestUpload = locale === 'it' ? 'Upload IT section content manifest' : 'Upload non-IT section content manifest';
      stepUploadTime(job, parentManifest, manifestUpload);
      requireThat(nativeManifest?.id === String(parentManifest.id) && parentManifest.digest === 'sha256:' + nativeManifest.digest,
        'Final locale manifest conflicts with native upload output');
      const selected = new Map(sections.map(section => [section.section, section]));
      for (const row of projection.entries) {
        requireThat(selected.get(row.section)?.prefix === row.prefix
          && Number.isSafeInteger(row.artifactBatch) && row.artifactBatch > 0 && row.artifactBatch <= 6
          && sha.test(row.finalSectionSha256),
        'Unselected final native vacancy section or batch');
        selected.delete(row.section);
        const original = seenEvidence.find(item => item.sectionLocale === row.section + '-' + locale);
        const witness = decode(original.witnessRaw, 'same-attempt packed exact vacancy witness');
        const custody = decode(original.custodyRaw, 'same-attempt Git custody');
        const key = page => JSON.stringify([page.target, page.member, page.bodySha256]);
        requireThat(witness.parentManifestSha256 === row.originalManifestSha256 && witness.parentTarSha256 === row.tarSha256
          && row.sourcePathLayout === custody.receipt.layout && Array.isArray(row.pages)
          && JSON.stringify(row.pages.map(key).sort()) === JSON.stringify(witness.evidence.map(key).sort()),
        'Final native vacancy section disagrees with selected Git/TAR evidence');
        const baseBatchName = `shard-batch-${row.artifactBatch}-dist-${locale}-${publisher.publisherRunId}`;
        const batchName = row.batchArtifactName;
        requireThat(batchName === baseBatchName || (typeof batchName === 'string'
          && batchName.startsWith(baseBatchName + '-retry-')
          && decimal.test(batchName.slice((baseBatchName + '-retry-').length))), 'Wrong final native vacancy batch name');
        const batch = findArtifact(batchName, false);
        const batchUpload = `Upload shard batch ${row.artifactBatch} dist for post-deploy validation`;
        stepUploadTime(job, batch, batchUpload);
        requireThat(row.batchArtifactId === String(batch.id) && batch.digest === 'sha256:' + row.batchArtifactSha256,
          'Final native batch conflicts with native upload output');
      }
      finalEvidence.push({ locale, transportArtifactId: String(compact.id), transportSha256: compact.digest.slice('sha256:'.length),
        projectionSha256: digest(raw), projectionBase64: raw.toString('base64') });
    }
    const output = path.join(env.RUNNER_TEMP, 'job-canon-vacancy-native-inputs');
    await mkdir(output, { mode: 0o700, recursive: true });
    await Promise.all([
      writeFile(path.join(output, 'inputs.json'), JSON.stringify({ ...inputs, kind: 'job-canon-vacancy-native-inputs-v2', finalEvidence }) + '\n', { mode: 0o600, flag: 'wx' }),
      writeFile(path.join(output, 'scope.json'), scopeBytes, { mode: 0o600, flag: 'wx' }),
    ]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

main(process.env).catch(() => {
  console.error('Complete exact native vacancy inputs unavailable.');
  process.exitCode = 1;
});
