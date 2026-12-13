// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import identity from '../scripts/lib/corpus-identity.json';
import {
  assertCorpusIdentityCoherent,
  CORPUS_ARTICLE_SHARD_OWNER,
  CORPUS_FULL_NAME,
  CORPUS_IDENTITY,
  CORPUS_IDENTITY_FIELDS,
  CORPUS_OWNER,
  CORPUS_PAGES_BASE,
  CORPUS_PAT_REMOTE_CONFIG,
  CORPUS_REPO,
  corpusIdentityField,
  isGitHubRemote,
} from '../scripts/lib/corpus-identity.mjs';
import { DEFAULT_ARTICLES_API_BASE } from '../scripts/lib/articles-api-default-base.mjs';
import { CORPUS_REPOSITORY } from '../scripts/ci/lib/corpus-account-pause.mjs';
import { CORPUS_PAT_ENV, corpusGitHubPatFailure, readCorpusGitHubPat, resolveCorpusGitHubPat } from '../scripts/lib/corpus-github-pat.mjs';
import { LOOP_CLOCK_CORPUS_REPOSITORY } from '../functions/src/loopClockTable.js';
import { CORPUS_GITHUB_PAT_KEY } from '../functions/src/remoteConfigSecrets.js';
import { CORPUS_REMOTE } from '../scripts/lib/article-corpus-overlay.mjs';
import { CORPUS_REPOSITORY as BRIDGE_CORPUS_REPOSITORY } from '../.github/actions/claude-codex-fallback/gh-bridge-server.mjs';

const ROOT = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const json = (file: string) => JSON.parse(read(file)) as Record<string, string>;

/** Whether a no-cone sparse-checkout pattern list (gitignore style, `!` negates) fetches `file`. */
function sparseCovers(patterns: string[], file: string): boolean {
  const norm = (pattern: string) => pattern.replace(/^!/u, '').replace(/^\//u, '').replace(/\/$/u, '');
  const hit = (pattern: string) => {
    const p = norm(pattern);
    return p === '*' || file === p || file.startsWith(`${p}/`);
  };
  let covered = false;
  for (const pattern of patterns) {
    if (!pattern || pattern.startsWith('#')) continue;
    if (pattern.startsWith('!')) {
      if (hit(pattern)) covered = false;
    } else if (hit(pattern)) {
      covered = true;
    }
  }
  return covered;
}

describe('corpus identity: the one place that names the corpus account', () => {
  it('has the contract schema and is internally consistent', () => {
    expect(Object.keys(identity).sort()).toEqual(
      ['articleShardOwner', 'fullName', 'owner', 'pagesBase', 'patRemoteConfig', 'repo'],
    );
    expect(identity.fullName).toBe(`${identity.owner}/${identity.repo}`);
    expect(identity.pagesBase).toBe(`https://${identity.owner}.github.io/${identity.repo}`);
    expect(identity.patRemoteConfig.namespace).toBe('firebase-server');
    expect(identity.patRemoteConfig.key).toBe(`GITHUB_PAT_${identity.owner.toUpperCase().replace(/-/gu, '_')}`);
  });

  it('refuses an identity whose slug or Pages base do not follow from owner and repo', () => {
    expect(assertCorpusIdentityCoherent(identity)).toBe(identity);
    expect(() => assertCorpusIdentityCoherent({ ...identity, fullName: `other/${identity.repo}` }))
      .toThrow(/fullName .* must be/u);
    expect(() => assertCorpusIdentityCoherent({ ...identity, pagesBase: 'https://other.github.io/frontaliere-articles' }))
      .toThrow(/pagesBase .* must be/u);
    expect(() => assertCorpusIdentityCoherent({ ...identity, repo: '' })).toThrow(/owner and repo/u);
    expect(() => assertCorpusIdentityCoherent(null)).toThrow(/owner and repo/u);
  });

  it('exports the read identity and rejects GitHub-owned source transports', () => {
    expect(CORPUS_IDENTITY.fullName).toBe(identity.fullName);
    expect([CORPUS_OWNER, CORPUS_REPO, CORPUS_FULL_NAME, CORPUS_PAGES_BASE, CORPUS_ARTICLE_SHARD_OWNER])
      .toEqual([identity.owner, identity.repo, identity.fullName, identity.pagesBase, identity.articleShardOwner]);
    expect(CORPUS_PAT_REMOTE_CONFIG).toEqual(identity.patRemoteConfig);
    expect(Object.isFrozen(CORPUS_IDENTITY)).toBe(true);
  });

  it.each([
    'https://github.com/owner/repo.git',
    'https://api.github.com/repos/owner/repo',
    'ssh://git@github.com/owner/repo.git',
    'git@github.com:owner/repo.git',
    'https://github.com.:443/owner/repo.git',
    'https://raw.githubusercontent.com/owner/repo/main/file',
    'https://owner.github.io/repo/',
  ])('recognizes GitHub-owned transport host %s', (remote) => {
    expect(isGitHubRemote(remote)).toBe(true);
  });

  it.each([
    'https://forgejo.example.invalid/owner/repo.git',
    'ssh://git@forgejo.example.invalid/owner/repo.git',
    'https://github.com.attacker.invalid/owner/repo.git',
    'file:///var/tmp/corpus.git',
  ])('does not classify a non-GitHub transport as GitHub: %s', (remote) => {
    expect(isGitHubRemote(remote)).toBe(false);
  });

  it.each(CORPUS_IDENTITY_FIELDS)('reads the dotted field %s', (field) => {
    const expected = field.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], identity);
    expect(corpusIdentityField(field)).toBe(expected);
  });

  it('rejects an unknown or non-scalar field', () => {
    expect(() => corpusIdentityField('nope')).toThrow(/unknown corpus identity field/u);
    expect(() => corpusIdentityField('patRemoteConfig')).toThrow(/unknown corpus identity field/u);
  });

  it('is usable from a workflow step through the CLI', () => {
    const run = (...args: string[]) => spawnSync(process.execPath, ['scripts/lib/corpus-identity.mjs', ...args], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(run('fullName').stdout).toBe(`${identity.fullName}\n`);
    expect(run('patRemoteConfig.key').stdout).toBe(`${identity.patRemoteConfig.key}\n`);
    expect(JSON.parse(run().stdout)).toEqual(identity);
    const unknown = run('nope');
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain('unknown corpus identity field');
  });

  // issue-fix imports these through `node --input-type=module - <<'NODE'`, where
  // process.argv[1] is '-': an unguarded realpathSync('-') threw ENOENT at import.
  it('can be imported from a script piped to `node -` (argv[1] is "-")', () => {
    const modules = [
      'scripts/lib/corpus-identity.mjs',
      'scripts/ci/lib/corpus-account-pause.mjs',
      'scripts/ci/export-corpus-github-pat.mjs',
      'scripts/ci/audit-corpus-identity-refs.mjs',
      'scripts/ci/needs-human-prepass.mjs',
      'functions/src/generationWorkflowContract.js',
    ];
    const run = spawnSync(process.execPath, ['--input-type=module', '-'], {
      cwd: ROOT,
      encoding: 'utf8',
      input: `${modules.map((file) => `await import(${JSON.stringify(`./${file}`)});`).join('\n')}\nconsole.log('imported');\n`,
    });
    expect(run.stderr).not.toContain('ENOENT');
    expect(run.status).toBe(0);
    expect(run.stdout).toBe('imported\n');
  });
});

