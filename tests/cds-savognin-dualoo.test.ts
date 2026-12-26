import { describe, expect, it, vi } from 'vitest';
import { fetchAllCdsSavogninJobs, isTrustedDomain } from '../scripts/lib/cds-savognin-job-parser.mjs';

const portalId = 'e14e4fum';
const vacancyId = '01234567-89ab-4cde-8fab-0123456789ab';
const origin = 'https://jobs.dualoo.com';
const portalUrl = `${origin}/portal/${portalId}?lang=DE`;
const detailPath = `${portalId}/${vacancyId}/detail`;
const detailUrl = `${origin}/portal/${detailPath}`;
const listing = `
  <a href="${detailPath}?lang=DE">Test vacancy</a>
  <a href="/portal/other-tenant/${vacancyId}/detail">Other employer</a>
  <a href="https://other.example/portal/${detailPath}">Other origin</a>
  <a href="${detailPath}?lang=IT">Same vacancy, other language</a>`;

function detail(company = 'Center da Sanadad Savognin SA') {
  return `<script type="application/ld+json">${JSON.stringify({
    '@type': 'JobPosting',
    title: 'Pflegefachperson',
    url: detailUrl,
    datePosted: '2026-12-23',
    hiringOrganization: { name: company },
    jobLocation: { address: {
      addressLocality: 'Savognin',
      addressCountry: 'CH',
      postalCode: '7460',
      streetAddress: 'Stradung 52',
    } },
  })}</script>
  <div class="advertisementDescriptionText"><p>${'Wir betreuen Patienten und begleiten ihre medizinische Versorgung im Pflegealltag. '.repeat(7)}</p></div>`;
}

describe('Savognin Dualoo vacancies', () => {
  it('reads each vacancy once from the hospital tenant and validates the detail', async () => {
    const fetchPage = vi.fn(async (url: string) => url === portalUrl ? listing : detail());
    const jobs = await fetchAllCdsSavogninJobs({ fetchPage });
    expect(fetchPage.mock.calls).toEqual([[portalUrl], [`${detailUrl}?lang=DE`]]);
    expect(jobs).toEqual([expect.objectContaining({
      title: 'Pflegefachperson',
      url: detailUrl,
      applyUrl: detailUrl,
      canton: 'GR',
      postalCode: '7460',
      postedDate: '2026-12-23',
    })]);
    expect(isTrustedDomain(detailUrl)).toBe(true);
    expect(isTrustedDomain(`${origin}/portal/other-tenant/${vacancyId}/detail`)).toBe(false);
  });

  it('skips a spontaneous candidacy before reading its detail', async () => {
    const spontaneous = `${portalId}/12345678-aaaa-bbbb-cccc-0123456789ab/detail`;
    const fetchPage = vi.fn(async (url: string) => {
      if (url === portalUrl) return `${listing}<a href="${spontaneous}">Spontanbewerbung</a>`;
      if (url === `${detailUrl}?lang=DE`) return detail();
      return '<p>Apply without choosing a vacancy</p>';
    });
    await expect(fetchAllCdsSavogninJobs({ fetchPage })).resolves.toHaveLength(1);
    expect(fetchPage.mock.calls).toEqual([[portalUrl], [`${detailUrl}?lang=DE`]]);
  });

  it('uses the JobPosting for the requested detail even after a related vacancy', async () => {
    const related = detail()
      .replace(vacancyId, '12345678-aaaa-bbbb-cccc-0123456789ab')
      .replace('Pflegefachperson', 'Anderer Beruf')
      .replace('2026-12-23', '2026-12-01');
    const fetchPage = async (url: string) => url === portalUrl ? listing : related + detail();
    await expect(fetchAllCdsSavogninJobs({ fetchPage })).resolves.toEqual([
      expect.objectContaining({ title: 'Pflegefachperson', url: detailUrl, postedDate: '2026-12-23' }),
    ]);
  });

  it('rejects the snapshot if a detail can no longer be attributed to the hospital', async () => {
    const fetchPage = async (url: string) => url === portalUrl ? listing : detail('Other employer');
    await expect(fetchAllCdsSavogninJobs({ fetchPage })).rejects.toThrow(/verified identity/);
  });
});
