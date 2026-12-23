import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  __renderOrphanLandingPage,
  buildClusterOpeningsParagraph,
  resolveLandingBoard,
} from '../../build-plugins/orphanQueryLandingPlugin';
import type {
  OrphanCountableJob,
  OrphanLandingLocale,
  OrphanQueryCluster,
} from '../../build-plugins/orphanQueryData';
import { assertNoSearchMetrics, findSearchMetrics } from '../../build-plugins/shared/searchMetricsGuard';
import { buildSeoPageHtml } from '../../build-plugins/shared/seoPageShell';

const ROOT = resolve(__dirname, '../..');
const LOCALES: readonly OrphanLandingLocale[] = ['it', 'en', 'de', 'fr'];
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

/** Values that cannot appear in a page for any other reason. */
const SENTINEL = { totalImpressions: 987654, totalClicks: 543219, impressions: 876543, clicks: 345678 };

function cluster(locale: OrphanLandingLocale, over: Partial<OrphanQueryCluster> = {}): OrphanQueryCluster {
  return {
    clusterId: `${locale}-infermiere-lugano`,
    locale,
    canonicalQuery: 'infermiere lugano',
    canonicalSlug: 'infermiere-lugano',
    roleTokens: ['inferm'],
    regionTokens: ['lugano'],
    totalImpressions: SENTINEL.totalImpressions,
    totalClicks: SENTINEL.totalClicks,
    queries: [
      { query: 'infermiere lugano', clicks: SENTINEL.clicks, impressions: SENTINEL.impressions },
      { query: 'infermiere a lugano', clicks: SENTINEL.clicks, impressions: SENTINEL.impressions },
    ],
    ...over,
  };
}

function jobs(count: number): OrphanCountableJob[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `job-${i}`,
    title: `Infermiere reparto ${i}`,
    company: ['Clinica Alfa', 'Clinica Alfa', 'Casa Beta', 'Studio Gamma', 'Istituto Delta'][i % 5],
    canton: 'TI',
    location: i % 3 === 0 ? 'Mendrisio' : 'Lugano',
    slug: `infermiere-reparto-${i}`,
    postingDateSource: 'reported',
    datePosted: daysAgo(i + 1),
    description: 'parola '.repeat(60),
  }));
}

