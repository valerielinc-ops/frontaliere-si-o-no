import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  GROUP_IDS,
  MAX_CYCLE_MANIFEST_BYTES,
  MAX_GROUP_MANIFEST_BYTES,
  createGroupTerminalManifest,
  digestDocument,
  validateCrawlerGenerationRoster,
} from '../scripts/lib/crawler-generation-contract.mjs';
import {
  CRAWLER_GENERATION_PORTABLE_TOKEN_EXPR as PORTABLE_GENERATION_TOKEN_EXPR,
  CRAWLER_GENERATION_TOKEN_EXPR as GENERATION_TOKEN_EXPR,
  assertCrawlerLogicParity,
  crawlerGroupBatchCommitRun,
  crawlerGenerationLedgerPersistenceRun,
  checkGeneratedArtifacts,
  generate,
  generateCrossRepoExecutionArtifacts,
  SOURCE_RELAY_ADMISSION_STEP_ID,
  SOURCE_RELAY_CRAWLER_SLUGS,
  WORKDAY_RELAY_CRAWLER_SLUGS,
} from '../scripts/generate-crawler-group-workflows.mjs';

const ROOT = process.cwd();
const WORKFLOWS = path.join(ROOT, '.github/workflows');
const PORTABLE = path.join(ROOT, '.github/corpus-workflows');
const ASSIGNMENTS = path.join(ROOT, 'data/crawler-group-assignments.json');
const ROSTER = path.join(ROOT, 'scripts/ci/crawler-generation-roster.json');
const hash = `sha256:${'0'.repeat(64)}`;

function jobFrom(text: string) {
  return Object.values(YAML.parse(text).jobs)[0] as any;
}
function stepByName(steps: any[], name: string) {
  const matches = steps.filter((step) => step?.name === name);
  expect(matches, `${name}: expected exactly one step`).toHaveLength(1);
  return matches[0];
}

function runLedgerPersistenceWithStubs(validationExit: number) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-ledger-persistence-'));
  const validatorPath = path.join(tmp, 'validate-workflow-data-stub.sh');
  const commitPath = path.join(tmp, 'git-commit-data-stub.sh');
  const summaryPath = path.join(tmp, 'summary.md');
  const commitTracePath = path.join(tmp, 'commit-trace');
  fs.writeFileSync(validatorPath, `#!/usr/bin/env bash\nexit ${validationExit}\n`, { mode: 0o755 });
  fs.writeFileSync(commitPath, '#!/usr/bin/env bash\nprintf committed > "$COMMIT_TRACE"\n', { mode: 0o755 });

  const validateCommand = 'node scripts/ci/validate-workflow-data.mjs --kind crawler-generation-ledger --file data/crawler-generation-ledger.jsonl';
  const commitCommand = 'bash scripts/lib/git-commit-data.sh --extra-only "Record crawler generation ledger" data/crawler-generation-ledger.jsonl';
  const run = crawlerGenerationLedgerPersistenceRun()
    .replace(validateCommand, `bash "${validatorPath}"`)
    .replace(commitCommand, `bash "${commitPath}"`);
  const result = spawnSync('bash', ['-c', run], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      COMMIT_TRACE: commitTracePath,
      GITHUB_STEP_SUMMARY: summaryPath,
    },
  });
  return { tmp, result, summaryPath, commitTracePath };
}

function benchmarkReceipt(crawlerId: string, primarySlice: string) {
  const blobOid = 'c'.repeat(40);
  const payload = {
    schemaVersion: 1,
    crawlerId,
    outcome: 'pushed',
    commit: 'a'.repeat(40),
    remoteBaseCommit: 'b'.repeat(40),
    files: [
      primarySlice,
      `data/jobs-crawler-adapters/adapters/${crawlerId}.json`,
      `data/jobs/expired/by-crawler/${crawlerId}.json`,
      `data/jobs-crawler-summaries/by-crawler/${crawlerId}.json`,
    ].sort().map((filePath) => ({
      path: filePath,
      state: 'present',
      blobOid,
      sha256: /^data\/jobs\/(?:expired\/)?by-crawler\//.test(filePath) ? hash : null,
    })),
  };
  return { ...payload, digest: digestDocument(payload) };
}

