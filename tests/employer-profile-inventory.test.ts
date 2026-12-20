import { describe, expect, it } from 'vitest';
import {
  activeJobDetailInventoryExclusionReason,
  isEmployerProfileLocaleRouteOwner,
  selectActiveJobDetailInventoryWithRouteOwners,
  selectEmployerProfileInventory,
  selectEmployerProfileInventoryWithRouteOwners,
} from '../build-plugins/shared/activeJobDetailInventory.mjs';
import { activeJobPathOwnerKey } from '../build-plugins/shared/activeJobPageSelection';
import {
  buildEmployerProfileRecord,
  deriveEmployerProfileFacts,
  groupJobsByEmployerSlug,
} from '../build-plugins/shared/employerProfileRecords.mjs';

const description = Array.from({ length: 60 }, (_, index) => `dettaglio${index}`).join(' ');
const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();
const resolveFixtureCanton = (record: { canton?: string | null }): string => String(record.canton || '');

function job(id: string, canton: string, location: string) {
  return {
    id,
    slug: `ruolo-${id}`,
    title: `Ruolo ${id}`,
    company: 'Multi Canton Co',
    companyKey: 'multi-canton-co',
    canton,
    location,
    addressLocality: location,
    description,
    salarySource: 'reported',
    currency: 'CHF',
    salaryMin: 80_000,
    salaryMax: 100_000,
  };
}

