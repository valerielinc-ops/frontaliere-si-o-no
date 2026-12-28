#!/usr/bin/env node

import path from 'node:path';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import {
  mergePrivateEventDescriptionBacklog,
  mergeRefusalCode,
  openPrivateBacklogBucket,
} from './merge-private-event-description-backlog.mjs';
import { EVENT_DESCRIPTION_BACKLOG_OBJECT } from './lib/private-event-description-sources.mjs';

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
    bucket: await openPrivateBacklogBucket(),
    sourceDir: path.resolve(option('--source-dir', path.resolve('data/events/by-source'))),
    cachePath: path.resolve(option('--cache', path.resolve('data/events-description-rewrites.json'))),
    backlogObject: option('--object', EVENT_DESCRIPTION_BACKLOG_OBJECT),
    log: (line) => console.log(line),
    warn: (line) => console.warn(line),
  });
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(`[store-private-event-description-sources] merge refused: ${mergeRefusalCode(error)}; no source text logged`);
    process.exitCode = 1;
  }
}
