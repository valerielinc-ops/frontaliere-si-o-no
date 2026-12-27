// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import YAML from 'yaml';
import {
  getVitestSlowTestExclusions,
  VITEST_PUBLICATION_SAFETY_TESTS,
} from '../scripts/ci/vitest-slow-test-exclusions.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const WORKFLOW = readFileSync(resolve(ROOT, '.github/workflows/publication-safety-vitest.yml'), 'utf8');
const DOC = YAML.parse(WORKFLOW) as Record<string, any>;
const SAFETY_STEP = DOC.jobs['publication-safety'].steps.find((step: any) => step.id === 'publication-tests');
const DEFAULT_SLOW_TEST_EXCLUSIONS = getVitestSlowTestExclusions({ publicationSafetyMode: false });

const REQUIRED_PUBLICATION_SOURCES = [
  'scripts/assemble-jobs-dataset.mjs',
  'scripts/migrate-all-known-job-slugs-canton-aware.mjs',
  'scripts/assisted-application/**',
  'scripts/create-article.mjs',
  'functions/src/lib/applicationConsent.js',
  'functions/src/assistedApplicationPlatformDefaults.js',
  'functions/src/assistedApplicationTransportRetryPolicy.js',
  'functions/src/lib/identityEmail.js',
  'functions/src/lib/permitStatus.js',
  'scripts/lib/prompt-placeholder-guard.mjs',
  'scripts/lib/unescape-ts-string.mjs',
  'scripts/lib/push-section-shard.sh',
  'scripts/ci/check-cron-count-literals.mjs',
  'scripts/ci/technical-operations-audit.mjs',
  'scripts/ci/apply-checkout-profiles.mjs',
  'scripts/ci/checkout-profile-analyzer.mjs',
  'scripts/ci/host-heartbeat.sh',
  'scripts/ci/prepare-fleet-ledger-migration.mjs',
  'scripts/ci/crawler-wave-plan.mjs',
  'scripts/ci/verify-checkout-profiles.mjs',
  'scripts/ci/expired-archive-*.mjs',
  'scripts/lib/source-comments.mjs',
  'scripts/ci/shard-*.mjs',
  'scripts/lib/expired-job-edge-dataset.mjs',
  'scripts/lib/expired-archive-lane.mjs',
  'build-plugins/jobsSeoPagesPlugin.ts',
  'build-plugins/shared/expiredArchiveReuse.ts',
  'scripts/lib/push-article-shard-incremental.sh',
  'scripts/lib/main-push-guard.mjs',
  'scripts/lib/workday-wave-store.mjs',
  'scripts/lib/git-commit-data.sh',
  'scripts/prune-merged-worktrees.mjs',
  'scripts/lib/branch-purge-policy.mjs',
  'scripts/lib/gh-exec-buffer.mjs',
  'scripts/lib/git-no-lazy.mjs',
  'scripts/lib/merged-content-proof.mjs',
  'scripts/lib/pr-state-window.mjs',
  'scripts/lib/single-flight-lock.mjs',
  'scripts/lib/stale-fetch-pack-sweep.mjs',
  'scripts/lib/worktree-dirty.mjs',
  'scripts/lib/worktree-locations.mjs',
  'scripts/lib/worktree-reclaimer.mjs',
  'scripts/crawler-generation-barrier-shadow.mjs',
  'scripts/snapshot-border-wait-history.mjs',
  'scripts/lib/loop-fleet-ledger-index.mjs',
  'scripts/dev/bench-post-walk-incremental-memory.mjs',
  'scripts/residential/**',
];

const REQUIRED_PUBLICATION_TESTS = [
  'tests/expired-archive-lane.test.ts',
  'tests/shard-retained-pages.test.ts',
  'tests/shard-push-gate.test.ts',
  'tests/shard-delta-push.test.ts',
  'tests/shard-git-helpers.test.ts',
  'tests/section-tree-layout.test.ts',
];

