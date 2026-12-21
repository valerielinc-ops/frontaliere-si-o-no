/**
 * The consistency pin that makes `tests/blog-slugs-sitemap-sync.test.ts` a gate
 * on real divergence instead of a race detector (issue #5298).
 *
 * That gate compares the slug registry against the committed sitemaps. Both were
 * written by ONE run of `sync-articles-sitemaps.yml`, but from two sources with
 * different freshness — `pull-articles-corpus.mjs` cloned the corpus repo's
 * branch tip, `pull-articles-api.mjs` fetches the API built from an earlier
 * state of it. The pair could therefore disagree with nobody at fault, and the
 * tell was that the SIGN inverted between runs: slugs missing from the sitemap
 * while the API lagged, sitemap URLs missing from the registry once an article
 * had been withdrawn upstream but was still in the published surface.
 *
 * The invariant this file defends: the two artifacts describe the SAME corpus
 * commit, or neither is written. Two properties, tested at the level each one
 * actually lives at:
 *
 *   1. the decision itself (`pinVerdict`) — pure, so tested as a unit;
 *   2. the corpus pull checking out the API's commit rather than the tip, and
 *      SKIPPING when it cannot — tested by running the real script against a
 *      throwaway git remote, because "which commit got checked out" is not a
 *      value the script returns, it is what it did;
 *
 * Not covered here, deliberately: the happy path all the way to a mirrored tree.
 * It needs a fixture above `MIN_BODY_FILES` (5000) plus parseable registries and
 * a redirect ledger on both sides — scaffolding whose upkeep would exceed what
 * it proves, given the pin is already observable at the checkout.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  COMMIT_RE,
  PIN_ENV,
  normalizeCommit,
  pinVerdict,
} from '../scripts/lib/articles-sync-pin.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORPUS_SCRIPT = path.join(ROOT, 'scripts', 'pull-articles-corpus.mjs');
const CHUNKER_SCRIPT = path.join(ROOT, 'scripts', 'lib', 'blog-article-registry-chunker.mjs');
const API_SCRIPT = path.join(ROOT, 'scripts', 'pull-articles-api.mjs');

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

// ─────────────────────────────────────────────────────────────────────────────
// 1. The decision
// ─────────────────────────────────────────────────────────────────────────────

describe('pinVerdict: which runs are allowed to write', () => {
  it('accepts a full sha and hands it back normalised', () => {
    const v = pinVerdict({ pinned: null, manifestCommit: `  ${SHA_A.toUpperCase()}  ` });
    expect(v.ok).toBe(true);
    expect(v.commit).toBe(SHA_A);
  });

  it('accepts a pin that still matches what the API reports', () => {
    expect(pinVerdict({ pinned: SHA_A, manifestCommit: SHA_A })).toMatchObject({
      ok: true,
      commit: SHA_A,
    });
  });

  it('refuses when the API moved off the pin — the corpus is already mirrored elsewhere', () => {
    const v = pinVerdict({ pinned: SHA_A, manifestCommit: SHA_B });
    expect(v.ok).toBe(false);
    expect(v.kind).toBe('moved');
    // Both shas in the reason: a run log that names only one leaves the reader
    // guessing which half of the pair is the stale one.
    expect(v.reason).toContain(SHA_A);
    expect(v.reason).toContain(SHA_B);
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['not a string', 12345],
    // The pin's only job is to be the argument of `git fetch origin <sha>`, and
    // the protocol resolves nothing shorter than a full sha. A short one is not
    // a weaker pin, it is a guaranteed skip that would read as a stuck mirror.
    ['an abbreviated sha', SHA_A.slice(0, 12)],
    ['a placeholder', 'unknown'],
    ['not hex', 'z'.repeat(40)],
  ])('refuses a manifest whose commit is %s', (_label, value) => {
    const v = pinVerdict({ pinned: null, manifestCommit: value as never });
    expect(v.ok).toBe(false);
    expect(v.kind).toBe('no-commit');
  });

  it('normalizeCommit and COMMIT_RE agree on what a pin is', () => {
    expect(normalizeCommit(SHA_A)).toBe(SHA_A);
    expect(normalizeCommit(SHA_A.slice(0, 39))).toBeNull();
    expect(COMMIT_RE.test(SHA_A)).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. The corpus pull, run for real against a throwaway remote
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A tiny corpus repo with two commits, so "tip" and "the API's commit" differ.
 *
 * `extraFiles` pads it past MIN_BODY_FILES for the one test that has to get past
 * the absolute floor; every other test wants the cheap version, so padding is
 * opt-in rather than the default.
 */
