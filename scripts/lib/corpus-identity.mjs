/**
 * The single place where the site names the account/repository that hosts the
 * article corpus (`frontaliere-articles`).
 *
 * Everything on the site that reads or writes the corpus derives from
 * `corpus-identity.json`: the Pages base of the published API, the owner of the
 * editorial shard repos, the Remote Config entry that holds the corpus PAT and
 * every `owner/repo` slug used by scripts and workflows. If the corpus account
 * ever has to be recreated elsewhere, change the JSON and run the tests: the
 * parity tests (`tests/corpus-identity.test.ts`) list every constant that
 * cannot import this module (the Cloudflare Worker, `functions/`, the files
 * shared byte-for-byte with the corpus) and fail until they agree.
 *
 * Workflows read a field with the CLI, never with a literal:
 *
 *   echo "CORPUS_REPOSITORY=$(node scripts/lib/corpus-identity.mjs fullName)" >> "$GITHUB_ENV"
 *
 * No network and no `process.env`. The browser bundle must NOT import this file
 * (it uses `node:` modules for the CLI): `articles-api-default-base.mjs` reads
 * the JSON directly.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import identity from './corpus-identity.json' with { type: 'json' };

/**
 * The slug and the Pages base must follow from owner + repo: a hand edit that changes one
 * field and not the others would point half the site at a different account.
 */
export function assertCorpusIdentityCoherent(candidate) {
  const { owner, repo, fullName, pagesBase } = candidate ?? {};
  if (typeof owner !== 'string' || !owner || typeof repo !== 'string' || !repo) {
    throw new Error('corpus-identity.json: owner and repo must be non-empty strings');
  }
  if (fullName !== `${owner}/${repo}`) {
    throw new Error(`corpus-identity.json: fullName "${fullName}" must be "${owner}/${repo}" (owner/repo)`);
  }
  const expectedPagesBase = `https://${owner}.github.io/${repo}`;
  if (pagesBase !== expectedPagesBase) {
    throw new Error(`corpus-identity.json: pagesBase "${pagesBase}" must be "${expectedPagesBase}"`);
  }
  return candidate;
}

assertCorpusIdentityCoherent(identity);

export const CORPUS_IDENTITY = Object.freeze({
  ...identity,
  patRemoteConfig: Object.freeze({ ...identity.patRemoteConfig }),
});

export const CORPUS_OWNER = CORPUS_IDENTITY.owner;
export const CORPUS_REPO = CORPUS_IDENTITY.repo;
export const CORPUS_FULL_NAME = CORPUS_IDENTITY.fullName;
export const CORPUS_PAGES_BASE = CORPUS_IDENTITY.pagesBase;
export const CORPUS_ARTICLE_SHARD_OWNER = CORPUS_IDENTITY.articleShardOwner;
export const CORPUS_PAT_REMOTE_CONFIG = CORPUS_IDENTITY.patRemoteConfig;

export const CORPUS_IDENTITY_FIELDS = Object.freeze([
  'owner',
  'repo',
  'fullName',
  'pagesBase',
  'articleShardOwner',
  'patRemoteConfig.namespace',
  'patRemoteConfig.key',
]);

/** Value of a dotted field (`owner`, `patRemoteConfig.key`); throws on an unknown field. */
export function corpusIdentityField(field) {
  const value = String(field).split('.').reduce((node, part) => (
    node !== null && typeof node === 'object' && Object.hasOwn(node, part) ? node[part] : undefined
  ), CORPUS_IDENTITY);
  if (typeof value !== 'string' || !value) {
    throw new Error(`unknown corpus identity field "${field}" (known: ${CORPUS_IDENTITY_FIELDS.join(', ')})`);
  }
  return value;
}

/** Whether a Git remote resolves to GitHub-owned hosts, including SCP-style SSH URLs. */
export function isGitHubRemote(remote) {
  if (typeof remote !== 'string' || !remote.trim()) return false;
  const value = remote.trim();
  const isGitHubHost = (hostname) => {
    const host = String(hostname).toLowerCase().replace(/\.+$/u, '');
    return host === 'github.com'
      || host.endsWith('.github.com')
      || host === 'githubusercontent.com'
      || host.endsWith('.githubusercontent.com')
      || host === 'github.io'
      || host.endsWith('.github.io');
  };

  try {
    return isGitHubHost(new URL(value).hostname);
  } catch {
    const scp = /^(?:[^/@:]+@)?([^/:]+):[^/].*$/u.exec(value);
    return Boolean(scp && isGitHubHost(scp[1]));
  }
}

/**
 * True when this file is the entry point. `process.argv[1]` is not always a
 * path: a script piped to `node -` (the `node --input-type=module - <<'NODE'`
 * heredocs in the workflows) or run with `-e` leaves `-` there, and
 * `realpathSync('-')` throws ENOENT at import time. Not resolvable = not main.
 */
function isMainModule() {
  try {
    return Boolean(process.argv[1])
      && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

function main(argv) {
  try {
    const [field] = argv;
    process.stdout.write(field
      ? `${corpusIdentityField(field)}\n`
      : `${JSON.stringify(CORPUS_IDENTITY, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}

if (isMainModule()) {
  main(process.argv.slice(2));
}
