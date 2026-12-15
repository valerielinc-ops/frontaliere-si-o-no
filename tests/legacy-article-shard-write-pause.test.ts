import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import YAML from 'yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HELPERS = join(ROOT, 'scripts/lib/shard-git-helpers.sh');
const WORKFLOW = (file: string) => YAML.parse(readFileSync(join(ROOT, file), 'utf8')) as {
  jobs?: Record<string, { steps?: Array<{ name?: string; run?: string; env?: Record<string, string>; steps?: unknown[] }> }>;
};

test('legacy article shard network remotes fail before any Git command', () => {
  const result = spawnSync('bash', ['-c', [
    `source '${HELPERS}'`,
    "git() { printf 'git-invoked\\n' >&2; return 91; }",
    "shard_guard_legacy_article_shard_write articolifrontaliere 'git@github.com:blocked-owner/frontaliere-articolifrontaliere-it.git'",
  ].join('; ')], { encoding: 'utf8', cwd: ROOT });

  expect(result.status).toBe(1);
  expect(result.stderr).toContain('legacy GitHub article shard writes are paused');
  expect(result.stderr).not.toContain('git-invoked');
});

test('the pause permits only local bare remotes used by isolated regression fixtures', () => {
  const temp = mkdtempSync(join(tmpdir(), 'legacy-article-shard-local-'));
  try {
    const remote = join(temp, 'fixture.git');
    execFileSync('git', ['init', '--bare', '--initial-branch=main', remote], { stdio: 'ignore' });
    const result = spawnSync('bash', ['-c', [
      `source '${HELPERS}'`,
      `shard_guard_legacy_article_shard_write articolisvizzera 'file://${remote}'`,
    ].join('; ')], { encoding: 'utf8', cwd: ROOT });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('local bare-repository fixture only');
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('article publishers hold before effects and do not receive legacy shard keys', () => {
  for (const [file, jobId, earlyEffect] of [
    ['.github/workflows/fast-publish-article.yml', 'fast-publish', 'Load secrets from Remote Config (R2 + indexing)'],
    ['.github/workflows/rerender-article-corpus.yml', 'rerender', 'Load secrets from Remote Config (R2 + indexing)'],
    ['.github/workflows/rerender-article-hubs.yml', 'rerender', 'Load secrets from Remote Config'],
  ] as const) {
    const workflow = WORKFLOW(file);
    const steps = workflow.jobs?.[jobId]?.steps ?? [];
    const gate = steps.find((step) => step.name === 'Hold legacy article shard publisher before side effects');
    expect(gate?.run, `${file} pause`).toContain('--legacy-article-shard-writes');
    expect(steps.indexOf(gate!), `${file} pause order`).toBeLessThan(steps.findIndex((step) => step.name === earlyEffect));
    const source = readFileSync(join(ROOT, file), 'utf8');
    expect(source, file).not.toMatch(/SHARD_ARTICOLI(?:FRONTALIERE|SVIZZERA)_(?:IT|EN|DE|FR)_DEPLOY_KEY/);
    expect(source, file).not.toContain('environment: shard-secrets-overflow');
  }
});

test('publisher and history compactor do not receive article shard deploy keys', () => {
  for (const file of [
    '.github/workflows/deploy-publish.yml',
    '.github/workflows/compact-article-shard-history.yml',
  ]) {
    expect(readFileSync(join(ROOT, file), 'utf8'), file)
      .not.toMatch(/SHARD_ARTICOLI(?:FRONTALIERE|SVIZZERA)_(?:IT|EN|DE|FR)_DEPLOY_KEY/);
  }
});

test('retired corpus Git transports hold before credential loading', () => {
  for (const [file, jobId, credentialName] of [
    ['.github/workflows/apply-generator-rewire-to-nanako.yml', 'apply', 'Load the corpus credential and identity'],
    ['.github/workflows/transport-generator-to-nanako.yml', 'transport', 'Load the corpus credential and identity'],
    ['.github/workflows/mirror-articles-corpus.yml', 'mirror', 'Load the corpus credential and identity'],
  ] as const) {
    const steps = WORKFLOW(file).jobs?.[jobId]?.steps ?? [];
    const gate = steps.find((step) => step.name === 'Hold suspended corpus transport before credential loading');
    expect(gate?.run, `${file} pause`).toContain('scripts/ci/lib/corpus-account-pause.mjs');
    expect(steps.indexOf(gate!), `${file} pause order`).toBeLessThan(steps.findIndex((step) => step.name === credentialName));
  }
});
