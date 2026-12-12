import { createHash } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { collectEditorialMarkerAdmission, parseEditorialBuildExclusion } from '../scripts/ci/collect-editorial-marker-admission.mjs';

const source = { id: 111, attempt: 2, sha: 'a'.repeat(40) };
const publisher = { id: 222, attempt: 3, sha: 'b'.repeat(40) };
const locales = ['it', 'en', 'de', 'fr'];
const now = Math.floor(Date.now() / 1000);
const generation = String(now * 1000);
const date = new Date(now * 1000).toISOString();
const time = { started_at: date, completed_at: date };
const step = (name: string) => ({ name, number: 1, status: 'completed', conclusion: 'success', ...time });
const job = (id: number, name: string, run: typeof source, steps: ReturnType<typeof step>[]) => ({
  id, name, run_id: run.id, run_attempt: run.attempt, head_sha: run.sha,
  status: 'completed', conclusion: 'success', steps,
});
const log = (...lines: string[]) => lines.map((line) => `${date} ${line}`).join('\n');
const exclusion = (locale: string, value = 'true', ...extra: string[]) => log(
  '##[group]Run set -o pipefail', 'npm run build:ci 2>&1 | tee /tmp/build.log', 'env:', `  BUILD_LOCALE: ${locale}`, '  BUILD_STAGED_PHASE: ssg',
  `  ARTICOLISVIZZERA_BUILD_EMIT_SKIP: ${value}`, ...extra, '##[endgroup]',
);
const sourcePlan = {
  allowed: true, mode: 'partial', sourceConclusion: 'success', sourceRunId: String(source.id),
  sourceSha: source.sha, buildId: generation, healthyLocales: [], tailLocales: locales, staleLocales: locales,
  recoveryRequired: false,
};

const resolverLog = (payload = JSON.stringify(sourcePlan), extra: string[] = []) => log(
  '##[group]Run set -euo pipefail', 'node scripts/ci/resolve-locale-publish-plan.mjs ' + '\\', 'env:',
  '  SOURCE_RUN_ID: 111', `  SOURCE_SHA: ${source.sha}`, '  SOURCE_RUN_CONCLUSION: success',
  '##[endgroup]', ...extra, payload,
);


