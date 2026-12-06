// @vitest-environment node
/**
 * The IT left-out sitemap receipts must outlive `step_drop_assets`.
 *
 * Publish 47623892532 failed because main() ran the dist/assets drop before the
 * bridge/retention evidence step: the IT receipts live in dist/assets, so the
 * evidence found none (entries=0) and the fast gate rejected every removed IT
 * events URL. The fix copies them out of dist before the drop.
 *
 * All paths below are invented. The script hard-codes /tmp, so the functions run
 * from a copy whose /tmp/ is a throwaway directory.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SITEMAP_LEFT_OUT_RECEIPT_KIND, sitemapLeftOutReceiptName } from '../scripts/lib/sitemap-family-coverage.mjs';

const REPO = path.resolve(__dirname, '..');
const SCRIPT = fs.readFileSync(path.join(REPO, 'scripts/lib/deploy-it-pages-prep.sh'), 'utf8');
const ORIGIN = 'https://frontaliereticino.ch';
const SITEMAP = 'sitemap-eventi-storici.xml';
const FAMILY = 'events';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

function write(root: string, relative: string, contents: string): void {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

const page = (url: string) =>
  `<!doctype html><html><head><meta name="robots" content="index,follow"><link rel="canonical" href="${url}"></head><body>ok</body></html>`;

/** A build: three IT event pages left the sitemap, all decided `left-out` by the rule. */
function fixture(opts: { receipt: boolean }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-left-out-'));
  roots.push(root);
  const removed = ['aaa', 'bbb', 'ccc'].map((slug) => `${ORIGIN}/eventi/${slug}/`);
  const kept = `${ORIGIN}/eventi/keep/`;
  const work = path.join(root, 'work');
  for (const url of [...removed, kept]) write(work, `dist/${new URL(url).pathname.slice(1)}index.html`, page(url));
  write(work, 'dist/assets/app-123.js', '/* asset */');
  if (opts.receipt) {
    write(work, `dist/assets/${sitemapLeftOutReceiptName(FAMILY, 'it')}`, JSON.stringify({
      schemaVersion: 1, kind: SITEMAP_LEFT_OUT_RECEIPT_KIND, complete: true, family: FAMILY, locale: 'it', urls: removed,
    }));
  }
  const tmp = path.join(root, 'tmp');
  write(tmp, 'pre-deploy-sitemap-urls.json', JSON.stringify({ version: 3, perSitemap: { [SITEMAP]: [kept, ...removed] } }));
  write(tmp, 'new-sitemap-urls.json', JSON.stringify({ version: 3, perSitemap: { [SITEMAP]: [kept] } }));
  return { root, work, tmp };
}

