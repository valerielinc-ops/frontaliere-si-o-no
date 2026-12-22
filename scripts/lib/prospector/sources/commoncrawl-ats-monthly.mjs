import {
  FULL_MAX_METADATA_BYTES, FULL_MAX_REQUESTS, FULL_MAX_SHARDS, PROJECTED_COLUMNS, latestCrawls,
} from './commoncrawl-ats.mjs';

const METADATA_CAPS = Object.freeze({
  shards: FULL_MAX_SHARDS, requests: FULL_MAX_REQUESTS, bytes: FULL_MAX_METADATA_BYTES,
});
const MAX_GROUPS = 4;
const MAX_CANDIDATES = 4_096;
const SLICE_CAP = 64 * 1024 ** 2;
// Same upper bounds as the Python reader: two gzip manifests, then
// the Parquet header, trailer and bounded footer for each selected group.
const MANIFEST_RESERVE = 2 * 128 * 1024;
const GROUP_RESERVE = 512 * 1024 + 12;
const PROVIDERS = ['personio.com', 'refline.ch'];
const SHA256 = /^[a-f0-9]{64}$/u;
const FILENAME = /^part-[0-9]{5}-[0-9a-f-]{36}\.c[0-9]{3}\.zstd\.parquet$/u;
const STRONG_ETAG = /^"[!#-~]+"$/u;

const textOrder = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function count(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

function previousPair(state) {
  if (state?.generation === '0' && state.key === null && state.manifest === null) return null;
  const collections = state?.manifest?.collections;
  if (!matches(state?.generation, /^[1-9][0-9]*$/u) || typeof state.key !== 'string' || !state.key
    || !Array.isArray(collections) || collections.length !== 2
    || !collections.every(row => matches(row?.manifest_sha256, SHA256))) {
    throw new Error('Stato della pubblicazione ATS non attestato');
  }
  return latestCrawls(collections.map(row => ({ id: row.crawl })));
}

function censusCandidates(crawls, located) {
  const { receipts, usage } = located ?? {};
  if (!usage || !Object.entries(METADATA_CAPS).every(([key, max]) => count(usage[key], 1, max))
    || !Array.isArray(receipts) || receipts.length !== crawls.length) {
    throw new Error('Ricevute o budget del locator ATS incompatibili');
  }

  const cells = new Map();
  const byCrawl = new Map();
  let candidates = 0;
  let shards = 0;
  for (const receipt of receipts) {
    const { crawl, manifest_sha256: digest, shard_count: shardCount, columns, locators } = receipt ?? {};
    if (!crawls.includes(crawl) || byCrawl.has(crawl) || !matches(digest, SHA256)
      || !count(shardCount, 1, FULL_MAX_SHARDS / 2) || !Array.isArray(columns)
      || columns.length !== PROJECTED_COLUMNS.length
      || PROJECTED_COLUMNS.some((column, index) => columns[index] !== column)
      || !Array.isArray(locators) || (candidates += locators.length) > MAX_CANDIDATES) {
      throw new Error('Ricevuta della raccolta ATS incompatibile');
    }
    shards += shardCount;
    byCrawl.set(crawl, { crawl, manifest_sha256: digest, shard_count: shardCount, columns: [...PROJECTED_COLUMNS] });
    const versions = new Map();
    const seen = new Set();
    for (const locator of locators) {
      const { provider, filename, etag, size, chunk_bytes: bytes, ordinal } = locator ?? {};
      if (!PROVIDERS.includes(provider) || !matches(filename, FILENAME) || !matches(etag, STRONG_ETAG)
        || !count(size, 2, Number.MAX_SAFE_INTEGER) || !count(bytes, 1, size - 1)
        || !count(ordinal, 0, Number.MAX_SAFE_INTEGER)) {
        throw new Error('Gruppo Parquet ATS incompatibile');
      }
      const version = versions.get(filename);
      if (version && (version.etag !== etag || version.size !== size)) {
        throw new Error('Versioni discordanti dello shard ATS');
      }
      versions.set(filename, { etag, size });
      const group = JSON.stringify([crawl, filename, ordinal]);
      const id = JSON.stringify([crawl, provider, filename, ordinal]);
      if (seen.has(id)) throw new Error('Gruppo ATS duplicato nella ricevuta');
      seen.add(id);
      const cell = crawl + '/' + provider;
      const best = cells.get(cell) ?? [];
      best.push({ id, group, crawl, provider, bytes, locator: { provider, filename, etag, size, chunk_bytes: bytes, ordinal } });
      best.sort((a, b) => a.bytes - b.bytes || textOrder(a.id, b.id));
      // Coverage cannot improve by choosing twice from a cell. Three other
      // cells can exclude at most three distinct physical groups.
      if (best.length > MAX_GROUPS) best.pop();
      cells.set(cell, best);
    }
    if (versions.size > shardCount) throw new Error('Shard ATS non riconciliati');
  }
  if (usage.shards !== shards || usage.requests < shards + crawls.length + 1) {
    throw new Error('Contatori cumulativi del locator ATS discordanti');
  }
  const metadata = { shards: usage.shards, requests: usage.requests, bytes: usage.bytes };
  const orderedCells = [...cells].sort(([a], [b]) => textOrder(a, b)).map(([, groups]) => groups);
  return { cells: orderedCells, byCrawl, metadata };
}

function pickGroups(cells) {
  let best = null;
  function visit(index, selected, bytes) {
    if (bytes + MANIFEST_RESERVE + selected.length * GROUP_RESERVE > SLICE_CAP) return;
    if (index === cells.length) {
      if (new Set(selected.map(item => item.crawl)).size !== 2) return;
      const providers = new Set(selected.map(item => item.provider)).size;
      const signature = selected.map(item => item.id).join('\n');
      if (!best || providers > best.providers
        || (providers === best.providers && (selected.length > best.groups.length
          || (selected.length === best.groups.length
            && (bytes < best.bytes || (bytes === best.bytes && signature < best.signature)))))) {
        best = { providers, groups: selected, bytes, signature };
      }
      return;
    }
    visit(index + 1, selected, bytes);
    for (const item of cells[index]) {
      if (!selected.some(other => other.group === item.group)) {
        visit(index + 1, [...selected, item], bytes + item.bytes);
      }
    }
  }
  visit(0, [], 0);
  return best;
}

export async function planMonthlyHistoricalAts({ readCatalog, readPublication, locate }) {
  const crawls = Object.freeze(latestCrawls(await readCatalog()));
  const prior = previousPair(await readPublication());
  if (prior) {
    const order = textOrder(crawls[0], prior[0]) || textOrder(crawls[1], prior[1]);
    if (order <= 0) return { outcome: order === 0 ? 'unchanged' : 'older', crawls };
  }

  const { cells, byCrawl, metadata } = censusCandidates(crawls, await locate(crawls, METADATA_CAPS));
  const selected = pickGroups(cells);
  if (!selected) return { outcome: 'no-coverage', crawls, metadata };

  const receipts = crawls.map(crawl => ({
    ...byCrawl.get(crawl),
    locators: selected.groups.filter(group => group.crawl === crawl).map(group => group.locator),
  }));
  const reservedBytes = MANIFEST_RESERVE + selected.groups.length * GROUP_RESERVE;
  return {
    outcome: 'ready', crawls, metadata,
    slice: { projectedBytes: selected.bytes, reservedBytes, maxBytes: SLICE_CAP },
    receipt: { version: 1, receipts },
  };
}
