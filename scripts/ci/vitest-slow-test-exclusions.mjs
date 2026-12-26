/**
 * Test files removed from the Vitest suite by the owner's 30-second limit.
 * Keep the Vitest config, related-test selector, and explicit live-data
 * selector on this same list so none can schedule a file that Vitest excludes.
 */
export const VITEST_SLOW_TEST_EXCLUSIONS = Object.freeze([
  // Corpus-wide run 32172467043: files took 53.9s and 53.2s, respectively.
  'tests/article-hero-image-integrity.test.ts',
  'tests/check-cron-count-literals.test.ts',
  // Targeted run was still active after 79s.
  'tests/checkout-sparse-profiles.test.ts',
  'tests/evergreen-pool-consumption.test.ts',
  'tests/generated-content-parses.test.ts',
  // Local Vitest file duration on 2026-12-26: 55.7s (partition test: 49.1s).
  'tests/live-data-test-guard.test.ts',
  // Targeted run: 59.6s for this file.
  'tests/run-related-tests-selection.test.ts',
  'tests/search-console-compat.test.ts',
  // Targeted run on main was still active after two minutes.
  'tests/translation-state-drainer-v2.test.ts',
  'tests/volg-crawler.test.ts',
  'tests/weisse-arena-crawler.test.ts',
]);
