#!/usr/bin/env node

import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  createFacebookEventOgJpeg,
  facebookEventWebpSourceUrl,
  fetchImageBytesWithRetry,
  facebookEventOgJpegKey,
  FACEBOOK_EVENT_OG_MAX_BYTES,
  isFacebookEventOgJpeg,
  readImageResponseWithLimit,
} from './lib/facebook-event-og-image.mjs';
import { MAX_PURGE_PROPAGATION_MS, MAX_TARGETED_FILES } from './lib/cf-purge-limits.mjs';
import { CDN_ASSET_ORIGIN } from '../build-plugins/shared/cdnAssetOffloadRx.mjs';
import {
  validateEventImageRegistryForPublishedEvents,
  validateGeneratedImageRecordWithRegistry,
} from '../packages/articles/engine/shared/generatedImageRegistry.mjs';

function argument(name, fallback = '') {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] || fallback : fallback;
}

const registryPath = path.resolve(argument('--registry', 'data/event-image-library.json'));
const assetDir = path.resolve(argument('--asset-dir', '.cache/event-image-library'));
const beforeRegistryPath = process.argv.includes('--before-registry')
  ? path.resolve(argument('--before-registry'))
  : null;
const uploader = path.resolve('scripts/lib/upload-cdn-file.sh');
const cacheControl = argument('--cache-control', 'public, max-age=31536000, immutable');
const R2_CHECK_TIMEOUT_MS = 30_000;
const R2_UPLOAD_TIMEOUT_MS = 60_000;
const CDN_IMAGE_TIMEOUT_MS = 30_000;
const CF_CACHE_PURGE_TIMEOUT_MS = 90_000;
const CF_CACHE_PURGE_SETTLE_MS = MAX_PURGE_PROPAGATION_MS;
const cachePurger = path.resolve('scripts/cf-purge-cache.mjs');

function cdnKey(record) {
  return `images/events/library/${record.assetId}.webp`;
}

function facebookJpegKey(record) {
  return facebookEventOgJpegKey(record.imageUrl, record.sha256);
}

function remoteObjectExists(key) {
  const result = spawnSync('bash', [uploader, '--check', key], {
    encoding: 'utf8',
    timeout: R2_CHECK_TIMEOUT_MS,
    maxBuffer: 1024 * 1024,
  });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  if (output.includes('✅ exists')) return true;
  if (output.includes('❌ missing')) return false;
  console.error(`${key}: CDN existence check was indeterminate; scheduling a defensive upload`);
  return null;
}

async function verifiedWebpBytes(record, registry, assetDir) {
  const localFile = path.join(assetDir, `${record.assetId}.webp`);
  let bytes;
  if (fs.existsSync(localFile)) {
    bytes = fs.readFileSync(localFile);
  } else {
    const sourceUrl = facebookEventWebpSourceUrl(CDN_ASSET_ORIGIN, record.imageUrl, record.sha256);
    if (!sourceUrl) throw new Error('registered WebP source URL or SHA-256 is invalid');
    bytes = await fetchImageBytesWithRetry(sourceUrl, {
      label: 'WebP',
      maxBytes: record.bytes,
      contentType: 'image/webp',
      timeoutMs: CDN_IMAGE_TIMEOUT_MS,
    });
  }

  if (bytes.byteLength !== record.bytes || crypto.createHash('sha256').update(bytes).digest('hex') !== record.sha256) {
    throw new Error('WebP source bytes do not match the validated image registry');
  }
  const validation = validateGeneratedImageRecordWithRegistry(record, registry);
  if (!validation.valid) throw new Error(`image registry validation failed: ${validation.errors.join(', ')}`);
  return bytes;
}

