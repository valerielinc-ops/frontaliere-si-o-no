// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import YAML from 'yaml';
import {
  getVitestSlowTestExclusions,
  VITEST_PUBLICATION_SAFETY_TESTS,
  VITEST_SLOW_TEST_EXCLUSIONS,
} from '../scripts/ci/vitest-slow-test-exclusions.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const WORKFLOW = readFileSync(resolve(ROOT, '.github/workflows/publication-safety-vitest.yml'), 'utf8');
const DOC = YAML.parse(WORKFLOW) as Record<string, any>;
const SAFETY_STEP = DOC.jobs['publication-safety'].steps.find((step: any) => step.id === 'publication-tests');

const REQUIRED_PUBLICATION_SOURCES = [
  'scripts/lib/push-section-shard.sh',
  'scripts/ci/shard-*.mjs',
  'scripts/ci/expired-archive-*.mjs',
  'scripts/lib/expired-archive-lane.mjs',
  'build-plugins/jobsSeoPagesPlugin.ts',
  'build-plugins/shared/expiredArchiveReuse.ts',
];

const REQUIRED_PUBLICATION_TESTS = [
  'tests/expired-archive-lane.test.ts',
  'tests/shard-retained-pages.test.ts',
  'tests/shard-delta-push.test.ts',
  'tests/shard-git-helpers.test.ts',
  'tests/section-tree-layout.test.ts',
];

describe('publication-safety-vitest.yml', () => {
  it('runs daily and on matching PR/main changes as a separate non-blocking lane', () => {
    expect(DOC.on.schedule).toEqual([{ cron: '41 4 * * *' }]);
    expect(DOC.on.push.branches).toContain('main');
    expect(DOC.on.pull_request.branches).toContain('main');
    for (const source of REQUIRED_PUBLICATION_SOURCES) {
      expect(DOC.on.push.paths).toContain(source);
      expect(DOC.on.pull_request.paths).toContain(source);
    }
    for (const file of VITEST_PUBLICATION_SAFETY_TESTS) {
      expect(DOC.on.push.paths).toContain(file);
      expect(DOC.on.pull_request.paths).toContain(file);
    }
  });

  it('runs the publication, public-page, and persisted-data safety tests', () => {
    const run = String(SAFETY_STEP.run ?? '');
    expect(new Set(VITEST_PUBLICATION_SAFETY_TESTS).size).toBe(VITEST_PUBLICATION_SAFETY_TESTS.length);
    expect(VITEST_PUBLICATION_SAFETY_TESTS.length).toBeGreaterThanOrEqual(33);
    for (const file of VITEST_PUBLICATION_SAFETY_TESTS) {
      expect(run).toContain(file);
      expect(VITEST_SLOW_TEST_EXCLUSIONS).toContain(file);
    }
    for (const file of REQUIRED_PUBLICATION_TESTS) {
      expect(VITEST_PUBLICATION_SAFETY_TESTS).toContain(file);
      expect(VITEST_SLOW_TEST_EXCLUSIONS).toContain(file);
    }
    expect(SAFETY_STEP['continue-on-error']).toBe(true);
    expect(SAFETY_STEP.env.VITEST_PUBLICATION_SAFETY_MODE).toBe('1');
  });

  it('opens a deduplicated issue for red tests and closes it after recovery', () => {
    const failure = DOC.jobs['publication-safety'].steps.find((step: any) => step.name.includes('Open or update'));
    const recovery = DOC.jobs['publication-safety'].steps.find((step: any) => step.name.includes('Resolve'));
    expect(String(failure.if)).toContain("steps.publication-tests.outcome == 'failure'");
    expect(String(failure.run)).toContain('scripts/lib/github-issue-creator.mjs');
    expect(String(failure.run)).toContain('--require-persisted');
    expect(failure['continue-on-error']).toBe(true);
    expect(String(recovery.run)).toContain('--resolve');
    expect(String(recovery.if)).toContain("steps.publication-tests.outcome == 'success'");
  });

  it('keeps related slow publication/data tests available to this lane only', () => {
    const safetyModeExclusions = getVitestSlowTestExclusions({ publicationSafetyMode: true });
    const defaultExclusions = getVitestSlowTestExclusions({ publicationSafetyMode: false });
    for (const file of VITEST_PUBLICATION_SAFETY_TESTS) {
      expect(safetyModeExclusions).not.toContain(file);
    }
    expect(defaultExclusions).toEqual(VITEST_SLOW_TEST_EXCLUSIONS);
  });
});