const ADDITIONAL_DATA_PUBLICATION_TESTS = [
  'tests/git-commit-data-attempt-timings.test.ts',
  'tests/prune-merged-worktrees-corpus-e2e.test.ts',
  'tests/prune-merged-worktrees-expiry-e2e.test.ts',
  'tests/prune-merged-worktrees-proofs-e2e.test.ts',
  'tests/worktree-prune-proofs.test.ts',
  'tests/article-breadcrumbs.test.tsx',
  'tests/assisted-application-portal-posting-closed.test.ts',
  'tests/assisted-application-order-active.test.ts',
  'tests/expired-archive-new-data.test.ts',
  'tests/information-gain-families-floor.test.ts',
  'tests/employer-profile-hub-links.test.ts',
  'tests/og-pages-visible-excerpt.test.ts',
  'tests/incremental-manifest-time.test.ts',
  'tests/pull-articles-api-migration-artifacts.test.ts',
  'tests/hreflang-index-manifest.test.ts',
  'tests/article-hub-topics-nav.test.ts',
  'tests/check-client-lookbehind.test.ts',
  'tests/crawler-generation-barrier-workflows.test.ts',
  'tests/jobs-seo-native-route-index.test.ts',
  'tests/article-meta-description.test.ts',
  'tests/upload-event-image-library-cdn.test.ts',
  'tests/crawler-group-launcher.test.ts',
  'tests/strip-section-subtree-concurrent.test.ts',
  'tests/shard-delta-stale-remove-linear.test.ts',
  'tests/orphan-query-landings.test.ts',
  'tests/article-prompt-placeholder-robots.test.ts',
  'tests/article-shard-monotonic-push.test.ts',
  'tests/assisted-application-privacy-preflight.test.ts',
  'tests/assisted-application-portal-auth-agent-fallback.test.ts',
  'tests/assisted-application-portal-question-batching.test.ts',
  'tests/assisted-application-portal-sf-registration.test.ts',
  'tests/assisted-application-portal.test.ts',
  'tests/border-wait-snapshot-script.test.ts',
  'tests/bridge-locale-emit-filter.test.ts',
  'tests/check-cron-count-literals.test.ts',
  'tests/checkout-sparse-profiles.test.ts',
  'tests/build-plugins/expired-own-slug-served-routes.test.ts',
  'tests/build-plugins/expired-sitemap-current-address-render.test.ts',
  'tests/crawler-generation-barrier-shadow.test.ts',
  'tests/crawler-group-early-commit.test.ts',
  'tests/crawler-group-generation-finalizer.test.ts',
  'tests/deploy-host-heartbeat.test.ts',
  'tests/expired-sweep-parse-once.test.ts',
  'tests/expired-sweep-route-claims-cost.test.ts',
  'tests/git-commit-data-job-slice-ceiling.test.ts',
  'tests/legacy-redirects-shard-ownership.test.ts',
  'tests/generate-crawler-group-workflows.test.ts',
  'tests/live-data-test-guard.test.ts',
  'tests/mid-plugins-equivalence.test.ts',
  'tests/post-walk-incremental-memory.test.ts',
  'tests/prepare-fleet-ledger-migration.test.ts',
  'tests/profession-city-demand-protection.test.ts',
  'tests/prospective-custom-publication.test.ts',
  'tests/render-article-pages-single-vs-full.test.ts',
  'tests/render-article-hub-pages-narrow-vs-full.test.ts',
  'tests/r2-calls-bounded.test.ts',
  'tests/run-related-tests-selection.test.ts',
  'tests/scripts/prompt-placeholder-guard.test.ts',
  'tests/scripts/shrink-guard-evidence.test.ts',
  'tests/tests-push-main-data-filter.test.ts',
  'tests/technical-operations-audit.test.ts',
  'tests/ti-sector-hub-canton-scope.test.ts',
  'tests/volg-crawler.test.ts',
  'tests/weisse-arena-crawler.test.ts',
  'tests/workday-wave-store.test.ts',
];

