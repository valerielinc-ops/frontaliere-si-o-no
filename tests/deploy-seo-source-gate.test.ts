import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';

const ROOT = resolve(import.meta.dirname, '..');
const WORKFLOW_PATH = resolve(ROOT, '.github/workflows/deploy.yml');

type Job = Record<string, any>;

function workflowSteps(job: Job | undefined): Array<Record<string, any>> {
  return Array.isArray(job?.steps) ? job.steps : [];
}

const needsOf = (job: Job | undefined): string[] => ([] as string[]).concat(job?.needs ?? []);
const GATE = 'seo-source-gate';
const SEO_RUN = 'npm run gate:seo-source';
const MARKERS_RUN = 'npm run audit:no-merge-markers';

describe('deploy SEO source preflight', () => {
  const workflow = YAML.parse(readFileSync(WORKFLOW_PATH, 'utf8')) as { jobs: Record<string, Job> };
  const { prep, [GATE]: gate, 'build-locale': buildLocale } = workflow.jobs;

  it('runs once, in its own job that starts together with prep', () => {
    expect(gate).toBeDefined();
    expect(needsOf(gate)).toEqual(needsOf(prep));
    expect(gate.if).toBe(prep.if);

    const seoSteps = workflowSteps(gate).filter((step) => step.run === SEO_RUN);
    expect(seoSteps).toHaveLength(1);
    expect(seoSteps[0].name).toBe('Run SEO source tests once per build');
    expect(seoSteps[0]['timeout-minutes']).toBe(25);
    expect(seoSteps[0].env).toMatchObject({ BUILD_LOCALE: '', VITEST_SKIP_LIVE_DATA: 'true' });
    expect(workflowSteps(gate).filter((step) => step.run === MARKERS_RUN)).toHaveLength(1);

    // Off the critical path: prep and the locale legs do not run the tests again.
    for (const job of [prep, buildLocale]) {
      expect(workflowSteps(job).some((step) => step.run === SEO_RUN)).toBe(false);
    }
    expect(workflowSteps(prep).some((step) => step.run === MARKERS_RUN)).toBe(false);
  });

  it('a red gate still blocks the whole matrix', () => {
    expect(needsOf(buildLocale)).toEqual(expect.arrayContaining([GATE, 'prep']));
    // A status function in `if` would drop the implicit success() over `needs`
    // and let the matrix start beside a red gate.
    expect(String(buildLocale.if ?? '')).not.toMatch(/\b(?:always|failure|cancelled|success)\s*\(/);
    // Nothing may turn the gate's red into a green job.
    expect(gate['continue-on-error']).toBeUndefined();
    for (const step of workflowSteps(gate)) {
      expect(step['continue-on-error'], step.name).toBeUndefined();
      if (step.run === SEO_RUN || step.run === MARKERS_RUN) expect(step.if, step.name).toBeUndefined();
    }
  });

  it('a red gate is seen by the alarm and by the re-arm job', () => {
    expect(needsOf(workflow.jobs['in-run-alarm'])).toContain(GATE);
    expect(needsOf(workflow.jobs.rearm)).toContain(GATE);
  });

  it('reads a complete checkout, like prep', () => {
    for (const [id, job] of [[GATE, gate], ['prep', prep]] as const) {
      const checkouts = workflowSteps(job).filter(
        (step) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
      );
      expect(checkouts, id).toHaveLength(1);
      expect(checkouts[0].with?.['sparse-checkout'], id).toBeUndefined();
    }
    const source = readFileSync(WORKFLOW_PATH, 'utf8');
    expect(source.match(
      /- name: Checkout\n\s+uses: actions\/checkout@[^\n]+\n\s+# checkout profile: intentionally full/g,
    )?.length).toBeGreaterThanOrEqual(2);
  });
});
