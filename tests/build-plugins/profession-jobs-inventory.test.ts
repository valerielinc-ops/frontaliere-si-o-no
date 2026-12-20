import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  aggregateProfessionJobs,
  aggregateProfessionJobsByCanton,
  aggregateProfessionJobsByCity,
  _resetProfessionJobsAggregateCache,
} from '../../build-plugins/professionJobsAggregate';
import { renderProfessionFeaturedJobsForTest } from '../../build-plugins/professionLandingsPlugin';

describe('profession landing live inventory', () => {
  it('projects every matching Ticino opening and lets the renderer interleave ads', () => {
    const root = mkdtempSync(join(tmpdir(), 'profession-jobs-inventory-'));
    const now = Date.now();
    const jobs = Array.from({ length: 7 }, (_, index) => ({
      id: `engineer-${index + 1}`,
      slug: `engineer-${index + 1}`,
      title: `Software Engineer ${index + 1}`,
      titleByLocale: { en: `Software Engineer ${index + 1}` },
      company: 'Example SA',
      companyKey: 'example-sa',
      companyDomain: 'example.ch',
      canton: 'TI',
      addressLocality: 'Lugano',
      employmentType: 'FULL_TIME',
      postedDate: new Date(now - index * 86_400_000).toISOString(),
      datePosted: new Date(now - index * 86_400_000).toISOString(),
      featured: index === 0,
    }));
    const retiredUrl = 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571';
    const expiredDuplicate = { ...jobs[0], expiredAt: 'expired-by-archive' };
    const retiredDuplicate = { ...jobs[0], sourceUrl: retiredUrl };
    const duplicateLiveRoute = { ...jobs[0], slug: 'older-route-for-same-job' };

    mkdirSync(join(root, 'data'), { recursive: true });
    writeFileSync(
      join(root, 'data', 'jobs.json'),
      JSON.stringify([expiredDuplicate, retiredDuplicate, ...jobs, duplicateLiveRoute]),
    );

    try {
      const snapshot = aggregateProfessionJobs(root, now).ingegnere;

      expect(snapshot.liveCount).toBe(7);
      expect(snapshot.jobs).toHaveLength(7);
      expect(snapshot.featured).toHaveLength(3);
      expect(aggregateProfessionJobsByCanton(root, now).TI.ingegnere.liveCount).toBe(7);
      expect(aggregateProfessionJobsByCity(root, now).lugano.ingegnere.liveCount).toBe(7);
      const html = renderProfessionFeaturedJobsForTest('ingegnere', 'en', snapshot);
      expect(html.match(/<article class="jc-card/g)).toHaveLength(7);
      expect(html.match(/class="adsbygoogle"/g)).toHaveLength(2);
    } finally {
      _resetProfessionJobsAggregateCache();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

it('counts canonical Swiss service titles for the waiter profession', () => {
  const root = mkdtempSync(join(tmpdir(), 'profession-service-titles-'));
  const now = Date.now();
  const jobs = [
    { title: 'Servicefachperson' },
    { title: 'Service-Mitarbeiter:in' },
    { title: 'Employé de service civil' },
    { title: 'Serveurs et stockage' },
    { title: 'Serveurs et réseaux' },
    { title: 'Serveurs et networking' },
    { title: "Serveur d'applications" },
    { title: 'Serveur d’application' },
    { title: 'Mitarbeiter im Service Desk' },
    { title: 'IT Specialist', titleByLocale: { fr: 'Serveuse' } },
  ].map((job, index) => ({
    ...job,
    id: `job-${index}`,
    slug: `job-${index}`,
    company: 'Example SA',
    canton: 'TI',
    datePosted: new Date(now).toISOString(),
  }));

  try {
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'data', 'jobs.json'), JSON.stringify(jobs));
    expect(aggregateProfessionJobs(root, now).cameriere.liveCount).toBe(2);
  } finally {
    _resetProfessionJobsAggregateCache();
    rmSync(root, { recursive: true, force: true });
  }
});
