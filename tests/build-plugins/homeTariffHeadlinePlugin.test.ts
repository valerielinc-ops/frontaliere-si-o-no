import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  homepageLocaleFromUrlReferences,
  rewriteHomepageTariffYearHtml,
} from '../../build-plugins/homeTariffHeadlinePlugin';
import {
  HOMEPAGE_SEO_META,
  HOMEPAGE_SEO_TITLES,
  HOMEPAGE_STATIC_H1_TEXT,
} from '../../build-plugins/staticPagesPlugin';
import { headlineYear } from '../../services/seo/tariffYearTitle';
import { tables2027Notice } from '../../services/fisco/tables2027Notice';

const html = `<!doctype html>
<html lang="it"><head>
<title>Frontalieri Svizzera 2026: calcolo netto</title>
<meta name="description" content="Calcola il netto 2026">
<meta name="keywords" content="calcolo imposta alla fonte 2026, nuovo accordo frontalieri 2026">
<meta name="citation_title" content="Frontaliere Ticino 2026">
<meta name="citation_keywords" content="Swiss-Italian taxation 2026">
<meta property="og:title" content="Frontalieri Svizzera 2026">
<meta property="og:description" content="Stipendio netto 2026">
<meta property="og:image:alt" content="Confronto Vecchio e Nuovo Accordo 2026">
<meta name="twitter:title" content="Frontalieri Svizzera 2026">
<meta name="twitter:description" content="Stipendio netto 2026">
<link rel="canonical" href="https://frontaliereticino.ch/canonical-kept/">
<link rel="alternate" hreflang="it" href="https://frontaliereticino.ch/">
<link rel="alternate" hreflang="en" href="https://frontaliereticino.ch/en/">
<meta property="og:url" content="https://frontaliereticino.ch/og-url-kept/">
<meta name="twitter:url" content="https://frontaliereticino.ch/twitter-url-kept/">
</head><body>
<div id="root"><main id="main-content"><h1 id="homepage-static-h1">Calcolatore Stipendio Frontaliere Svizzera 2026</h1></main></div>
<h2>Frontaliere Ticino 2026 — Simulatore Fiscale e Guida Completa</h2>
<p>Nuovo Accordo Frontalieri 2026.</p>
<p>Tariffe fiscali 2026 e scuola 2026/27.</p>
<script type="application/ld+json" id="hp-webpage-ld">{"@context":"https://schema.org","@type":"WebPage","name":"Frontalieri Svizzera 2026","description":"Tassazione secondo il nuovo accordo 2026.","datePublished":"2024-01-01","url":"https://frontaliereticino.ch/original/","isBasedOn":{"@type":"Dataset","name":"Tabelle 2026","url":"https://example.test/dataset"}}</script>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","knowsAbout":["Nuovo accordo fiscale frontalieri 2026"],"foundingDate":"2024","url":"https://frontaliereticino.ch/#organization"}</script>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","description":"Secondo il nuovo accordo 2026.","url":"https://frontaliereticino.ch/"}</script>
</body></html>`;

describe('home tariff headline post-translation', () => {
  it.each(['it', 'en', 'de', 'fr'] as const)('keeps static home copy and the browser headline aligned in %s', (locale) => {
    const before = rewriteHomepageTariffYearHtml(html, locale, 2026);
    const after = rewriteHomepageTariffYearHtml(html, locale, 2027);
    const twice = rewriteHomepageTariffYearHtml(before, locale, 2026);

    expect(before).toContain(`<title>${HOMEPAGE_SEO_TITLES[locale]}</title>`);
    expect(before).toContain(HOMEPAGE_STATIC_H1_TEXT[locale]);
    expect(before).toContain('href="https://frontaliereticino.ch/canonical-kept/"');
    expect(before).toContain('<link rel="alternate" hreflang="it" href="https://frontaliereticino.ch/">');
    expect(before).toContain('<link rel="alternate" hreflang="en" href="https://frontaliereticino.ch/en/">');
    expect(before).toContain('content="https://frontaliereticino.ch/og-url-kept/"');
    expect(before).toContain('content="https://frontaliereticino.ch/twitter-url-kept/"');
    expect(before).toContain(`Swiss-Italian taxation ${headlineYear()}`);
    expect(before).toContain(tables2027Notice(locale, 2026).transition!);
    expect(before).not.toContain('Nuovo Accordo Frontalieri 2026');
    expect(before).not.toContain('Nuovo accordo fiscale frontalieri 2026');
    expect(before).not.toContain('nuovo accordo 2026');
    expect(before).toContain('Tariffe fiscali 2026 e scuola 2026/27.');
    expect(before).toContain('"datePublished":"2024-01-01"');
    expect(before).toContain('"url":"https://frontaliereticino.ch/original/"');
    expect(before).toContain('"name":"Tabelle 2026"');
    expect(before).toContain('"url":"https://example.test/dataset"');
    expect(before).toContain('"foundingDate":"2024"');
    expect(before).toContain('"url":"https://frontaliereticino.ch/#organization"');
    expect(before).toContain('"knowsAbout":["Nuovo accordo fiscale frontalieri"]');
    expect(before.indexOf('homepage-static-h1')).toBeLessThan(before.indexOf('data-tables-2027-notice'));
    expect(twice).toBe(before);

    expect(after).toContain(HOMEPAGE_SEO_META[locale].description.slice(0, 24));
    expect(after).toContain(HOMEPAGE_STATIC_H1_TEXT[locale]);
    expect(after).not.toContain(tables2027Notice(locale, 2026).transition!);
  });
});

it.each(['it', 'en', 'de', 'fr'] as const)('identifies %s from matching canonical and hreflang references', (locale) => {
  const href = `https://frontaliereticino.ch/${locale === 'it' ? '' : `${locale}/`}`;
  const identity = `<link rel="canonical" href="${href}"><link rel="alternate" hreflang="${locale}" href="${href}">`;

  expect(homepageLocaleFromUrlReferences(identity)).toBe(locale);
  expect(homepageLocaleFromUrlReferences(identity.replace(`href="${href}"`, 'href="https://frontaliereticino.ch/wrong/"'))).toBeUndefined();
});

it('runs before artifact fingerprinting and the final registry report', () => {
  const configPath = path.resolve(__dirname, '../../vite.config.ts');
  const config = fs.readFileSync(configPath, 'utf8');
  const finalOutputs = config.indexOf('const finalOutputPlugins: Plugin[]');
  const home = config.indexOf('homeTariffHeadlinePlugin(__dirname)', finalOutputs);
  const spread = config.indexOf('...allPlugins.map(', finalOutputs);
  const metaPixel = config.indexOf('metaPixelBaseCodePlugin(__dirname)', spread);
  const registry = config.indexOf('writeRegistryReportPlugin({ rootDir: __dirname })', metaPixel);

  expect(finalOutputs).toBeGreaterThanOrEqual(0);
  expect(home).toBeGreaterThan(finalOutputs);
  expect(spread).toBeGreaterThan(home);
  expect(metaPixel).toBeGreaterThan(spread);
  expect(registry).toBeGreaterThan(metaPixel);
});
