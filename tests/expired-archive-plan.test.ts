// Archive lane, without a build: who decides that a build is a short one, how
// the workflows pass it on, and how two sites are compared.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { archivePageFacts, collectPageFacts, readPageFacts, writePageFacts } from '../scripts/ci/archive-page-facts.mjs';
import { checkArchiveUnion } from '../scripts/ci/archive-union-check.mjs';
import { chooseArchivePlan, completeLedgers, jobShards, otherLedgerRuns, readShard } from '../scripts/ci/expired-archive-plan.mjs';
import { EXPIRED_ARCHIVE_REVISION, expiredLedgerArtifactName, parseArchiveSignature, parseExpiredArchivePlan } from '../scripts/lib/expired-archive-lane.mjs';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-archive-plan-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe('union check', () => {
  it('names every way a short build can differ from a complete one', () => {
    const tree = (files: string) => new Map(files.split(' ').filter(Boolean).map((file) => [file.split(':')[0], file.split(':')[1] ?? '1']));
    type Side = { digest?: string; links?: string[]; moved?: string[] } | null;
    const facts = (kept: string[], side: Side = {}) => ({
      pages: new Map(side ? kept.map((file) => [file, { digest: side.digest ?? '1', links: side.links ?? [] }]) : []), moved: new Set(side?.moved),
    });
    const check = (short: string, kept: string[], { complete: all = 'a b c', published = 'a b c', sameData = false, today = {} as Side, online = {} as Side } = {}) => {
      const { problems } = checkArchiveUnion({
        complete: tree(all), short: tree(short), published: tree(published), retained: new Set(kept), sameData, completeFacts: facts(kept, today), publishedFacts: facts(kept, online),
      });
      return Object.entries(problems).filter(([, files]) => (files as string[]).length > 0).map(([name]) => name);
    };
    expect(check('a b', ['c'])).toEqual([]);
    expect(check('a b', [])).toEqual(['missing']);
    expect(check('a b c d', [])).toEqual(['extra']);
    expect(check('a:2 b c', [])).toEqual(['different']);
    expect(check('a b c', ['c'])).toEqual(['both']);
    expect(check('a b', ['c'], { published: 'a b' })).toEqual(['unpublished']);
    expect(check('a b', ['c', 'd'], { published: 'a b c d' })).toEqual(['lingering']);
    expect(check('a b', ['c'], { published: 'a b c:2' })).toEqual([]);
    expect(check('a b', ['c'], { published: 'a b c:2', sameData: true })).toEqual(['stale']);
    // Other bytes are the suggested jobs, and only them; each still has its page.
    const later = { published: 'a b c:2' };
    expect(check('a b', ['c'], { ...later, online: { digest: '2' } })).toEqual(['altered']);
    expect(check('a b', ['c'], { ...later, online: { links: ['a', 'b'] } })).toEqual([]);
    expect(check('a b', ['c'], { ...later, online: { links: ['a', 'gone'] } })).toEqual(['broken']);
    expect(check('a b', ['c'], { ...later, online: { links: ['a'] }, today: { moved: ['a'] } })).toEqual(['broken']);
    expect(check('a b', ['c'], { ...later, online: null })).toEqual(['unread']);
  });

  it('tells the suggested jobs of a page from the rest of it', () => {
    const job = (slug: string) => `<li><a href="https://frontaliereticino.ch/de/x/${slug}/" data-job-id="${slug}">${slug}</a> — Bern</li>`;
    const page = ({ robots = 'noindex', slugs = ['a'], ads = '' }) => `<head><meta name="robots" content="${robots}">${ads}</head><article class="ft-expired-page"><h1>x</h1>\n${slugs.length > 0 ? `<section><h2>Weitere Stellen bei B</h2><ul>${slugs.map(job).join('')}</ul></section>\n` : ''}<section><h2>Stellen</h2></section></article>`;
    const read = (html: string) => archivePageFacts(html) as { digest: string; links: string[] };
    expect(read(page({})).links).toEqual(['de/x/a/index.html']);
    // Minified pages leave out the quotes.
    expect(read(page({ slugs: ['b', 'c'] }).replaceAll('/" data', '/ data').replaceAll('href="', 'href=')).links).toEqual(['de/x/b/index.html', 'de/x/c/index.html']);
    expect(read(page({ slugs: ['b', 'c'] })).digest).toBe(read(page({})).digest);
    expect(read(page({ slugs: [] })).digest).toBe(read(page({})).digest);
    for (const other of [{ robots: 'index' }, { ads: '<script src="/assets/adsense-loader.js"></script>' }]) expect(read(page(other)).digest).not.toBe(read(page({})).digest);
    expect(archivePageFacts('<script>window.__BRIDGE_TARGET_SLUG__="a"</script>')).toBe('moved');
    expect(archivePageFacts('<h1>x</h1>')).toBeNull();
    // The file says the same; a torn one is refused.
    const dist = path.join(root, 'dist');
    const files = { 'a/index.html': page({}), 'b/index.html': page({ slugs: ['b', 'c'] }), 'c/index.html': page({}), 'd/index.html': page({ slugs: [] }), 'e/index.html': '<meta http-equiv="refresh" content="0">' };
    for (const [file, html] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dist, file)), { recursive: true });
      fs.writeFileSync(path.join(dist, file), html);
    }
    const out = path.join(root, 'facts.tsv');
    expect(writePageFacts(dist, out)).toEqual({ page: 4, moved: 1 });
    expect(readPageFacts(out)).toEqual(collectPageFacts(Object.entries(files)));
    fs.writeFileSync(out, fs.readFileSync(out, 'utf8').split('\n').slice(1).join('\n'));
    expect(() => readPageFacts(out)).toThrow(/incomplete/);
  });
});

