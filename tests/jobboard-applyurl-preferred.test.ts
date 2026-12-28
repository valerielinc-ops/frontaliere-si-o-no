import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '..');

describe('JobBoard apply URL preference', () => {
  it('prefers applyUrl over the generic job url for the candidati CTA', () => {
    const source = readFileSync(resolve(root, 'components/community/JobBoard.tsx'), 'utf8');
    expect(source).toMatch(/function buildReferralUrl\(job: JobListing\): string \{\s*const raw = resolveJobApplicationUrl\(job\);/u);
    expect(source).toContain('const applyDestination = buildReferralUrl(job);');
    expect(source).toContain('onClick={() => handleApply(selectedJob)}');
  });

  it('uses the preferred destination for imperative apply hand-offs too', () => {
    const source = readFileSync(resolve(root, 'components/community/JobBoard.tsx'), 'utf8');
    expect(source).toContain('const applyDestination = buildReferralUrl(job);');
    expect(source).toContain("window.open(applyDestination, '_blank', 'noopener,noreferrer');");
  });

  it('opens official Foglio destinations before any application intent or apply analytics', () => {
    const source = readFileSync(resolve(root, 'components/community/JobBoard.tsx'), 'utf8');
    const handleStart = source.indexOf('const handleApply = (job: JobListing');
    const noticeBranch = source.indexOf("if (action.kind !== 'application')", handleStart);
    const intentCall = source.indexOf('recordJobApplicationIntent(job, surface)', handleStart);
    const applySignals = source.indexOf('trackPublisherApplySignals(job, surface)', handleStart);
    expect(source).toContain('const action = resolveJobActionDestination(job);');
    expect(source).toContain("window.open(action.href, '_blank', 'noopener,noreferrer');");
    expect(noticeBranch).toBeGreaterThan(handleStart);
    expect(intentCall).toBeGreaterThan(noticeBranch);
    expect(applySignals).toBeGreaterThan(noticeBranch);
    expect(source).toContain('const selectedJobActionLabel = jobActionLabel(');
  });

  it('keeps the static job-detail emitters on the same typed applyUrl chain', () => {
    const plugin = readFileSync(resolve(root, 'build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');
    const context = readFileSync(resolve(root, 'build-plugins/shared/jobDetailHtml/context.ts'), 'utf8');
    const mobileBlock = readFileSync(resolve(root, 'build-plugins/shared/jobDetailHtml/mobileActionBlock.ts'), 'utf8');
    expect(plugin).toContain('applyUrl: job.applyUrl,');
    expect(plugin).toContain('resolveJobActionDestination(job, canonicalUrl, jobsSeoReuseBuildNow)');
    expect(plugin).toContain("jobAction.kind === 'application'");
    expect(context).toContain('readonly applyUrl?: string;');
    expect(mobileBlock).toContain('resolveJobActionDestination(job, canonicalUrl, now)');
    expect(plugin).not.toContain('const referralUrl = (raw: string, job: any): string =>');
  });
});
