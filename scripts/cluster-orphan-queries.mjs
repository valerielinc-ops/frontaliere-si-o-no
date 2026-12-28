#!/usr/bin/env node
/**
 * cluster-orphan-queries.mjs
 *
 * Reads `data/gsc-orphan-queries.json` (a map { orphanSlug: [{query, clicks, impressions}] })
 * produced by `sync-gsc-orphans.mjs`, clusters queries by role + region tokens,
 * and writes `data/gsc-orphan-queries-clusters.json` consumed by
 * `build-plugins/orphanQueryLandingPlugin.ts`.
 *
 * Clustering rules:
 *   - Normalize + tokenize each query (lowercase, strip diacritics, remove
 *     stopwords, apply very-light multi-language stems).
 *   - Detect locale heuristically from diagnostic tokens (IT/DE/EN/FR).
 *   - Signature = `${locale}|<sorted role tokens>|<region tokens>`.
 *   - Merge queries sharing a signature into a cluster.
 *   - A cluster already in the output file keeps its canonical query and slug;
 *     only a new one takes its most-seen query (lib/orphan-cluster-canonical.mjs).
 *
 * Gates (applied here):
 *   - Cluster must reach ≥5 cumulative impressions (thin-content
 *     guardrails live downstream in the build plugin:
 *     `MIN_MATCHING_JOBS = 3` and `MIN_INDEXABLE_WORDS` decide
 *     indexability, so we can afford a lower impression floor here
 *     to surface more long-tail orphan queries as candidates).
 *   - Cluster canonical slug must NOT match a known job URL
 *     in the canonical slug registry (skip to avoid doorway duplicates).
 *
 * Note: the "≥3 matching jobs" gate is data-dependent (jobs.json is large +
 * crawler slices live in data/jobs/by-crawler) and is enforced at BUILD TIME
 * by the plugin, not here. We only write the candidate clusters.
 *
 * Usage:
 *   node scripts/cluster-orphan-queries.mjs
 *   node scripts/cluster-orphan-queries.mjs --dry-run
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { iterateAllKnownJobSlugParts } from './lib/all-known-job-slugs-store.mjs';
import { retainOrphanLandingHistory } from './lib/orphan-landing-path.mjs';
import { resolveOutputPath, describePath } from './lib/resolve-output-path.mjs';
import {
  normalize,
  tokenize,
  detectLocale,
  splitRoleRegion,
  canonicalizeRegion,
  canonicalizeRole,
} from './lib/query-tokenizer.mjs';
import { clusterCanonical, clusterSignature, publishedCanonicals } from './lib/orphan-cluster-canonical.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DRY_RUN = process.argv.includes('--dry-run');

const MIN_CLUSTER_IMPRESSIONS = 5;

// Tokenization / stemming / locale-detection / role-region canonicalization
// (normalize, tokenize, detectLocale, splitRoleRegion, canonicalizeRegion,
// canonicalizeRole, slugify) live in scripts/lib/query-tokenizer.mjs — shared
// with scripts/mine-internal-search-terms.mjs (issue #4301) so the two
// scripts never drift on STOPWORDS/STEM_RULES/REGION_TOKENS (AGENTS.md #6).

// ─── Main ─────────────────────────────────────────────────────────
function readJsonSafe(p) {
  try {
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf-8'));
  } catch {
    return null;
  }
}

/** @param {Set<string>} candidates */
function findJobSlugCollisions(candidates) {
  const collisions = new Set();
  if (candidates.size === 0) return collisions;

  // Keep href matches by owner so a later shard can replace a legacy
  // owner's entire entry. Canonical keys always survive an overwrite.
  /** @type {Map<string, string[]>} */
  const hrefMatchesByOwner = new Map();
  for (const part of iterateAllKnownJobSlugParts(ROOT, { strict: true })) {
    for (const slug of Object.keys(part)) {
      if (slug === '__proto__') continue;
      if (candidates.has(slug)) collisions.add(slug);
      hrefMatchesByOwner.delete(slug);

      const entry = part[slug];
      if (!entry || typeof entry !== 'object') continue;
      for (const href of Object.values(entry)) {
        if (typeof href !== 'string') continue;
        // Same final non-empty segment as split('/').filter(Boolean),
        // without allocating an array of path components for every href.
        let end = href.length;
        while (end > 0 && href[end - 1] === '/') end -= 1;
        if (end === 0) continue;
        const tail = href.slice(href.lastIndexOf('/', end - 1) + 1, end);
        if (!candidates.has(tail)) continue;
        const matches = hrefMatchesByOwner.get(slug);
        if (matches) matches.push(tail);
        else hrefMatchesByOwner.set(slug, [tail]);
      }
    }
  }
  for (const matches of hrefMatchesByOwner.values()) {
    for (const slug of matches) collisions.add(slug);
  }
  return collisions;
}

