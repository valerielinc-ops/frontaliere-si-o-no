/**
 * New slugs never carry a double-encoded punctuation entity (`amp-8217`); a slug
 * a job already serves is never changed by it. Synthetic jobs; every file stays
 * under the OS temporary directory.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath.ts';
import { hardenJobLocaleFields } from '../scripts/lib/dedicated-crawler-common.mjs';
import { stripEntityArtifactTokens } from '../scripts/lib/entity-artifact-slug.mjs';
import { decodeHtmlEntitiesDeep, slugify, slugifyDecoded } from '../scripts/lib/slugify.mjs';

const ARTIFACT_SLUG = 'synthetic-clerk-d-amp-8217-interni-synthetic-employer-sampletown';
const CLEAN_SLUG = 'synthetic-clerk-d-interni-synthetic-employer-sampletown';
const DESCRIPTION = [
  'Synthetic fixture text used to exercise slug preservation behavior.',
  'It describes an example role at an example employer in a fictional location.',
  'No production record, route, metric, or personal information is represented.',
].join(' ');

function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString();
}

function artifactJob(overrides: Record<string, unknown> = {}) {
  return {
    id: 'synthetic-entity-0001',
    slug: ARTIFACT_SLUG,
    slugByLocale: { it: ARTIFACT_SLUG },
    company: 'Synthetic Employer',
    companyKey: 'synthetic-employer',
    title: 'Synthetic Clerk d&amp;#8217;Interni',
    titleByLocale: { it: 'Synthetic Clerk d&amp;#8217;Interni' },
    description: DESCRIPTION,
    descriptionByLocale: { it: DESCRIPTION },
    location: 'Sampletown',
    addressLocality: 'Sampletown',
    canton: 'TI',
    sourceLang: 'it',
    url: 'https://example.invalid/synthetic-entity/0001',
    crawledAt: daysAgo(1),
    datePosted: daysAgo(10),
    ...overrides,
  };
}

const tmpFiles: string[] = [];
let seq = 0;
const previousRegistryOverride = process.env.SLUG_REGISTRY_PATH_OVERRIDE;
const previousLedgerOverride = process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
afterEach(() => {
  for (const file of tmpFiles.splice(0)) fs.rmSync(file, { recursive: true, force: true });
  if (previousRegistryOverride === undefined) delete process.env.SLUG_REGISTRY_PATH_OVERRIDE;
  else process.env.SLUG_REGISTRY_PATH_OVERRIDE = previousRegistryOverride;
  if (previousLedgerOverride === undefined) delete process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
  else process.env.URL_FIRST_SEEN_PATH_OVERRIDE = previousLedgerOverride;
});

/** `entries` null leaves the ledger absent from the checkout. */
function useLedger(entries: Record<string, string> | null) {
  const ledgerPath = path.join(os.tmpdir(), `entity-slug-ledger-${process.pid}-${seq++}.json`);
  if (entries) {
    fs.writeFileSync(ledgerPath, JSON.stringify(entries), 'utf8');
    tmpFiles.push(ledgerPath);
  }
  process.env.URL_FIRST_SEEN_PATH_OVERRIDE = ledgerPath;
}

function harden(jobs: object[]) {
  const registryPath = path.join(os.tmpdir(), `entity-slug-registry-${process.pid}-${seq++}.json`);
  fs.writeFileSync(registryPath, '{}', 'utf8');
  tmpFiles.push(registryPath);
  process.env.SLUG_REGISTRY_PATH_OVERRIDE = registryPath;
  const jobsPath = path.join(os.tmpdir(), `entity-slug-jobs-${process.pid}-${seq++}.json`);
  tmpFiles.push(jobsPath);
  fs.writeFileSync(jobsPath, JSON.stringify(jobs), 'utf8');
  hardenJobLocaleFields({ dataJobsPath: jobsPath });
  return JSON.parse(fs.readFileSync(jobsPath, 'utf8'));
}

function servedPath(job: object, slug: string): string {
  return buildCanonicalJobDetailPath('it', job, slug).replace(/\/$/, '');
}

