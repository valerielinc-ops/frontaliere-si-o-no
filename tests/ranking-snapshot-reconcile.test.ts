import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');
const RANKING = 'public/data/border-wait-ranking.json';
const RECONCILE = path.join(ROOT, 'scripts/ci/reconcile-data-refresh-main.mjs');

it('uses whole-file merges for the article sync raw snapshots only', () => {
  const feeds = ['rss', 'rss-svizzera'].flatMap((name) =>
    ['', '-it', '-en', '-de', '-fr'].map((locale) => `public/${name}${locale}.xml`),
  );
  const snapshots = [RANKING, 'public/canton-articles.json', 'public/news-ticker-live.json', ...feeds];
  const otherPaths = ['public/data/daily-brief.json', 'public/sitemap-blog.xml', 'public/rss-unrelated.xml'];
  const attrs = execFileSync('git', ['check-attr', 'merge', '--', ...snapshots, ...otherPaths], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim().split('\n');
  expect(attrs).toEqual([
    ...snapshots.map((file) => `${file}: merge: unset`),
    ...otherPaths.map((file) => `${file}: merge: unspecified`),
  ]);
});

it.each([true, false])('reconciles a ranking refresh with concurrent chart edit=%s', (concurrent) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ranking-snapshot-reconcile-'));
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 'ranking-fixture',
    GIT_AUTHOR_EMAIL: 'ranking-fixture@example.invalid',
    GIT_COMMITTER_NAME: 'ranking-fixture',
    GIT_COMMITTER_EMAIL: 'ranking-fixture@example.invalid',
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
  const commit = (message: string) => {
    git('add', '-A');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const snapshot = (north: number, south: number) => `${JSON.stringify({
    ranking: [{ slug: 'north', avgMinutes: north }, { slug: 'south', avgMinutes: south }],
  }, null, 2)}\n`;
  try {
    git('init', '-qb', 'main');
    fs.mkdirSync(path.join(repo, 'public/data'), { recursive: true });
    const chart = path.join(repo, RANKING);
    fs.writeFileSync(chart, snapshot(2, 3));
    fs.writeFileSync(path.join(repo, '.gitattributes'), `/${RANKING} merge=text\n`);
    const base = commit('base using a text merge driver');

    fs.copyFileSync(path.join(ROOT, '.gitattributes'), path.join(repo, '.gitattributes'));
    if (concurrent) fs.writeFileSync(chart, snapshot(10, 3));
    const main = commit('install main attribute and optionally update ranking');
    expect(git('check-attr', '--source', main, 'merge', '--', RANKING, 'public/data/daily-brief.json')).toBe(
      `${RANKING}: merge: unset\npublic/data/daily-brief.json: merge: unspecified`,
    );

    git('checkout', '-qb', 'refresh', base);
    // This pending branch still carries the old text merge driver.
    fs.writeFileSync(chart, snapshot(2, 20));
    const refresh = commit('refresh a different ranking row');
    const result = spawnSync(process.execPath, [
      RECONCILE, '--base', base, '--main', main, '--refresh-base', base,
      '--path', RANKING, '--message', 'reconcile open ranking PR',
    ], { cwd: repo, env, encoding: 'utf8' });

    if (concurrent) {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`Refresh snapshot is based on older main content for: ${RANKING}`);
      expect(git('rev-parse', 'HEAD')).toBe(refresh);
    } else {
      expect(result.status, result.stderr).toBe(0);
      expect(git('show', `HEAD:${RANKING}`)).toBe(snapshot(2, 20).trim());
    }
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
