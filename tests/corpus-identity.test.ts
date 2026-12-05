// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import identity from '../scripts/lib/corpus-identity.json';
import {
  CORPUS_ARTICLE_SHARD_OWNER,
  CORPUS_FULL_NAME,
  CORPUS_IDENTITY,
  CORPUS_IDENTITY_FIELDS,
  CORPUS_OWNER,
  CORPUS_PAGES_BASE,
  CORPUS_PAT_REMOTE_CONFIG,
  CORPUS_REPO,
  corpusCloneUrl,
  corpusIdentityField,
} from '../scripts/lib/corpus-identity.mjs';
import { DEFAULT_ARTICLES_API_BASE } from '../scripts/lib/articles-api-default-base.mjs';
import { CORPUS_REPOSITORY } from '../scripts/ci/lib/corpus-account-pause.mjs';
import { CORPUS_PAT_ENV, readCorpusGitHubPat, resolveCorpusGitHubPat } from '../scripts/lib/corpus-github-pat.mjs';
import { LOOP_CLOCK_CORPUS_REPOSITORY } from '../functions/src/loopClockTable.js';
import { CORPUS_GITHUB_PAT_KEY } from '../functions/src/remoteConfigSecrets.js';

const ROOT = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const json = (file: string) => JSON.parse(read(file)) as Record<string, string>;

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

  it('exports every field and a clone URL', () => {
    expect(CORPUS_IDENTITY.fullName).toBe(identity.fullName);
    expect([CORPUS_OWNER, CORPUS_REPO, CORPUS_FULL_NAME, CORPUS_PAGES_BASE, CORPUS_ARTICLE_SHARD_OWNER])
      .toEqual([identity.owner, identity.repo, identity.fullName, identity.pagesBase, identity.articleShardOwner]);
    expect(CORPUS_PAT_REMOTE_CONFIG).toEqual(identity.patRemoteConfig);
    expect(corpusCloneUrl()).toBe(`https://github.com/${identity.fullName}.git`);
    expect(corpusCloneUrl('frontaliere-articolisvizzera-it', CORPUS_ARTICLE_SHARD_OWNER))
      .toBe(`https://github.com/${identity.articleShardOwner}/frontaliere-articolisvizzera-it.git`);
    expect(Object.isFrozen(CORPUS_IDENTITY)).toBe(true);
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
});

describe('everything on the site derives from the identity', () => {
  it('API default base, pause repository and PAT key follow the JSON', async () => {
    expect(DEFAULT_ARTICLES_API_BASE).toBe(identity.pagesBase);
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

  it('prefers the PAT already in the environment over a Remote Config read', async () => {
    expect(CORPUS_PAT_ENV).toBe('CORPUS_GITHUB_PAT');
    await expect(resolveCorpusGitHubPat({ CORPUS_GITHUB_PAT: ' from-env ' })).resolves.toBe('from-env');
    await expect(resolveCorpusGitHubPat({})).rejects.toThrow('corpus_server_remote_config_auth_unavailable');
  });

  it('keeps the browser-safe default free of the Node-only module', () => {
    const source = read('scripts/lib/articles-api-default-base.mjs');
    expect(source).toContain('./corpus-identity.json');
    expect(source).not.toMatch(/from '\.\/corpus-identity\.mjs'/u);
  });
});

describe('parity for constants that cannot import the identity', () => {
  it('functions/ mirrors the corpus repository and the PAT key', () => {
    expect(LOOP_CLOCK_CORPUS_REPOSITORY).toBe(identity.fullName);
    expect(CORPUS_GITHUB_PAT_KEY).toBe(identity.patRemoteConfig.key);
  });

  it('the Cloudflare Worker injects the Pages base of the identity', () => {
    expect(read('infra/cloudflare-worker/locale-router.js'))
      .toContain(`ARTICLES_API_BASE_INJECTED_URL = '${identity.pagesBase}'`);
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
    // The former owner stays next to it for the PRs it authored, never alone.
    expect(trusted).toContain('nanakokyobashi-rgb');
  });

  it('the shard helpers read the editorial owner from the identity, not from a literal', () => {
    const helpers = read('scripts/lib/shard-git-helpers.sh');
    expect(helpers).toContain('corpus-identity.mjs');
    expect(helpers).not.toContain(identity.owner);
    expect(read('scripts/lib/push-section-shard.sh')).not.toContain(identity.owner);
  });
});
