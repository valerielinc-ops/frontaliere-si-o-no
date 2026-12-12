import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { verifyNativePackWitness } from '../lib/job-canon-vacancy-pack-witness.mjs';
import { parseJsonNoDuplicates } from '../lib/json-no-duplicates.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');

async function main([section, locale, localTar, manifest], env) {
  if (typeof section !== 'string' || !/^[a-z-]+$/.test(section)
    || !['it', 'de', 'en', 'fr'].includes(locale) || !localTar || !manifest || !env.RUNNER_TEMP) {
    throw new Error('Invalid exact vacancy pack invocation');
  }
  const sectionLocale = section + '-' + locale;
  let custodyRaw;
  try {
    custodyRaw = await readFile(path.join(env.RUNNER_TEMP, 'job-canon-vacancy-shard-custody', sectionLocale + '.json'));
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  const custody = parseJsonNoDuplicates(custodyRaw.toString('utf8'), 'native vacancy Git custody');
  const manifestRaw = await readFile(manifest);
  const witness = await verifyNativePackWitness({
    localTar, manifestRaw, custody,
    admitted: {
      sourceRunId: custody.receipt.sourceRunId, sourceRunAttempt: custody.receipt.sourceRunAttempt,
      sourceCommit: custody.receipt.sourceCommit, publisherRunId: env.GITHUB_RUN_ID,
      publisherRunAttempt: env.GITHUB_RUN_ATTEMPT, publisherSha: env.GITHUB_WORKFLOW_SHA,
      generation: env.DEPLOY_BUILD_ID, scopeSha256: custody.receipt.scopeSha256, section, locale,
      custodySha256: custody.sha256, manifestSha256: hash(manifestRaw),
    },
    deadline: Date.now() + 120000,
  });
  const output = path.join(env.RUNNER_TEMP, 'job-canon-vacancy-pack', sectionLocale);
  await mkdir(output, { mode: 0o700, recursive: true });
  await writeFile(path.join(output, 'custody.json'), custodyRaw, { mode: 0o600, flag: 'wx' });
  await writeFile(path.join(output, 'pack-witness.json'), JSON.stringify(witness) + '\n', { mode: 0o600, flag: 'wx' });
}

main(process.argv.slice(2), process.env).catch(() => {
  console.error('Exact vacancy pack evidence held.');
  process.exitCode = 1;
});
