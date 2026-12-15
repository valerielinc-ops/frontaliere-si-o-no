// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { cfHot404BridgePlugin } from '../../build-plugins/cfHot404BridgePlugin';
import { legacyAliasPlugin } from '../../build-plugins/legacyAliasPlugin';
import { legacyRedirectsPlugin } from '../../build-plugins/legacyRedirectsPlugin';

const ORIGIN = 'https://frontaliereticino.ch';

it('preserves article files and emits only flat bridges with a usable canonical article', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-article-flat-'));
  const dist = path.join(root, 'dist');
  const present = '/articoli-svizzera/article-with-flat';
  const missing = '/articoli-frontaliere/article-without-flat';
  const curatedAlias = '/articoli-frontaliere/old-article-slug.html';
  const curatedFallback = '/articoli-frontaliere/only-section-match.html';
  const hotOnly = '/en/cross-border-articles/hot-only';
  const localized = '/fr/articles-suisse/Article-accentué';
  const unknown = '/articoli-frontaliere/article-without-owner';
  const commented = '/articoli-svizzera/commented-article';
  const indexSlug = '/articoli-svizzera/index';
  const mismatched = '/articoli-svizzera/mismatched-canonical';
  const ambiguous = '/articoli-svizzera/duplicate-canonical';
  const aliases = [present, missing, localized, unknown, mismatched, ambiguous, commented].map((route) => `${route}.html`);
  aliases.push(`/articoli-svizzera//article-with-flat.html//`, `${indexSlug}.html`, `${missing}.html.html`, `${present}.html/`);
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const article = (route: string, extraHead = '') =>
    `<!doctype html><html><head><link rel="canonical" href="${ORIGIN}${route}/">${extraHead}</head><body><article class="ft-blog-article"><h1>Article content</h1></article></body></html>`;
  const warn = vi.spyOn(console, 'warn');

  try {
    write(path.join(root, 'data/jobs.json'), '[]');
    write(path.join(root, 'data/seo-404-compat-paths.json'), JSON.stringify({ paths: aliases }));
    write(path.join(root, 'data/cf-hot-404s.json'), JSON.stringify({
      paths: [...aliases, `${hotOnly}.html`].map((alias) => ({ path: alias, hits: 10 })),
    }));
    write(path.join(root, 'data/legacy-aliases.json'), JSON.stringify({ aliases: [
      { orphanPath: curatedAlias, canonicalPath: `${missing}/`, kind: 'matched', locale: 'it', cohort: 'blogITMissing' },
      { orphanPath: curatedFallback, canonicalPath: '/articoli-frontaliere/', kind: 'unmatched', locale: 'it', cohort: 'blogITMissing' },
    ] }));
    for (const route of [present, missing, localized, hotOnly, indexSlug]) {
      write(path.join(dist, route, 'index.html'), article(route));
    }
    write(path.join(dist, `${present}.html`), article(present));
    write(path.join(dist, 'articoli-frontaliere/index.html'), '<html>Generic section listing</html>');
    write(path.join(dist, unknown, 'index.html'), `<link rel="canonical" href="${ORIGIN}${unknown}/">`);
    write(path.join(dist, mismatched, 'index.html'), article(present));
    write(path.join(dist, ambiguous, 'index.html'), article(ambiguous, `<LINK REL=CANONICAL HREF="${ORIGIN}${present}/">`));

    write(path.join(dist, commented, 'index.html'), article(commented).replace('<article', '<!--<article').replace('</article>', '</article>-->'));

    for (const plugin of [
      legacyRedirectsPlugin(root),
      cfHot404BridgePlugin(root, { legacyClusterPaths: [] }),
      legacyAliasPlugin(root),
    ]) {
      const hook = plugin.closeBundle as unknown as { handler: () => Promise<void> };
      await hook.handler();
    }

    expect(fs.readFileSync(path.join(dist, `${present}.html`), 'utf8')).toBe(article(present));
    for (const route of [present, missing, localized, hotOnly]) {
      expect(fs.readFileSync(path.join(dist, route, 'index.html'), 'utf8')).toBe(article(route));
    }
    for (const route of [missing, localized, hotOnly]) {
      const bridge = fs.readFileSync(path.join(dist, `${route}.html`), 'utf8');
      expect(bridge).toContain('content="noindex,follow"');
      expect(bridge).toContain(`href="${route}/"`);
      expect(bridge).toContain(`content="0; url=${ORIGIN}${route}/"`);
    }
    for (const route of [unknown, mismatched, ambiguous, commented]) {
      expect(fs.existsSync(path.join(dist, `${route}.html`))).toBe(false);
    }
    expect(fs.readFileSync(path.join(dist, `${localized}.html`), 'utf8')).toContain('<html lang="fr">');
    expect(fs.existsSync(path.join(dist, `${indexSlug}.html`))).toBe(false);
    expect(fs.existsSync(path.join(dist, curatedFallback))).toBe(false);
    expect(fs.readFileSync(path.join(dist, curatedAlias), 'utf8')).toContain(`href="${missing}/"`);
    for (const alias of [...aliases, `${hotOnly}.html`, curatedAlias, curatedFallback]) {
      expect(fs.existsSync(path.join(dist, alias, 'index.html'))).toBe(false);
      expect(fs.existsSync(path.join(dist, `${alias}.html`))).toBe(false);
    }
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/EEXIST|unwritable path/);
  } finally {
    warn.mockRestore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
