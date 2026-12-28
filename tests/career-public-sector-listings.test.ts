import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  aggregateCareerLandings,
  _resetCareerJobsAggregateCache,
} from '../build-plugins/careerJobsAggregate';
import { buildCompetitionSummary, renderCareerPageForTest } from '../build-plugins/careerLandingsPlugin';
import { CAREER_LOCALES } from '../build-plugins/careerLandingsData';
import { buildOrphanLandingPath, isTicinoCompetitionsQuery, type OrphanQueryCluster } from '../build-plugins/orphanQueryData';
import { orphanQueryLandingPlugin } from '../build-plugins/orphanQueryLandingPlugin';

const DAY_MS = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const written = (days: number) => {
  const date = new Date(Date.now() + days * DAY_MS);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
};

function job(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    slug: `bando-${id}`,
    title: `Bando ${id}`,
    company: 'Amministrazione Cantonale Ticino',
    companyKey: 'amministrazione-cantonale-ti',
    canton: 'TI',
    addressLocality: 'Bellinzona',
    url: `https://www.concorsi.ti.ch/offerte.html?yid=${id}`,
    crawledAt: at(-1),
    description: `## Scadenza\n\n${written(20)}\n\nUlteriori informazioni.`,
    validThrough: at(29),
    validThroughSource: 'last-observed-window',
    ...over,
  };
}

