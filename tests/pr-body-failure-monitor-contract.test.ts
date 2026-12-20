import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import {
  MONITOR_OWNED_CLOSE_TITLE_RE,
  closingRefFor,
} from '../scripts/lib/pr-body-generator-contract.mjs';
import { RECOVERED_WORKFLOW_FAILURE_ISSUE_TITLE_RE } from '../scripts/lib/github-actions-failure-title-contract.mjs';
import { ASSISTED_APPLICATION_READINESS_ISSUE_TITLE_RE } from '../scripts/lib/assisted-application-readiness-title-contract.mjs';
import { TITLE_RE as recoveredFailureCloserTitlePattern } from '../scripts/ci/close-recovered-failure-issues.mjs';

const CLOSER_WORKFLOW_PATH = path.resolve('.github/workflows/close-recovered-failure-issues.yml');
const APPLICATION_READINESS_WORKFLOW_PATH = path.resolve('.github/workflows/assisted-application-question-recovery.yml');
const AUTO_RECOVERED_FAILURE_TITLES = [
  'CI Failure: Loop L4 alert to return',
  'Workflow Failure: Loop L4 alert to return',
  'Crawler Failure: legacy crawler runner',
  'Crawler Failure: Run coop-ticino',
];

describe('PR closing references for auto-recovered workflow failure issues', () => {
  it.each(AUTO_RECOVERED_FAILURE_TITLES)('emette Addresses per il titolo monitor-owned %s', (title) => {
    expect(RECOVERED_WORKFLOW_FAILURE_ISSUE_TITLE_RE.test(title)).toBe(true);
    expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(title)).toBe(true);
    expect(closingRefFor({ number: 22452, title, body: '', labels: [] })).toMatchObject({
      line: 'Addresses #22452',
      keyword: 'Addresses',
      aggregate: false,
    });
  });

  it('condivide il matcher esatto e lo collega al reconciler schedulato', () => {
    expect(recoveredFailureCloserTitlePattern).toBe(RECOVERED_WORKFLOW_FAILURE_ISSUE_TITLE_RE);
    const workflow = YAML.parse(fs.readFileSync(CLOSER_WORKFLOW_PATH, 'utf8')) as any;
    const steps = Object.values(workflow.jobs ?? {}).flatMap((job: any) => job.steps ?? []);
    expect(workflow.on.schedule).toBeTruthy();
    expect(steps.some((step: any) => String(step.run ?? '').includes('scripts/ci/close-recovered-failure-issues.mjs'))).toBe(true);
  });
});


describe('PR closing reference for assisted-application readiness monitor issues', () => {
  it('uses Addresses for the exact title and ties it to the scheduled all_on closer', () => {
    const title = 'Prontezza accensioni candidatura';
    expect(ASSISTED_APPLICATION_READINESS_ISSUE_TITLE_RE.test(title)).toBe(true);
    expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(title)).toBe(true);
    expect(closingRefFor({ number: 22333, title, body: '', labels: [] })).toMatchObject({
      line: 'Addresses #22333',
      keyword: 'Addresses',
      aggregate: false,
    });

    for (const nearMatch of [
      'Prontezza accensioni candidatura extra',
      ' Prontezza accensioni candidatura',
      'Prontezza candidatura',
    ]) {
      expect(ASSISTED_APPLICATION_READINESS_ISSUE_TITLE_RE.test(nearMatch)).toBe(false);
      expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(nearMatch)).toBe(false);
    }

    const workflow = YAML.parse(fs.readFileSync(APPLICATION_READINESS_WORKFLOW_PATH, 'utf8')) as any;
    const steps = Object.values(workflow.jobs ?? {}).flatMap((job: any) => job.steps ?? []);
    const readinessStep = steps.find((step: any) => step.name === 'Publish daily application readiness') as any;
    expect(workflow.on.schedule).toBeTruthy();
    expect(readinessStep).toBeTruthy();
    expect(readinessStep.run).toContain(`title='${title}'`);
    expect(readinessStep.run).toContain("== 'all_on=true'");
    expect(readinessStep.run).toContain('gh issue close');
    expect(readinessStep.run).toContain('gh issue reopen');
  });
});
