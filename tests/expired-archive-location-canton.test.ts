// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { unambiguousArchivedCanton, withArchivedCanton } from '../build-plugins/shared/archivedRecordCanton';
import type { ExpiredArchiveRecordWithIdentity } from '../build-plugins/shared/expiredArchiveOwner';
import { verifiedExpiredArchiveRoute } from '../build-plugins/shared/expiredArchiveOwner';
import { resolveExpiredRouteForEmission } from '../build-plugins/shared/expiredArchiveRoute';
import { ExpiredArchiveOwnerIndex, ExpiredSliceOverflow } from '../build-plugins/shared/expiredSliceOverflow';
import { jobDetailOwnershipRouteClaimsFor } from '../scripts/lib/published-slug-stability.mjs';
import municipalities from '../data/canton-municipalities.json';

// Most archived rows carry only `location`. The site build has to own AND emit
// the route their page was served on, while a place that names no single canton
// must stay a placeholder: the wrong canton is worse than no text.
type Row = ExpiredArchiveRecordWithIdentity;
const row = (location: string, city: string, extra: Partial<Row> = {}): Row => ({
  id: `job-${city}`,
  title: 'Metzger 100%',
  company: 'Coop',
  companyKey: 'coop-ticino',
  url: `https://jobs.example.ch/${city}`,
  slug: `metzger-coop-${city}`,
  slugByLocale: { de: `metzger-coop-${city}` },
  location,
  ...extra,
} as Row);

const claims = (job: Row) => jobDetailOwnershipRouteClaimsFor(job, { expired: true })
  .filter((claim) => claim.locale === 'de');
const emission = (job: Row) => resolveExpiredRouteForEmission(job, 'de', String(job.slugByLocale?.de));

/** What the sweep does with the archive: select the owner, then resolve its page. */
function emittedPath(rows: Row[], slug: string, memoryLimit: number): string | null {
  const primary = new Map<string, Row>();
  const overflow = new ExpiredSliceOverflow<Row>();
  try {
    const index = new ExpiredArchiveOwnerIndex<Row>(primary, overflow, () => true);
    index.add(rows, memoryLimit, () => 0);
    const owner = primary.get(slug) ?? overflow.get(slug);
    if (!owner || !verifiedExpiredArchiveRoute(owner, slug, 'de')) return null;
    const route = resolveExpiredRouteForEmission(owner, 'de', slug);
    return route.kind === 'resolved' ? route.path : null;
  } finally {
    overflow.close();
  }
}

