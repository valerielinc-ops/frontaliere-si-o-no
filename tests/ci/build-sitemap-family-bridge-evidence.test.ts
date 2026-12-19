// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildSitemapFamilyBridgeEvidence,
  buildSitemapFamilyRetentionEvidence,
  createTarDistReader,
  hasNoindexFollow,
  urlLocale,
} from '../../scripts/ci/build-sitemap-family-bridge-evidence.mjs';
import {
  SITEMAP_DEMAND_NOINDEX_DECISION_REASON,
  SITEMAP_DEMAND_NOINDEX_RECEIPT_FAMILIES,
  SITEMAP_FAMILY_DEMAND_NOINDEX_REASON,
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

  describe('indexed tar reader', () => {
    const longDir = `${'long-directory-name-'.repeat(4)}end`; // > 100 characters once joined
    const members = [
      { name: 'index.html', contents: '<html>root</html>' },
      { name: 'it/ricerca/x/index.html', contents: '<meta name=robots content=noindex,follow>' },
      { name: 'de/suche/y/index.html', contents: '<html>café è €</html>' },
      { name: `${longDir}/nested/${'n'.repeat(40)}/index.html`, contents: '<html>long</html>' },
      { name: 'empty/index.html', contents: '' },
      { name: 'padded/exactly-512.html', contents: 'x'.repeat(512) },
    ];

    function tarWith(root: string, extra: string[] = []): string {
      const source = path.join(root, 'source');
      fs.mkdirSync(source, { recursive: true });
      for (const member of members) writeFile(source, member.name, member.contents);
      const tarFile = path.join(root, 'dist.tar');
      execFileSync('tar', ['-cf', tarFile, ...extra, '.'], { cwd: source });
      return tarFile;
    }

    function tarExtract(tarFile: string, name: string): string {
      return execFileSync('tar', ['-xOf', tarFile, name], { maxBuffer: 64 * 1024 * 1024 }).toString('utf8');
    }

    // bsdtar spells GNU `gnutar`, GNU tar spells it `gnu`: the first spelling the local tar accepts is used.
    it.each([
      ['default format', [[]]],
      ['ustar', [['--format', 'ustar']]],
      ['pax', [['--format', 'pax'], ['--format', 'posix']]],
      ['gnu', [['--format', 'gnutar'], ['--format', 'gnu']]],
    ])('returns the same bytes as tar -xOf for every file (%s)', (_label, candidates) => {
      const root = tempRoot();
      let tarFile: string | undefined;
      for (const extra of candidates as string[][]) {
        try {
          tarFile = tarWith(root, extra);
          break;
        } catch {
          // this tar does not know that spelling of the format
        }
      }
      if (tarFile === undefined) return;
      const reader = createTarDistReader(tarFile);
      for (const member of members) {
        expect(reader.exists(member.name)).toBe(true);
        expect(reader.read(member.name)).toBe(tarExtract(tarFile, `./${member.name}`));
        expect(reader.read(member.name)).toBe(member.contents);
      }
      expect(reader.exists('it/ricerca/')).toBe(true);
      expect(reader.read('empty/index.html')).toBe('');
    });

    it('gives an absent member the same outcome as before', () => {
      const root = tempRoot();
      const reader = createTarDistReader(tarWith(root));
      expect(reader.exists('it/ricerca/missing/index.html')).toBe(false);
      expect(() => reader.read('it/ricerca/missing/index.html'))
        .toThrow('tar member is absent: it/ricerca/missing/index.html');
    });

    it('falls back to tar -xOf with one warning for a compressed tar', () => {
      const root = tempRoot();
      const tarFile = tarWith(root);
      const gzFile = path.join(root, 'dist.tar.gz');
      execFileSync('tar', ['-czf', gzFile, '.'], { cwd: path.join(root, 'source') });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const reader = createTarDistReader(gzFile);
        expect(reader.read('it/ricerca/x/index.html')).toBe(members[1].contents);
        expect(reader.exists('empty/index.html')).toBe(true);
        expect(reader.read('empty/index.html')).toBe('');
        expect(() => reader.read('absent.html')).toThrow('tar member is absent: absent.html');
        expect(warn).toHaveBeenCalledTimes(1);
      } finally {
        warn.mockRestore();
      }
      expect(tarFile).not.toBe(gzFile);
    });

    it('falls back for an archive whose headers it cannot recognise', () => {
      const root = tempRoot();
      const junk = path.join(root, 'junk.tar');
      fs.writeFileSync(junk, Buffer.alloc(2048, 0x41));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const reader = createTarDistReader(junk);
        expect(() => reader.exists('a')).toThrow();
        expect(warn).toHaveBeenCalledTimes(1);
      } finally {
        warn.mockRestore();
      }
    });

    it('reads 2,000 members of a multi-MB archive in under a second', () => {
      const root = tempRoot();
      const source = path.join(root, 'source');
      const names: string[] = [];
      const body = 'y'.repeat(3000);
      for (let i = 0; i < 2000; i += 1) {
        const name = `en/events/c${i % 50}/page-${i}/index.html`;
        names.push(name);
        writeFile(source, name, `${body}${i}`);
      }
      const tarFile = path.join(root, 'perf.tar');
      execFileSync('tar', ['-cf', tarFile, '.'], { cwd: source });
      expect(fs.statSync(tarFile).size).toBeGreaterThan(5 * 1024 * 1024);

      const reader = createTarDistReader(tarFile);
      const started = process.hrtime.bigint();
      for (const name of names) expect(reader.read(name).length).toBeGreaterThan(3000);
      const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
      expect(elapsedMs).toBeLessThan(1000);
      expect(reader.read(names[1234])).toBe(`${body}1234`);
    });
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
    // without the receipts the profession-cantons pages the rule left out are `missing`, so that family
    // regresses; orphan-landings, whose bridges are all in dist, no longer shares its fate (the receipt is
    // read per family: one family's missing page does not void the others)
    const withoutReceipts = buildSitemapFamilyBridgeEvidence({ previousSnapshot, currentSnapshot, distDir });
    const broken = evaluateSitemapFamilyCoverage(previousSnapshot, currentSnapshot, { version: 1, decreases: [] }, withoutReceipts);
    expect(broken.regressions.map(({ family }: { family: string }) => family)).toEqual(['profession-cantons']);
    expect(broken.churn.map(({ family }: { family: string }) => family)).toContain('orphan-landings');
  });
});

