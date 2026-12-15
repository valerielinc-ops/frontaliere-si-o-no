import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

async function main(env) {
  const { VACANCY_WITNESS_LABEL: label, VACANCY_WITNESS_OUTPUT: raw } = env;
  const { 'artifact-id': id, 'artifact-digest': digest } = JSON.parse(raw || '{}');
  if (!id) return;
  if (!/^[1-9][0-9]*$/.test(id) || !/^(?:sha256:)?[a-f0-9]{64}$/.test(digest ?? '')
    || !/^(?:it-(?:zurigo|svizzera|small-[1-4])|en|de|fr)$/.test(label ?? '')
    || !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID ?? '') || !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ATTEMPT ?? '')
    || !/^[a-f0-9]{40}$/.test(env.GITHUB_WORKFLOW_SHA ?? '') || !env.RUNNER_TEMP) {
    throw new Error('Invalid native vacancy upload output');
  }
  const output = path.join(env.RUNNER_TEMP, 'job-canon-vacancy-upload');
  await mkdir(output, { recursive: true, mode: 0o700 });
  await writeFile(path.join(output, 'upload.json'), JSON.stringify({
    kind: 'job-canon-vacancy-native-upload-output-v1',
    label, id, sha256: digest.replace(/^sha256:/, ''),
    publisherRunId: env.GITHUB_RUN_ID, publisherRunAttempt: env.GITHUB_RUN_ATTEMPT, publisherSha: env.GITHUB_WORKFLOW_SHA,
  }) + '\n', { mode: 0o600, flag: 'wx' });
}

main(process.env).catch(() => {
  console.error('Exact vacancy upload receipt held.');
  process.exitCode = 1;
});
