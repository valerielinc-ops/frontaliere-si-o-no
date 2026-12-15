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
  SITEMAP_DEMAND_NOINDEX_DECISION_REASON,
  SITEMAP_DEMAND_NOINDEX_RECEIPT_FAMILIES,
  SITEMAP_FAMILY_DEMAND_NOINDEX_REASON,
  SITEMAP_FAMILY_NOINDEX_HUB_REASON,
  loadSitemapDemandNoindexDecisions,
  SITEMAP_FAMILY_RETENTION_EVIDENCE_KIND,
  SITEMAP_FAMILY_RETENTION_EVIDENCE_VERSION,
  SITEMAP_FAMILY_RETENTION_FAMILIES,
  SITEMAP_FAMILY_RETENTION_REASON,
  SITEMAP_NOINDEX_HUB_RECEIPT_FAMILIES,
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

/**
 * Reference reader: one `tar -tf` listing, then one `tar -xOf` per member.
 * Every extraction rescans the whole archive (~0.4 s on the 1.2 GB locale
 * tar), so it is only the fallback for archives the indexed reader refuses.
 */
function createSpawnTarDistReader(tarFile) {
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

const TAR_BLOCK = 512;

function tarString(block, start, length) {
  const end = block.indexOf(0, start);
  return block.toString('utf8', start, end === -1 || end > start + length ? start + length : end);
}

function tarNumber(block, start, length) {
  if (block[start] & 0x80) {
    // GNU base-256 encoding for values that do not fit the octal field.
    let value = block[start] & 0x7f;
    for (let i = 1; i < length; i += 1) value = value * 256 + block[start + i];
    return value;
  }
  const text = tarString(block, start, length).trim();
  if (!/^[0-7]*$/u.test(text)) return Number.NaN;
  return text === '' ? 0 : Number.parseInt(text, 8);
}

function tarChecksumMatches(block) {
  const stored = tarNumber(block, 148, 8);
  if (!Number.isFinite(stored)) return false;
  let sum = 0;
  for (let i = 0; i < TAR_BLOCK; i += 1) sum += i >= 148 && i < 156 ? 0x20 : block[i];
  return sum === stored;
}

class UnsupportedTarError extends Error {}

// pax extended header: repeated `<len> <key>=<value>\n`, len counts the record in bytes.
function parsePaxRecords(body) {
  const records = new Map();
  let pos = 0;
  while (pos < body.length) {
    const space = body.indexOf(0x20, pos);
    if (space === -1) throw new UnsupportedTarError('malformed pax record');
    const length = Number.parseInt(body.toString('utf8', pos, space), 10);
    if (!Number.isInteger(length) || length <= space - pos + 1 || pos + length > body.length) {
      throw new UnsupportedTarError('malformed pax record');
    }
    const record = body.toString('utf8', space + 1, pos + length - 1);
    const equals = record.indexOf('=');
    if (equals === -1) throw new UnsupportedTarError('malformed pax record');
    records.set(record.slice(0, equals), record.slice(equals + 1));
    pos += length;
  }
  return records;
}

function readFully(fd, length, position) {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = fs.readSync(fd, buffer, done, length - done, position + done);
    if (n === 0) throw new UnsupportedTarError('unexpected end of tar');
    done += n;
  }
  return buffer;
}

/**
 * One sequential pass over the 512-byte headers (bodies are skipped), giving
 * normalized member name -> { offset, size }. Mirrors `tar -tf` names: `./`
 * stripped, directories keep their trailing slash. Anything the pass cannot
 * prove it understands throws UnsupportedTarError so the caller falls back.
 */
