/**
 * Materialize one coherent corpus `content/` tree before an article rerender.
 * CI clones the corpus sparsely, checks out either its main branch or an
 * explicitly pinned published commit, validates the minimum shape, then
 * mirrors only that tree into the site. A caller that publishes against the
 * live API must pass the API manifest's commit; otherwise corpus/main can be
 * ahead of the registry and make a safe rerender impossible indefinitely.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { isCantonCorpusPath, mirrorTree } from './corpus-canton-exclusion.mjs';
import { isGitHubRemote } from './corpus-identity.mjs';
import { assertNoGitUrlRewrite } from './git-url-rewrite-guard.mjs';
import { destinationOnlyPaths, isPreservedTreePath } from './corpus-local-preserve.mjs';
import { COMMIT_RE as CORPUS_COMMIT_RE, normalizeCommit as normalizeCorpusCommit } from './articles-sync-pin.mjs';

// Never fall back to the retired GitHub corpus. A qualified replacement
// transport must be supplied explicitly as ARTICLES_CORPUS_REMOTE.
export const CORPUS_REMOTE = '';
const REQUIRED_FILES = [
  'blog-articles-data.ts',
  'swiss-articles-data.ts',
  'blog-meta-it.ts',
  'blog-meta-en.ts',
  'blog-meta-de.ts',
  'blog-meta-fr.ts',
  'blog-meta-ch-it.ts',
  'blog-meta-ch-en.ts',
  'blog-meta-ch-de.ts',
  'blog-meta-ch-fr.ts',
];
const BODY_DIRS = [
  ...['it', 'en', 'de', 'fr'].map((locale) => `blog-body/${locale}`),
  ...['it', 'en', 'de', 'fr'].map((locale) => `blog-body-ch/${locale}`),
];
const CORPUS_REGISTRY_FILES = Object.freeze({
  frontaliere: 'content/routerBlogData.ts',
  svizzera: 'content/routerSwissData.ts',
});
export { CORPUS_COMMIT_RE, normalizeCorpusCommit };

export function decideCorpusOverlayMode({ isCi = false, dryRun = false, explicit = false } = {}) {
  if (isCi === true || explicit === true) {
    return { mode: 'overlay', reason: isCi === true ? 'GitHub Actions' : 'flag esplicito' };
  }
  if (dryRun === true) {
    return { mode: 'local', reason: 'dry-run locale: si usa la copia locale senza modificare il tree' };
  }
  return {
    mode: 'refuse',
    reason: 'fuori da CI il corpus overlay richiede --allow-content-overlay oppure --dry-run',
  };
}
export function validateCorpusContentShape(contentRoot) {
  const missing = [];
  for (const rel of REQUIRED_FILES) {
    if (!fs.existsSync(path.join(contentRoot, rel))) missing.push(rel);
  }
  for (const rel of BODY_DIRS) {
    const dir = path.join(contentRoot, rel);
    const files = fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((name) => name.endsWith('.ts'))
      : [];
    if (files.length === 0) missing.push(`${rel}/*.ts`);
  }
  return { ok: missing.length === 0, missing };
}

function git(cwd, args) {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || 'nessun dettaglio').trim();
    throw new Error(`git ${args.join(' ')} fallito: ${detail}`);
  }
  return String(result.stdout || '').trim();
}

export function mirrorCorpusContent({ source, destination }) {
  const destinationOnly = destinationOnlyPaths({ src: source, dest: destination });
  mirrorTree(source, destination, {
    exclude: isCantonCorpusPath,
    preserve: (rel) => isPreservedTreePath(rel, destinationOnly),
  });
}

export function corpusRevisionFromCheckout(checkoutDir, ref = 'HEAD') {
  const commit = git(checkoutDir, ['rev-parse', ref]);
  const epoch = git(checkoutDir, ['show', '-s', '--format=%ct', commit]);
  const short = git(checkoutDir, ['rev-parse', '--short=12', commit]);
  return { commit, contentRevision: `${epoch}.${short}` };
}

/**
 * Return the mainline commit timestamp that last changed an article id's
 * membership in the current corpus registry. With the id present at HEAD this
 * is its latest introduction; with the id absent it is its latest retirement.
 * The hub freshness guard uses this timestamp to bound a no-publish handoff.
 *
 * The search is bounded on purpose. The CI clone has no blobs, and a pickaxe
 * needs the registry at every commit it visits: over the whole history that is
 * one lazy download per article ever generated. Only the newest change counts,
 * and only inside the window the caller can still act on, so the walk stops at
 * the first match and never looks before `sinceEpochSeconds`. A change that is
 * not in the window is reported as one second before it: older than anything
 * the caller tolerates, which is all it needs to know.
 */
