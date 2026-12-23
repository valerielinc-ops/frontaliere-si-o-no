import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  aggregateHealthFacilityJobs,
  _resetHealthFacilityJobsAggregateCache,
} from '../../build-plugins/healthFacilitiesJobsAggregate';
import {
  buildHealthFacilityPath,
  buildHealthFacilitySectionPath,
  getHealthFacility,
  HEALTH_FACILITY_LOCALES,
} from '../../build-plugins/healthFacilitiesData';
import { emitHealthFacilityPages, renderFacilityPage } from '../../build-plugins/healthFacilitiesPlugin';
import { buildCanonicalJobDetailPath } from '../../build-plugins/shared/jobDetailPath';
import { releaseJobsJson } from '../../build-plugins/shared/loadJobsJson';

const tempRoots: string[] = [];

function fixtureRoot(jobCount: number): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'health-facility-jobs-'));
  tempRoots.push(root);
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const jobs = Array.from({ length: jobCount }, (_, index) => ({
    id: `usz-fixture-${index + 1}`,
    slug: `usz-fixture-job-${index + 1}`,
    title: `Pflegefachperson USZ ${index + 1}`,
    company: 'Universitätsspital Zürich (USZ)',
    companyKey: 'usz',
    canton: 'ZH',
    addressLocality: 'Zürich',
    contract: 'full-time',
    postedDate: '2026-09-01T00:00:00.000Z',
    firstSeenAt: '2026-09-01T00:00:00.000Z',
    url: `https://example.test/usz-${index + 1}`,
  }));
  fs.writeFileSync(path.join(root, 'data', 'jobs.json'), JSON.stringify(jobs));
  return root;
}

