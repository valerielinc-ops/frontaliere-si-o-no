/**
 * Test files currently removed from the blocking Vitest suite by the owner's 30-second limit.
 * The exclusions are based on observed per-file timings, not whole-suite wall
 * time. Keep the Vitest config, related-test selector, and explicit live-data
 * selector on this same list so none can schedule an excluded file.
 * `VITEST_PUBLICATION_SAFETY_MODE=1` lets the separate non-blocking main lane
 * load its publication/data safety specs while leaving every other slow file
 * excluded.
 */
export const VITEST_PUBLICATION_SAFETY_TESTS = Object.freeze([
  'tests/article-fabrication-guard.test.ts',
  'tests/article-hero-image-integrity.test.ts',
  'tests/article-news-title-invariant.test.ts',
  'tests/assisted-application-privacy-preflight.test.ts',
  'tests/backfill-expired-route-preservation.test.ts',
  'tests/border-wait-og-webcam.test.ts',
  'tests/border-wait-pages.test.ts',
  'tests/build-plugins/job-board-hub-output.test.ts',
  'tests/build-plugins/job-canon-active-owner-render.test.ts',
  'tests/check-cron-count-literals.test.ts',
  'tests/checkout-sparse-profiles.test.ts',
  'tests/crawler-group-generation-finalizer.test.ts',
  'tests/deploy-cdn-ordering-gate.test.ts',
  'tests/events-derived-dataset-reconcile.test.ts',
  'tests/evergreen-pool-consumption.test.ts',
  'tests/expired-archive-lane.test.ts',
  'tests/fleet-ledger-maintenance.test.ts',
  'tests/generate-crawler-group-workflows.test.ts',
  'tests/generated-content-parses.test.ts',
  'tests/git-commit-data-append-only-sets.test.ts',
  'tests/git-commit-data-grouped-isolation.test.ts',
  'tests/job-stats-history-store.test.ts',
  'tests/live-data-test-guard.test.ts',
  'tests/old-history-guard.test.ts',
  'tests/open-data-refresh-checkout.test.ts',
  'tests/pharmacy-directory-pages.test.ts',
  'tests/profession-city-floor.test.ts',
  'tests/public-admin-canton-pages.test.ts',
  'tests/public-employer-hub.test.ts',
  'tests/r2-calls-bounded.test.ts',
  'tests/run-related-tests-selection.test.ts',
  'tests/search-console-compat.test.ts',
  'tests/scripts/prompt-placeholder-guard.test.ts',
  'tests/scripts/shrink-guard-evidence.test.ts',
  'tests/section-tree-layout.test.ts',
  'tests/seo-completeness.test.ts',
  'tests/shard-delta-push.test.ts',
  'tests/shard-git-helpers.test.ts',
  'tests/shard-retained-pages.test.ts',
  'tests/sitemap-jobs-dist-truth.test.ts',
  'tests/technical-operations-audit.test.ts',
  'tests/translation-schedule-run-v2.test.ts',
  'tests/translation-state-drainer-v2.test.ts',
  'tests/translation-state-store-v2.test.ts',
  'tests/volg-crawler.test.ts',
  'tests/weisse-arena-crawler.test.ts',
]);

// Files in VITEST_PUBLICATION_SAFETY_TESTS leave the blocking PR suite, then
// run in the dedicated daily/source-triggered safety lane instead.
const ALL_SLOW_TEST_EXCLUSIONS = Object.freeze([
  'tests/article-fabrication-guard.test.ts',
  'tests/article-hero-image-integrity.test.ts',
  'tests/article-news-title-invariant.test.ts',
  'tests/assisted-application-portal-question-batching.test.ts',
  'tests/assisted-application-portal-sf-registration.test.ts',
  'tests/assisted-application-portal.test.ts',
  'tests/assisted-application-portal-auth-agent-fallback.test.ts',
  'tests/assisted-application-privacy-preflight.test.ts',
  'tests/backfill-expired-route-preservation.test.ts',
  'tests/border-wait-og-webcam.test.ts',
  'tests/border-wait-pages.test.ts',
  'tests/build-plugins/job-board-hub-output.test.ts',
  'tests/build-plugins/job-canon-active-owner-render.test.ts',
  'tests/check-cron-count-literals.test.ts',
  'tests/checkout-sparse-profiles.test.ts',
  'tests/crawler-group-generation-finalizer.test.ts',
  'tests/deploy-cdn-ordering-gate.test.ts',
  'tests/events-derived-dataset-reconcile.test.ts',
  'tests/evergreen-pool-consumption.test.ts',
  'tests/expired-archive-lane.test.ts',
  'tests/fleet-ledger-maintenance.test.ts',
  'tests/followup-mint-gate-batch.test.ts',
  'tests/generate-crawler-group-workflows.test.ts',
  'tests/generated-content-parses.test.ts',
  'tests/git-commit-data-append-only-sets.test.ts',
  'tests/git-commit-data-grouped-isolation.test.ts',
  'tests/job-stats-history-store.test.ts',
  'tests/live-data-test-guard.test.ts',
  'tests/old-history-guard.test.ts',
  'tests/open-data-refresh-checkout.test.ts',
  'tests/pharmacy-directory-pages.test.ts',
  'tests/pr-body-generators-state.test.ts',
  'tests/prefetch-review-diff.test.ts',
  'tests/profession-city-floor.test.ts',
  'tests/prune-merged-worktrees-corpus-e2e.test.ts',
  'tests/prune-merged-worktrees-expiry-e2e.test.ts',
  'tests/prune-merged-worktrees-proofs-e2e.test.ts',
  'tests/public-admin-canton-pages.test.ts',
  'tests/public-employer-hub.test.ts',
  'tests/r2-calls-bounded.test.ts',
  'tests/run-related-tests-selection.test.ts',
  'tests/scripts/prompt-placeholder-guard.test.ts',
  'tests/scripts/shrink-guard-evidence.test.ts',
  'tests/search-console-compat.test.ts',
  'tests/seo-completeness.test.ts',
  'tests/section-tree-layout.test.ts',
  'tests/sitemap-jobs-dist-truth.test.ts',
  'tests/shard-delta-push.test.ts',
  'tests/shard-git-helpers.test.ts',
  'tests/shard-retained-pages.test.ts',
  'tests/technical-operations-audit.test.ts',
  'tests/translation-schedule-run-v2.test.ts',
  'tests/translation-state-drainer-v2.test.ts',
  'tests/translation-state-store-v2.test.ts',
  'tests/volg-crawler.test.ts',
  'tests/weisse-arena-crawler.test.ts',
  'tests/worktree-prune-proofs.test.ts',
]);

const publicationSafetyTests = new Set(VITEST_PUBLICATION_SAFETY_TESTS);
export function getVitestSlowTestExclusions({ publicationSafetyMode = process.env.VITEST_PUBLICATION_SAFETY_MODE === '1' } = {}) {
  return publicationSafetyMode
    ? ALL_SLOW_TEST_EXCLUSIONS.filter((file) => !publicationSafetyTests.has(file))
    : ALL_SLOW_TEST_EXCLUSIONS;
}

export const VITEST_SLOW_TEST_EXCLUSIONS = Object.freeze(getVitestSlowTestExclusions());
