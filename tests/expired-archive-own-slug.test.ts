// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { withInferredCanton } from '../build-plugins/shared/archivedRecordCanton';
import {
  archiveLocationMatchesSlug, ownSlugNamesPosting, verifiedExpiredArchiveRoute,
  type ExpiredArchiveRecordWithIdentity,
} from '../build-plugins/shared/expiredArchiveOwner';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { ExpiredArchiveOwnerIndex, ExpiredSliceOverflow, type CantonInference } from '../build-plugins/shared/expiredSliceOverflow';

// A posting is archived with the slug its page was published at. Until
// 2026-12-23 that page still lost its title and text whenever the place was
// written in a way the municipality register does not list.
type Row = ExpiredArchiveRecordWithIdentity;
const row = (slug: string, location: string, canton: string, extra: Partial<Row> = {}): Row => ({
  id: `id-${slug}`,
  slug,
  slugByLocale: { de: slug },
  title: 'Reinigung 100%',
  company: 'Putz Beispiel AG',
  companyKey: 'putz-beispiel',
  url: `https://ats.example/${slug}`,
  location,
  canton,
  ...extra,
} as Row);

/** slug -> id of the posting that owns it once the whole archive is read. */
function owners(
  rows: Row[], memoryLimit: number, routing: Partial<CantonInference<Row>> = {},
): Record<string, string | undefined> {
  const primary = new Map<string, Row>();
  const overflow = new ExpiredSliceOverflow<Row>();
  try {
    const index = new ExpiredArchiveOwnerIndex<Row>(primary, overflow, () => true, { infer: withInferredCanton, isPublishedRoute: () => true, ...routing });
    index.add(rows, memoryLimit, () => 0);
    index.adoptOwnSlugs();
    index.adoptInferred();
    const found: Record<string, string | undefined> = {};
    for (const slug of index.keys()) {
      const owner = primary.get(slug) ?? overflow.get(slug);
      if (owner && index.matches(owner, slug) && verifiedExpiredArchiveRoute(owner, slug, 'de')) found[slug] = owner.id;
    }
    expect([...overflow.keys()].filter((key) => /^[\u0001\u0002]/u.test(key))).toEqual([]);
    return found;
  } finally {
    overflow.close();
  }
}

