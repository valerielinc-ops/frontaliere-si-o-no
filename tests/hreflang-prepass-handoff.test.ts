// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * The page list a non-IT build leg hands to deploy-publish.yml is true only for
 * the tree its pre-pass read. The publisher checks the pages the list names;
 * a page it does not name (say, one that was noindex and got a hreflang block
 * later) can only be caught here, by refusing the handoff when anything under
 * the locale changed after the pre-pass started.
 */

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts/ci/hreflang-prepass-handoff.sh');

describe('hreflang-prepass-handoff.sh', () => {
  let tmp = '';
  const at = (...parts: string[]) => path.join(tmp, ...parts);
  const run = () => {
    const result = spawnSync('bash', [SCRIPT, at('dist'), 'fr', at('cache'), at('out', 'hreflang-prepass')], { encoding: 'utf8' });
    return { status: result.status, stdout: result.stdout, handed: fs.existsSync(at('out', 'hreflang-prepass')) };
  };
  // ctime follows the kernel clock tick: leave one between the two moments.
  const tick = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hreflang-handoff-'));
    fs.mkdirSync(at('dist', 'fr', 'a'), { recursive: true });
    fs.mkdirSync(at('dist', 'fr', 'b'), { recursive: true });
    fs.mkdirSync(at('cache'));
    fs.mkdirSync(at('out'));
    fs.writeFileSync(at('dist', 'fr.html'), 'home');
    fs.writeFileSync(at('dist', 'fr', 'a', 'index.html'), 'a');
    fs.writeFileSync(at('dist', 'fr', 'b', 'index.html'), 'b');
    tick();
    fs.writeFileSync(at('cache', 'prepass-start'), '');
    tick();
    fs.writeFileSync(at('cache', 'fr.pages.jsonl'), '{"kind":"header"}\n');
    fs.writeFileSync(at('cache', 'fr.json'), '{}');
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('hands over the page list and the manifest of an untouched tree', () => {
    // What the pack step itself writes sits beside the locale, not inside it.
    fs.writeFileSync(at('dist', 'build-id.txt'), 'id');
    fs.readFileSync(at('dist', 'fr', 'a', 'index.html'));
    const result = run();
    expect(result).toMatchObject({ status: 0, handed: true });
    expect(fs.readdirSync(at('out', 'hreflang-prepass')).sort()).toEqual(['fr.json', 'fr.pages.jsonl']);
  });

  it.each([
    ['a page was rewritten', () => fs.writeFileSync(at('dist', 'fr', 'b', 'index.html'), 'c')],
    ['a page was rewritten and its mtime set back', () => {
      const file = at('dist', 'fr', 'b', 'index.html');
      const { atime, mtime } = fs.statSync(file);
      fs.writeFileSync(file, 'c');
      fs.utimesSync(file, atime, mtime);
    }],
    ['a page was replaced by an older file', () => {
      fs.writeFileSync(at('older'), 'old');
      fs.utimesSync(at('older'), new Date(0), new Date(0));
      fs.renameSync(at('older'), at('dist', 'fr', 'b', 'index.html'));
    }],
    ['a page was added', () => fs.writeFileSync(at('dist', 'fr', 'b', 'new.html'), 'n')],
    ['a page was removed', () => fs.rmSync(at('dist', 'fr', 'b', 'index.html'))],
    ['a directory was removed', () => fs.rmSync(at('dist', 'fr', 'b'), { recursive: true })],
    ['the flat homepage changed', () => fs.writeFileSync(at('dist', 'fr.html'), 'home 2')],
    ['the page list is missing', () => fs.rmSync(at('cache', 'fr.pages.jsonl'))],
    ['the manifest is missing', () => fs.rmSync(at('cache', 'fr.json'))],
    ['the start of the pre-pass is unknown', () => fs.rmSync(at('cache', 'prepass-start'))],
    ['the locale tree is missing', () => fs.rmSync(at('dist', 'fr'), { recursive: true })],
  ])('hands over nothing, without failing the pack, when %s', (_name, change) => {
    fs.mkdirSync(at('out', 'hreflang-prepass'));
    change();
    const result = run();
    expect(result).toMatchObject({ status: 0, handed: false });
    expect(result.stdout).toContain('::warning title=hreflang prepass not handed over (fr)');
  });
});

describe('the workflows around the handoff', () => {
  type Step = { name?: string; id?: string; run?: string; uses?: string };
  const steps = (file: string, job: string): Step[] => (
    parse(fs.readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8')).jobs[job].steps
  );
  const index = (list: Step[], name: string) => {
    const at = list.findIndex((step) => step.name === name);
    expect(at, `step «${name}»`).toBeGreaterThanOrEqual(0);
    return at;
  };

  it('the build marks the start before the pre-pass reads dist and joins the check after the tar', () => {
    const build = steps('deploy.yml', 'build-locale');
    const pre = build[index(build, 'Hreflang index manifest (pre-barrier, no rewrite)')].run!;
    expect(pre).toContain("--prepass-cache '.cache/hreflang-index-manifest/${{ matrix.locale }}.pages.jsonl'");
    expect(pre.indexOf('prepass-start')).toBeGreaterThan(0);
    expect(pre.indexOf('prepass-start')).toBeLessThan(pre.indexOf('hreflang-index-manifest.mjs dist'));
    const pack = build[index(build, 'Pack non-IT locale shard source artifact')].run!;
    const order = ['rm -rf "$out"', 'start hreflang-prepass-handoff', 'ptar_create dist', 'wait hreflang-prepass-handoff'].map((text) => pack.indexOf(text));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(0);
  });

  it('the publisher reuses the list only with the run id of the build', () => {
    const publish = steps('deploy-publish.yml', 'publish-nonit-shards');
    const finalize = publish[index(publish, 'Finalize deferred same-run hreflang graph')].run!;
    expect(finalize).toContain('--require-foreign-manifests');
    expect(finalize).toContain('--reuse-prepass-cache "$prepass/${BUILD_LOCALE}.pages.jsonl" --prepass-run-id "$SOURCE_RUN_ID"');
  });

  // Nothing checks the unlisted pages after the extraction. A step added here
  // must not write a page in dist: if it does, it goes after the finalization.
  it('only known steps run between the extraction and the finalization', () => {
    const publish = steps('deploy-publish.yml', 'publish-nonit-shards');
    const between = publish
      .slice(index(publish, 'Extract non-IT source artifact') + 1, index(publish, 'Finalize deferred same-run hreflang graph'))
      .map((step) => step.name);
    expect(between).toEqual([
      'Detect deferred job OG fallback handoff contract',
      'Download deferred job OG fallback handoff from build run',
      'Install deferred job OG fallback handoff',
      'Classify non-IT source hreflang state',
      'Exchange same-run hreflang manifests for deferred locale',
    ]);
  });
});