describe('cantone di una riga archiviata senza campo canton', () => {
  it('una sede in un solo cantone risolve rivendicazione ed emissione', () => {
    const sion = row('Sion', 'sion');
    expect(claims(sion).every((claim) => !claim.resolved)).toBe(true);
    expect(emission(sion).kind).toBe('unknown');

    const filled = withArchivedCanton(sion);
    expect(filled.canton).toBe('VS');
    expect(claims(filled).map((claim) => claim.canton)).toEqual(['VS']);
    expect(emission(filled)).toMatchObject({ kind: 'resolved', canton: 'VS', path: '/de/jobs-im-wallis/metzger-coop-sion/' });
  });

  it('la pagina si emette dalla memoria e dal record riletto dal disco', () => {
    const slug = 'metzger-coop-sion';
    for (const memoryLimit of [10, 0]) {
      expect(emittedPath([row('Sion', 'sion')], slug, memoryLimit)).toBeNull();
      expect(emittedPath([withArchivedCanton(row('Sion', 'sion'))], slug, memoryLimit)).toBe('/de/jobs-im-wallis/metzger-coop-sion/');
    }
  });

  it.each([
    ['Wil SG', 'SG'], ['Buchs SG', 'SG'], ['Aesch BL', 'BL'], ['Buchs (AG)', 'AG'], ['Wil, St. Gallen', 'SG'],
  ])('il cantone scritto nella sede vince sugli omonimi: %s', (location, canton) => {
    expect(unambiguousArchivedCanton({ location })).toBe(canton);
  });

  it('Wil SG non finisce mai sotto Zurigo', () => {
    const wil = withArchivedCanton(row('Wil SG', 'wil-sg'));
    expect(emission(wil)).toMatchObject({ kind: 'resolved', canton: 'SG' });
    expect(emittedPath([wil], 'metzger-coop-wil-sg', 10)).not.toContain('zuerich');
    expect(emittedPath([wil], 'metzger-coop-wil-sg', 10)).toContain('gallen');
  });

  it('una sede che scrive il cantone due volte riconosce lo slug che lo scrive una volta', () => {
    const slug = 'metzger-coop-wil-sg';
    for (const canton of ['SG', undefined]) {
      const wil = withArchivedCanton(row('Wil SG, St. Gallen', 'wil-sg', { addressLocality: 'Wil SG', ...(canton ? { canton } : {}) }));
      expect(verifiedExpiredArchiveRoute(wil, slug, 'de')).toBe(true);
      expect(emittedPath([wil], slug, 10)).toBe('/de/jobs-in-st-gallen/metzger-coop-wil-sg/');
    }
    // Same city name, other canton in the slug: another place.
    const other = withArchivedCanton(row('Wil SG, St. Gallen', 'wil-zh', { addressLocality: 'Wil SG' }));
    expect(verifiedExpiredArchiveRoute(other, 'metzger-coop-wil-zh', 'de')).toBe(false);
  });

  it('un omonimo senza codice resta irrisolto in rivendicazione ed emissione', () => {
    const wil = row('Wil', 'wil');
    expect(withArchivedCanton(wil)).toBe(wil);
    expect(claims(wil).every((claim) => !claim.resolved)).toBe(true);
    expect(emission(wil).kind).toBe('unknown');
    expect(emittedPath([wil], 'metzger-coop-wil', 10)).toBeNull();
  });

  it('nessun nome presente in due cantoni viene attribuito', () => {
    const owners = new Map<string, Set<string>>();
    for (const [canton, info] of Object.entries(municipalities.cantons as Record<string, { municipalities?: string[] }>)) {
      for (const name of info.municipalities ?? []) {
        const bare = name.replace(/\s*\([A-Z]{2}\)$/, '');
        owners.set(bare, (owners.get(bare) ?? new Set()).add(canton));
      }
    }
    const homonyms = [...owners].filter(([, cantons]) => cantons.size > 1).map(([name]) => name);
    expect(homonyms.length).toBeGreaterThan(20);
    expect(homonyms.filter((location) => unambiguousArchivedCanton({ location }) !== null)).toEqual([]);
  });

  // "Biel" is an official locality of VS only, "Muri" a municipality of AG only.
  it.each([['Biel'], ['Muri'], ['Wohlen'], ['Bremgarten'], ['Wangen']])(
    'un nome breve usato anche altrove in forma composta resta irrisolto: %s', (location) => {
      expect(unambiguousArchivedCanton({ location })).toBeNull();
    },
  );

  it('la forma composta e il cantone scritto risolvono lo stesso nome', () => {
    expect(unambiguousArchivedCanton({ location: 'Muri bei Bern' })).toBe('BE');
    expect(unambiguousArchivedCanton({ location: 'Muri AG' })).toBe('AG');
    expect(unambiguousArchivedCanton({ location: 'Biel/Bienne' })).toBe('BE');
  });

  it('un comune con indirizzi oltre confine sotto lo stesso CAP non è un omonimo', () => {
    expect(unambiguousArchivedCanton({ location: 'Dietikon' })).toBe('ZH');
    // Two different places: Kirchberg BE and Kirchberg SG.
    expect(unambiguousArchivedCanton({ location: 'Kirchberg' })).toBeNull();
  });

  it.each([
    ['Luogo Inesistente'], ['Zürich, Bern'], ['Zürich / Bern'], ['Schweiz'], [''],
  ])('sede ignota o multipla irrisolta: %s', (location) => {
    expect(unambiguousArchivedCanton({ location })).toBeNull();
  });

  it('un CAP di un altro cantone toglie la certezza', () => {
    expect(unambiguousArchivedCanton({ location: 'Sion', postalCode: '1950' })).toBe('VS');
    expect(unambiguousArchivedCanton({ location: 'Sion', postalCode: '8001' })).toBeNull();
  });

  it('un canton registrato non viene mai sostituito, nemmeno se non valido', () => {
    for (const canton of ['SG', 'XX']) {
      const recorded = row('Sion', 'sion', { canton });
      expect(withArchivedCanton(recorded)).toBe(recorded);
    }
    expect(emission(row('Sion', 'sion', { canton: 'XX' })).kind).toBe('unknown');
  });

  it('il cantone registrato per uno slug storico vince sulla sede', () => {
    const filled = withArchivedCanton(row('Sion', 'sion', {
      previousSlugCantonByLocale: { de: { 'metzger-coop-sion': 'SG' } },
    } as Partial<Row>));
    expect(emission(filled)).toMatchObject({ kind: 'resolved', canton: 'SG' });
  });

  it('la riga letta da data/ non viene modificata', () => {
    const sion = Object.freeze(row('Sion', 'sion'));
    expect(withArchivedCanton(sion)).not.toBe(sion);
    expect('canton' in sion).toBe(false);
  });

  it('il plugin completa il cantone in entrambi i punti in cui legge l\'archivio', () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), 'build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');
    expect(source).toContain('filterRetiredJobPostings(expiredJobsData).map(withArchivedCanton)');
    expect(source).toContain('yield withArchivedCanton(row)');
  });
});