export function corpusArticleChangeTimestamp(checkoutDir, section, id, { sinceEpochSeconds = null } = {}) {
  const registryPath = CORPUS_REGISTRY_FILES[section];
  if (!registryPath) throw new Error(`sezione corpus sconosciuta: ${section}`);
  const marker = `'${id}'`;
  const bounded = Number.isFinite(sinceEpochSeconds);
  const args = ['log', '--first-parent', '--max-count=1', '--format=%ct'];
  if (bounded) args.push(`--since=${new Date(Math.floor(sinceEpochSeconds) * 1000).toISOString()}`);
  args.push(`-S${marker}`, '--', registryPath);
  const newest = Number(git(checkoutDir, args).split('\n')[0]);
  if (Number.isFinite(newest) && newest > 0) return newest;
  return bounded ? Math.floor(sinceEpochSeconds) - 1 : null;
}

export function prepareCorpusContentOverlay({
  rootDir,
  remote = process.env.ARTICLES_CORPUS_REMOTE || CORPUS_REMOTE,
  commit = null,
  retainCheckout = false,
  logPrefix = '[rerender-article-corpus]',
} = {}) {
  const destination = path.join(rootDir, 'packages', 'articles', 'content');
  const pinnedCommit = commit === null || commit === undefined ? null : normalizeCorpusCommit(commit);
  if (commit !== null && commit !== undefined && !pinnedCommit) {
    throw new Error(`invalid corpus commit pin ${JSON.stringify(commit)} — expected a full SHA-1`);
  }
  const selectedRemote = String(remote ?? '').trim();
  if (!selectedRemote) {
    throw new Error('no qualified corpus remote configured; refusing the retired GitHub fallback');
  }
  if (isGitHubRemote(selectedRemote)) {
    throw new Error('GitHub corpus transports are prohibited; use the qualified Forgejo source');
  }
  assertNoGitUrlRewrite(selectedRemote);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'frontaliere-corpus-overlay-'));
  let retained = false;
  try {
    const clone = spawnSync(
      'git',
      ['clone', '--quiet', '--filter=blob:none', '--no-checkout', selectedRemote, temporary],
      { encoding: 'utf8' },
    );
    if (clone.status !== 0) {
      throw new Error(`clone corpus fallito: ${String(clone.stderr || clone.stdout || 'nessun dettaglio').trim()}`);
    }
    git(temporary, ['sparse-checkout', 'set', '--no-cone', 'content']);
    const checkoutRef = pinnedCommit ?? 'refs/remotes/origin/main';
    if (pinnedCommit) {
      const present = spawnSync(
        'git',
        ['-C', temporary, 'cat-file', '-e', `${pinnedCommit}^{commit}`],
        { encoding: 'utf8' },
      );
      if (present.status !== 0) {
        const fetched = spawnSync(
          'git', ['-C', temporary, 'fetch', '--quiet', 'origin', pinnedCommit],
          { encoding: 'utf8' },
        );
        if (fetched.status !== 0) {
          throw new Error(
            `corpus commit ${pinnedCommit} non disponibile: `
            + String(fetched.stderr || fetched.stdout || 'nessun dettaglio').trim(),
          );
        }
      }
    }
    git(temporary, ['checkout', '--quiet', '--detach', checkoutRef]);

    const source = path.join(temporary, 'content');
    const shape = validateCorpusContentShape(source);
    if (!shape.ok) throw new Error(`tree corpus snapshot monco: mancano ${shape.missing.join(', ')}`);
    mirrorCorpusContent({ source, destination });

    const revision = corpusRevisionFromCheckout(temporary);
    console.log(`${logPrefix} corpus content pinned to ${revision.commit} (${revision.contentRevision})`);
    if (retainCheckout) {
      retained = true;
      return {
        ...revision,
        checkoutDir: temporary,
        cleanup: () => fs.rmSync(temporary, { recursive: true, force: true }),
      };
    }
    return revision;
  } finally {
    if (!retained) fs.rmSync(temporary, { recursive: true, force: true });
  }
}
