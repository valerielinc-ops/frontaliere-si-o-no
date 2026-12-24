/**
 * The pages that do something (calculators, border crossings, job hubs) in the
 * agent search: read from the live site at deploy, shipped inside the Worker.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  SITE_PAGE_FAMILIES,
  clipExcerpt,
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

const { SITE_ORIGIN, SITE_PAGE_KINDS, createIndexBuilder, hydrateIndex, intentPage, parsePageHead, searchIndex, sectionLabel } = worker;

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
    ['Koch in Zürich: 12 offene Stellen', 'Koch in Zürich'],
    // Only the count goes: what it counts, a year or another figure are the title.
    ['Lavoro: 2 offerte per Cuoco', 'Lavoro: offerte per Cuoco'],
    ['Offerte per Cuoco: 22', 'Offerte per Cuoco'],
    ['Offerte di lavoro a Lugano — 2026', 'Offerte di lavoro a Lugano — 2026'],
    ['Stipendi Ticino — 2 aprile 2026', 'Stipendi Ticino'],
    ['Lavoro a Zurigo: aggiornato il 23.12.2026 alle 09:00', 'Lavoro a Zurigo'],
    ['Scadenze dichiarazione — 2027 e termini', 'Scadenze dichiarazione — 2027 e termini'],
    ['Salario minimo — 20 cantoni a confronto', 'Salario minimo — 20 cantoni a confronto'],
  ])('title %s', (title, expected) => {
    expect(withoutDailyFigures({ title, excerpt: '' }, 'jobs').title).toBe(expected);
  });

  it.each([
    ['4 offerte per Cuoco: datori reali e candidatura diretta. Sfoglia 19 offerte. Aggiornato nel 2026.', 'Offerte per Cuoco: datori reali e candidatura diretta. Aggiornato nel 2026.'],
    ['1’329 offene Stellen im Tessin mit Lohn. Heute aktualisiert.', 'Offene Stellen im Tessin mit Lohn. Heute aktualisiert.'],
    ['7 Apotheker-Stellen im Kanton Graubünden: echte Arbeitgeber. Täglich aktualisiert.', 'Apotheker-Stellen im Kanton Graubünden: echte Arbeitgeber. Täglich aktualisiert.'],
    ['Aggiornato il 23 dicembre 2026. Più di 60 aziende. Turni e contratti.', 'Turni e contratti.'],
    ['Stipendio medio a Lugano: 6.200 CHF lordi nel 2026. Contratto di 3 anni.', 'Stipendio medio a Lugano: 6.200 CHF lordi nel 2026. Contratto di 3 anni.'],
    ['Posti liberi: 4. Turni e contratti.', 'Turni e contratti.'],
    ['Offerte e stipendi: 6.200 CHF al mese.', 'Offerte e stipendi: 6.200 CHF al mese.'],
    // A clock time on a job page is the moment of the build, not a border reading.
    ['Turni e contratti. Ultimo aggiornamento alle 09:00.', 'Turni e contratti.'],
  ])('job description «%s»', (excerpt, expected) => {
    expect(withoutDailyFigures({ title: 'x', excerpt }, 'jobs').excerpt).toBe(expected);
  });

  it('replaces the timestamped reading of a crossing', () => {
    expect(withoutDailyFigures({ title: 'x', excerpt: 'Gaggiolo: Snapshot osservato: 22 dicembre 2026 alle ore 21:46 CET · Dato scaduto.' }, 'border').excerpt)
      .toBe('Tempi di attesa in diretta al valico di confine.');
    expect(withoutDailyFigures({ title: 'x', excerpt: 'Gaggiolo: Observed snapshot: December 22, 2026 at 09:46 PM GMT+1.' }, 'border', 'en').excerpt)
      .toBe('Live wait time at this border crossing.');
  });

  it('cuts a long description where a sentence or a word ends', () => {
    expect(clipExcerpt('Breve.')).toBe('Breve.');
    const sentence = `${'Prima frase che dice tutto '.repeat(4).trim()}.`;
    expect(clipExcerpt(`${sentence} ${'seconda '.repeat(20)}`)).toBe(sentence);
    const words = clipExcerpt('aggiornato ogni anno, '.repeat(12));
    expect(words.length).toBeLessThanOrEqual(160);
    expect(words).toMatch(/(?:aggiornato|ogni|anno)…$/);
  });
});

describe('collecting the pages', () => {
  const xml = (urls: string[]) => `<urlset>${urls.map((u) => `<url>\n<loc>${u}</loc></url>`).join('')}</urlset>`;
  const site = (overrides: Record<string, string | number> = {}) => {
    const pages: Record<string, string | number> = {
      '/sitemap.xml': `<sitemapindex><sitemap><loc>${S}/sitemap-jobs-zurigo-de.xml</loc></sitemap><sitemap><loc>${S}/sitemap-jobs-expired-001.xml</loc></sitemap></sitemapindex>`,
      '/sitemap-jobs-zurigo-de.xml': xml([`${S}/de/jobs-in-zurich/`, `${S}/de/jobs-in-zurich/koch-zurich/`]),
      '/de/jobs-in-zurich/': minified(`${S}/de/jobs-in-zurich/`, 'Jobs in Zürich'),
      '/cerca-lavoro-ticino/': minified(`${S}/cerca-lavoro-ticino/`, 'Lavoro Ticino', { alternates: { it: `${S}/cerca-lavoro-ticino/`, en: `${S}/en/find-jobs-ticino/` } }),
      '/en/find-jobs-ticino/': minified(`${S}/en/find-jobs-ticino/`, 'Jobs in Ticino', { alternates: { it: `${S}/cerca-lavoro-ticino/`, en: `${S}/en/find-jobs-ticino/` } }),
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
    expect(rows.find((r) => r[1][2] === `${S}/de/jobs-in-zurich/`)?.[0]).toBe('jobHub');
    expect(asked).not.toContain('/de/jobs-in-zurich/koch-zurich/');
    expect(asked).not.toContain('/privacy/');
    expect(asked).not.toContain('/sitemap-jobs-expired-001.xml');
  });

  it('reads the Ticino hub, that no canton sitemap opens with, in the languages it names', async () => {
    const { fetchImpl } = site({
      '/sitemap.xml': `<sitemapindex><sitemap><loc>${S}/sitemap-jobs-zurigo-de.xml</loc></sitemap><sitemap><loc>${S}/sitemap-jobs-ticino-de.xml</loc></sitemap></sitemapindex>`,
      '/sitemap-jobs-ticino-de.xml': xml([`${S}/de/jobs-im-tessin/lugano/`, `${S}/de/jobs-im-tessin/koch-lugano/`]),
    });
    const rows = (await collectSitePages({ fetchImpl, log: () => {} })) as Row[];
    expect(rows.find((r) => r[1][0] === `${S}/cerca-lavoro-ticino/`)?.[1]).toEqual([`${S}/cerca-lavoro-ticino/`, `${S}/en/find-jobs-ticino/`, '', '']);
  });

  it('refuses to go on without the Ticino hub', async () => {
    const { fetchImpl } = site({ '/cerca-lavoro-ticino/': 404 });
    await expect(collectSitePages({ fetchImpl, log: () => {} })).rejects.toThrow(/no job hub in sitemap-jobs-ticino/);
  });

  it('refuses a canton without its hub', async () => {
    const { fetchImpl } = site({ '/sitemap-jobs-zurigo-de.xml': xml([`${S}/de/jobs-in-zurich/koch-zurich/`]) });
    await expect(collectSitePages({ fetchImpl, log: () => {} })).rejects.toThrow(/no job hub in sitemap-jobs-zurigo/);
  });

  it('refuses a kind that lost pages, whether they fail or are gone, and lets one page go', async () => {
    const urls = Array.from({ length: 30 }, (_, i) => `/valico-${i}/`);
    const crossings = Object.fromEntries(urls.map((url) => [url, minified(`${S}${url}`, url)]));
    const listed = { '/sitemap-border-wait.xml': xml(urls.map((url) => `${S}${url}`)), ...crossings };
    const gone = (count: number) => Object.fromEntries(urls.slice(0, count).map((url) => [url, 410]));
    const rows = (await collectSitePages({ fetchImpl: site({ ...listed, ...gone(1) }).fetchImpl, log: () => {} })) as Row[];
    expect(rows.filter((r) => r[0] === 'border')).toHaveLength(29);
    await expect(collectSitePages({ fetchImpl: site({ ...listed, ...gone(2) }).fetchImpl, log: () => {} })).rejects.toThrow(/2 of 30 pages/);
    await expect(collectSitePages({ fetchImpl: site({ ...listed, ...gone(6) }).fetchImpl, log: () => {} }))
      .rejects.toThrow(/6 of 30 pages of kind border are missing/);
  });

  it('never takes a page of another site', async () => {
    const { asked, fetchImpl } = site({ '/sitemap-comparisons.xml': xml([`${S}/comparisons/`, 'https://staging.example.net/calcolatore/']) });
    const rows = (await collectSitePages({ fetchImpl, log: () => {} })) as Row[];
    expect(rows.flatMap((r) => r[1]).filter(Boolean).every((url) => url.startsWith(`${S}/`))).toBe(true);
    expect(asked.some((path) => path.includes('calcolatore'))).toBe(false);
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

  it('the canton hub comes before one trade and before a monthly report, which still answers its own question', () => {
    const rows = [
      row('jobMarket', '/mercato-lavoro-ticino/aprile-2026/', 'Mercato lavoro Ticino Aprile 2026 — statistiche'),
      row('jobs', '/cerca-lavoro-ticino/informatica/', 'Lavoro informatico Ticino 2026'),
      row('jobHub', '/cerca-lavoro-ticino/', 'Offerte di lavoro Ticino 2026'),
    ];
    expect(searchIndex(index(rows), 'lavoro ticino').map((r) => r.section)).toEqual(['jobHub', 'jobs', 'jobMarket']);
    expect(searchIndex(index(rows), 'lavoro informatico ticino')[0].section).toBe('jobs');
    expect(searchIndex(index(rows), 'mercato del lavoro ticino')[0].section).toBe('jobMarket');
  });

  it('the article wins when the page only shares a word', () => {
    expect(searchIndex(index([row('tool', '/dogana/', 'Dogana: franchigie')]), 'tempi attesa dogana Chiasso')[0].section).toBe('blog');
  });

  it('offers the other languages of the page', () => {
    const [hit] = searchIndex(index([row('tool', '/calcola/', 'Calcolatore', '/en/calc/')]), 'calcolatore', { lang: 'it' });
    expect(hit.alternates).toEqual({ en: `${S}/en/calc/` });
  });
});

describe('a query that asks to compute the net salary', () => {
  const calculator: Row = [
    'tool',
    [`${S}/calcola-stipendio/`, `${S}/en/calculate-salary/`, `${S}/de/gehalt-berechnen/`, `${S}/fr/calculer-salaire/`],
    ['Calcolo stipendio netto Svizzera 2026', 'Salary Calculator', 'Gehaltsrechner', 'Calculateur de Salaire'],
    ['Imposta alla fonte, AVS e LPP.', 'Free tools and expert guides.', 'Kostenlose Tools und Expertenratgeber.', 'Outils gratuits et guides experts.'],
  ];
  const guide: Row = [
    'tool',
    [`${S}/guida/`, `${S}/en/guide/`, `${S}/de/ratgeber/`, `${S}/fr/guide/`],
    [
      'Stipendio netto frontaliere 2026: guida completa al calcolo',
      'Cross-border worker net salary 2026: complete calculation guide',
      'Nettolohn Grenzgänger 2026: Berechnungsleitfaden zum Berechnen',
      'Salaire net frontalier 2026: guide complet pour calculer',
    ],
    [
      'Calcola lo stipendio netto frontaliere.',
      'Calculate the net salary of a cross-border worker.',
      'Nettolohn als Grenzgänger berechnen.',
      'Calculer le salaire net frontalier.',
    ],
  ];
  const index = () => {
    const builder = createIndexBuilder();
    builder.addSitePages([calculator, guide]);
    return hydrateIndex(builder.finish({ builtAt: 0, minArticles: 1 }));
  };

  it.each([
    ['calcola stipendio netto frontaliere', 'it', '/calcola-stipendio/'],
    ['calculate net salary cross-border worker', 'en', '/en/calculate-salary/'],
    ['Nettolohn Grenzgänger berechnen', 'de', '/de/gehalt-berechnen/'],
    ['calculer salaire net frontalier', 'fr', '/fr/calculer-salaire/'],
  ])('puts the calculator first for «%s»', (query, language, path) => {
    for (const lang of ['', language]) {
      const hits = searchIndex(index(), query, { lang });
      expect(hits[0]).toMatchObject({ url: `${S}${path}`, language });
      expect(hits.filter((hit) => hit.url === `${S}${path}`)).toHaveLength(1);
      expect(hits[0].score).toBeGreaterThan(hits[1].score);
    }
  });

  it.each([
    'stipendio netto frontaliere',
    'calcola stipendio netto 100000 CHF frontaliere',
    'calcola tredicesima stipendio netto',
    'calculate unemployment pay',
  ])('leaves the ranking alone for «%s»', (query) => {
    expect(intentPage(query)).toBeNull();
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