describe('ownSlugNamesPosting()', () => {
  it.each([
    ['reinigung-putz-beispiel-biel', 'Biel', 'BE'],
    ['reinigung-putz-beispiel-thayngen', 'SH Thayngen', 'SH'],
    ['reinigung-putz-beispiel-luzern', 'Luzern / hybrid', 'LU'],
    ['reinigung-putz-beispiel-ticino', 'Ticino', 'TI'],
    ['reinigung-putz-beispiel-biel', 'Biel/Bienne', 'BE'],
    ['reinigung-putz-beispiel-tafers', 'HFR Tafers', 'FR'],
    ['reinigung-putz-beispiel', 'Visp HR', 'VS'],
  ])('accepts %s for a posting in %s', (slug, location, canton) => {
    const posting = row(slug, location, canton);
    expect(archiveLocationMatchesSlug(posting, slug)).toBe(false);
    expect(ownSlugNamesPosting(posting, slug)).toBe(true);
  });

  it('refuses a slug that names a town of another canton', () => {
    expect(ownSlugNamesPosting(row('reinigung-putz-beispiel-winterthur', 'Rapperswil Center', 'SG'), 'reinigung-putz-beispiel-winterthur')).toBe(false);
  });

  it.each([
    ['reinigung-putz-beispiel-bellinzona', 'Renens VD, Bellinzona, Bern', 'VD', {}],
    ['reinigung-putz-beispiel-lausanne', 'Lausanne', 'ZH', {}],
    ['reinigung-putz-beispiel-neuchatel', 'Neuchâtel (NE)', 'NE', { addressLocality: 'Bern' }],
  ])('refuses %s when the record contradicts its own canton (%s, %s)', (slug, location, canton, extra) => {
    expect(ownSlugNamesPosting(row(slug, location, canton, extra), slug)).toBe(false);
  });

  it.each([
    ['Bellinzona', 'TI', 'lugano'],
    ['Burgdorf Center', 'BE', 'bern'],
  ])('refuses a slug that names another town of the same canton (%s)', (location, canton, town) => {
    const slug = `reinigung-putz-beispiel-${town}`;
    expect(ownSlugNamesPosting(row(slug, location, canton), slug)).toBe(false);
  });

  // Wil and Buchs exist in more than one canton: the slug says which one.
  it.each([
    ['wil-sg', 'Wil', 'ZH', false],
    ['wil-sg', 'Wil', 'SG', true],
    ['wil-zh', 'Wil', 'SG', false],
    ['buchs-sg', 'Buchs', 'ZH', false],
    ['buchs-zh', 'Buchs', 'ZH', true],
    ['lugano-zh', 'Lugano', 'TI', false],
    ['lugano-ti', 'Lugano', 'TI', true],
    ['bellinzona-zh', 'Lugano', 'TI', false],
    ['biel-zh', 'Biel', 'BE', false],
    ['biel-be', 'Biel', 'BE', true],
  ])('reads the canton written after a town: %s for a posting in %s %s', (ending, location, canton, expected) => {
    const slug = `reinigung-putz-beispiel-${ending}`;
    expect(ownSlugNamesPosting(row(slug, location, canton), slug)).toBe(expected);
  });

  it.each([
    ['Wil', 'SG'],
    ['Lugano', 'TI'],
  ])('takes a final «ag» after a company name for its legal form (%s %s)', (location, canton) => {
    const slug = 'reinigung-beispiel-ag';
    expect(ownSlugNamesPosting(row(slug, location, canton, { company: 'Beispiel AG', companyKey: 'beispiel' }), slug)).toBe(true);
    expect(ownSlugNamesPosting(row(slug, location, canton), slug)).toBe(true);
  });

  it.each([
    ['biel-lugano', 'Biel', 'BE'],
    ['lugano-biel', 'Biel', 'BE'],
    ['lugano-und-biel', 'Biel', 'BE'],
    ['biel-lyss', 'Biel', 'BE'],
    ['st-gallen-biel', 'Biel', 'BE'],
    // The register lists only «Biel/Bienne»: its halves are towns as well.
    ['lugano-biel', 'Lugano', 'TI'],
    ['biel-lugano', 'Lugano', 'TI'],
    ['zurich-biel', 'Zürich', 'ZH'],
    ['locarno-biel', 'Locarno', 'TI'],
    ['bienne-lugano', 'Lugano', 'TI'],
    ['chur-disentis', 'Chur', 'GR'],
    ['ilanz-chur', 'Chur', 'GR'],
    // The place is written another way than in the slug.
    ['nidau-biel', 'Biel Center', 'BE'],
    ['chiasso-lugano', 'Ticino', 'TI'],
    // A canton code does not hide the town before it.
    ['biel-und-umgebung-nidau-be', 'Biel', 'BE'],
  ])('refuses a slug that names two towns: %s for a posting in %s', (ending, location, canton) => {
    const slug = `reinigung-putz-beispiel-${ending}`;
    expect(ownSlugNamesPosting(row(slug, location, canton), slug)).toBe(false);
  });

  it.each([
    ['reinigung-putz-beispiel-biel-bienne', 'Biel', 'BE'],
    ['reinigung-putz-beispiel-bienne-biel', 'Bienne', 'BE'],
    ['reinigung-putz-beispiel-disentis-muster', 'Disentis', 'GR'],
    // One municipality whose name has two towns in it, cut short by the source.
    ['reinigung-putz-beispiel-stadel-b-niederglatt', 'Stadel b', 'ZH'],
    ['reinigung-putz-beispiel-blatten-b-naters', 'Blatten b', 'VS'],
    ['reinigung-putz-beispiel-brig-glis-glisergrund', 'Glis (Glisergrund)', 'VS'],
    ['reinigung-putz-beispiel-ins-bern', 'Ins', 'BE'],
    ['reinigung-putz-beispiel-luzern-kriens', 'Luzern, Kriens', 'LU'],
    // Sales (FR) and Wald (ZH) are municipalities, here they are words of the title.
    ['sales-manager-putz-beispiel-biel', 'Biel', 'BE', { title: 'Sales Manager' }],
    ['pflege-wald-und-wiese-putz-beispiel-biel', 'Biel', 'BE', { titleByLocale: { de: 'Pflege Wald und Wiese' } }],
    // The town followed by its canton, and employers that carry a town in their name.
    ['reinigung-putz-beispiel-biel-bern', 'Biel', 'BE'],
    ['spezialist-roche-riga', 'Riga', 'BS', { company: 'Roche', companyKey: 'roche' }],
    ['reinigung-bellinzona-sa', 'Lugano', 'TI', { company: 'Bellinzona SA', companyKey: 'bellinzona-sa' }],
    ['reinigung-garage-bellinzona-lugano', 'Lugano Center', 'TI', { company: 'Garage Bellinzona', companyKey: 'garage-bellinzona' }],
    ['maurer-bau-beispiel-ag-zweigniederlassung-altdorf-biel', 'Biel', 'BE', { company: 'Bau Beispiel AG, Zweigniederlassung Altdorf', companyKey: 'bau-beispiel' }],
  ] as Array<[string, string, string, Partial<Row>?]>)('accepts %s for a posting in %s: one town only', (slug, location, canton, extra) => {
    expect(ownSlugNamesPosting(row(slug, location, canton, extra), slug)).toBe(true);
  });

  // The words after the town are a company the row does not have.
  it.each([
    ['impiegato-lugano-ag', 'Zürich', 'ZH'],
    ['impiegato-lugano-sa', 'Zürich', 'ZH'],
    ['impiegato-lugano-gmbh', 'Zürich', 'ZH'],
    ['impiegato-bellinzona-ag', 'Lugano', 'TI'],
    ['impiegato-bellinzona-sa', 'Lugano', 'TI'],
    ['impiegato-bellinzona-fleisch-beispiel', 'Lugano', 'TI'],
    ['impiegato-beispiel-lausanne', 'Geneva (Genève)', 'GE'],
  ])('refuses %s for a posting in %s: another town, whatever follows it', (slug, location, canton) => {
    expect(ownSlugNamesPosting(row(slug, location, canton, { company: 'Esempio Sagl', companyKey: 'esempio' }), slug)).toBe(false);
  });

  it.each([
    ['reinigung-beispiel-sg-abtwil', 'SG Abtwil', 'AG'],
    ['reinigung-beispiel-zh-buchs', 'ZH Buchs', 'SG'],
    ['reinigung-beispiel-schafisheim-5033-buchs', 'Schafisheim + 5033 Buchs', 'SG'],
  ])('refuses %s: the source writes %s and the record says %s', (slug, location, canton) => {
    expect(ownSlugNamesPosting(row(slug, location, canton), slug)).toBe(false);
  });

  it.each([
    ['reinigung-beispiel-ag-wohlen', 'AG Wohlen', 'AG'],
    ['reinigung-beispiel-region-be-bern', '/Region, BE-Bern', 'BE'],
    ['reinigung-beispiel-8304-wallisellen', '8304 Wallisellen', 'ZH'],
    ['reinigung-beispiel-region-bl-basel-land', '/Region, BL-Basel Land', 'BS'],
  ])('keeps %s: the source writes %s and the record says %s', (slug, location, canton) => {
    expect(ownSlugNamesPosting(row(slug, location, canton), slug)).toBe(true);
  });

  it('does not take the country for a place', () => {
    const slug = 'reinigung-putz-beispiel-switzerland-winterthur';
    expect(ownSlugNamesPosting(row(slug, 'Pratteln Center, Switzerland', 'BL'), slug)).toBe(false);
  });

  it('does not take a French preposition for the town of Au', () => {
    const slug = 'nettoyage-au-centre-winterthur';
    expect(ownSlugNamesPosting(row(slug, 'Au', 'SG'), slug)).toBe(false);
  });

  it('proves nothing for a former slug or without a canton', () => {
    const former = row('reinigung-putz-beispiel-biel', 'Biel', 'BE', { previousSlugs: ['putzkraft-biel'] });
    expect(ownSlugNamesPosting(former, 'putzkraft-biel')).toBe(false);
    expect(ownSlugNamesPosting(row('reinigung-penzberg', 'Penzberg', ''), 'reinigung-penzberg')).toBe(false);
  });
});