function makeCorpusRemote(
  { extraFiles = 0 }: { extraFiles?: number } = {},
): { url: string; dir: string; head: string; older: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'corpus-remote-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, ...args], { encoding: 'utf-8' }).trim();

  execFileSync('git', ['init', '--quiet', '--initial-branch', 'main', dir]);
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Fixture');
  // The two capabilities the script's fetch relies on. GitHub enables the
  // reachable-SHA1 variant of the first (verified against the real mirror: the
  // published manifest's commit fetches cleanly while `main` is ahead of it),
  // and the partial-clone filter; a bare local remote enables neither by default.
  git('config', 'uploadpack.allowAnySHA1InWant', 'true');
  git('config', 'uploadpack.allowFilter', 'true');

  let older: string;
  let head: string;
  if (extraFiles > 0) {
    // The large-floor case needs real Git tree entries, but not 5,000
    // writeFileSync/add operations just to construct them. Reuse the same blob
    // (as Git's object store already does for identical contents) and build the
    // two trees directly; the tested pull still performs the real checkout of
    // every file.
    const writeBlob = (contents: string) => execFileSync(
      'git', ['-C', dir, 'hash-object', '-w', '--stdin'],
      { encoding: 'utf-8', input: contents },
    ).trim();
    const writeTree = (entries: string) => execFileSync(
      'git', ['-C', dir, 'mktree'],
      { encoding: 'utf-8', input: entries },
    ).trim();
    const createCommit = (tree: string, parent: string | null, message: string) => git(
      'commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message,
    );
    const paddingBlob = writeBlob('x');
    const registryBlob = writeBlob('export const articles = [];\n');
    const treeForMarker = (marker: string) => {
      const markerBlob = writeBlob(marker);
      const contentEntries = [
        `100644 blob ${markerBlob}\tmarker.txt`,
        `100644 blob ${registryBlob}\tblog-articles-data.ts`,
        `100644 blob ${registryBlob}\tswiss-articles-data.ts`,
        ...Array.from(
          { length: extraFiles },
          (_, i) => `100644 blob ${paddingBlob}\tpad-${i}.txt`,
        ),
      ].sort().join('\n') + '\n';
      const contentTree = writeTree(contentEntries);
      return writeTree(`040000 tree ${contentTree}\tcontent\n`);
    };
    older = createCommit(treeForMarker('older\n'), null, 'older');
    head = createCommit(treeForMarker('newer\n'), older, 'newer');
    git('update-ref', 'refs/heads/main', head);
  } else {
    fs.mkdirSync(path.join(dir, 'content'));
    fs.writeFileSync(path.join(dir, 'content', 'marker.txt'), 'older\n');
    git('add', '-A');
    git('commit', '--quiet', '-m', 'older');
    older = git('rev-parse', 'HEAD');

    fs.writeFileSync(path.join(dir, 'content', 'marker.txt'), 'newer\n');
    git('add', '-A');
    git('commit', '--quiet', '-m', 'newer');
    head = git('rev-parse', 'HEAD');
  }

  return { url: `file://${dir}`, dir, head, older };
}

/**
 * A checkout for the script to write into. Only the paths it reads before the
 * pin decision matter, so this stays deliberately thin.
 */
function makeSiteCheckout(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-checkout-'));
  fs.mkdirSync(path.join(dir, 'packages', 'articles', 'content'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'packages', 'articles', 'content', 'sentinel.txt'),
    'must survive a skipped sync\n',
  );
  return dir;
}

/**
 * Async on purpose: the manifest server lives in THIS process, so a blocking
 * spawnSync would park the event loop and the child's first fetch would hang
 * against a server that cannot answer. The deadlock looks exactly like a slow
 * test, which is why it is worth saying out loud.
 */
function runScript(
  script: string,
  cwd: string,
  env: Record<string, string>,
): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script], {
      cwd,
      env: {
        ...process.env,
        // The sandbox exports a proxy; the fixture server is loopback.
        NO_PROXY: '127.0.0.1,localhost',
        no_proxy: '127.0.0.1,localhost',
        ...env,
      },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });
}