describe('entity decoding before slugify', () => {
  it('decodes a double-encoded apostrophe and drops the entity tokens', () => {
    expect(decodeHtmlEntitiesDeep('d&amp;#8217;Interni')).toBe('d’Interni');
    expect(slugifyDecoded('Synthetic Clerk d&amp;#8217;Interni')).toBe('synthetic-clerk-d-interni');
    expect(slugifyDecoded('Synthetic Clerk d&amp;#8217;Interni')).not.toContain('amp-8217');
    expect(slugifyDecoded('Muratore &amp;#8211; Genio civile')).toBe('muratore-genio-civile');
    expect(slugifyDecoded('Muratore &amp;amp;#8211; Genio civile')).toBe('muratore-genio-civile');
  });

  it('leaves plain text, a real ampersand and unknown references alone', () => {
    expect(slugifyDecoded('R&D Engineer')).toBe(slugify('R&D Engineer'));
    expect(decodeHtmlEntitiesDeep('A &unknown; B')).toBe('A &unknown; B');
    expect(decodeHtmlEntitiesDeep('A &amp;copy; B')).toBe('A \u00a9 B');
    expect(decodeHtmlEntitiesDeep('d&#08217;x &amp;#00039;')).toBe('d\u2019x \'');
    expect(decodeHtmlEntitiesDeep('A &#0; B')).toBe('A &#0; B');
  });

  it('keeps slugify itself unchanged, so a served slug re-derived from a raw title stays', () => {
    expect(slugify('Synthetic Clerk d&amp;#8217;Interni')).toBe('synthetic-clerk-d-amp-8217-interni');
  });

  it('strips only the amp-reference tokens that decode to punctuation', () => {
    expect(stripEntityArtifactTokens(ARTIFACT_SLUG)).toBe(CLEAN_SLUG);
    expect(stripEntityArtifactTokens('synthetic-clerk-amp-8211-civile-synthetic-employer')).toBe(
      'synthetic-clerk-civile-synthetic-employer',
    );
    expect(stripEntityArtifactTokens('synthetic-r-amp-d-engineer')).toBe('synthetic-r-amp-d-engineer');
    expect(stripEntityArtifactTokens('synthetic-assistant-amp-80-consultation')).toBe(
      'synthetic-assistant-amp-80-consultation',
    );
    expect(stripEntityArtifactTokens('')).toBe('');
  });
});

describe('hardenJobLocaleFields and entity slugs', () => {
  it('gives a never-served slug the entity-free form', () => {
    const job = artifactJob();
    useLedger({ [servedPath(job, 'synthetic-unrelated-role')]: daysAgo(30).slice(0, 10) });
    const [after] = harden([job]);
    expect(after.slugByLocale.it).toBe(CLEAN_SLUG);
    expect(after.slug).toBe(CLEAN_SLUG);
  });

  it('leaves a served slug containing amp-8217 exactly as it is', () => {
    const job = artifactJob();
    useLedger({ [servedPath(job, ARTIFACT_SLUG)]: daysAgo(60).slice(0, 10) });
    const [after] = harden([job]);
    expect(after.slugByLocale.it).toBe(ARTIFACT_SLUG);
    expect(after.slug).toBe(ARTIFACT_SLUG);
  });

  it('leaves the slug alone when the checkout has no ledger', () => {
    useLedger(null);
    const [after] = harden([artifactJob()]);
    expect(after.slugByLocale.it).toBe(ARTIFACT_SLUG);
    expect(after.slug).toBe(ARTIFACT_SLUG);
  });

  it('does not touch a legitimate ampersand slug', () => {
    const slug = 'synthetic-r-amp-d-engineer-synthetic-employer-sampletown';
    const job = artifactJob({ slug, slugByLocale: { it: slug }, title: 'Synthetic R&D Engineer', titleByLocale: { it: 'Synthetic R&D Engineer' } });
    useLedger({ [servedPath(job, 'synthetic-unrelated-role')]: daysAgo(30).slice(0, 10) });
    const [after] = harden([job]);
    expect(after.slugByLocale.it).toBe(slug);
  });
});
