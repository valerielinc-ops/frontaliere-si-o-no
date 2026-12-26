/**
 * The two read-only dist checks that split their walk among threads must give
 * the answer of the single-threaded walk they replaced.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { findDotfilePages, findDotfilePagesInDist } from '../scripts/audit-no-dotfile-html.mjs';
import {
  measureLargestSectionGitTreeBytes,
  measureSectionTreeLayoutMetrics,
} from '../scripts/ci/measure-section-tree-layout-metrics.mjs';
import { DIR_WALK_BATCH, dirBatches, startDirWorkers } from '../scripts/lib/parallel-dir-walk.mjs';

const AUDIT = path.resolve('scripts/audit-no-dotfile-html.mjs');
const METRICS = path.resolve('scripts/ci/measure-section-tree-layout-metrics.mjs');
/** Above the batch size, so the section root is really split. */
const PAGES = DIR_WALK_BATCH * 2 + 40;

let tmp: string;
let dist: string;

function write(rel: string, body = 'x'): void {
  const file = path.join(dist, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dir-walk-'));
  dist = path.join(tmp, 'dist');
  for (let i = 0; i < PAGES; i++) write(`en/find-jobs-ticino/annuncio-di-prova-${i}-è/index.html`);
  write('en/find-jobs-ticino/index.html');
  write('en/find-jobs-ticino/annuncio-di-prova-7-è/pagina/2/index.html');
  fs.mkdirSync(path.join(dist, 'en/find-jobs-ticino/vuota/annidata'), { recursive: true });
  write('en/guida/index.html');
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const auditCli = () => spawnSync('node', [AUDIT], { cwd: tmp, encoding: 'utf8', timeout: 60_000 });

describe('dotfile page audit', () => {
  it('passes a clean tree, and exits', () => {
    const run = auditCli();
    expect(run.stderr).toBe('');
    expect(run.stdout.match(/PASS/g)).toHaveLength(1);
    expect(run.status).toBe(0);
  });

  it('finds the same dotfile pages as the plain walk, at every depth', async () => {
    write('.html', 'radice');
    write('en/guida/.html');
    write(`en/find-jobs-ticino/annuncio-di-prova-${PAGES - 1}-è/.html`, 'ultima');
    write('en/find-jobs-ticino/annuncio-di-prova-7-è/pagina/2/.bozza.html');
    write('en/find-jobs-ticino/annuncio-di-prova-7-è/.nota.txt');
    write('assets/.html');
    const key = (pages: { file: string; size: number }[]) => pages.map((page) => `${page.file} ${page.size}`).sort();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const found = key(await findDotfilePagesInDist(dist));
    expect(warn).not.toHaveBeenCalled();
    expect(found).toHaveLength(4);
    expect(found).toEqual(key(findDotfilePages(tmp, ['dist'])));

    const run = auditCli();
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('FAIL — 4 dotfile .html files');
    expect(run.stderr).toContain('dist/.html (6 bytes)');
  });
});

describe('section tree measurement', () => {
  const root = () => path.join(dist, 'en/find-jobs-ticino');

  it('returns the bytes of the plain walk', async () => {
    const workers = startDirWorkers(pathToFileURL(METRICS).href, 'measureSubdirectories');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const plain = await measureLargestSectionGitTreeBytes(root());
      expect(plain).toBeGreaterThan(PAGES * 40);
      expect(await measureLargestSectionGitTreeBytes(root(), workers)).toBe(plain);
      expect(await measureLargestSectionGitTreeBytes(path.join(dist, 'assente'), workers)).toBe(0);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      await workers.close();
    }
  });

  it('counts the pages left to their published copy like the ones in dist', async () => {
    const [, ...rest] = fs.readdirSync(root()).filter((name) => fs.statSync(path.join(root(), name)).isDirectory());
    const away = rest.slice(0, rest.length - 5);
    const list = path.join(tmp, 'kept.txt');
    // One is in dist too: counted once.
    const rows = [...away, rest.at(-1)!].map((name) => `R\ten/find-jobs-ticino/${name}/index.html`)
      .concat('R\ten/find-jobs-ticino-bis/altra/index.html', 'W\ten/find-jobs-ticino/scritta/index.html', 'D\ten/find-jobs-ticino/tolta/index.html');
    fs.writeFileSync(list, `${[JSON.stringify({ type: 'header', version: 1, locale: 'en' }), ...rows, JSON.stringify({ type: 'footer', rows: rows.length })].join('\n')}\n`);
    const measure = async (retainedFile?: string) => (await measureSectionTreeLayoutMetrics({
      dist, locale: 'en', sourceRunId: '1', sourceSha: 'a'.repeat(40), slugs: { ticino: { en: 'find-jobs-ticino' } }, retainedFile,
    })).sections.ticino.bytes;
    const whole = await measure();
    for (const name of away) fs.rmSync(path.join(root(), name), { recursive: true });
    expect(await measure()).toBeLessThan(whole / 10);
    expect(await measure(list)).toBe(whole);
  });

  it('says so when a short build comes without the list of the pages it left online', () => {
    const evidence = path.join(dist, 'assets', 'expired-archive-evidence-en.json');
    fs.mkdirSync(path.dirname(evidence), { recursive: true });
    const warned = (partial: boolean, list = 'missing.txt') => {
      fs.writeFileSync(evidence, JSON.stringify({ partial }));
      const result = spawnSync(process.execPath, ['scripts/ci/measure-section-tree-layout-metrics.mjs', '--dist', dist, '--locale', 'en',
        '--source-run-id', '1', '--source-run-attempt', '1', '--source-sha', 'a'.repeat(40), '--tree-limit', '52428800',
        '--retained', path.join(tmp, list), '--out', path.join(tmp, 'out.json')], { encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
      return /::warning::en: this build left pages to their published copy but their list .* is missing/.test(result.stderr);
    };
    expect(warned(true)).toBe(true);
    expect(warned(false)).toBe(false);
    const rows = [{ type: 'header', version: 1, locale: 'en' }, { type: 'footer', rows: 0 }];
    fs.writeFileSync(path.join(tmp, 'list.txt'), rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
    expect(warned(true, 'list.txt')).toBe(false);
    fs.rmSync(path.dirname(evidence), { recursive: true });
  });

  it('still refuses an unsupported entry, with the same message', async () => {
    const pipe = path.join(root(), 'annuncio-di-prova-3-è', 'coda');
    expect(spawnSync('mkfifo', [pipe]).status).toBe(0);
    await expect(measureSectionTreeLayoutMetrics({
      dist, locale: 'en', sourceRunId: '1', sourceSha: 'a'.repeat(40), slugs: { ticino: { en: 'find-jobs-ticino' } },
    })).rejects.toThrow(`unsupported filesystem entry in section tree: ${pipe}`);
  });

  it('falls back to the plain walk when the workers cannot run', async () => {
    const broken = startDirWorkers(pathToFileURL(path.join(tmp, 'assente.mjs')).href, 'nulla', 2);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await measureLargestSectionGitTreeBytes(root(), broken)).toBe(await measureLargestSectionGitTreeBytes(root()));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('single-threaded walk'));
    } finally {
      await broken.close();
    }
  });

  it('runs once from the command line', () => {
    const out = path.join(tmp, 'metrics.json');
    const run = spawnSync('node', [METRICS, '--dist', dist, '--locale', 'en', '--source-run-id', '1', '--source-run-attempt', '1',
      '--source-sha', 'a'.repeat(40), '--tree-limit', '52428800', '--out', out], { encoding: 'utf8', timeout: 60_000 });
    expect(run.stderr).toBe('');
    expect(run.stdout.match(/measured/g)).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(out, 'utf8')).locale).toBe('en');
  });
});

describe('dirBatches', () => {
  it('keeps every name once, in order', () => {
    const names = Array.from({ length: 7 }, (_, i) => `n${i}`);
    expect([...dirBatches(names, 3)]).toEqual([['n0', 'n1', 'n2'], ['n3', 'n4', 'n5'], ['n6']]);
    expect([...dirBatches([], 3)]).toEqual([]);
  });
});
