import { describe, expect, it } from 'vitest';
import { hubListHeading, renderHubJobAnswer, renderSisterHubLinks, summarizeHubJobs } from '@/build-plugins/shared/hubJobAnswer';

const NOW = new Date('2026-12-23T09:00:00.000Z');
const daysBefore = (n: number): string => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const job = (id: number, company: string, sector: string | null, age: number) => ({
  id: String(id), company, fields: sector ? [sector] : [], firstSeenAt: daysBefore(age),
});
const JOBS = [
  job(1, 'Alfa SA', 'infermieri', 1), job(2, 'ALFA SA', 'infermieri', 2), job(3, 'Alfa SA', 'autisti', 6),
  job(4, 'Beta AG', 'autisti', 20), job(5, 'Beta AG', 'autisti', 30), job(6, 'Gamma', 'medici', 40), job(7, 'Delta', null, 3),
];
const summarize = (jobs: typeof JOBS) => summarizeHubJobs(jobs, {
  fieldsOf: (entry) => entry.fields, employerIdOf: (entry) => entry.company.toLowerCase().split(' ')[0], now: NOW,
});
const text = (html: string) => html.replace(/<[^>]+>/g, '');

describe('summarizeHubJobs', () => {
  it('counts the jobs of the hub, not a template', () => {
    expect(summarize(JOBS)).toEqual({
      active: 7,
      recent: 4,
      sectors: [{ key: 'autisti', count: 3 }, { key: 'infermieri', count: 2 }],
      employers: [
        { id: 'alfa', name: 'Alfa SA', count: 3 },
        { id: 'beta', name: 'Beta AG', count: 2 },
      ],
    });
  });

  it('counts a job under every field it is listed in', () => {
    const both = { ...JOBS[0], fields: ['infermieri', 'case-anziani'] };
    expect(summarize([both, { ...both, id: '9' }]).sectors)
      .toEqual([{ key: 'case-anziani', count: 2 }, { key: 'infermieri', count: 2 }]);
  });

  it('does not call one job a trend', () => {
    expect(summarize([JOBS[5]])).toEqual({ active: 1, recent: 0, sectors: [], employers: [] });
  });
});

describe('renderHubJobAnswer', () => {
  const where = { it: 'a Lugano', en: 'in Lugano', de: 'in Lugano', fr: 'à Lugano' } as const;
  const render = (locale: keyof typeof where, active: number, recent: number, items: Array<{ label: string; count: number; href?: string }> = []) =>
    renderHubJobAnswer({ locale, where: where[locale], facts: { active, recent }, sectors: items, employers: [], now: NOW });

  it('answers in the four languages with the numbers and the day', () => {
    expect(text(render('it', 1234, 41))).toBe(`A Lugano ci sono ${(1234).toLocaleString('de-CH')} offerte di lavoro attive al 23 dicembre 2026, di cui 41 pubblicate negli ultimi 7 giorni.`);
    expect(text(render('en', 12, 4))).toBe('There are 12 open jobs in Lugano as of 23 December 2026, 4 of them posted in the last 7 days.');
    expect(text(render('de', 12, 4))).toBe('In Lugano sind 12 Stellen offen (Stand 23. Dezember 2026), davon 4 aus den letzten 7 Tagen.');
    expect(text(render('fr', 12, 4))).toBe('Au 23 décembre 2026, 12 offres d’emploi sont ouvertes à Lugano, dont 4 publiées ces 7 derniers jours.');
  });

  it('agrees with a single job and leaves out what is not there', () => {
    expect(text(render('it', 1, 1))).toBe('A Lugano c’è 1 offerta di lavoro attiva al 23 dicembre 2026, di cui 1 pubblicata negli ultimi 7 giorni.');
    expect(text(render('de', 1, 0))).toBe('In Lugano ist 1 Stelle offen (Stand 23. Dezember 2026).');
    expect(text(render('fr', 1, 0))).toBe('Au 23 décembre 2026, 1 offre d’emploi est ouverte à Lugano.');
    expect(render('it', 0, 0)).toBe('');
  });

  it('lists the fields with their count, links the ones that have a page and escapes the names', () => {
    const html = render('it', 9, 0, [
      { label: 'infermieri', count: 5, href: '/cerca-lavoro-ticino/infermieri/' }, { label: 'A & B', count: 2 }, { label: 'autisti', count: 2 },
    ]);
    expect(html).toContain('<a href="/cerca-lavoro-ticino/infermieri/">infermieri</a> (5), A &amp; B (2) e autisti (2).');
  });
});

describe('hubListHeading', () => {
  it('uses the other words people search for', () => {
    expect(hubListHeading('it', 'a Lugano')).toBe('Posti di lavoro a Lugano: gli annunci più recenti');
    expect(hubListHeading('de', 'im Kanton Zürich')).toBe('Neueste offene Stellen im Kanton Zürich');
  });
});

describe('renderSisterHubLinks', () => {
  it('names the page in the link text', () => {
    const html = renderSisterHubLinks('it', [{ href: '/cerca-lavoro-ticino/mendrisio/', label: 'Offerte di lavoro a Mendrisio' }]);
    expect(html).toContain('href="/cerca-lavoro-ticino/mendrisio/"');
    expect(html).toContain('>Offerte di lavoro a Mendrisio<');
    expect(renderSisterHubLinks('it', [])).toBe('');
  });
});
