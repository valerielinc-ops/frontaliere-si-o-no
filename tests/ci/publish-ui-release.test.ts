// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import {
  assertAdditiveKeys,
  isAdditiveKey,
  judgeProtectedKeys,
  parseOverlay,
  pickSnapshot,
  planRelease,
  PROTECTED_KEYS,
  uploadArgs,
  verifyRelease,
} from '../../scripts/ci/publish-ui-release.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const ID = '1790000000000';
const CDN = 'https://cdn.frontaliereticino.ch/assets/';
const RELEASE = `${CDN}releases/${ID}/`;

const temporary: string[] = [];
afterEach(() => { for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function assetsDir(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'ui-release-test-'));
  temporary.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

const loaderName = (content: string) => `gtag-init-${createHash('sha256').update(content).digest('hex').slice(0, 12)}.js`;

describe('additive keys', () => {
  it('accepts only this release and content-addressed names', () => {
    for (const key of [
      `assets/releases/${ID}/index-entry.js`,
      `assets/releases/${ID}/index.css`,
      'assets/gtag-init-0123456789ab.js',
      'assets/layers-BWBAp2CZ.png',
    ]) expect(isAdditiveKey(key, ID), key).toBe(true);
  });

  it('refuses every shared key, stable alias, other release and path trick', () => {
    for (const key of [
      ...PROTECTED_KEYS,
      'index.html',
      'purge-ledger/assets.json',
      'assets/App.js',
      'assets/vendor-calendar.js',
      'assets/some-calendar.css',
      'assets/gtag-init.js',
      'assets/blog-articles-data.js',
      'assets/releases/1780000000000/App.js',
      `assets/releases/${ID}`,
      `assets/releases/${ID}/`,
      `assets/releases/${ID}/../../index-entry.js`,
      `assets/releases/${ID}/.hidden`,
      `/assets/releases/${ID}/App.js`,
      `data/releases/${ID}/App.js`,
    ]) expect(isAdditiveKey(key, ID), key).toBe(false);
    expect(isAdditiveKey('assets/releases//App.js', '')).toBe(false);
    expect(() => assertAdditiveKeys([`assets/releases/${ID}/App.js`, 'assets/index.css'], ID)).toThrow(/assets\/index\.css/);
  });

  it('writes with a copy that neither deletes nor replaces', () => {
    const args = uploadArgs({ assetsDir: '/dist/assets', bucket: 'b', listFile: '/list' });
    expect(args.slice(0, 5)).toEqual(['copy', '/dist/assets', ':s3:b/assets', '--files-from-raw', '/list']);
    expect(args).toContain('--ignore-existing');
    expect(args.join(' ')).not.toMatch(/ignore-times|delete|sync/);
  });
});

describe('release plan', () => {
  it('takes the release and its hashed files, leaving every stable alias behind', () => {
    const loader = 'console.log(1)';
    const dir = assetsDir({
      'index-entry.js': 'bootstrap',
      'index.css': 'body{}',
      'App.js': 'export {}',
      'gtag-init.js': loader,
      [loaderName(loader)]: loader,
      'layers-BWBAp2CZ.png': 'png',
      'unused-CWBAp2CZ.png': 'png',
      [`releases/${ID}/index-entry.js`]: 'import "./App.js";',
      [`releases/${ID}/App.js`]: 'export {}',
      [`releases/${ID}/map.css`]: `.a{background:url(${CDN}layers-BWBAp2CZ.png)}`,
    });
    expect(planRelease({ assetsDir: dir, buildId: ID }).keys).toEqual([
      `assets/releases/${ID}/App.js`,
      `assets/releases/${ID}/index-entry.js`,
      `assets/releases/${ID}/map.css`,
      `assets/${loaderName(loader)}`,
      'assets/layers-BWBAp2CZ.png',
    ]);
  });

  it('leaves the retired vendor tag to the full deploy instead of failing on its frozen names', () => {
    const dir = assetsDir({
      [`releases/${ID}/index-entry.js`]: '',
      'partnerize-tag.js': 'inert',
      'partnerize-tag-bd99f75355f6.js': 'inert',
    });
    expect(planRelease({ assetsDir: dir, buildId: ID }).keys).toEqual([`assets/releases/${ID}/index-entry.js`]);
  });

  it('stops on a loader whose bytes do not match its name, and on a missing release', () => {
    const entry = { [`releases/${ID}/index-entry.js`]: '' };
    expect(() => planRelease({ assetsDir: assetsDir({ ...entry, 'gtag-init-0123456789ab.js': 'x' }), buildId: ID })).toThrow(/content hash/);
    expect(() => planRelease({ assetsDir: assetsDir({ 'index-entry.js': '' }), buildId: ID })).toThrow(/no index-entry\.js/);
  });
});

describe('import verification', () => {
  const plan = {
    buildId: ID,
    hashed: [],
    keys: [],
    sources: new Map([
      ['index-entry.js', 'import { a } from "./App.js";'],
      ['App.js', 'import { posts } from "../../blog-articles-data.js";\nconst b=()=>import("../../uno.it.js");\nexport { b as a };'],
    ]),
  };
  const cdn = (answers: Record<string, { status: number; body?: string }>) => async (url: string) => answers[url] ?? { status: 404 };
  const good = {
    [`${RELEASE}index-entry.js`]: { status: 200 },
    [`${RELEASE}App.js`]: { status: 200 },
    [`${CDN}blog-articles-data.js`]: { status: 200, body: 'const p=[];\nexport { p as posts };' },
  };

  it('passes when every import answers 200 and exports what is imported', async () => {
    const result = await verifyRelease({ plan, listBodyLeaves: () => ['uno.it.js'], observeImpl: cdn(good) });
    expect(result).toEqual({ failures: [], checkedUrls: 3, checkedBodies: 1 });
  });

  it('names a release file, a stable leaf, an article body or an export that is missing', async () => {
    const verify = async (answers: Record<string, { status: number; body?: string }>, bodies = ['uno.it.js']) =>
      (await verifyRelease({ plan, listBodyLeaves: () => bodies, observeImpl: cdn(answers) })).failures.join('\n');
    expect(await verify({ ...good, [`${RELEASE}App.js`]: { status: 404 } })).toContain(`${RELEASE}App.js answered 404`);
    expect(await verify({ ...good, [`${CDN}blog-articles-data.js`]: { status: 503 } })).toContain('blog-articles-data.js answered 503');
    expect(await verify(good, [])).toContain('assets/uno.it.js is not in the bucket');
    expect(await verify({ ...good, [`${CDN}blog-articles-data.js`]: { status: 200, body: 'export { p as other };' } })).toContain('imports posts, absent from');
  });
});

describe('shared keys', () => {
  const idle = {
    'assets/index-entry.js': 'release 1780000000000',
    'assets/index.css': 'css',
    'cdn-build-id.txt': '1780000000000',
    'cdn-publish-start-id.txt': '1',
    'cdn-publish-complete-id.txt': '1',
  };

  it('blames this run for a change no deploy announced, and for any change naming the release', () => {
    expect(judgeProtectedKeys(idle, { ...idle }, ID).blamed).toEqual([]);
    expect(judgeProtectedKeys(idle, { ...idle, 'assets/index.css': 'new' }, ID).blamed).toEqual(['assets/index.css']);
    const announced = { ...idle, 'cdn-publish-start-id.txt': '2', 'assets/index-entry.js': `release ${ID}` };
    expect(judgeProtectedKeys(idle, announced, ID).blamed).toEqual(['assets/index-entry.js']);
  });

  it('does not blame it for a deploy that published meanwhile', () => {
    const after = { ...idle, 'cdn-publish-start-id.txt': '2', 'assets/index.css': 'new', 'cdn-build-id.txt': '1785000000000' };
    expect(judgeProtectedKeys(idle, after, ID)).toMatchObject({ blamed: [], deployWindow: true });
  });
});

describe('deploy snapshot', () => {
  const artifact = (id: number, extra = {}) => ({
    name: 'prepared-snapshot',
    expired: false,
    created_at: `2026-12-2${id}T00:00:00Z`,
    workflow_run: { id, head_branch: 'main', head_repository_id: 1, repository_id: 1 },
    ...extra,
  });
  const sha = 'a'.repeat(40);
  const run = (id: number, file = 'deploy.yml') => ({ id, path: `.github/workflows/${file}`, event: 'schedule', head_sha: sha });

  it('uses the newest live artifact produced by deploy.yml on main', () => {
    const fork = { workflow_run: { id: 4, head_branch: 'main', head_repository_id: 2, repository_id: 1 } };
    const picked = pickSnapshot(
      [artifact(1), artifact(2), artifact(3), artifact(4, fork), artifact(5, { expired: true })],
      (id: number) => run(id, id === 3 ? 'deploy-matrix-experiment.yml' : 'deploy.yml'),
    );
    expect(picked).toMatchObject({ runId: '2', sha });
    expect(pickSnapshot([artifact(3)], (id: number) => run(id, 'other.yml'))).toBeNull();
  });

  it('separates the files to restore from HEAD from those HEAD deleted', () => {
    expect(parseOverlay('M\0data/a b.ts\0D\0data/old.json\0A\0data/new.json\0')).toEqual({
      restore: ['data/a b.ts', 'data/new.json'],
      remove: ['data/old.json'],
    });
    expect(parseOverlay('')).toEqual({ restore: [], remove: [] });
  });
});

describe('ui-fast-publish.yml', () => {
  const load = (name: string) => YAML.parse(readFileSync(path.join(ROOT, '.github/workflows', name), 'utf8'));
  const workflow = load('ui-fast-publish.yml');
  const steps = workflow.jobs.release.steps as Array<{ name: string; run?: string }>;

  it('is manual only, read-only on GitHub and outside the deploy lock', () => {
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
    expect(workflow.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(workflow.concurrency.group).toBe('ui-fast-publish');
    expect(JSON.stringify(workflow.jobs)).not.toMatch(/it-cdn-assets-publish|cf-purge|purge-changed-cdn-assets|deploy-it-pages-prep/);
  });

  it('freezes the VITE_ article ad variant exactly as the deploy does', () => {
    const name = 'Freeze article-detail ATF ad input before SSG';
    const deployed = load('deploy.yml').jobs['build-locale'].steps.find((step: { name?: string }) => step.name === name);
    expect(deployed.run).toBeTruthy();
    expect(steps.find((step) => step.name === name)?.run).toBe(deployed.run);
  });
});
