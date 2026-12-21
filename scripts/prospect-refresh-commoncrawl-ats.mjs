import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import {
  MAX_CATALOG_MANIFEST_BYTES, MAX_DATA_RANGE_BYTES, MAX_METADATA_RANGE_BYTES, SAMPLE_ATS_DOMAINS,
  readParquetMetadata, selectCommonCrawlShards, summarizeRowGroups,
} from './lib/prospector/sources/commoncrawl-ats.mjs';

const TIMEOUT_MS = 120_000;

async function inspectFooter(file, signal) {
  const path = "'" + file.replaceAll("'", "''") + "'";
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
      signal, killSignal: 'SIGKILL', maxBuffer: 2 * MAX_METADATA_RANGE_BYTES,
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
  return summarizeRowGroups(rows[0].schema, rows[0].groups);
}

async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== '--dry-run') {
    throw new Error('Uso: node scripts/prospect-refresh-commoncrawl-ats.mjs --dry-run');
  }
  const started = performance.now();
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const { catalog, catalogManifestBytes, shards } = await selectCommonCrawlShards(signal);
  const directory = await mkdtemp(join(tmpdir(), 'prospector-commoncrawl-ats-'));
  try {
    const footer = join(directory, 'footer.parquet');
    const result = await readParquetMetadata(shards, {
      signal,
      async inspect(bytes) {
        // The temporary file contains the magic header and footer, with no data pages.
        await writeFile(footer, bytes);
        return inspectFooter(footer, signal);
      },
    });
    console.log(JSON.stringify({
      catalog, catalogManifestBytes, ...result,
      selection: 'first warc shard per crawl in lexicographic manifest path order',
      scope: 'two metadata samples; exclusion and compressed bytes estimated only for the sampled shards',
      sampleAtsDomains: SAMPLE_ATS_DOMAINS,
      durationMs: Math.round(performance.now() - started),
      caps: {
        catalogManifestBytes: MAX_CATALOG_MANIFEST_BYTES,
        metadataRangeBytes: MAX_METADATA_RANGE_BYTES,
        dataRangeBytes: MAX_DATA_RANGE_BYTES,
        durationMs: TIMEOUT_MS,
      },
    }));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch(error => {
    console.error('Common Crawl ATS: ' + error.message);
    process.exitCode = 1;
  });
}
