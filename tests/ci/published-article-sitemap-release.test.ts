import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  fetchPublishedArticleSitemapRelease,
  PUBLISHED_ARTICLE_SITEMAP_ARTIFACTS,
  validatePublishedArticleSitemapRelease,
  writePublishedArticleSitemapFixture,
} from '../../scripts/lib/published-article-sitemap-release.mjs';

const COMMIT = 'a'.repeat(40);
const BASE = 'https://articles.example.test/api';
const temporaryDirectories = new Set();

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function fixture({ slugsCommit = COMMIT } = {}) {
  const artifacts = {
    'slugs.json': Buffer.from(JSON.stringify({
      commit: slugsCommit,
      blog: { example: { it: 'esempio', en: 'example', de: 'beispiel', fr: 'exemple' } },
      swiss: { vote: { it: 'voto', en: 'vote', de: 'abstimmung', fr: 'votation' } },
    })),
    'sitemap-blog.xml': Buffer.from('<urlset><url><loc>https://example.test/blog/esempio/</loc></url></urlset>'),
    'sitemap-blog-ch.xml': Buffer.from('<urlset><url><loc>https://example.test/swiss/voto/</loc></url></urlset>'),
  };
  const manifest = {
    commit: COMMIT,
    generatedAt: '2026-12-27T00:00:00.000Z',
    files: Object.fromEntries(PUBLISHED_ARTICLE_SITEMAP_ARTIFACTS.map((name) => [name, artifacts[name].byteLength])),
    fileHashes: Object.fromEntries(PUBLISHED_ARTICLE_SITEMAP_ARTIFACTS.map((name) => [name, sha256(artifacts[name])])),
  };
  return { artifacts, manifest, manifestRaw: Buffer.from(JSON.stringify(manifest)) };
}

function makeResponse(bytes) {
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

afterEach(async () => {
  await Promise.all([...temporaryDirectories].map((directory) => fs.rm(directory, { recursive: true, force: true })));
  temporaryDirectories.clear();
});

describe('published article sitemap release digest', () => {
  it('accepts a manifest-pinned slug registry and both sitemap artifacts', () => {
    const sample = fixture();

    const release = validatePublishedArticleSitemapRelease({
      manifestRaw: sample.manifestRaw,
      artifactBytes: sample.artifacts,
    });

    expect(release.manifest.commit).toBe(COMMIT);
    expect(release.slugDocument.blog.example).toEqual({
      it: 'esempio', en: 'example', de: 'beispiel', fr: 'exemple',
    });
  });

  it('rejects a slug projection from another corpus commit', () => {
    const sample = fixture({ slugsCommit: 'b'.repeat(40) });

    expect(() => validatePublishedArticleSitemapRelease({
      manifestRaw: sample.manifestRaw,
      artifactBytes: sample.artifacts,
    })).toThrow(/does not match manifest commit/u);
  });

  it('rejects artifact byte-count and SHA-256 drift independently', () => {
    const sample = fixture();
    const wrongLength = { ...sample.artifacts, 'sitemap-blog.xml': Buffer.from('short') };
    expect(() => validatePublishedArticleSitemapRelease({
      manifestRaw: sample.manifestRaw,
      artifactBytes: wrongLength,
    })).toThrow(/byte length/u);

    const wrongHashManifest = {
      ...sample.manifest,
      fileHashes: { ...sample.manifest.fileHashes, 'sitemap-blog-ch.xml': '0'.repeat(64) },
    };
    expect(() => validatePublishedArticleSitemapRelease({
      manifestRaw: Buffer.from(JSON.stringify(wrongHashManifest)),
      artifactBytes: sample.artifacts,
    })).toThrow(/SHA-256/u);
  });

  it('re-reads the manifest and retries once when the published release moves', async () => {
    const first = fixture();
    const nextCommit = 'b'.repeat(40);
    const second = fixture({ slugsCommit: nextCommit });
    second.manifest.commit = nextCommit;
    second.manifestRaw = Buffer.from(JSON.stringify(second.manifest));

    let manifestReads = 0;
    const fetchImpl = async (url) => {
      if (url.endsWith('/manifest.json')) {
        manifestReads += 1;
        if (manifestReads === 1) return makeResponse(first.manifestRaw);
        if (manifestReads === 2) return makeResponse(second.manifestRaw);
        if (manifestReads === 3) return makeResponse(second.manifestRaw);
        return makeResponse(second.manifestRaw);
      }
      const name = url.slice(BASE.length + 1);
      return makeResponse(second.artifacts[name]);
    };

    const release = await fetchPublishedArticleSitemapRelease({ apiBase: BASE, fetchImpl, maxAttempts: 2 });

    expect(release.manifest.commit).toBe(nextCommit);
    expect(manifestReads).toBe(4);
  });

  it('writes only the verified release artifacts into the requested fixture directory', async () => {
    const sample = fixture();
    const release = validatePublishedArticleSitemapRelease({
      manifestRaw: sample.manifestRaw,
      artifactBytes: sample.artifacts,
    });
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'published-sitemap-'));
    temporaryDirectories.add(directory);

    await writePublishedArticleSitemapFixture({ ...release, manifestRaw: sample.manifestRaw }, directory);

    expect(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8')).toBe(sample.manifestRaw.toString('utf8'));
    for (const name of PUBLISHED_ARTICLE_SITEMAP_ARTIFACTS) {
      expect(await fs.readFile(path.join(directory, name))).toEqual(sample.artifacts[name]);
    }
  });
});
