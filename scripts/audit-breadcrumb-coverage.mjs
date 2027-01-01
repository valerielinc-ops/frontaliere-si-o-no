#!/usr/bin/env node
/**
 * audit-breadcrumb-coverage.mjs
 *
 * Post-build gate (Workstream D.2): every **indexable** `dist/` HTML page
 * must include a `BreadcrumbList` JSON-LD block. Mirror of
 * `tests/seo/breadcrumb-coverage.test.ts` — same exemptions (noindex pages,
 * canonical bridge pages, the root `/index.html` and `/404.html`), migrated
 * into the unified `audit-all` runner (issue #5874) so this walks dist/ once
 * alongside faqpage-validity/image-object-license instead of a second
 * full-corpus walk inside `gate:seo-source`, which vitest cannot bound —
 * see `tests/helpers/distHtmlScan.ts`.
 *
 * Two execution modes:
 *   1. Standalone CLI:  node scripts/audit-breadcrumb-coverage.mjs [...]
 *   2. Unified runner:  imported by scripts/audit-all.mjs via factory().
 */

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readFile, stat } from 'node:fs/promises';
import { relative } from 'node:path';
import { REDIRECT_STUB_MARKER } from '../build-plugins/shared/redirectStubMarker.mjs';
import { walkHtmlFiles, ROOT, DEFAULT_DIST } from './lib/audit-runner.mjs';
import { extractCanonical, normalizeUrl } from './audit-keyword-landing-coverage.mjs';
import { writeAuditReport } from './lib/auditReport.mjs';

const ALLOWED_MISSING = new Set(['/404.html', '/index.html', '/']);

const BREADCRUMB_JSONLD_RE = /"@type"\s*:\s*"BreadcrumbList"/;
// Quote-flexible: scripts/dist-shrink.mjs removes attribute quotes, so
// `name="robots" content="noindex,follow"` becomes
// `name=robots content="noindex,follow"` (commas force quotes, plain
// `name=robots` does not). Match both shapes.
const NOINDEX_RE =
  /<meta[^>]*\bname\s*=\s*["']?robots["']?[^>]*\bcontent\s*=\s*["']?[^"'>]*noindex/i;
// Canonical bridge pages consolidate crawl signals into their canonical
// target and never surface directly in SERPs — exempt. Prefer the shared
// structural marker; keep the phrase matcher for old artifacts emitted before
// every redirect-stub producer adopted the marker.
const BRIDGE_PAGE_RE = /Questa URL\s+(?:legacy|azienda|alias|di ricerca|dell[’'\\s]annuncio)/i;

/**
 * A page whose canonical names another URL is a bridge, whatever its text says:
 * the board's city filters (`localita-lugano` → `lugano`) are real pages with a
 * job list, so neither the marker nor the phrase matcher recognised them.
 */
function pointsElsewhere(html, url) {
  const canonical = extractCanonical(html);
  return canonical !== null && normalizeUrl(canonical) !== normalizeUrl(url);
}

function fileToUrlPath(relPath) {
  if (relPath === '/index.html') return '/index.html';
  if (relPath.endsWith('/index.html')) return relPath.slice(0, -'index.html'.length);
  return relPath;
}

// Mirrors scripts/audit-footer-root-presence.mjs::featureOf's
// relative(ROOT, file).replace(/^dist\//, '') pattern, with the leading
// slash tests/seo/breadcrumb-coverage.test.ts's ALLOWED_MISSING expects.
function toDistRelPath(absPath) {
  return `/${relative(ROOT, absPath).replace(/^dist\//, '')}`;
}

export function createAuditor(opts = {}) {
  const limit = opts.limit ?? 20;
  const offenders = [];

  return {
    name: 'breadcrumb-coverage',
    collect(file, html) {
      // Zero-byte files are corrupted artifacts (e.g. from an OOM crash
      // mid-build), not real indexable pages — skip rather than count as a
      // coverage gap.
      if (html.length === 0) return;
      const url = fileToUrlPath(toDistRelPath(file));
      if (ALLOWED_MISSING.has(url)) return;
      if (NOINDEX_RE.test(html)) return;
      if (html.includes(REDIRECT_STUB_MARKER) || BRIDGE_PAGE_RE.test(html)) return;
      if (!BREADCRUMB_JSONLD_RE.test(html) && !pointsElsewhere(html, url)) {
        offenders.push({ path: relative(ROOT, file), url, metric: 1 });
      }
    },
    report() {
      const passed = offenders.length === 0;
      return {
        passed,
        offendersTotal: offenders.length,
        offenders,
        threshold: { metric: 'count', value: 0, comparator: '<=' },
        extra: { limit },
        humanSummary: passed
          ? 'Breadcrumb coverage gate: 0 offenders'
          : `${offenders.length} page(s) missing BreadcrumbList JSON-LD`,
      };
    },
  };
}

export const factory = createAuditor;
export const auditor = factory();

// ─── Standalone CLI ──────────────────────────────────────────────────────────

async function standalone() {
  const args = process.argv.slice(2);
  const getArg = (name) => {
    const eq = args.find((a) => a.startsWith(`${name}=`));
    if (eq) return eq.slice(name.length + 1);
    const idx = args.indexOf(name);
    return idx === -1 ? undefined : args[idx + 1];
  };
  const limit = Number(getArg('--limit') ?? 20);
  const JSON_OUT = args.includes('--json');

  const s = await stat(DEFAULT_DIST).catch(() => null);
  if (!s || !s.isDirectory()) {
    console.error(`[audit-breadcrumb-coverage] ${DEFAULT_DIST} not found — run \`npm run build\` first.`);
    process.exit(2);
  }

  const a = createAuditor({ limit });
  const files = await walkHtmlFiles(DEFAULT_DIST);
  for (const file of files) {
    let html;
    try { html = await readFile(file, 'utf8'); }
    catch (err) {
      if (err.code === 'ENOENT') continue;
      throw err;
    }
    a.collect(file, html);
  }
  const result = await a.report();
  await writeAuditReport({
    audit: a.name,
    passed: result.passed,
    threshold: result.threshold,
    offenders: result.offenders.slice(0, 100),
  });

  if (JSON_OUT) {
    console.log(JSON.stringify({ total: result.offendersTotal, offenders: result.offenders.slice(0, limit) }, null, 2));
  } else if (result.passed) {
    console.log('✅ Breadcrumb coverage gate: 0 offenders.');
  } else {
    console.error(`❌ Breadcrumb coverage gate: ${result.offendersTotal} page(s) missing BreadcrumbList JSON-LD.`);
    console.error('');
    console.error(`Top ${Math.min(limit, result.offenders.length)} offenders:`);
    for (const o of result.offenders.slice(0, limit)) {
      console.error(`  - ${o.url}  (${o.path})`);
    }
    console.error('');
    console.error('Fix: emit a BreadcrumbList JSON-LD block on every indexable page (mirror: tests/seo/breadcrumb-coverage.test.ts).');
  }
  process.exit(result.passed ? 0 : 1);
}

const invokedDirectly = (() => {
  // Entrypoint canonico, non suffisso del path (#7292): `endsWith` diceva true
  // per QUALUNQUE entrypoint il cui `argv[1]` finisse con questo nome di file;
  // `realpathSync` copre l'invocazione via symlink, dove `argv[1]` e' il link.
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
})();

if (invokedDirectly) {
  standalone().catch((err) => {
    console.error('[audit-breadcrumb-coverage] fatal', err);
    process.exit(2);
  });
}
