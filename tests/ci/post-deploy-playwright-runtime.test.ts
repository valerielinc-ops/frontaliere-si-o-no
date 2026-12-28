import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

describe('post-deploy Playwright runtime', () => {
  it.each([
    ['post-deploy-validate-live', 'validate-live', 'chromium webkit', 'Live smoke ('],
    ['post-deploy-audit-live', 'hydration-audit', 'chromium', 'Hydration handoff audit'],
    ['regenerate-visual-baselines', 'regenerate', 'chromium', 'Generate fresh baselines'],
  ])('%s installs system libraries even when browser binaries are cached', (workflow, job, browsers, task) => {
    const source = readFileSync(new URL(`../../.github/workflows/${workflow}.yml`, import.meta.url), 'utf8');
    const steps = parse(source).jobs[job].steps as Array<{
      id?: string;
      name?: string;
      run?: string;
      if?: string;
    }>;
    const cache = steps.findIndex((step) => step.id === 'playwright-cache');
    const install = steps.findIndex((step) => step.run?.includes(`playwright install --with-deps ${browsers}`));
    const smoke = steps.findIndex((step) => step.name?.startsWith(task));

    expect(cache).toBeGreaterThanOrEqual(0);
    expect(install).toBeGreaterThan(cache);
    expect(smoke).toBeGreaterThan(install);
    expect(steps[install].if).toBeUndefined();
  });
});
