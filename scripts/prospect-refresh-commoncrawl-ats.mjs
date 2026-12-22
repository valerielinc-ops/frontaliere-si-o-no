import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planMonthlyHistoricalAts } from './lib/prospector/sources/commoncrawl-ats-monthly.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import {
  FULL_MAX_METADATA_BYTES, FULL_MAX_RANGE_REQUESTS, FULL_MAX_REQUESTS, FULL_MAX_SHARDS, FULL_MIN_REQUEST_INTERVAL_MS,
  LOCATOR_CRAWL, LOCATOR_EXPECTED_BYTES, LOCATOR_MAX_BYTES, LOCATOR_SHARDS, locatorReference,
  MAX_CATALOG_MANIFEST_BYTES, MAX_DATA_RANGE_BYTES, MAX_PARQUET_REQUESTS, MAX_SHARDS_PER_CRAWL,
  MAX_TOTAL_METADATA_BYTES, PROJECTED_COLUMNS, monthlyMetadataSource, readParquetMetadata, registryCoverage, runFullMetadata, selectCommonCrawlShards, summarizeRowGroups,
} from './lib/prospector/sources/commoncrawl-ats.mjs';

const TIMEOUT_MS = 120_000;
const FULL_TIMEOUT_MS = 25 * 60_000;
const LOCATOR_TIMEOUT_MS = 12 * 60_000;

async function inspectFooter(file, signal, providers, locate) {
  const path = "'" + file.replaceAll("'", "''") + "'";
  const projected = PROJECTED_COLUMNS.map(column => "'" + column + "'").join(", ");
  const sql = `
    SET autoinstall_known_extensions = false;
    SET autoload_known_extensions = false;
    SET allowed_paths = [${path}];
    SET enable_external_access = false;
    WITH schema_columns AS (
      SELECT name, type, duckdb_type
      FROM parquet_schema(${path}) WHERE type IS NOT NULL
    ), groups AS (
      SELECT row_group_id,
        sum(total_compressed_size)::BIGINT AS compressed_bytes,
        sum(total_compressed_size) FILTER (WHERE path_in_schema IN (${projected}))::BIGINT AS projected_bytes,
        count(DISTINCT path_in_schema) FILTER (WHERE path_in_schema IN (${projected})
          AND total_compressed_size > 0) AS projected_columns,
        first(stats_min) FILTER (WHERE path_in_schema = 'url_surtkey') AS legacy_min,
        first(stats_max) FILTER (WHERE path_in_schema = 'url_surtkey') AS legacy_max,
        first(stats_min_value) FILTER (WHERE path_in_schema = 'url_surtkey') AS min,
        first(stats_max_value) FILTER (WHERE path_in_schema = 'url_surtkey') AS max,
        first(min_is_exact) FILTER (WHERE path_in_schema = 'url_surtkey') AS min_exact,
        first(max_is_exact) FILTER (WHERE path_in_schema = 'url_surtkey') AS max_exact
      FROM parquet_metadata(${path})
      GROUP BY row_group_id
    )
    SELECT (SELECT list(schema_columns ORDER BY name) FROM schema_columns) AS schema,
      (SELECT list(groups ORDER BY row_group_id) FROM groups) AS groups;
  `;
  const stdout = await new Promise((resolve, reject) => {
    const child = execFile('duckdb', ['-batch', '-bail', '-init', '/dev/null', '-json'], {
      signal, killSignal: 'SIGKILL', maxBuffer: MAX_TOTAL_METADATA_BYTES,
    }, (error, output) => {
      // Do not log SQL diagnostics that could include raw SURT values.
      if (error) reject(new Error('DuckDB non ha letto il footer: ' + (error.code ?? 'errore')));
      else resolve(output);
    });
    child.stdin.on('error', () => reject(new Error('DuckDB ha chiuso lo standard input')));
    child.stdin.end(sql);
  });
  let rows;
  try {
    rows = JSON.parse(stdout);
  } catch {
    throw new Error('DuckDB ha restituito metadati non validi');
  }
  if (!Array.isArray(rows) || rows.length !== 1 || !Array.isArray(rows[0]?.schema)) {
    throw new Error('Risultato metadati DuckDB incompatibile');
  }
  return summarizeRowGroups(rows[0].schema, rows[0].groups, providers, locate);
}

