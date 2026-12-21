import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import {
  MONITOR_OWNED_CLOSE_TITLE_RE,
  closingRefFor,
} from '../scripts/lib/pr-body-generator-contract.mjs';
import {
  CI_FAILURE_ISSUE_LABEL,
  RECOVERED_WORKFLOW_FAILURE_ISSUE_TITLE_RE,
} from '../scripts/lib/github-actions-failure-title-contract.mjs';
import { ASSISTED_APPLICATION_READINESS_ISSUE_TITLE_RE } from '../scripts/lib/assisted-application-readiness-title-contract.mjs';
import {
  CRAWLER_STEP_RE,
  TITLE_RE as recoveredFailureCloserTitlePattern,
  isGitHubActionsFailureIssue,
} from '../scripts/ci/close-recovered-failure-issues.mjs';

const CLOSER_WORKFLOW_PATH = path.resolve('.github/workflows/close-recovered-failure-issues.yml');
const CRAWLER_WORKFLOW_PATH = path.resolve('.github/workflows/crawler-group-01.yml');
const APPLICATION_READINESS_WORKFLOW_PATH = path.resolve('.github/workflows/assisted-application-question-recovery.yml');
const AUTO_RECOVERED_FAILURE_TITLES = [
  'CI Failure: Loop L4 alert to return',
  'Workflow Failure: Loop L4 alert to return',
  'Crawler Failure: Run coop',
];

describe('PR closing references for auto-recovered workflow failure issues', () => {
  it.each(AUTO_RECOVERED_FAILURE_TITLES)('emette Addresses per il titolo monitor-owned %s', (title) => {
    expect(RECOVERED_WORKFLOW_FAILURE_ISSUE_TITLE_RE.test(title)).toBe(true);
    expect(closingRefFor({ number: 22452, title, body: '', labels: [{ name: CI_FAILURE_ISSUE_LABEL }] })).toMatchObject({
      line: 'Addresses #22452',
      keyword: 'Addresses',
      aggregate: false,
    });
  });

  it('rispetta il title prefix del closer per i reporter Workflow e CI con label Bug', () => {
    const reporters = [
      {
        file: '.github/workflows/update-pension-parameters.yml',
        title: 'Workflow Failure: Update pension parameters',
        expectedReporter: '--title "Workflow Failure: ${{ github.workflow }}"',
      },
      {
        file: '.github/workflows/send-daily-brief.yml',
        title: 'CI Failure: Send daily brief',
        expectedReporter: '--title "CI Failure: ${{ github.workflow }}"',
      },
    ];
    for (const reporter of reporters) {
      const workflow = fs.readFileSync(path.resolve(reporter.file), 'utf8');
      expect(workflow, reporter.file).toContain(reporter.expectedReporter);
      expect(workflow, reporter.file).toContain('--label Bug');
      const issue = { number: 22452, title: reporter.title, body: '', labels: [{ name: 'Bug' }] };
      expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(issue.title), reporter.title).toBe(true);
      expect(closingRefFor(issue), reporter.title).toMatchObject({
        line: 'Addresses #22452', keyword: 'Addresses', aggregate: false,
      });
      expect(isGitHubActionsFailureIssue(issue), reporter.title).toBe(true);
    }

    const unlabelled = { number: 22453, title: 'CI Failure: Loop L4 alert to return', body: '', labels: [] };
    expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(unlabelled.title)).toBe(true);
    expect(closingRefFor(unlabelled)?.keyword).toBe('Addresses');
    expect(isGitHubActionsFailureIssue(unlabelled)).toBe(true);
  });

  it('condivide il matcher esatto e lo collega al reconciler schedulato', () => {
    expect(recoveredFailureCloserTitlePattern).toBe(RECOVERED_WORKFLOW_FAILURE_ISSUE_TITLE_RE);
    const workflow = YAML.parse(fs.readFileSync(CLOSER_WORKFLOW_PATH, 'utf8')) as any;
    const steps = Object.values(workflow.jobs ?? {}).flatMap((job: any) => job.steps ?? []);
    expect(workflow.on.schedule).toBeTruthy();
    expect(steps.some((step: any) => String(step.run ?? '').includes('scripts/ci/close-recovered-failure-issues.mjs'))).toBe(true);

    const scanner = fs.readFileSync(path.resolve('scripts/ci/scan-unreported-failures.mjs'), 'utf8');
    expect(scanner).toContain("labels: ['automation', CI_FAILURE_ISSUE_LABEL]");

    const crawlerWorkflow = YAML.parse(fs.readFileSync(CRAWLER_WORKFLOW_PATH, 'utf8')) as any;
    const crawlerSteps = Object.values(crawlerWorkflow.jobs ?? {}).flatMap((job: any) => job.steps ?? []);
    const crawlerStep = crawlerSteps.find((step: any) => step.id === 'crawler-coop') as any;
    expect(crawlerStep?.name).toBe('Run coop');
    expect(CRAWLER_STEP_RE.test(String(crawlerStep?.name ?? ''))).toBe(true);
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
    const readinessScript = String(readinessStep.run ?? '');
    expect(readinessScript).toContain(`title='${title}'`);
    const allOnBranch = readinessScript.indexOf("== 'all_on=true'");
    const openStateGuard = readinessScript.indexOf('if [[ "$state" == OPEN ]]', allOnBranch);
    const closeCommand = readinessScript.indexOf('gh issue close', openStateGuard);
    const closedStateBranch = readinessScript.indexOf('elif [[ "$state" == CLOSED ]]', closeCommand);
    const reopenCommand = readinessScript.indexOf('gh issue reopen', closedStateBranch);
    expect(allOnBranch).toBeGreaterThanOrEqual(0);
    expect(openStateGuard).toBeGreaterThan(allOnBranch);
    expect(closeCommand).toBeGreaterThan(openStateGuard);
    expect(closedStateBranch).toBeGreaterThan(closeCommand);
    expect(reopenCommand).toBeGreaterThan(closedStateBranch);
  });
});
