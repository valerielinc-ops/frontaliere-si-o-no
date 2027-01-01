/**
 * The weekly ranking of companies hiring in Ticino, on 29 December 2026:
 *   - «Cornèr Banca» and «Cornèr Banca SA» were two employers;
 *   - the official gazette was one employer, named after its first advertiser;
 *   - Pemsa, first for open positions, was missing: the previous week counted
 *     its ads in the whole of Switzerland;
 *   - every archived week said «0 offerte attive».
 */
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildEmployerDirectory,
  canonicalEmployerInventory,
  canonicalSnapshotRows,
} from '../build-plugins/shared/weeklyEmployerIdentity.mjs';
import { ticinoSnapshots } from '../build-plugins/shared/ticinoMarketHistory';
import {
  generateWeeklyEmployerPages,
  type JobsSnapshot,
  type WeeklyCountableJob,
} from '../build-plugins/weeklyEmployersPlugin';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TODAY = new Date('2026-04-22T12:00:00Z');
const WORDS = Array.from({ length: 60 }, (_, i) => `parola${i}`).join(' ');

let sequence = 0;
const ad = (company: string, companyKey: string, town = 'Lugano', extra: Partial<WeeklyCountableJob> = {}): WeeklyCountableJob => {
  sequence += 1;
  return {
    id: `job-${sequence}`,
    slug: `annuncio-${sequence}`,
    title: `Mestiere ${sequence}`,
    company,
    companyKey,
    location: town,
    addressLocality: town,
    canton: 'TI',
    description: WORDS,
    ...extra,
  } as WeeklyCountableJob;
};
const ads = (n: number, ...args: Parameters<typeof ad>): WeeklyCountableJob[] => Array.from({ length: n }, () => ad(...args));
const rows = (n: number, employer: string, employerKey: string, city: string, canton?: string): JobsSnapshot['jobs'] =>
  Array.from({ length: n }, () => {
    sequence += 1;
    return { slug: `riga-${sequence}`, employer, employerKey, city, role: 'Cuoco', ...(canton ? { canton } : {}) };
  });

const textOf = (html: string): string => html
  .replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&#39;|&#x27;|&apos;/g, "'")
  .replace(/\s+/g, ' ');
const sections = (html: string) => {
  const text = textOf(html.slice(html.indexOf('<main')));
  const ranking = text.indexOf('Top aziende che stanno assumendo');
  const newcomers = text.indexOf('Aziende nuove — prima apparizione');
  const roles = text.indexOf('Ruoli più richiesti');
  return { text, ranking: text.slice(ranking, newcomers), newcomers: text.slice(newcomers, roles) };
};

