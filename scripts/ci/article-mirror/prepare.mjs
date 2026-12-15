// Run from site checkout with Node 22 and the site's tsx loader.
// Offline: node --import tsx prepare.mjs unsealed-fixture.tar trusted-receipt.json output
// CI:      node --import tsx prepare.mjs --relay trusted-receipt.json output
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { articleMirrorRoles } from './roster.mjs';
import { publicReleaseApproval, validateMirrorPin, validateReleaseApproval } from './release-approval.mjs';

const relayOrigin = 'https://ci-corpus.frontaliereticino.ch';
const cap = 24 * 1024 * 1024;
const site = (path) => import(pathToFileURL(resolve(path)).href);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readSmallJson = async (response, readBoundedResponseBytes) => {
  const bytes = await readBoundedResponseBytes(response, 64 * 1024);
  assert(bytes?.length, 'Missing or oversized OIDC response');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
};

async function fetchMirror(expected) {
  const { requestGithubOidcToken } = await site('scripts/lib/source-relay-fetch.mjs');
  const { readBoundedResponseBytes, cancelReaderWithDeadline } =
    await site('scripts/lib/bounded-response-body.mjs');
  const signal = AbortSignal.timeout(20_000);
  const fetchOptions = { signal, cache: 'no-store', redirect: 'error' };
  const token = await requestGithubOidcToken({
    audience: relayOrigin,
    env: process.env,
    timeoutMs: 20_000,
    fetchImpl: async (url, init) => {
      const response = await fetch(url, { ...init, ...fetchOptions });
      if (!response.ok) await cancelReaderWithDeadline(response.body);
      return {
        ok: response.ok,
        status: response.status,
        json: () => readSmallJson(response, readBoundedResponseBytes),
      };
    },
  });
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error('Missing or invalid GitHub Actions OIDC token');
  }

  const response = await fetch(`${relayOrigin}/article-link-mirror.tar`, {
    ...fetchOptions,
    headers: {
      Authorization: `Bearer ${token}`,
      'Cache-Control': 'no-store',
    },
  });
  try {
    if (response.status !== 200) throw new Error(`Article relay returned HTTP ${response.status}`);
    const directives = response.headers.get('cache-control')?.toLowerCase().split(',').map((part) => part.trim());
    if (!directives?.includes('no-store')) throw new Error('Relay response is cacheable');
    if (response.headers.get('content-type') !== 'application/x-tar') throw new Error('Unexpected relay media type');
    if (response.headers.get('x-article-mirror-sha256') !== expected.archiveSha256) {
      throw new Error('Relay did not serve the approved mirror digest');
    }
    return await readBoundedResponseBytes(response, cap);
  } finally {
    if (!response.bodyUsed) await cancelReaderWithDeadline(response.body);
  }
}

async function main() {
  const [source, receipt, destination] = process.argv.slice(2);
  assert(source && receipt && destination && process.argv.length === 5, 'Expected source, receipt, destination');
  const expected = JSON.parse(await readFile(receipt, 'utf8'));
  validateMirrorPin(expected);
  if (source === '--relay') validateReleaseApproval(expected);

  const output = resolve(destination);
  const parent = dirname(output);
  assert.equal((await lstat(parent)).isDirectory(), true, 'Output parent must be a real directory');
  await lstat(output).then(() => { throw new Error('Output already exists'); },
    (error) => { if (error.code !== 'ENOENT') throw error; });

  let archive;
  if (source === '--relay') {
    archive = await fetchMirror(expected);
  } else {
    assert((await stat(source)).size <= cap, 'Fixture exceeds size limit');
    archive = await readFile(source);
  }
  if (!archive?.length || archive.length > cap || sha256(archive) !== expected.archiveSha256) {
    throw new Error('Article mirror bytes do not match the authorized digest');
  }

  const roles = await articleMirrorRoles();
  const { LINK_LOCALES } = await site('build-plugins/shared/relevantArticleLinks.ts');

  const staged = await mkdtemp(join(parent, '.article-links-'));
  try {
    const unpack = spawnSync('python3', [
      fileURLToPath(new URL('./materialize.py', import.meta.url)), staged, JSON.stringify({ roles, commit: expected.commit, manifestSha256: expected.manifestSha256, requireCanonical: expected.use === 'release', verifyCoverage: true }),
    ], { input: archive, timeout: 10_000, stdio: ['pipe', 'pipe', 'ignore'], encoding: 'utf8', maxBuffer: 64 * 1024 });
    if (unpack.status !== 0) throw new Error('Mirror inventory or extraction is invalid');

    const manifest = await readFile(join(staged, 'manifest.json'));
    if (sha256(manifest) !== expected.manifestSha256 || JSON.parse(manifest).commit !== expected.commit) {
      throw new Error('Article API manifest does not match the approved pin');
    }
    process.env.ARTICLE_LINKS_API_DIR = staged;
    const { loadArticleLinkIndex } = await site('build-plugins/shared/publishedArticleLinkIndex.ts');
    const warn = console.warn;
    let index;
    try {
      console.warn = () => {};
      index = await loadArticleLinkIndex();
    } finally {
      console.warn = warn;
    }
    if (index?.commit !== expected.commit || LINK_LOCALES.some((locale) => !index.byLocale[locale]?.length)) {
      throw new Error('Article link index did not compose with coverage in every locale');
    }

    const expectedCoverage = JSON.parse(unpack.stdout);
    for (const locale of LINK_LOCALES) {
      const actual = new Map();
      for (const article of index.byLocale[locale]) {
        actual.set(article.section, (actual.get(article.section) ?? 0) + 1);
      }
      for (const [section, totals] of Object.entries(expectedCoverage)) {
        if ((actual.get(section) ?? 0) !== totals[locale]) {
          throw new Error('Article link index disagrees with native section coverage');
        }
      }
    }
    if (source === '--relay') validateReleaseApproval(expected);
    if (source === '--relay' && process.env.ARTICLE_LINKS_APPROVAL_OUT) {
      await writeFile(process.env.ARTICLE_LINKS_APPROVAL_OUT, JSON.stringify(publicReleaseApproval(expected)), { flag: 'wx', mode: 0o600 });
    }
    if (process.env.ARTICLE_LINKS_ARCHIVE_OUT) {
      await writeFile(process.env.ARTICLE_LINKS_ARCHIVE_OUT, archive, { flag: 'wx', mode: 0o600 });
    }
    await rename(staged, output);
    console.log(JSON.stringify({
      commit: expected.commit,
      archiveSha256: expected.archiveSha256,
      files: Object.keys(roles).length,
      sectionCoverage: expectedCoverage,
      links: Object.fromEntries(LINK_LOCALES.map((locale) => [locale, index.byLocale[locale].length])),
    }));
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`article mirror preflight: ${error.message}`);
  process.exitCode = 1;
});