describe('crawler generation barrier wiring from the crawler SSOT', () => {
  it('stops ledger persistence before commit when generated validation fails', () => {
    const { tmp, result, summaryPath, commitTracePath } = runLedgerPersistenceWithStubs(1);
    try {
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain('::error::crawler generation ledger');
      expect(fs.readFileSync(summaryPath, 'utf8')).toContain('crawler generation ledger');
      expect(fs.existsSync(commitTracePath)).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('commits the ledger when generated validation succeeds', () => {
    const { tmp, result, commitTracePath } = runLedgerPersistenceWithStubs(0);
    try {
      expect(result.status).toBe(0);
      expect(fs.readFileSync(commitTracePath, 'utf8')).toBe('committed');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('validates the complete receipt roster before replacing any generated workflow', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-render-all-'));
    try {
      const manifestPath = path.join(tmp, 'manifest.json');
      const assignmentsPath = path.join(tmp, 'assignments.json');
      const outDir = path.join(tmp, 'workflows');
      fs.mkdirSync(outDir);
      const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/crawler-manifest.json'), 'utf8'));
      const target = manifest.manifest[0];
      for (const step of [target.runStep, ...target.postSteps]) {
        if (step.env) delete step.env.JOBS_HOUSEKEEPING_SCOPE;
      }
      fs.writeFileSync(manifestPath, JSON.stringify(manifest));
      fs.copyFileSync(ASSIGNMENTS, assignmentsPath);
      const sentinel = path.join(outDir, 'crawler-group-01.yml');
      fs.writeFileSync(sentinel, 'must remain byte-identical\n');

      expect(() => generate({
        manifestPath,
        baselinePath: path.join(ROOT, 'data/crawler-workflow-duration-baseline.json'),
        assignmentsPath,
        outDir,
        crawlerGenerationRosterPath: path.join(tmp, 'roster.json'),
        write: true,
      })).toThrow(/missing crawler generation identity/);
      expect(fs.readFileSync(sentinel, 'utf8')).toBe('must remain byte-identical\n');
      expect(fs.existsSync(path.join(tmp, 'roster.json'))).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('renders all 25 groups before atomically replacing any destination', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-late-render-'));
    try {
      const outDir = path.join(tmp, 'workflows');
      const assignmentsPath = path.join(tmp, 'assignments.json');
      fs.mkdirSync(outDir);
      fs.copyFileSync(ASSIGNMENTS, assignmentsPath);
      const assignmentsBefore = fs.readFileSync(assignmentsPath);
      const first = path.join(outDir, 'crawler-group-01.yml');
      fs.writeFileSync(first, 'must remain byte-identical\n');
      let rendered = 0;
      expect(() => generate({
        outDir,
        assignmentsPath,
        crawlerGenerationRosterPath: path.join(tmp, 'roster.json'),
        profileRenderer: (filePath: string) => {
          rendered += 1;
          if (rendered === GROUP_IDS.length) throw new Error('late profile render failure');
          return { text: fs.readFileSync(filePath, 'utf8') };
        },
        write: true,
      })).toThrow(/late profile render failure/);
      expect(rendered).toBe(GROUP_IDS.length);
      expect(fs.readFileSync(first, 'utf8')).toBe('must remain byte-identical\n');
      expect(fs.readFileSync(assignmentsPath)).toEqual(assignmentsBefore);
      expect(fs.existsSync(path.join(tmp, 'roster.json'))).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('--check renders all artifacts without partial writes when a late render fails', () => {
    const protectedPaths = [
      ASSIGNMENTS,
      ROSTER,
      path.join(WORKFLOWS, 'crawler-group-01.yml'),
      path.join(WORKFLOWS, 'crawler-group-23-logic.yml'),
      path.join(WORKFLOWS, 'orchestrate-crawlers.yml'),
      path.join(PORTABLE, 'crawler-group-01.yml'),
      path.join(PORTABLE, 'translate-pending.yml'),
      path.join(PORTABLE, 'contract.json'),
    ];
    const before = new Map(protectedPaths.map((filePath) => [filePath, fs.readFileSync(filePath)]));
    let rendered = 0;
    expect(() => checkGeneratedArtifacts({
      profileRenderer: (filePath: string) => {
        rendered += 1;
        if (rendered === GROUP_IDS.length) throw new Error('injected --check render failure');
        return { text: fs.readFileSync(filePath, 'utf8') };
      },
    })).toThrow(/injected --check render failure/);
    expect(rendered).toBe(GROUP_IDS.length);
    for (const [filePath, bytes] of before) expect(fs.readFileSync(filePath)).toEqual(bytes);
  });

  it('--check rejects bootstrap before it can write assignments', () => {
    const before = fs.readFileSync(ASSIGNMENTS);
    const result = spawnSync(process.execPath, [
      path.join(ROOT, 'scripts/generate-crawler-group-workflows.mjs'),
      '--check',
      '--bootstrap-from-workflows',
    ], { cwd: ROOT, encoding: 'utf8' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--check cannot be combined/);
    expect(fs.readFileSync(ASSIGNMENTS)).toEqual(before);
  });

  it('derives every registered identity and emits inherited receipt env plus terminal shadow steps for all 25 groups', () => {
    const results: any = generate({ outDir: WORKFLOWS, assignmentsPath: ASSIGNMENTS, write: false });
    const committedRoster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
    const assignedCrawlerIds = Object.values(committedRoster.groups).flat() as string[];
    expect(results.generationRoster).toEqual(committedRoster);
    expect(results.generationRoster.crawlerCount).toBe(assignedCrawlerIds.length);
    expect(new Set(assignedCrawlerIds).size).toBe(assignedCrawlerIds.length);
    expect(Object.keys(results.generationRoster.primarySlices).sort()).toEqual(
      [...assignedCrawlerIds].sort(),
    );
    expect(validateCrawlerGenerationRoster(results.generationRoster)).toEqual({ valid: true, errors: [] });

    for (const group of GROUP_IDS) {
      const index = Number(group) - 1;
      const generated = results[index].content;
      const logic = fs.readFileSync(path.join(WORKFLOWS, `crawler-group-${group}-logic.yml`), 'utf8');
      expect(() => assertCrawlerLogicParity(generated, logic, `crawler-group-${group}-logic.yml`)).not.toThrow();
      expect(YAML.parse(logic).name).toBe(`Crawler Group ${group} logic (reusable workflow)`);

      const job = jobFrom(logic);
      expect(YAML.parse(logic).on.workflow_call.inputs.generation_token)
        .toMatchObject({ required: false, default: '', type: 'string' });
      expect(job.env.CRAWLER_GENERATION_TOKEN).toBe(GENERATION_TOKEN_EXPR);
      expect(job.env.CRAWLER_GENERATION_RECEIPT_DIR)
        .toBe('crawler-generation/receipts');
      const launchers = job.steps.filter((step: any) => step.id?.startsWith('crawler-launch-'));
      const resultsByCrawler = job.steps.filter((step: any) => step.id?.startsWith('crawler-')
        && !step.id.startsWith('crawler-launch-')
        && !step.id.startsWith('crawler-generation-'));
      expect(launchers).toHaveLength(results.generationRoster.groups[group].length);
      expect(resultsByCrawler).toHaveLength(launchers.length);
      expect(launchers.every((step: any) =>
        !Object.prototype.hasOwnProperty.call(step.env ?? {}, 'CRAWLER_GENERATION_RECEIPT_DIR'))).toBe(true);
      expect(launchers.every((step: any) =>
        !Object.prototype.hasOwnProperty.call(step.env ?? {}, 'CRAWLER_GENERATION_TOKEN'))).toBe(true);
      expect(resultsByCrawler.every((step: any) => step.if === 'always()')).toBe(true);
      expect(SOURCE_RELAY_CRAWLER_SLUGS.filter((slug) => WORKDAY_RELAY_CRAWLER_SLUGS.includes(slug))).toEqual([]);
      const admissionStep = job.steps.find((step: any) => step.id === SOURCE_RELAY_ADMISSION_STEP_ID);
      const launchSlugs = launchers.map((step: any) => step.id.replace(/^crawler-launch-/u, ''));
      const hasRelayMember = launchSlugs.some((slug: string) => SOURCE_RELAY_CRAWLER_SLUGS.includes(slug)
        || WORKDAY_RELAY_CRAWLER_SLUGS.includes(slug));
      const hasRequiredRelay = launchSlugs.some((slug: string) => SOURCE_RELAY_CRAWLER_SLUGS.includes(slug));
      if (hasRelayMember) expect(admissionStep).toBeDefined();
      else expect(admissionStep).toBeUndefined();
      if (hasRequiredRelay) expect(admissionStep).not.toHaveProperty('continue-on-error');
      else if (hasRelayMember) expect(admissionStep['continue-on-error']).toBe(true);
      for (const step of launchers) {
        const slug = step.id.replace(/^crawler-launch-/u, '');
        const requiresRelayAdmission = SOURCE_RELAY_CRAWLER_SLUGS.includes(slug);
        const hasOptionalWorkdayRelay = WORKDAY_RELAY_CRAWLER_SLUGS.includes(slug);
        const setupOnly = "always() && steps.crawler_group_setup.outcome == 'success'";
        expect(step.if, `${slug} launch condition`).toBe(requiresRelayAdmission
          ? "always() && steps.crawler_group_setup.outcome == 'success' && steps.source_relay_admission.outcome == 'success'"
          : setupOnly);
        if (hasOptionalWorkdayRelay) {
          expect(step.if, `${slug} direct Workday launch survives optional relay admission failure`).toBe(setupOnly);
        }
        expect(step['continue-on-error'], `${slug} launch must retain aggregate handling`).toBe(true);
      }
      expect(resultsByCrawler.every((step: any) => step['continue-on-error'] === true)).toBe(true);
      expect(stepByName(job.steps, 'Aggregate crawler outcomes')).toMatchObject({
        if: 'always()',
        'continue-on-error': true,
      });
      expect(stepByName(job.steps, 'Fail crawler group after all member outcomes')).toMatchObject({
        if: 'always()',
        env: {
          CRAWLER_AGGREGATE_OUTCOME: "\${{ steps.crawler_aggregate.outcome }}",
        },
      });
      expect(stepByName(job.steps, 'Commit crawler group data atomically')).toEqual({
        name: 'Commit crawler group data atomically',
        if: "always() && steps.crawler_group_setup.outcome == 'success' && steps.crawler_aggregate.outcome == 'success' && (steps.crawler_aggregate.outputs.wait_outcome == 'success' || steps.crawler_aggregate.outputs.wait_outcome == 'failure')",
        run: crawlerGroupBatchCommitRun(Number(group)),
      });
      expect(crawlerGroupBatchCommitRun(Number(group))).toContain(
        'bash scripts/lib/git-commit-data.sh --group-receipt-repair',
      );
      expect(crawlerGroupBatchCommitRun(Number(group))).toContain(
        '&& bash scripts/lib/git-commit-data.sh --group-receipt-repair',
      );
      const jobWithFutureTail = structuredClone(job);
      jobWithFutureTail.steps.push({ name: 'Future post-finalizer step', run: 'true' });
      const finalizer = stepByName(jobWithFutureTail.steps, 'Finalize crawler generation manifest (shadow)');
      expect(finalizer.id).toBe('crawler-generation-finalizer');
      expect(finalizer.env.CRAWLER_GENERATION_TOKEN).toBe(GENERATION_TOKEN_EXPR);
      expect(finalizer.env.CRAWLER_GENERATION_LEDGER_PATH).toBe('data/crawler-generation-ledger.jsonl');
      expect(finalizer.env.CRAWLER_GENERATION_WAIT_OUTCOME)
        .toBe("${{ steps.crawler_aggregate.outputs.wait_outcome || 'failure' }}");
      expect(JSON.parse(finalizer.env.CRAWLER_GENERATION_EXPECTED_CRAWLERS)).toEqual(
        results.generationRoster.groups[group].map((crawlerId: string) => ({
          crawlerId,
          primarySlice: results.generationRoster.primarySlices[crawlerId],
        })),
      );
      const persist = stepByName(job.steps, 'Persist crawler generation ledger');
      expect(persist.if).toBe("always() && steps.crawler-generation-finalizer.outcome == 'success'");
      expect(persist['continue-on-error']).toBeUndefined();
      expect(persist.run).toBe(crawlerGenerationLedgerPersistenceRun());
      expect(persist.run).toContain('--extra-only');
      expect(persist.run).toContain('data/crawler-generation-ledger.jsonl');
      expect(persist.run).toContain('git_commit_exit=$?');
      expect(persist.run).toContain('ne 42');
      expect(persist.run).toContain('eq 43');
      expect(persist.run).toContain('exit "$git_commit_exit"');
      expect(persist.run.indexOf('validate-workflow-data.mjs')).toBeLessThan(
        persist.run.indexOf('git-commit-data.sh --extra-only'),
      );
      const finalizerFailure = stepByName(job.steps, 'Report crawler generation finalizer failure');
      expect(finalizerFailure.if).toBe(
        "always() && steps.crawler-generation-finalizer.outcome == 'failure'",
      );
      expect(finalizerFailure.run).toContain('ledger persistence skipped');
      expect(stepByName(job.steps, 'Upload crawler generation manifest (shadow)')).toMatchObject({
        uses: 'actions/upload-artifact@v7',
        with: { overwrite: true, 'retention-days': 14 },
      });
      const release = stepByName(job.steps, 'Release cross-entry crawler live-run lease');
      expect(release).toMatchObject({
        if: "always() && env.CRAWLER_GROUP_LIVE_LEASE_OWNED == '1'",
        'continue-on-error': true,
        run: `node scripts/check-crawler-group-live-run.mjs crawler-group-${group}.yml --release`,
      });
      expect(job.steps.indexOf(release)).toBeGreaterThan(
        job.steps.findIndex((step: any) => step.name === 'Upload crawler generation manifest (shadow)'),
      );

      const portableText = fs.readFileSync(path.join(PORTABLE, `crawler-group-${group}.yml`), 'utf8');
      const portable = YAML.parse(portableText);
      expect(PORTABLE_GENERATION_TOKEN_EXPR).toBe(GENERATION_TOKEN_EXPR);
      expect(portable['run-name']).toBe(`crawler-generation-${PORTABLE_GENERATION_TOKEN_EXPR}-group-${group}`);
      // A manual dispatch may leave the token empty and gets the run's own
      // coordinates; a malformed explicit value stops in the preflight.
      expect(portable.on.workflow_dispatch.inputs.generation_token)
        .toMatchObject({ required: false, default: '', type: 'string' });
      const portableJob = Object.values(portable.jobs)[0] as any;
      expect(portableJob.env.CRAWLER_GENERATION_TOKEN).toBe(PORTABLE_GENERATION_TOKEN_EXPR);
      // #7083 invariant, restated per transport mode: producers and finalizer
      // must read ONE value: the job-level token (explicit input, or the
      // run's coordinates), validated by the preflight before any crawl.
      const logicWithFutureTail = structuredClone(jobFrom(logic));
      logicWithFutureTail.steps.push({ name: 'Future post-finalizer step', run: 'true' });
      expect(stepByName(logicWithFutureTail.steps, 'Finalize crawler generation manifest (shadow)').env.CRAWLER_GENERATION_TOKEN)
        .toBe(job.env.CRAWLER_GENERATION_TOKEN);
      expect(portableJob.env.CRAWLER_GENERATION_TOKEN).toBe(PORTABLE_GENERATION_TOKEN_EXPR);
      expect(stepByName(portableJob.steps, 'Finalize crawler generation manifest (shadow)').env.CRAWLER_GENERATION_TOKEN)
        .toBe(PORTABLE_GENERATION_TOKEN_EXPR);
      expect(portableJob.env.CRAWLER_GENERATION_RECEIPT_DIR)
        .toBe('crawler-generation/receipts');
      const portableProducers = portableJob.steps.filter((step: any) =>
        step.id?.startsWith('crawler-launch-') || step.name === 'Commit crawler group data atomically');
      expect(portableProducers).toHaveLength(results.generationRoster.groups[group].length + 1);
      expect(stepByName(portableJob.steps, 'Commit crawler group data atomically').if)
        .toBe("always() && steps.crawler_group_setup.outcome == 'success' && steps.crawler_aggregate.outcome == 'success' && (steps.crawler_aggregate.outputs.wait_outcome == 'success' || steps.crawler_aggregate.outputs.wait_outcome == 'failure')");
      expect(portableProducers.every((step: any) =>
        !Object.prototype.hasOwnProperty.call(step.env ?? {}, 'CRAWLER_GENERATION_TOKEN'))).toBe(true);
      expect(portableJob.steps.at(-1).name).toBe(
        group === '23' ? 'Cleanup crawler generation state' : 'Release cross-entry crawler live-run lease',
      );
      expect(stepByName(portableJob.steps, 'Upload crawler generation manifest (shadow)').with['retention-days'])
        .toBe(14);
    }
  }, 30_000);

  it('keeps a realistic full-roster receipt cycle below the explicit 1 MiB report cap', () => {
    const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
    let aggregateBytes = 0;
    let largestBytes = 0;
    let aggregateReceiptBytes = 0;
    for (const group of GROUP_IDS) {
      const receipts = roster.groups[group].map((crawlerId: string) =>
        benchmarkReceipt(crawlerId, roster.primarySlices[crawlerId]));
      const remoteSliceOids = Object.fromEntries(receipts.map((receipt: any) => {
        const primarySlice = receipt.files.find((file: any) => file.path.startsWith('data/jobs/by-crawler/'));
        return [primarySlice.path, primarySlice.blobOid];
      }));
      aggregateReceiptBytes += receipts.reduce((total: number, receipt: unknown) => (
        total + Buffer.byteLength(JSON.stringify(receipt))
      ), 0);
      const manifest = createGroupTerminalManifest({
        group,
        generationToken: '9001-2',
        callerRepository: 'consolatoliechtenstein-art/frontaliere-articles',
        callerRunId: String(Number(group) + 1000),
        callerRunAttempt: 1,
        waitOutcome: 'success',
        checkedAt: '2026-08-31T08:00:00.000Z',
        remoteRepository: 'valerielinc-ops/frontaliere-si-o-no',
        remoteRef: 'refs/heads/main',
        remoteCommit: 'a'.repeat(40),
        expectedCrawlerIds: roster.groups[group],
        expectedPrimarySlices: Object.fromEntries(roster.groups[group].map((crawlerId: string) =>
          [crawlerId, roster.primarySlices[crawlerId]])),
        receipts,
        remoteSliceOids,
      });
      const bytes = Buffer.byteLength(JSON.stringify(manifest));
      expect(manifest.valid).toBe(true);
      aggregateBytes += bytes;
      largestBytes = Math.max(largestBytes, bytes);
    }
    expect(Buffer.byteLength(JSON.stringify(roster))).toBeLessThan(64 * 1024);
    expect(aggregateReceiptBytes).toBeLessThan(MAX_CYCLE_MANIFEST_BYTES);
    expect(largestBytes).toBeLessThan(MAX_GROUP_MANIFEST_BYTES);
    expect(MAX_GROUP_MANIFEST_BYTES * GROUP_IDS.length).toBeLessThanOrEqual(MAX_CYCLE_MANIFEST_BYTES);
    expect((MAX_GROUP_MANIFEST_BYTES + 1) * GROUP_IDS.length).toBeGreaterThan(MAX_CYCLE_MANIFEST_BYTES);
    expect(aggregateBytes).toBeLessThan(MAX_CYCLE_MANIFEST_BYTES);
  });

  it('regenerates portable groups and contract without modifying translate or the orchestrator', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-transport-'));
    try {
      const results: any = generate({ outDir: WORKFLOWS, assignmentsPath: ASSIGNMENTS, write: false });
      const generated = generateCrossRepoExecutionArtifacts({
        groupResults: results,
        outDir: tmp,
        contractPath: path.join(tmp, 'contract.json'),
      });
      expect(generated.contract.crawlerGeneration).toEqual({
        mode: 'shadow',
        rosterPath: 'scripts/ci/crawler-generation-roster.json',
        rosterDigest: results.generationRoster.digest,
        artifactRetentionDays: 14,
        dispatchesTranslation: false,
      });
      expect(generated.contract.siteRuntimePaths).toEqual(expect.arrayContaining([
        'scripts/crawler-group-generation-finalizer.mjs',
        'scripts/lib/crawler-generation-contract.mjs',
        'scripts/lib/crawler-generation-receipt.mjs',
      ]));
      expect(generated.translateContent)
        .toBe(fs.readFileSync(path.join(PORTABLE, 'translate-pending.yml'), 'utf8'));
      expect(generated.translateContent).toContain('name: Record translation rollout context');
      expect(generated.translateContent).toContain('ROLLOUT_REPOSITORY: ${{ github.repository }}');
      expect(generated.translateContent).toContain(
        'echo "LOCAL_MT_LANG_AWARE_OVERWRITE=$ROLLOUT_SWITCH"',
      );
      // The portable checkout deliberately materializes the append-only ledger
      // so the site validator can read an existing baseline. That path is not
      // crawler-generation runtime logic and must remain the only exception.
      expect(generated.translateContent).toContain('/data/crawler-generation-ledger.jsonl');
      expect(generated.translateContent).not.toContain('crawler-generation-finalizer');
      expect(generated.translateContent).not.toContain('Record crawler generation ledger');
      expect(generated.translateContent).not.toContain('CRAWLER_GENERATION_TOKEN');
      const orchestrator = fs.readFileSync(path.join(WORKFLOWS, 'orchestrate-crawlers.yml'), 'utf8');
      expect(orchestrator).not.toContain('crawler_generation_barrier_shadow');
      expect(orchestrator).toContain('/actions/workflows/translate-pending-site.yml/dispatches');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