describe('one employer, one identity', () => {
  const jobs = [
    ...ads(3, 'Cornèr Banca', 'corner-banca'),
    ad('Cornèr Banca SA', 'seco-jobroom', 'Lugano', { companyLogoKey: 'corner-banca-sa' }),
    ad('Comune di Chiasso', 'comune-di-chiasso', 'Chiasso'),
    ad('Comune di Chiasso', 'foglio-ufficiale-ti', 'Chiasso'),
    ad('Istituto per Anziani San Carlo', 'foglio-ufficiale-ti', 'Locarno'),
    ad('ETAVIS AG', 'etavis'),
    ad('ETAVIS Elettro-Impianti SA', 'etavis'),
  ];
  const { jobs: canonical, routeOwners } = canonicalEmployerInventory({
    jobs,
    routeOwners: new Map([['corner', jobs[3]], ['etavis', jobs[7]], ['nessuno', null]]),
  });
  const keyOf = (i: number) => canonical[i].companyKey;

  it('gives an ad read on Job-Room the name and key of the employer\'s own crawler', () => {
    expect(canonical[3]).toMatchObject({ company: 'Cornèr Banca', companyKey: 'corner-banca' });
    expect(canonical[3].slug).toBe(jobs[3].slug);
  });

  it('splits the ads of a portal among the employers they name', () => {
    expect(keyOf(5)).toBe('comune-di-chiasso');
    expect(keyOf(6)).toBe('istituto-per-anziani-san-carlo');
    expect(canonical[6].company).toBe('Istituto per Anziani San Carlo');
  });

  it('keeps together the companies of a group read on one site', () => {
    expect([keyOf(7), keyOf(8)]).toEqual(['etavis', 'etavis']);
  });

  it('keeps route ownership valid: owners are the same objects as the ads', () => {
    expect(routeOwners.get('corner')).toBe(canonical[3]);
    expect(routeOwners.get('etavis')).toBe(jobs[7]);
    expect(routeOwners.get('nessuno')).toBeNull();
  });

  it('does not depend on the order of the ads', () => {
    const reversed = canonicalEmployerInventory({ jobs: [...jobs].reverse(), routeOwners: new Map() }).jobs.reverse();
    expect(reversed.map((job) => [job.company, job.companyKey])).toEqual(canonical.map((job) => [job.company, job.companyKey]));
  });

  it('takes the employer\'s own name even when most ads carry the alias', () => {
    const coop = [...ads(3, 'Coop Genossenschaft', 'coop-ticino'), ad('Coop', 'coop-ticino'), ad('Coop City', 'coop-ticino')];
    const names = canonicalEmployerInventory({ jobs: coop, routeOwners: new Map() }).jobs.map((job) => job.company);
    expect(names).toEqual(['Coop', 'Coop', 'Coop', 'Coop', 'Coop City']);
  });

  it('reads the past weeks with the same identities', () => {
    const [bank, commune, group] = canonicalSnapshotRows([
      { employer: 'Cornèr Banca SA', employerKey: 'seco-jobroom' },
      { employer: 'Comune di Chiasso', employerKey: 'foglio-ufficiale-ti' },
      { employer: 'ETAVIS AG', employerKey: 'etavis' },
    ], buildEmployerDirectory(jobs));
    expect([bank.employerKey, commune.employerKey, group.employerKey]).toEqual(['corner-banca', 'comune-di-chiasso', 'etavis']);
  });
});

describe('ticinoSnapshots', () => {
  const jobsToday = [
    { canton: 'TI', addressLocality: 'Bironico' },
    { canton: 'TI', addressLocality: 'Ticino' },
    { canton: 'TI', addressLocality: 'Switzerland' },
    { canton: 'ZH', addressLocality: 'Switzerland' },
  ];
  const kept = (row: Partial<JobsSnapshot['jobs'][number]>) => ticinoSnapshots(
    [{ week: '2026-52', generatedAt: '2026-12-21T15:00:00Z', jobs: [{ slug: 's', employer: 'Alfa', city: '', ...row }] }],
    jobsToday,
  )[0].jobs.length === 1;

  it('trusts the canton of the row, then the town, then the ads of today that name it', () => {
    expect(kept({ city: 'Lugano', canton: 'ZH' })).toBe(false);
    expect(kept({ city: 'Altrove', canton: 'TI' })).toBe(true);
    expect(kept({ city: 'Lugano' })).toBe(true);
    expect(kept({ city: 'Zürich' })).toBe(false);
    expect(kept({ city: 'Bironico' })).toBe(true);
  });

  it('does not place an ad by a name that is not a town', () => {
    expect(kept({ city: 'Ticino' })).toBe(false);
    expect(kept({ city: 'Switzerland' })).toBe(false);
    expect(kept({ city: '' })).toBe(false);
  });
});