/** Runs the real functions, in main()'s order, with step_drop_assets replaced by its `rm -rf`. */
function runSequence(root: string, work: string, tmp: string, steps: string[]) {
  const script = SCRIPT
    .replaceAll('/tmp/', `${tmp}/`)
    .replace('node scripts/ci/build-sitemap-family-bridge-evidence.mjs', `node ${REPO}/scripts/ci/build-sitemap-family-bridge-evidence.mjs`);
  const scriptFile = path.join(root, 'prep.sh');
  fs.writeFileSync(scriptFile, script);
  const body = steps.map((step) => (step === 'drop' ? 'rm -rf dist/assets' : step)).join('\n');
  let status = 0;
  let output = '';
  try {
    output = execFileSync('bash', ['-c', `. "${scriptFile}"; ${body}`], { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    status = failure.status ?? 1;
    output = `${failure.stdout ?? ''}${failure.stderr ?? ''}`;
  }
  return { status, output };
}

const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const STEPS = ['step_stash_it_left_out_receipts', 'drop', 'step_build_sitemap_family_bridge_evidence'];

describe('IT left-out receipts across the dist/assets drop', () => {
  it('the receipt reaches the bundle and the retention evidence has entries after the drop', () => {
    const { root, work, tmp } = fixture({ receipt: true });
    const { status, output } = runSequence(root, work, tmp, STEPS);
    expect(status, output).toBe(0);
    const receiptName = sitemapLeftOutReceiptName(FAMILY, 'it');
    expect(fs.existsSync(path.join(work, 'dist/assets'))).toBe(false);
    expect(fs.existsSync(path.join(tmp, 'sitemaps-bundle', receiptName))).toBe(true);
    const evidence = readJson(path.join(tmp, 'sitemap-family-retention-evidence.json'));
    expect(evidence.entries.map((entry: { url: string }) => entry.url)).toEqual(
      ['aaa', 'bbb', 'ccc'].map((slug) => `${ORIGIN}/eventi/${slug}/`),
    );
    expect(evidence.notRetained).toEqual([]);
  });

  it('regression: without the stash (the old order) the evidence is empty and the removals are not retained', () => {
    const { root, work, tmp } = fixture({ receipt: true });
    const { status } = runSequence(root, work, tmp, ['IT_LEFT_OUT_STASH=/nonexistent/none', 'drop', 'step_build_sitemap_family_bridge_evidence']);
    expect(status).toBe(1);
    const evidence = readJson(path.join(tmp, 'sitemap-family-retention-evidence.json'));
    expect(evidence.entries).toEqual([]);
    expect(evidence.notRetained).toHaveLength(3);
    expect(evidence.notRetained[0].reason).toBe('no left-out receipt for this family and language');
  });

  it('missing receipts are reported and fatal for the step when removed IT URLs need them', () => {
    const { root, work, tmp } = fixture({ receipt: false });
    const { status, output } = runSequence(root, work, tmp, STEPS);
    expect(status).toBe(1);
    expect(output).toContain('::error title=Sitemap receipts::no IT left-out receipt reached the sitemaps bundle');
  });

  it('a build with no IT removal needs no receipt and does not fail', () => {
    const { root, work, tmp } = fixture({ receipt: false });
    write(tmp, 'pre-deploy-sitemap-urls.json', fs.readFileSync(path.join(tmp, 'new-sitemap-urls.json'), 'utf8'));
    const { status, output } = runSequence(root, work, tmp, STEPS);
    expect(status, output).toBe(0);
    expect(output).toContain('no IT left-out receipt in the bundle');
  });

  it('the receipts of dist/assets never stay in dist when the drop keeps the folder', () => {
    const { root, work, tmp } = fixture({ receipt: true });
    const { status, output } = runSequence(root, work, tmp, ['step_stash_it_left_out_receipts', 'step_build_sitemap_family_bridge_evidence']);
    expect(status, output).toBe(0);
    expect(fs.readdirSync(path.join(work, 'dist/assets'))).toEqual(['app-123.js']);
  });
});

describe('main() order contract', () => {
  const main = SCRIPT.slice(SCRIPT.indexOf('\nmain() {'));
  it('keeps the IT receipts before dropping dist/assets, and builds the evidence after the drop', () => {
    const stash = main.indexOf('step_stash_it_left_out_receipts');
    const drop = main.indexOf('step_drop_assets');
    const evidence = main.indexOf('step_build_sitemap_family_bridge_evidence');
    expect(stash).toBeGreaterThan(-1);
    expect(stash).toBeLessThan(drop);
    expect(drop).toBeLessThan(evidence);
  });

  it('the evidence step reads the stash, not dist/assets, and does not swallow a failed copy', () => {
    const step = SCRIPT.slice(SCRIPT.indexOf('step_build_sitemap_family_bridge_evidence() {'), SCRIPT.indexOf('# ── 9. Stage sitemaps bundle'));
    expect(step).toContain('--left-out-dir "$IT_LEFT_OUT_STASH"');
    expect(step).not.toContain('--left-out-dir dist/assets');
    expect(step).not.toMatch(/cp -f [^\n]*sitemap-left-out[^\n]*\|\| true/u);
  });
});
