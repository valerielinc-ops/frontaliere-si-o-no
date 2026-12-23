/**
 * `sameAs` says «this organization IS that site»: for an employer it must be
 * the employer's own website, for the site it must be written once per page.
 */
import { describe, expect, it } from 'vitest';
import { buildCompanyOrganization, employerWebsite } from '../build-plugins/shared/jobPostingSchema';
import { definesSiteOrganization } from '../build-plugins/staticPagesPlugin';
import { ORGANIZATION_ID, ORGANIZATION_LD, ORGANIZATION_LD_JSON } from '../services/seo/organizationLd';

describe('employer website', () => {
  it.each([
    ['coop.ch', 'https://coop.ch'],
    ['https://www.usz.ch', 'https://www.usz.ch'],
    ['https://www.www.bkd.apps.be.ch', 'https://www.bkd.apps.be.ch'],
    ['https://www.job-room.ch', undefined],
    ['https://www.jobs.ch/de/firmen/123/', undefined],
    ['acme.wd3.myworkdayjobs.com', undefined],
    ['https://frontaliereticino.ch', undefined],
    ['https://www.frontaliereticino.ch/', undefined],
    ['non un indirizzo', undefined],
    ['', undefined],
    [null, undefined],
  ])('%s → %s', (raw, expected) => {
    expect(employerWebsite(raw)).toBe(expected);
  });

  it('an ad read on a job board claims no website, one with the employer domain does', () => {
    const job = { id: '1', slug: 'x', title: 'x', company: 'Adecco' };
    const build = (extra: object) => buildCompanyOrganization({ ...job, ...extra } as never, { locale: 'it' });
    expect(build({ companyWebsite: 'https://www.job-room.ch', companyDomain: 'job-room.ch' })).not.toHaveProperty('sameAs');
    expect(build({ companyWebsite: 'https://frontaliereticino.ch' })).not.toHaveProperty('sameAs');
    expect(build({ companyWebsite: 'https://www.job-room.ch', companyDomain: 'adecco.ch' }).sameAs).toBe('https://adecco.ch');
  });
});

describe('one site organization per page', () => {
  const join = (...docs: string[]) => docs.join('</script>\n <script type="application/ld+json">');
  const pointer = JSON.stringify({ '@type': 'AboutPage', mainEntity: { '@id': ORGANIZATION_ID } });

  it('a page that only points at it gets the node, one that writes it does not get a second', () => {
    expect(definesSiteOrganization(pointer)).toBe(false);
    expect(definesSiteOrganization(join(pointer, ORGANIZATION_LD_JSON))).toBe(true);
    expect(definesSiteOrganization(join(pointer, JSON.stringify({ ...ORGANIZATION_LD, foundingDate: '2024' })))).toBe(true);
    expect(definesSiteOrganization(JSON.stringify([{ '@type': 'WebPage' }, ORGANIZATION_LD]))).toBe(true);
  });

  it('a publisher embedded in an article is a reference, not the page definition', () => {
    expect(definesSiteOrganization(JSON.stringify({ '@type': 'Article', publisher: ORGANIZATION_LD }))).toBe(false);
  });
});