const preflightStepName = 'Register and probe cross-locale fan-out decisions';
const expectedPreflightCommand = [
  "PREFLIGHT_LOCALES=\"$(node -e '",
  "const pending = JSON.parse(process.env.PENDING_NONIT_LOCALES || \"[]\");",
  "const tail = JSON.parse(process.env.TAIL_LOCALES || \"[]\");",
  "const locales = [...new Set([...pending, ...(tail.includes(\"it\") ? [\"it\"] : [])])];",
  "process.stdout.write(locales.join(\",\"));",
  "')\"",
  "if [ -z \"$PREFLIGHT_LOCALES\" ]; then",
  "echo \"::error::preflight has no section-push locales; refusing section pushes\"",
  "exit 1",
  "fi",
  "node scripts/ci/section-tree-layout-preflight.mjs \\",
  "--metrics-dir \"$METRICS_DIR\" \\",
  "--source-run-id \"$SOURCE_RUN_ID\" \\",
  "--source-run-attempt \"$SOURCE_RUN_ATTEMPT\" \\",
  "--source-sha \"$SOURCE_SHA\" \\",
  "--source-has-metrics-contract \"$SOURCE_HAS_METRICS_CONTRACT\" \\",
  "--locales \"$PREFLIGHT_LOCALES\" \\",
  "--threshold \"$FANOUT_AUTO_THRESHOLD_PCT\" \\",
  "--tree-limit \"$SHARD_REMOTE_TREE_LIMIT_BYTES\" \\",
  "--github-output \"$GITHUB_OUTPUT\" | tee -a \"$GITHUB_STEP_SUMMARY\"",
];
const preflightLog = ({ id = String(source.id), attempt = String(source.attempt), sha = source.sha,
  extra = [], command = expectedPreflightCommand }: {
    id?: string; attempt?: string; sha?: string; extra?: string[]; command?: string[];
  } = {}) => log(
  '##[group]Run set -euo pipefail', 'set -euo pipefail', ...command,
  'shell: /usr/bin/bash -e {0}',
  'env:', `  SOURCE_RUN_ID: ${id}`, `  SOURCE_RUN_ATTEMPT: ${attempt}`, `  SOURCE_SHA: ${sha}`,
  ...extra, '##[endgroup]',
);
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function fixture() {
  const makesRun = (run: typeof source, workflow_id: number, path: string) => ({
    id: run.id, run_attempt: run.attempt, head_sha: run.sha, workflow_id, path,
    head_branch: 'main', event: 'workflow_dispatch', status: 'completed', conclusion: 'success',
    repository: { id: 1155425496, owner: { id: 260919838 } }, head_repository: { id: 1155425496 },
  });
  const sourceRun = makesRun(source, 233284293, '.github/workflows/deploy.yml');
  const publisherRun = { ...makesRun(publisher, 300318685, '.github/workflows/deploy-publish.yml'), conclusion: 'failure' };
  const sourceJobs = locales.map((lang, i) => job(10 + i, `build-locale (${lang})`, source,
    [step(`Build (BUILD_LOCALE=${lang})`), step('Write locale publish provenance')]));
  const publisherJobs = [
    job(90, 'Validate canonical source build', publisher, [step('Validate source build identity and inputs')]),
    job(91, 'Resolve per-locale publish plan', publisher, [step('Resolve fail-closed locale plan')]),
    job(92, 'Publish IT CDN assets first', publisher, [
      step('Require IT CDN build id before shard pushes'), step('Write durable IT CDN receipt'),
    ]),
    job(93, 'Preflight sticky section tree layouts', publisher, [{ ...step(preflightStepName), number: 9 }]),
  ];
  const preflightReadback = { ...publisherJobs[3], steps: publisherJobs[3].steps.map((item) => ({ ...item })) };
  const routes: Record<string, unknown> = {
    'runs/111': sourceRun, 'runs/111/attempts/2': { ...sourceRun },
    'runs/222': publisherRun, 'runs/222/attempts/3': { ...publisherRun },
    'runs/111/attempts/2/jobs?per_page=100': { total_count: sourceJobs.length, jobs: sourceJobs },
    'runs/222/attempts/3/jobs?per_page=100': { total_count: publisherJobs.length, jobs: publisherJobs },
    'jobs/93': preflightReadback,
  };
  const artifactLists = locales.map((locale, index) => {
    const name = `locale-publish-provenance-${locale}-111`;
    const list = { total_count: 1, artifacts: [{
      id: 1000 + index, name, expired: false, size_in_bytes: 555, digest: `sha256:${'c'.repeat(64)}`,
      workflow_run: { id: source.id, repository_id: 1155425496, head_repository_id: 1155425496,
        head_branch: 'main', head_sha: source.sha },
    }] };
    routes[`runs/111/artifacts?name=${name}&per_page=10`] = list;
    return list;
  });
  return {
    sourceRun, publisherRun, sourceJobs, publisherJobs, artifactLists, preflightReadback,
    get: vi.fn(async (route: string) => {
      if (!Object.hasOwn(routes, route)) throw new Error('Unexpected GET route');
      return routes[route];
    }),
    getJobLog: vi.fn(async (id: number) => id === 91 ? resolverLog() : id === 93 ? preflightLog() : exclusion(locales[id - 10])),
    readCdn: vi.fn(async () => ({ buildId: generation, observedAt: now })),
  };
}

