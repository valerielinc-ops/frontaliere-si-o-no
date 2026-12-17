#!/usr/bin/env node
/**
 * Pubblica la copia del sito dei canali delle candidature spontanee
 * (`public/data/spontaneous-channels.json`, con l'id di ogni canale) a partire da
 * `data/spontaneous-channels.json`. Va dopo scripts/verify-spontaneous-channels.mjs (stesso workflow).
 *
 *   node scripts/publish-spontaneous-channels.mjs
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { publishPublicChannels } from './lib/spontaneous-channels-public.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function run({ root = ROOT } = {}) {
  return publishPublicChannels(root);
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    const result = run();
    console.log(`Spontaneous channels public copy: ${result.written ? 'written' : `left as is (${result.reason})`}, ${result.count} channel(s)`);
  } catch (err) {
    console.error(`❌ publish-spontaneous-channels failed: ${err?.message || err}`);
    process.exit(1);
  }
}