describe('publication-safety-vitest.yml', () => {
  it('runs daily and on matching main changes outside PR checks', () => {
    expect(DOC.on.schedule).toEqual([{ cron: '41 4 * * *' }]);
    expect(DOC.on.push.branches).toContain('main');
    expect(DOC.on).not.toHaveProperty('pull_request');
    expect(DOC.on.push.paths).toContain('.github/workflows/**');
    expect(DOC.on.push.paths).toContain('data/**');
    for (const source of REQUIRED_PUBLICATION_SOURCES) {
      expect(DOC.on.push.paths).toContain(source);
    }
    for (const file of VITEST_PUBLICATION_SAFETY_TESTS) {
      expect(DOC.on.push.paths).toContain(file);
    }
  });

  it('runs publication, content, persisted-data, and portal privacy safety tests', () => {
    const run = String(SAFETY_STEP.run ?? '');
    const job = DOC.jobs['publication-safety'];
    const mainRef = job.steps.find((step: any) => step.id === 'main-ref');
    const install = job.steps.find((step: any) => step.id === 'install');
    const dataset = job.steps.find((step: any) => step.id === 'dataset');
    expect(new Set(VITEST_PUBLICATION_SAFETY_TESTS).size).toBe(VITEST_PUBLICATION_SAFETY_TESTS.length);
    expect(VITEST_PUBLICATION_SAFETY_TESTS.length).toBeGreaterThanOrEqual(46);
    for (const file of VITEST_PUBLICATION_SAFETY_TESTS) {
      expect(run).toContain(file);
      expect(DEFAULT_SLOW_TEST_EXCLUSIONS).toContain(file);
    }
    for (const file of REQUIRED_PUBLICATION_TESTS) {
      expect(VITEST_PUBLICATION_SAFETY_TESTS).toContain(file);
      expect(DEFAULT_SLOW_TEST_EXCLUSIONS).toContain(file);
    }
    for (const file of ADDITIONAL_DATA_PUBLICATION_TESTS) {
      expect(VITEST_PUBLICATION_SAFETY_TESTS).toContain(file);
      expect(DEFAULT_SLOW_TEST_EXCLUSIONS).toContain(file);
    }
    expect(SAFETY_STEP['continue-on-error']).toBe(true);
    expect(SAFETY_STEP['timeout-minutes']).toBeLessThan(job['timeout-minutes']);
    expect(SAFETY_STEP.env.VITEST_PUBLICATION_SAFETY_MODE).toBe('1');
    expect(run).toContain('--testTimeout=60000');
    expect(run).toContain('--hookTimeout=60000');
    expect(mainRef['timeout-minutes']).toBe(10);
    expect(mainRef['continue-on-error']).toBe(true);
    expect(String(install.if)).toContain("steps.main-ref.outcome == 'success'");
    expect(String(dataset.run)).toContain('node scripts/assemble-jobs-dataset.mjs --stats');
    expect(String(dataset.run)).toContain('node scripts/migrate-all-known-job-slugs-canton-aware.mjs');
    expect(dataset['continue-on-error']).toBe(true);
    expect(String(SAFETY_STEP.if)).toContain("steps.dataset.outcome == 'success'");
    expect(job['timeout-minutes']).toBeGreaterThanOrEqual(
      mainRef['timeout-minutes'] + install['timeout-minutes'] + dataset['timeout-minutes'] + SAFETY_STEP['timeout-minutes'] + 10,
    );
  });

  it.each([[0, 0], [1, 0], [0, 1]])('runs the isolated drainer and retains suite=%i drainer=%i outcomes', (suite, drainer) => {
    const mock = [
      'npx() {',
      '  printf "vitest invocation %s\\n" "$*"',
      '  if [ "$3" = tests/translation-state-drainer-v2.test.ts ]; then return "$MOCK_DRAINER"; fi',
      '  return "$MOCK_SUITE"',
      '}',
      'tee() { cat; }',
    ].join('\n');
    const result = spawnSync('bash', ['-c', `${mock}\n${SAFETY_STEP.run}`], {
      encoding: 'utf8',
      env: { ...process.env, RUNNER_TEMP: '/unused', GITHUB_OUTPUT: '/dev/null', MOCK_SUITE: String(suite), MOCK_DRAINER: String(drainer) },
    });
    const commands = result.stdout.split('\n').filter((line) => line.startsWith('vitest invocation '));
    expect(commands).toHaveLength(2);
    expect(commands[0]).not.toContain('tests/translation-state-drainer-v2.test.ts');
    expect(commands[1]).toMatch(/^vitest invocation vitest run tests\/translation-state-drainer-v2\.test\.ts --maxWorkers=1 /);
    expect(commands[0]).toContain('--outputFile.json=/unused/publication-safety-vitest-suite.json');
    expect(commands[1]).toContain('--outputFile.json=/unused/publication-safety-vitest-drainer.json');
    expect(result.status).toBe(suite || drainer);
  });

  it('opens a deduplicated issue for red tests and closes it after recovery', () => {
    const failure = DOC.jobs['publication-safety'].steps.find((step: any) => step.name.includes('Open or update'));
    const recovery = DOC.jobs['publication-safety'].steps.find((step: any) => step.name.includes('Resolve'));
    expect(String(failure.if)).toContain("steps.publication-tests.outcome == 'failure'");
    expect(String(failure.if)).toContain("steps.main-ref.outcome == 'failure'");
    expect(String(failure.if)).toContain("steps.dataset.outcome == 'failure'");
    expect(String(failure.if)).toContain("github.ref == 'refs/heads/main'");
    expect(String(failure.run)).toContain('scripts/lib/github-issue-creator.mjs');
    expect(String(failure.run)).toContain('--require-persisted');
    expect(failure['continue-on-error']).toBeUndefined();
    expect(String(recovery.run)).toContain('--resolve');
    expect(String(recovery.if)).toContain("github.ref == 'refs/heads/main'");
    expect(String(recovery.if)).toContain("steps.publication-tests.outcome == 'success'");
  });

  it('keeps related slow publication/data tests available to this lane only', () => {
    const safetyModeExclusions = getVitestSlowTestExclusions({ publicationSafetyMode: true });
    for (const file of VITEST_PUBLICATION_SAFETY_TESTS) {
      expect(safetyModeExclusions).not.toContain(file);
      expect(DEFAULT_SLOW_TEST_EXCLUSIONS).toContain(file);
    }
  });
});
