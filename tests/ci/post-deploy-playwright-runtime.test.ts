import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

describe('post-deploy Playwright runtime', () => {
  it('installs system libraries before smoke tests even when browser binaries are cached', () => {
    const source = readFileSync(new URL('../../.github/workflows/post-deploy-validate-live.yml', import.meta.url), 'utf8');
    const steps = parse(source).jobs['validate-live'].steps as Array<{
      id?: string;
      name?: string;
      run?: string;
      if?: string;
    }>;
    const cache = steps.findIndex((step) => step.id === 'playwright-cache');
    const install = steps.findIndex((step) => step.run?.includes('playwright install --with-deps chromium webkit'));
    const smoke = steps.findIndex((step) => step.name?.startsWith('Live smoke ('));

    expect(cache).toBeGreaterThanOrEqual(0);
    expect(install).toBeGreaterThan(cache);
    expect(smoke).toBeGreaterThan(install);
    expect(steps[install].if).toBeUndefined();
  });
});