function buildTarIndex(fd, archiveSize) {
  const index = new Map();
  let pos = 0;
  let longName = null;
  let paxRecords = null;
  let blocksSeen = 0;
  while (pos + TAR_BLOCK <= archiveSize) {
    const header = readFully(fd, TAR_BLOCK, pos);
    if (header.every((byte) => byte === 0)) break; // end of archive: zero block(s)
    if (!tarChecksumMatches(header)) throw new UnsupportedTarError(`bad tar header checksum at offset ${pos}`);
    blocksSeen += 1;

    let size = tarNumber(header, 124, 12);
    if (!Number.isFinite(size)) throw new UnsupportedTarError(`bad tar size at offset ${pos}`);
    const type = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
    const bodyOffset = pos + TAR_BLOCK;

    if (type === 'L' || type === 'x' || type === 'g' || type === 'K') {
      if (bodyOffset + size > archiveSize) throw new UnsupportedTarError('truncated tar');
      const body = readFully(fd, size, bodyOffset);
      if (type === 'L') longName = tarString(body, 0, size);
      else if (type === 'x') paxRecords = parsePaxRecords(body);
      // 'g' (global pax) and 'K' (GNU long link name) never rename a member here.
    } else if (type === '0' || type === '7' || type === '5' || type === '2') {
      // regular / contiguous file, directory, symlink (extracts to nothing)
      if (paxRecords?.has('size')) size = Number.parseInt(paxRecords.get('size'), 10);
      if (!Number.isFinite(size)) throw new UnsupportedTarError(`bad pax size at offset ${pos}`);
      const posixUstar = header.toString('latin1', 257, 265) === 'ustar\u000000';
      const prefix = posixUstar ? tarString(header, 345, 155) : '';
      const name = paxRecords?.get('path')
        ?? longName
        ?? (prefix ? `${prefix}/${tarString(header, 0, 100)}` : tarString(header, 0, 100));
      const normalized = name.replace(/^\.\//u, '');
      if (index.has(normalized)) throw new UnsupportedTarError(`duplicate tar member ${normalized}`);
      const isFile = type === '0' || type === '7';
      if (isFile && bodyOffset + size > archiveSize) throw new UnsupportedTarError('truncated tar');
      index.set(normalized, { offset: bodyOffset, size: isFile ? size : 0, isFile });
      longName = null;
      paxRecords = null;
    } else {
      // hard links, sparse files, volume headers, ...: let `tar` decide.
      throw new UnsupportedTarError(`unsupported tar entry type '${type}' at offset ${pos}`);
    }
    pos = bodyOffset + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
  }
  if (blocksSeen === 0 && archiveSize > 0) throw new UnsupportedTarError('no tar header found');
  return index;
}

/**
 * Same `{ exists, read }` contract as the spawn-per-read reader, but the
 * archive is indexed once (lazily, on first use) and members are read with
 * positioned reads: ~0.007 ms instead of ~0.4 s per member on a 1.2 GB tar.
 * A missing/unreadable tar fails right here exactly as before; a compressed
 * or unrecognized tar falls back to the `tar -xOf` reader with one warning.
 */
export function createTarDistReader(tarFile) {
  let fd;
  let archiveSize;
  try {
    fd = fs.openSync(tarFile, 'r');
    archiveSize = fs.fstatSync(fd).size;
  } catch {
    // Same failure as before: `tar -tf` reports the cause (and throws).
    if (fd !== undefined) fs.closeSync(fd);
    return createSpawnTarDistReader(tarFile);
  }

  let index = null;
  let fallback = null;
  let directoryReader = null;
  const ensure = () => {
    if (index !== null || fallback !== null) return;
    try {
      index = buildTarIndex(fd, archiveSize);
    } catch (error) {
      if (!(error instanceof UnsupportedTarError)) throw error;
      console.warn(`[bridge-evidence] warning: ${tarFile} cannot be indexed (${error.message}); falling back to tar -xOf per member`);
      fs.closeSync(fd);
      fallback = createSpawnTarDistReader(tarFile);
    }
  };

  return {
    exists(relative) {
      ensure();
      return fallback !== null ? fallback.exists(relative) : index.has(relative);
    },
    read(relative) {
      ensure();
      if (fallback !== null) return fallback.read(relative);
      const entry = index.get(relative);
      if (entry === undefined) throw new Error(`tar member is absent: ${relative}`);
      if (!entry.isFile) {
        // `tar -xOf <dir>` streams every member under it; never asked for in
        // practice (callers read `index.html` files), so keep the exact output.
        directoryReader ??= createSpawnTarDistReader(tarFile);
        return directoryReader.read(relative);
      }
      return readFully(fd, entry.size, entry.offset).toString('utf8');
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
      // Municipal event hub that lost its last event: still served, noindex,follow,
      // canonical on itself. Only a URL the hub receipt lists (never a detail URL)
      // and whose page really is noindex,follow gets this entry; anything else
      // continues into the low-yield checks below.
      const hubReceiptFamily = SITEMAP_NOINDEX_HUB_RECEIPT_FAMILIES[family];
      if (hubReceiptFamily && receipts.get(hubReceiptFamily)?.get(urlLocale(url))?.has(url)) {
        const hubCandidate = routeCandidates(url).find((relative) => reader.exists(relative));
        const hubHtml = hubCandidate === undefined ? null : reader.read(hubCandidate);
        if (hubHtml !== null && hasNoindexFollow(hubHtml)) {
          if (!hasSelfCanonical(hubHtml, url)) {
            notRetained.push({ family, url, reason: 'page canonical is not the page itself' });
            continue;
          }
          entries.push({
            family,
            url,
            path: hubCandidate,
            hash: crypto.createHash('sha256').update(hubHtml).digest('hex'),
            robots: 'noindex,follow',
            canonicalSelf: true,
            reason: SITEMAP_FAMILY_NOINDEX_HUB_REASON,
          });
          continue;
        }
      }
      // Upcoming event detail the P1 demand gate set noindex,follow in this build:
      // fail-closed per URL. It needs the demand-noindex receipt (the plugin lists
      // only the details the gate really decided on), a recorded decision with
      // zero impressions read, and a real page that is noindex,follow with a
      // canonical on itself. A hub, a thin page, an `index` page or anything the
      // receipt does not list continues into the low-yield checks below.
      const demandReceiptFamily = SITEMAP_DEMAND_NOINDEX_RECEIPT_FAMILIES[family];
      if (demandReceiptFamily && receipts.get(demandReceiptFamily)?.get(urlLocale(url))?.has(url)) {
        const decision = loadSitemapDemandNoindexDecisions(leftOutDir, demandReceiptFamily, urlLocale(url)).get(url);
        if (decision?.reason !== SITEMAP_DEMAND_NOINDEX_DECISION_REASON || decision.impressions !== 0) {
          notRetained.push({ family, url, reason: 'demand-noindex receipt carries no valid gate decision for this URL' });
          continue;
        }
        const demandCandidate = routeCandidates(url).find((relative) => reader.exists(relative));
        const demandHtml = demandCandidate === undefined ? null : reader.read(demandCandidate);
        if (demandHtml === null) {
          notRetained.push({ family, url, reason: 'page file is absent from dist' });
          continue;
        }
        if (!hasNoindexFollow(demandHtml)) {
          notRetained.push({ family, url, reason: 'demand-gated page is not noindex,follow' });
          continue;
        }
        if (!hasSelfCanonical(demandHtml, url)) {
          notRetained.push({ family, url, reason: 'page canonical is not the page itself' });
          continue;
        }
        entries.push({
          family,
          url,
          path: demandCandidate,
          hash: crypto.createHash('sha256').update(demandHtml).digest('hex'),
          robots: 'noindex,follow',
          canonicalSelf: true,
          reason: SITEMAP_FAMILY_DEMAND_NOINDEX_REASON,
        });
        continue;
      }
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

function countingReader(reader, onRead) {
  return {
    exists: (relative) => reader.exists(relative),
    read(relative) {
      onRead();
      return reader.read(relative);
    },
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
  const startedAt = process.hrtime.bigint();
  let reads = 0;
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
      ...(args['dist-tar'] !== undefined ? { distReader: countingReader(createTarDistReader(args['dist-tar']), () => { reads += 1; }) } : {}),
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
  const seconds = Number(process.hrtime.bigint() - startedAt) / 1e9;
  console.log(`[bridge-evidence] ${args.locale ?? 'all'} reads=${reads} in ${seconds.toFixed(1)}s`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(result)}\n`);
  console.log(`[bridge-evidence] ${args.locale ?? 'all'} ${result.complete ? 'complete' : 'incomplete'} entries=${result.entries.length} missing=${result.missing.length} externallyServed=${result.externallyServed.length}`);
}

if (isInvokedDirectly(import.meta.url)) main();