function main() {
  const inputPath = path.join(ROOT, 'data', 'gsc-orphan-queries.json');
  // Redirigibile perche' questo script e' ESEGUITO DA UN TEST
  // (tests/orphan-query-landings.test.ts) per verificarne il contratto. Senza
  // questa via d'uscita ogni `npm test` riscriveva un file TRACCIATO nel
  // working tree: `git status` sporco a fine suite, e — con un `git add -A`
  // in una sessione agent — un file di cron committato dentro una PR che non
  // c'entra niente. Il cron in produzione non passa la variabile e continua a
  // scrivere il percorso canonico — e ora il percorso risolto e' SEMPRE nel
  // log, cosi' una redirezione (Remote Config, `export` residuo) e' leggibile
  // invece che invisibile: vedi scripts/lib/resolve-output-path.mjs.
  const outputPath = resolveOutputPath({
    label: 'cluster-orphan-queries',
    envVar: 'GSC_ORPHAN_CLUSTERS_OUT',
    canonicalPath: path.join('data', 'gsc-orphan-queries-clusters.json'),
    root: ROOT,
  });

  const previous = fs.existsSync(outputPath) ? JSON.parse(fs.readFileSync(outputPath, 'utf8')) : null;
  const input = readJsonSafe(inputPath);
  if (!input || typeof input !== 'object') {
    if (previous) throw new Error('[cluster-orphan-queries] cannot replace existing routes from a missing or invalid source');
    console.warn(`[cluster-orphan-queries] missing or invalid ${inputPath} — writing empty clusters file`);
    const empty = { generatedAt: new Date().toISOString(), clusters: [] };
    if (!DRY_RUN) {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, JSON.stringify(empty, null, 2) + '\n');
    }
    console.log(`[cluster-orphan-queries] wrote 0 clusters to ${describePath(ROOT, outputPath)}`);
    return;
  }

  // Flatten queries and dedup by normalized query text
  const queryMap = new Map(); // norm → aggregated
  for (const [, entries] of Object.entries(input)) {
    if (!Array.isArray(entries)) continue;
    for (const e of entries) {
      const raw = String(e?.query || '').trim();
      if (!raw) continue;
      const norm = normalize(raw);
      if (!norm) continue;
      const existing = queryMap.get(norm);
      if (existing) {
        existing.clicks += Number(e.clicks) || 0;
        existing.impressions += Number(e.impressions) || 0;
      } else {
        queryMap.set(norm, {
          query: raw,
          normalized: norm,
          clicks: Number(e.clicks) || 0,
          impressions: Number(e.impressions) || 0,
        });
      }
    }
  }

  // Group by signature
  const sigToCluster = new Map();

  for (const q of queryMap.values()) {
    const tokens = tokenize(q.query);
    if (tokens.length === 0) continue;
    const locale = detectLocale(tokens);
    const { role, region } = splitRoleRegion(tokens);
    if (role.length === 0) continue; // need at least one role token
    const roleCanon = canonicalizeRole(role);
    const regionCanon = canonicalizeRegion(region);
    const sig = clusterSignature({ locale, roleTokens: roleCanon, regionTokens: regionCanon });

    if (!sigToCluster.has(sig)) {
      sigToCluster.set(sig, {
        signature: sig,
        locale,
        roleTokens: roleCanon,
        regionTokens: regionCanon,
        queries: [],
        totalImpressions: 0,
        totalClicks: 0,
      });
    }
    const c = sigToCluster.get(sig);
    c.queries.push({
      query: q.query,
      clicks: q.clicks,
      impressions: q.impressions,
    });
    c.totalImpressions += q.impressions;
    c.totalClicks += q.clicks;
  }

  // Keep the published canonical; a new cluster takes its most-seen query.
  const published = publishedCanonicals(readJsonSafe(outputPath)?.clusters);
  const candidateClusters = [];
  for (const c of sigToCluster.values()) {
    // Sort queries within cluster by impressions desc
    c.queries.sort((a, b) => b.impressions - a.impressions);
    if (c.queries.length === 0) continue;

    const { canonicalQuery, canonicalSlug } = clusterCanonical(c, published);

    // Gate 1: impressions
    if (c.totalImpressions < MIN_CLUSTER_IMPRESSIONS) continue;
    candidateClusters.push({
      clusterId: `${c.locale}-${canonicalSlug}`,
      locale: c.locale,
      canonicalQuery,
      canonicalSlug,
      roleTokens: c.roleTokens,
      regionTokens: c.regionTokens,
      totalImpressions: c.totalImpressions,
      totalClicks: c.totalClicks,
      queries: c.queries,
    });
  }

  // Gate 2: avoid collisions with canonical and localized job slugs.
  const collisions = findJobSlugCollisions(new Set(candidateClusters.map((c) => c.canonicalSlug)));
  const clusters = candidateClusters.filter((c) => !collisions.has(c.canonicalSlug));

  // Sort by impressions desc for deterministic output
  clusters.sort((a, b) => b.totalImpressions - a.totalImpressions);

  const out = {
    generatedAt: new Date().toISOString(),
    sourceFile: 'data/gsc-orphan-queries.json',
    totalClusters: clusters.length,
    gates: { minClusterImpressions: MIN_CLUSTER_IMPRESSIONS },
    clusters,
    retiredRoutes: retainOrphanLandingHistory(previous, clusters),
  };

  if (DRY_RUN) {
    console.log(`[cluster-orphan-queries] DRY RUN — would write ${clusters.length} clusters to ${describePath(ROOT, outputPath)}`);
  } else {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, JSON.stringify(out, null, 2) + '\n');
    console.log(`[cluster-orphan-queries] wrote ${clusters.length} clusters to ${describePath(ROOT, outputPath)}`);
  }

  if (clusters.length > 0) {
    console.log('Top 10 clusters:');
    for (const c of clusters.slice(0, 10)) {
      console.log(`  ${String(c.totalImpressions).padStart(5)} imp  [${c.locale}]  "${c.canonicalQuery}"  → /${c.canonicalSlug}`);
    }
  }
}

main();
