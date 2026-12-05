// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildSitemapFamilyBridgeEvidence,
  buildSitemapFamilyRetentionEvidence,
  createTarDistReader,
  hasNoindexFollow,
  urlLocale,
} from '../../scripts/ci/build-sitemap-family-bridge-evidence.mjs';
import {
  SITEMAP_LEFT_OUT_RECEIPT_KIND,
  evaluateSitemapFamilyCoverage,
  sitemapLeftOutReceiptName,
} from '../../scripts/lib/sitemap-family-coverage.mjs';

const temporaryRoots: string[] = [];

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sitemap-family-bridge-evidence-'));
  temporaryRoots.push(root);
  return root;
}

function writeFile(root: string, relative: string, contents: string): void {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents, 'utf8');
}

function makeTar(root: string, members: Array<{ name: string; contents: string }>): string {
  const source = path.join(root, 'source');
  fs.mkdirSync(source, { recursive: true });
  for (const member of members) writeFile(source, member.name.replace(/^\.\//u, ''), member.contents);
  const tarFile = path.join(root, 'dist.tar');
  execFileSync('tar', ['-cf', tarFile, ...members.map(({ name }) => name)], { cwd: source });
  return tarFile;
}

function snapshot(urls: string[]) {
  return { version: 3, perSitemap: { 'sitemap-orphan-landings.xml': urls } };
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('sitemap family bridge evidence builder', () => {
  it.each([
    ['unquoted attributes', '<meta name=robots content=noindex,follow>', true],
    ['double-quoted attributes', '<meta name="robots" content="noindex,follow">', true],
    ['content before name with spaced directives', '<meta content="noindex, follow" name="robots">', true],
    ['single-quoted content', "<meta name='robots' content='noindex,follow'>", true],
    ['index directive', '<meta name=robots content=index,follow>', false],
    ['nofollow directive', '<meta name=robots content=noindex,nofollow>', false],
    ['missing robots tag', '<meta name=viewport content=width=device-width>', false],
    ['description tag', '<meta name=description content=noindex,follow>', false],
  ])('accepts only noindex,follow robots directives (%s)', (_label, html, expected) => {
    expect(hasNoindexFollow(html)).toBe(expected);
  });

  it('ignores a robots decoy inside a raw-text element', () => {
    const fake = '<meta name="robots" content="noindex,follow">';
    const html = `<script>const decoy = ${JSON.stringify(fake)};</script>`
      + '<meta name="robots" content="index,follow">';

    expect(hasNoindexFollow(html)).toBe(false);
  });

  it.each([
    ['https://frontaliereticino.ch/', 'it'],
    ['https://frontaliereticino.ch/ricerca/x/', 'it'],
    ['https://frontaliereticino.ch/de/suche/x/', 'de'],
    ['https://frontaliereticino.ch/en/y/', 'en'],
    ['https://frontaliereticino.ch/fr/z/', 'fr'],
  ])('detects locale for %s', (url, locale) => {
    expect(urlLocale(url)).toBe(locale);
  });

  it.each([true, false])('ignores corpus topics and requires a local bridge (present: %s)', (bridgePresent) => {
    const topic = 'https://frontaliereticino.ch/articoli-frontaliere/argomenti/permesso-g/';
    const profession = 'https://frontaliereticino.ch/lavoro-berna-contabile/';
    const distDir = tempRoot();
    if (bridgePresent) {
      writeFile(distDir, 'lavoro-berna-contabile/index.html', '<meta name="robots" content="noindex,follow">');
    }

    const result = buildSitemapFamilyBridgeEvidence({
      previousSnapshot: { version: 3, perSitemap: {
        'sitemap-topics-frontaliere.xml': [topic],
        'sitemap-profession-cantons.xml': [profession],
      } },
      currentSnapshot: snapshot([]),
      distDir,
      locale: 'it',
    });

    expect(result.externallyServed).toEqual([{ family: 'topics', url: topic }]);
    expect(result.entries.map(({ url }) => url)).toEqual(bridgePresent ? [profession] : []);
    expect(result.missing).toEqual(bridgePresent ? [] : [{
      family: 'profession-cantons', url: profession, reason: 'bridge file is absent from dist',
    }]);
    expect(result.complete).toBe(bridgePresent);
  });

  it('filters removed URLs to the requested locale without reporting other locales as missing', () => {
    const urls = [
      'https://frontaliereticino.ch/ricerca/x/',
      'https://frontaliereticino.ch/en/y/',
      'https://frontaliereticino.ch/de/suche/z/',
      'https://frontaliereticino.ch/fr/a/',
    ];
    const root = tempRoot();
    const distDir = path.join(root, 'dist');
    writeFile(distDir, 'de/suche/z/index.html', '<meta name="robots" content="noindex,follow">');

    const result = buildSitemapFamilyBridgeEvidence({
      previousSnapshot: snapshot(urls),
      currentSnapshot: snapshot([]),
      distDir,
      locale: 'de',
    });

    expect(result.locale).toBe('de');
    expect(result.entries.map(({ url }) => url)).toEqual([urls[2]]);
    expect(result.missing).toEqual([]);
    expect(result.complete).toBe(true);
  });

  it('keeps the unfiltered behavior when locale is omitted', () => {
    const urls = [
      'https://frontaliereticino.ch/ricerca/x/',
      'https://frontaliereticino.ch/en/y/',
      'https://frontaliereticino.ch/de/suche/z/',
      'https://frontaliereticino.ch/fr/a/',
    ];
    const root = tempRoot();
    const distDir = path.join(root, 'dist');
    writeFile(distDir, 'de/suche/z/index.html', '<meta name="robots" content="noindex,follow">');

    const result = buildSitemapFamilyBridgeEvidence({
      previousSnapshot: snapshot(urls),
      currentSnapshot: snapshot([]),
      distDir,
    });

    expect(result).not.toHaveProperty('locale');
    expect(result.entries.map(({ url }) => url)).toEqual([urls[2]]);
    const expectedMissing = [urls[0], urls[1], urls[3]]
      .sort((a, b) => `orphan-landings\0${a}`.localeCompare(`orphan-landings\0${b}`));
    expect(result.missing.map(({ url }) => url)).toEqual(expectedMissing);
    expect(result.complete).toBe(false);
  });

  it('reads tar members with and without a ./ prefix and reports tar stderr on failure', () => {
    const root = tempRoot();
    const itHtml = '<meta name=robots content=noindex,follow>';
    const deHtml = '<html>de bridge</html>';
    const tarFile = makeTar(root, [
      { name: './ricerca/x/index.html', contents: itHtml },
      { name: 'de/suche/y/index.html', contents: deHtml },
    ]);
    const reader = createTarDistReader(tarFile);

    expect(reader.exists('ricerca/x/index.html')).toBe(true);
    expect(reader.read('ricerca/x/index.html')).toBe(itHtml);
    expect(reader.exists('de/suche/y/index.html')).toBe(true);
    expect(reader.read('de/suche/y/index.html')).toBe(deHtml);
    expect(reader.exists('de/suche/missing/index.html')).toBe(false);

    const missingTar = path.join(root, 'missing.tar');
    const tarFailure = spawnSync('tar', ['-tf', missingTar], { encoding: 'utf8' });
    expect(tarFailure.status).not.toBe(0);
    expect(tarFailure.stderr.trim()).not.toBe('');
    expect(() => createTarDistReader(missingTar)).toThrow(tarFailure.stderr.trim());
  });

  it('builds sha256 evidence from tar bytes and marks files without noindex,follow missing', () => {
    const root = tempRoot();
    const itUrl = 'https://frontaliereticino.ch/ricerca/x/';
    const deUrl = 'https://frontaliereticino.ch/de/suche/y/';
    const itHtml = '<!doctype html><meta name="robots" content="noindex,follow"><body>IT</body>';
    const deHtml = '<!doctype html><meta name="robots" content="index,follow"><body>DE</body>';
    const distReader = createTarDistReader(makeTar(root, [
      { name: './ricerca/x/index.html', contents: itHtml },
      { name: 'de/suche/y/index.html', contents: deHtml },
    ]));

    const result = buildSitemapFamilyBridgeEvidence({
      previousSnapshot: snapshot([itUrl, deUrl]),
      currentSnapshot: snapshot([]),
      distReader,
    });

    expect(result.entries).toEqual([{
      family: 'orphan-landings',
      url: itUrl,
      path: 'ricerca/x/index.html',
      sha256: crypto.createHash('sha256').update(itHtml).digest('hex'),
      robots: 'noindex,follow',
    }]);
    expect(result.missing).toEqual([{
      family: 'orphan-landings',
      url: deUrl,
      reason: 'bridge file is not noindex,follow',
    }]);
    expect(result.complete).toBe(false);
  });
});

describe('bridge evidence and the low-yield removals of a retention family', () => {
  const ORIGIN = 'https://frontaliereticino.ch';
  const PROFESSION = 'sitemap-profession-cantons.xml';
  const ORPHAN = 'sitemap-orphan-landings.xml';
  const professionUrl = (i: number) => `${ORIGIN}/lavoro-berna-professione-${i}/`;
  const orphanUrl = (i: number) => `${ORIGIN}/ricerca/orfana-${i}/`;
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);
  const indexPage = (url: string) => `<meta name="robots" content="index,follow"><link rel="canonical" href="${url}">`;
  const bridgePage = '<meta name="robots" content="noindex,follow">';
  const route = (url: string) => `${new URL(url).pathname.replace(/^\/+|\/+$/gu, '')}/index.html`;

  /** The receipt the plugin writes for a family: the URLs the rule decided `left-out`, per language. */
  function writeReceipts(dir: string, family: string, urls: string[]): void {
    for (const locale of ['it', 'en', 'de', 'fr']) {
      writeFile(dir, sitemapLeftOutReceiptName(family, locale), JSON.stringify({
        schemaVersion: 1,
        kind: SITEMAP_LEFT_OUT_RECEIPT_KIND,
        complete: true,
        family,
        locale,
        urls: urls.filter((url) => urlLocale(url) === locale),
      }));
    }
  }

  /**
   * profession-cantons (retention + tolerant): 100 listed before, 50 stay, 5 became real
   * bridges, 45 are index pages the rule left out. orphan-landings: 100 listed before,
   * 95 stay, 5 became bridges (daily churn of another tolerant family).
   */
  function scenario(opts: { receipt: number[] }) {
    const root = tempRoot();
    const distDir = path.join(root, 'dist');
    const professionBefore = range(0, 100).map(professionUrl);
    const orphanBefore = range(0, 100).map(orphanUrl);
    for (const i of range(0, 100)) {
      writeFile(distDir, route(professionUrl(i)), i >= 95 ? bridgePage : indexPage(professionUrl(i)));
      writeFile(distDir, route(orphanUrl(i)), bridgePage);
    }
    const previousSnapshot = { version: 3, perSitemap: { [PROFESSION]: professionBefore, [ORPHAN]: orphanBefore } };
    const currentSnapshot = {
      version: 3,
      perSitemap: { [PROFESSION]: professionBefore.slice(0, 50), [ORPHAN]: orphanBefore.slice(0, 95) },
    };
    const leftOutDir = path.join(root, 'receipts');
    writeReceipts(leftOutDir, 'profession-cantons', opts.receipt.map(professionUrl));
    return { distDir, leftOutDir, previousSnapshot, currentSnapshot };
  }

  it('a mixed decrease: the bridges are entries, the URLs of the receipt are neither entries nor missing, and the evidence is complete', () => {
    const { distDir, leftOutDir, previousSnapshot, currentSnapshot } = scenario({ receipt: range(50, 95) });
    const result = buildSitemapFamilyBridgeEvidence({ previousSnapshot, currentSnapshot, distDir, leftOutDir });
    const entryUrls = result.entries.map(({ url }: { url: string }) => url);
    expect(result.complete).toBe(true);
    expect(result.missing).toEqual([]);
    for (const i of range(95, 100)) expect(entryUrls).toContain(professionUrl(i));
    for (const i of range(50, 95)) expect(entryUrls).not.toContain(professionUrl(i));
    expect(result.retainedByRule).toHaveLength(45);
    // the 5 orphan-landings bridges are there too
    expect(entryUrls.filter((url: string) => url.includes('/ricerca/orfana-'))).toHaveLength(5);
  });

  it('a removed index page that is not in the receipt stays missing and the evidence stays incomplete', () => {
    // station 60 was NOT decided left-out (a bug dropped it): the receipt lacks it
    const { distDir, leftOutDir, previousSnapshot, currentSnapshot } = scenario({ receipt: range(50, 95).filter((i) => i !== 60) });
    const result = buildSitemapFamilyBridgeEvidence({ previousSnapshot, currentSnapshot, distDir, leftOutDir });
    expect(result.complete).toBe(false);
    expect(result.missing).toEqual([{ family: 'profession-cantons', url: professionUrl(60), reason: 'bridge file is not noindex,follow' }]);
    // same without any receipt directory, as before the change
    const noReceipts = buildSitemapFamilyBridgeEvidence({ previousSnapshot, currentSnapshot, distDir });
    expect(noReceipts.complete).toBe(false);
    expect(noReceipts.missing).toHaveLength(45);
  });

  it.each([
    ['noindex without follow', '<meta name="robots" content="noindex"><link rel="canonical" href="URL">'],
    ['noindex,nofollow', '<meta name="robots" content="noindex,nofollow"><link rel="canonical" href="URL">'],
    ['a canonical that is not the page itself', '<meta name="robots" content="index,follow"><link rel="canonical" href="https://frontaliereticino.ch/altra-pagina/">'],
    ['no canonical at all', '<meta name="robots" content="index,follow">'],
    ['two canonicals', '<meta name="robots" content="index,follow"><link rel="canonical" href="URL"><link rel="canonical" href="https://frontaliereticino.ch/x/">'],
  ])('a receipt URL whose page does not qualify for retention (%s) stays missing and the evidence is incomplete', (_label, template) => {
    const { distDir, leftOutDir, previousSnapshot, currentSnapshot } = scenario({ receipt: range(50, 95) });
    writeFile(distDir, route(professionUrl(70)), template.replace('URL', professionUrl(70)));
    const result = buildSitemapFamilyBridgeEvidence({ previousSnapshot, currentSnapshot, distDir, leftOutDir });
    expect(result.complete).toBe(false);
    expect(result.missing).toEqual([{ family: 'profession-cantons', url: professionUrl(70), reason: 'bridge file is not noindex,follow' }]);
    expect(result.entries.map(({ url }: { url: string }) => url)).not.toContain(professionUrl(70));
    expect(result.retainedByRule).toHaveLength(44);
  });

  it('the bridge builder skips a page only when the retention builder accepts the same page', () => {
    const { distDir, leftOutDir, previousSnapshot, currentSnapshot } = scenario({ receipt: range(50, 95) });
    writeFile(distDir, route(professionUrl(70)), '<meta name="robots" content="noindex"><link rel="canonical" href="X">');
    const bridge = buildSitemapFamilyBridgeEvidence({ previousSnapshot, currentSnapshot, distDir, leftOutDir });
    const retention = buildSitemapFamilyRetentionEvidence({ previousSnapshot, currentSnapshot, distDir, leftOutDir });
    const retained = new Set(retention.entries.map(({ url }: { url: string }) => url));
    expect(bridge.retainedByRule.map(({ url }: { url: string }) => url).sort()).toEqual([...retained].sort());
    expect(retention.notRetained).toContainEqual({ family: 'profession-cantons', url: professionUrl(70), reason: 'page file is noindex' });
  });

  it('a page in the receipt but absent from dist is still missing (it was lost, not left out)', () => {
    const { distDir, leftOutDir, previousSnapshot, currentSnapshot } = scenario({ receipt: range(50, 95) });
    fs.rmSync(path.join(distDir, route(professionUrl(70))));
    const result = buildSitemapFamilyBridgeEvidence({ previousSnapshot, currentSnapshot, distDir, leftOutDir });
    expect(result.complete).toBe(false);
    expect(result.missing).toEqual([{ family: 'profession-cantons', url: professionUrl(70), reason: 'bridge file is absent from dist' }]);
  });

  it('with the evidence so built the gate accepts the churn of another tolerant family covered by bridges', () => {
    const { distDir, leftOutDir, previousSnapshot, currentSnapshot } = scenario({ receipt: range(50, 95) });
    const bridge = buildSitemapFamilyBridgeEvidence({ previousSnapshot, currentSnapshot, distDir, leftOutDir });
    const result = evaluateSitemapFamilyCoverage(previousSnapshot, currentSnapshot, { version: 1, decreases: [] }, bridge);
    expect(result.churn.map(({ family }: { family: string }) => family)).toContain('orphan-landings');
    expect(result.regressions.map(({ family }: { family: string }) => family)).not.toContain('orphan-landings');
    // and without the change the same scenario had no usable bridge evidence at all
    const withoutReceipts = buildSitemapFamilyBridgeEvidence({ previousSnapshot, currentSnapshot, distDir });
    const broken = evaluateSitemapFamilyCoverage(previousSnapshot, currentSnapshot, { version: 1, decreases: [] }, withoutReceipts);
    expect(broken.regressions.map(({ family }: { family: string }) => family)).toContain('orphan-landings');
  });
});
