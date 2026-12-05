#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isExternallyServedUrl } from '../lib/externally-served-paths.mjs';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { readSitemapSnapshot } from '../lib/sitemap-snapshot.mjs';
import {
  SITEMAP_FAMILY_BRIDGE_EVIDENCE_VERSION,
  SITEMAP_FAMILY_CHURN_TOLERANCE,
  SITEMAP_FAMILY_RETENTION_EVIDENCE_KIND,
  SITEMAP_FAMILY_RETENTION_EVIDENCE_VERSION,
  SITEMAP_FAMILY_RETENTION_FAMILIES,
  SITEMAP_FAMILY_RETENTION_REASON,
  loadSitemapLeftOutReceipts,
  sitemapFamilyUrlDifferences,
  sitemapUrlLocale,
} from '../lib/sitemap-family-coverage.mjs';
import { readAttr, scanMarkupStartTags } from '../lib/html-attr.mjs';

export const BRIDGE_EVIDENCE_KIND = 'sitemap-family-bridge-evidence';
const LOCALES = new Set(['it', 'en', 'de', 'fr']);

/** Same function the gate's validator uses to find a URL's receipt. */
export const urlLocale = sitemapUrlLocale;

function routeCandidates(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return []; }
  if (parsed.origin !== 'https://frontaliereticino.ch') return [];
  let pathname;
  try { pathname = decodeURIComponent(parsed.pathname); } catch { return []; }
  if (pathname.includes('\0') || pathname.split('/').includes('..')) return [];
  if (pathname === '/') return ['index.html'];
  const relative = pathname.replace(/^\/+|\/+$/gu, '');
  if (path.posix.extname(relative)) return [relative];
  return [`${relative}/index.html`, `${relative}.html`];
}