const roots: string[] = [];
function snapshotFor(jobs: unknown[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'public-listings-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'data', 'seo'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'jobs.json'), JSON.stringify(jobs));
  // A leftover hand-made snapshot must not reach the page any more.
  fs.writeFileSync(path.join(root, 'data', 'seo', 'concorsi-ti.json'), JSON.stringify({
    fetchedAt: at(-200),
    concorsi: [{ title: 'Riga del file fermo', deadline: at(30).slice(0, 10), url: 'https://www.concorsi.ti.ch/' }],
  }));
  _resetCareerJobsAggregateCache();
  return aggregateCareerLandings(root)['concorsi-pubblici-lugano'];
}

function render(locale: (typeof CAREER_LOCALES)[number], snapshot: ReturnType<typeof snapshotFor>) {
  return renderCareerPageForTest({
    locale,
    id: 'concorsi-pubblici-lugano',
    dateStamp: at(0).slice(0, 10),
    snapshot,
    agencyCount: 0,
    concorsiCount: snapshot.liveCount,
  });
}

const tableRows = (html: string) => (html.match(/<tbody>[\s\S]*?<\/tbody>/g) ?? []).join('').match(/<tr>/g)?.length ?? 0;

afterEach(() => {
  _resetCareerJobsAggregateCache();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('public-body listings on the competitions landing', () => {
  const jobs = () => [
    job('1'),
    job('2'),
    job('3'),
    job('4'),
    job('5'),
    // Closed according to the notice, though the crawl window still looks open.
    job('closed', { description: `## Scadenza\n\n${written(-2)}\n` }),
    // Dropped by a source that was read since.
    job('gone', { crawledAt: at(-9), description: '' }),
    job('bern', { canton: 'BE' }),
    job('private', { company: 'Banca Esempio SA', companyKey: 'banca-esempio' }),
  ];

  it('lists every open listing it counts, and nothing closed, dropped or out of canton', () => {
    const snapshot = snapshotFor(jobs());
    expect(snapshot.competitionNotices?.map((notice) => notice.title).sort())
      .toEqual(['Bando 1', 'Bando 2', 'Bando 3', 'Bando 4', 'Bando 5']);
    expect(snapshot.liveCount).toBe(5);
    expect(snapshot.unverifiedNotices).toEqual([]);
  });

  it.each(CAREER_LOCALES)('puts the same number in the title as rows in the table (%s)', (locale) => {
    const snapshot = snapshotFor(jobs());
    const { html } = render(locale, snapshot);
    expect(html.match(/<title>([^<]*)<\/title>/)?.[1]).toContain('5');
    expect(tableRows(html)).toBe(5);
    expect(html).not.toContain('Riga del file fermo');
    expect(html).not.toContain('Bando closed');
    expect(html).toContain('https://www.concorsi.ti.ch/offerte.html?yid=5');
    expect(html).toContain('/bando-5/');
  });

  it.each(CAREER_LOCALES)('keeps the last list, dated and uncounted, when a source stops being read (%s)', (locale) => {
    const snapshot = snapshotFor([job('old', { crawledAt: at(-10) })]);
    expect(snapshot.liveCount).toBe(0);
    expect(snapshot.dataCollectedAt).toBeNull();
    const { html, wordCount } = render(locale, snapshot);
    const [year, month, day] = at(-10).slice(0, 10).split('-');
    expect(html).toContain('Bando old');
    expect(html).toContain(locale === 'en' ? `${month}/${day}/${year}` : `${day}.${month}.${year}`);
    expect(html.match(/<title>([^<]*)<\/title>/)?.[1]).not.toMatch(/\d/);
    expect(wordCount).toBeGreaterThanOrEqual(50);
  });

  it('never assumes a canton: locality decides when the field is missing, unknown stays out', () => {
    const zurich = { company: 'Cantone di Zurigo', companyKey: 'kanton-zuerich', canton: undefined };
    const snapshot = snapshotFor([
      job('zurich', { ...zurich, addressLocality: 'Zürich' }),
      job('nowhere', { canton: undefined, addressLocality: undefined }),
      job('locality', { canton: undefined }),
      job('location', { canton: '', addressLocality: undefined, location: 'Lugano' }),
    ]);
    expect(snapshot.competitionNotices?.map((notice) => notice.title).sort())
      .toEqual(['Bando locality', 'Bando location']);
    expect(snapshot.unverifiedNotices).toEqual([]);
  });

  it('drops a listing of an unread source 30 days after it was last seen', () => {
    const snapshot = snapshotFor([
      job('within', { crawledAt: at(-29), description: '' }),
      job('beyond', { crawledAt: at(-31), description: '' }),
    ]);
    expect(snapshot.unverifiedNotices?.map((notice) => notice.title)).toEqual(['Bando within']);
    expect(snapshot.liveCount).toBe(0);
  });

  it('lists an undated listing apart only while its deadline bounds it, and warns about the rest', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const snapshot = snapshotFor([
      job('bounded', { crawledAt: undefined }),
      job('far', { crawledAt: undefined, description: `## Scadenza\n\n${written(60)}\n` }),
      job('open-ended', { crawledAt: undefined, description: '' }),
    ]);
    expect(snapshot.competitionNotices).toEqual([]);
    expect(snapshot.unverifiedNotices?.map((notice) => notice.title)).toEqual(['Bando bounded']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('2 listings without crawledAt'));
    expect(render('it', snapshot).html).toContain('data non disponibile');
    warn.mockRestore();
  });

  it.each(CAREER_LOCALES)('states the 30-day limit of the out-of-date list (%s)', (locale) => {
    const { html } = render(locale, snapshotFor([job('1')]));
    expect(html).toContain({ it: 'al massimo 30 giorni', en: 'at most 30 days', de: 'höchstens 30 Tage', fr: '30 jours au maximum' }[locale]);
  });

  it('reads the deadline the source states, not the computed crawl window', () => {
    const snapshot = snapshotFor([
      job('text'),
      job('none', { description: 'Nessuna data.' }),
      job('source', { description: '', validThroughSource: 'source', validThrough: `${at(5).slice(0, 10)}T00:00:00.000Z` }),
      job('expired-source', { description: '', validThroughSource: 'source', validThrough: at(-3) }),
    ]);
    expect(snapshot.competitionNotices?.map((notice) => [notice.title, notice.deadline])).toEqual([
      ['Bando source', at(5).slice(0, 10)],
      ['Bando text', at(20).slice(0, 10)],
      ['Bando none', ''],
    ]);
  });
});

describe('every list of competitions counts the same listings', () => {
  const eoc = (id: string, over: Record<string, unknown> = {}) => job(id, {
    company: 'EOC – Ente Ospedaliero Cantonale',
    companyKey: 'eoc-ente-ospedaliero-cantonale',
    applyUrl: `https://recruitingapp-2761.umantis.com/Vacancies/${id}/Description/4`,
    ...over,
  });
  const jobs = () => [
    job('1', { description: `## Scadenza\n\n${written(3)}` }),
    job('2'),
    eoc('3001'),
    eoc('3002'),
    // The same vacancy again, as a job board publishes it.
    eoc('9001', {
      company: 'Ente ospedaliero cantonale EOC',
      companyKey: 'seco-jobroom',
      applyUrl: 'https://recruitingapp-2761.umantis.com/Vacancies/3001/Description/4?utm_source=jobroom',
    }),
    job('5', { canton: 'BE', addressLocality: 'Bern', company: 'Kanton Bern', companyKey: 'kanton-bern', title: 'Concorso pubblico' }),
  ];
  const cluster = (slug: string, roleTokens: string[], regionTokens: string[]): OrphanQueryCluster => {
    const query = slug.replace(/-/g, ' ');
    return {
      clusterId: `it-${slug}`, locale: 'it', canonicalQuery: query, canonicalSlug: slug, roleTokens, regionTokens,
      totalImpressions: 9, totalClicks: 0, queries: [{ query, clicks: 0, impressions: 9 }],
    };
  };

  it('gives the whole list only to a search that no town or subject narrows', () => {
    expect(isTicinoCompetitionsQuery(cluster('concorsi-pubblici-ticino', ['concors', 'pubbl'], ['ticino']))).toBe(true);
    expect(isTicinoCompetitionsQuery(cluster('concorsi-pubblici-lugano', ['concors', 'pubbl'], ['lugano']))).toBe(false);
    // A town or a subject in the search that the tokens left out.
    expect(isTicinoCompetitionsQuery(cluster('concorsi-pubblici-ticino-lugano', ['concors', 'pubbl'], ['ticino']))).toBe(false);
    expect(isTicinoCompetitionsQuery(cluster('concorsi-pubblici-ticino-infermieri', ['concors', 'pubbl'], ['ticino']))).toBe(false);
  });

  it('lists a repeated vacancy once also among those of sources not read lately', () => {
    const old = { crawledAt: at(-10) };
    const snapshot = snapshotFor(jobs().map((ad) => ({ ...ad, ...old })));
    expect(snapshot.liveCount).toBe(0);
    expect(snapshot.unverifiedNotices).toHaveLength(4);
  });

  it('counts a repeated vacancy once and one body once, whatever name its ads carry', () => {
    const snapshot = snapshotFor(jobs());
    expect(snapshot.liveCount).toBe(4);
    expect(snapshot.employerCount).toBe(2);
    expect(snapshot.topEmployers).toEqual([
      { name: 'Amministrazione Cantonale Ticino', count: 2 },
      { name: 'EOC – Ente Ospedaliero Cantonale', count: 2 },
    ]);
  });

  it.each([
    ['it', '4 annunci di 2 enti pubblici'],
    ['en', '4 public-sector jobs at 2 employers'],
    ['de', '4 öffentliche Stellen bei 2 Arbeitgebern'],
    ['fr', '4 emplois publics chez 2 employeurs'],
  ] as const)('says how many bodies are hiring and spells out the next deadline (%s)', (locale, opening) => {
    const { description } = buildCompetitionSummary(locale, snapshotFor(jobs()));
    expect(description).toContain(opening);
    expect(description).toContain(new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : `${locale}-CH`, {
      day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
    }).format(Date.parse(at(3))));
    expect(description).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(description.length).toBeLessThanOrEqual(155);
  });

  it('gives the search landings the listings of the guide, and links them to it', async () => {
    const snapshot = snapshotFor(jobs());
    const root = roots.at(-1)!;
    const clusters = [
      cluster('concorsi-pubblici-ticino', ['concors', 'pubbl'], ['ticino']),
      cluster('concorso-educatore-ticino', ['concors', 'educat'], ['ticino']),
      cluster('lavoro-cuoco-ticino', ['cuoc', 'lavor'], ['ticino']),
    ];
    fs.writeFileSync(path.join(root, 'data', 'gsc-orphan-queries-clusters.json'), JSON.stringify({ clusters }));
    fs.mkdirSync(path.join(root, 'dist'));
    vi.stubEnv('SKIP_ORPHAN_LANDINGS', '0');
    vi.stubEnv('MAX_ORPHAN_LANDINGS', '0');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { closeBundle } = orphanQueryLandingPlugin(root);
    if (typeof closeBundle !== 'function') throw new Error('Expected a closeBundle hook');
    await closeBundle.call({} as never);
    const [all, oneRole, other] = clusters.map(({ canonicalSlug }) =>
      fs.readFileSync(path.join(root, 'dist', buildOrphanLandingPath('it', canonicalSlug), 'index.html'), 'utf8'));

    const figures = `${snapshot.liveCount} annunci aperti di ${snapshot.employerCount} enti pubblici in Ticino`;
    expect(all).toContain(`${figures}, in ordine di scadenza.</p>`);
    expect(all).toMatch(new RegExp(`<meta name="?description"? content="[^"]*${figures}`));
    for (const notice of snapshot.competitionNotices!) expect(all).toContain(`/${notice.slug}/`);
    expect(all).not.toContain('bando-5');
    expect(all).not.toContain('bando-9001');
    expect(all).not.toContain('fuori dal Ticino');
    expect(oneRole).not.toContain('annunci aperti di');
    for (const html of [all, oneRole]) expect(html).toContain('href="/concorsi-pubblici-lugano/"');
    expect(other).not.toContain('la tabella con ente');
  });
});
