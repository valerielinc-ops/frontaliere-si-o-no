import { describe, expect, it } from 'vitest';
import { buildJobPostingSchema } from '../build-plugins/shared/jobPostingSchema';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';
import {
  fetchAllSuedhangJobs,
  isTrustedDomain,
  parseListing,
} from '../scripts/lib/suedhang-job-parser.mjs';

const currentJobUrl = 'https://suedhang.jobportal.abaservices.ch/job-advertisement/3a65545b-9f99-823e-510b-0dd3414edcd8';

describe('Suedhang crawler', () => {
  it('accepts legacy and current Abacus listing links but rejects other hosts', () => {
    const rows = parseListing(`
      <a href="https://www.suedhang.ch/karriere/offene-stellen/pflege/">Legacy Pflege</a>
      <a class="job" href='${currentJobUrl}'><span>Fachfrau Gesundheit</span></a>
      <a href="/job-advertisement/271c262f-de56-5fca-6381-5a1d0b542c11">Psychologin</a>
      <a href="https://example.com/job-advertisement/not-suedhang">Nicht übernehmen</a>
    `);

    expect(rows).toEqual([
      {
        url: 'https://www.suedhang.ch/karriere/offene-stellen/pflege/',
        titleHint: 'Legacy Pflege',
      },
      { url: currentJobUrl, titleHint: 'Fachfrau Gesundheit' },
      {
        url: 'https://suedhang.jobportal.abaservices.ch/job-advertisement/271c262f-de56-5fca-6381-5a1d0b542c11',
        titleHint: 'Psychologin',
      },
    ]);
  });

  it('trusts only Suedhang-owned hosts', () => {
    expect(isTrustedDomain(currentJobUrl)).toBe(true);
    expect(isTrustedDomain('https://jobs.suedhang.ch/')).toBe(true);
    expect(isTrustedDomain('https://evil.jobportal.abaservices.ch/job-advertisement/x')).toBe(false);
  });
});

describe('Südhang public publication inventory', () => {
  const publication = {
    AbacusJobPortalId: '2731a016-29a4-4ccd-a2f0-ab3d93ca45f8',
    PublicationId: '3a65545b-9f99-823e-510b-0dd3414edcd8',
    PublicationUrlAbacusJobPortal: currentJobUrl,
    CompanyName: ' Klinik Südhang',
    JobTitle: 'Pflegefachperson',
    Introduction: '<p>Wir betreuen Menschen bei ihrer Therapie und arbeiten eng mit dem Pflege- und Behandlungsteam zusammen.</p>'.repeat(5),
    PlaceOfWorkCity: 'Kirchlindach',
    PlaceOfWorkZip: '3038',
    PlaceOfWorkState: 'BE',
    PlaceOfWorkCountry: 'CH',
    PublicationLanguage: 'de',
    PublicationStartDateSortkey: '2026-10-15',
    PositionLevelOfEmployment: '100',
    Designation02: '80 %',
  };

  it('publishes the proven place, body, date and URL without loading the SPA', async () => {
    const jobs = await fetchAllSuedhangJobs({ fetchInventory: async () => [publication] });
    expect(jobs).toEqual([expect.objectContaining({
      title: 'Pflegefachperson', url: currentJobUrl, canton: 'BE', location: 'Kirchlindach',
      postedDate: '2026-10-15', postingDateSource: 'reported', pensum: '80%', employmentType: 'PART_TIME',
    })]);
    expect(jobs[0].description).toContain('Wir betreuen Menschen');
  });

  it.each([
    { AbacusJobPortalId: 'other-tenant' },
    { PublicationUrlAbacusJobPortal: 'https://evil.example/job-advertisement/3a65545b-9f99-823e-510b-0dd3414edcd8' },
    { PlaceOfWorkCountry: 'DE' },
    { Introduction: '' },
  ])('rejects an incomplete or foreign row without publishing a partial snapshot (%o)', async (change) => {
    const otherId = '01234567-89ab-4cde-8fab-0123456789ab';
    const second = {
      ...publication,
      PublicationId: otherId,
      PublicationUrlAbacusJobPortal: `https://suedhang.jobportal.abaservices.ch/job-advertisement/${otherId}`,
      ...change,
    };
    await expect(fetchAllSuedhangJobs({ fetchInventory: async () => [publication, second] })).rejects.toThrow();
  });

  it('uses the public part-time workload even when the technical field is null', async () => {
    const [job] = await fetchAllSuedhangJobs({
      fetchInventory: async () => [{ ...publication, PositionLevelOfEmployment: null }],
    });
    expect(job).toMatchObject({ pensum: '80%', employmentType: 'PART_TIME' });
  });

  it.each([null, 'invalid'])('keeps unknown workload in the slice and applies the schema fallback (%s)', async (workload) => {
    const [job] = await fetchAllSuedhangJobs({
      fetchInventory: async () => [{ ...publication, PositionLevelOfEmployment: null, Designation02: workload }],
    });
    expect(job).toMatchObject({ contract: 'other', employmentType: 'OTHER' });
    expect(job).not.toHaveProperty('pensum');
    const schema = buildJobPostingSchema(job, {
      locale: 'de',
      url: 'https://frontaliereticino.ch/de/jobs-in-bern/pflegefachperson-suedhang/',
      now: new Date('2026-10-16T12:00:00.000Z'),
    });
    expect(schema.employmentType).toBe('FULL_TIME');
  });

  it('preserves both bounds and uses the shared contract classification for a negotiable range', async () => {
    const jobs = await fetchAllSuedhangJobs({
      fetchInventory: async () => [{ ...publication, Designation02: '60 - 100 % verhandelbar' }],
    });
    expect(jobs[0]).toMatchObject({ pensumMin: 60, pensumMax: 100, contract: 'full-time', employmentType: 'FULL_TIME' });
  });

  it('treats only a real empty array as an authoritative zero', async () => {
    const jobs = await fetchAllSuedhangJobs({ fetchInventory: async () => [] });
    expect(isAuthoritativeEmptySnapshot(jobs)).toBe(true);
    await expect(fetchAllSuedhangJobs({ fetchInventory: async () => ({}) })).rejects.toThrow(/non-array/);
  });
});
