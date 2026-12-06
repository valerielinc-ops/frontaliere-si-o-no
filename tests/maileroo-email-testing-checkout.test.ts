import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { transitiveClosure } from '../scripts/ci/checkout-profile-analyzer.mjs';
import { pathsOutsideSparseRules } from '../scripts/ci/verify-checkout-profiles.mjs';

it('materializes the Maileroo runtime and npm manifests without the heavy datasets', async () => {
  const workflow = parse(readFileSync('.github/workflows/maileroo-email-testing.yml', 'utf8'));
  const checkout = workflow.jobs['email-testing'].steps.find(
    (step: { uses?: string }) => step.uses?.startsWith('actions/checkout@'),
  );
  expect(checkout.with['sparse-checkout-cone-mode']).toBe(false);
  expect(checkout.with.filter).toBeUndefined();

  const { metafile } = await build({
    entryPoints: ['scripts/load-rc-env.mjs', 'scripts/ci/maileroo-email-testing.mjs'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    outdir: 'maileroo-checkout-contract',
    write: false,
    metafile: true,
  });
  const workspaceManifests = execFileSync('git', [
    'ls-files', '-z', '--', ':(glob)packages/*/package.json',
  ], { encoding: 'utf8' }).split('\0').filter(Boolean);
  expect(workspaceManifests).toContain('packages/articles/package.json');

  const required = new Set([
    '.npmrc', 'package.json', 'package-lock.json', ...workspaceManifests,
    'functions/package.json',
    // The reminder job card reads the logo manifest at runtime.
    'data/company-logos-manifest.json',
    ...Object.keys(metafile.inputs),
  ]);
  const excluded = ['data/jobs/by-crawler/example.json', 'public/images/example.webp',
    'packages/articles/content/blog-body/example.md'];
  const patterns = checkout.with['sparse-checkout'].trim().split('\n');
  expect(pathsOutsideSparseRules(patterns, [...required])).toEqual([]);
  expect(pathsOutsideSparseRules(patterns, excluded)).toEqual(excluded);
});

it('keeps the slug helper import without following the crawler example in its comment', () => {
  const files = transitiveClosure(['scripts/lib/slugify.mjs'], { staticOnly: true })
    .map(({ rel }) => rel);
  expect(files).toContain('scripts/lib/slug-truncate.mjs');
  expect(files).not.toContain('scripts/lib/crawler-template.mjs');
});