describe('choice of the build', () => {
  const HOUR = 3_600_000;
  const noon = Date.UTC(2026, 11, 26, 11);
  const night = Date.UTC(2026, 11, 26, 22);
  const shards = (runs: string[][]) => runs.map((signed, index) => ({ scope: `de/s${index}`, runs: signed, rewritten: signed.length > 0 && index === 0 ? ['a'] : [] }));
  const ledger = (run: string, now: number, hours: number) => ({ run, createdAt: now - hours * HOUR });

  it('uses the ledger that is online on most shards, never one that is not', () => {
    const plan = chooseArchivePlan({ ledgers: [ledger('100', noon, 9)], shards: shards([['100'], ['100', '90'], ['100'], ['200', '100'], []]), now: noon });
    // The fourth has pages of a later build whose ledger is not among these.
    expect(plan).toMatchObject({ mode: 'reuse', run: '100', scopes: ['de/s0', 'de/s1', 'de/s2'], rewritten: ['de/s0/a'] });
    expect(parseExpiredArchivePlan(JSON.stringify(plan))).toMatchObject({ mode: 'reuse', run: '100' });
    // One shard behind costs the pages of that shard, not the newer ledger.
    const both = [ledger('200', noon, 10), ledger('100', noon, 34)];
    const behind = (late: number) => shards(Array.from({ length: 20 }, (_, index) => (index < late ? ['100'] : ['200', '100'])));
    const ahead = chooseArchivePlan({ ledgers: both, shards: behind(1), now: noon });
    expect(ahead).toMatchObject({ mode: 'reuse', run: '200' });
    expect(ahead.scopes).toHaveLength(19);
    expect(ahead.scopes).not.toContain('de/s0');
    expect(chooseArchivePlan({ ledgers: both, shards: behind(3), now: noon })).toMatchObject({ mode: 'reuse', run: '100' });
    // Its build ended, its publication did not: the one before still serves.
    expect(chooseArchivePlan({ ledgers: [ledger('200', noon, 2), ledger('100', noon, 26)], shards: shards([['100'], ['100'], ['200', '100']]), now: noon }))
      .toMatchObject({ mode: 'reuse', run: '100' });
    expect(chooseArchivePlan({ ledgers: [ledger('200', noon, 2)], shards: shards([['100'], ['100'], ['200', '100']]), now: noon }))
      .toMatchObject({ mode: 'complete', reason: expect.stringContaining('1 shards of 3') });
  });

  it('has a page rendered that a build or the fast lane replaced since', async () => {
    // Open again, published by the fast lane, closed again with the same data:
    // its row in the ledger still matches, but the open page is online.
    const files: Record<string, string> = {
      '.shard-archive-run': '200 100', '.shard-archive-changed': 'b/index.html\n', '.shard-fast-pages': 'a/index.html\nindex.html\nx.json\n',
    };
    const answer = (served: Record<string, string>) => ({
      attempts: 1, fetchImpl: (async (url: string) => {
        const name = url.split('/').pop()!;
        return name in served ? new Response(served[name]) : new Response('', { status: 404 });
      }) as typeof fetch,
    });
    const shard = { repo: 'owner/shard', scope: 'de/s0' };
    const read = await readShard(shard, answer(files));
    expect(read).toEqual({ scope: 'de/s0', runs: ['200', '100'], rewritten: ['b', 'a'] });
    expect(chooseArchivePlan({ ledgers: [ledger('200', noon, 2)], shards: [read], now: noon })).toMatchObject({ mode: 'reuse', rewritten: ['de/s0/a', 'de/s0/b'] });
    expect(await readShard(shard, answer({ '.shard-fast-pages': 'a/index.html\n' }))).toEqual({ scope: 'de/s0', runs: [], rewritten: [] });
  });

  it('renders everything once a night, and when the ledger is old or missing', () => {
    const online = shards([['100'], ['100']]);
    const mode = (now: number, hours: number) => chooseArchivePlan({ ledgers: [ledger('100', now, hours)], shards: online, now }).mode;
    expect([mode(noon, 20), mode(noon, 35), mode(noon, 37)]).toEqual(['reuse', 'reuse', 'complete']);
    expect([mode(night, 15), mode(night, 17)]).toEqual(['reuse', 'complete']);
    expect(chooseArchivePlan({ ledgers: [], shards: online, now: noon })).toMatchObject({ mode: 'complete', reason: 'no ledger of a complete build' });
  });

  it('does not go back to a ledger that a build of other code came after', async () => {
    const [mine, other] = [ledger('100', noon, 9), '101'];
    // Taken back before the other build is online, and after.
    for (const signed of [['100', '90'], ['101', '100']]) {
      const online = shards([signed, signed, signed]);
      expect(chooseArchivePlan({ ledgers: [mine], others: [other], shards: online, now: noon })).toMatchObject({ mode: 'complete', reason: 'the last complete build is of other code' });
      expect(chooseArchivePlan({ ledgers: [mine], others: ['99'], shards: shards([['100', '99']]), now: noon })).toMatchObject({ mode: 'reuse', run: '100' });
    }
    // Its ledger is not listed any more: the shards still have its number.
    expect(chooseArchivePlan({ ledgers: [mine], shards: shards([['101', '100'], ['101', '100'], ['100']]), now: noon })).toMatchObject({ mode: 'complete', reason: expect.stringContaining('1 shards of 3') });
    // A complete build after the return is good, also where the other is still signed.
    expect(chooseArchivePlan({ ledgers: [mine, ledger('102', noon, 2)], others: [other], shards: shards([['102', '101'], ['102', '101']]), now: noon })).toMatchObject({ mode: 'reuse', run: '102' });

    const asked: string[] = [];
    const names: Record<string, string[]> = { 99: ['expired-archive-ledger-r1-old-de'], 101: [...Array(100).fill('jobs-master-1'), 'expired-archive-ledger-r1-old-de'], 102: ['expired-archive-plan'] };
    const getJson = async (route: string) => {
      asked.push(route);
      const run = /^actions\/runs\/(\d+)\/artifacts\?per_page=100&page=(\d+)$/.exec(route);
      if (!run) return { workflow_runs: [102, 101, 100, 99].map((id) => ({ id })) };
      const from = (Number(run[2]) - 1) * 100;
      return { total_count: names[run[1]].length, artifacts: names[run[1]].slice(from, from + 100).map((name) => ({ name })) };
    };
    expect(await otherLedgerRuns({ ledgers: [mine], code: 'abc', now: noon }, getJson)).toEqual(['101']);
    expect(asked).toHaveLength(4);
    // Of this code, but not in every language: not one of the ledgers, nor of other code.
    names[101] = ['expired-archive-ledger-r1-abc-de'];
    expect(await otherLedgerRuns({ ledgers: [mine], code: 'abc', now: noon }, getJson)).toEqual([]);
    expect(await otherLedgerRuns({ ledgers: [ledger('100', noon, 40)], code: 'abc', now: noon }, getJson)).toEqual([]);
  });

  it('counts a ledger only with its four languages, from main', () => {
    const artifact = (run: number, branch = 'main', expired = false) => ({ expired, created_at: '2026-12-25T21:00:00Z', workflow_run: { id: run, head_branch: branch } });
    const all = (artifacts: object[]) => completeLedgers([artifacts, artifacts, artifacts, artifacts] as never).map(({ run }: { run: string }) => run);
    expect(all([artifact(1), artifact(2, 'branch'), artifact(3, 'main', true)])).toEqual(['1']);
    expect(completeLedgers([[artifact(1)], [artifact(1)], [artifact(1)], []] as never)).toEqual([]);
    // The name asked for has the revision and the code in it: changed, there is no ledger yet and every page is rendered.
    expect(expiredLedgerArtifactName('abc', 'de')).toBe(`expired-archive-ledger-r${EXPIRED_ARCHIVE_REVISION}-abc-de`);
    expect(chooseArchivePlan({ ledgers: [], shards: [], now: new Date() } as never)).toMatchObject({ mode: 'complete' });
  });

  it('knows the job shards and reads only a well-formed signature', () => {
    const slugs = JSON.parse(fs.readFileSync(path.resolve('scripts/lib/section-shard-slugs.json'), 'utf8'));
    const known = jobShards(slugs);
    expect(known.length).toBeGreaterThan(90);
    expect(known.filter(({ scope }: { scope: string }) => scope.includes('articol'))).toEqual([]);
    expect([parseArchiveSignature('200 100'), parseArchiveSignature('100'), parseArchiveSignature('x 100'), parseArchiveSignature('3 2 1'), parseArchiveSignature(null)])
      .toEqual([['200', '100'], ['100'], [], [], []]);
  });
});