afterEach(() => {
  _resetHealthFacilityJobsAggregateCache();
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('health-facility visible inventory', () => {
  it('emits every localised section root and lists it in the health sitemap', async () => {
    const root = fixtureRoot(8);
    const distDir = path.join(root, 'dist');
    fs.mkdirSync(distDir, { recursive: true });

    const result = await emitHealthFacilityPages({ rootDir: root, distDir });
    expect(result.hubPagesWritten).toBe(HEALTH_FACILITY_LOCALES.length);

    const sitemap = fs.readFileSync(path.join(distDir, 'sitemap-health-facilities.xml'), 'utf8');
    for (const locale of HEALTH_FACILITY_LOCALES) {
      const rootPath = buildHealthFacilitySectionPath(locale);
      const rootFile = path.join(distDir, rootPath.replace(/^\/+/, ''), 'index.html');
      expect(fs.existsSync(rootFile), rootPath).toBe(true);
      const html = fs.readFileSync(rootFile, 'utf8');
      expect(html).toContain(`data-health-facility-directory`);
      expect(html).toContain(buildHealthFacilityPath(locale, 'usz'));
      expect(html).toContain(`href="https://frontaliereticino.ch${rootPath}"`);
      expect(sitemap).toContain(`<loc>https://frontaliereticino.ch${rootPath}</loc>`);
    }
  });

  it('keeps all valid live jobs while bounding only the schema projection', () => {
    const root = fixtureRoot(8);
    const snapshot = aggregateHealthFacilityJobs(root, Date.parse('2026-09-14T00:00:00.000Z')).get('usz');

    expect(snapshot).toBeDefined();
    expect(snapshot?.liveCount).toBe(8);
    expect(snapshot?.jobs).toHaveLength(8);
    expect(snapshot?.featured).toHaveLength(6);
    expect(new Set(snapshot?.jobs.map((job) => job.id)).size).toBe(8);
  });

  it('releases the corpus once the snapshots are built, and keeps serving them', () => {
    const root = fixtureRoot(8);
    const now = Date.parse('2026-09-14T00:00:00.000Z');
    const snapshots = aggregateHealthFacilityJobs(root, now);

    // false: nothing was cached any more.
    expect(releaseJobsJson(root)).toBe(false);
    fs.rmSync(path.join(root, 'data', 'jobs.json'));
    expect(aggregateHealthFacilityJobs(root, now)).toBe(snapshots);
    expect(snapshots.get('usz')?.jobs).toHaveLength(8);
  });

  it('excludes expired and retired facility inventory before counting, while retaining an eligible same-id survivor', () => {
    const root = fixtureRoot(0);
    const live = {
      id: 'usz-survivor',
      slug: 'usz-survivor',
      title: 'Pflegefachperson USZ',
      company: 'Universitätsspital Zürich (USZ)',
      companyKey: 'usz',
      canton: 'ZH',
      addressLocality: 'Zürich',
      contract: 'full-time',
      postedDate: '2026-09-01T00:00:00.000Z',
      firstSeenAt: '2026-09-01T00:00:00.000Z',
      url: 'https://example.test/usz-survivor',
    };
    fs.writeFileSync(path.join(root, 'data', 'jobs.json'), JSON.stringify([
      { ...live, expiredAt: 'archived' },
      {
        ...live,
        id: 'usz-retired',
        sourceIdentity: 'url:https://www.air-zermatt.ch/en/service/vacancies/paramedic-with-some-airport-duty-100-571',
      },
      live,
      { ...live, title: 'Duplicate live record' },
    ]));

    const snapshot = aggregateHealthFacilityJobs(root, Date.parse('2026-09-14T00:00:00.000Z')).get('usz');
    expect(snapshot?.liveCount).toBe(1);
    expect(snapshot?.jobs).toHaveLength(1);
    expect(snapshot?.jobs[0].title).toBe('Pflegefachperson USZ');
  });

  it('renders the complete list and keeps in-feed ads on the shared cadence', () => {
    const root = fixtureRoot(8);
    const facility = getHealthFacility('usz');
    const snapshot = aggregateHealthFacilityJobs(root, Date.parse('2026-09-14T00:00:00.000Z')).get('usz');
    if (!facility || !snapshot) throw new Error('USZ fixture did not aggregate');

    const { html } = renderFacilityPage('it', facility, snapshot, '2026-09-14', root);
    expect((html.match(/<article /g) || []).length).toBe(8);
    expect((html.match(/class="ft-infeed-ad/g) || []).length).toBe(2);
    expect(html).not.toContain('"@type":"JobPosting"');
    expect(html).toContain('"@type":"ItemList"');
    expect((html.match(/"@type":"WebPage"/g) || []).length).toBe(6);
  });

  it.each(['en', 'de', 'fr'] as const)(
    'uses the master fallback in the visible card and ItemList URL when %s slug is missing or blank',
    (locale) => {
      const root = fixtureRoot(8);
      const facility = getHealthFacility('usz');
      const snapshot = aggregateHealthFacilityJobs(root, Date.parse('2026-09-14T00:00:00.000Z')).get('usz');
      if (!facility || !snapshot) throw new Error('USZ fixture did not aggregate');

      const masterSlug = 'master-health-facility-job';
      for (const slugByLocale of [{}, { [locale]: '   ' }]) {
        const target = { ...snapshot.jobs[0], slug: masterSlug, slugByLocale };
        const result = renderFacilityPage(
          locale,
          facility,
          { ...snapshot, jobs: [target], featured: [target] },
          '2026-09-14',
          root,
        );
        const expectedPath = buildCanonicalJobDetailPath(locale, 'ZH', masterSlug);
        expect(result.html.split(expectedPath)).toHaveLength(3);
      }
    },
  );

  it('keeps long facility titles distinct after the metadata cap', () => {
    const root = fixtureRoot(8);
    const facility = getHealthFacility('usz');
    const snapshot = aggregateHealthFacilityJobs(root, Date.parse('2026-09-14T00:00:00.000Z')).get('usz');
    if (!facility || !snapshot) throw new Error('USZ fixture did not aggregate');

    // The source names differ only after the 66-character SERP budget. The
    // route-derived token must survive the metadata-only cap, while the
    // visible H1/body/schema keep their complete source names.
    const prefix = 'N'.repeat(70);
    const first = renderFacilityPage(
      'it',
      { ...facility, slug: 'fixture-long-facility-a', name: `${prefix}A` },
      snapshot,
      '2026-09-14',
      root,
    ).html;
    const second = renderFacilityPage(
      'it',
      { ...facility, slug: 'fixture-long-facility-b', name: `${prefix}B` },
      snapshot,
      '2026-09-14',
      root,
    ).html;
    const title = (html: string): string => html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';

    const firstTitle = title(first);
    const secondTitle = title(second);
    expect(firstTitle.length).toBeLessThanOrEqual(66);
    expect(secondTitle.length).toBeLessThanOrEqual(66);
    expect(firstTitle).not.toBe(secondTitle);
    expect(first).toContain(`${prefix}A`);
    expect(second).toContain(`${prefix}B`);
  });

  it('caps facility titles after HTML escaping metadata names', () => {
    const root = fixtureRoot(8);
    const facility = getHealthFacility('usz');
    const snapshot = aggregateHealthFacilityJobs(root, Date.parse('2026-09-14T00:00:00.000Z')).get('usz');
    if (!facility || !snapshot) throw new Error('USZ fixture did not aggregate');

    const html = renderFacilityPage(
      'it',
      {
        ...facility,
        slug: 'fixture-escaped-facility',
        name: `${'N'.repeat(70)} &A<Z>\"`,
      },
      snapshot,
      '2026-09-14',
      root,
    ).html;
    const title = html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';

    // This is the serialized title seen by the crawler: & becomes &amp; and
    // the other reserved characters expand as well.
    expect(title.length).toBeLessThanOrEqual(66);
  });

  it('keeps a production-sized complete facility inventory with its ad contract', () => {
    const root = fixtureRoot(411);
    const facility = getHealthFacility('usz');
    const snapshot = aggregateHealthFacilityJobs(root, Date.parse('2026-09-14T00:00:00.000Z')).get('usz');
    if (!facility || !snapshot) throw new Error('USZ fixture did not aggregate');

    const { html } = renderFacilityPage('it', facility, snapshot, '2026-09-14', root);
    expect((html.match(/<article /g) || []).length).toBe(411);
    expect((html.match(/class="ft-infeed-ad/g) || []).length).toBe(12);
  });
});
