#!/usr/bin/env node
/**
 * Pre-deploy check of the agent search Worker (deploy-agent-search-worker.yml):
 * builds the index from the live sources with the Worker's own code before
 * `wrangler deploy`, and fails when the build throws or comes out partial.
 *
 * Deploy run 50816351127 (2026-12-21) shipped a Worker whose every index build
 * failed: its source downloads sent no User-Agent, the site's router answers
 * 403 to that, and the search answered 503 until the next deploy. The live
 * check after the deploy saw it only once the Worker was out. Node's fetch
 * sends `User-Agent: node`, which the router refuses too, so a download that
 * forgets the Worker's own User-Agent fails here the same way, before it ships.
 *
 *   node scripts/agent-search-build-check.mjs
 */
import { SITE_PAGE_KINDS, fetchSourcesAndBuild } from '../infra/cloudflare-agent-search/agent-search.js';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';

const TAG = '[agent-search-build-check]';

/** Items per section of a built index; the 24 canton sections count as one. */
export function itemsBySection(index) {
  const counts = {};
  for (const row of index?.articles || []) {
    const key = String(row?.[0] || '').startsWith('canton-') ? 'canton-*' : String(row?.[0] || '');
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

/**
 * Builds the index and returns its per-section counts. Throws when the build
 * fails, when it comes out partial (the glossary and guides pages left out),
 * with the Worker's own warning as the cause, and when it has no calculator,
 * border crossing or job page: site-pages.js was not filled before the deploy.
 */
export async function checkAgentSearchBuild({
  build = fetchSourcesAndBuild,
  fetchImpl = (url, init) => fetch(url, init),
  now = Date.now(),
  log = console.log,
} = {}) {
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => {
    warnings.push(args.map(String).join(' '));
    warn(...args);
  };
  try {
    const started = Date.now();
    const index = await build({ fetchImpl, now });
    const counts = itemsBySection(index);
    log(`${TAG} ${index.indexedArticles} items, ${index.docs.length} documents in ${((Date.now() - started) / 1000).toFixed(1)}s: ${JSON.stringify(counts)}`);
    if (index.partial) {
      throw new Error(`the index came out partial (glossary and guides left out): ${warnings.join(' | ') || 'no cause logged'}`);
    }
    const absent = Object.keys(SITE_PAGE_KINDS).filter((kind) => !counts[kind]);
    if (absent.length) {
      throw new Error(`no page of kind ${absent.join(', ')}: run scripts/agent-search-site-pages.mjs first`);
    }
    return counts;
  } finally {
    console.warn = warn;
  }
}

if (isInvokedDirectly(import.meta.url)) {
  checkAgentSearchBuild().catch((error) => {
    console.error(`::error::${TAG} the agent search index does not build from the live sources: ${error?.message || error}`);
    process.exit(1);
  });
}
