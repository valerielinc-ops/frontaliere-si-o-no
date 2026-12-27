import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { collectSourceModuleFiles, importedSourceModules, JOBS_SEO_FINGERPRINT_INERT_MODULES } from '../../build-plugins/shared/incrementalHtmlReuse.mjs';
import { stripSourceComments } from './source-comments.mjs';

/**
 * Digest of the code that writes an expired-job page: the marked part of the
 * jobs plugin and, with all they import, the modules it uses. It is in the name
 * of the ledger (scripts/ci/expired-archive-plan.mjs), so the first build after
 * a change finds none and renders every page. Read from the source: a module
 * used there tomorrow counts without being listed anywhere.
 *
 * Not in it: the helpers the plugin itself declares outside the marked part
 * (the shell of the page, the FAQ). tests/expired-archive-revision.test.ts sees
 * those. The JSON tables are in the ledger (computeJobsSeoRenderDataDigest).
 */
const PLUGIN = 'build-plugins/jobsSeoPagesPlugin.ts';
const PAGE_CODE = /\/\/ BEGIN expired page\n([\s\S]*?)\/\/ END expired page\n/;
const IMPORT = /^[ \t]*import\s+(?!type\b)([^;'"]+?)\s+from\s*['"][^'"]+['"]/gm;

/** Used there, but a page kept online cannot have another text because of them. */
const WITHOUT_TEXT = new Set([
  // The suggested jobs, which may be a day behind.
  'build-plugins/shared/expiredRelatedJobsHtml.ts',
  'build-plugins/shared/jobCardHtml.ts',
  // Indexable pages only (JobPosting, sitemap, archive index): never kept.
  'build-plugins/shared/jobPostingSchema.ts',
  'build-plugins/shared/expiredArchiveIndex.ts',
  // Addresses: the ledger compares them.
  'build-plugins/shared/expiredArchiveRoute.ts',
  'build-plugins/shared/expiredDemandRoutes.ts',
  // Pages served by the Worker, not by a shard.
  'build-plugins/shared/expiredJobEdgePolicy.mjs',
  'scripts/lib/expired-job-edge-dataset.mjs',
]);

/** Modules the page code imports by themselves, without the ones above. */
const INERT = {
  ...JOBS_SEO_FINGERPRINT_INERT_MODULES,
  'build-plugins/shared/jobPostingSchema.ts': ['build-plugins/shared/archivedJobPosting.ts'],
};

const plain = (source) => stripSourceComments(source).replace(/\s+/g, ' ').trim();
const read = (rootDir, file) => fs.readFileSync(path.join(rootDir, file), 'utf8');
/** `a, b as c, type D` → a, c */
const localNames = (clause) => clause.replace(/[{}]/g, ',').split(',').map((part) => part.trim())
  .filter((part) => part && !part.startsWith('type ')).map((part) => part.split(/\s+/).pop());

export function expiredPageCode(rootDir) {
  const source = read(rootDir, PLUGIN);
  const text = plain(source.match(PAGE_CODE)?.[1] ?? '');
  if (!text) throw new Error(`${PLUGIN}: the code of the expired pages is not marked`);
  const words = new Set(text.match(/[\w$]+/g));
  const imports = [...stripSourceComments(source).matchAll(IMPORT)].filter(([, clause]) => localNames(clause).some((name) => words.has(name)));
  const entries = importedSourceModules(imports.map(([statement]) => `${statement.trim()};`).join('\n'), path.resolve(rootDir, PLUGIN), rootDir)
    .map((file) => path.relative(rootDir, file).replaceAll(path.sep, '/'))
    .filter((file) => !WITHOUT_TEXT.has(file) && !Object.hasOwn(JOBS_SEO_FINGERPRINT_INERT_MODULES, file));
  if (entries.length === 0) throw new Error(`${PLUGIN}: no module behind the expired pages`);
  return { text, modules: collectSourceModuleFiles(rootDir, entries, INERT).filter((file) => !file.endsWith('.json')) };
}

export function expiredPageCodeDigest(rootDir) {
  const { text, modules } = expiredPageCode(rootDir);
  const digest = createHash('sha256').update(text);
  for (const file of modules) digest.update(`\0${file}\0${plain(read(rootDir, file))}`);
  return digest.digest('hex').slice(0, 12);
}
