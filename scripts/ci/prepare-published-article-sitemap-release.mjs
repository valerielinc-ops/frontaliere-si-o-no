#!/usr/bin/env node
import path from 'node:path';
import { appendFile } from 'node:fs/promises';
import {
  fetchPublishedArticleSitemapRelease,
  writePublishedArticleSitemapFixture,
} from '../lib/published-article-sitemap-release.mjs';

function outputDirectory(args) {
  const index = args.indexOf('--output-dir');
  if (index < 0 || !args[index + 1]) {
    throw new Error('usage: node scripts/ci/prepare-published-article-sitemap-release.mjs --output-dir <path>');
  }
  return args[index + 1];
}

try {
  const destination = path.resolve(outputDirectory(process.argv.slice(2)));
  const checkoutRoot = `${path.resolve(process.cwd())}${path.sep}`;
  if (destination === path.resolve(process.cwd()) || destination.startsWith(checkoutRoot)) {
    throw new Error('fixture output must be outside the repository checkout');
  }
  const release = await fetchPublishedArticleSitemapRelease();
  await writePublishedArticleSitemapFixture(release, destination);
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `commit=${release.manifest.commit}\n`);
  }
  console.log(`[published-article-sitemap-release] verified commit ${release.manifest.commit} (${release.manifest.generatedAt ?? 'generatedAt unavailable'})`);
} catch (error) {
  console.error(`[published-article-sitemap-release] ${error.message}`);
  process.exitCode = 1;
}