async function withFooterInspector(signal, providers, locate, run, decode = inspectFooter) {
  const directory = await mkdtemp(join(tmpdir(), 'prospector-commoncrawl-ats-'));
  try {
    const footer = join(directory, 'footer.parquet');
    return await run(async bytes => {
      // The temporary file contains the magic header and footer, with no data pages.
      await writeFile(footer, bytes, { signal });
      return decode(footer, signal, providers, locate);
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function runMonthlyAtsLocator({
  registry, readPublication, signal = AbortSignal.timeout(FULL_TIMEOUT_MS), fetcher = fetch,
  intervalMs = FULL_MIN_REQUEST_INTERVAL_MS, caps = undefined, decode = inspectFooter,
}) {
  const providers = registryCoverage(registry)
    .filter(({ domain, intervals }) => Object.hasOwn(LOCATOR_EXPECTED_BYTES, domain) && intervals.length > 0);
  if (providers.length !== Object.keys(LOCATOR_EXPECTED_BYTES).length) {
    throw new Error('Registro senza piattaforme misurabili per il locator mensile');
  }

  return withFooterInspector(signal, providers, true, inspect => planMonthlyHistoricalAts({
    ...monthlyMetadataSource({ signal, inspect, fetcher, intervalMs, caps }), readPublication,
  }), decode);
}

async function main() {
  const mode = process.argv[2];
  const locator = mode === '--locator';
  const locatorCrawl = process.argv[3] ?? LOCATOR_CRAWL;
  if (!['--dry-run', '--full-metadata', '--locator'].includes(mode)
      || (process.argv.length !== 3 && !(locator && process.argv.length === 4))) {
    throw new Error('Uso: node scripts/prospect-refresh-commoncrawl-ats.mjs --dry-run|--full-metadata|--locator [raccolta]');
  }
  const full = mode === '--full-metadata';
  const expectedByProvider = locator ? locatorReference(locatorCrawl) : null;
  const started = performance.now();
  const signal = AbortSignal.timeout(locator ? LOCATOR_TIMEOUT_MS : full ? FULL_TIMEOUT_MS : TIMEOUT_MS);
  const registryPath = new URL('../data/prospector/platforms.json', import.meta.url);
  const registry = JSON.parse(await readFile(registryPath, { signal, encoding: 'utf8' }));
  const coverage = registryCoverage(registry);
  const providers = expectedByProvider ? coverage.filter(({ domain }) => Object.hasOwn(expectedByProvider, domain)) : coverage;
  const measurable = providers.filter(provider => provider.intervals.length > 0);
  if (!measurable.length || (expectedByProvider && measurable.length !== Object.keys(expectedByProvider).length)) {
    throw new Error('Registro senza piattaforme misurabili per il modo richiesto');
  }
  await withFooterInspector(signal, providers, locator, async inspect => {
    if (locator) {
      const result = await runFullMetadata({ signal, inspect, locator, locatorCrawl });
      const matchesReference = Object.values(result.locatorsByProvider)
        .every(provider => provider.comparison === 'matches-reference');
      console.log(JSON.stringify({
        mode: 'locator', ...result, crawl: locatorCrawl, matchesReference,
        durationMs: Math.round(performance.now() - started), projectedColumns: PROJECTED_COLUMNS,
        scope: 'footer estimates only; locator does not prove ATS paths, tenants or jobs',
        caps: { shards: LOCATOR_SHARDS, rangeRequests: LOCATOR_SHARDS * 3, totalRequests: LOCATOR_SHARDS * 3 + 1,
          totalMetadataBytes: LOCATOR_MAX_BYTES, dataRangeBytes: MAX_DATA_RANGE_BYTES,
          durationMs: LOCATOR_TIMEOUT_MS, minRequestIntervalMs: FULL_MIN_REQUEST_INTERVAL_MS },
      }));
      if (!matchesReference) process.exitCode = 1;
      return;
    }

    if (full) {
      const result = await runFullMetadata({ signal, inspect });
      console.log(JSON.stringify({
        mode: 'full-metadata', ...result, durationMs: Math.round(performance.now() - started),
        scope: 'estimated from footer statistics; no verification of tenants, paths or live jobs',
        projectedColumns: PROJECTED_COLUMNS,
        providers: providers.map(({ intervals, ...provider }) => ({ ...provider, measured: intervals.length > 0 })),
        providerCoverage: { registryVersion: registry.version, registryUpdatedAt: registry.updatedAt,
          unlocatedFromPlan: ['Abacus'] },
        caps: { shards: FULL_MAX_SHARDS, rangeRequests: FULL_MAX_RANGE_REQUESTS, totalRequests: FULL_MAX_REQUESTS,
          totalMetadataBytes: FULL_MAX_METADATA_BYTES, dataRangeBytes: MAX_DATA_RANGE_BYTES, durationMs: FULL_TIMEOUT_MS,
          minRequestIntervalMs: FULL_MIN_REQUEST_INTERVAL_MS },
      }));
      if (result.coverage === 'partial') process.exitCode = 1;
      return;
    }

    const { catalog, catalogManifestBytes, collections } = await selectCommonCrawlShards(signal);
    const result = await readParquetMetadata(collections, {
      signal, providers, limit: MAX_TOTAL_METADATA_BYTES - catalogManifestBytes, inspect,
    });
    console.log(JSON.stringify({
      catalog, catalogManifestBytes, ...result,
      selection: 'six quantiles per crawl by manifest path, then up to two gap probes',
      scope: 'sampled shards only; overlap is a host-range estimate, with no proof of tenant, path or live job',
      providerCoverage: {
        registryVersion: registry.version, registryUpdatedAt: registry.updatedAt,
        unlocatedFromPlan: ['Abacus'],
        providers: providers.map(({ intervals, ...provider }) => ({ ...provider, measured: intervals.length > 0 })),
      },
      projectedColumns: PROJECTED_COLUMNS,
      durationMs: Math.round(performance.now() - started),
      caps: {
        catalogManifestBytes: MAX_CATALOG_MANIFEST_BYTES,
        totalMetadataBytes: MAX_TOTAL_METADATA_BYTES,
        parquetRequests: MAX_PARQUET_REQUESTS,
        shardsPerCrawl: MAX_SHARDS_PER_CRAWL,
        temporaryFileBytes: MAX_TOTAL_METADATA_BYTES,
        dataRangeBytes: MAX_DATA_RANGE_BYTES,
        durationMs: TIMEOUT_MS,
      },
    }));
  });
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch(error => {
    console.error('Common Crawl ATS: ' + error.message);
    process.exitCode = 1;
  });
}
