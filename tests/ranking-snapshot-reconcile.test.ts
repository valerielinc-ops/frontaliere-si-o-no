import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');
const RECONCILE = path.join(ROOT, 'scripts/ci/reconcile-data-refresh-main.mjs');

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
    const chart = path.join(repo, 'public/data/border-wait-ranking.json');
    const ranking = path.relative(repo, chart);
    fs.mkdirSync(path.dirname(chart), { recursive: true });
    fs.writeFileSync(chart, snapshot(2, 3));
    fs.writeFileSync(path.join(repo, '.gitattributes'), `/${ranking} merge=text\n`);
    const base = commit('base using a text merge driver');

    fs.copyFileSync(path.join(ROOT, '.gitattributes'), path.join(repo, '.gitattributes'));
    if (concurrent) fs.writeFileSync(chart, snapshot(10, 3));
    const main = commit('install main attribute and optionally update ranking');
    const feeds = ['rss', 'rss-svizzera'].flatMap((name) =>
      ['', '-it', '-en', '-de', '-fr'].map((locale) => path.join(repo, `public/${name}${locale}.xml`)),
    );
    const snapshots = [
      chart,
      path.join(repo, 'public/canton-articles.json'),
      path.join(repo, 'public/news-ticker-live.json'),
      ...feeds,
    ].map((file) => path.relative(repo, file));
    const unrelated = [
      path.join(repo, 'public/data/daily-brief.json'),
      path.join(repo, 'public/sitemap-blog.xml'),
      path.join(repo, 'public/rss-unrelated.xml'),
    ].map((file) => path.relative(repo, file));
    const attrs = git('check-attr', '--source', main, 'merge', '--', ...snapshots, ...unrelated);
    expect(attrs.split('\n')).toEqual([
      ...snapshots.map((file) => `${file}: merge: unset`),
      ...unrelated.map((file) => `${file}: merge: unspecified`),
    ]);

    git('checkout', '-qb', 'refresh', base);
    // This pending branch still carries the old text merge driver.
    fs.writeFileSync(chart, snapshot(2, 20));
    const refresh = commit('refresh a different ranking row');
    const result = spawnSync(process.execPath, [
      RECONCILE, '--base', base, '--main', main, '--refresh-base', base,
      '--path', ranking, '--message', 'reconcile open ranking PR',
    ], { cwd: repo, env, encoding: 'utf8' });

    if (concurrent) {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`Refresh snapshot is based on older main content for: ${ranking}`);
      expect(git('rev-parse', 'HEAD')).toBe(refresh);
    } else {
      expect(result.status, result.stderr).toBe(0);
      expect(git('show', `HEAD:${ranking}`)).toBe(snapshot(2, 20).trim());
    }
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
