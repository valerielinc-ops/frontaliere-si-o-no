import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { renderJobDescriptionContent } from '../../build-plugins/shared/jobDescriptionContent';

const root = path.resolve(__dirname, '../..');
const policyPath = path.join(root, 'data/url-pruning-approved-patterns.json');
const jobsSeoPluginPath = path.join(root, 'build-plugins/jobsSeoPagesPlugin.ts');
const coreComposerPath = path.join(root, 'build-plugins/shared/expiredJobCoreHtml.ts');
const descriptionSerializerPath = path.join(root, 'build-plugins/shared/jobDescription/toHtml.ts');

describe('historical job page content policy', () => {
  it('never approves thinning for archived job URL classes', () => {
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as {
      patterns?: Array<{ urlClass?: string }>;
    };
    const historicalClasses = new Set(['previousSlug', 'soft-landing-expired']);
    const configuredHistoricalPatterns = (policy.patterns ?? [])
      .filter((pattern) => historicalClasses.has(String(pattern.urlClass)));

    expect(configuredHistoricalPatterns).toEqual([]);
  });

  // Owner contract 2026-10-29 supersedes the static preview from PR 10937:
  // every archived detail retains its full semantic source before hydration.
  it('keeps the archived description complete and ungated in static HTML', () => {
    const source = fs.readFileSync(jobsSeoPluginPath, 'utf8');
    const archivedDescription = `## Mansioni\n\n${'contenuto archiviato '.repeat(180)}\n\nCoda originale oltre il vecchio limite`;
    const rendered = renderJobDescriptionContent(archivedDescription, 'it');

    // The static page and the edge record share one composer of the job's text.
    const composer = fs.readFileSync(coreComposerPath, 'utf8');
    expect(source).toContain('staticBodyParts.push(...composeExpiredCore());');
    expect(composer).toContain('parts.push(renderJobDescriptionContent(input.jobDescription, locale, input.jobRequirements));');
    expect(source).not.toContain('descText.slice(0, 2000)');
    expect(rendered).toContain('Coda originale oltre il vecchio limite');
    expect(rendered).toContain('<h2>Mansioni</h2>');
    expect(rendered).not.toContain('job-auth-gate');
  });

  it('does not retain long archived descriptions in the shared HTML LRU', () => {
    const source = fs.readFileSync(descriptionSerializerPath, 'utf8');

    expect(source).toContain('const JOB_DESC_HTML_CACHE_MAX_INPUT_CHARS = 4_096;');
    expect(source).toContain('if (!cacheable) return result;');
  });
});
