#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';

/**
 * What archive-union-check.mjs needs to know of the pages of a build beyond
 * their digest: for an expired-job page, a digest of all of it but the list of
 * suggested jobs, and the pages that list links; and which pages only stand at
 * a former address of another one.
 *
 * node scripts/ci/archive-page-facts.mjs <dist> <out>
 *
 * One line per page, tab separated: `page`, path, digest, links (written out the
 * first time a list appears, then `#<its number>`), or `moved`, path. A footer
 * with the number of lines: a torn file is not an empty one.
 */
const EXPIRED_PAGE = 'ft-expired-page';
/** The headings of renderExpiredRelatedJobsHtml. */
const SUGGESTED = /<section>\s*<h2>(?:Altre offerte di |More jobs at |Weitere Stellen bei |Autres offres chez |Altre posizioni attive — |Other active positions — |Weitere offene Stellen — |Autres postes actifs — )[\s\S]*?<\/section>/g;
const MOVED = /__BRIDGE_TARGET_SLUG__|http-equiv="?refresh|location\.replace\(/;
const ORIGIN = 'https://frontaliereticino.ch';

/** `{ digest, links }` of an expired-job page, `'moved'`, or null for any other page. */
export function archivePageFacts(html) {
  if (!html.includes(EXPIRED_PAGE)) return MOVED.test(html) ? 'moved' : null;
  const links = new Set();
  const rest = html.replace(SUGGESTED, (list) => {
    for (const [, href] of list.matchAll(/<a href="?([^"\s>]+)/g)) links.add(`${href.replace(ORIGIN, '').replace(/^\/+|\/+$/g, '')}/index.html`);
    return '';
  }).replace(/\s+/g, ' ');
  return { digest: createHash('sha256').update(rest).digest('hex').slice(0, 16), links: [...links] };
}

/** Facts of a whole build, from `[path, html]` pairs. */
export function collectPageFacts(entries) {
  const facts = { pages: new Map(), moved: new Set() };
  for (const [file, html] of entries) {
    const found = archivePageFacts(html);
    if (found === 'moved') facts.moved.add(file);
    else if (found) facts.pages.set(file, found);
  }
  return facts;
}

export function readPageFacts(file) {
  const facts = { pages: new Map(), moved: new Set() };
  const lists = [];
  const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
  const footer = lines.pop();
  if (footer !== `end\t${lines.length}`) throw new Error(`${file}: incomplete page facts`);
  for (const line of lines) {
    const [kind, page, digest, links] = line.split('\t');
    if (kind === 'moved') facts.moved.add(page);
    else facts.pages.set(page, { digest, links: links.startsWith('#') ? lists[Number(links.slice(1)) - 1] : lists[lists.push(links === '' ? [] : links.split(' ')) - 1] });
  }
  return facts;
}

function* htmlFiles(dir, base = dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* htmlFiles(file, base);
    else if (entry.name.endsWith('.html')) yield path.relative(base, file);
  }
}

export function writePageFacts(dist, out) {
  const fd = fs.openSync(out, 'w');
  const lists = new Map();
  const count = { page: 0, moved: 0 };
  let lines = [];
  const flush = () => { fs.writeSync(fd, lines.map((line) => `${line}\n`).join('')); lines = []; };
  for (const file of htmlFiles(dist)) {
    const found = archivePageFacts(fs.readFileSync(path.join(dist, file), 'utf8'));
    if (!found) continue;
    count[found === 'moved' ? 'moved' : 'page']++;
    if (found === 'moved') lines.push(`moved\t${file}`);
    else {
      const key = found.links.join(' ');
      const known = lists.get(key);
      if (known === undefined) lists.set(key, lists.size + 1);
      lines.push(`page\t${file}\t${found.digest}\t${known === undefined ? key : `#${known}`}`);
    }
    if (lines.length >= 10_000) flush();
  }
  lines.push(`end\t${count.page + count.moved}`);
  flush();
  fs.closeSync(fd);
  return count;
}

if (isInvokedDirectly(import.meta.url)) {
  const [dist, out] = process.argv.slice(2);
  if (!dist || !out) {
    console.error('usage: archive-page-facts.mjs <dist> <out>');
    process.exit(1);
  }
  const { page, moved } = writePageFacts(dist, out);
  console.log(`[archive-page-facts] ${page} expired-job pages, ${moved} former addresses → ${out}`);
}
