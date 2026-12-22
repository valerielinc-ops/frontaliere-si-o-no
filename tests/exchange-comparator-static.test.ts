import fs from 'node:fs';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { staticPagesPlugin } from '../build-plugins/staticPagesPlugin';
import { buildTitleWithBrand, clampMetaDescription } from '../build-plugins/shared/titleSuffix';
import deCore from '../services/locales/de-core';
import enCore from '../services/locales/en-core';
import frCore from '../services/locales/fr-core';
import itCore from '../services/locales/it-core';
import { EXCHANGE_COMPARATOR_PATH } from '../services/seo/exchangeMetadata.mjs';
import { parseSeoEntries } from '../scripts/lib/llms-txt-generator.mjs';
import SEO_PAGES_METADATA from '../services/seo/seo-pages';

const site = 'https://frontaliereticino.ch';
const routes = [
  ['it', EXCHANGE_COMPARATOR_PATH, itCore],
  ['en', '/en/service-comparison/chf-eur-exchange-rate/', enCore],
  ['de', '/de/service-vergleich/chf-eur-wechselkurs/', deCore],
  ['fr', '/fr/comparaison-services/taux-change-chf-eur/', frCore],
] as const;

it('publishes the SPA exchange metadata and the reference table on all four static routes', async () => {
  const sitemap = readFileSync('public/sitemap-pages.xml', 'utf8');
  const source = sitemap.match(/<url>[\s\S]*?<\/url>/g)?.find(block => block.includes(`<loc>${site}${EXCHANGE_COMPARATOR_PATH}</loc>`));
  expect(source).toBeDefined();
  const destination = mkdtempSync(path.join(tmpdir(), 'exchange-comparator-static-'));
  try {
    mkdirSync(path.join(destination, 'public'));
    mkdirSync(path.join(destination, 'services/seo'), { recursive: true });
    writeFileSync(path.join(destination, 'public/sitemap-pages.xml'), `<urlset>${source}</urlset>`);
    copyFileSync('services/seo/seo-pages.ts', path.join(destination, 'services/seo/seo-pages.ts'));
    const closeBundle = staticPagesPlugin(destination).closeBundle as () => Promise<void>;
    await closeBundle();

    for (const [locale, route, core] of routes) {
      const html = readFileSync(path.join(destination, 'dist', route, 'index.html'), 'utf8');
      const title = locale === 'it' ? core['seo.exchange.title'] : buildTitleWithBrand(core['seo.exchange.title']);
      const description = clampMetaDescription(core['seo.exchange.description'], undefined, locale);
      expect(html, locale).toContain(`<title>${title}</title>`);
      expect(html, locale).toContain(`<meta name="description" content="${description}">`);
      expect(html, locale).toContain(`<meta property="og:title" content="${title}">`);
      expect(html, locale).toContain(`<meta property="og:description" content="${description}">`);
      expect(html, locale).toContain(`<link rel="canonical" href="${site}${route}">`);
      expect(html, locale).toContain(`hreflang="${locale}" href="${site}${route}"`);
      expect(html.match(/<table\b/g), locale).toHaveLength(1);
      expect(html, locale).toContain('FAQPage');
    }
  } finally {
    rmSync(destination, { recursive: true, force: true });
  }
});

it('publishes the exchange copy in llms.txt without changing the adjacent mobile entry', () => {
  const entries = parseSeoEntries(process.cwd(), fs);
  expect(entries.get(EXCHANGE_COMPARATOR_PATH.slice(0, -1))).toEqual({
    title: itCore['seo.exchange.title'],
    desc: itCore['seo.exchange.description'].slice(0, 160),
  });
  const mobile = SEO_PAGES_METADATA.mobile;
  expect(entries.get(mobile.canonicalPath!.slice(0, -1))).toEqual({
    title: mobile.title.replace(/\s*\|\s*Frontaliere Ticino$/, ''),
    desc: mobile.description.slice(0, 160),
  });
});
