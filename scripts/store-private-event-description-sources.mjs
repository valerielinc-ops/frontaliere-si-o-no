#!/usr/bin/env node

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergePrivateEventDescriptionBacklog } from './merge-private-event-description-backlog.mjs';
import {
  EVENT_DESCRIPTION_BACKLOG_OBJECT,
  privateEventDescriptionBucket,
} from './lib/private-event-description-sources.mjs';

function option(name, fallback = undefined) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`);
  return value;
}

async function main() {
  const inputPath = option('--input', process.env.EVENT_DESCRIPTION_SOURCE_EXPORT_PATH || '');
  if (!inputPath) throw new Error('private event-description input is not wired');
  return mergePrivateEventDescriptionBacklog({
    inputPath,
    bucket: await privateEventDescriptionBucket(),
    sourceDir: path.resolve(option('--source-dir', path.resolve('data/events/by-source'))),
    cachePath: path.resolve(option('--cache', path.resolve('data/events-description-rewrites.json'))),
    backlogObject: option('--object', EVENT_DESCRIPTION_BACKLOG_OBJECT),
    log: (line) => console.log(line),
    warn: (line) => console.warn(line),
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    await main();
  } catch {
    console.error('[store-private-event-description-sources] merge refused; no source text logged');
    process.exitCode = 1;
  }
}
