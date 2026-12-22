import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderBankComparisonEditorial } from '../build-plugins/editorialContent';
import { staticPagesPlugin } from '../build-plugins/staticPagesPlugin';
import { getBankComparisonMetadata } from '../services/bankComparisonData';
import deCore from '../services/locales/de-core';
import enCore from '../services/locales/en-core';
import frCore from '../services/locales/fr-core';
import itCore from '../services/locales/it-core';

const core = { it: itCore, en: enCore, de: deCore, fr: frCore };
const site = 'https://frontaliereticino.ch';
const italianPath = '/compara-servizi/confronta-banche/';
const legacyPath = '/compara-servizi/confronta-conti-bancari/';
const routes = [
  ['it', italianPath, 'Da verificare per il piano', 'Preventivo individuale', '5,90', '1,90'],
  ['en', '/en/service-comparison/compare-banks/', 'Check for the chosen plan', 'Individual quote', '5.90', '1.90'],
  ['de', '/de/service-vergleich/banken-vergleichen/', 'Für das gewählte Produkt prüfen', 'Individuelle Offerte', '5,90', '1,90'],
  ['fr', '/fr/comparaison-services/comparer-banques/', 'À vérifier pour l’offre choisie', 'Devis individuel', '5,90', '1,90'],
] as const;

describe('confronto banche statico', () => {
  it('riconosce il percorso sorgente italiano e il suo alias senza estendere il confronto a percorsi figli', () => {
    expect(renderBankComparisonEditorial(legacyPath, 'it')).toEqual(renderBankComparisonEditorial(italianPath, 'it'));
    expect(renderBankComparisonEditorial(legacyPath.slice(0, -1), 'it')).not.toBeNull();
    expect(renderBankComparisonEditorial(`${italianPath}altro/`, 'it')).toBeNull();
    expect(renderBankComparisonEditorial('/compara-servizi/cambio-franco-euro/', 'it')).toBeNull();
  });

  it.each(routes)('distingue voci, valute e condizioni non attestate in %s', (locale, _path, unknown, quote, intesa, genius) => {
    const blocks = renderBankComparisonEditorial(italianPath, locale)!;
    const table = blocks[2];
    expect(blocks[1]).toMatch(/CHF 30.+CHF 35/);
    expect(table).toMatch(/overflow-x-auto[^>]+tabindex="0" aria-labelledby="bank-comparison-caption"/);
    expect(table).toContain('<caption id="bank-comparison-caption"');
    expect(table.match(/scope="col"/g)).toHaveLength(8);
    expect(table.match(/scope="row"/g)).toHaveLength(5);
    const rows = [...table.matchAll(/<tr class="border-t">([\s\S]*?)<\/tr>/g)]
      .map(([, row]) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(([, value]) => value));
    const [smart, smartPlus, ubs, silver, uniCredit] = rows;
    expect(smart[0]).toMatch(/^CHF 5\b/);
    expect(smartPlus[0]).toMatch(/^CHF 10\b/);
    expect(smart[1]).toMatch(/^CHF 25\b/);
    expect(smartPlus[1]).toBe(smart[1]);
    expect(smart[3]).toMatch(/^CHF 5\b/);
    expect(smartPlus[3]).not.toMatch(/CHF\s*5/);
    expect(ubs[0]).toBe(unknown);
    expect(ubs[1]).toMatch(/^CHF 30\b/);
    expect(blocks[3]).toMatch(/CHF 500/);
    expect(silver[0]).toContain(`EUR ${intesa}`);
    expect(uniCredit[0]).toContain(`EUR ${genius}`);
    expect(blocks[4]).toContain('EUR 750');
    expect(rows.map(row => row[5])).toEqual(Array(5).fill(quote));
    expect(rows.every(row => row[6].includes('<a ') && row[6].includes('<time datetime='))).toBe(true);
    expect(table).not.toContain('Credit Suisse');
    expect(blocks.at(-1)).toMatch(/Credit[ -]Suisse.+2026-03-18/);
  });

  it('emette l’HTML e le canonical per tutte le varianti del sitemap', async () => {
    const source = readFileSync('public/sitemap-pages.xml', 'utf8');
    const urls = source.match(/<url>[\s\S]*?<\/url>/g) ?? [];
    const bankEntry = urls.find(block => block.includes(`<loc>${site}${italianPath}</loc>`));
    expect(bankEntry).toBeDefined();
    const root = mkdtempSync(path.join(tmpdir(), 'bank-comparison-contract-'));
    try {
      mkdirSync(path.join(root, 'public'));
      mkdirSync(path.join(root, 'services/seo'), { recursive: true });
      writeFileSync(path.join(root, 'public/sitemap-pages.xml'), `<urlset>${bankEntry}<url><loc>${site}${legacyPath}</loc></url></urlset>`);
      copyFileSync('services/seo/seo-pages.ts', path.join(root, 'services/seo/seo-pages.ts'));
      const closeBundle = staticPagesPlugin(root).closeBundle as () => Promise<void>;
      await closeBundle();

      for (const [locale, route, unknown] of routes) {
        const html = readFileSync(path.join(root, 'dist', route, 'index.html'), 'utf8');
        const table = html.indexOf('<caption id="bank-comparison-caption"');
        const meta = getBankComparisonMetadata(locale);
        expect(core[locale]['seo.banks.description']).toBe(meta.description);
        expect(html, locale).toContain(`<meta name="description" content="${meta.description}">`);
        expect(html, locale).toContain(`<meta property="og:description" content="${meta.description}">`);
        expect(html, locale).toContain(`<link rel="canonical" href="${site}${route}">`);
        expect(html.match(/<table\b/g), locale).toHaveLength(1);
        expect(table, locale).toBeGreaterThan(html.indexOf('CHF 35'));
        expect(html.indexOf('CHF 35'), locale).toBeGreaterThan(html.indexOf('<h1'));
        expect(html, locale).toContain(unknown);
        expect(html, locale).not.toMatch(/1,5 % spread|0,3-0,5 %/);
      }

      const alias = readFileSync(path.join(root, 'dist', legacyPath, 'index.html'), 'utf8');
      expect(alias).toContain('<caption id="bank-comparison-caption"');
      expect(alias.match(/<table\b/g)).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