test('collects exact successful steps and live CDN even for a failed publisher without granting authority', async () => {
  const reader = fixture();
  const report = await collectEditorialMarkerAdmission({ source, publisher }, reader);
  expect(report).toMatchObject({
    status: 'held', releaseAuthorized: false, liveCdnMatches: true,
    githubJobs: { validation: 90, resolver: 91, cdn: 92 },
    scopes: { it: { buildTimeExcluded: true }, en: { buildTimeExcluded: true },
      de: { buildTimeExcluded: true }, fr: { buildTimeExcluded: true } },
    holds: ['immutable-per-locale-exclusion-attestation-unavailable', 'shared-generation-fence-unverified'],
    sourcePlan,
    sourcePlanRawSha256: sha256(JSON.stringify(sourcePlan)),
    publisherSourceAttemptProof: {
      source, publisher, jobId: 93, step: preflightStepName,
      matchedEnvironmentSha256: sha256(`SOURCE_RUN_ID=111\nSOURCE_RUN_ATTEMPT=2\nSOURCE_SHA=${source.sha}\n`),
    },
  });
});

test('holds a stale publication attempt, foreign GitHub owner, or unconfirmed CDN step', async () => {
  const stale = fixture();
  stale.publisherRun.run_attempt += 1;
  await expect(collectEditorialMarkerAdmission({ source, publisher }, stale)).rejects.toThrow(/attempt disagrees/);
  expect(stale.getJobLog).not.toHaveBeenCalled();
  const foreign = fixture();
  foreign.sourceRun.repository.owner.id += 1;
  await expect(collectEditorialMarkerAdmission({ source, publisher }, foreign)).rejects.toThrow(/identity or attempt/);
  const stepFailure = fixture();
  stepFailure.publisherJobs[2].steps[0].conclusion = 'failure';
  await expect(collectEditorialMarkerAdmission({ source, publisher }, stepFailure)).rejects.toThrow(/step did not succeed/);
  const wrongLocaleAttempt = fixture();
  wrongLocaleAttempt.sourceJobs[2].run_attempt -= 1;
  await expect(collectEditorialMarkerAdmission({ source, publisher }, wrongLocaleAttempt)).rejects.toThrow(/exact attempt/);
});

test('holds if the authoritative CDN input disagrees or fails', async () => {
  const wrong = fixture();
  wrong.readCdn.mockResolvedValue({ buildId: '1796795804684', observedAt: now });
  expect(await collectEditorialMarkerAdmission({ source, publisher }, wrong)).toMatchObject({
    status: 'held', liveCdnMatches: false, holds: expect.arrayContaining(['live-cdn-build-unconfirmed']),
  });
  wrong.readCdn.mockResolvedValue({ buildId: generation, observedAt: now - 31 });
  expect(await collectEditorialMarkerAdmission({ source, publisher }, wrong)).toMatchObject({ liveCdnMatches: false });
  wrong.readCdn.mockRejectedValue(new Error('sensitive transport detail'));
  expect(await collectEditorialMarkerAdmission({ source, publisher }, wrong)).toMatchObject({
    status: 'held', liveCdnMatches: false, cdnSnapshot: null,
  });
});

test.each([
  exclusion('it', 'false'),
  exclusion('it').replace('  ARTICOLISVIZZERA_BUILD_EMIT_SKIP: true', '  unrelated: true'),
  exclusion('it', 'true', '  ARTICOLISVIZZERA_BUILD_EMIT_SKIP: true'),
  exclusion('it', 'true', '  articolisvizzera_build_emit_skip: false'),
  exclusion('fr'),
])('holds missing, false, duplicated, mixed-case or wrong-locale SSG evidence', (raw) => {
  expect(() => parseEditorialBuildExclusion(raw, time, 'it')).toThrow(/false or ambiguous/);
});

test('ambiguous and foreign-source artifact inventories hold', async () => {
  const duplicate = fixture();
  duplicate.artifactLists[0].total_count += 1;
  await expect(collectEditorialMarkerAdmission({ source, publisher }, duplicate)).rejects.toThrow(/ambiguous provenance artifact/);
  const foreign = fixture();
  foreign.artifactLists[0].artifacts[0].workflow_run.head_sha = 'd'.repeat(40);
  await expect(collectEditorialMarkerAdmission({ source, publisher }, foreign)).rejects.toThrow(/does not match exact source/);
});

