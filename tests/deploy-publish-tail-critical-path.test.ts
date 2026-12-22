import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { simulateWorkflow } from './helpers/workflowNeedsSimulator';
import { IT_CDN_JOB_NAME, awaitItCdnJob, classifyItCdnJob } from '../scripts/ci/await-it-cdn-job.mjs';
import {
  formatVacancyPlanReceiptDescription,
  resolveVacancyPlanReceipt,
  vacancyPlanReceiptContext,
} from '../scripts/ci/publish-receipts.mjs';
import { pathsOutsideSparseRules, uncoveredAllowListCode, uncoveredAllowListOpenedFiles } from '../scripts/ci/verify-checkout-profiles.mjs';

// The non-IT tail is the critical path of a publish. It prepares its locale while
// the IT CDN job is still pushing, on a checkout reduced to the code it runs. These
// tests hold what makes both safe: nothing is published before the CDN job of the
// same run concluded `success`, and every file the steps load is in the allow-list.
const root = path.resolve(import.meta.dirname, '..');
const workflow = (file: string) => YAML.parse(fs.readFileSync(path.join(root, '.github/workflows', file), 'utf8')) as any;
const publish = workflow('deploy-publish.yml');
const live = workflow('post-deploy-validate-live.yml');
const tail = publish.jobs['publish-nonit-shards'];
const steps = tail.steps as Array<Record<string, any>>;
const gateIndex = steps.findIndex((step) => step.id === 'cdn-gate');

const RUN_ID = '50000000001';
const SHA = 'b'.repeat(40);
const DIGEST = 'c'.repeat(64);
const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const planReceipt = (over: Record<string, unknown> = {}) => ({
  context: vacancyPlanReceiptContext(RUN_ID, '1'),
  state: 'success',
  description: formatVacancyPlanReceiptDescription(DIGEST),
  target_url: `https://github.com/o/r/actions/runs/${RUN_ID}`,
  created_at: '2026-12-22T10:00:00Z',
  ...over,
});

