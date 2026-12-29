import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';
import { injectCalculatorSeoContent, staticPagesPlugin } from '../build-plugins/staticPagesPlugin';
import { getSeoSection, parsePath } from '../services/router';
import { updateMetaTags } from '../services/seoService';
import { releaseStaticMainFromRoot } from '../services/staticPageFrame';

const site = 'https://frontaliereticino.ch';
const work = '/guida-frontaliere/guida-completa-lavoro-frontaliere-svizzera-2026/';
const tax = '/guida-tassazione-frontalieri-2026/';
const glossary = '/glossario-frontaliere/';
const paths = [work, tax];

it.each(['2026-12-31T22:59:59Z', '2027-01-01T00:00:00Z'])('keeps guide schema current on static output and hydration at %s', async (date) => {
  const root = mkdtempSync(join(tmpdir(), 'italian-guide-schema-'));
  vi.setSystemTime(new Date(date));
  try {
    mkdirSync(join(root, 'public'));
    mkdirSync(join(root, 'dist'));
    mkdirSync(join(root, 'services/seo'), { recursive: true });
    const urls = [...paths, glossary].map(path => `<url><loc>${site}${path}</loc></url>`).join('');
    writeFileSync(join(root, 'public/sitemap-pages.xml'), `<urlset>${urls}</urlset>`);
    for (const file of ['services/seo/seo-pages.ts', 'services/jobDataNormalization.ts']) {
      copyFileSync(file, join(root, file));
    }
    await (staticPagesPlugin(root).closeBundle as () => Promise<void>)();

    for (const path of paths) {
      const url = site + path;
      const html = readFileSync(join(root, 'dist', path, 'index.html'), 'utf8');
      const window = new JSDOM(html, { url }).window;
      const document: Document = window.document;
      const schema = () => Array.from(document.querySelectorAll('script[type="application/ld+json"]'),
        script => JSON.parse(script.textContent ?? ''));
      const nodes = schema();
      const articles = nodes.filter(node => node['@type'] === 'Article');
      expect(articles).toHaveLength(1);
      expect(articles[0].headline).toContain('2027');
      expect(articles[0].headline).not.toContain('2026');
      expect(articles[0].datePublished).toMatch(/^2026-/);
      expect(articles[0].url).toBe(url);
      expect(document.title).toContain('2027');
      expect(document.querySelector('h1')?.textContent).toContain('2027');
      expect(document.querySelector('meta[property="og:title"]')?.getAttribute('content')).toContain('2027');
      expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(url);
      const trails = nodes.filter(node => node['@type'] === 'BreadcrumbList');
      expect(trails).toHaveLength(1);
      if (path === tax) {
        expect(trails[0].itemListElement).toEqual([
          { '@type': 'ListItem', name: 'Home', position: 1, item: site + '/' },
          { '@type': 'ListItem', name: 'Guida Tassazione Frontalieri 2027', position: 2, item: url },
        ]);
      }
      vi.stubGlobal('window', window);
      vi.stubGlobal('document', document);
      const { route } = parsePath(path);
      expect(route.staticOverlay).toBe(true);
      const appRoot = document.getElementById('root');
      if (appRoot) releaseStaticMainFromRoot(appRoot);
      expect(document.querySelector('main.seo-static-content')).not.toBeNull();
      await updateMetaTags(getSeoSection(route));
      expect(schema()).toEqual(nodes);
      expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(url);
      vi.unstubAllGlobals();
      window.close();
    }

    const glossaryHtml = readFileSync(join(root, 'dist', glossary, 'index.html'), 'utf8');
    expect(glossaryHtml).toContain(`href="${work}">guida completa sul lavoro frontaliero</a>`);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  ['it', tax, work],
  ['en', '/en/cross-border-taxation-guide-2026/', '/en/cross-border-guide/complete-guide-cross-border-work-switzerland-2026/'],
  ['de', '/de/grenzgaenger-besteuerung-leitfaden-2026/', '/de/grenzgaenger-ratgeber/komplettanleitung-grenzgaenger-arbeit-schweiz-2026/'],
  ['fr', '/fr/guide-imposition-frontaliers-2026/', '/fr/guide-frontalier/guide-complet-travail-frontalier-suisse-2026/'],
] as const)('renders evergreen rail labels with the existing %s hrefs', (locale, ...hrefs) => {
  const html = injectCalculatorSeoContent('<html><body></body></html>', locale);
  const document: Document = new JSDOM(html).window.document;
  for (const href of hrefs) {
    const link = document.querySelector('#hp-related-guides a[href="' + href + '"]');
    expect(link?.textContent?.trim()).toBeTruthy();
    expect(link?.textContent).not.toMatch(/20\d{2}/);
  }
});