test('trusts the exact SSG command rather than a same-second nearby shell group', () => {
  const neighbor = exclusion('it', 'false').replace('npm run build:ci 2>&1 | tee /tmp/build.log', 'echo unrelated');
  expect(parseEditorialBuildExclusion(`${neighbor}\n${exclusion('it')}`, time, 'it')).toMatchObject({ buildTimeExcluded: true });
  expect(() => parseEditorialBuildExclusion(neighbor, time, 'it')).toThrow(/command log/);
  expect(() => parseEditorialBuildExclusion(`${exclusion('it')}\n${exclusion('it')}`, time, 'it')).toThrow(/ambiguous command log/);
});

test('rejects duplicate plan keys and a plan emitted by an adjacent same-second group', async () => {
  const duplicate = fixture();
  duplicate.getJobLog.mockResolvedValueOnce(resolverLog(
    JSON.stringify(sourcePlan).replace('{"allowed":true', '{"allowed":false,"allowed":true'),
  ));
  await expect(collectEditorialMarkerAdmission({ source, publisher }, duplicate)).rejects.toThrow(/not canonical/);
  const adjacent = fixture();
  adjacent.getJobLog.mockResolvedValueOnce(resolverLog(JSON.stringify(sourcePlan), [
    '##[group]Run echo unrelated', '##[endgroup]',
  ]));
  await expect(collectEditorialMarkerAdmission({ source, publisher }, adjacent)).rejects.toThrow(/after its command/);
});


test('publisher consumed proof needs direct exact preflight job and numbered step readback', async () => {
  for (const mutate of [
    (reader: ReturnType<typeof fixture>) => { reader.preflightReadback.run_attempt -= 1; },
    (reader: ReturnType<typeof fixture>) => { reader.preflightReadback.head_sha = 'd'.repeat(40); },
    (reader: ReturnType<typeof fixture>) => { reader.preflightReadback.id += 1; },
    (reader: ReturnType<typeof fixture>) => { reader.preflightReadback.steps[0].number += 1; },
    (reader: ReturnType<typeof fixture>) => { reader.preflightReadback.steps[0].conclusion = 'failure'; },
  ]) {
    const reader = fixture();
    mutate(reader);
    await expect(collectEditorialMarkerAdmission({ source, publisher }, reader)).rejects.toThrow(/exact attempt|readback disagrees|step did not succeed/);
    expect(reader.getJobLog).not.toHaveBeenCalledWith(93);
  }
});

test('publisher consumed proof rejects wrong or ambiguous source tuples and unrelated command groups', async () => {
  for (const bad of [
    preflightLog({ id: '112' }), preflightLog({ attempt: '1' }), preflightLog({ attempt: '02' }),
    preflightLog({ sha: 'e'.repeat(40) }),
    preflightLog({ extra: ['  source_run_attempt: 2'] }),
    preflightLog({ command: expectedPreflightCommand.map((line) => line.replace('"$SOURCE_RUN_ATTEMPT"', '"1"')) }),
    preflightLog({ command: ['export SOURCE_RUN_ATTEMPT=1', ...expectedPreflightCommand] }),
    preflightLog({ command: [...expectedPreflightCommand, 'SOURCE_SHA=unrelated'] }),
    preflightLog({ command: expectedPreflightCommand.flatMap((line) => line.startsWith('--source-run-attempt ')
      ? [line, '--source-run-attempt "$SOURCE_RUN_ATTEMPT" \\'] : [line]) }),
    preflightLog({ command: expectedPreflightCommand.map((line) => line.replace(' | tee -a "$GITHUB_STEP_SUMMARY"', '')) }),
    preflightLog().replace('node scripts/ci/section-tree-layout-preflight.mjs', 'echo unrelated'),
    preflightLog()+'\n'+preflightLog(),
  ]) {
    const reader = fixture();
    reader.getJobLog.mockResolvedValueOnce(resolverLog()).mockResolvedValueOnce(bad);
    await expect(collectEditorialMarkerAdmission({ source, publisher }, reader)).rejects.toThrow(
      /publisher source-attempt preflight|preflight command does not consume/,
    );
    expect(reader.readCdn).not.toHaveBeenCalled();
  }
});
