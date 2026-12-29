import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ProfessionLocale } from '../../build-plugins/professionLandingsData';
import {
  aggregateProfessionJobs,
  aggregateRecentTicinoProfessionEmployerEvidence,
  selectProfessionEmployerEvidence,
  _resetProfessionJobsAggregateCache,
  type ProfessionEmployerEvidence,
} from '../../build-plugins/professionJobsAggregate';
import {
  buildProfessionLandingFaqs,
  buildProfessionLandingSections,
  formatProfessionEmployerEvidence,
  professionEmployerEvidenceStatus,
  professionEmployerMissingCity,
} from '../../build-plugins/professionLandingsCopy';
import {
  renderProfessionEmployerGridForTest,
  renderProfessionEmployerTableForTest,
} from '../../build-plugins/professionLandingsPlugin';

const roots: string[] = [];

function daysAgo(now: number, days: number): string {
  return new Date(now - days * 86_400_000).toISOString();
}

function makeRoot(jobs: readonly Record<string, unknown>[], expired: readonly Record<string, unknown>[] = []): string {
  const root = mkdtempSync(join(tmpdir(), 'profession-employer-evidence-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'data', 'jobs.json'), JSON.stringify(jobs));
  writeFileSync(join(root, 'data', 'expired-jobs.json'), JSON.stringify(expired));
  roots.push(root);
  return root;
}

function job(now: number, input: {
  id: string;
  title: string;
  company: string;
  companyKey?: string;
  city?: string;
  canton?: string;
  days?: number;
  featured?: boolean;
  slug?: string;
}): Record<string, unknown> {
  return {
    id: input.id,
    slug: input.slug ?? input.id,
    title: input.title,
    company: input.company,
    companyKey: input.companyKey,
    canton: input.canton ?? 'TI',
    location: input.city,
    addressLocality: input.city,
    datePosted: daysAgo(now, input.days ?? 1),
    postedDate: daysAgo(now, input.days ?? 1),
    postingDateSource: 'reported',
    featured: input.featured ?? false,
  };
}

afterEach(() => {
  _resetProfessionJobsAggregateCache();
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('profession employer listing evidence', () => {
  it('deduplicates active listings and keeps a city only from one of that employer’s listings', () => {
    const now = Date.now();
    const root = makeRoot([
      job(now, { id: 'alpha-lugano', title: 'Autista C', company: 'Alpha SA', companyKey: 'alpha', city: 'Lugano', days: 3 }),
      job(now, { id: 'alpha-locarno', title: 'Autista B', company: 'Alpha SA', companyKey: 'alpha', city: 'Locarno', days: 1 }),
      job(now, { id: 'alpha-locarno', title: 'Autista B', company: 'Alpha SA', companyKey: 'alpha', city: 'Bellinzona', days: 4, slug: 'duplicate-route' }),
      job(now, { id: 'beta-no-city', title: 'Autista furgone', company: 'Beta AG', city: 'Ticino' }),
    ]);

    const snapshot = aggregateProfessionJobs(root, now).autista;
    const alpha = snapshot.employerEvidence.find((row) => row.companyKey === 'alpha');
    const beta = snapshot.employerEvidence.find((row) => row.name === 'Beta AG');

    expect(snapshot.liveCount).toBe(3);
    expect(snapshot.jobs).toHaveLength(3);
    expect(alpha).toMatchObject({ count: 2, city: 'Locarno', source: 'active' });
    expect(beta).toMatchObject({ city: null, source: 'active' });
  });

  it('tells apart the employers of a shared job board and joins the ads read twice', () => {
    const now = Date.now();
    const root = makeRoot([
      job(now, { id: 'board-1', title: 'Autista C', company: 'Zeta Agenzia', companyKey: 'seco-jobroom', city: 'Locarno' }),
      job(now, { id: 'board-2', title: 'Autista B', company: 'Alpha SA', companyKey: 'seco-jobroom', city: 'Bellinzona', days: 2 }),
      job(now, { id: 'own-site', title: 'Autista bus', company: 'Alpha SA', companyKey: 'alpha', city: 'Lugano', days: 3 }),
    ]);

    const { employerEvidence } = aggregateProfessionJobs(root, now).autista;

    expect(employerEvidence.map(({ name, companyKey, city, count }) => ({ name, companyKey, city, count }))).toEqual([
      { name: 'Alpha SA', companyKey: 'alpha', city: 'Bellinzona', count: 2 },
      { name: 'Zeta Agenzia', companyKey: 'seco-jobroom', city: 'Locarno', count: 1 },
    ]);
    expect(selectProfessionEmployerEvidence(employerEvidence, [])).toHaveLength(2);
  });

  it('uses only recently expired Ticino rows, deduplicates them, and fills slots after active employers', () => {
    const now = Date.now();
    const activeRoot = makeRoot([
      job(now, { id: 'active-alpha', title: 'Autista C', company: 'Alpha SA', companyKey: 'alpha', city: 'Lugano' }),
      job(now, { id: 'active-beta', title: 'Autista B', company: 'Beta AG', city: 'Ticino' }),
    ], [
      { ...job(now, { id: 'recent-gamma', title: 'Autista C', company: 'Gamma SA', city: 'Mendrisio' }), expiredAt: daysAgo(now, 10) },
      { ...job(now, { id: 'recent-gamma', title: 'Autista C', company: 'Gamma SA', city: 'Bellinzona' }), expiredAt: daysAgo(now, 5), slug: 'duplicate-expired-route' },
      { ...job(now, { id: 'recent-beta', title: 'Autista B', company: 'Beta AG', city: 'Chiasso' }), expiredAt: daysAgo(now, 2) },
      { ...job(now, { id: 'missing-city', title: 'Autista furgone', company: 'Delta SA', city: 'Ticino' }), expiredAt: daysAgo(now, 4) },
      { ...job(now, { id: 'old-job', title: 'Autista C', company: 'Old SA', city: 'Lugano' }), expiredAt: daysAgo(now, 45) },
      { ...job(now, { id: 'future-job', title: 'Autista C', company: 'Future SA', city: 'Lugano' }), expiredAt: new Date(now + 86_400_000).toISOString() },
      { ...job(now, { id: 'outside-ti', title: 'Autista C', company: 'Zurich AG', city: 'Zürich', canton: 'ZH' }), expiredAt: daysAgo(now, 3) },
    ]);
    const active = aggregateProfessionJobs(activeRoot, now).autista.employerEvidence;
    const recent = aggregateRecentTicinoProfessionEmployerEvidence(activeRoot, ['autista'], 30, now).autista ?? [];
    const selected = selectProfessionEmployerEvidence(active, recent, 5);

    expect(recent.map((row) => row.name)).toEqual(['Beta AG', 'Delta SA', 'Gamma SA']);
    expect(recent.find((row) => row.name === 'Gamma SA')).toMatchObject({ count: 1, city: 'Bellinzona', source: 'recently-expired' });
    expect(recent.find((row) => row.name === 'Delta SA')?.city).toBeNull();
    expect(selected.map((row) => row.name)).toEqual(['Alpha SA', 'Beta AG', 'Delta SA', 'Gamma SA']);
    expect(selected.find((row) => row.name === 'Beta AG')).toMatchObject({ source: 'active', city: null });
    expect(selected.some((row) => ['Old SA', 'Future SA', 'Zurich AG'].includes(row.name))).toBe(false);
  });

  it('names no employer, active or archived, whose listing has no known canton', () => {
    const now = Date.now();
    const unknown = (id: string, company: string) => ({
      ...job(now, { id, title: 'Autista C', company }), canton: undefined, location: '', addressLocality: undefined,
    });
    const root = makeRoot([
      job(now, { id: 'known', title: 'Autista C', company: 'Alpha SA', city: 'Lugano' }),
      unknown('active-unknown', 'Unknown Active SA'),
    ], [{ ...unknown('expired-unknown', 'Unknown Expired SA'), expiredAt: daysAgo(now, 2) }]);

    expect(aggregateProfessionJobs(root, now).autista.employerEvidence?.map((row) => row.name)).toEqual(['Alpha SA']);
    expect(aggregateRecentTicinoProfessionEmployerEvidence(root, ['autista'], 30, now).autista).toEqual([]);
  });

  it('puts adjacent but distinct driver titles last without changing inventory count or order across input order', () => {
    const now = Date.now();
    const listings = [
      job(now, { id: 'primary-driver', title: 'Autista di camion', company: 'A', days: 1 }),
      job(now, { id: 'related-maestro', title: 'Maestro/a conducente', company: 'B', days: 1, featured: true }),
      job(now, { id: 'related-rullo', title: 'Autista e operatore rullo', company: 'C', days: 1, featured: true }),
    ];
    const first = aggregateProfessionJobs(makeRoot(listings), now).autista;
    _resetProfessionJobsAggregateCache();
    const reversed = aggregateProfessionJobs(makeRoot([...listings].reverse()), now).autista;

    expect(first.liveCount).toBe(3);
    expect(first.jobs).toHaveLength(3);
    expect(first.jobs?.map(({ id }) => id)).toEqual(['primary-driver', 'related-maestro', 'related-rullo']);
    expect(reversed.jobs?.map(({ id }) => id)).toEqual(first.jobs?.map(({ id }) => id));
  });

  it('keeps employer names, source labels and listing locations aligned in all four locales', () => {
    const evidence: ProfessionEmployerEvidence[] = [
      { name: 'Alpha SA', companyKey: 'alpha', city: 'Lugano', count: 2, source: 'active' },
      { name: 'Beta AG', companyKey: 'beta', city: null, count: 1, source: 'active' },
      { name: 'Gamma SA', companyKey: 'gamma', city: 'Mendrisio', count: 1, source: 'recently-expired' },
    ];
    const locales: ProfessionLocale[] = ['it', 'en', 'de', 'fr'];

    for (const locale of locales) {
      const summary = formatProfessionEmployerEvidence(locale, evidence);
      const sections = buildProfessionLandingSections(locale, 'autista', evidence);
      const employerSection = sections.find((section) => /dator|employer|arbeitgeber|employeur/i.test(section.title));
      const employerFaq = buildProfessionLandingFaqs(locale, 'autista', evidence).find((faq) =>
        /dator|employer|arbeitgeber|employeur/i.test(faq.question),
      );
      const grid = renderProfessionEmployerGridForTest('autista', locale, evidence);
      const table = renderProfessionEmployerTableForTest(locale, evidence);

      expect(employerSection?.paragraphs.join(' ')).toContain(summary);
      expect(employerFaq?.answer).toBe(summary);
      for (const name of ['Alpha SA', 'Beta AG', 'Gamma SA']) {
        expect(grid).toContain(name);
        expect(table).toContain(name);
        expect(summary).toContain(name);
      }
      expect(grid).toContain('Lugano');
      expect(table).toContain('Lugano');
      expect(grid).toContain(professionEmployerEvidenceStatus(locale, 'recently-expired'));
      expect(table).toContain(professionEmployerEvidenceStatus(locale, 'recently-expired'));
      expect(grid).toContain(professionEmployerMissingCity(locale));
      expect(table).toContain(professionEmployerMissingCity(locale));
      expect(summary).toContain('Mendrisio');
    }
  });
});
