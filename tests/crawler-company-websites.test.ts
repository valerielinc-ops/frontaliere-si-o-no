import { describe, expect, it } from 'vitest';
import companies from '../data/crawler-companies-auto.json';
import { buildCompanyOrganization } from '../build-plugins/shared/jobPostingSchema';
import { resolveCompanyLogoUrl, resolveCompanyWebsiteHost } from '../services/jobDataNormalization';
import { buildCompanyWebsiteTargets } from '../scripts/audit-company-website-reachability.mjs';
import { domainCandidates } from '../scripts/lib/company-logo-acquisition.mjs';
import { registryCompanyWebsite } from '../scripts/lib/crawler-company-identity.mjs';
import { isAsanaSpitalJob } from '../scripts/lib/asana-spital-job-parser.mjs';
import { isGzDielsdorfJob } from '../scripts/lib/gz-dielsdorf-job-parser.mjs';

describe('siti del registro crawler', () => {
  it.each([
    ['asana-spital', 'asana-gruppe.ch', undefined],
    ['badrutts-palace', 'badruttscareers.com', 'https://badruttspalace.com/'],
    ['brack-alltron', 'brack.ch', 'https://www.brack.ch/'],
    ['elettra-1938', 'elettra1938.ch', undefined],
    ['gz-dielsdorf', 'gz-dielsdorf.ch', 'https://gzdielsdorf.ch/'],
    ['institution-lavigny', 'ilavigny.ch', 'https://www.ilavigny.ch/'],
    ['ksml', 'bkd.apps.be.ch', 'https://www.bkd.apps.be.ch/ksml/'],
    ['tsmg', 'tsmg.co', undefined],
  ])('%s pubblica il sito verificato oppure omette il campo', (key, oldHost, website) => {
    const company = companies.find((record) => record.key === key)!;
    const previousWebsite = `https://${oldHost}`;
    expect(registryCompanyWebsite(key, oldHost, { [oldHost]: previousWebsite }, previousWebsite))
      .toBe(website ?? null);
    expect(company.website).toBe(website);
    const targets = buildCompanyWebsiteTargets([company]);
    if (website) {
      expect(targets.map(({ targetUrl }) => targetUrl)).toEqual([website]);
    } else {
      expect(company).not.toHaveProperty('website');
      expect(targets).toEqual([]);
    }

    const job = { companyKey: key, company: company.name, companyDomain: oldHost };
    const organization = buildCompanyOrganization(job as never, { locale: 'it' });
    expect(organization.name).toBe(company.name);
    expect(organization.sameAs).toBe(key === 'ksml' ? undefined : website);
    if (!website) {
      expect(resolveCompanyWebsiteHost(job)).toBe('');
      expect(resolveCompanyLogoUrl(job)).toMatch(/^\/images\/brands\//);
      expect(domainCandidates(key, { companyDomains: [oldHost] })).toEqual([]);
    }
  });

  it('riconosce gli annunci storici di Asana e Dielsdorf', () => {
    expect(isAsanaSpitalJob({ url: 'https://www.asana-gruppe.ch/jobs/1/' })).toBe(true);
    expect(isGzDielsdorfJob({ url: 'https://jobs.gz-dielsdorf.ch/1/' })).toBe(true);
    expect(isGzDielsdorfJob({ url: 'https://gz-dielsdorf.ch.example.org/1/' })).toBe(false);
  });
});