describe('retention builder: event details the P1 demand gate set noindex,follow', () => {
  const FAMILY = SITEMAP_DEMAND_NOINDEX_RECEIPT_FAMILIES.events;
  const ORIGIN = 'https://frontaliereticino.ch';
  // Invented event, four languages.
  const urls = [
    `${ORIGIN}/eventi/zurigo/borgo-finto/serata-inventata-2027-03-20/`,
    `${ORIGIN}/en/events/zurich/borgo-finto/serata-inventata-2027-03-20/`,
    `${ORIGIN}/de/veranstaltungen/zurich/borgo-finto/serata-inventata-2027-03-20/`,
    `${ORIGIN}/fr/evenements/zurich/borgo-finto/serata-inventata-2027-03-20/`,
  ];
  const keep = `${ORIGIN}/eventi/ticino/citta-finta/festa-inventata-2027-01-01/`;
  const page = (url: string, robots = 'noindex,follow', canonical = url) =>
    `<html><head><meta name="robots" content="${robots}"><link rel="canonical" href="${canonical}"></head><body>x</body></html>`;
  const route = (url: string) => new URL(url).pathname.replace(/^\/+|\/+$/gu, '');

  function build(opts: { receipt: boolean; decision?: Record<string, string | number>; pages: Record<string, string>; family?: string }) {
    const root = tempRoot();
    for (const [url, html] of Object.entries(opts.pages)) writeFile(root, `${route(url)}/index.html`, html);
    for (const locale of ['it', 'en', 'de', 'fr']) {
      const listed = opts.receipt ? urls.filter((u) => urlLocale(u) === locale) : [];
      writeFile(root, `assets/${sitemapLeftOutReceiptName(FAMILY, locale)}`, JSON.stringify({
        schemaVersion: 1, kind: SITEMAP_LEFT_OUT_RECEIPT_KIND, complete: true, family: FAMILY, locale, urls: listed,
        decisions: Object.fromEntries(listed.map((u) => [u, opts.decision ?? { reason: SITEMAP_DEMAND_NOINDEX_DECISION_REASON, impressions: 0, windowDays: 90 }])),
      }));
    }
    const family = opts.family ?? 'sitemap-eventi.xml';
    return buildSitemapFamilyRetentionEvidence({
      previousSnapshot: { version: 3, perSitemap: { [family]: [keep, ...urls] } },
      currentSnapshot: { version: 3, perSitemap: { [family]: [keep] } },
      distDir: root,
      leftOutDir: path.join(root, 'assets'),
    });
  }
  const conforming = () => Object.fromEntries(urls.map((u) => [u, page(u)]));

  it('accepts a receipt-listed detail whose real page is noindex,follow with a self canonical, and hashes the file', () => {
    const evidence = build({ receipt: true, pages: conforming() });
    expect(evidence.complete).toBe(true);
    expect(evidence.notRetained).toEqual([]);
    expect(evidence.entries).toHaveLength(4);
    for (const entry of evidence.entries) {
      expect(entry).toMatchObject({ family: 'events', robots: 'noindex,follow', canonicalSelf: true, reason: SITEMAP_FAMILY_DEMAND_NOINDEX_REASON });
      expect(entry.hash).toBe(crypto.createHash('sha256').update(page(entry.url)).digest('hex'));
    }
  });

  it('refuses every URL when the receipt does not list it', () => {
    const evidence = build({ receipt: false, pages: conforming() });
    expect(evidence.entries).toEqual([]);
    expect(evidence.notRetained).toHaveLength(4);
  });

  it('refuses a listed URL whose page is index, canonical elsewhere or absent', () => {
    const [it, en, de] = urls;
    const evidence = build({
      receipt: true,
      pages: { [it]: page(it, 'index,follow'), [en]: page(en, 'noindex,follow', `${ORIGIN}/en/events/altro/`), [de]: page(de) },
    });
    expect(evidence.entries.map((e: { url: string }) => e.url)).toEqual([de]);
    expect(evidence.notRetained.map((n: { reason: string }) => n.reason).sort()).toEqual([
      'demand-gated page is not noindex,follow',
      'page canonical is not the page itself',
      'page file is absent from dist',
    ]);
  });

  it('refuses a listed URL whose decision is missing, from another reason, or read impressions', () => {
    expect(build({ receipt: true, decision: { reason: 'low-yield-sitemap-left-out', impressions: 0 }, pages: conforming() }).entries).toEqual([]);
    expect(build({ receipt: true, decision: { reason: SITEMAP_DEMAND_NOINDEX_DECISION_REASON, impressions: 2 }, pages: conforming() }).entries).toEqual([]);
    expect(build({ receipt: true, decision: {}, pages: conforming() }).entries).toEqual([]);
  });

  it('does not cover a removed URL of a family that is not events (the receipt family is events only)', () => {
    const root = tempRoot();
    const other = [`${ORIGIN}/lavoro/a/`, `${ORIGIN}/lavoro/b/`];
    for (const url of other) writeFile(root, `${route(url)}/index.html`, page(url));
    const evidence = buildSitemapFamilyRetentionEvidence({
      previousSnapshot: { version: 3, perSitemap: { 'sitemap-profession-cantons.xml': [`${ORIGIN}/lavoro/keep/`, ...other] } },
      currentSnapshot: { version: 3, perSitemap: { 'sitemap-profession-cantons.xml': [`${ORIGIN}/lavoro/keep/`] } },
      distDir: root,
      leftOutDir: path.join(root, 'assets'),
    });
    expect(evidence.entries).toEqual([]);
  });
});