function localeStrings(locale: OrphanLandingLocale): Record<string, string> {
  const src = readFileSync(join(ROOT, 'services/locales', `${locale}-orphan-landings.ts`), 'utf8');
  return Object.fromEntries(
    [...src.matchAll(/'([^']+)':\s*'((?:[^'\\]|\\.)*)'/g)].map((m) => [m[1], m[2].replace(/\\'/g, "'")]),
  );
}

function render(locale: OrphanLandingLocale, count: number, over: Partial<OrphanQueryCluster> = {}): string {
  return __renderOrphanLandingPage({
    cluster: cluster(locale, over),
    matchingJobs: jobs(count),
    strings: localeStrings(locale),
    knownSlugsByLocale: new Map(),
  }).html;
}

describe('search landings — nothing about our own search statistics', () => {
  for (const locale of LOCALES) {
    it.each([0, 1, 2, 7, 15])(`${locale}: %i openings, no metric in any spelling`, (count) => {
      const html = render(locale, count);
      const digits = html.replace(/(\d)[.,'’\s\u00a0\u202f](?=\d{3})/g, '$1');
      for (const value of Object.values(SENTINEL)) expect(digits).not.toContain(String(value));
      const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, ' ');
      expect(text).not.toMatch(/Search Console|impression|\bcluster\b|\bquery\b|\bqueries\b|snapshot/i);
    });
  }

  it('says how many openings there are, who published them, where and when', () => {
    const paragraph = buildClusterOpeningsParagraph(cluster('it'), 'it', jobs(7));
    expect(paragraph).toContain('ci sono 7 annunci attivi');
    expect(paragraph).toContain('4 datori di lavoro');
    expect(paragraph).toContain('Clinica Alfa (4)');
    expect(paragraph).toContain('Lugano e Mendrisio');
    expect(paragraph).toMatch(/Offerta più recente pubblicata (?:il |l')\d/);
  });

  it('does not call the first 15 rows the whole inventory', () => {
    expect(render('it', 15)).toContain('Le 15 offerte attive più recenti');
    expect(buildClusterOpeningsParagraph(cluster('en'), 'en', jobs(15))).toContain('the 15 most recent active openings');
  });
});

describe('search landings — the call to action opens the board it names', () => {
  const board = (locale: OrphanLandingLocale, regionTokens: string[], roleTokens: string[] = ['inferm']) =>
    resolveLandingBoard({ locale, regionTokens, roleTokens });

  it('Ticino, by canton or by town', () => {
    for (const tokens of [['ticino'], ['lugano'], ['ticino', 'svizzera'], ['mendrisio', 'ticino']]) {
      expect(board('it', tokens)).toEqual({ href: '/cerca-lavoro-ticino/', label: 'Vedi tutte le offerte di lavoro in Ticino' });
    }
  });

  it('Switzerland when the search names no canton', () => {
    for (const tokens of [[], ['svizzera'], ['ch']]) {
      expect(board('it', tokens)).toEqual({ href: '/cerca-lavoro-svizzera/', label: 'Vedi tutte le offerte di lavoro in Svizzera' });
    }
  });

  it('another canton gets its own board and its own name', () => {
    const zurich = board('de', ['zurigo']);
    expect(zurich.href).toMatch(/^\/de\/.*z(?:ue|u)rich\/$/);
    expect(zurich.label).toContain('Zürich');
  });

  it.each(LOCALES)('%s: the rendered link and label agree', (locale) => {
    const expected = board(locale, ['lugano']);
    expect(render(locale, 4)).toMatch(new RegExp(`href="?${expected.href}"?[^>]*>${expected.label}<`));
  });
});

describe('search landings — cross-border facts', () => {
  it.each(LOCALES)('%s: the 20 km rule is a tax rule, not a permit condition', (locale) => {
    const answer = localeStrings(locale)['orphanLanding.faqA2'];
    expect(answer).toMatch(/20 km/);
    expect(answer).toMatch(/non è una condizione|is not a condition|keine Voraussetzung|n'est pas une condition/);
    expect(JSON.stringify(localeStrings(locale))).not.toMatch(/CCNL|Accordo frontalieri 2026|2026 Cross-Border|abkommen 2026|frontaliers 2026/);
  });
});

describe('gate — no public page prints search statistics', () => {
  it.each([
    "Secondo i dati Google Search Console, il cluster ha generato 16 impression e 0 clic nell'ultimo snapshot.",
    'the cluster delivered 1,240 impressions and 12 clicks in the latest snapshot',
    "generierte dieses Cluster im letzten Snapshot 1’240 Impressions und 12 Klicks",
    'le cluster a enregistré 1 240 impressions et 12 clics',
    '16 IMPRESSIONI E 0 CLIC',
    '0 clic e 16 impression',
  ])('rejects: %s', (sentence) => {
    expect(findSearchMetrics(`<p>${sentence}</p>`)).not.toBeNull();
    expect(() => assertNoSearchMetrics(`<p>${sentence}</p>`, 'https://example.test/')).toThrow(/search statistics/);
  });

  it.each(LOCALES)('%s: accepts our own count of openings, towns and employers', (locale) => {
    expect(findSearchMetrics(`<p>${buildClusterOpeningsParagraph(cluster(locale), locale, jobs(12))}</p>`)).toBeNull();
    expect(findSearchMetrics('<p>12 annunci attivi a Lugano da 5 datori</p>')).toBeNull();
  });

  it('accepts a vacancy that names the tools of the trade', () => {
    expect(findSearchMetrics('<p>Esperienza con Google Search Console, analisi di impression e clic, 3 anni di SEO.</p>')).toBeNull();
  });

  const METRIC = 'Il cluster ha generato 16 impression e 0 clic.';
  const shell = (over: Partial<Parameters<typeof buildSeoPageHtml>[0]>) => buildSeoPageHtml({
    locale: 'it',
    title: 'Prova',
    description: 'Prova',
    canonicalUrl: 'https://frontaliereticino.ch/ricerca/prova/',
    bodyHtml: '<p>Prova</p>',
    jsonLdScripts: [],
    ...over,
  } as Parameters<typeof buildSeoPageHtml>[0]);

  it.each([
    ['title', { title: METRIC }],
    ['description', { description: METRIC }],
    ['body', { bodyHtml: `<p>${METRIC}</p>` }],
    ['JSON-LD', { jsonLdScripts: [JSON.stringify({ '@context': 'https://schema.org', '@type': 'WebPage', name: 'Prova', description: METRIC })] }],
    ['extra head', { extraHeadHtml: `<meta name="twitter:description" content="${METRIC}">` }],
  ])('runs on the %s of every page built with the shared shell', (_part, over) => {
    expect(() => shell({})).not.toThrow();
    expect(() => shell(over)).toThrow(/search statistics/);
  });

  it('never lets an employer\'s own ad text stop the build', () => {
    expect(() => shell({
      bodyHtml: '<p>Gestirai campagne da 200000 impression e 5000 clic.</p>',
      containsEmployerText: true,
    })).not.toThrow();
  });

  it('no build plugin interpolates impressions or clicks into markup', () => {
    const files = readdirSync(join(ROOT, 'build-plugins'), { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.(?:ts|mjs)$/.test(file));
    expect(files.length).toBeGreaterThan(100);
    const offenders: string[] = [];
    for (const file of files) {
      const lines = readFileSync(join(ROOT, 'build-plugins', file), 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (/\$\{[^}]*\b(?:total)?(?:impressions|clicks)\b/i.test(line) && /<\/?[a-z]|impression[s]? |clic/i.test(line.replace(/\$\{[^}]*\}/g, ''))) {
          offenders.push(`${file}:${i + 1}`);
        }
      });
    }
    // lowYieldSitemapPolicy prints a build log line, not a page.
    expect(offenders.filter((entry) => !entry.startsWith('shared/lowYieldSitemapPolicy.ts'))).toEqual([]);
  });
});
