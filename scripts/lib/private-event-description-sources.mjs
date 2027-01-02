/**
 * Admin-SDK-only store for the source descriptions that feed the rewrite queue.
 * The prefix is denied to Firebase clients in storage.rules; it is never part
 * of a build artifact, public dataset or CDN upload.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { privateEventsBucket } from './private-event-snapshots.mjs';

export const PRIVATE_EVENT_DESCRIPTION_STORAGE_PREFIX = 'private-event-description-sources/';
export const EVENT_DESCRIPTION_BACKLOG_OBJECT = `${PRIVATE_EVENT_DESCRIPTION_STORAGE_PREFIX}backlog.jsonl`;
export const EVENT_DESCRIPTION_BACKUP_OBJECT = `${PRIVATE_EVENT_DESCRIPTION_STORAGE_PREFIX}backlog-2026-12.jsonl`;

function storageStatusCode(error) {
  const code = error?.code ?? error?.statusCode ?? error?.response?.statusCode;
  const numeric = Number(code);
  return Number.isInteger(numeric) ? numeric : null;
}

export function isPrivateEventSourceNotFound(error) {
  return storageStatusCode(error) === 404;
}

export function isPrivateEventSourceGenerationMismatch(error) {
  return storageStatusCode(error) === 412;
}

function assertPrivateEventSourceObject(object) {
  if (typeof object !== 'string' || !object.startsWith(PRIVATE_EVENT_DESCRIPTION_STORAGE_PREFIX)) {
    throw new Error(`refusing to access outside ${PRIVATE_EVENT_DESCRIPTION_STORAGE_PREFIX}`);
  }
}

function generationString(value) {
  const generation = String(value ?? '');
  return /^[1-9]\d*$/.test(generation) ? generation : '';
}

/** Read metadata and bytes from the exact object generation returned by GCS. */
export async function readPrivateEventDescriptionSourcesSnapshot(
  bucket,
  object = EVENT_DESCRIPTION_BACKLOG_OBJECT,
) {
  assertPrivateEventSourceObject(object);
  let metadata;
  try {
    [metadata] = await bucket.file(object).getMetadata();
  } catch (error) {
    if (isPrivateEventSourceNotFound(error)) return null;
    throw error;
  }
  const generation = generationString(metadata?.generation);
  if (!generation) throw new Error('private event-description object generation unavailable');
  const [content] = await bucket.file(object, { generation }).download();
  return { content: Buffer.from(content), generation };
}

export async function downloadPrivateEventDescriptionSources(bucket, object = EVENT_DESCRIPTION_BACKLOG_OBJECT) {
  const snapshot = await readPrivateEventDescriptionSourcesSnapshot(bucket, object);
  return snapshot?.content ?? null;
}

function isValidEventDescriptionBackup(metadata, object, currentGeneration) {
  const custom = metadata?.metadata;
  const sourceGeneration = generationString(custom?.sourceGeneration);
  const backupGeneration = generationString(metadata?.generation);
  const current = generationString(currentGeneration);
  const sourceContentSha256 = typeof custom?.sourceContentSha256 === 'string'
    ? custom.sourceContentSha256
    : '';
  return custom?.privateEventDescriptionBackup === 'v2'
    && custom?.sourceObject === object
    && sourceGeneration !== ''
    && backupGeneration !== ''
    && current !== ''
    && BigInt(sourceGeneration) <= BigInt(current)
    && /^[a-f0-9]{64}$/.test(sourceContentSha256);
}

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

/** Create a private, create-only snapshot before the first backlog mutation. */
export async function ensurePrivateEventDescriptionSourcesBackup(
  bucket,
  snapshot,
  {
    object = EVENT_DESCRIPTION_BACKLOG_OBJECT,
    backupObject = EVENT_DESCRIPTION_BACKUP_OBJECT,
  } = {},
) {
  assertPrivateEventSourceObject(object);
  assertPrivateEventSourceObject(backupObject);
  if (object === backupObject || !snapshot?.content || !generationString(snapshot.generation)) {
    throw new Error('invalid private event-description backup source');
  }

  const backupFile = bucket.file(backupObject);
  const readExistingBackup = async () => {
    let metadata;
    try {
      [metadata] = await backupFile.getMetadata();
    } catch (error) {
      if (isPrivateEventSourceNotFound(error)) return false;
      throw error;
    }
    if (!isValidEventDescriptionBackup(metadata, object, snapshot.generation)) {
      throw new Error('private event-description backup exists with unknown provenance');
    }
    const backupGeneration = generationString(metadata.generation);
    let backupContent;
    try {
      [backupContent] = await bucket.file(backupObject, { generation: backupGeneration }).download();
    } catch {
      throw new Error('private event-description backup bytes could not be verified');
    }
    const backupHash = sha256(Buffer.from(backupContent));
    if (
      backupHash !== metadata.metadata.sourceContentSha256
      || (
        metadata.metadata.sourceGeneration === String(snapshot.generation)
        && backupHash !== sha256(snapshot.content)
      )
    ) {
      throw new Error('private event-description backup hash did not match its marker');
    }
    return true;
  };

  if (await readExistingBackup()) return false;
  try {
    await backupFile.save(snapshot.content, {
      resumable: false,
      contentType: 'application/x-ndjson',
      metadata: {
        cacheControl: 'private, no-store',
        metadata: {
          privateEventDescriptionBackup: 'v2',
          sourceObject: object,
          sourceGeneration: snapshot.generation,
          sourceContentSha256: sha256(snapshot.content),
        },
      },
      preconditionOpts: { ifGenerationMatch: 0 },
    });
    return true;
  } catch (error) {
    if (!isPrivateEventSourceGenerationMismatch(error)) throw error;
    if (await readExistingBackup()) return false;
    throw new Error('private event-description backup race was not verified');
  }
}

export async function uploadPrivateEventDescriptionSources(
  bucket,
  content,
  object = EVENT_DESCRIPTION_BACKLOG_OBJECT,
  { expectedGeneration } = {},
) {
  assertPrivateEventSourceObject(object);
  if (object === EVENT_DESCRIPTION_BACKUP_OBJECT) {
    throw new Error('refusing to overwrite the private event-description backup');
  }
  const generation = String(expectedGeneration ?? '');
  if (!/^(0|[1-9]\d*)$/.test(generation)) throw new Error('expected private event-description generation required');
  const payload = Buffer.isBuffer(content) ? content : Buffer.from(String(content));
  await bucket.file(object).save(payload, {
    resumable: false,
    // Every rewrite run downloads the backlog once per shard to a GitHub runner.
    // Stored compressed; the client inflates it again on download.
    gzip: true,
    contentType: 'application/x-ndjson',
    metadata: { cacheControl: 'private, no-store' },
    preconditionOpts: { ifGenerationMatch: generation },
  });
}

export async function privateEventDescriptionBucket() {
  return privateEventsBucket();
}

export function isAllowedPrivateEventDescriptionOutput(file) {
  const resolved = path.resolve(file);
  const roots = [path.resolve(process.env.RUNNER_TEMP || '/tmp'), path.resolve(process.cwd(), '.cache')];
  return roots.some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
}

export function writePrivateEventDescriptionOutput(file, content) {
  if (!isAllowedPrivateEventDescriptionOutput(file)) {
    throw new Error('private event-description output must stay under RUNNER_TEMP or .cache');
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, content, { mode: 0o600 });
}
