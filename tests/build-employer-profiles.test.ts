// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { employerDisplayName, foldDeclaredAliases, groupJobsByEmployerSlug, settleDeclaredEmployerCities, settleDeclaredEmployers, withoutRepeatedBoardAds } from '../build-plugins/shared/employerProfileRecords.mjs';
import { buildTrendMap } from '../scripts/build-employer-profiles.mjs';

it('loads the deploy prep entry point in native Node ESM', () => {
  const entry = new URL('../scripts/build-employer-profiles.mjs', import.meta.url);
  // Importing exercises the CLI module graph without running its guarded main().
  execFileSync(process.execPath, [
    '--input-type=module',
    '--eval',
    'await import(process.argv[1]);',
    entry.href,
  ], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, NODE_OPTIONS: '' },
  });
});

describe('build-employer-profiles trend map', () => {
  it('preserves removedCount when compacted company arrays are empty', () => {
    const now = new Date();
    const date = (daysFromNow: number) =>
      new Date(now.getTime() + daysFromNow * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);

    const trend = buildTrendMap({
      entries: [
        {
          date: date(-1),
          companyStats: [{
            key: 'acme',
            name: 'Acme',
            addedKeys: [],
            removedKeys: [],
            removedCount: 25117,
          }],
        },
        {
          date: date(0),
          companyStats: [{
            key: 'acme',
            name: 'Acme',
            addedKeys: [],
            removedKeys: Array.from({ length: 3591 }, (_, i) => `job-${i}`),
            removedCount: 3591,
          }],
        },
      ],
    });

    expect(trend.get('acme')).toEqual({
      added: 0,
      removed: 28708,
      net: -28708,
      windowDays: 28,
    });
  });
});

