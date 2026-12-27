import { createHash } from 'node:crypto';
import fs from 'node:fs';

/**
 * Archive lane: a complete build renders every expired-job page and leaves a
 * ledger; the builds after it skip the pages whose result cannot have changed
 * and leave the published copy online. Shared by the prep step that chooses
 * (scripts/ci/expired-archive-plan.mjs), the builder and the shard publisher.
 */

/**
 * Raise it, in a PR, to have the next build render every expired-job page: no
 * ledger carries the new number yet. Most changes of the code that writes them
 * do it by themselves (expired-archive-render-code.mjs); for the others
 * tests/expired-archive-revision.test.ts asks for it. Enough by itself when the
 * pages online are to be replaced for any other reason.
 */
export const EXPIRED_ARCHIVE_REVISION = 1;

export const EXPIRED_ARCHIVE_LOCALES = Object.freeze(['it', 'en', 'de', 'fr']);
export const EXPIRED_ARCHIVE_PLAN_VERSION = 1;

export const EXPIRED_LEDGER_ARTIFACT_PREFIX = 'expired-archive-ledger-';
/** Artifact with the ledger of one language of a complete build, made by `code` (expiredPageCodeDigest). */
export const expiredLedgerArtifactName = (code, locale) => `${EXPIRED_LEDGER_ARTIFACT_PREFIX}r${EXPIRED_ARCHIVE_REVISION}-${code}-${locale}`;

/**
 * In a shard: run ids of the last complete build published there and of the one
 * before it. A build starts while the previous one is still being published: it
 * may rely on a ledger that is the second by the time its own pages go online.
 */
export const SHARD_ARCHIVE_RUN_FILE = '.shard-archive-run';
/** In a shard: archive pages replaced or removed since that complete build. */
export const SHARD_ARCHIVE_CHANGED_FILE = '.shard-archive-changed';
/** In a shard: pages the fast lane wrote since a build last rendered them. */
export const SHARD_FAST_PAGES_FILE = '.shard-fast-pages';

/** Manifest kind of an expired-job page. */
export const ARCHIVE_KIND = 'expired-soft-landing';
/** Version of the list of pages left out (scripts/ci/shard-retained.mjs). */
export const RETAINED_LIST_VERSION = 1;

/** What the build declares in its manifest footer about the list it wrote. */
export function describeRetainedList(file) {
  const data = fs.readFileSync(file);
  return {
    sha256: createHash('sha256').update(data).digest('hex'),
    retained: data.toString('utf8').split('\n').filter((line) => line.startsWith('R\t')).length,
  };
}

/** Undeclared removals a shard accepts, over its published archive pages. */
export function undeclaredLimit(archivePages) {
  return Math.max(10, Math.floor(archivePages * 0.0025));
}

/** Pages of other kinds that a short build removes from a shard, over its published files, before someone is told. */
export function ordinaryLimit(files) {
  return Math.max(100, Math.floor(files * 0.01));
}

export function isRunId(value) {
  return typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value);
}

/** The runs a shard is signed with, newest first; none when it is not. */
export function parseArchiveSignature(text) {
  const runs = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  return runs.length <= 2 && runs.every(isRunId) ? runs : [];
}

/** Path of a section's pages under dist, as the shards publish it. */
export function sectionScope(locale, slug) {
  return locale === 'it' ? slug : `${locale}/${slug}`;
}

/**
 * The plan of one build, the same for its four languages:
 *   {"version":1,"mode":"complete","reason":"…"}
 *   {"version":1,"mode":"reuse","reason":"…","run":"123","scopes":["en/find-jobs-uri"],"rewritten":["en/find-jobs-uri/a"]}
 * `run` wrote the ledger, `scopes` are the sections where its pages are online,
 * `rewritten` the pages another writer replaced since. Throws on anything else.
 */
export function parseExpiredArchivePlan(text) {
  const plan = JSON.parse(text);
  if (plan?.version !== EXPIRED_ARCHIVE_PLAN_VERSION) throw new Error(`archive plan: versione ${plan?.version} non supportata`);
  if (plan.mode === 'complete') return { mode: 'complete', reason: String(plan.reason ?? '') };
  const strings = (value) => Array.isArray(value) && value.every((entry) => typeof entry === 'string' && entry !== '');
  if (plan.mode !== 'reuse' || !isRunId(plan.run) || !strings(plan.scopes) || !strings(plan.rewritten)) {
    throw new Error('archive plan: contenuto non valido');
  }
  return { mode: 'reuse', reason: String(plan.reason ?? ''), run: plan.run, scopes: plan.scopes, rewritten: plan.rewritten };
}
