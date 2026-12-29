import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import pages from '../../services/seo/seo-pages';
import { staticPagesPlugin } from '../../build-plugins/staticPagesPlugin';
import {
  buildTitleWithBrand,
  META_DESCRIPTION_MAX_CHARS,
  TITLE_MAX_CHARS,
} from '../../build-plugins/shared/titleSuffix';
import {
  GUIDE_LOCALE_SEO_SOURCE_PATHS,
  resolveGuideLocaleSeoByPath,
} from '../../build-plugins/shared/guideLocaleSeo';
import { SCAN_TEST_TIMEOUT_MS } from '../helpers/distHtmlScan';

const SEO_SOURCE = readFileSync(
  path.resolve(__dirname, '../../services/seo/seo-pages.ts'),
  'utf-8',
);

function entrySource(key: string, nextKey: string): string {
  const start = SEO_SOURCE.indexOf(` ${key}: {`);
  const end = SEO_SOURCE.indexOf(`\n ${nextKey}: {`, start);
  expect(start, `missing SEO entry ${key}`).toBeGreaterThanOrEqual(0);
  expect(end, `missing boundary after SEO entry ${key}`).toBeGreaterThan(start);
  return SEO_SOURCE.slice(start, end);
}

describe('cantiere 2 — SEO metadata quick wins', () => {
  it('keeps jobboard metadata concise and free of fixed inventory claims', () => {
    const entry = entrySource('jobboard', 'glossario');
    const metadata = entry.slice(0, entry.indexOf('structuredData:'));
    expect(entry).toContain("title: 'Offerte di lavoro in Ticino | Aggiornate ogni giorno'");
    expect(entry).toContain("description: 'Cerca offerte di lavoro in Ticino per frontalieri: filtra per città, settore e contratto, confronta le posizioni e candidati direttamente alle aziende.'");
    expect(entry).toContain("ogTitle: 'Offerte di lavoro in Ticino | Aggiornate ogni giorno'");
    expect(entry).toContain("ogDescription: 'Offerte di lavoro in Ticino per frontalieri: filtra per città, settore e contratto e candidati direttamente alle aziende.'");
    expect(metadata).not.toContain('1500+');
    expect(metadata).not.toContain('100+ aziende');
    expect(metadata).toContain("canonicalPath: '/cerca-lavoro-ticino/'");
  });

  it('puts the primary guide query first in the guide title', () => {
    const entry = entrySource('guide', 'jobboard');
    expect(entry).toContain("title: 'Guida frontaliere Svizzera 2027: permesso G, tasse e dogana'");
    expect(entry).toContain("ogTitle: 'Guida frontaliere Svizzera 2027 — permesso G, tasse e dogana'");
  });

  it('keeps every curated guide sibling inside the shared SERP budgets', () => {
    const guideEntries = Object.values(pages).filter((entry) =>
      entry.canonicalPath?.startsWith('/guida-frontaliere/'),
    );

    expect(guideEntries.length).toBeGreaterThan(0);
    for (const entry of guideEntries) {
      expect(entry.title.length, `${entry.canonicalPath}: title`).toBeLessThanOrEqual(TITLE_MAX_CHARS);
      expect(entry.description.length, `${entry.canonicalPath}: description`).toBeLessThanOrEqual(
        META_DESCRIPTION_MAX_CHARS,
      );
    }
  });

  it('keeps every localized guide sibling intent-specific in static metadata', () => {
    expect(GUIDE_LOCALE_SEO_SOURCE_PATHS).toHaveLength(11);

    for (const locale of ['en', 'de', 'fr']) {
      for (const sourcePath of GUIDE_LOCALE_SEO_SOURCE_PATHS) {
        const metadata = resolveGuideLocaleSeoByPath(sourcePath, locale);
        expect(metadata, `${locale} ${sourcePath}: missing localized metadata`).toBeTruthy();
        expect(metadata!.title.length, `${locale} ${sourcePath}: title`).toBeLessThanOrEqual(TITLE_MAX_CHARS);
        expect(buildTitleWithBrand(metadata!.title).length, `${locale} ${sourcePath}: branded title`)
          .toBeLessThanOrEqual(TITLE_MAX_CHARS);
        expect(metadata!.description.length, `${locale} ${sourcePath}: description`)
          .toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
        expect(metadata!.description.length, `${locale} ${sourcePath}: thin description`)
          .toBeGreaterThan(50);
      }
    }

    expect(resolveGuideLocaleSeoByPath('/guida-frontaliere/disoccupazione-transfrontaliera/', 'en'))
      .toMatchObject({ title: 'Unemployment: Switzerland and Italy' });
    expect(resolveGuideLocaleSeoByPath('/guida-frontaliere/trasferire-auto-svizzera/', 'en'))
      .toMatchObject({ title: 'Transfer Your Car to Switzerland' });
  });

  it('emits localized health-contribution metadata and canonical URLs on three guide routes', { timeout: SCAN_TEST_TIMEOUT_MS }, async () => {
    const base = 'https://frontaliereticino.ch';
    const sourcePath = '/guida-frontaliere/tassa-salute-frontalieri/';
    const sitemap = readFileSync(path.resolve(__dirname, '../../public/sitemap-pages.xml'), 'utf-8');
    const urlBlock = sitemap.match(/<url>[\s\S]*?<\/url>/g)
      ?.find(block => block.includes(`<loc>${base}${sourcePath}</loc>`));
    expect(urlBlock).toBeDefined();

    const root = mkdtempSync(path.join(tmpdir(), 'health-guide-head-'));
    try {
      mkdirSync(path.join(root, 'public'));
      mkdirSync(path.join(root, 'services/seo'), { recursive: true });
      writeFileSync(path.join(root, 'public/sitemap-pages.xml'), `<urlset>${urlBlock}</urlset>`);
      copyFileSync(path.resolve(__dirname, '../../services/seo/seo-pages.ts'), path.join(root, 'services/seo/seo-pages.ts'));
      const closeBundle = staticPagesPlugin(root).closeBundle as () => Promise<void>;
      await closeBundle();

      const descriptions = {
        en: /Italy’s.+from 2027 a fixed €30 to €150 a month/,
        de: /Italienische.+ab 2027 fest 30 bis 150 Euro im Monat/,
        fr: /italienne.+dès 2027 un montant fixe de 30 à 150 euros par mois/,
      };
      for (const locale of ['en', 'de', 'fr'] as const) {
        const canonical = urlBlock!.match(new RegExp(`hreflang="${locale}" href="([^"]+)"`))?.[1];
        expect(canonical).toBeDefined();
        const html = readFileSync(path.join(root, 'dist', new URL(canonical!).pathname, 'index.html'), 'utf-8');
        const head = html.match(/<head>[\s\S]*?<\/head>/)?.[0] ?? '';
        const copy = resolveGuideLocaleSeoByPath(sourcePath, locale)!;
        const title = buildTitleWithBrand(copy.title);
        expect(head).toContain(`<title>${title}</title>`);
        expect(head).toContain(`<meta property="og:title" content="${title}">`);
        expect(head).toContain(`<meta name="description" content="${copy.description}">`);
        expect(head).toContain(`<meta property="og:description" content="${copy.description}">`);
        expect(head).toContain(`<link rel="canonical" href="${canonical}">`);
        expect(copy.description).toMatch(descriptions[locale]);
        // The static shell emits JSON-LD immediately inside the body.
        const schema = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
          .map(([, json]) => JSON.parse(json))
          .find(node => node['@type'] === 'Article');
        expect(schema, `${locale} Article JSON-LD`).toMatchObject({
          description: copy.description,
          inLanguage: locale,
          mainEntityOfPage: canonical,
        });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps calculator metadata grammatical and within the description budget', () => {
    const entry = entrySource('calcolatore', 'guide');
    const description = entry.match(/\n description: '([^']+)'/)?.[1] ?? '';
    const ogDescription = entry.match(/\n ogDescription: '([^']+)'/)?.[1] ?? '';
    expect(description).toBe('Calcola lo stipendio netto da frontaliere: imposta alla fonte, AVS e LPP. La franchigia italiana di 10.000 € dipende dai requisiti di legge.');
    expect(ogDescription).toBe('Simula il reddito netto con imposta alla fonte, contributi e imposte italiane. La franchigia di 10.000 € dipende dai requisiti di legge.');
    expect(description.length).toBeLessThanOrEqual(160);
    expect(ogDescription.length).toBeLessThanOrEqual(160);
    expect(entry).not.toContain('un frontaliere netta');
    expect(entry).toContain("canonicalPath: '/calcola-stipendio/'");
  });

  it('describes the border map without an unverified crossing count', () => {
    const entry = entrySource("'border-map'", 'jobboard');
    expect(entry).toContain("title: 'Mappa Confine Svizzera-Italia 2027: Valichi e Webcam'");
    expect(entry).toContain("description: 'Mappa interattiva confine Svizzera-Italia: valichi del Ticino, ultima attesa rilevata, webcam e comuni italiani entro 20 km.'");
    expect(entry).toContain("ogTitle: 'Mappa Confine Svizzera-Italia 2027: Valichi e Webcam'");
    expect(entry).toContain("ogDescription: 'Mappa interattiva del confine Svizzera-Italia: valichi, ultima attesa rilevata, webcam e comuni di frontiera.'");
    expect(entry).not.toMatch(/title: '[^']*9 Valichi/);
    expect(entry).not.toMatch(/description: '[^']*9 valichi/);
    expect(entry).toContain("canonicalPath: '/guida-frontaliere/mappa-confine/'");
  });
});