describe('non-IT tail: starts with the CDN job, publishes only after it', () => {
  const simulate = (receipts: Record<string, string>, options: { tailLocales?: string; cdn?: 'success' | 'failure' } = {}) => simulateWorkflow(publish, {
    outputs: {
      'resolve-publish-plan': {
        allowed: 'true', it_admitted: 'true', build_id: '1770000000001', tail_locales: options.tailLocales ?? '["it","en","de","fr"]',
      },
      'resolve-publish-receipts': {
        pages_deployed: 'false', published_locales: '[]', pending_nonit_locales: '["en","de","fr"]',
        it_cdn_published: 'false', pending_it_groups: '["zurigo"]', receipt_it_groups: '[]', ...receipts,
      },
      'resolve-nonit-publish': { allowed: 'true' },
      'validate-dist': { integrity_ok: 'true' },
    },
    overrides: { 'publish-outcome': 'failure', 'publish-it-cdn': options.cdn ?? 'success' },
  });

  it('does not wait for the CDN job, and a failed CDN job still never reaches Pages', () => {
    expect([].concat(tail.needs)).not.toContain('publish-it-cdn');
    expect(simulate({})['publish-nonit-shards']).toBe('success');
    const failed = simulate({}, { cdn: 'failure' });
    expect(failed['publish-nonit-shards']).toBe('success');
    expect(failed.deploy).toBe('skipped');
    expect(failed['publish-outcome']).toBe('failure');
  });

  it('runs on a durable CDN receipt, not when the CDN job is skipped without one', () => {
    expect(simulate({ it_cdn_published: 'true' }, { tailLocales: '["en"]' })['publish-nonit-shards']).toBe('success');
    expect(simulate({}, { tailLocales: '["en"]' })['publish-nonit-shards']).toBe('skipped');
  });

  it('has no publishing step before the gate, and gates every push on its success', () => {
    const publishes = /push-section-shard|push-locale-shard|offload-generated|cf-purge-cache|purge-urls|--write\b|git push|\baws\b|wrangler/;
    expect(steps.slice(0, gateIndex).filter((step) => publishes.test(String(step.run ?? '').replace(/^\s*#.*$/gmu, ''))).map((step) => step.name)).toEqual([]);
    for (const id of ['push-section-shards-nonit', 'push-shard']) {
      const index = steps.findIndex((step) => step.id === id);
      expect(index).toBeGreaterThan(gateIndex);
      expect(steps[index].if).toContain("steps.cdn-gate.outcome == 'success'");
    }
    // A leftover needs.publish-it-cdn expression would silently read as empty.
    expect(JSON.stringify(tail)).not.toContain('needs.publish-it-cdn');
  });

  it.each([
    ['both proofs', 0, 0, 0],
    ['the marker alone', 0, 1, 1],
    ['the CDN job alone', 1, 0, 1],
  ])('the gate step with %s exits as expected', (_label, marker, job, expected) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdn-gate-'));
    tempDirs.push(dir);
    const stub = 'bash() { return "$MARKER_RC"; }\nnode() { return "$JOB_RC"; }\n';
    const result = spawnSync('bash', ['-c', stub + steps[gateIndex].run], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MARKER_RC: String(marker), JOB_RC: String(job), CDN_IT_RUN_ID: RUN_ID, DEPLOY_BUILD_ID: '1', PUBLISHER_ROOT: dir },
    });
    expect(result.status === 0 ? 0 : 1).toBe(expected);
  });
});

describe('await-it-cdn-job', () => {
  const job = (status: string, conclusion: string | null = null) => ({ name: IT_CDN_JOB_NAME, status, conclusion });

  it('watches the real CDN job and accepts only completed + success', () => {
    expect(publish.jobs['publish-it-cdn'].name).toBe(IT_CDN_JOB_NAME);
    expect(classifyItCdnJob([job('completed', 'success')]).state).toBe('ready');
    for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out', 'neutral', null]) {
      expect(classifyItCdnJob([job('completed', conclusion)]).state, String(conclusion)).toBe('rejected');
    }
    expect(classifyItCdnJob([job('completed', 'success'), job('completed', 'success')]).state).toBe('rejected');
    for (const jobs of [[], [job('queued')], [job('in_progress')], [{ name: 'deploy', status: 'completed', conclusion: 'success' }]]) {
      expect(classifyItCdnJob(jobs).state).toBe('waiting');
    }
  });

  it('waits through unreadable answers and gives up, never passing, at the end of its budget', async () => {
    const run = (answers: Array<() => unknown[]>) => {
      let clock = 0;
      return awaitItCdnJob({
        readJobs: () => (answers.length > 1 ? answers.shift()! : answers[0])(),
        now: () => clock,
        sleep: async (ms: number) => { clock += ms; },
        timeoutS: 60,
        intervalS: 15,
      });
    };
    const unreadable = () => { throw new Error('HTTP 502'); };
    expect(await run([unreadable, () => [job('in_progress')], () => [job('completed', 'success')]]))
      .toMatchObject({ state: 'ready', waitedS: 30, apiFailures: 1 });
    expect(await run([unreadable])).toMatchObject({ state: 'timeout', waitedS: 60 });
    expect(await run([() => [job('in_progress')]])).toMatchObject({ state: 'timeout' });
  });

  const runScript = (jobs: unknown[], statuses: unknown[], env: Record<string, string> = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'await-it-cdn-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify([{ jobs }]));
    fs.writeFileSync(path.join(dir, 'statuses.json'), JSON.stringify([statuses]));
    fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\ncase "$*" in\n  *"/actions/runs/${RUN_ID}/jobs"*) cat "${dir}/jobs.json" ;;\n  *"/commits/${SHA}/statuses"*) cat "${dir}/statuses.json" ;;\n  *) exit 9 ;;\nesac\n`, { mode: 0o755 });
    const output = path.join(dir, 'output');
    fs.writeFileSync(output, '');
    const result = spawnSync(process.execPath, [path.join(root, 'scripts/ci/await-it-cdn-job.mjs')], {
      encoding: 'utf8',
      env: {
        PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: RUN_ID, GITHUB_RUN_ATTEMPT: '1',
        SOURCE_SHA: SHA, GITHUB_OUTPUT: output, IT_CDN_JOB_TIMEOUT_S: '1', IT_CDN_JOB_INTERVAL_S: '1', ...env,
      },
    });
    return { status: result.status, output: fs.readFileSync(output, 'utf8') };
  };

  it('hands over the digest written by the CDN job, or none', () => {
    const done = [job('completed', 'success')];
    expect(runScript(done, [planReceipt()])).toEqual({ status: 0, output: `vacancy_plan_sha256=${DIGEST}\n` });
    expect(runScript(done, [])).toEqual({ status: 0, output: 'vacancy_plan_sha256=\n' });
    expect(runScript([], [], { IT_CDN_PUBLISHED: 'true' })).toEqual({ status: 0, output: '' });
  });

  it('refuses a failed, unfinished or unverifiable CDN job and names the cause', () => {
    const failed = runScript([job('completed', 'failure')], []);
    expect(failed.status).toBe(1);
    expect(failed.output).toContain('cdn_wait_result=it_cdn_job_failed\ncdn_it_conclusion=failure\n');
    expect(runScript([job('in_progress')], []).output).toContain('cdn_wait_result=it_cdn_job_timeout');
    const forged = runScript([job('completed', 'success')], [planReceipt({ description: 'digest=1' })]);
    expect(forged.status).toBe(1);
    expect(forged.output).not.toContain('vacancy_plan_sha256');
  });
});

describe('vacancy plan digest receipt', () => {
  const resolve = (statuses: unknown[], attempt = '1') => resolveVacancyPlanReceipt({ statuses, publisherRunId: RUN_ID, publisherRunAttempt: attempt });

  it('is read only for the exact publisher attempt', () => {
    expect(resolve([planReceipt()])).toBe(DIGEST);
    expect(resolve([planReceipt()], '2')).toBe('');
    expect(resolve([])).toBe('');
  });

  it('throws on a receipt of this attempt that cannot be trusted, instead of reading it as "no plan"', () => {
    expect(() => resolve([planReceipt({ state: 'failure' })])).toThrow(/not a valid vacancy plan receipt/);
    expect(() => resolve([planReceipt({ target_url: 'https://github.com/o/r/actions/runs/1' })])).toThrow(/not a valid/);
    expect(() => formatVacancyPlanReceiptDescription('abc')).toThrow(/sha256/);
  });

  it('is written after the plan upload, and the job output exists only with it', () => {
    const cdn = publish.jobs['publish-it-cdn'];
    const index = (id: string) => cdn.steps.findIndex((step: any) => step.id === id);
    expect(index('vacancy-plan-receipt')).toBeGreaterThan(index('upload-vacancy-plan-retry'));
    expect(cdn.outputs.vacancy_plan_sha256).toContain("steps.vacancy-plan-receipt.outcome == 'success'");
    expect(cdn.permissions.statuses).toBe('write');
  });
});

describe('reduced checkouts materialize everything the steps load', () => {
  // Scripts run from the workspace root; $PUBLISHER_ROOT and receipt-resolver/ are
  // separate trees with their own closure tests.
  const rootScripts = (job: any) => {
    const found = new Set<string>();
    for (const step of job.steps) {
      const run = String(step.run ?? '');
      if (/cd "\$PUBLISHER_ROOT"/.test(run)) continue;
      for (const match of run.matchAll(/\b(?:node|bash|source)\s+(?:--\S+\s+)*["']?(scripts\/[\w./-]+\.(?:mjs|js|sh))/gu)) found.add(match[1]);
      for (const match of run.matchAll(/\bnpm run (?:--\S+ )*([\w:-]+)/gu)) {
        const script = /\bnode (scripts\/[\w./-]+)/.exec(packageScripts[match[1]] ?? '');
        if (script) found.add(script[1]);
      }
    }
    return [...found].sort();
  };
  const packageScripts = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts as Record<string, string>;
  const liveSpecs = fs.readdirSync(path.join(root, 'tests/e2e')).filter((file) => file.endsWith('-live.spec.ts')).map((file) => `tests/e2e/${file}`);
  const profiles = [
    {
      label: 'non-IT tail', job: tail, id: 'checkout_source_workflow_sha', extraEntries: [] as string[],
      // Read by the steps themselves: npm ci, cache key, contract detection.
      files: ['package.json', 'package-lock.json', '.npmrc', '.github/workflows/deploy.yml', 'build-plugins/shared/jobOgRenderBudget.mjs', 'packages/articles/package.json'],
      sample: 'scripts/validate-jobposting-schema.mjs', removable: '/services/',
    },
    {
      label: 'validate-live', job: live.jobs['validate-live'], id: 'checkout_live_validation_sources',
      extraEntries: ['playwright.config.ts', 'playwright.live.config.ts', 'tests/e2e/seo-visual-regression.spec.ts', 'scripts/ci/report-workflow-failure.mjs', 'scripts/lib/live-link-check.mjs', ...liveSpecs],
      files: [
        'package.json', 'package-lock.json', '.npmrc', 'tsconfig.json', 'packages/articles/package.json',
        '.github/actions/report-failure/action.yml', '.github/workflows/post-deploy-validate-live.yml',
        'scripts/probe-urls.txt', 'data/cls-baseline.json',
        // Without these two job-board-detail-path.mjs silently uses its weaker matcher.
        'data/canton-url-slugs.json', 'data/canton-municipalities.json',
        'tests/e2e/seo-visual-regression.spec.ts-snapshots/home-chromium-linux.png',
      ],
      sample: 'scripts/probe-5xx.mjs', removable: '/tests/helpers/',
    },
  ];
  const TIMEOUT = 300_000;

  it.each(profiles)('$label', ({ job, id, extraEntries, files, sample, removable }) => {
    const checkout = job.steps.find((step: any) => step.id === id);
    const lines = String(checkout.with['sparse-checkout']).split('\n').map((line) => line.trim()).filter(Boolean);
    expect(checkout.with['sparse-checkout-cone-mode']).toBe(false);
    const entries = [...rootScripts(job), ...extraEntries];
    expect(entries).toContain(sample);
    expect(uncoveredAllowListCode(lines, entries, { cone: false })).toEqual([]);
    expect(uncoveredAllowListOpenedFiles(lines, entries, { cone: false })).toEqual([]);
    expect(pathsOutsideSparseRules(lines, files, { cone: false })).toEqual([]);
    // The check can fail: the same list without one directory leaves files out.
    expect(uncoveredAllowListCode(lines.filter((line) => line !== removable), entries, { cone: false }).length).toBeGreaterThan(0);
  }, TIMEOUT);
});