describe('pull-articles-corpus: the corpus follows the published API, not the branch tip', () => {
  let server: http.Server;
  let apiBase: string;
  let manifestBody: string;
  let requestCount = 0;
  const cleanup: string[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      requestCount += 1;
      if (req.url === '/articles.json' || req.url === '/swiss-articles.json') {
        res.writeHead(200, { 'content-type': 'application/json' }).end('[]');
        return;
      }
      if ((req.url ?? '').replace(/^\//, '') !== 'manifest.json') {
        res.writeHead(404).end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(manifestBody);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    apiBase = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    for (const d of cleanup) fs.rmSync(d, { recursive: true, force: true });
  });

  const manifest = (commit: unknown) =>
    JSON.stringify({ schema: 1, commit, counts: { articles: 0, swissArticles: 0 }, files: { 'articles.json': 2, 'swiss-articles.json': 2 } });

  it.each([
    ['', /ARTICLES_CORPUS_REMOTE is required/u],
    ['https://github.com/owner/frontaliere-articles.git', /GitHub corpus transports are prohibited/u],
    ['git@github.com:owner/frontaliere-articles.git', /GitHub corpus transports are prohibited/u],
  ])('fails before API access when the source is not a qualified private remote: %s', async (remote, expected) => {
    const site = makeSiteCheckout();
    cleanup.push(site);
    const requestsBefore = requestCount;

    const { code, out } = await runScript(CORPUS_SCRIPT, site, {
      ARTICLES_API_BASE: apiBase,
      ARTICLES_CORPUS_REMOTE: remote,
    });

    expect(code).not.toBe(0);
    expect(out).toMatch(expected);
    expect(requestCount).toBe(requestsBefore);
    expect(fs.readFileSync(path.join(site, 'packages/articles/content/sentinel.txt'), 'utf8'))
      .toBe('must survive a skipped sync\n');
  });

  it('fails before API access when Git would rewrite the source URL', async () => {
    const site = makeSiteCheckout();
    cleanup.push(site);
    const requestsBefore = requestCount;

    const { code, out } = await runScript(CORPUS_SCRIPT, site, {
      ARTICLES_API_BASE: apiBase,
      ARTICLES_CORPUS_REMOTE: 'https://forgejo.example.invalid/owner/corpus.git',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'url.file:///nonexistent-corpus/.insteadOf',
      GIT_CONFIG_VALUE_0: 'https://forgejo.example.invalid/',
    });

    expect(code).not.toBe(0);
    expect(out).toContain('Git URL rewrite applies to corpus source; refusing access');
    expect(requestCount).toBe(requestsBefore);
    expect(fs.readFileSync(path.join(site, 'packages/articles/content/sentinel.txt'), 'utf8'))
      .toBe('must survive a skipped sync\n');
  });

  it('checks out the commit the manifest names even when the mirror has moved past it', async () => {
    const remote = makeCorpusRemote();
    const site = makeSiteCheckout();
    cleanup.push(remote.dir, site);
    manifestBody = manifest(remote.older);

    const { out } = await runScript(CORPUS_SCRIPT, site, {
      ARTICLES_API_BASE: apiBase,
      ARTICLES_CORPUS_REMOTE: remote.url,
    });

    // The property under test. Before the fix the clone took `--branch main` and
    // this line would have named the tip — the sitemaps being written by the
    // sibling step describe `remote.older`, so a registry from `remote.head` is
    // the mismatch the whole gate trips on.
    expect(out).toContain(`corpus pinned to ${remote.older}`);
    expect(out).not.toContain(`corpus pinned to ${remote.head}`);
    // And it says so: a pin that silently differs from the tip is a fact the
    // next person debugging a stale hub needs in the log.
    expect(out).toContain(remote.head.slice(0, 8));
  });

  it('takes the tip when the API is already caught up with it', async () => {
    const remote = makeCorpusRemote();
    const site = makeSiteCheckout();
    cleanup.push(remote.dir, site);
    manifestBody = manifest(remote.head);

    const { out } = await runScript(CORPUS_SCRIPT, site, {
      ARTICLES_API_BASE: apiBase,
      ARTICLES_CORPUS_REMOTE: remote.url,
    });

    expect(out).toContain(`corpus pinned to ${remote.head} (main tip)`);
  });

  it('SKIPS, writing nothing, when the mirror cannot serve the commit the API names', async () => {
    const remote = makeCorpusRemote();
    const site = makeSiteCheckout();
    cleanup.push(remote.dir, site);
    // A well-formed sha that is simply not in this repo — what a force-push or a
    // mirror that has not received the publisher's push yet looks like.
    manifestBody = manifest('c0ffee'.repeat(6) + 'cafe');

    const { code, out } = await runScript(CORPUS_SCRIPT, site, {
      ARTICLES_API_BASE: apiBase,
      ARTICLES_CORPUS_REMOTE: remote.url,
    });

    // Exit 0: a skip is not a failure. Nothing was written, so the committed
    // pair is still internally consistent and the next dispatch retries. Making
    // this red would put the gate's own flakiness back one layer down.
    expect(code).toBe(0);
    expect(out).toContain('::warning::[pull-articles-corpus] sync skipped');
    // Untouched — not "restored afterwards". The decision happens before the
    // mirror, so there is no window in which the registry is half-replaced.
    expect(
      fs.readFileSync(path.join(site, 'packages/articles/content/sentinel.txt'), 'utf-8'),
    ).toBe('must survive a skipped sync\n');
  });

  /**
   * The condition the pin MAKES normal, so it gets a real fixture rather than a
   * note. Pinning means checking out a commit that is at or behind the corpus
   * tip, so a sync landing while the API catches up legitimately sees fewer
   * files than the tree this repo already committed. That used to be `refusing`
   * — measured on the first real run of the pinned code: mirror at b8669256 with
   * 15090 files, published API still at c6897c28 with 15088, and the sync would
   * have sat red for hours over something the next publish clears.
   *
   * The fixture pays MIN_BODY_FILES (5000) because the absolute floor is checked
   * first and must stay a hard refusal: under the pin no genuine corpus commit is
   * that small, so a tree below it means a broken clone, not a lagging producer.
   */
  it('SKIPS rather than refuses when the pinned commit is behind the corpus already committed here', async () => {
    const remote = makeCorpusRemote({ extraFiles: 5000 });
    const site = makeSiteCheckout();
    cleanup.push(remote.dir, site);
    // One more file than the pinned tree carries: the shape of a site whose
    // registry came from a later publish than the one the API is serving.
    const dest = path.join(site, 'packages', 'articles', 'content');
    for (let i = 0; i < 5003; i++) fs.writeFileSync(path.join(dest, `f${i}.txt`), 'x');
    manifestBody = manifest(remote.head);

    const { code, out } = await runScript(CORPUS_SCRIPT, site, {
      ARTICLES_API_BASE: apiBase,
      ARTICLES_CORPUS_REMOTE: remote.url,
    });

    expect(code).toBe(0);
    expect(out).toContain('::warning::[pull-articles-corpus] sync skipped');
    expect(out).toContain('has not caught up');
    // Still not a mirror: a shrunken corpus reaches the checkout on neither path.
    expect(fs.existsSync(path.join(dest, 'sentinel.txt'))).toBe(true);
  });

  it('SKIPS when the manifest carries no usable commit — there is nothing to pin to', async () => {
    const remote = makeCorpusRemote();
    const site = makeSiteCheckout();
    cleanup.push(remote.dir, site);
    manifestBody = manifest(null);

    const { code, out } = await runScript(CORPUS_SCRIPT, site, {
      ARTICLES_API_BASE: apiBase,
      ARTICLES_CORPUS_REMOTE: remote.url,
    });

    expect(code).toBe(0);
    expect(out).toContain('::warning::[pull-articles-corpus] sync skipped');
    expect(out).toContain('no usable commit');
  });
});

describe('pull-articles-api: refuses to write sitemaps the registry will not match', () => {
  let server: http.Server;
  let apiBase: string;
  let manifestBody: string;
  const cleanup: string[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if ((req.url ?? '').replace(/^\//, '') !== 'manifest.json') {
        res.writeHead(404).end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(manifestBody);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    apiBase = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    for (const d of cleanup) fs.rmSync(d, { recursive: true, force: true });
  });

  it('skips when the surface moved between the corpus clone and this pull', async () => {
    const site = fs.mkdtempSync(path.join(os.tmpdir(), 'site-api-'));
    cleanup.push(site);
    fs.mkdirSync(path.join(site, 'public'));
    manifestBody = JSON.stringify({ commit: SHA_B, counts: { articles: 3116, sitemapArchiveUrls: 1 } });

    const { code, out } = await runScript(API_SCRIPT, site, {
      ARTICLES_API_BASE: apiBase,
      // What the corpus pull exported before the ~15k-file clone. nanako
      // publishes every 10-20 minutes during generation hours, so this window is
      // measured, not hypothetical.
      [PIN_ENV]: SHA_A,
    });

    expect(code).toBe(0);
    expect(out).toContain('::warning::[pull-articles-api] sync skipped');
    // It bails at the manifest, before fetching — let alone writing — any of the
    // artifacts. The 404-only fixture server proves it: reaching the
    // sitemaps would have failed loudly instead.
    expect(fs.readdirSync(path.join(site, 'public'))).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. The workflow, which is where a half-commit would actually happen
// ─────────────────────────────────────────────────────────────────────────────