describe.each([[Infinity], [0]])('adoptOwnSlugs(), memory limit %s', (memoryLimit) => {
  const slug = 'reinigung-putz-beispiel-biel';

  it('gives the page back to the posting that carries the slug', () => {
    expect(owners([row(slug, 'Biel', 'BE')], memoryLimit)).toEqual({ [slug]: `id-${slug}` });
  });

  it('moves a slug to the section of its posting only where the old address redirects', () => {
    const served = (locale: string, leaf: string, route?: string): boolean => route === buildCanonicalJobDetailPath(locale as 'de', 'ZH', leaf);
    const move = (routing: Partial<CantonInference<Row>>) => owners([row(slug, 'Biel', 'BE')], memoryLimit, { isPublishedRoute: served, ...routing });
    const redirected = { [slug]: `id-${slug}` };
    expect(move({ redirectsTo: () => true, contestedSlugs: () => new Set() })).toEqual(redirected);
    expect(move({ redirectsTo: () => false, contestedSlugs: () => new Set() })).toEqual({});
    // One language without a redirect is enough to keep the page where it is.
    expect(move({ redirectsTo: (_job, locale) => locale !== 'fr', contestedSlugs: () => new Set() })).toEqual({});
    expect(move({ redirectsTo: () => true, contestedSlugs: (slugs) => slugs })).toEqual({});
    // Nobody checked the other registry keys: no evidence, no move.
    expect(move({ redirectsTo: () => true })).toEqual({});
  });

  it('leaves a slug the site serves in another section where it is', () => {
    const servedIn = (canton: string): Partial<CantonInference<Row>> => ({
      isPublishedRoute: (locale, leaf, route) => route === buildCanonicalJobDetailPath(locale, canton, leaf),
    });
    expect(owners([row(slug, 'Biel', 'BE')], memoryLimit, servedIn('ZH'))).toEqual({});
    expect(owners([row(slug, 'Biel', 'BE')], memoryLimit, servedIn('BE'))).toEqual({ [slug]: `id-${slug}` });
    // Registered in German only: the other languages keep their translated address.
    expect(owners([row(slug, 'Biel', 'BE')], memoryLimit, {
      isPublishedRoute: (locale, leaf, route) => locale === 'de' && route === buildCanonicalJobDetailPath('de', 'BE', leaf),
      keepsOtherSlug: (locale) => locale !== 'de',
    })).toEqual({ [slug]: `id-${slug}` });
  });

  it('never takes a slug from a posting with a confirmed place, whatever the order', () => {
    const confirmed = row(slug, 'Bern', 'BE', { id: 'confirmed', slug: 'reinigung-putz-beispiel-bern', slugByLocale: { de: slug } });
    const plain = 'reinigung-putz-beispiel';
    const sure = row(plain, 'Bern', 'BE', { id: 'sure' });
    const loose = row(plain, 'HFR Tafers', 'FR', { id: 'loose' });
    expect(owners([sure, loose], memoryLimit)).toEqual({ [plain]: 'sure' });
    expect(owners([loose, sure], memoryLimit)).toEqual({ [plain]: 'sure' });
    expect(owners([confirmed], memoryLimit)['reinigung-putz-beispiel-bern']).toBe('confirmed');
  });

  it('leaves a slug that two postings carry to neither', () => {
    const twin = row(slug, 'Biel', 'BE', { id: 'twin', url: 'https://ats.example/twin' });
    expect(owners([row(slug, 'Biel', 'BE'), twin], memoryLimit)).toEqual({});
    expect(owners([twin, row(slug, 'Biel', 'BE')], memoryLimit)).toEqual({});
  });
});