describe('employer profile inventory', () => {
  it('rejects retired, expired, fixture and non-listing records while retaining miss-streak grace', () => {
    const base = job('base', 'TI', 'Lugano');
    expect(activeJobDetailInventoryExclusionReason(base)).toBeNull();
    expect(activeJobDetailInventoryExclusionReason({ ...base, crawlerMissStreak: 2 })).toBeNull();
    expect(activeJobDetailInventoryExclusionReason({ ...base, expiredAt: '2026-12-18T00:00:00Z' })).toBe('expired');
    expect(activeJobDetailInventoryExclusionReason({ ...base, id: 'fixture-record' })).toBe('fixture');
    expect(activeJobDetailInventoryExclusionReason({ ...base, title: ' ' })).toBe('not-listing');
    expect(activeJobDetailInventoryExclusionReason({
      ...base,
      location: 'London',
      addressLocality: 'London',
    })).toBe('not-listing');
    expect(activeJobDetailInventoryExclusionReason({
      ...base,
      sourceUrl: 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571',
    })).toBe('retired');
  });

  it('deduplicates stable ids once across the all-canton union before deriving profile facts', () => {
    const ti = job('ti-1', 'TI', 'Lugano');
    const zh = job('zh-1', 'ZH', 'Zürich');
    const gr = job('gr-1', 'GR', 'Chur');
    const expiredTi = { ...ti, expiredAt: 'expired-by-archive' };
    const retiredUrl = 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571';
    const retiredTi = { ...ti, sourceUrl: retiredUrl, url: retiredUrl };
    const duplicateTi = { ...ti, slug: 'stale-route-for-same-posting', location: 'Bellinzona', addressLocality: 'Bellinzona' };
    const selected = selectEmployerProfileInventory(
      [expiredTi, retiredTi, ti, zh, gr, duplicateTi],
      resolveFixtureCanton,
    );

    expect(selected).toEqual([gr, ti, zh]);
    const group = groupJobsByEmployerSlug(selected).get('multi-canton-co');
    expect(group).toHaveLength(3);
    const built = buildEmployerProfileRecord('multi-canton-co', group, {
      salarySummary: () => ({ medianChf: 90_000, sampleCount: 3 }),
      trend: null,
    });
    expect(built?.record).toMatchObject({
      activeJobs: 3,
      cantons: [{ name: 'GR', count: 1 }, { name: 'TI', count: 1 }, { name: 'ZH', count: 1 }],
      cities: [{ name: 'Chur', count: 1 }, { name: 'Lugano', count: 1 }, { name: 'Zürich', count: 1 }],
    });
  });

  it('does not create an employer group when a posting has no company identity', () => {
    const unidentifiedCompany = {
      ...job('no-company', 'TI', 'Lugano'),
      company: '',
      companyKey: 'ubs',
    };

    expect(groupJobsByEmployerSlug([unidentifiedCompany])).toEqual(new Map());
  });

  it('preserves source casing for a brand whose slug is lowercased', () => {
    const ubs = { ...job('ubs-brand', 'ZH', 'Zürich'), company: 'UBS', companyKey: 'ubs' };
    const groups = groupJobsByEmployerSlug([ubs]);
    const [slug] = groups.keys();
    if (!slug) throw new Error('source company should form an employer group');
    const group = groups.get(slug);
    if (!group) throw new Error('source company group should remain available');

    const facts = deriveEmployerProfileFacts(slug, group, {
      salarySummary: () => ({ medianChf: 90_000, sampleCount: 1 }),
      trend: null,
    });

    expect(facts.name).toBe('UBS');
  });

  it('keeps same-title postings in distinct cities when they have no crawler id or slug', () => {
    const withoutStableId = (location: string) => ({
      title: 'Infermiere reparto medicina',
      company: 'Multi Canton Co',
      companyKey: 'multi-canton-co',
      canton: 'TI',
      location,
      addressLocality: location,
      description,
      salarySource: 'reported',
      currency: 'CHF',
      salaryMin: 80_000,
      salaryMax: 100_000,
    });
    const lugano = withoutStableId('Lugano');
    const locarno = withoutStableId('Locarno');
    const selected = selectEmployerProfileInventory([lugano, locarno], resolveFixtureCanton);

    expect(selected).toHaveLength(2);
    expect(new Set(selected.map((candidate) => candidate.id)).size).toBe(2);
    const grouped = groupJobsByEmployerSlug(selected);
    const [slug] = grouped.keys();
    if (!slug) throw new Error('profile group should exist for the two located postings');
    const group = grouped.get(slug);
    if (!group) throw new Error('profile group should retain both located postings');
    const facts = deriveEmployerProfileFacts(slug, group, {
      salarySummary: () => ({ medianChf: 90_000, sampleCount: 2 }),
      trend: null,
    });
    expect(facts).toMatchObject({
      activeJobs: 2,
      cities: [{ name: 'Locarno', count: 1 }, { name: 'Lugano', count: 1 }],
    });
  });

  it('preserves candidates without identity evidence until a route collision makes ownership unknown', () => {
    const withoutDiscriminators = (salaryMin: number) => ({
      title: 'Ruolo indistinguibile',
      company: 'Acme SA',
      companyKey: 'acme-sa',
      canton: 'TI',
      description,
      salarySource: 'reported',
      currency: 'CHF',
      salaryMin,
      salaryMax: salaryMin + 20_000,
    });
    const first = withoutDiscriminators(70_000);
    const second = withoutDiscriminators(80_000);
    const alone = selectActiveJobDetailInventoryWithRouteOwners([first], resolveFixtureCanton);
    const ambiguous = selectActiveJobDetailInventoryWithRouteOwners([first, second], resolveFixtureCanton);
    const route = activeJobPathOwnerKey('TI', 'it', ambiguous.jobs[0].slug);

    expect(alone.jobs).toHaveLength(1);
    expect(alone.routeOwners.get(activeJobPathOwnerKey('TI', 'it', alone.jobs[0].slug))).toBe(alone.jobs[0]);
    expect(ambiguous.jobs).toHaveLength(2);
    expect(ambiguous.jobs[0].id).toBe(ambiguous.jobs[1].id);
    expect(ambiguous.routeOwners.get(route)).toBeNull();
    expect(selectEmployerProfileInventory([first, second], resolveFixtureCanton)).toEqual([]);
  });

  it('chooses the newest eligible stable-ID survivor before deriving employer facts', () => {
    const older = {
      ...job('shared-employer-id', 'TI', 'Bellinzona'),
      company: 'Old Employer Name',
      companyKey: 'old-employer-key',
      title: 'Older title',
      datePosted: daysAgo(12),
    };
    const newer = {
      ...job('shared-employer-id', 'ZH', 'Zürich'),
      company: 'Current Employer Name',
      companyKey: 'current-employer-key',
      title: 'Current title',
      datePosted: daysAgo(1),
    };

    const selected = selectEmployerProfileInventory([older, newer], resolveFixtureCanton);

    expect(selected).toEqual([newer]);
    const grouped = groupJobsByEmployerSlug(selected);
    const [slug] = grouped.keys();
    const group = grouped.get(slug);
    expect(group).toEqual([newer]);
    const facts = deriveEmployerProfileFacts(slug, group, {
      salarySummary: () => ({ medianChf: 90_000, sampleCount: 1 }),
      trend: null,
    });
    expect(facts).toMatchObject({
      name: 'Current Employer Name',
      companyKey: 'current-employer-key',
      cantons: [{ name: 'ZH', count: 1 }],
      cities: [{ name: 'Zürich', count: 1 }],
    });
  });

  it('does not count jobs that the shared active-detail source-text gate cannot advertise', () => {
    const active = job('active', 'TI', 'Lugano');
    const thin = { ...job('thin', 'TI', 'Locarno'), description: 'Poche parole.' };
    expect(selectEmployerProfileInventory([active, thin], resolveFixtureCanton)).toEqual([active]);
  });

  it('does not revive an older indexable duplicate when the stable-ID winner is too thin', () => {
    const older = {
      ...job('same-posting', 'TI', 'Lugano'),
      datePosted: daysAgo(8),
    };
    const newer = {
      ...job('same-posting', 'ZH', 'Zürich'),
      description: 'Poche parole.',
      datePosted: daysAgo(1),
    };

    expect(selectEmployerProfileInventory([older, newer], resolveFixtureCanton)).toEqual([]);
  });

  it('selects the durable winner when listings collide in every locale route tuple', () => {
    const older = {
      ...job('route-owner-older', 'TI', 'Lugano'),
      slug: 'shared-route-owner',
      datePosted: daysAgo(8),
    };
    const newer = {
      ...job('route-owner-newer', 'TI', 'Lugano'),
      slug: 'shared-route-owner',
      datePosted: daysAgo(1),
    };

    expect(selectEmployerProfileInventory([older, newer], resolveFixtureCanton)).toEqual([newer]);
  });

  it('keeps a posting in the locales where it owns the detail route after a one-locale collision', () => {
    const localeOwner = {
      ...job('locale-owner', 'TI', 'Lugano'),
      slug: 'shared-profile-route',
      datePosted: daysAgo(12),
    };
    const englishRouteOwner = {
      ...job('english-route-owner', 'TI', 'Zürich'),
      slug: 'english-route-rival',
      slugByLocale: { en: 'shared-profile-route' },
      datePosted: daysAgo(1),
    };
    const selected = selectEmployerProfileInventory([localeOwner, englishRouteOwner], resolveFixtureCanton);
    const selection = selectEmployerProfileInventoryWithRouteOwners(
      [localeOwner, englishRouteOwner],
      resolveFixtureCanton,
    );
    const normalizedLocaleOwner = selection.jobs.find((candidate) => candidate.id === localeOwner.id);
    const normalizedEnglishRouteOwner = selection.jobs.find((candidate) => candidate.id === englishRouteOwner.id);
    if (!normalizedLocaleOwner || !normalizedEnglishRouteOwner) {
      throw new Error('both route candidates must remain in the profile union');
    }

    expect(selected.map((candidate) => candidate.id)).toEqual([
      'english-route-owner',
      'locale-owner',
    ]);
    expect(isEmployerProfileLocaleRouteOwner(
      normalizedLocaleOwner,
      'it',
      resolveFixtureCanton,
      selection.routeOwners,
    )).toBe(true);
    expect(isEmployerProfileLocaleRouteOwner(
      normalizedLocaleOwner,
      'en',
      resolveFixtureCanton,
      selection.routeOwners,
    )).toBe(false);
    expect(isEmployerProfileLocaleRouteOwner(
      normalizedEnglishRouteOwner,
      'en',
      resolveFixtureCanton,
      selection.routeOwners,
    )).toBe(true);
  });
});