function metaAttributes(tag) {
  const attributes = new Map();
  const source = tag.replace(/^<meta\b/iu, '').replace(/\/?>$/u, '');
  const attributePattern = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu;
  for (const match of source.matchAll(attributePattern)) {
    const name = match[1].toLowerCase();
    if ((name === 'name' || name === 'content') && attributes.has(name)) return null;
    if (!attributes.has(name)) attributes.set(name, match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attributes;
}

export function hasNoindexFollow(html) {
  return scanMarkupStartTags(html, 'meta').some(({ raw }) => {
    const attributes = metaAttributes(raw);
    if (attributes?.get('name')?.toLowerCase() !== 'robots') return false;
    const directives = (attributes.get('content') ?? '').toLowerCase().split(/[\s,]+/u);
    return directives.includes('noindex') && directives.includes('follow');
  });
}

/** True when a robots meta carries `noindex` (any other directive is fine). */
export function hasNoindex(html) {
  return scanMarkupStartTags(html, 'meta').some(({ raw }) => {
    const attributes = metaAttributes(raw);
    if (attributes?.get('name')?.toLowerCase() !== 'robots') return false;
    return (attributes.get('content') ?? '').toLowerCase().split(/[\s,]+/u).includes('noindex');
  });
}

function comparableUrl(value, base) {
  try {
    const parsed = new URL(value, base);
    parsed.hash = '';
    if (parsed.pathname.length > 1) parsed.pathname = parsed.pathname.replace(/\/+$/u, '');
    return parsed.href;
  } catch { return null; }
}

/** True when the document declares exactly one canonical and it is the page's own URL. */
export function hasSelfCanonical(html, url) {
  const hrefs = scanMarkupStartTags(html, 'link')
    .filter(({ raw }) => readAttr(raw, 'rel').toLowerCase().split(/\s+/u).includes('canonical'))
    .map(({ raw }) => readAttr(raw, 'href'));
  if (hrefs.length !== 1) return false;
  const own = comparableUrl(url, url);
  return own !== null && comparableUrl(hrefs[0], url) === own;
}

/**
 * The ONE test of whether a removed page still counts as served for the
 * retention receipt: no `noindex` and a single canonical on itself. Both
 * builders call it, so the bridge receipt can leave a page to the retention
 * receipt only if the retention builder will accept that very page.
 * Returns `{ ok: true }` or `{ ok: false, reason }` with the retention
 * builder's `notRetained` reason.
 */
export function retentionVerdict(html, url) {
  if (hasNoindex(html)) return { ok: false, reason: 'page file is noindex' };
  if (!hasSelfCanonical(html, url)) return { ok: false, reason: 'page canonical is not the page itself' };
  return { ok: true };
}

function familyRemovedUrls(previousSnapshot, currentSnapshot, family) {
  return sitemapFamilyUrlDifferences(previousSnapshot, currentSnapshot, family).removedUrls;
}

export function createTarDistReader(tarFile) {
  const listing = spawnSync('tar', ['-tf', tarFile], {
    maxBuffer: 256 * 1024 * 1024,
    encoding: 'utf8',
  });
  if (listing.status !== 0) {
    const stderr = String(listing.stderr ?? '').trim();
    throw new Error(stderr || listing.error?.message || `tar -tf exited with status ${listing.status}`);
  }

  const members = new Set();
  const originalNames = new Map();
  for (const originalName of listing.stdout.split(/\r?\n/u)) {
    if (!originalName) continue;
    const normalizedName = originalName.replace(/^\.\//u, '');
    members.add(normalizedName);
    originalNames.set(normalizedName, originalName);
  }

  return {
    exists(relative) {
      return members.has(relative);
    },
    read(relative) {
      const originalName = originalNames.get(relative);
      if (originalName === undefined) throw new Error(`tar member is absent: ${relative}`);
      const output = spawnSync('tar', ['-xOf', tarFile, originalName], {
        maxBuffer: 64 * 1024 * 1024,
      });
      if (output.status !== 0) {
        const stderr = String(output.stderr ?? '').trim();
        throw new Error(stderr || output.error?.message || `tar -xOf exited with status ${output.status}`);
      }
      return output.stdout.toString('utf8');
    },
  };
}

function createDirectoryDistReader(distDir) {
  return {
    exists(relative) {
      const file = path.join(distDir, relative);
      return fs.existsSync(file) && fs.statSync(file).isFile();
    },
    read(relative) {
      return fs.readFileSync(path.join(distDir, relative), 'utf8');
    },
  };
}

/**
 * Bridge receipt: the removed URLs of a data-driven family whose page is a live
 * `noindex,follow` bridge at the same URL.
 *
 * A family may lose URLs for two reasons in the same deploy: pages that became
 * bridges (this receipt) and pages the low-yield rule left out of the sitemap
 * while they stay `index` (the retention receipt). The second kind is not a
 * bridge and not an error here: when `leftOutDir` is given and the family is a
 * retention family, a removed URL that the rule decided `left-out` and whose
 * page qualifies for retention (`retentionVerdict`, the retention builder's own
 * test: no `noindex`, canonical on itself) belongs to the retention receipt and
 * is skipped (`retainedByRule`), so it cannot make this receipt `complete: false`
 * and discard the bridges that sit next to it. Anything else stays as before: a
 * page that is absent, or present but not qualifying (`noindex`, canonical
 * elsewhere), is `missing`, and a left-out URL that IS a `noindex,follow` bridge
 * stays an entry here. So every removed URL is covered by exactly one of the two
 * receipts, or by none and the evidence is incomplete.
 */
export function buildSitemapFamilyBridgeEvidence({ previousSnapshot, currentSnapshot, distDir, distReader, locale, leftOutDir }) {
  const reader = distReader ?? createDirectoryDistReader(distDir);
  const entries = [];
  const missing = [];
  const externallyServed = [];
  const retainedByRule = [];
  const leftOutReceipts = loadSitemapLeftOutReceipts(leftOutDir);
  for (const family of Object.keys(SITEMAP_FAMILY_CHURN_TOLERANCE)) {
    for (const url of familyRemovedUrls(previousSnapshot, currentSnapshot, family)) {
      if (locale && urlLocale(url) !== locale) continue;
      // The Worker serves these URLs from the corpus shard. As in
      // validate-sitemap-pages/links and audit-hreflang, BUILD_EMIT_SKIP means
      // this build neither owns nor emits them, so no bridge is required.
      if (isExternallyServedUrl(url)) {
        externallyServed.push({ family, url });
        continue;
      }
      const candidate = routeCandidates(url).find((relative) => reader.exists(relative));
      if (!candidate) {
        missing.push({ family, url, reason: 'bridge file is absent from dist' });
        continue;
      }
      const html = reader.read(candidate);
      if (!hasNoindexFollow(html)) {
        if (SITEMAP_FAMILY_RETENTION_FAMILIES.includes(family)
          && leftOutReceipts.get(family)?.get(urlLocale(url))?.has(url)
          && retentionVerdict(html, url).ok) {
          retainedByRule.push({ family, url });
          continue;
        }
        missing.push({ family, url, reason: 'bridge file is not noindex,follow' });
        continue;
      }
      entries.push({
        family,
        url,
        path: candidate,
        sha256: crypto.createHash('sha256').update(html).digest('hex'),
        robots: 'noindex,follow',
      });
    }
  }
  entries.sort((a, b) => `${a.family}\0${a.url}`.localeCompare(`${b.family}\0${b.url}`));
  missing.sort((a, b) => `${a.family}\0${a.url}`.localeCompare(`${b.family}\0${b.url}`));
  externallyServed.sort((a, b) => `${a.family}\0${a.url}`.localeCompare(`${b.family}\0${b.url}`));
  return {
    schemaVersion: SITEMAP_FAMILY_BRIDGE_EVIDENCE_VERSION,
    kind: BRIDGE_EVIDENCE_KIND,
    complete: missing.length === 0,
    ...(locale ? { locale } : {}),
    entries,
    missing,
    externallyServed,
    retainedByRule,
  };
}

/**
 * Retention receipt: the removed URLs of a low-yield family whose page is still
 * in the dist, indexable and canonical on itself. A removed URL whose page is
 * absent, noindex or canonical elsewhere goes to `notRetained`: it gets no
 * entry, so the gate cannot cover it (it needs a bridge entry or an exact
 * declaration) and a page that was really lost is never covered by this receipt.
 * `complete` only says that the builder read the whole dist.
 *
 * Binding to the rule: a removed URL also needs to be listed in the left-out
 * receipt the plugin wrote for its family and language (`leftOutDir`,
 * `sitemap-left-out-<family>-<locale>.json`, URLs the rule decided `left-out`).
 * A URL the rule KEPT (a Search Console impression, a fresh page, dormant
 * evidence) that a bug dropped from the sitemap is not in the receipt, so it
 * gets no entry even though its page is intact. No receipt, no entry.
 */
export function buildSitemapFamilyRetentionEvidence({ previousSnapshot, currentSnapshot, distDir, distReader, locale, leftOutDir }) {
  const reader = distReader ?? createDirectoryDistReader(distDir);
  const entries = [];
  const notRetained = [];
  // The same loader the gate's validator calls: only valid receipts, per family and language.
  const receipts = loadSitemapLeftOutReceipts(leftOutDir);
  const leftOutFor = (family, urlLocale_) => receipts.get(family)?.get(urlLocale_) ?? null;
  for (const family of SITEMAP_FAMILY_RETENTION_FAMILIES) {
    for (const url of familyRemovedUrls(previousSnapshot, currentSnapshot, family)) {
      if (locale && urlLocale(url) !== locale) continue;
      if (isExternallyServedUrl(url)) continue;
      const leftOut = leftOutFor(family, urlLocale(url));
      if (!leftOut) {
        notRetained.push({ family, url, reason: 'no left-out receipt for this family and language' });
        continue;
      }
      if (!leftOut.has(url)) {
        notRetained.push({ family, url, reason: 'the low-yield rule did not leave this URL out' });
        continue;
      }
      const candidate = routeCandidates(url).find((relative) => reader.exists(relative));
      if (!candidate) {
        notRetained.push({ family, url, reason: 'page file is absent from dist' });
        continue;
      }
      const html = reader.read(candidate);
      const verdict = retentionVerdict(html, url);
      if (!verdict.ok) {
        notRetained.push({ family, url, reason: verdict.reason });
        continue;
      }
      entries.push({
        family,
        url,
        path: candidate,
        hash: crypto.createHash('sha256').update(html).digest('hex'),
        robots: 'index',
        canonicalSelf: true,
        reason: SITEMAP_FAMILY_RETENTION_REASON,
      });
    }
  }
  const order = (a, b) => `${a.family}\0${a.url}`.localeCompare(`${b.family}\0${b.url}`);
  entries.sort(order);
  notRetained.sort(order);
  return {
    schemaVersion: SITEMAP_FAMILY_RETENTION_EVIDENCE_VERSION,
    kind: SITEMAP_FAMILY_RETENTION_EVIDENCE_KIND,
    complete: true,
    ...(locale ? { locale } : {}),
    entries,
    notRetained,
  };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const [key, inline] = token.slice(2).split('=', 2);
    args[key] = inline ?? argv[++i];
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const out = args.out;
  if (!out) throw new Error('--out is required');
  let result;
  try {
    if (args.locale !== undefined && !LOCALES.has(args.locale)) {
      throw new Error(`--locale must be one of ${[...LOCALES].join(', ')}`);
    }
    if (args.dist !== undefined && args['dist-tar'] !== undefined) {
      throw new Error('--dist and --dist-tar are mutually exclusive');
    }
    const common = {
      previousSnapshot: readSitemapSnapshot(args.previous),
      currentSnapshot: readSitemapSnapshot(args.current),
      distDir: args.dist,
      ...(args['dist-tar'] !== undefined ? { distReader: createTarDistReader(args['dist-tar']) } : {}),
      ...(args.locale !== undefined ? { locale: args.locale } : {}),
      ...(args['left-out-dir'] !== undefined ? { leftOutDir: args['left-out-dir'] } : {}),
    };
    result = buildSitemapFamilyBridgeEvidence(common);
    if (args['retention-out'] !== undefined) {
      const retention = buildSitemapFamilyRetentionEvidence(common);
      fs.mkdirSync(path.dirname(args['retention-out']), { recursive: true });
      fs.writeFileSync(args['retention-out'], `${JSON.stringify(retention)}\n`);
      console.log(`[retention-evidence] ${args.locale ?? 'all'} ${retention.complete ? 'complete' : 'incomplete'} entries=${retention.entries.length} notRetained=${retention.notRetained.length}`);
    }
  } catch (error) {
    if (args['retention-out'] !== undefined) {
      fs.mkdirSync(path.dirname(args['retention-out']), { recursive: true });
      fs.writeFileSync(args['retention-out'], `${JSON.stringify({
        schemaVersion: SITEMAP_FAMILY_RETENTION_EVIDENCE_VERSION,
        kind: SITEMAP_FAMILY_RETENTION_EVIDENCE_KIND,
        complete: false,
        entries: [],
        missing: [{ reason: `cannot build retention evidence: ${error.message}` }],
      })}\n`);
    }
    result = {
      schemaVersion: SITEMAP_FAMILY_BRIDGE_EVIDENCE_VERSION,
      kind: BRIDGE_EVIDENCE_KIND,
      complete: false,
      ...(LOCALES.has(args.locale) ? { locale: args.locale } : {}),
      entries: [],
      externallyServed: [],
      missing: [{ reason: `cannot build bridge evidence: ${error.message}` }],
    };
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(result)}\n`);
  console.log(`[bridge-evidence] ${args.locale ?? 'all'} ${result.complete ? 'complete' : 'incomplete'} entries=${result.entries.length} missing=${result.missing.length} externallyServed=${result.externallyServed.length}`);
}

if (isInvokedDirectly(import.meta.url)) main();
