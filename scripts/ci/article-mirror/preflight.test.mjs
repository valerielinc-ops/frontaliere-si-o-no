import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { publicReleaseApproval, validateReleaseApproval } from './release-approval.mjs';

function publicationApproval() {
  const now = Date.now();
  return {
    sourceRepo: 'labadmin/frontaliere-articles',
    commit: 'a'.repeat(40),
    releaseId: 'b'.repeat(64),
    manifestSha256: 'c'.repeat(64),
    archiveSha256: 'd'.repeat(64),
    use: 'release',
    distribution: 'approved-public-projection',
    approvedAtMs: now - 60_000,
    expiresAtMs: now + 60_000,
  };
}

test('exports only the independently approved public fields', () => {
  const expected = publicationApproval();
  assert.deepEqual(publicReleaseApproval({ ...expected, internalField: 'private value' }), expected);
});

test('rejects historical, expired, future, and unapproved distribution receipts', () => {
  const approval = publicationApproval();
  for (const patch of [
    { use: 'fixture' },
    { expiresAtMs: Date.now() - 1 },
    { approvedAtMs: Date.now() + 60_000 },
    { distribution: 'private' },
    { sourceRepo: 'unrelated/articles' },
  ]) {
    assert.throws(() => validateReleaseApproval({ ...approval, ...patch }));
  }
});

test('required SSG mirror is fail closed when its directory is missing', async () => {
  process.env.ARTICLE_LINKS_REQUIRED = '1';
  delete process.env.ARTICLE_LINKS_API_DIR;
  const source = pathToFileURL(resolve('build-plugins/shared/publishedArticleLinkIndex.ts')).href;
  const { loadArticleLinkIndex } = await import(source);
  assert.throws(() => loadArticleLinkIndex(), /Required article link mirror is absent/);
});
