/**
 * The pages that do something (calculators, border crossings, job hubs) in the
 * agent search: read from the live site at deploy, shipped inside the Worker.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  SITE_PAGE_FAMILIES,
  collectSitePages,
  groupPages,
  headAlternates,
  renderModule,
  withoutDailyFigures,
} from '../scripts/agent-search-site-pages.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import * as worker from '../infra/cloudflare-agent-search/agent-search.js';
import { SITE_PAGES } from '../infra/cloudflare-agent-search/site-pages.js';

const { SITE_ORIGIN, SITE_PAGE_KINDS, createIndexBuilder, hydrateIndex, parsePageHead, searchIndex, sectionLabel } = worker;

const S: string = SITE_ORIGIN;
type Row = [string, string[], string[], string[]];
const row = (kind: string, it: string, title: string, en = ''): Row => [
  kind, [`${S}${it}`, en && `${S}${en}`, '', ''], [title, en && `${title} EN`, '', ''], ['', '', '', ''],
];

/** The minified markup of the job pages: no quotes around single-word attributes. */
const minified = (url: string, title: string, { robots = 'index,follow', alternates = {} as Record<string, string> } = {}) => `<html><head><title>${title} | Frontaliere Ticino</title>
<meta name=description content="Descrizione di ${title}."><meta name=robots content="${robots}"><link rel=canonical href="${url}">
${Object.entries(alternates).map(([lang, href]) => `<link rel=alternate hreflang=${lang} href="${href}">`).join('')}</head><body></body></html>`;

describe('reading a minified <head>', () => {
  const url = `${S}/cerca-lavoro-zurigo/`;

  it('reads title and description, and obeys an unquoted robots and canonical', () => {
    expect(parsePageHead(minified(url, 'Lavoro a Zurigo'), url)).toEqual({ title: 'Lavoro a Zurigo', excerpt: 'Descrizione di Lavoro a Zurigo.' });
    expect(parsePageHead(minified(url, 'Lavoro a Zurigo', { robots: 'noindex,follow' }), url)).toBeNull();
    expect(parsePageHead(minified(url, 'Lavoro a Zurigo'), `${S}/altra/`)).toBeNull();
  });

  it('finds the language versions, and the page itself when it names none', () => {
    expect(headAlternates(minified(url, 'x', { alternates: { it: url, de: `${S}/de/jobs-in-zurich/`, 'x-default': url } }), url))
      .toEqual({ it: url, de: `${S}/de/jobs-in-zurich/` });
    expect(headAlternates('', `${S}/fr/travail-locarno/`)).toEqual({ fr: `${S}/fr/travail-locarno/` });
  });
});

describe('figures of the day', () => {
  it.each([
    ['Offerte di lavoro in Zurigo 2026 — 7426 posti oggi', 'Offerte di lavoro in Zurigo 2026'],
    ['Industriearbeiter im Tessin: 26 Stellen', 'Industriearbeiter im Tessin'],
    ['Lavoro Infermiere Lugano — offerte e stipendio', 'Lavoro Infermiere Lugano — offerte e stipendio'],
    ['Emploi canton de Soleure 2026 — 1’939 postes aujourd’hui', 'Emploi canton de Soleure 2026'],
  ])('title %s', (title, expected) => {
    expect(withoutDailyFigures({ title, excerpt: '' }).title).toBe(expected);
  });

  it('drops the leading count, the sentences built on a figure and replaces a timestamped reading', () => {
    expect(withoutDailyFigures({ title: 'x', excerpt: '4 offerte per Cuoco: datori reali e candidatura diretta. Sfoglia 19 offerte. Aggiornato nel 2026.' }).excerpt)
      .toBe('Offerte per Cuoco: datori reali e candidatura diretta. Aggiornato nel 2026.');
    expect(withoutDailyFigures({ title: 'x', excerpt: 'Gaggiolo: Snapshot osservato: 22 dicembre 2026 alle ore 21:46 CET · Dato scaduto.' }).excerpt)
      .toBe('Tempi di attesa in diretta al valico di confine.');
    expect(withoutDailyFigures({ title: 'x', excerpt: 'Gaggiolo: Observed snapshot: December 22, 2026 at 09:46 PM GMT+1.' }, 'en').excerpt)
      .toBe('Live wait time at this border crossing.');
  });
});