describe('weekly pages of Ticino', () => {
  const jobs = [
    ...ads(12, 'Pemsa', 'pemsa'),
    ...ads(4, 'Cornèr Banca', 'corner-banca'),
    ...ads(2, 'Cornèr Banca SA', 'seco-jobroom', 'Lugano', { companyLogoKey: 'corner-banca-sa', title: 'Aiuto cuoco – 80%' }),
    ad('Alfa SA', 'alfa', 'Lugano', { title: 'Annuncio di lavoro per aiuto cuoco' }),
    ad('Alfa SA', 'alfa', 'Lugano', { title: 'Aiuto cuoco – 50%' }),
    ...ads(9, 'Nuova Fonte SA', 'nuova-fonte'),
    ...ads(5, 'Agenzia Senza Luogo AG', 'senza-luogo', '', { canton: undefined }),
  ];
  const snapshots: JobsSnapshot[] = [
    { week: '2026-15', generatedAt: '2026-04-06T15:00:00Z', jobs: [...rows(8, 'Pemsa', 'pemsa', 'Lugano'), ...rows(1, 'Alfa SA', 'alfa', 'Lugano')] },
    {
      week: '2026-16',
      generatedAt: '2026-04-13T15:00:00Z',
      jobs: [
        ...rows(10, 'Pemsa', 'pemsa', 'Lugano'),
        ...rows(40, 'Pemsa', 'pemsa', 'Zürich'),
        ...rows(4, 'Cornèr Banca', 'corner-banca', 'Lugano'),
        ...rows(3, 'Cornèr Banca SA', 'seco-jobroom', 'Lugano'),
        ...rows(5, 'Alfa SA', 'alfa', 'Lugano'),
      ],
    },
    { week: '2026-17', generatedAt: '2026-04-20T15:00:00Z', jobs: rows(1, 'Pemsa', 'pemsa', 'Lugano') },
  ];
  const pages = generateWeeklyEmployerPages({ rootDir: ROOT, jobs, snapshots, today: TODAY });
  const page = (suffix: string) => {
    const found = pages.find((candidate) => candidate.path === suffix);
    if (!found) throw new Error(`missing ${suffix}`);
    return found.html;
  };
  const current = sections(page('/aziende-che-assumono/ticino/settimana-corrente/'));

  it('compares Ticino with Ticino, not with the whole country', () => {
    expect(current.ranking).toMatch(/1\. Pemsa Ticino · \+2 questa settimana 12 offerte/);
    expect(current.text).toContain('Pemsa : 2 offerte in più della settimana scorsa');
  });

  it('shows one row per employer and says when its ads decreased', () => {
    expect(current.ranking).toMatch(/Cornèr Banca Ticino · 1 in meno questa settimana 6 offerte/);
    expect(current.ranking).not.toContain('Cornèr Banca SA');
    expect(current.ranking).toMatch(/Alfa SA Ticino · 3 in meno questa settimana 2 offerte/);
  });

  it('names who has the most open positions, whatever the week did', () => {
    expect(current.ranking).toContain('Più annunci aperti in Ticino: Pemsa (12), Nuova Fonte SA (9) e Cornèr Banca (6).');
  });

  it('lists an employer never seen before apart, without calling its ads new', () => {
    expect(current.ranking).not.toMatch(/\d+\. Nuova Fonte SA/);
    expect(current.newcomers).toMatch(/Nuova Fonte SA Ticino · ✨ Prima apparizione 9 offerte/);
  });

  it('does not list «annuncio di lavoro» as a role', () => {
    expect(current.text).not.toMatch(/annuncio di lavoro —/i);
    expect(current.text).toContain('aiuto cuoco — 3 offerte');
  });

  it('does not count in Ticino an ad without a place', () => {
    expect(current.text).not.toContain('Agenzia Senza Luogo AG');
    expect(current.text).toMatch(/Offerte attive 29 /);
  });

  it.each(['it', 'en', 'de', 'fr'])('shows what an archived week had, in %s', (locale) => {
    const archived = pages.find((candidate) => (
      (locale === 'it' ? candidate.path.startsWith('/aziende') : candidate.path.startsWith(`/${locale}/`))
      && candidate.path.includes('/ticino/') === true && candidate.path.includes('-16-2026')
    ));
    const text = textOf(archived?.html ?? '');
    expect(text).toMatch(/Pemsa Ticino · \+2 [^0-9]+ 10 /);
    expect(text).toContain(' 22 ');
  });

  it('redirects the page published under the second name of an employer', () => {
    const bridge = pages.find((candidate) => candidate.path === '/aziende-che-assumono/lugano/corner-banca-sa/settimana-corrente/'
      || /\/lugano\/corner-banca-sa\//.test(candidate.path));
    expect(bridge?.bridge).toBe(true);
    expect(pages.some((candidate) => /^\/aziende.*\/lugano\/corner-banca\//.test(candidate.path) && !candidate.bridge)).toBe(true);
  });

  it('does not explain itself with the word «delta»', () => {
    const texts = pages.filter((candidate) => !candidate.bridge).map((candidate) => textOf(candidate.html));
    expect(texts.length).toBeGreaterThan(50);
    expect(texts.filter((text) => /\bdelta\b/i.test(text))).toEqual([]);
  });
});
