// @vitest-environment node
/**
 * Observer contract (scripts/ci/check-retired-jobs-archived.mjs): between two
 * revisions, a posting that leaves the active set must be served at head by an
 * active row or by an expired entry WITH a title; an archive record with a
 * title must not vanish. Either gap is a job URL the build turns into the
 * noindex «Offerta non verificata» stub.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import {
  buildFailureIssueDescription,
  measureRetiredArchiveCoverage,
  readBackfillProgress,
  slim,
} from '../../scripts/ci/check-retired-jobs-archived.mjs';

type Row = Record<string, any>;
const job = (slug: string, extra: Row = {}): Row => ({
  slug,
  slugByLocale: { it: slug },
  title: `T ${slug}`,
  canton: 'TI',
  ...extra,
});
const map = (entries: Record<string, Row[]>) => new Map(Object.entries(entries));

describe('measureRetiredArchiveCoverage()', () => {
  it('flags a posting that left the active set without an archive record (Locarno shape)', () => {
    const result = measureRetiredArchiveCoverage({
      baseActive: map({ 'citta-di-locarno': [job('impiegata-ii-50-70'), job('giardiniere')] }),
      baseExpired: map({}),
      headActive: map({ 'citta-di-locarno': [job('giardiniere')] }),
      headExpired: map({}),
    });
    expect(result.retired).toBe(1);
    expect(result.retiredUnarchived.map((row) => row.slug)).toEqual(['impiegata-ii-50-70']);
    expect(result.retiredUnarchivedByCrawler).toEqual({ 'citta-di-locarno': 1 });
  });

  it('accepts a retired posting archived with a title, not one archived without', () => {
    const titled = measureRetiredArchiveCoverage({
      baseActive: map({ a: [job('x')] }),
      baseExpired: map({}),
      headActive: map({ a: [] }),
      headExpired: map({ a: [job('x')] }),
    });
    expect(titled.retiredUnarchived).toEqual([]);

    const untitled = measureRetiredArchiveCoverage({
      baseActive: map({ a: [job('x')] }),
      baseExpired: map({}),
      headActive: map({ a: [] }),
      headExpired: map({ a: [{ slug: 'x', slugByLocale: { it: 'x' }, title: '', titleByLocale: {} }] }),
    });
    expect(untitled.retiredUnarchived.map((row) => row.slug)).toEqual(['x']);
  });

  it('accepts a renamed posting whose old slug is in its history, and one moved to another crawler', () => {
    const result = measureRetiredArchiveCoverage({
      baseActive: map({ a: [job('old-slug'), job('moved')] }),
      baseExpired: map({}),
      headActive: map({ a: [job('new-slug', { previousSlugs: ['old-slug'] })], b: [job('moved')] }),
      headExpired: map({}),
    });
    expect(result.retiredUnarchived).toEqual([]);
  });

  it('requires the original locale route when an active row moves to another crawler', () => {
    const baseRow = job('canonical-it', {
      slugByLocale: { it: 'canonical-it', en: 'old-english-route' },
    });
    const headRow = job('canonical-it', {
      slugByLocale: { it: 'canonical-it', en: 'new-english-route' },
    });
    const lost = measureRetiredArchiveCoverage({
      baseActive: map({ 'crawler-a': [baseRow] }),
      baseExpired: map({}),
      headActive: map({ 'crawler-b': [headRow] }),
      headExpired: map({}),
    });
    expect(lost.activeLocaleSlugLost.map(({ locale, slug }) => [locale, slug])).toEqual([
      ['en', 'old-english-route'],
    ]);

    const carried = measureRetiredArchiveCoverage({
      baseActive: map({ 'crawler-a': [baseRow] }),
      baseExpired: map({}),
      headActive: map({
        'crawler-b': [job('canonical-it', {
          slugByLocale: { it: 'canonical-it', en: 'new-english-route' },
          previousSlugsByLocale: { en: ['old-english-route'] },
        })],
      }),
      headExpired: map({}),
    });
    expect(carried.activeLocaleSlugLost).toEqual([]);
    expect(carried.retiredUnarchived).toEqual([]);
  });

  it('flags an archive that shrinks between two revisions (Rittmeyer shape: 12 records -> [])', () => {
    const records = Array.from({ length: 12 }, (_, n) => job(`sales-engineer-${n}`));
    const result = measureRetiredArchiveCoverage({
      baseActive: map({}),
      baseExpired: map({ 'rittmeyer-ag': records }),
      headActive: map({}),
      headExpired: map({ 'rittmeyer-ag': [] }),
    });
    expect(result.archiveLost).toHaveLength(12);
    expect(result.archiveLostByCrawler).toEqual({ 'rittmeyer-ag': 12 });
  });

  it('does not report an archive row that is the same in both revisions, even without a canton', () => {
    const unplaced = job('gestore-bim-massagno', { id: 'bim-1', url: 'https://ats.example/bim-1', canton: undefined, location: 'Massagno' });
    const measure = (head: Row[]) => measureRetiredArchiveCoverage({
      baseActive: map({}),
      baseExpired: map({ 'a-group': [unplaced] }),
      headActive: map({}),
      headExpired: map({ 'a-group': head }),
    }).archiveLost.map(({ slug }) => slug);
    expect(measure([unplaced])).toEqual([]);
    expect(measure([])).toEqual(['gestore-bim-massagno']);
    expect(measure([{ ...unplaced, title: '', titleByLocale: undefined }])).toEqual(['gestore-bim-massagno']);
    // Either proof of identity is enough: boards renumber ads, or rewrite their links.
    expect(measure([{ ...unplaced, id: 'bim-renumbered' }])).toEqual([]);
    expect(measure([{ ...unplaced, url: 'https://ats.example/moved' }])).toEqual([]);
  });

  describe('an active row without a canton', () => {
    const unplaced = job('addetto-magazzino', {
      id: 'mag-1', url: 'https://ats.example/mag-1', canton: undefined,
      slugByLocale: { it: 'addetto-magazzino', de: 'lagermitarbeiter' },
    });
    const measure = (base: Row[], headActive: Row[], headExpired: Row[] = []) => {
      const { retiredUnarchived, activeLocaleSlugLost } = measureRetiredArchiveCoverage({
        baseActive: map({ a: base }), baseExpired: map({}),
        headActive: map({ a: headActive }), headExpired: map({ a: headExpired }),
      });
      return { retired: retiredUnarchived.map(({ slug }) => slug), locales: activeLocaleSlugLost.map(({ locale }) => locale) };
    };

    it('is not lost when the same row is there at head, active or archived', () => {
      expect(measure([unplaced], [unplaced])).toEqual({ retired: [], locales: [] });
      const oneSlug = { ...unplaced, slugByLocale: { it: 'addetto-magazzino' } };
      expect(measure([oneSlug], [], [oneSlug])).toEqual({ retired: [], locales: [] });
    });

    it('is lost when it disappears, or when only another posting has its slugs', () => {
      const lost = { retired: ['addetto-magazzino'], locales: ['de', 'en', 'fr', 'it'] };
      const sorted = (result: ReturnType<typeof measure>) => ({ ...result, locales: [...new Set(result.locales)].sort() });
      expect(sorted(measure([unplaced], []))).toEqual(lost);
      expect(sorted(measure([unplaced], [{ ...unplaced, id: 'mag-2', url: 'https://ats.example/mag-2' }]))).toEqual(lost);
    });

    it('loses only the language whose slug changed', () => {
      const renamed = { ...unplaced, slugByLocale: { it: 'addetto-magazzino', de: 'lagerist' } };
      expect(measure([unplaced], [renamed]).locales).toEqual(['de']);
    });

    it('reports the lost posting even when another one with the same slugs is still there', () => {
      const twin = { ...unplaced, id: 'mag-2', url: 'https://ats.example/mag-2' };
      expect(measure([unplaced, twin], [unplaced])).toMatchObject({ retired: ['addetto-magazzino'] });
      expect(measure([unplaced, twin], [unplaced]).locales).not.toEqual([]);
      expect(measure([twin, unplaced], [unplaced]).locales).not.toEqual([]);
    });
  });

  it('counts the Ticino-section page the build writes for the previous slugs of a row in another canton', () => {
    const measure = (head: Row) => measureRetiredArchiveCoverage({
      baseActive: map({ a: [job('cuoco', { slugByLocale: { it: 'cuoco', de: 'koch' } })] }),
      baseExpired: map({}), headActive: map({ a: [head] }), headExpired: map({}),
    }).activeLocaleSlugLost.map(({ locale, slug }) => `${locale}:${slug}`).sort();
    const moved = { slugByLocale: { it: 'cuoco-chur', de: 'koch-chur' }, canton: 'GR' };
    expect(measure(job('cuoco-chur', {
      ...moved, previousSlugs: ['cuoco'], previousSlugsByLocale: { de: ['koch'] },
    }))).toEqual([]);
    // The page exists for previous slugs only, and only in their own language.
    expect(measure(job('cuoco-chur', { ...moved, previousSlugsByLocale: { it: ['cuoco'], de: ['koch'] } })))
      .toEqual(['de:cuoco', 'en:cuoco', 'fr:cuoco']);
    expect(measure(job('cuoco', { slugByLocale: { it: 'cuoco', de: 'koch' }, canton: 'GR' })))
      .toEqual(['de:cuoco', 'de:koch', 'en:cuoco', 'fr:cuoco']);
  });

  it('recognises an archive row by its source identity, or by its content when it declares none', () => {
    const lost = (base: Row, active: Row[], expired: Row[]) => measureRetiredArchiveCoverage({
      baseActive: map({}),
      baseExpired: map({ 'a-group': [slim(base)!] }),
      headActive: map({ 'a-group': active.map((row) => slim(row)!) }),
      headExpired: map({ 'a-group': expired.map((row) => slim(row)!) }),
    }).archiveLost.length;
    const row = { canton: undefined, company: 'A++ Group', location: 'Massagno' };
    // The archive drops id and url, and keeps both as one identity.
    const archived = job('gestore-bim-massagno', { ...row, sourceIdentity: 'url:https://ats.example/bim-1' });
    expect(lost(archived, [], [archived])).toBe(0);
    expect(lost(archived, [job('gestore-bim-massagno', { ...row, id: '7', url: 'https://ats.example/bim-1/' })], [])).toBe(0);
    expect(lost(archived, [job('gestore-bim-massagno', { ...row, id: '8', url: 'https://ats.example/bim-2' })], [])).toBe(1);
    const anonymous = job('gestore-bim-massagno', row);
    expect(lost(anonymous, [], [anonymous])).toBe(0);
    expect(lost(anonymous, [], [{ ...anonymous, location: 'Lugano' }])).toBe(1);
    expect(lost(anonymous, [], [{ ...anonymous, title: 'Altro annuncio' }])).toBe(1);
  });

  it('reports a lost archive row when another posting without a canton has the same slug', () => {
    const slug = 'gestore-bim-massagno';
    const lost = job(slug, { id: 'bim-1', url: 'https://ats.example/bim-1', canton: undefined, location: 'Massagno' });
    const namesake = job(slug, { id: 'bim-2', url: 'https://ats.example/bim-2', title: 'Altro annuncio', canton: undefined, location: 'Lugano' });
    const measure = (baseExpired: Row[], headActive: Row[], headExpired: Row[]) => measureRetiredArchiveCoverage({
      baseActive: map({}),
      baseExpired: map({ 'a-group': baseExpired.map((row) => slim(row)!) }),
      headActive: map({ other: headActive.map((row) => slim(row)!) }),
      headExpired: map({ 'a-group': headExpired.map((row) => slim(row)!) }),
    }).archiveLost.map(({ title }) => title);
    expect(measure([lost], [namesake], [])).toEqual([`T ${slug}`]);
    expect(measure([lost, namesake], [], [namesake])).toEqual([`T ${slug}`]);
    expect(measure([lost, namesake], [], [lost, namesake])).toEqual([]);
  });

  it('does not take a careers page that several postings declare for the identity of one', () => {
    const slug = 'impiego-muster-sa-lugano';
    const row = (id: string, extra: Row = {}) => slim(job(slug, {
      id, url: 'https://www.muster.example/karriere', canton: undefined, company: 'Muster SA', location: 'Lugano', title: 'Impiegato', ...extra,
    }))!;
    const measure = (baseActive: Row[], baseExpired: Row[], headActive: Row[], headExpired: Row[] = []) => measureRetiredArchiveCoverage({
      baseActive: map({ muster: baseActive }),
      baseExpired: map({ muster: baseExpired }),
      headActive: map({ muster: headActive }),
      headExpired: map({ muster: headExpired }),
    }).archiveLost.length;
    const [first, second] = [row('e-1'), row('r-2')];
    expect(measure([second], [first], [second])).toBe(1);
    // Shared in one of the two revisions is enough.
    expect(measure([], [first], [second, row('r-3')])).toBe(1);
    // The same rows in both: nothing left.
    expect(measure([second], [first], [second], [first])).toBe(0);
    // One posting per revision under that URL: the board renumbered its ad.
    expect(measure([], [first], [second])).toBe(0);
    // A row that declares nothing but the shared page is compared by its content.
    const bare = row('', { id: undefined });
    expect(measure([second], [bare], [second])).toBe(0);
    expect(measure([row('r-2', { title: 'Contabile' })], [bare], [row('r-2', { title: 'Contabile' })])).toBe(1);
  });

  it('compares the title in whatever language the archive row keeps it', () => {
    const archived = (id: string | undefined, title: string) => slim(job('x-slug', {
      id, canton: undefined, company: undefined, location: undefined, title: undefined, titleByLocale: { en: title },
    }))!;
    const measure = (head: Row) => measureRetiredArchiveCoverage({
      baseActive: map({}),
      baseExpired: map({ a: [archived(undefined, 'Clerk')] }),
      headActive: map({}),
      headExpired: map({ a: [head] }),
    }).archiveLost.length;
    expect(measure(archived('r-1', 'Other clerk'))).toBe(1);
    expect(measure(archived('r-1', 'Clerk'))).toBe(0);
  });

  it('finds the lost rows of a large group of identical postings', () => {
    const rows = Array.from({ length: 40 }, (_, n) => slim(job(`verkauf-${n}`, {
      canton: undefined, company: 'Muster SA', location: 'Lugano', title: 'Verkauf',
    }))!);
    const result = measureRetiredArchiveCoverage({
      baseActive: map({}),
      baseExpired: map({ muster: rows }),
      headActive: map({}),
      headExpired: map({ muster: rows.slice(3) }),
    });
    expect(result.archiveLost.map(({ slug }) => slug)).toEqual(['verkauf-0', 'verkauf-1', 'verkauf-2']);
  });

  it('reads the recorded route owners of an archived posting through the slim copy', () => {
    const routePath = '/en/find-jobs-ticino/analyst-lugano';
    const active = job('analista-lugano', { slugByLocale: { it: 'analista-lugano', en: 'analyst-lugano' } });
    const archived = job('analista-lugano', {
      slugByLocale: { it: 'analista-lugano' },
      routeOwners: ['it', 'en', 'de', 'fr'].map((locale) => ({
        locale,
        slug: 'analyst-lugano',
        canton: 'TI',
        path: `${{ it: '/cerca-lavoro-ticino', en: '/en/find-jobs-ticino', de: '/de/jobs-im-tessin', fr: '/fr/trouver-emploi-tessin' }[locale]}/analyst-lugano`,
      })),
    });
    const measure = (head: Row) => measureRetiredArchiveCoverage({
      baseActive: map({ abbott: [slim(active)!] }),
      baseExpired: map({}),
      headActive: map({}),
      headExpired: map({ abbott: [head] }),
    }).activeLocaleSlugLost.map((row) => row.path);
    expect(measure(slim(archived)!)).not.toContain(routePath);
    expect(measure({ ...slim(archived)!, routeOwners: undefined })).toContain(routePath);
  });

  it('does not let the same slug in another canton cover a retired route', () => {
    const result = measureRetiredArchiveCoverage({
      baseActive: map({ a: [job('buchs-route', { canton: 'AG' })] }),
      baseExpired: map({}),
      headActive: map({ b: [job('buchs-route', { canton: 'SG' })] }),
      headExpired: map({}),
    });

    expect(result.retiredUnarchived.map(({ slug }) => slug)).toEqual(['buchs-route']);
  });

  it('does not let the same slug in another canton hide a lost expired route', () => {
    const result = measureRetiredArchiveCoverage({
      baseActive: map({}),
      baseExpired: map({ a: [job('buchs-route', { canton: 'AG' })] }),
      headActive: map({}),
      headExpired: map({ b: [job('buchs-route', { canton: 'SG' })] }),
    });

    expect(result.archiveLost.map(({ slug }) => slug)).toEqual(['buchs-route']);
  });

  it('does not fall back from an invalid per-alias canton to the row canton', () => {
    const result = measureRetiredArchiveCoverage({
      baseActive: map({}),
      baseExpired: map({ a: [job('canonical', {
        slugByLocale: { it: 'canonical' },
        previousSlugsByLocale: { en: ['historical-en'] },
        previousSlugCantonByLocale: { en: { 'historical-en': 'ZH' } },
      })] }),
      headActive: map({}),
      headExpired: map({ b: [job('canonical', {
        slugByLocale: { it: 'canonical' },
        previousSlugsByLocale: { en: ['historical-en'] },
        previousSlugCantonByLocale: { en: { 'historical-en': 'ZZ' } },
      })] }),
    });

    expect(result.archiveLost.map(({ slug }) => slug)).toEqual(['canonical']);
  });

  it('does not count an archive record whose posting is active again (ghost reconciliation)', () => {
    const result = measureRetiredArchiveCoverage({
      baseActive: map({}),
      baseExpired: map({ a: [job('back-again')] }),
      headActive: map({ a: [job('back-again')] }),
      headExpired: map({ a: [] }),
    });
    expect(result.archiveLost).toEqual([]);
  });

  it('skips a posting held out of publication (never had a public URL)', () => {
    const result = measureRetiredArchiveCoverage({
      baseActive: map({ a: [job('held', { heldFromPublication: true })] }),
      baseExpired: map({}),
      headActive: map({ a: [] }),
      headExpired: map({}),
    });
    expect(result.retired).toBe(0);
    expect(result.retiredUnarchived).toEqual([]);
  });

  it('reports lost explicit it/de paths while the base row remains active', () => {
    const result = measureRetiredArchiveCoverage({
      baseActive: map({ a: [job('canonical', { slugByLocale: { it: 'old-it', de: 'old-de' } })] }),
      baseExpired: map({}),
      headActive: map({ a: [job('canonical', { slugByLocale: { it: 'new-it', de: 'new-de' } })] }),
      headExpired: map({}),
    });

    expect(result.retired).toBe(0);
    expect(result.activeLocaleSlugLost.map(({ locale, slug }) => [locale, slug])).toEqual([
      ['it', 'old-it'],
      ['de', 'old-de'],
    ]);
    expect(result.activeLocaleSlugLostByCrawler).toEqual({ a: 2 });
    expect(result.activeLocaleSlugLost.find(({ locale }) => locale === 'de')).toMatchObject({
      crawlerKey: 'a',
      baseIdentifier: 'canonical',
      baseSlug: 'canonical',
      path: expect.stringContaining('/de/'),
    });
  });

  it('uses the canonical slug fallback for head coverage and ignores locales absent at base', () => {
    const result = measureRetiredArchiveCoverage({
      baseActive: map({ a: [job('fallback-de', { slugByLocale: { it: 'it-route', de: 'fallback-de' } })] }),
      baseExpired: map({}),
      headActive: map({ a: [job('fallback-de', { slugByLocale: { it: 'it-route' } })] }),
      headExpired: map({}),
    });

    expect(result.activeLocaleSlugLost).toEqual([]);
  });

  it('tracks EN/DE/FR master bridges and fallback routes when locale slugs are blank or absent', () => {
    const base = job('old-master', {
      slugByLocale: { it: 'it-stable', en: 'english-canonical', de: '' },
      canton: 'ZH',
    });
    const head = job('new-master', {
      slugByLocale: { it: 'it-stable', en: 'english-canonical', de: '' },
      canton: 'ZH',
    });
    const result = measureRetiredArchiveCoverage({
      baseActive: map({ a: [base] }),
      baseExpired: map({}),
      headActive: map({ a: [head] }),
      headExpired: map({}),
    });

    const lostMasterRoutes = result.activeLocaleSlugLost
      .filter(({ locale, slug }) => ['en', 'de', 'fr'].includes(locale) && slug === 'old-master');
    expect(lostMasterRoutes.map(({ locale }) => locale).sort()).toEqual(['de', 'en', 'fr']);
    expect(lostMasterRoutes.find(({ locale }) => locale === 'en')?.path).toContain('/en/');
    expect(lostMasterRoutes.find(({ locale }) => locale === 'de')?.path).toContain('/de/');
    expect(lostMasterRoutes.find(({ locale }) => locale === 'fr')?.path).toContain('/fr/');
    expect(result.activeLocaleSlugLost.some(({ locale, slug }) => (
      locale === 'en' && slug === 'english-canonical'
    ))).toBe(false);
  });

  it('covers locale-specific history only in its locale and flat legacy history in every locale', () => {
    const result = measureRetiredArchiveCoverage({
      baseActive: map({
        a: [job('canonical', {
          slugByLocale: { it: 'current-it', de: 'old-de', en: 'legacy-flat', fr: 'old-de' },
        })],
      }),
      baseExpired: map({}),
      headActive: map({
        a: [job('canonical', {
          slugByLocale: { it: 'current-it', de: 'new-de' },
          previousSlugsByLocale: { de: ['old-de'] },
          previousSlugs: ['legacy-flat'],
        })],
      }),
      headExpired: map({}),
    });

    expect(result.activeLocaleSlugLost.map(({ locale, slug }) => [locale, slug])).toEqual([
      ['fr', 'old-de'],
    ]);
  });

  it('does not let an expired locale slug cover the same slug in another locale', () => {
    const result = measureRetiredArchiveCoverage({
      baseActive: map({ a: [{ canton: 'TI', slugByLocale: { it: 'lost-it' } }] }),
      baseExpired: map({}),
      headActive: map({ a: [] }),
      headExpired: map({ a: [{ canton: 'TI', slugByLocale: { en: 'lost-it' }, title: 'Archived' }] }),
    });

    expect(result.activeLocaleSlugLost).toHaveLength(1);
    expect(result.activeLocaleSlugLost[0]).toMatchObject({
      crawlerKey: 'a',
      locale: 'it',
      slug: 'lost-it',
    });
  });

  it('keeps expired locale history local and shares only unclaimed flat legacy history', () => {
    const result = measureRetiredArchiveCoverage({
      baseActive: map({
        a: [{
          slug: 'base-canonical',
          slugByLocale: {
            it: 'it-old',
            en: 'legacy-shared',
            de: 'legacy-shared',
            fr: 'de-old',
          },
          canton: 'TI',
        }],
      }),
      baseExpired: map({}),
      headActive: map({ a: [] }),
      headExpired: map({
        a: [{
          slug: 'current-canonical',
          slugByLocale: { en: 'current-en' },
          previousSlugsByLocale: { it: ['it-old'], de: ['de-old'] },
          previousSlugs: ['base-canonical', 'de-old', 'legacy-shared'],
          title: 'Archived',
          canton: 'TI',
        }],
      }),
    });

    expect(result.activeLocaleSlugLost.map(({ locale, slug }) => [locale, slug])).toEqual([
      ['fr', 'de-old'],
    ]);
  });

  it('covers an equal route owned by another row and a titled expired entry, but not another canton', () => {
    const result = measureRetiredArchiveCoverage({
      baseActive: map({
        a: [
          job('row-one', { slugByLocale: { de: 'shared-route' }, canton: 'TI' }),
          job('row-two', { slugByLocale: { de: 'shared-route' }, canton: 'ZH' }),
          job('row-three', { slugByLocale: { fr: 'expired-route' }, canton: 'ZH' }),
        ],
      }),
      baseExpired: map({}),
      headActive: map({
        b: [
          job('row-one', { id: 'different-id', slugByLocale: { de: 'shared-route' }, canton: 'TI' }),
          job('row-two', { canton: 'ZH' }),
        ],
      }),
      headExpired: map({ c: [job('archived', {
        slugByLocale: { fr: 'expired-route' },
        previousSlugs: ['row-three'],
        canton: 'ZH',
      })] }),
    });

    expect(result.activeLocaleSlugLost.map(({ baseSlug, locale, slug }) => [baseSlug, locale, slug])).toEqual([
      ['row-three', 'it', 'row-three'],
      ['row-two', 'de', 'shared-route'],
    ]);
  });

  it('ignores held base rows for locale-slug loss', () => {
    const result = measureRetiredArchiveCoverage({
      baseActive: map({ a: [job('held-base', { slugByLocale: { it: 'it', de: 'held-de' }, heldFromPublication: true })] }),
      baseExpired: map({}),
      headActive: map({ a: [] }),
      headExpired: map({}),
    });

    expect(result.activeLocaleSlugLost).toEqual([]);
  });

  it('deduplicates identical paths deterministically without merging locales', () => {
    const row = (id: string) => job('canonical', { id, slugByLocale: { it: 'same-route', de: 'same-route' } });
    const first = measureRetiredArchiveCoverage({
      baseActive: map({ z: [row('row-z')], a: [row('row-a')] }),
      baseExpired: map({}),
      headActive: map({}),
      headExpired: map({}),
    });
    const reversed = measureRetiredArchiveCoverage({
      baseActive: map({ a: [row('row-a')], z: [row('row-z')] }),
      baseExpired: map({}),
      headActive: map({}),
      headExpired: map({}),
    });

    expect(first.activeLocaleSlugLost).toHaveLength(5);
    expect(first.activeLocaleSlugLost.map(({ locale, slug }) => `${locale}:${slug}`).sort()).toEqual([
      'de:canonical',
      'de:same-route',
      'en:canonical',
      'fr:canonical',
      'it:same-route',
    ]);
    expect(first.activeLocaleSlugLost).toEqual(reversed.activeLocaleSlugLost);
    expect(first.activeLocaleSlugLost.every(({ crawlerKey, baseIdentifier }) => crawlerKey === 'a' && baseIdentifier === 'row-a')).toBe(true);
  });
});

describe('buildFailureIssueDescription()', () => {
  it('describes an active locale route loss without expired-backfill-only guidance', () => {
    const description = buildFailureIssueDescription({
      retiredUnarchived: 0,
      archiveLost: 0,
      activeLocaleSlugLost: 1,
    }, 'https://example.invalid/actions/runs/123/');

    expect(description).toContain('1 locale route(s) were lost while the offer remains active');
    expect(description).toContain('preserve or restore the affected locale slugs on the active posting');
    expect(description).not.toContain('backfill-expired-from-history.yml');
  });

  it('includes separate expired and active recovery guidance when categories coexist', () => {
    const description = buildFailureIssueDescription({
      retiredUnarchived: 2,
      archiveLost: 3,
      activeLocaleSlugLost: 1,
    }, 'https://example.invalid/actions/runs/123/');

    expect(description).toContain('2 retired posting(s) left the active set');
    expect(description).toContain('3 titled expired archive record(s) disappeared');
    expect(description).toContain('1 locale route(s) were lost while the offer remains active');
    expect(description.match(/backfill-expired-from-history\.yml/g)).toHaveLength(2);
    expect(description).toContain('preserve or restore the affected locale slugs on the active posting');
  });
});

// ── CLI on a real (temporary) git history ─────────────────────────────────
// The observer reads slices from git revisions. A slice whose root is neither
// an array nor {jobs: [...]} is malformed, and counting it as empty would
// pass exactly the data the observer cannot judge (review 5884475292).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = 'scripts/ci/check-retired-jobs-archived.mjs';
let repo = '';
let reportDir = '';

function copyClosure(rel: string, seen = new Set<string>()) {
  if (seen.has(rel)) return;
  seen.add(rel);
  const src = path.join(REPO_ROOT, rel);
  const text = fs.readFileSync(src, 'utf8');
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
  for (const match of text.matchAll(/(?:import|export)\s[^;]*?from\s+['"](\.[^'"]+)['"]/g)) {
    copyClosure(path.relative(REPO_ROOT, path.resolve(path.dirname(src), match[1])), seen);
  }
}

function git(...args: string[]) {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function copyRouteResolverData() {
  for (const rel of ['data/canton-url-slugs.json', 'data/canton-municipalities.json', 'data/swiss-locality-postal-codes.json']) {
    const destination = path.join(repo, rel);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, rel), destination);
  }
}

function commitSlices(active: unknown, expired: unknown, message: string) {
  fs.mkdirSync(path.join(repo, 'data/jobs/by-crawler'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'data/jobs/expired/by-crawler'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'data/jobs/by-crawler/acme.json'), JSON.stringify(active));
  fs.writeFileSync(path.join(repo, 'data/jobs/expired/by-crawler/acme.json'), JSON.stringify(expired));
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', message);
  return git('rev-parse', 'HEAD');
}

function observe(base: string, head: string, extraArgs: string[] = []) {
  return spawnSync(process.execPath, [SCRIPT, '--base', base, '--head', head, ...extraArgs], { cwd: repo, encoding: 'utf8' });
}

beforeAll(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-observer-'));
  git('init', '-q', '--initial-branch=main');
  git('config', 'user.name', 'Test Runner');
  git('config', 'user.email', 'test@example.invalid');
  copyClosure(SCRIPT);
  // The shared route helper uses createRequire for its runtime-agnostic canton resolver.
  copyClosure('build-plugins/shared/cantonResolvers.mjs');
  copyRouteResolverData();
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ type: 'module' }));
});

afterAll(() => {
  if (repo) fs.rmSync(repo, { recursive: true, force: true });
  if (reportDir) fs.rmSync(reportDir, { recursive: true, force: true });
});

const WORKSET_HASH = '0123456789abcdef0123456789abcdef01234567';
const REQUEST_SCOPE_HASH = 'abcdef0123456789abcdef0123456789abcdef01';
const CANONICAL_FIELDS = [
  WORKSET_HASH,
  'last-crawler',
  'active',
  REQUEST_SCOPE_HASH,
  '2026-09-24T12:34:56Z',
];

function readProgressText(content: string) {
  const markerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-progress-marker-'));
  const markerPath = path.join(markerDir, 'progress.tsv');
  try {
    fs.writeFileSync(markerPath, content);
    return readBackfillProgress(markerPath);
  } finally {
    fs.rmSync(markerDir, { recursive: true, force: true });
  }
}

function progressLine(fields: string[]) {
  return `${fields.join('\t')}\n`;
}

describe('readBackfillProgress()', () => {
  it.each([
    ['legacy active', [WORKSET_HASH, 'last-crawler', 'active']],
    ['legacy complete', [WORKSET_HASH, '-', 'complete']],
    ['canonical active', CANONICAL_FIELDS],
    ['canonical complete', [WORKSET_HASH, '-', 'complete', REQUEST_SCOPE_HASH, 'all']],
  ])('accepts a valid %s marker without changing the return shape', (_label, fields) => {
    const [worksetHash, lastCompletedKey, status] = fields;
    expect(readProgressText(progressLine(fields))).toEqual({
      worksetHash,
      lastCompletedKey,
      status,
    });
  });

  const malformedMarkers = [
    ['four fields', progressLine(CANONICAL_FIELDS.slice(0, 4))],
    ['six fields', progressLine([...CANONICAL_FIELDS, 'unexpected'])],
    ['invalid workset hash', progressLine(['not-a-hash', ...CANONICAL_FIELDS.slice(1)])],
    ['invalid cursor', progressLine([WORKSET_HASH, 'bad cursor', ...CANONICAL_FIELDS.slice(2)])],
    ['invalid status', progressLine([WORKSET_HASH, 'last-crawler', 'paused', ...CANONICAL_FIELDS.slice(3)])],
    ['short scope hash', progressLine([WORKSET_HASH, 'last-crawler', 'active', 'abc', CANONICAL_FIELDS[4]])],
    ['uppercase scope hash', progressLine([WORKSET_HASH, 'last-crawler', 'active', REQUEST_SCOPE_HASH.toUpperCase(), CANONICAL_FIELDS[4]])],
    ['non-hex scope hash', progressLine([WORKSET_HASH, 'last-crawler', 'active', 'g'.repeat(40), CANONICAL_FIELDS[4]])],
    ['relative cutoff', progressLine([...CANONICAL_FIELDS.slice(0, 4), '45 days ago'])],
    ['invalid calendar cutoff', progressLine([...CANONICAL_FIELDS.slice(0, 4), '2026-02-30T12:34:56Z'])],
    ['invalid clock cutoff', progressLine([...CANONICAL_FIELDS.slice(0, 4), '2026-09-24T24:00:00Z'])],
    ['non-UTC cutoff', progressLine([...CANONICAL_FIELDS.slice(0, 4), '2026-09-24T12:34:56+00:00'])],
    ['lowercase UTC suffix', progressLine([...CANONICAL_FIELDS.slice(0, 4), '2026-09-24T12:34:56z'])],
    ['extra blank line', `${progressLine(CANONICAL_FIELDS)}\n`],
    ['CRLF line ending', progressLine(CANONICAL_FIELDS).replace('\n', '\r\n')],
    ['missing final newline', progressLine(CANONICAL_FIELDS).slice(0, -1)],
    ['legacy invalid status', progressLine([WORKSET_HASH, 'last-crawler', 'active '])],
  ];

  it.each(malformedMarkers)('rejects a malformed %s marker', (_label, content) => {
    expect(() => readProgressText(content)).toThrow('invalid backfill progress file');
  });

  it.each([0, 1, 2, 3, 4])('rejects an empty canonical field at position %i', (index) => {
    const fields = [...CANONICAL_FIELDS];
    fields[index] = '';
    expect(() => readProgressText(progressLine(fields))).toThrow('invalid backfill progress file');
  });
});

describe('check-retired-jobs-archived CLI', () => {
  it('defers instead of measuring a checkpointed backfill as a stable revision', () => {
    const progressPath = path.join(repo, '.github', 'backfill-expired-from-history-progress.tsv');
    fs.mkdirSync(path.dirname(progressPath), { recursive: true });
    fs.writeFileSync(progressPath, '0123456789abcdef0123456789abcdef01234567\tlast-crawler\tactive\n');
    // Versioned like the real marker: its commit date is what earns the deferral.
    const base = commitSlices({ jobs: [job('kept')] }, [], 'stable base');
    const reportPath = path.join(reportDir || (reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-observer-report-'))), 'deferred.json');
    const result = observe(base, base, ['--defer-if-backfill-active', progressPath, '--json', reportPath]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('deferred: history backfill is active');
    // The step summary prints this output: a deferral must not read as a clean measurement.
    expect(result.stdout).toContain('Not measured: the history backfill is active and moving');
    expect(JSON.parse(fs.readFileSync(reportPath, 'utf8'))).toMatchObject({
      deferred: true,
      reason: 'history-backfill-active',
      backfillProgress: { status: 'active', lastCompletedKey: 'last-crawler' },
    });

    fs.writeFileSync(progressPath, '0123456789abcdef0123456789abcdef01234567\tlast-crawler\tcomplete\n');
    const stable = observe(base, base, ['--defer-if-backfill-active', progressPath]);
    expect(stable.status, stable.stderr).toBe(0);
    expect(stable.stdout).toContain('Retired-job archive coverage');
  });

  it('defers a valid canonical active marker and measures a valid canonical complete marker', () => {
    const base = commitSlices({ jobs: [job('kept')] }, [], 'canonical marker base');
    const progressPath = path.join(repo, '.github', 'backfill-expired-from-history-progress.tsv');
    fs.mkdirSync(path.dirname(progressPath), { recursive: true });

    fs.writeFileSync(progressPath, progressLine(CANONICAL_FIELDS));
    const active = observe(base, base, ['--defer-if-backfill-active', progressPath]);
    expect(active.status, active.stderr).toBe(0);
    expect(active.stdout).toContain('deferred: history backfill is active');

    fs.writeFileSync(progressPath, progressLine([
      WORKSET_HASH,
      'last-crawler',
      'complete',
      REQUEST_SCOPE_HASH,
      'all',
    ]));
    const complete = observe(base, base, ['--defer-if-backfill-active', progressPath]);
    expect(complete.status, complete.stderr).toBe(0);
    expect(complete.stdout).toContain('Retired-job archive coverage');
  });

  it('measures and fails when the active backfill stopped moving (2026-12-02: 21 green days, nothing measured)', () => {
    const base = commitSlices({ jobs: [job('kept'), job('gone')] }, [], 'stalled backfill base');
    const progressPath = path.join(repo, '.github', 'backfill-expired-from-history-progress.tsv');
    fs.mkdirSync(path.dirname(progressPath), { recursive: true });
    const checkpoint = (cursor: string, hoursAgo: number) => {
      fs.writeFileSync(progressPath, progressLine([WORKSET_HASH, cursor, ...CANONICAL_FIELDS.slice(2)]));
      const at = `${Math.floor(Date.now() / 1000) - hoursAgo * 3600} +0000`;
      const committed = spawnSync('git', ['commit', '-q', '-m', `checkpoint ${cursor}`, '--', progressPath], {
        cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
      });
      expect(committed.status, committed.stderr).toBe(0);
    };
    fs.writeFileSync(progressPath, '');
    expect(spawnSync('git', ['add', '-f', '--', progressPath], { cwd: repo }).status).toBe(0);
    const reportPath = path.join(reportDir || (reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-observer-report-'))), 'stalled.json');
    const run = () => observe(base, 'HEAD', ['--defer-if-backfill-active', progressPath, '--json', reportPath]);

    checkpoint('stopped-crawler', 21 * 24);
    const stalled = run();
    expect(stalled.status).toBe(1);
    expect(stalled.stdout).toContain('Retired-job archive coverage');
    expect(stalled.stdout).not.toContain('deferred');
    expect(stalled.stderr).toContain('has not moved for 504 hours: it stopped after `stopped-crawler`');
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    expect(report).toMatchObject({ retiredUnarchived: 0, stalledBackfill: { lastCompletedKey: 'stopped-crawler', idleHours: 504 } });
    expect(buildFailureIssueDescription(report)).toContain('it stopped after `stopped-crawler`');
    expect(buildFailureIssueDescription(report)).not.toContain('before it produced category counts');

    // Moving again, but started 21 days ago: no more green runs without a measurement.
    checkpoint('next-crawler', 2);
    const moving = run();
    expect(moving.status, moving.stderr).toBe(0);
    expect(moving.stdout).toContain('still active after next-crawler: measuring anyway');
    expect(moving.stdout).toContain('Retired-job archive coverage');
    expect(moving.stdout).not.toContain('Not measured');
  });

  it('postpones the measurement at most 72 hours from the start of a moving backfill', () => {
    const base = commitSlices({ jobs: [job('kept')] }, [], 'deferral limit base');
    const progressPath = path.join(repo, '.github', 'backfill-expired-from-history-progress.tsv');
    fs.mkdirSync(path.dirname(progressPath), { recursive: true });
    const checkpoint = (cursor: string, historySince: string, hoursAgo: number) => {
      fs.writeFileSync(progressPath, progressLine([WORKSET_HASH, cursor, 'active', REQUEST_SCOPE_HASH, historySince]));
      const at = `${Math.floor(Date.now() / 1000) - hoursAgo * 3600} +0000`;
      expect(spawnSync('git', ['add', '-f', '--', progressPath], { cwd: repo }).status).toBe(0);
      const committed = spawnSync('git', ['commit', '-q', '-m', `checkpoint ${cursor}`, '--', progressPath], {
        cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
      });
      expect(committed.status, committed.stderr).toBe(0);
    };
    const run = () => observe(base, 'HEAD', ['--defer-if-backfill-active', progressPath]);

    checkpoint('first-crawler', '2026-09-01T00:00:00Z', 71);
    checkpoint('second-crawler', '2026-09-01T00:00:00Z', 1);
    const within = run();
    expect(within.status, within.stderr).toBe(0);
    expect(within.stdout).toContain('deferred: history backfill is active after second-crawler');
    expect(within.stdout).not.toContain('rows retired from the active set');

    checkpoint('first-crawler', '2026-09-02T00:00:00Z', 73);
    checkpoint('second-crawler', '2026-09-02T00:00:00Z', 1);
    const beyond = run();
    expect(beyond.status, beyond.stderr).toBe(0);
    expect(beyond.stdout).toContain('started over 72 hours ago');
    expect(beyond.stdout).toContain('rows retired from the active set: 0');
    expect(beyond.stdout).not.toContain('Not measured');

    // Another backfill was active 72 hours ago: this one has its own time.
    checkpoint('new-crawler', '2026-09-03T00:00:00Z', 1);
    expect(run().stdout).toContain('deferred: history backfill is active after new-crawler');

    // A posting retired without a titled archive row: silent within the limit,
    // red beyond it. After three days it is a fault, not a slice still to come.
    const retiredFrom = commitSlices({ jobs: [job('kept'), job('gone')] }, [], 'retired during a backfill: base');
    commitSlices({ jobs: [job('kept')] }, [], 'retired during a backfill: head');
    const observeRetired = () => observe(retiredFrom, 'HEAD', ['--defer-if-backfill-active', progressPath]);
    checkpoint('first-crawler', '2026-09-04T00:00:00Z', 71);
    checkpoint('second-crawler', '2026-09-04T00:00:00Z', 1);
    const silent = observeRetired();
    expect(silent.status, silent.stderr).toBe(0);
    expect(silent.stdout).toContain('Not measured');
    checkpoint('first-crawler', '2026-09-05T00:00:00Z', 73);
    checkpoint('second-crawler', '2026-09-05T00:00:00Z', 1);
    const red = observeRetired();
    expect(red.status).toBe(1);
    expect(red.stdout).toContain('retired WITHOUT an archive record with title: 1');
    expect(red.stdout).not.toContain('Not measured');
  });

  it('fails as not measured when no commit dates the active checkpoint', () => {
    const base = commitSlices({ jobs: [job('kept')] }, [], 'undated checkpoint base');
    const progressPath = path.join(repo, '.github', 'undated-progress.tsv');
    const reportPath = path.join(repo, 'undated-report.json');
    try {
      fs.writeFileSync(progressPath, progressLine(CANONICAL_FIELDS));
      const result = observe(base, base, ['--defer-if-backfill-active', progressPath, '--json', reportPath]);
      expect(result.status).toBe(1);
      expect(result.stdout).not.toContain('deferred');
      expect(result.stderr).toContain('Not measured: the history backfill is active after `last-crawler`');
      const description = buildFailureIssueDescription(JSON.parse(fs.readFileSync(reportPath, 'utf8')));
      expect(description).toContain('Not measured: the history backfill is active');
      expect(description).not.toContain('before it produced category counts');
    } finally {
      fs.rmSync(progressPath, { force: true });
      fs.rmSync(reportPath, { force: true });
    }
  });

  it('fails as not measured when neither revision holds an archive slice', () => {
    commitSlices({ jobs: [job('kept')] }, [], 'before the empty archive');
    const archive = path.join(repo, 'data/jobs/expired/by-crawler');
    const withoutArchive = (message: string) => {
      fs.rmSync(path.join(archive, 'acme.json'), { force: true });
      fs.writeFileSync(path.join(archive, 'README.md'), message);
      git('add', '-A');
      git('commit', '-q', '-m', message);
      return git('rev-parse', 'HEAD');
    };
    const base = withoutArchive('empty archive base');
    const result = observe(base, withoutArchive('empty archive head'));
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('Retired-job archive coverage');
    expect(result.stderr).toContain('Not measured: no slice to compare in baseExpired, headExpired');
  });

  it('fails closed when the durable backfill cursor is malformed', () => {
    const base = commitSlices({ jobs: [job('kept')] }, [], 'malformed progress base');
    const progressPath = path.join(repo, '.github', 'backfill-expired-from-history-progress.tsv');
    fs.mkdirSync(path.dirname(progressPath), { recursive: true });
    fs.writeFileSync(progressPath, 'not-a-valid-cursor\n');
    const result = observe(base, base, ['--defer-if-backfill-active', progressPath]);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('invalid backfill progress file');
  });

  it('rejects a structurally invalid active marker instead of deferring forever', () => {
    const base = commitSlices({ jobs: [job('kept')] }, [], 'invalid active progress base');
    const progressPath = path.join(repo, '.github', 'backfill-expired-from-history-progress.tsv');
    fs.mkdirSync(path.dirname(progressPath), { recursive: true });
    fs.writeFileSync(progressPath, 'not-a-hash\tgarbage cursor\tactive\n');
    const result = observe(base, base, ['--defer-if-backfill-active', progressPath]);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('invalid backfill progress file');
  });

  it('exits 0 when the retired posting is archived with its title', () => {
    const base = commitSlices({ jobs: [job('kept'), job('gone')] }, [], 'base');
    const head = commitSlices({ jobs: [job('kept')] }, [job('gone')], 'archived');
    const result = observe(base, head);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('retired WITHOUT an archive record with title: 0');
  });

  it('exits 1 when a retired posting has no archive record', () => {
    const base = commitSlices({ jobs: [job('kept'), job('gone')] }, [], 'base again');
    const head = commitSlices({ jobs: [job('kept')] }, [], 'dropped');
    const result = observe(base, head);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('retired acme: gone');
  });

  it('reports locale-slug findings as JSON and fails at the default zero threshold', () => {
    const base = commitSlices({ jobs: [job('canonical', { slugByLocale: { it: 'it-route', de: 'lost-de' }, canton: 'ZH' })] }, [], 'locale base');
    const head = commitSlices({ jobs: [job('canonical', { slugByLocale: { it: 'it-route', de: 'new-de' }, canton: 'ZH' })] }, [], 'locale changed');
    reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-observer-report-'));
    const reportPath = path.join(reportDir, 'report.json');
    const failed = observe(base, head, ['--json', reportPath]);

    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain('active locale slugs lost: 1 (max 0)');
    expect(JSON.parse(fs.readFileSync(reportPath, 'utf8'))).toMatchObject({
      activeLocaleSlugLost: 1,
      activeLocaleSlugLostByCrawler: { acme: 1 },
      thresholds: { activeLocaleSlugLost: 0 },
      activeLocaleSlugLostSample: [{ crawlerKey: 'acme', locale: 'de', slug: 'lost-de' }],
    });

    const allowed = observe(base, head, ['--max-active-locale-slug-lost', '1']);
    expect(allowed.status, allowed.stderr).toBe(0);
  });

  it('reads an archive split into `<key>.shard-NNN.json` as the archive of `<key>`', () => {
    const shard = path.join(repo, 'data/jobs/expired/by-crawler/acme.shard-001.json');
    const base = commitSlices({ jobs: [job('kept'), job('gone')] }, [], 'base sharded');
    fs.writeFileSync(shard, JSON.stringify([job('gone')]));
    const head = commitSlices({ jobs: [job('kept')] }, [], 'archived into a shard');
    const archived = observe(base, head);
    expect(archived.status, archived.stderr).toBe(0);

    fs.rmSync(shard);
    const lost = observe(head, commitSlices({ jobs: [job('kept')] }, [], 'shard lost'));
    expect(lost.status).toBe(1);
    // Labelled with the crawler key, not the shard file name.
    expect(lost.stdout).toContain('lost acme: gone');
  });

  it('fails closed (exit 2, "cannot read") on a slice with an unsupported root', () => {
    const base = commitSlices({ jobs: [job('kept')] }, [], 'valid');
    const head = commitSlices({ unexpected: [] }, [], 'malformed');
    const result = observe(base, head);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/cannot read acme\.json .*unsupported slice root/);
  });
});

describe('retired jobs archive observer workflow checkout', () => {
  it('keeps cone mode narrow and materializes exactly the observer file dependencies', () => {
    const workflow = YAML.parse(readFileSync(
      new URL('../../.github/workflows/retired-jobs-archive-observer.yml', import.meta.url),
      'utf8',
    ));
    const steps = workflow.jobs.observe.steps as Array<Record<string, any>>;
    const checkout = steps.find((step) => step.uses === 'actions/checkout@v7');
    if (!checkout) throw new Error('Observer checkout step is missing');
    expect(checkout.with.ref).toBe('main');
    const sparsePaths = checkout.with['sparse-checkout']
      .split('\n')
      .map((value: string) => value.trim())
      .filter(Boolean);
    expect(sparsePaths).toEqual(['scripts']);
    expect(checkout.with['sparse-checkout-cone-mode']).toBe(true);

    const materialize = steps.find((step) => step.name === 'Materialize observer file dependencies');
    if (!materialize) throw new Error('Observer dependency materialization step is missing');
    const materializedFiles = [...materialize.run.matchAll(/git show "HEAD:([^"]+)" > ([^\s]+)/g)]
      .map((match) => [match[1], match[2]]);
    expect(materializedFiles).toEqual([
      ['.github/backfill-expired-from-history-progress.tsv', '.github/backfill-expired-from-history-progress.tsv'],
      ['build-plugins/shared/cantonResolvers.mjs', 'build-plugins/shared/cantonResolvers.mjs'],
      ['data/canton-url-slugs.json', 'data/canton-url-slugs.json'],
      ['data/canton-municipalities.json', 'data/canton-municipalities.json'],
      ['data/swiss-locality-postal-codes.json', 'data/swiss-locality-postal-codes.json'],
    ]);
    expect(workflow.concurrency.group).toBe('jobs-data-pipeline');
    expect(workflow.concurrency.queue).toBe('max');
    const measure = steps.find((step) => step.name === 'Measure retired-job archive coverage');
    expect(measure?.run).toContain('--defer-if-backfill-active');

    const prepareDescription = steps.find((step) => step.id === 'issue-description');
    expect(prepareDescription?.if).toBe('failure()');
    expect(prepareDescription?.run).toContain('buildFailureIssueDescription');
    expect(prepareDescription?.run).toContain('retired-jobs-archive.json');
    expect(prepareDescription?.run).toContain('GITHUB_OUTPUT');

    const reportIssue = steps.find((step) => step.name === 'Report failure to GitHub Issues');
    expect(reportIssue?.if).toBe('failure()');
    expect(reportIssue?.['continue-on-error']).toBe(true);
    expect(reportIssue?.env?.ISSUE_DESCRIPTION).toBe('${{ steps.issue-description.outputs.description }}');
    expect(reportIssue?.run).toContain('node scripts/lib/github-issue-creator.mjs');
    expect(reportIssue?.run).toContain('--description "$ISSUE_DESCRIPTION"');
  });
});
