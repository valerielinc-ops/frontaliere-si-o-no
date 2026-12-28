import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EVENT_DESCRIPTION_BACKUP_OBJECT,
  ensurePrivateEventDescriptionSourcesBackup,
  readPrivateEventDescriptionSourcesSnapshot,
  uploadPrivateEventDescriptionSources,
} from '../scripts/lib/private-event-description-sources.mjs';
import { mergePrivateEventDescriptionBacklog } from '../scripts/merge-private-event-description-backlog.mjs';
import { sourceDescriptionHash } from '../scripts/lib/event-description-policy.mjs';

const SECRET_SENTINEL = 'SYNTHETIC_PRIVATE_DESCRIPTION_SENTINEL';

function makeRecord(id, sourceKey, sourceDescription = `${SECRET_SENTINEL} ${id}`) {
  return {
    id,
    sourceKey,
    sourceDescription,
    sourceDescriptionHash: sourceDescriptionHash({ description: sourceDescription }),
  };
}

function tempFiles() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'private-description-merge-'));
  const sourceDir = path.join(root, 'by-source');
  fs.mkdirSync(sourceDir, { recursive: true });
  return {
    root,
    sourceDir,
    inputPath: path.join(root, 'input.jsonl'),
    cachePath: path.join(root, 'cache.json'),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function writeSlice(sourceDir, sourceKey, records) {
  fs.writeFileSync(path.join(sourceDir, `${sourceKey}.json`), JSON.stringify({
    events: records.map((record) => ({ id: record.id, sourceDescriptionHash: record.sourceDescriptionHash })),
  }));
}

function snapshot(content, generation = '1') {
  return { content: Buffer.from(content), generation };
}

test('snapshot read pins the downloaded bytes to metadata generation', async () => {
  const calls = [];
  const bucket = {
    file: (object, options) => {
      calls.push({ object, options });
      return {
        getMetadata: async () => [{ generation: '42' }],
        download: async () => [Buffer.from('synthetic bytes')],
      };
    },
  };
  const result = await readPrivateEventDescriptionSourcesSnapshot(bucket);
  assert.equal(result.generation, '42');
  assert.equal(result.content.toString(), 'synthetic bytes');
  assert.equal(calls[1].options.generation, '42');
});

test('snapshot absence is explicit and permission or transport errors stay errors', async () => {
  const absent = { file: () => ({ getMetadata: async () => { throw Object.assign(new Error('missing'), { code: 404 }); } }) };
  assert.equal(await readPrivateEventDescriptionSourcesSnapshot(absent), null);
  const denied = { file: () => ({ getMetadata: async () => { throw Object.assign(new Error('denied'), { code: 403 }); } }) };
  await assert.rejects(readPrivateEventDescriptionSourcesSnapshot(denied), /denied/u);
});

test('backup is create-only and the backlog upload carries its generation precondition', async () => {
  let backupMetadata;
  let backupContent;
  const saves = [];
  const backupFile = {
    getMetadata: async () => {
      if (!backupMetadata) throw Object.assign(new Error('missing'), { code: 404 });
      return [backupMetadata];
    },
    download: async () => [backupContent],
    save: async (content, options) => {
      saves.push({ content, options });
      backupContent = Buffer.from(content);
      backupMetadata = { generation: String(saves.length + 1), metadata: options.metadata.metadata };
    },
  };
  let uploadOptions;
  const bucket = {
    file: (object) => object.endsWith('backlog-2026-12.jsonl')
      ? backupFile
      : { save: async (_content, options) => { uploadOptions = options; } },
  };
  const original = snapshot('synthetic private baseline', '11');
  assert.equal(await ensurePrivateEventDescriptionSourcesBackup(bucket, original), true);
  assert.equal(await ensurePrivateEventDescriptionSourcesBackup(bucket, snapshot('later synthetic baseline', '12')), false);
  assert.equal(saves.length, 1);
  assert.equal(saves[0].options.preconditionOpts.ifGenerationMatch, 0);
  await uploadPrivateEventDescriptionSources(bucket, Buffer.from('updated'), undefined, { expectedGeneration: '11' });
  assert.equal(uploadOptions.preconditionOpts.ifGenerationMatch, '11');
  await assert.rejects(uploadPrivateEventDescriptionSources(bucket, Buffer.from('unsafe')), /generation required/u);
  await assert.rejects(uploadPrivateEventDescriptionSources(
    bucket,
    Buffer.from('unsafe'),
    EVENT_DESCRIPTION_BACKUP_OBJECT,
    { expectedGeneration: '2' },
  ), /refusing to overwrite the private event-description backup/u);

  const unverifiedBackup = {
    file: () => ({ getMetadata: async () => [{ generation: '3', metadata: { sourceObject: 'some-other-object' } }] }),
  };
  await assert.rejects(ensurePrivateEventDescriptionSourcesBackup(unverifiedBackup, original), /unknown provenance/u);
});

test('merge writes only after backup, removes rows only for complete sources, and logs counts without text', async () => {
  const files = tempFiles();
  try {
    const keep = makeRecord('event-keep', 'guidle');
    const removed = makeRecord('event-removed', 'guidle');
    const added = makeRecord('event-added', 'guidle');
    const partial = makeRecord('event-partial', 'tio-agenda');
    const partialIncoming = makeRecord('event-partial-incoming', 'tio-agenda');
    fs.writeFileSync(files.inputPath, `${JSON.stringify(keep)}\n${JSON.stringify(added)}\n${JSON.stringify(partialIncoming)}\n`);
    writeSlice(files.sourceDir, 'guidle', [keep, added]);
    writeSlice(files.sourceDir, 'tio-agenda', [partial, partialIncoming]);
    const original = snapshot([keep, removed, partial].map((record) => JSON.stringify(record)).join('\n'), '1');
    let current = original;
    const operations = [];
    const logs = [];
    const result = await mergePrivateEventDescriptionBacklog({
      inputPath: files.inputPath,
      bucket: {},
      sourceDir: files.sourceDir,
      cachePath: files.cachePath,
      expectedSourceKeys: ['guidle', 'tio-agenda'],
      completedSourceKeys: ['guidle'],
      todayIso: '2026-12-28',
      readSnapshot: async () => current,
      ensureBackup: async (_bucket, source) => { operations.push(['backup', source.generation]); },
      upload: async (_bucket, content, _object, options) => {
        operations.push(['upload', options.expectedGeneration]);
        current = snapshot(content, '2');
      },
      log: (line) => logs.push(line),
    });

    assert.equal(result.written, true);
    assert.deepEqual(operations, [['backup', '1'], ['upload', '1']]);
    const output = current.content.toString();
    assert.match(output, /event-keep/u);
    assert.match(output, /event-added/u);
    assert.match(output, /"event-partial"/u);
    assert.doesNotMatch(output, /event-partial-incoming/u);
    assert.doesNotMatch(output, /event-removed/u);
    assert.equal(result.counts.sourceScope, 'partial');
    assert.equal(result.counts.partialSourceCount, 1);
    assert.doesNotMatch(logs.join('\n'), new RegExp(SECRET_SENTINEL, 'u'));
    assert.match(logs.join('\n'), /"received":3/u);
  } finally {
    files.cleanup();
  }
});

test('CAS conflict retries from the new generation and preserves a concurrent row', async () => {
  const files = tempFiles();
  try {
    const incoming = makeRecord('event-incoming', 'guidle');
    const concurrent = makeRecord('event-concurrent', 'tio-agenda');
    fs.writeFileSync(files.inputPath, JSON.stringify(incoming));
    writeSlice(files.sourceDir, 'guidle', [incoming]);
    let current = snapshot('', '1');
    let backupCalls = 0;
    const writes = [];
    const result = await mergePrivateEventDescriptionBacklog({
      inputPath: files.inputPath,
      bucket: {},
      sourceDir: files.sourceDir,
      cachePath: files.cachePath,
      expectedSourceKeys: ['guidle', 'tio-agenda'],
      completedSourceKeys: ['guidle'],
      todayIso: '2026-12-28',
      readSnapshot: async () => current,
      ensureBackup: async () => { backupCalls += 1; },
      upload: async (_bucket, content, _object, options) => {
        writes.push(options.expectedGeneration);
        if (writes.length === 1) {
          current = snapshot(JSON.stringify(concurrent), '2');
          throw Object.assign(new Error('precondition failed'), { code: 412 });
        }
        current = snapshot(content, '3');
      },
      log: () => {},
    });
    assert.equal(result.written, true);
    assert.deepEqual(writes, ['1', '2']);
    assert.equal(backupCalls, 2);
    assert.match(current.content.toString(), /event-concurrent/u);
    assert.match(current.content.toString(), /event-incoming/u);
  } finally {
    files.cleanup();
  }
});

test('unwired, missing, empty, and unavailable input never triggers a write', async () => {
  const files = tempFiles();
  try {
    const calls = [];
    for (const [inputPath, expectedState] of [
      ['', 'unwired'],
      [path.join(files.root, 'missing.jsonl'), 'missing'],
    ]) {
      const result = await mergePrivateEventDescriptionBacklog({
        inputPath,
        expectedSourceKeys: ['guidle'],
        completedSourceKeys: [],
        log: () => {},
        warn: () => {},
      });
      assert.equal(result.counts.inputState, expectedState);
    }
    fs.writeFileSync(files.inputPath, '[]\n');
    const empty = await mergePrivateEventDescriptionBacklog({
      inputPath: files.inputPath,
      expectedSourceKeys: ['guidle'],
      log: () => {},
      warn: () => {},
    });
    assert.equal(empty.counts.inputState, 'empty');

    fs.writeFileSync(files.inputPath, JSON.stringify(makeRecord('event-valid', 'guidle')));
    const absentCalls = [];
    const absent = await mergePrivateEventDescriptionBacklog({
      inputPath: files.inputPath,
      bucket: {},
      readSnapshot: async () => null,
      ensureBackup: async () => absentCalls.push('backup'),
      upload: async () => absentCalls.push('upload'),
      log: () => {},
      warn: () => {},
    });
    assert.equal(absent.skipped, true);
    assert.deepEqual(absentCalls, []);

    const unavailable = await mergePrivateEventDescriptionBacklog({
      inputPath: files.inputPath,
      bucket: {},
      readSnapshot: async () => { throw new Error(SECRET_SENTINEL); },
      ensureBackup: async () => calls.push('backup'),
      upload: async () => calls.push('upload'),
      log: (line) => calls.push(line),
      warn: (line) => calls.push(line),
    });
    assert.equal(unavailable.skipped, true);
    assert.deepEqual(calls.filter((entry) => entry === 'backup' || entry === 'upload'), []);
    assert.doesNotMatch(calls.join('\n'), new RegExp(SECRET_SENTINEL, 'u'));
  } finally {
    files.cleanup();
  }
});

test('malformed input and collapse guard stop before backup and upload', async () => {
  const files = tempFiles();
  try {
    const good = makeRecord('event-good', 'guidle');
    const staleA = makeRecord('event-stale-a', 'guidle');
    const staleB = makeRecord('event-stale-b', 'guidle');
    const staleC = makeRecord('event-stale-c', 'guidle');
    const operations = [];
    fs.writeFileSync(files.inputPath, '{not json');
    await assert.rejects(mergePrivateEventDescriptionBacklog({
      inputPath: files.inputPath,
      bucket: {},
      readSnapshot: async () => { throw new Error('snapshot should not be read'); },
    }), /could not be read or parsed/u);

    fs.writeFileSync(files.inputPath, JSON.stringify(good));
    writeSlice(files.sourceDir, 'guidle', [good]);
    await assert.rejects(mergePrivateEventDescriptionBacklog({
      inputPath: files.inputPath,
      bucket: {},
      sourceDir: files.sourceDir,
      expectedSourceKeys: ['guidle'],
      completedSourceKeys: ['guidle'],
      todayIso: '2026-12-28',
      readSnapshot: async () => snapshot([good, staleA, staleB, staleC].map((record) => JSON.stringify(record)).join('\n'), '1'),
      ensureBackup: async () => operations.push('backup'),
      upload: async () => operations.push('upload'),
    }), /collapse guard/u);
    assert.deepEqual(operations, []);
  } finally {
    files.cleanup();
  }
});

test('an existing backup without verifiable provenance refuses the backlog publish', async () => {
  const files = tempFiles();
  try {
    const existing = makeRecord('event-existing', 'guidle');
    const incoming = makeRecord('event-new', 'guidle');
    fs.writeFileSync(files.inputPath, JSON.stringify(incoming));
    writeSlice(files.sourceDir, 'guidle', [existing, incoming]);
    let uploads = 0;
    const bucket = {
      file: () => ({
        getMetadata: async () => [{ generation: '9', metadata: { privateEventDescriptionBackup: 'unknown' } }],
      }),
    };
    await assert.rejects(mergePrivateEventDescriptionBacklog({
      inputPath: files.inputPath,
      bucket,
      sourceDir: files.sourceDir,
      expectedSourceKeys: ['guidle'],
      completedSourceKeys: ['guidle'],
      todayIso: '2026-12-28',
      readSnapshot: async () => snapshot(JSON.stringify(existing), '10'),
      upload: async () => { uploads += 1; },
    }), /unknown provenance/u);
    assert.equal(uploads, 0);
  } finally {
    files.cleanup();
  }
});
