import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';

export function verifyLandscapeOgPublishAssets(root, { sourceRunId, sourceRunAttempt, sourceSha }) {
  const directory = path.join(root, 'dist/og/jobs-landscape');
  const receiptPath = path.join(root, '.cache/job-og-landscape-publish.json');
  if (!existsSync(directory) && !existsSync(receiptPath)) return 0;

  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  if (!sourceRunId || !sourceRunAttempt || !sourceSha
    || receipt.sourceRunId !== sourceRunId || receipt.sourceRunAttempt !== sourceRunAttempt
    || receipt.sourceSha !== sourceSha) {
    throw new Error('Landscape OG assets do not belong to the selected publish source.');
  }
  const files = receipt.files;
  const assets = readdirSync(directory, { withFileTypes: true });
  if (!files || Array.isArray(files) || !Object.hasOwn(files, 'archive-landing-card.webp')
    || assets.length < 2 || assets.length !== Object.keys(files).length) {
    throw new Error('Landscape OG publish inventory does not match the build receipt.');
  }
  for (const asset of assets) {
    const name = asset.name;
    const expected = Object.hasOwn(files, name) && files[name];
    if (!asset.isFile() || !expected || !/^[a-z0-9][a-z0-9._-]*\.webp$/iu.test(name)) {
      throw new Error(`Uncertified landscape OG publish asset: ${name}`);
    }
    const bytes = readFileSync(path.join(directory, name));
    if (bytes.length !== expected.bytes || createHash('sha256').update(bytes).digest('hex') !== expected.sha256) {
      throw new Error(`Landscape OG publish bytes differ from the build receipt: ${name}`);
    }
  }
  return assets.length;
}

if (isInvokedDirectly(import.meta.url)) {
  const count = verifyLandscapeOgPublishAssets(process.cwd(), {
    sourceRunId: process.env.EXPECTED_SOURCE_RUN_ID,
    sourceRunAttempt: process.env.EXPECTED_SOURCE_RUN_ATTEMPT,
    sourceSha: process.env.EXPECTED_SOURCE_SHA,
  });
  console.log(`[landscape-og] certified publish assets=${count}`);
}
