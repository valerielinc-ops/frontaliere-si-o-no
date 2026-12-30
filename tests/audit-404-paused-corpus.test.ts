// @vitest-environment node

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import corpusIdentity from '../scripts/lib/corpus-identity.json';

const ROOT = resolve(import.meta.dirname, '..');
const SCRIPT = readFileSync(resolve(ROOT, 'scripts/audit-404-risk.mjs'), 'utf8');
const readJson = (file: string) => JSON.parse(readFileSync(resolve(ROOT, 'scripts/lib', file), 'utf8'));

/** The module runs `main()` on import, so its pure parts are rebuilt from their source. */
function sourceOf(start: string, end: string) {
  const from = SCRIPT.indexOf(start);
  const to = SCRIPT.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`${start} not found in audit-404-risk.mjs`);
  return SCRIPT.slice(from, to + end.length);
}

function loadHelpers(paused = true) {
  const owners = { ...readJson('section-shard-owners.json'), ...readJson('section-shard-site-owners.json') };
  const slugs = readJson('section-shard-slugs.json');
  const src = `
    const SECTION_SLUGS = ${JSON.stringify(slugs)};
    const SECTION_OWNERS = ${JSON.stringify(owners)};
    const CORPUS_ACCOUNT_PAUSED = ${paused};
    const CORPUS_ARTICLE_SHARD_OWNER = ${JSON.stringify(corpusIdentity.articleShardOwner)};
    let cloned = 0;
    const mkdtemp = async () => { cloned++; throw new Error('clone started'); };
    const join = () => ''; const tmpdir = () => '';
    ${sourceOf('const SECTION_SHARD_REPOS =', '\n);')}
    ${sourceOf('const isPausedArticleRepo =', ';\n')}
    ${sourceOf('const PAUSED_ARTICLE_SECTIONS =', ';\n')}
    ${sourceOf('function shardCloneTasks(', '\n}\n')}
    ${sourceOf('function articleProbeSample(', '\n}\n')}
    ${sourceOf('function articleProbeVerdict(', '\n}\n')}
    ${sourceOf('async function listShardTree(', 'const dir = await mkdtemp')} (); }
    return { SECTION_SHARD_REPOS, PAUSED_ARTICLE_SECTIONS, shardCloneTasks, articleProbeSample, articleProbeVerdict, listShardTree, cloned: () => cloned };
  `;
  return new Function(src)();
}

describe('audit-404-risk corpus pause', () => {
  it('never lists a repo of the paused corpus owner and still lists every other section', async () => {
    const h = loadHelpers();
    expect([...h.PAUSED_ARTICLE_SECTIONS]).toEqual(expect.arrayContaining(['articolifrontaliere', 'articolisvizzera']));
    const tasks: Array<{ section: string; repo: string }> = h.shardCloneTasks(h.SECTION_SHARD_REPOS, h.PAUSED_ARTICLE_SECTIONS);
    expect(tasks.filter(({ repo }) => repo.startsWith(`${corpusIdentity.articleShardOwner}/`))).toEqual([]);
    const sections = Object.keys(h.SECTION_SHARD_REPOS).filter((section) => !h.PAUSED_ARTICLE_SECTIONS.has(section));
    expect(sections).toContain('ticino');
    expect(new Set(tasks.map(({ section }) => section))).toEqual(new Set(sections));

    await expect(h.listShardTree(`${corpusIdentity.articleShardOwner}/frontaliere-articolisvizzera-it`))
      .rejects.toThrow('corpus-owned article section shard reads are paused');
    expect(h.cloned()).toBe(0);
    await expect(h.listShardTree('valerielinc-ops/frontaliere-ticino-it')).rejects.toThrow('clone started');
  });

  it('lists the article repos again once the pause is lifted', () => {
    const h = loadHelpers(false);
    expect(h.PAUSED_ARTICLE_SECTIONS.size).toBe(0);
    expect(h.shardCloneTasks(h.SECTION_SHARD_REPOS, h.PAUSED_ARTICLE_SECTIONS).map(({ section }: { section: string }) => section))
      .toContain('articolifrontaliere');
  });

  it.each([[25, 5, 5], [401, 400, 2], [799, 400, 2], [30_008, 400, 76]])(
    'requests every one of %i articles, at most %i a day, within %i days',
    (count, size, days) => {
      const { articleProbeSample } = loadHelpers();
      const paths = Array.from({ length: count }, (_, index) => `/articoli-svizzera/prova-${index}`);
      const seen = new Set<string>();
      for (let day = 20_000; day < 20_000 + days; day++) {
        const sample: string[] = articleProbeSample(paths, size, day);
        expect(sample.length).toBeGreaterThan(0);
        expect(sample.length).toBeLessThanOrEqual(size);
        sample.forEach((path) => seen.add(path));
      }
      expect(seen.size).toBe(count);
    },
  );

  it('requests a short article list whole and an empty one not at all', () => {
    const { articleProbeSample } = loadHelpers();
    const paths = ['/articoli-svizzera/uno', '/articoli-svizzera/due', '/articoli-svizzera/tre'];
    expect(articleProbeSample(paths, 5, 20_000)).toEqual(paths);
    expect(articleProbeSample([], 5, 20_000)).toEqual([]);
  });

  it('counts only missing pages as 404 and refuses a verdict without answers', () => {
    const { articleProbeVerdict } = loadHelpers();
    const ok = Array.from({ length: 18 }, (_, index) => ({ path: `/a/${index}`, status: index % 2 ? 200 : 301 }));
    expect(articleProbeVerdict([...ok, { path: '/persa', status: 404 }, { path: '/tolta', status: 410 }]))
      .toEqual({ unserved: ['/persa', '/tolta'], unmeasured: [], reliable: true });
    const refused = articleProbeVerdict([...ok.slice(0, 8), { path: '/a', status: 403 }, { path: '/b', status: -1 }]);
    expect(refused.unserved).toEqual([]);
    expect(refused.reliable).toBe(false);
    expect(articleProbeVerdict([]).reliable).toBe(false);
  });
});
