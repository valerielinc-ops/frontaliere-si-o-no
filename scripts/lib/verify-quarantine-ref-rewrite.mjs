#!/usr/bin/env node
/**
 * Result check of the local reference rewrite on a quarantined staged copy
 * (push-section-shard.sh). An exit code proves too little: the rewriter also
 * returns 0 when it skips the whole pass. The recovery tar is only usable when
 * no reference it rewrites is left same-origin.
 *
 * Same shared suffix patterns, file set and per-type scope as
 * scripts/offload-generated-images-cdn.mjs: images and /assets/ in HTML, XML
 * and TXT; /data/ in HTML only (XML refs stay same-origin on purpose); the
 * top-level assets/, data/ and images/ directories are not walked.
 *
 * Usage: node verify-quarantine-ref-rewrite.mjs <dist-dir>
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  CDN_OFFLOAD_ASSET_FILE_PATTERN,
  CDN_OFFLOAD_DATA_FILE_PATTERN,
  CDN_OFFLOAD_IMAGE_FILE_PATTERN,
  CDN_OFFLOADED_IMAGE_TARGETS,
} from '../../build-plugins/shared/cdnOffloadTargets.mjs';
import { isInvokedDirectly } from './is-invoked-directly.mjs';

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sameOrigin = (route, filePattern) =>
  new RegExp(`(?:${escape('https://frontaliereticino.ch')}${route}|(?<![\\w.@])${route})${filePattern}`);

const IMAGES = sameOrigin(
  `(?:${CDN_OFFLOADED_IMAGE_TARGETS.map((target) => escape(target.url)).join('|')})`,
  CDN_OFFLOAD_IMAGE_FILE_PATTERN,
);
const ASSETS = sameOrigin('/assets/', CDN_OFFLOAD_ASSET_FILE_PATTERN);
const DATA = sameOrigin('/data/', CDN_OFFLOAD_DATA_FILE_PATTERN);

/** `{ scanned, leftovers: ["relative/path: ref"] }`. Read errors throw. */
export function findSameOriginRefs(distDir) {
  const leftovers = [];
  let scanned = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!(dir === distDir && ['assets', 'data', 'images'].includes(entry.name))) walk(file);
        continue;
      }
      const extension = path.extname(file);
      if (!['.html', '.xml', '.txt'].includes(extension)) continue;
      scanned += 1;
      const text = fs.readFileSync(file, 'utf8');
      for (const pattern of extension === '.html' ? [IMAGES, ASSETS, DATA] : [IMAGES, ASSETS]) {
        const match = pattern.exec(text);
        if (match) leftovers.push(`${path.relative(distDir, file)}: ${match[0]}`);
      }
    }
  };
  walk(distDir);
  return { scanned, leftovers };
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    const { scanned, leftovers } = findSameOriginRefs(path.resolve(process.argv[2] ?? ''));
    if (scanned === 0) throw new Error('no HTML, XML or TXT file to verify');
    if (leftovers.length > 0) {
      for (const line of leftovers.slice(0, 10)) console.log(`[quarantine-rewrite-check] ${line}`);
      throw new Error(`${leftovers.length} same-origin reference(s) survived the rewrite`);
    }
    console.log(`[quarantine-rewrite-check] ${scanned} file(s), no same-origin reference left`);
  } catch (error) {
    console.log(`::error::[quarantine-rewrite-check] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