describe('collecting the pages', () => {
  const xml = (urls: string[]) => `<urlset>${urls.map((u) => `<url>\n<loc>${u}</loc></url>`).join('')}</urlset>`;
  const site = (overrides: Record<string, string | number> = {}) => {
    const pages: Record<string, string | number> = {
      '/sitemap.xml': `<sitemapindex><sitemap><loc>${S}/sitemap-jobs-zurigo-de.xml</loc></sitemap><sitemap><loc>${S}/sitemap-jobs-expired-001.xml</loc></sitemap></sitemapindex>`,
      '/sitemap-jobs-zurigo-de.xml': xml([`${S}/de/jobs-in-zurich/`, `${S}/de/jobs-in-zurich/koch-zurich/`]),
      '/de/jobs-in-zurich/': minified(`${S}/de/jobs-in-zurich/`, 'Jobs in Zürich'),
      ...overrides,
    };
    for (const { sitemaps } of SITE_PAGE_FAMILIES) {
      for (const name of sitemaps) {
        const url = `/${name}/`;
        const alternates = { it: `${S}${url}`, en: `${S}/en${url}` };
        pages[`/sitemap-${name}.xml`] ??= xml([`${S}${url}`, ...(name === 'pages' ? [`${S}/privacy/`] : [])]);
        pages[url] ??= minified(`${S}${url}`, name, { alternates });
        pages[`/en${url}`] ??= minified(`${S}/en${url}`, `${name} EN`, { alternates });
      }
    }
    const asked: string[] = [];
    const fetchImpl = async (url: string) => {
      const path = url.slice(S.length);
      asked.push(path);
      const body = pages[path];
      return typeof body === 'string' ? new Response(body) : new Response('', { status: body ?? 404 });
    };
    return { asked, fetchImpl };
  };

  it('takes every family, one row per page with its languages, and only the hub of a canton', async () => {
    const { asked, fetchImpl } = site();
    const rows = (await collectSitePages({ fetchImpl, log: () => {} })) as Row[];
    expect(new Set(rows.map((r) => r[0]))).toEqual(new Set(Object.keys(SITE_PAGE_KINDS)));
    expect(rows.find((r) => r[2][0] === 'sector')).toEqual(
      ['jobs', [`${S}/sector/`, `${S}/en/sector/`, '', ''], ['sector', 'sector EN', '', ''], ['Descrizione di sector.', 'Descrizione di sector EN.', '', '']],
    );
    expect(rows.some((r) => r[1][2] === `${S}/de/jobs-in-zurich/`)).toBe(true);
    expect(asked).not.toContain('/de/jobs-in-zurich/koch-zurich/');
    expect(asked).not.toContain('/privacy/');
    expect(asked).not.toContain('/sitemap-jobs-expired-001.xml');
  });

  it('leaves out a page that is gone or noindex, and refuses a family left empty', async () => {
    const { fetchImpl } = site({
      '/border-wait/': 404,
      '/faq-hub/': minified(`${S}/faq-hub/`, 'faq', { robots: 'noindex' }),
    });
    await expect(collectSitePages({ fetchImpl, log: () => {} })).rejects.toThrow(/no page of kind border, faq/);
  });

  it('gives the same row whatever order the pages answer in', () => {
    const alternates = { it: `${S}/a/`, en: `${S}/en/a/` };
    const answer = (url: string) => ({ url, kind: 'jobs', texts: { title: url, excerpt: '' }, alternates });
    const [it, en] = [answer(alternates.it), answer(alternates.en)];
    expect(groupPages([it, en])).toEqual(groupPages([en, it]));
    expect(groupPages([it, en])).toHaveLength(1);
  });
});

describe('searching them', () => {
  const index = (rows: Row[]) => {
    const builder = createIndexBuilder();
    builder.addPage('blog', 'guida', { it: `${S}/articoli-frontaliere/attesa/` }, { it: { title: 'Tempi di attesa alla dogana di Chiasso', excerpt: 'Che cosa sapere.' } });
    builder.addSitePages(rows);
    return hydrateIndex(builder.finish({ builtAt: 0, minArticles: 1 }));
  };

  it('puts the live page before the article about it, and says what it is', () => {
    const [first, second] = searchIndex(index([row('border', '/traffico-dogane/chiasso/oggi/', 'Tempi di attesa alla dogana di Chiasso')]), 'tempi attesa dogana Chiasso');
    expect(first).toMatchObject({ section: 'border', url: `${S}/traffico-dogane/chiasso/oggi/` });
    expect(second.section).toBe('blog');
    expect(sectionLabel('border')).toBe('live border wait times');
  });

  it('the article wins when the page only shares a word', () => {
    expect(searchIndex(index([row('tool', '/dogana/', 'Dogana: franchigie')]), 'tempi attesa dogana Chiasso')[0].section).toBe('blog');
  });

  it('offers the other languages of the page', () => {
    const [hit] = searchIndex(index([row('tool', '/calcola/', 'Calcolatore', '/en/calc/')]), 'calcolatore', { lang: 'it' });
    expect(hit.alternates).toEqual({ en: `${S}/en/calc/` });
  });
});

describe('shipping them', () => {
  it('writes a module that reads back unchanged', async () => {
    const rows = [row('tool', '/calcola/', 'Stipendio «netto» ${1} \'2026\'')];
    const module = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(renderModule(rows))}`);
    expect(module.SITE_PAGES).toEqual(rows);
  });

  it('commits an empty list: the real one is made at deploy, before the index check', () => {
    expect(SITE_PAGES).toEqual([]);
    const workflow = readFileSync('.github/workflows/deploy-agent-search-worker.yml', 'utf8');
    const collect = workflow.indexOf('run: node scripts/agent-search-site-pages.mjs');
    expect(collect).toBeGreaterThan(0);
    expect(collect).toBeLessThan(workflow.indexOf('run: node scripts/agent-search-build-check.mjs'));
  });

  it('is part of the build by default', () => {
    expect(readFileSync('infra/cloudflare-agent-search/agent-search.js', 'utf8')).toMatch(/function fetchSourcesAndBuild\([^\n]*sitePages = SITE_PAGES/);
  });
});