function purgeUploadedFacebookJpegs(records) {
  if (!records.length) return;
  if (!process.env.CF_API_TOKEN) {
    throw new Error('CF_API_TOKEN is required to purge cached 404s for newly uploaded Facebook JPEGs');
  }

  for (let offset = 0; offset < records.length; offset += MAX_TARGETED_FILES) {
    const urls = records
      .slice(offset, offset + MAX_TARGETED_FILES)
      .map((record) => `${CDN_ASSET_ORIGIN}/${facebookJpegKey(record)}`);
    const result = spawnSync(process.execPath, [cachePurger, `--files=${urls.join(',')}`], {
      encoding: 'utf8',
      timeout: CF_CACHE_PURGE_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    const output = `${result.stdout || ''}${result.stderr || ''}`;
    if (result.error || result.status !== 0 || !output.includes('✅ Cloudflare edge cache purged for')) {
      throw new Error(output.trim().split('\n').slice(-1)[0] || 'Cloudflare did not confirm the targeted event JPEG cache purge');
    }
  }
}

async function inspectFacebookJpeg(record) {
  let response;
  let signal;
  try {
    const key = facebookJpegKey(record);
    if (!key) return { valid: false, kind: 'invalid', reason: 'registered WebP URL or SHA-256 is invalid' };
    signal = AbortSignal.timeout(CDN_IMAGE_TIMEOUT_MS);
    response = await fetch(`${CDN_ASSET_ORIGIN}/${key}`, {
      redirect: 'error',
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return {
        valid: false,
        kind: response.status === 404 ? 'missing' : 'unavailable',
        reason: `HTTP ${response.status}`,
      };
    }
    const contentType = String(response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
    if (contentType !== 'image/jpeg') {
      await response.body?.cancel().catch(() => {});
      return {
        valid: false,
        kind: 'invalid',
        reason: `content-type ${contentType || '<missing>'}`,
      };
    }
    let bytes;
    try {
      bytes = await readImageResponseWithLimit(response, FACEBOOK_EVENT_OG_MAX_BYTES, 'Facebook JPEG derivative', signal);
    } catch (error) {
      return {
        valid: false,
        kind: 'invalid',
        reason: error instanceof Error ? error.message : String(error),
      };
    }
    if (!await isFacebookEventOgJpeg(bytes)) {
      return { valid: false, kind: 'invalid', reason: 'image is not a 1200×675 JPEG' };
    }
    return { valid: true, kind: 'valid', reason: '' };
  } catch (error) {
    await response?.body?.cancel().catch(() => {});
    return {
      valid: false,
      kind: 'unavailable',
      reason: `request failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

async function waitForFacebookJpeg(record) {
  let result = { valid: false, kind: 'unavailable', reason: 'no verification attempt completed' };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    result = await inspectFacebookJpeg(record);
    if (result.valid) return result;
    if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 750 * (attempt + 1)));
  }
  return result;
}

async function ensureFacebookOgJpegs(assets, registry, assetDir) {
  // `finally` handles ordinary exits; if a hosted runner is force-cancelled,
  // its ephemeral OS temp directory is discarded with the runner instance.
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'event-facebook-og-'));
  let present = 0;
  let uploaded = 0;
  let missing = 0;
  let invalidOrUnavailable = 0;
  let failed = 0;
  const uploadedRecords = [];
  try {
    for (const record of assets) {
      const validation = validateGeneratedImageRecordWithRegistry(record, registry);
      if (!validation.valid) {
        failed += 1;
        process.exitCode = 1;
        console.error(`${record?.assetId || '<unknown>'}: cannot publish Facebook preview derivative: ${validation.errors.join(', ')}`);
        continue;
      }

      const key = facebookJpegKey(record);
      if (!key) {
        failed += 1;
        process.exitCode = 1;
        console.error(`${record.assetId}: cannot build versioned Facebook JPEG key from the registry record`);
        continue;
      }
      const existingJpeg = await inspectFacebookJpeg(record);
      if (existingJpeg.valid) {
        present += 1;
        continue;
      }
      if (existingJpeg.kind === 'missing') missing += 1;
      else {
        invalidOrUnavailable += 1;
        console.error(`${record.assetId}: existing Facebook preview needs repair (${existingJpeg.reason}).`);
      }

      try {
        const webp = await verifiedWebpBytes(record, registry, assetDir);
        const jpeg = await createFacebookEventOgJpeg(webp);
        const localJpeg = path.join(tempDir, `${record.assetId}.jpg`);
        fs.writeFileSync(localJpeg, jpeg);
        const result = spawnSync('bash', [uploader, localJpeg, key, cacheControl], {
          encoding: 'utf8',
          timeout: R2_UPLOAD_TIMEOUT_MS,
          maxBuffer: 1024 * 1024,
        });
        const output = `${result.stdout || ''}${result.stderr || ''}`;
        if (result.error || result.status !== 0 || !output.includes('✅ uploaded')) {
          throw new Error(output.trim().split('\n').slice(-1)[0] || 'R2 upload did not report success');
        }
        uploadedRecords.push(record);
      } catch (error) {
        failed += 1;
        process.exitCode = 1;
        console.error(`${record.assetId}: Facebook JPEG derivative failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    if (uploadedRecords.length) {
      let purgeSucceeded = false;
      try {
        // The pre-upload probe can leave a negative CDN cache entry. Purge all
        // newly written immutable URLs as a batch before the public read-back.
        purgeUploadedFacebookJpegs(uploadedRecords);
        // Cloudflare documents propagation across edge PoPs as best-effort;
        // wait its bounded ceiling once, rather than re-caching a 404 in a loop.
        await new Promise((resolve) => setTimeout(resolve, CF_CACHE_PURGE_SETTLE_MS));
        purgeSucceeded = true;
      } catch (error) {
        failed += uploadedRecords.length;
        process.exitCode = 1;
        console.error(`Facebook JPEG cache purge failed: ${error instanceof Error ? error.message : String(error)}`);
      }

      if (purgeSucceeded) {
        for (const record of uploadedRecords) {
          const verifiedUpload = await waitForFacebookJpeg(record);
          if (!verifiedUpload.valid) {
            failed += 1;
            process.exitCode = 1;
            console.error(`${record.assetId}: uploaded Facebook JPEG is not publicly available as a 1200×675 image/jpeg (${verifiedUpload.reason})`);
            continue;
          }
          uploaded += 1;
        }
      }
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  console.error(`Facebook event OG JPEGs: ${present} verified, ${missing} missing, ${invalidOrUnavailable} invalid/unavailable, ${uploaded} uploaded, ${failed} failed.`);
}

if (!fs.existsSync(registryPath)) {
  console.error(`Registry not found: ${registryPath}`);
  process.exit(2);
}
const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
const assets = Array.isArray(registry.assets) ? registry.assets : [];
if (!assets.length) {
  console.error('Registry contains no assets; nothing to upload.');
  process.exit(2);
}
// The event builder replaces stale, unreferenced licensed-photo records before
// publication. Keep the uploader aligned with that event-specific contract;
// each asset selected for upload is still checked strictly below.
const registryValidation = validateEventImageRegistryForPublishedEvents([], registry);
if (!registryValidation.valid) {
  console.error(`Invalid event image registry: ${registryValidation.errors.join('; ')}`);
  process.exit(1);
}

let uploaded = 0;
let previousById = new Map();
if (beforeRegistryPath) {
  if (!fs.existsSync(beforeRegistryPath)) {
    console.error(`Previous registry not found: ${beforeRegistryPath}`);
    process.exit(2);
  }
  const previous = JSON.parse(fs.readFileSync(beforeRegistryPath, 'utf8'));
  previousById = new Map((Array.isArray(previous.assets) ? previous.assets : []).map((record) => [record?.assetId, record]));
}
const assetsToUpload = beforeRegistryPath
  ? assets.filter((record) => {
    const previous = previousById.get(record?.assetId);
    if (!previous || previous.sha256 !== record.sha256) return true;
    const key = cdnKey(record);
    const exists = remoteObjectExists(key);
    if (exists === true) return false;
    if (exists === false) console.error(`${record.assetId}: CDN object is missing; scheduling a repair upload`);
    return true;
  })
  : assets;

for (const record of assetsToUpload) {
  const validation = validateGeneratedImageRecordWithRegistry(record, registry);
  if (!validation.valid) {
    console.error(`${record?.assetId || '<unknown>'}: invalid registry record: ${validation.errors.join('; ')}`);
    process.exitCode = 1;
    continue;
  }
  const localFile = path.join(assetDir, `${record.assetId}.webp`);
  if (!fs.existsSync(localFile)) {
    console.error(`${record.assetId}: generated file missing at ${localFile}`);
    process.exitCode = 1;
    continue;
  }
  const localBytes = fs.readFileSync(localFile);
  const localSha256 = crypto.createHash('sha256').update(localBytes).digest('hex');
  if (localBytes.byteLength !== record.bytes || localSha256 !== record.sha256) {
    console.error(`${record.assetId}: local bytes do not match the registry sha256/size`);
    process.exitCode = 1;
    continue;
  }
  const key = cdnKey(record);
  const result = spawnSync('bash', [uploader, localFile, key, cacheControl], {
    encoding: 'utf8',
    timeout: R2_UPLOAD_TIMEOUT_MS,
    maxBuffer: 1024 * 1024,
  });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  if (result.error || result.status !== 0 || !output.includes('✅ uploaded')) {
    console.error(`${record.assetId}: CDN upload did not report success`);
    process.exitCode = 1;
    continue;
  }
  uploaded += 1;
}
console.error(`Uploaded ${uploaded}/${assetsToUpload.length} event-library asset(s) to images/events/library/.`);
await ensureFacebookOgJpegs(assets, registry, assetDir);
if (process.exitCode) process.exit(process.exitCode);