describe('a run started again', () => {
  it('leaves no ledger under a number that may be online already', () => {
    const choose = (attempt: string) => {
      const [out, output] = ['plan.json', 'github-output'].map((name) => path.join(root, `${attempt}-${name}`));
      // Without a token there is nothing to choose from: a complete build.
      const env = { PATH: process.env.PATH!, GITHUB_OUTPUT: output, GITHUB_RUN_ATTEMPT: attempt };
      const log = execFileSync('node', ['scripts/ci/expired-archive-plan.mjs', `--out=${out}`], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      expect(log).toContain('[expired-archive] complete');
      return fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '';
    };
    expect(choose('1')).toMatch(/^mode=complete\nrun=\nledger=expired-archive-ledger-r\d+-[0-9a-f]{12}-\n$/);
    expect(choose('2')).toBe('');
  });
});

describe('deploy workflows', () => {
  type Step = { name?: string; id?: string; if?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown> };
  const steps = (file: string): Step[] => {
    const { jobs } = yaml.load(fs.readFileSync(path.resolve('.github/workflows', file), 'utf8')) as { jobs: Record<string, { steps?: Step[] }> };
    return Object.values(jobs).flatMap(({ steps: list }) => list ?? []);
  };
  const deploy = steps('deploy.yml');
  const publish = steps('deploy-publish.yml');
  const run = (script: string, env: Record<string, string>) => {
    const output = path.join(root, 'github-env');
    fs.writeFileSync(output, '');
    execFileSync('bash', ['-c', script], { env: { PATH: process.env.PATH!, RUNNER_TEMP: root, GITHUB_ENV: output, GITHUB_OUTPUT: output, ...env } });
    return fs.readFileSync(output, 'utf8');
  };

  it('chooses nothing unless switched on, on main', () => {
    const choice = deploy.find(({ id }) => id === 'archive_lane')!;
    expect(run(choice.run!, { EXPIRED_ARCHIVE_LANE: 'off', GITHUB_REF: 'refs/heads/main' })).toBe('');
    expect(run(choice.run!, { EXPIRED_ARCHIVE_LANE: 'on', GITHUB_REF: 'refs/heads/other' })).toBe('');
    // Without a choice every variable of the lane is empty, and so is every step.
    const build = deploy.find(({ id }) => id === 'build_step')!;
    const lane = Object.entries(build.env!).filter(([name]) => name.startsWith('EXPIRED_ARCHIVE_'));
    expect(lane.map(([name]) => name).sort()).toEqual(['EXPIRED_ARCHIVE_CODE', 'EXPIRED_ARCHIVE_LEDGER', 'EXPIRED_ARCHIVE_LEDGER_PREVIOUS', 'EXPIRED_ARCHIVE_PLAN', 'EXPIRED_ARCHIVE_RUN']);
    for (const [name, value] of lane) if (name !== 'EXPIRED_ARCHIVE_CODE') expect(value).toMatch(/^\$\{\{ needs\.prep\.outputs\.archive_mode == '(?:complete|reuse)' && .+ \|\| '' \}\}$/);
    const uses = deploy.filter((step) => /expired-archive|archive_ledger/.test(JSON.stringify(step.with ?? {})) && !/publication evidence/.test(step.name ?? ''));
    expect(uses.length).toBe(6);
    for (const step of uses) expect(step.if).toMatch(/archive_mode == '|steps\.archive_lane\.outputs\.mode == 'reuse'|steps\.upload-archive-(?:plan|ledger)\.outcome == 'failure'/);
  });

  it('measures a section with its kept pages, and audits the whole site only', () => {
    expect(deploy.find(({ name }) => name === 'Measure section tree layouts for cross-locale preflight')!.run)
      .toContain('--retained ".cache/expired-archive-lists/$SECTION_TREE_METRICS_LOCALE.txt"');
    const inventory = publish.find(({ id }) => id === 'source-artifacts')!.run!;
    const partial = (...names: string[]) => {
      const page = JSON.stringify([{ artifacts: names.map((name) => ({ name, expired: false })) }]);
      return run(`gh() { echo '${page}'; }\n${inventory}`, { GITHUB_REPOSITORY: 'o/r', SOURCE_RUN_ID: '1' });
    };
    expect(partial('jobs-master-1', 'expired-archive-evidence-it-1', 'expired-archive-ledger-r3-it')).toBe('partial_dist=false\n');
    expect(partial('jobs-master-1', 'expired-archive-plan')).toBe('partial_dist=true\n');
    for (const name of ['Dispatch published dist audit', 'Dispatch exact published dist to Cathedral SEO gates']) {
      expect(publish.find((step) => step.name === name)!.if).toContain("needs.resolve-publish-plan.outputs.partial_dist != 'true'");
    }
    // Who writes a baseline, or compares with one, walks back to a whole build.
    for (const file of ['cathedral-seo-gates-check', 'seed-bfs-depth-baseline', 'seed-orphan-pages-baseline', 'seed-text-html-ratio-baseline', 'seed-title-baselines']) {
      const fetch = steps(`${file}.yml`).find((step) => (step as { uses?: string }).uses?.endsWith('/fetch-pages-artifact'))!;
      expect(fetch.with, file).toHaveProperty('whole-site', 'true');
    }
  });

  it('gives the weekly audit a build of the whole site, also when the plan is past its retention', () => {
    const { run: weekly } = steps('audit-published-dist-full.yml').find(({ id }) => id === 'identity')!;
    const sha = 'a'.repeat(40);
    const languages = ['en', 'de', 'fr'];
    const batches = (locale: string, id: number) => [1, 2, 3, 4, 5, 6].map((batch) => `shard-batch-${batch}-dist-${locale}-${id}`);
    const select = (plans: Record<number, boolean>) => {
      const artifacts: Record<number, object> = {};
      for (const id of [11, 12]) {
        const publisher = 100 + id;
        artifacts[id] = { artifacts: [
          ...[`jobs-master-${id}`, ...languages.map((locale) => `sitemap-page-manifest-${locale}-${id}`)].map((name) => ({ name, expired: false })),
          ...(id in plans ? [{ name: 'expired-archive-plan-1', expired: plans[id] }] : []),
        ] };
        artifacts[publisher] = { artifacts: [
          'github-pages', `sitemaps-${publisher}`, `sitemap-page-manifest-it-${publisher}`, `section-page-manifest-it-${publisher}`, ...batches('it', publisher),
          ...languages.flatMap((locale) => [`locale-dist-${locale}-${publisher}`, `section-page-manifest-${locale}-${publisher}`, ...batches(locale, publisher)]),
        ].map((name) => ({ name, expired: false })) };
      }
      fs.writeFileSync(path.join(root, 'artifacts.json'), JSON.stringify(artifacts));
      fs.writeFileSync(path.join(root, 'runs.json'), JSON.stringify([12, 11].map((id) => ({
        databaseId: 100 + id, displayTitle: `Publish Pages build ${id} @ ${sha}`, conclusion: 'success', headBranch: 'main',
      }))));
      const gh = `gh() {
        if [ "$1" = run ]; then cat "$RUNNER_TEMP/runs.json"; return; fi
        local url= filter=.
        while [ $# -gt 0 ]; do case "$1" in repos/*) url="$1" ;; --jq) filter="$2"; shift ;; esac; shift; done
        case "$url" in
          */jobs*) echo '[{"jobs":[{"name":"deploy","conclusion":"success"}]}]' ;;
          *) jq --arg id "$(sed -E 's#.*/runs/([0-9]+)/.*#\\1#' <<< "$url")" '.[$id]' "$RUNNER_TEMP/artifacts.json" | jq -r "$filter" ;;
        esac
      }\n`;
      return run(`${gh}${weekly}`, { GH_REPO: 'o/r' }).split('\n')[0];
    };
    expect(select({})).toBe('source_run_id=12');
    expect(select({ 12: false })).toBe('source_run_id=11');
    expect(select({ 12: true })).toBe('source_run_id=11');
    expect(() => select({ 11: false, 12: false })).toThrow();
  });

  it('hands the list of kept pages to both publishers only when there is one', () => {
    const it_ = publish.find(({ name }) => name === 'Restore source-side shard inputs')!.run!;
    const other = publish.find(({ name }) => name === 'Extract non-IT source artifact')!.run!;
    for (const [script, dir] of [[it_, 'it-publish-plan'], [other, 'locale-shard-source']]) {
      const block = /if \[ -d "\$RUNNER_TEMP\/[a-z-]+\/expired-archive-lists" \]; then\n[\s\S]*?\nfi/.exec(script.replace(/^ +/gm, ''))![0];
      expect(run(block, {})).toBe('');
      fs.mkdirSync(path.join(root, dir, 'expired-archive-lists'), { recursive: true });
      expect(run(block, {})).toBe(`SHARD_RETAINED_DIR=${root}/${dir}/expired-archive-lists\n`);
    }
    expect(deploy.find(({ name }) => name === 'Pack non-IT locale shard source artifact')!.run).toContain('cp -R .cache/expired-archive-lists "$out/expired-archive-lists"');
    expect(fs.readFileSync(path.resolve('scripts/ci/package-it-publish-source.sh'), 'utf8')).toContain('cp -R .cache/expired-archive-lists "$plan_dir/expired-archive-lists"');
  });
});
