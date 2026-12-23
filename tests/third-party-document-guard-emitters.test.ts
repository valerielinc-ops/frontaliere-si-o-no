/**
 * The sensitive-document guard must be inline in the <head> of every emitted
 * page, before React can clean the URL: AdSense, Meta Pixel and PostHog read
 * `__FT_SENSITIVE_DOCUMENT__` to stay off signed links. It travels inside a
 * shared head snippet, so whoever edits that snippet can drop it silently.
 *
 * Snippet constants are found by VALUE (does it carry the inline guard?), not
 * by name, so a rename cannot make this file pass without the guard.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import * as constants from '../build-plugins/constants';
import { contract } from '../build-plugins/articlesSiteShellBootstrap';
import { buildRedirectPage } from '../build-plugins/affiliateRedirectPlugin';
import { buildSimplePage } from '../build-plugins/htmlTemplate';
import { buildSeoPageHtml } from '../build-plugins/shared/seoPageShell';
import { staticScriptsPlugin } from '../build-plugins/staticScriptsPlugin';
import { PARTNERS } from '../services/affiliateService';

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

const INLINE_GUARD = `<script>${constants.THIRD_PARTY_DOCUMENT_INITIAL_GUARD}</script>`;
const CARRIERS = Object.entries(constants)
  .filter(([, value]) => typeof value === 'string' && value.includes(INLINE_GUARD) && !value.includes('<head'))
  .map(([name]) => name);
const interpolations = (source: string, name: string) => source.split(`\${${name}}`).length - 1;

const expectGuardBeforeReact = (html: string) => {
  const guard = html.indexOf(INLINE_GUARD);
  expect(guard).toBeGreaterThan(-1);
  expect(guard).toBeLessThan(html.indexOf('</head>'));
  const reactEntry = html.indexOf('type="module"');
  if (reactEntry > -1) expect(guard).toBeLessThan(reactEntry);
};

describe('inline third-party document guard', () => {
  it('marks a signed URL or referrer before anything else runs', () => {
    expect(constants.THIRD_PARTY_DOCUMENT_INITIAL_GUARD).toContain('window.__FT_SENSITIVE_DOCUMENT__=');
    expect(constants.THIRD_PARTY_DOCUMENT_INITIAL_GUARD).toContain('/[?#@]/.test(');
  });

  it.each([
    ['build-plugins/constants.ts', 3], // bridge pages (2) + ANALYTICS_SNIPPET
    ['build-plugins/htmlTemplate.ts', 3],
    ['build-plugins/jobsSeoPagesPlugin.ts', 1],
    ['build-plugins/jobSectorPagesPlugin.ts', 1],
    ['build-plugins/jobRecencyPagesPlugin.ts', 1],
    ['build-plugins/affiliateRedirectPlugin.ts', 1],
    ['build-plugins/seoHubsPlugin.ts', 2],
    ['build-plugins/staticPagesPlugin.ts', 3],
    ['build-plugins/pdfWhitepapersPlugin.ts', 1],
  ])('%s interpolates it in each of its %i heads', (file, heads) => {
    const source = read(file);
    expect(CARRIERS.reduce((total, name) => total + interpolations(source, name), 0)).toBe(heads);
  });

  it.each([
    ['packages/articles/engine/ogPagesPlugin.ts', 2],
    ['packages/articles/engine/articleHubPagesPlugin.ts', 1],
    ['packages/articles/engine/cantonSectionPages.ts', 1],
  ])('%s interpolates the contract field in each of its %i heads', (file, heads) => {
    const source = read(file);
    const alias = /partnerizeTagSnippet:\s*(\w+)\s*=/.exec(source)?.[1];
    expect(alias).toBeDefined();
    expect(interpolations(source, alias!)).toBe(heads);
  });

  it('reaches the article engine through the site shell contract', () => {
    expect(contract.partnerizeTagSnippet).toContain(INLINE_GUARD);
  });

  it.each([
    ['SEO page shell', () => buildSeoPageHtml({
      locale: 'it',
      title: 'Offerte di lavoro in Ticino',
      description: 'Hub cantonale delle offerte di lavoro.',
      canonicalUrl: 'https://frontaliereticino.ch/lavoro-ticino/',
      bodyHtml: '<main><h1>Offerte di lavoro</h1></main>',
    })],
    ['bundle-less simple page', () => buildSimplePage({
      locale: 'it',
      title: 'Pagina',
      description: 'Descrizione.',
      canonicalUrl: 'https://frontaliereticino.ch/pagina/',
      bodyHtml: '<main><h1>Pagina</h1></main>',
    } as Parameters<typeof buildSimplePage>[0])],
    ['simple page with the SPA bundle', () => buildSimplePage({
      locale: 'it',
      title: 'Pagina',
      description: 'Descrizione.',
      canonicalUrl: 'https://frontaliereticino.ch/pagina/',
      bodyHtml: '<main><h1>Pagina</h1></main>',
      entryJs: 'index-entry.js',
      entryCss: 'index.css',
    } as Parameters<typeof buildSimplePage>[0])],
    ['affiliate redirect page', () => buildRedirectPage(PARTNERS.find((partner) => partner.id === 'wise')!)],
  ])('is rendered in the head of the %s', (_name, render) => {
    expectGuardBeforeReact(render());
  });

  it('is in the built root page before React and before every external script', () => {
    const hook = staticScriptsPlugin('.').transformIndexHtml as { handler: (html: string) => string };
    const html = hook.handler(read('index.html'));
    expectGuardBeforeReact(html);
    expect(html.indexOf(INLINE_GUARD)).toBeLessThan(html.search(/<script\b[^>]*\bsrc=/));
  });
});