describe('everything on the site derives from the identity', () => {
  it('pause repository and PAT key follow the JSON', async () => {
    expect(CORPUS_REPOSITORY).toBe(identity.fullName);

    const calls: string[] = [];
    const token = await readCorpusGitHubPat(
      { FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: 'demo-project' }) },
      {
        getAccessToken: async () => 'access-token-fixture',
        fetchImpl: (async (url: URL) => {
          calls.push(String(url));
          return {
            ok: true,
            json: async () => ({
              parameters: { [identity.patRemoteConfig.key]: { defaultValue: { value: ' pat-fixture ' } } },
            }),
          };
        }) as unknown as typeof fetch,
      },
    );
    expect(token).toBe('pat-fixture');
    expect(calls[0]).toContain(`/namespaces/${identity.patRemoteConfig.namespace}/remoteConfig`);
  });

  it.each([
    ['firebase_access_token', () => { throw new Error('credential-exception-fixture'); }, new Response(), null],
    ['remote_config_request', async () => 'fixture-token', new Response('sensitive-body-fixture', { status: 403 }), 403],
    ['remote_config_template', async () => 'fixture-token', new Response('{'), null],
    ['remote_config_parameter', async () => 'fixture-token', new Response('{}'), null],
  ] as const)('reports the bounded credential stage %s without exposing failure data', async (stage, getAccessToken, response, status) => {
    const failure: unknown = await readCorpusGitHubPat(
      { FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: 'demo-project' }) },
      { getAccessToken, fetchImpl: async () => response },
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('corpus_server_remote_config_auth_unavailable');
    expect(corpusGitHubPatFailure(failure)).toEqual({ stage, status });
    expect(JSON.stringify(failure)).not.toMatch(/credential-exception-fixture|sensitive-body-fixture|fixture-token/);
  });

  it('prefers the PAT already in the environment over a Remote Config read', async () => {
    expect(CORPUS_PAT_ENV).toBe('CORPUS_GITHUB_PAT');
    await expect(resolveCorpusGitHubPat({ CORPUS_GITHUB_PAT: ' from-env ' })).resolves.toBe('from-env');
    await expect(resolveCorpusGitHubPat({})).rejects.toThrow('corpus_server_remote_config_auth_unavailable');
  });

  it('keeps the browser-safe API default free of runtime dependencies', () => {
    expect(read('scripts/lib/articles-api-default-base.mjs')).not.toMatch(/^\s*import\b/mu);
  });
});

