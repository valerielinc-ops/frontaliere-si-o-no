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
      newest: null,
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
    expect(summarize([JOBS[5]])).toEqual({ active: 1, recent: 0, newest: null, sectors: [], employers: [] });
  });
});

describe('newest job of the hub', () => {
  const dated = (age: number, id: number) => ({ ...job(id, 'Alfa SA', null, 40), datePosted: daysBefore(age).slice(0, 10), postingDateSource: 'reported' });

  it('is the newest reported date, whatever day the build runs', () => {
    const jobs = [dated(20, 1), dated(9, 2)];
    const at = (now: Date) => summarizeHubJobs(jobs, { fieldsOf: () => [], employerIdOf: () => '', now }).newest;
    expect(at(NOW)).toBe('2026-12-14');
    expect(at(new Date(NOW.getTime() + 3 * 86_400_000))).toBe('2026-12-14');
  });

  // The card of an undated job prints the day it was first seen: «the newest is
  // from the 14th» above a card dated the 22nd reads as a contradiction.
  it('says it speaks of stated dates when a card shows a later day', () => {
    const facts = summarizeHubJobs([dated(2, 1), { ...JOBS[0] }], { fieldsOf: () => [], employerIdOf: () => '', now: NOW });
    expect(facts).toMatchObject({ newest: '2026-12-21', newerUndated: true });
    const answer = (locale: 'it' | 'en' | 'de' | 'fr') => text(renderHubJobAnswer({ locale, where: '', facts, sectors: [], employers: [] }));
    expect(answer('it')).toContain('la più recente con data dichiarata è del 21 dicembre 2026');
    expect(answer('en')).toContain('the newest with a stated date is from 21 December 2026');
    expect(answer('de')).toContain('die neueste mit angegebenem Datum ist vom 21. Dezember 2026');
    expect(answer('fr')).toContain('la plus récente avec une date indiquée date du 21 décembre 2026');
    expect(summarizeHubJobs([dated(1, 1), { ...JOBS[1] }], { fieldsOf: () => [], employerIdOf: () => '', now: NOW }))
      .not.toHaveProperty('newerUndated');
  });

  it('stays out when it would contradict the jobs of the last 7 days', () => {
    expect(summarizeHubJobs([dated(20, 1), JOBS[0]], { fieldsOf: () => [], employerIdOf: () => '', now: NOW }))
      .toMatchObject({ recent: 1, newest: null });
  });
});

describe('renderHubJobAnswer', () => {
  const where = { it: 'a Lugano', en: 'in Lugano', de: 'in Lugano', fr: 'à Lugano' } as const;
  const render = (locale: keyof typeof where, active: number, recent: number, items: Array<{ label: string; count: number; href?: string }> = [], newest: string | null = '2026-12-22') =>
    renderHubJobAnswer({ locale, where: where[locale], facts: { active, recent, newest }, sectors: items, employers: [] });

  it('answers in the four languages with the numbers and the day of the newest job', () => {
    expect(text(render('it', 1234, 41))).toBe(`A Lugano ci sono ${(1234).toLocaleString('de-CH')} offerte di lavoro attive, di cui 41 pubblicate negli ultimi 7 giorni; la più recente è del 22 dicembre 2026.`);
    expect(text(render('en', 12, 4))).toBe('There are 12 open jobs in Lugano, 4 of them posted in the last 7 days; the newest is from 22 December 2026.');
    expect(text(render('de', 12, 4))).toBe('In Lugano sind 12 Stellen offen, davon 4 aus den letzten 7 Tagen; die neueste ist vom 22. Dezember 2026.');
    expect(text(render('fr', 12, 4))).toBe('À Lugano, 12 offres d’emploi sont ouvertes, dont 4 publiées ces 7 derniers jours\u00a0; la plus récente date du 22 décembre 2026.');
  });

  it('agrees with a single job and leaves out what is not there', () => {
    expect(text(render('it', 1, 1, [], '2026-12-08'))).toBe('A Lugano c’è 1 offerta di lavoro attiva, pubblicata l’8 dicembre 2026.');
    expect(text(render('it', 5, 1, [], null))).toBe('A Lugano ci sono 5 offerte di lavoro attive, di cui 1 pubblicata negli ultimi 7 giorni.');
    expect(text(render('de', 1, 0))).toBe('In Lugano ist 1 Stelle offen, ausgeschrieben am 22. Dezember 2026.');
    expect(text(render('fr', 1, 0, [], null))).toBe('À Lugano, 1 offre d’emploi est ouverte.');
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
