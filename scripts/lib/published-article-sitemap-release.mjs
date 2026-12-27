import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { ARTICLES_API_BASE } from './articles-api-base.mjs';
import { normalizeCommit } from './articles-sync-pin.mjs';

export const PUBLISHED_ARTICLE_SITEMAP_ARTIFACTS = Object.freeze([
  'slugs.json',
  'sitemap-blog.xml',
  'sitemap-blog-ch.xml',
]);

const DEFAULT_FETCH_TIMEOUT_MS = 30_000;
const SHA256_RE = /^[a-f0-9]{64}$/u;

function requireRecord(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return value;
}

function parseManifest(raw) {
  let manifest;
  try {
    manifest = JSON.parse(Buffer.from(raw).toString('utf8'));
  } catch (error) {
    throw new Error(`published article manifest is invalid JSON: ${error.message}`);
  }

  requireRecord(manifest, 'published article manifest');
  const commit = normalizeCommit(manifest.commit);
  if (!commit || commit !== manifest.commit) {
    throw new Error('published article manifest must contain a lowercase 40-character commit SHA');
  }

  const files = requireRecord(manifest.files, 'published article manifest files');
  const fileHashes = requireRecord(manifest.fileHashes, 'published article manifest fileHashes');
  for (const name of PUBLISHED_ARTICLE_SITEMAP_ARTIFACTS) {
    if (!Number.isSafeInteger(files[name]) || files[name] <= 0) {
      throw new Error(`published article manifest has no positive byte count for ${name}`);
    }
    if (typeof fileHashes[name] !== 'string' || !SHA256_RE.test(fileHashes[name])) {
      throw new Error(`published article manifest has no SHA-256 digest for ${name}`);
    }
  }

  return manifest;
}

function parseSlugDocument(raw, expectedCommit) {
  let slugDocument;
  try {
    slugDocument = JSON.parse(Buffer.from(raw).toString('utf8'));
  } catch (error) {
    throw new Error(`published slugs.json is invalid JSON: ${error.message}`);
  }
  requireRecord(slugDocument, 'published slugs.json');
  if (slugDocument.commit !== expectedCommit) {
    throw new Error(
      `published slugs.json commit ${JSON.stringify(slugDocument.commit)} `
      + `does not match manifest commit ${expectedCommit}`,
    );
  }
  requireRecord(slugDocument.blog, 'published slugs.json blog');
  requireRecord(slugDocument.swiss, 'published slugs.json swiss');
  return slugDocument;
}

function normalizeArtifactBytes(artifactBytes) {
  const source = requireRecord(artifactBytes, 'published article sitemap artifacts');
  const normalized = new Map();
  for (const name of PUBLISHED_ARTICLE_SITEMAP_ARTIFACTS) {
    const bytes = source[name];
    if (Buffer.isBuffer(bytes)) {
      normalized.set(name, bytes);
    } else if (bytes instanceof Uint8Array) {
      normalized.set(name, Buffer.from(bytes));
    } else if (typeof bytes === 'string') {
      normalized.set(name, Buffer.from(bytes, 'utf8'));
    } else {
      throw new Error(`published article sitemap artifact ${name} is missing bytes`);
    }
  }
  return normalized;
}

export function validatePublishedArticleSitemapRelease({ manifestRaw, artifactBytes }) {
  const manifest = parseManifest(manifestRaw);
  const bytesByName = normalizeArtifactBytes(artifactBytes);

  for (const name of PUBLISHED_ARTICLE_SITEMAP_ARTIFACTS) {
    const bytes = bytesByName.get(name);
    const expectedBytes = manifest.files[name];
    if (bytes.byteLength !== expectedBytes) {
      throw new Error(
        `${name} byte length ${bytes.byteLength} does not match manifest value ${expectedBytes}`,
      );
    }
    const actualHash = createHash('sha256').update(bytes).digest('hex');
    if (actualHash !== manifest.fileHashes[name]) {
      throw new Error(`${name} SHA-256 ${actualHash} does not match the published manifest`);
    }
  }

  const slugDocument = parseSlugDocument(bytesByName.get('slugs.json'), manifest.commit);
  return { manifest, slugDocument, bytesByName };
}

async function fetchBytes(fetchImpl, url, timeoutMs) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    throw new Error(`GET ${url} returned HTTP ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

function sameManifestRelease(before, after) {
  if (before.commit !== after.commit) return false;
  return PUBLISHED_ARTICLE_SITEMAP_ARTIFACTS.every((name) => (
    before.files[name] === after.files[name]
    && before.fileHashes[name] === after.fileHashes[name]
  ));
}

export async function fetchPublishedArticleSitemapRelease({
  apiBase = ARTICLES_API_BASE,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  maxAttempts = 3,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('a fetch implementation is required');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error('timeoutMs must be a positive safe integer');
  }
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts <= 0) {
    throw new Error('maxAttempts must be a positive safe integer');
  }

  const base = String(apiBase).replace(/\/+$/u, '');
  if (!/^https?:\/\//u.test(base)) throw new Error('article API base must be an HTTP(S) URL');

  let lastMovedCommit = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const manifestUrl = `${base}/manifest.json`;
    const initialManifestRaw = await fetchBytes(fetchImpl, manifestUrl, timeoutMs);
    const initialManifest = parseManifest(initialManifestRaw);

    const artifactPairs = await Promise.all(PUBLISHED_ARTICLE_SITEMAP_ARTIFACTS.map(async (name) => (
      [name, await fetchBytes(fetchImpl, `${base}/${name}`, timeoutMs)]
    )));
    const artifactBytes = Object.fromEntries(artifactPairs);

    const finalManifestRaw = await fetchBytes(fetchImpl, manifestUrl, timeoutMs);
    const finalManifest = parseManifest(finalManifestRaw);
    if (!sameManifestRelease(initialManifest, finalManifest)) {
      lastMovedCommit = `${initialManifest.commit} → ${finalManifest.commit}`;
      continue;
    }

    const release = validatePublishedArticleSitemapRelease({
      manifestRaw: initialManifestRaw,
      artifactBytes,
    });
    return { ...release, manifestRaw: initialManifestRaw };
  }

  throw new Error(
    `published article sitemap release moved during ${maxAttempts} bounded reads`
    + (lastMovedCommit ? ` (last observed ${lastMovedCommit})` : ''),
  );
}

export async function writePublishedArticleSitemapFixture(release, outputDirectory) {
  if (!release?.manifest || !(release.bytesByName instanceof Map)) {
    throw new Error('a validated published article sitemap release is required');
  }
  const destination = path.resolve(outputDirectory);
  await fs.mkdir(destination, { recursive: true });
  await fs.writeFile(path.join(destination, 'manifest.json'), release.manifestRaw);
  for (const name of PUBLISHED_ARTICLE_SITEMAP_ARTIFACTS) {
    await fs.writeFile(path.join(destination, name), release.bytesByName.get(name));
  }
  return destination;
}