describe('parity for constants that cannot import the identity', () => {
  it('functions/ mirrors the corpus repository and the PAT key', () => {
    expect(LOOP_CLOCK_CORPUS_REPOSITORY).toBe(identity.fullName);
    expect(CORPUS_GITHUB_PAT_KEY).toBe(identity.patRemoteConfig.key);
  });

  it('the codex gh bridge, copied alone into a scratch dir, pins the same repository', () => {
    expect(BRIDGE_CORPUS_REPOSITORY).toBe(identity.fullName);
  });

  it('the article overlay has no retired GitHub fallback and requires an explicit source', () => {
    expect(CORPUS_REMOTE).toBe('');
    expect(read('scripts/lib/article-corpus-overlay.mjs'))
      .toContain('remote = process.env.ARTICLES_CORPUS_REMOTE || CORPUS_REMOTE');
    expect(read('scripts/lib/article-corpus-overlay.mjs'))
      .toContain('GitHub corpus transports are prohibited; use the qualified Forgejo source');
    for (const consumer of ['scripts/rerender-article-hubs.mjs', 'scripts/publish-article-fast.mjs']) {
      expect(read(consumer), consumer).not.toMatch(/nanakokyobashi-rgb\/frontaliere-articles'/u);
      expect(read(consumer), consumer).not.toContain('remote:');
    }
  });

  it('both copies of the crawler generation observer selector name the corpus repository of the identity', () => {
    // The selector ships byte-identical into the corpus layout, where ./lib/corpus-identity.mjs does not
    // exist, so it keeps a literal and this test pins it to the identity.
    const copies = [
      'scripts/crawler-generation-observer-selector.mjs',
      '.github/corpus-workflows/observers/scripts/crawler-generation-observer-selector.mjs',
    ].map((file) => fs.readFileSync(path.join(ROOT, file), 'utf8'));
    for (const source of copies) {
      expect(source).toContain(`const CALLER_REPOSITORY = '${identity.fullName}';`);
    }
    expect(copies[0]).toBe(copies[1]);
  });

  it('the Cloudflare Worker uses the corpus Pages owner and the shared API read endpoint', async () => {
    expect(read('infra/cloudflare-worker/locale-router.js'))
      .toContain(`export const CORPUS_PAGES_OWNER = '${identity.owner}';`);
    const router = await import('../infra/cloudflare-worker/locale-router.js');
    expect(router.CORPUS_PAGES_OWNER).toBe(identity.owner);
    expect(router.ARTICLES_API_BASE_INJECTED_URL).toBe(DEFAULT_ARTICLES_API_BASE);
  });

  it('section-shard-owners.json: editorial sections use the identity owner, job sections stay on valerielinc-ops', () => {
    const owners = json('scripts/lib/section-shard-owners.json');
    expect(owners.articolifrontaliere).toBe(identity.articleShardOwner);
    expect(owners.articolisvizzera).toBe(identity.articleShardOwner);
    for (const section of ['uri', 'vaud', 'vallese']) expect(owners[section]).toBe('valerielinc-ops');
    const siteOwners = json('scripts/lib/section-shard-site-owners.json');
    for (const section of ['uri', 'vaud', 'vallese']) expect(siteOwners[section]).toBe('valerielinc-ops');
  });

  it('files shared byte-for-byte with the corpus carry the identity owner as a literal', () => {
    expect(read('scripts/ci/followup-candidate-bullets.mjs')).toContain(`corpus: '${identity.fullName}'`);
    const custodian = read('scripts/ci/orphan-pr-custodian.mjs');
    const trusted = /const TRUSTED_COMMENTER_RE = (\/.+\/i);/u.exec(custodian)?.[1] ?? '';
    expect(trusted).toContain(`|${identity.owner}|`);
    // The former owner (suspended 2026-11-29) is no longer trusted: the restored corpus has no
    // comments of it, and a login nobody controls must not be able to sign review state.
    expect(trusted).not.toContain('nanakokyobashi-rgb');
  });

  it('the shard helpers read the editorial owner from the identity, not from a literal', () => {
    const helpers = read('scripts/lib/shard-git-helpers.sh');
    expect(helpers).toContain('corpus-identity.mjs');
    expect(helpers).not.toContain(identity.owner);
    expect(read('scripts/lib/push-section-shard.sh')).not.toContain(identity.owner);
  });
});

describe('sparse checkouts that run a module depending on the identity also fetch the identity', () => {
  const IDENTITY_FILES = ['scripts/lib/corpus-identity.mjs', 'scripts/lib/corpus-identity.json'];

  function listScripts(dir: string): string[] {
    return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return listScripts(rel);
      return /\.(mjs|js)$/u.test(entry.name) ? [rel] : [];
    });
  }

  /** Modules that import the identity directly or through another dependent module. */
  function dependents(): Set<string> {
    const files = listScripts('scripts');
    const sources = new Map(files.map((file) => [file, read(file)]));
    const found = new Set<string>();
    let changed = true;
    while (changed) {
      changed = false;
      for (const [file, source] of sources) {
        if (found.has(file) || IDENTITY_FILES.includes(file)) continue;
        const imports = [...source.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/gu)].map((m) => m[1]);
        const hit = imports.some((spec) => {
          const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
          return IDENTITY_FILES.includes(target) || found.has(target);
        });
        if (hit) {
          found.add(file);
          changed = true;
        }
      }
    }
    return found;
  }

  function sparseBlocks(text: string): string[][] {
    return [...text.matchAll(/sparse-checkout:\s*\|?\s*\n((?:[ \t]+.*\n)+)/gu)].map((m) =>
      m[1].split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#')),
    );
  }

  const covers = sparseCovers;

  it('lists the identity files wherever a dependent module is checked out', () => {
    const deps = dependents();
    expect(deps.size).toBeGreaterThan(10);
    const missing: string[] = [];
    const workflows = fs.readdirSync(path.join(ROOT, '.github/workflows')).filter((f) => f.endsWith('.yml'));
    for (const workflow of workflows) {
      const file = `.github/workflows/${workflow}`;
      for (const patterns of sparseBlocks(read(file))) {
        const used = [...deps].filter((dep) => covers(patterns, dep));
        if (used.length && IDENTITY_FILES.some((id) => !covers(patterns, id))) missing.push(`${file} (${used[0]})`);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('jobs that export the corpus PAT fetch everything the exporter needs', () => {
  const EXPORTER_FILES = [
    'scripts/ci/export-corpus-github-pat.mjs',
    'scripts/lib/corpus-github-pat.mjs',
    'scripts/lib/google-service-account-token.mjs',
    'scripts/lib/remote-config-template-url.mjs',
    'scripts/lib/corpus-identity.mjs',
    'scripts/lib/corpus-identity.json',
  ];

  it('lists them in every sparse checkout of such a job', () => {
    const missing: string[] = [];
    for (const workflow of fs.readdirSync(path.join(ROOT, '.github/workflows')).filter((f) => f.endsWith('.yml'))) {
      const lines = read(`.github/workflows/${workflow}`).split('\n');
      const jobsAt = lines.indexOf('jobs:');
      if (jobsAt < 0) continue;
      const starts = lines.flatMap((line, index) => (index > jobsAt && /^ {2}[A-Za-z0-9_-]+:\s*$/u.test(line) ? [index] : []));
      starts.push(lines.length);
      for (let i = 0; i < starts.length - 1; i += 1) {
        const job = lines.slice(starts[i], starts[i + 1]);
        if (!job.some((line) => line.includes('export-corpus-github-pat'))) continue;
        job.forEach((line, at) => {
          if (!/^\s+sparse-checkout: \|\s*$/u.test(line)) return;
          const patterns: string[] = [];
          for (let j = at + 1; j < job.length && /^\s+\S/u.test(job[j]) && !/^\s+[a-z-]+:\s/u.test(job[j]); j += 1) {
            patterns.push(job[j].trim());
          }
          for (const file of EXPORTER_FILES) {
            if (!sparseCovers(patterns, file)) missing.push(`${workflow}: ${file}`);
          }
        });
      }
    }
    expect(missing).toEqual([]);
  });

  it('no workflow carries the former per-account token names any more', () => {
    for (const workflow of fs.readdirSync(path.join(ROOT, '.github/workflows')).filter((f) => f.endsWith('.yml'))) {
      const text = read(`.github/workflows/${workflow}`);
      expect(text, workflow).not.toMatch(/secrets\.ARTICLES_REPO_PAT|env\.GITHUB_PAT_NANAKO/u);
    }
  });
});