describe('an employer read again on a job board', () => {
  const own = (ref: string) => ({ company: 'Cornèr Banca', companyKey: 'corner-banca', applyUrl: `https://jobs.corner.ch/o/${ref}` });
  const copy = (applyUrl: string) => ({ company: 'Cornèr Banca SA', companyKey: 'seco-jobroom', applyUrl });

  it('counts each vacancy once and keeps the ads only the board has', () => {
    const jobs = [own('risk-manager-ref-1140'), own('it-apprenticeship')];
    const onlyOnBoard = copy('https://jobs.corner.ch/o/customer-advisor-1');
    const groups = groupJobsByEmployerSlug([
      copy('https://jobs.corner.ch/l/it/o/risk-manager-ref-1140/?utm_source=job-room'), ...jobs, onlyOnBoard,
    ]);
    expect([...groups.keys()]).toEqual(['corner-banca']);
    expect(groups.get('corner-banca')).toEqual([...jobs, onlyOnBoard]);
  });

  it('keeps every ad when the address does not name one vacancy', () => {
    const portal = 'https://jobs.corner.ch/';
    const shared = [{ ...own('a'), applyUrl: portal }, { ...own('b'), applyUrl: portal }, copy(portal), copy(''), copy('non un indirizzo')];
    expect(withoutRepeatedBoardAds(shared)).toEqual(shared);
  });

  it('tells two addresses apart by the case of the path, not by the case of the host', () => {
    const direct = { ...own(''), applyUrl: 'https://jobs.corner.ch/Jobs/ABC' };
    const other = copy('https://jobs.corner.ch/jobs/abc');
    expect(withoutRepeatedBoardAds([direct, other])).toEqual([direct, other]);
    expect(withoutRepeatedBoardAds([direct, copy('https://JOBS.corner.ch/Jobs/ABC?utm_source=x')])).toEqual([direct]);
  });

  it('moves the jobs of a declared alias to the hub that stays, without touching an umbrella', () => {
    const group = (name: string, jobs: ReturnType<typeof own>[], raw: string[] = []) => ({ name, jobs, rawSlugs: new Set(raw) });
    const usi = { company: 'USI', companyKey: 'usi', applyUrl: 'https://jobs.example.ch/usi' };
    const migros = { company: 'Migros Ticino', companyKey: 'migros-ticino', applyUrl: 'https://jobs.example.ch/migros' };
    const onlyOnBoard = copy('https://jobs.corner.ch/o/customer-advisor-1');
    const companies = new Map([
      ['corner-banca-sa', group('Cornèr Banca SA', [copy('https://jobs.corner.ch/o/a'), onlyOnBoard], ['corner-banca-svizzera'])],
      ['corner-banca', group('Cornèr Banca', [own('a')])],
      ['usi', group('USI', [usi])],
      ['migros-ticino', group('Migros Ticino', [migros])],
      ['migros', group('Migros', [migros])],
    ]);
    foldDeclaredAliases(companies, new Set(['migros']));
    expect(companies.get('corner-banca')).toEqual(group('Cornèr Banca', [own('a'), onlyOnBoard], ['corner-banca-svizzera']));
    expect(companies.get('usi-universita-della-svizzera-italiana')).toEqual(group('USI', [usi]));
    expect(companies.get('migros')?.jobs).toEqual([migros]);
  });

  it('names an employer in a canton after its own ads, each vacancy once', () => {
    const board = (address: string) => ({ company: 'Raiffeisen Schweiz', companyKey: 'seco-jobroom', applyUrl: address });
    const direct = (address: string) => ({ company: 'Raiffeisen', companyKey: 'raiffeisen', applyUrl: address });
    const [a, b, c] = ['a', 'b', 'c'].map((id) => `https://jobs.example.ch/${id}`);
    const other = { name: 'Esempio SA', jobs: [direct(a), direct(a)] };
    const companies = new Map([
      ['raiffeisen', { name: 'Raiffeisen Schweiz', jobs: [board(a), board(c), direct(a), direct(b)] }],
      ['esempio-sa', other],
    ]);
    settleDeclaredEmployers(companies);
    expect(companies.get('raiffeisen')).toEqual({ name: 'Raiffeisen', jobs: [board(c), direct(a), direct(b)] });
    expect(companies.get('esempio-sa')).toBe(other);
  });

  it('names the pages of a city the same way', () => {
    const coop = (company: string, id: string) => ({ company, companyKey: 'coop-ticino', applyUrl: `https://jobs.example.ch/${id}` });
    const other = { name: 'Esempio SA', jobs: [coop('Esempio SA', 'x')] };
    const ads = [coop('Coop Genossenschaft', 'a'), coop('Coop', 'b')];
    const onlyAlias = [coop('Coop Genossenschaft', 'c')];
    const plan = new Map([['ZH', new Map([
      ['coop', new Map([['winterthur', { name: 'Coop Genossenschaft', jobs: ads }], ['uster', { name: 'Coop Genossenschaft', jobs: onlyAlias }]])],
      ['esempio-sa', new Map([['uster', other]])],
    ])]]);
    settleDeclaredEmployerCities(plan);
    expect(plan.get('ZH')!.get('coop')!.get('winterthur')).toEqual({ name: 'Coop', jobs: ads });
    expect(plan.get('ZH')!.get('coop')!.get('uster')).toEqual({ name: 'Coop Genossenschaft', jobs: onlyAlias });
    expect(plan.get('ZH')!.get('esempio-sa')!.get('uster')).toBe(other);
  });

  it('shows the name of a declared alias only when no ad carries the own name', () => {
    const board = { company: 'Lonza AG', companyKey: 'seco-jobroom' };
    const own = { company: 'Lonza', companyKey: 'lonza' };
    // Even when the alias has more ads.
    expect(employerDisplayName([board, board, own])).toBe('Lonza');
    expect(employerDisplayName([{ company: 'Die Schweizerische Post AG', companyKey: 'seco-jobroom' }, { company: 'Die Schweizerische Post', companyKey: 'posta' }])).toBe('Die Schweizerische Post');
    expect(employerDisplayName([board])).toBe('Lonza AG');
  });

  it('never drops an ad of an employer without a declared alias', () => {
    const address = 'https://jobs.example.ch/1';
    const jobs = [
      { company: 'Esempio SA', companyKey: 'esempio', applyUrl: address },
      { company: 'Esempio SA', companyKey: 'seco-jobroom', applyUrl: address },
    ];
    expect(groupJobsByEmployerSlug(jobs).get('esempio-sa')).toEqual(jobs);
  });
});
