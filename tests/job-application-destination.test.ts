import { describe, expect, it } from 'vitest';
import {
  isKnownDeadJobDestination,
  normalizeExternalJobDetailUrl,
  resolveJobActionDestination,
  resolveJobApplicationUrl,
} from '../services/jobApplicationDestination';

describe('job application destination fallback', () => {
  const foglioPublicationId = 'test-publication-1';
  const foglioNoticeUrl = `https://www.amtsblattportal.ch/api/v1/publications/${foglioPublicationId}/pdf`;
  const foglioNoticeJob = {
    id: `foglio-ufficiale-ti-${foglioPublicationId}`,
    externalId: foglioPublicationId,
    companyKey: 'foglio-ufficiale-ti',
    url: foglioNoticeUrl,
  };
  const minusioJob = {
    id: 'foglio-ufficiale-ti-a79965aa-d316-40f9-8e72-d7d4f634c483',
    externalId: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
    companyKey: 'foglio-ufficiale-ti',
    officialNoticeApplicationDelivery: 'electronically',
    validThrough: '2027-01-22T23:59:59.999Z',
    validThroughSource: 'source',
    url: 'https://www.amtsblattportal.ch/api/v1/publications/a79965aa-d316-40f9-8e72-d7d4f634c483/pdf',
    applyUrl: 'https://concorsi.minusio.ch/index.php?MasterId=g1_10615&id_item=10615&lng=1&node=617&rif=0c8a3fb56e',
  };
  const luganoJob = {
    id: 'foglio-ufficiale-ti-62c70723-4780-4a22-b949-a178c7e714b9',
    externalId: '62c70723-4780-4a22-b949-a178c7e714b9',
    companyKey: 'foglio-ufficiale-ti',
    officialNoticeApplicationDelivery: 'electronically',
    validThrough: '2027-01-04T23:59:59.999Z',
    validThroughSource: 'source',
    url: 'https://www.amtsblattportal.ch/api/v1/publications/62c70723-4780-4a22-b949-a178c7e714b9/pdf',
  };

  it.each([
    ['missing applyUrl', undefined],
    ['malformed applyUrl', 'not a url'],
    ['HTTP applyUrl', 'http://candidature.ti.ch/form'],
    ['same PDF as applyUrl', foglioNoticeUrl],
    ['same PDF with tracking params as applyUrl', `${foglioNoticeUrl}?utm_source=frontaliereticino`],
    ['another official publication PDF as applyUrl', 'https://www.amtsblattportal.ch/api/v1/publications/another-publication/pdf'],
  ])('classifies %s as an official notice, not an application handoff', (_case, applyUrl) => {
    expect(resolveJobActionDestination({ ...foglioNoticeJob, applyUrl })).toEqual({
      kind: 'official-notice',
      href: foglioNoticeUrl,
    });
  });

  it('keeps a distinct HTTPS Foglio application URL as the application action', () => {
    const applyUrl = 'https://www.ti.ch/concorsi/candidatura';
    expect(resolveJobActionDestination({ ...foglioNoticeJob, applyUrl })).toEqual({
      kind: 'application',
      href: applyUrl,
    });
  });

  it('uses the exact, unexpired Minusio destination persisted by the parser', () => {
    expect(resolveJobActionDestination(minusioJob, '', new Date('2026-12-28T12:00:00.000Z'))).toEqual({
      kind: 'application',
      href: 'https://concorsi.minusio.ch/index.php?MasterId=g1_10615&id_item=10615&lng=1&node=617&rif=0c8a3fb56e',
    });
  });

  it('keeps the Minusio notice when its registered direct destination is missing', () => {
    const { applyUrl, ...incompleteJob } = minusioJob;
    expect(resolveJobActionDestination(incompleteJob, '', new Date('2026-12-28T12:00:00.000Z'))).toEqual({
      kind: 'official-notice',
      href: minusioJob.url,
    });
  });

  it('keeps Lugano’s general application service as an official portal, outside direct application flow', () => {
    expect(resolveJobActionDestination(luganoJob, '', new Date('2026-12-28T12:00:00.000Z'))).toEqual({
      kind: 'official-portal',
      href: 'https://egov.lugano.ch/it/services/3/candidatura-online',
    });
  });

  it('expires the registered portal action with the exact source deadline', () => {
    expect(resolveJobActionDestination(luganoJob, '', new Date('2027-01-05T00:00:00.000Z'))).toEqual({
      kind: 'official-notice',
      href: luganoJob.url,
    });
  });

  it.each([
    ['past source deadline', { validThrough: '2027-01-22T23:59:59.999Z' }, new Date('2027-01-23T00:00:00.000Z')],
    ['changed source deadline', { deadline: '2027-01-23' }, new Date('2026-12-28T12:00:00.000Z')],
    ['changed publication identity', { externalId: 'another-publication' }, new Date('2026-12-28T12:00:00.000Z')],
    ['changed id with persisted provenance', {
      id: 'unrelated-record',
      officialApplicationEvidenceId: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
    }, new Date('2026-12-28T12:00:00.000Z')],
  ])('does not revive the serialized Minusio override after %s', (_case, changes, now) => {
    expect(resolveJobActionDestination({ ...minusioJob, ...changes }, '', now)).toEqual({
      kind: 'official-notice',
      href: minusioJob.url,
    });
  });

  it('keeps a registered target fail-closed when its provenance marker is present but identity is stale', () => {
    expect(resolveJobActionDestination({
      ...minusioJob,
      officialApplicationEvidenceId: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
      externalId: 'different-publication',
      applyUrl: 'https://careers.example.test/apply',
    })).toEqual({ kind: 'official-notice', href: minusioJob.url });
  });

  it('does not route an unknown evidence marker or unmatched identity to an unsafe source or fallback', () => {
    expect(resolveJobActionDestination({
      ...minusioJob,
      id: 'unrelated-record',
      externalId: 'unrelated-publication',
      officialApplicationEvidenceId: 'unknown-registered-id',
      url: 'javascript:alert(1)',
    }, 'javascript:alert(2)')).toEqual({ kind: 'official-notice', href: '' });
  });

  it('does not use registered evidence when its source deadline changes', () => {
    expect(resolveJobActionDestination({
      ...luganoJob,
      validThrough: '2027-01-05T23:59:59.999Z',
    }, '', new Date('2026-12-28T12:00:00.000Z'))).toEqual({
      kind: 'official-notice',
      href: luganoJob.url,
    });
  });

  it('keeps explicit writing delivery on the notice even when a URL is present', () => {
    expect(resolveJobActionDestination({
      ...foglioNoticeJob,
      officialNoticeApplicationDelivery: 'writing',
      applyUrl: 'https://www.ti.ch/concorsi/candidatura',
    })).toEqual({ kind: 'official-notice', href: foglioNoticeUrl });
  });

  it('does not call a dead ATS candidate an application when resolution falls back to the notice', () => {
    const applyUrl = 'https://fa-eqai-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/job/6436';
    expect(resolveJobApplicationUrl({ ...foglioNoticeJob, applyUrl })).toBe(foglioNoticeUrl);
    expect(resolveJobActionDestination({ ...foglioNoticeJob, applyUrl })).toEqual({
      kind: 'official-notice',
      href: foglioNoticeUrl,
    });
  });

  it('preserves the existing fallback for non-Foglio jobs', () => {
    const url = 'https://careers.example.test/job/123';
    expect(resolveJobActionDestination({ companyKey: 'example', url })).toEqual({
      kind: 'application',
      href: url,
    });
  });

  it('requires the exact Foglio key and matching ID/PDF identity', () => {
    expect(resolveJobActionDestination({
      ...foglioNoticeJob,
      companyKey: 'other-employer',
    }).kind).toBe('application');
    expect(resolveJobActionDestination({
      ...foglioNoticeJob,
      externalId: 'other-publication',
    }).kind).toBe('application');
    expect(resolveJobActionDestination({
      ...foglioNoticeJob,
      id: 'unrelated-record',
    }).kind).toBe('application');
    expect(resolveJobActionDestination({
      ...minusioJob,
      externalId: 'other-publication',
    })).toEqual({ kind: 'official-notice', href: minusioJob.url });
  });

  it('moves EFG off the retired Oracle tenant', () => {
    const url = 'https://fa-eqai-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/job/6436';
    expect(isKnownDeadJobDestination(url)).toBe(true);
    expect(resolveJobApplicationUrl({ companyKey: 'efg-international', url })).toBe(
      'https://www.efginternational.com/us/about/careers',
    );
  });

  it('covers alternate EFG Oracle hostnames for the same employer', () => {
    expect(resolveJobApplicationUrl({
      companyKey: 'efg-international',
      url: 'https://efginternational.fa.em2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/job/12345',
    })).toBe('https://www.efginternational.com/us/about/careers');
  });

  it('moves UBP off the retired Oracle tenant', () => {
    const url = 'https://iaadtu.fa.ocs.oraclecloud.eu/hcmUI/CandidateExperience/en/sites/CX_1/job/383';
    expect(resolveJobApplicationUrl({ companyKey: 'ubp', applyUrl: url, url })).toBe(
      'https://www.ubp.com/en/about-us/careers/experienced-professionals',
    );
  });

  it('keeps Marriott on its live employer detail page', () => {
    const sourceUrl = 'https://careers.marriott.com/welcome-agent-intern-w-verbier/job/P1-6838759-0';
    const staleApplyUrl = 'https://ejwl.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/MI_CS_1/job/26115301/apply/email';
    expect(resolveJobApplicationUrl({ companyKey: 'marriott', url: sourceUrl, applyUrl: staleApplyUrl })).toBe(sourceUrl);
  });

  it('treats any Marriott Oracle candidate URL as stale when the detail page is live', () => {
    const sourceUrl = 'https://careers.marriott.com/welcome-agent-intern-w-verbier/job/P1-6838759-0';
    expect(resolveJobApplicationUrl({
      companyKey: 'marriott',
      url: sourceUrl,
      applyUrl: 'https://another.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/MI_CS_1/job/26115301/apply/email',
    })).toBe(sourceUrl);
  });

  it('does not replace a healthy direct application URL', () => {
    const url = 'https://careers.example.com/jobs/123/apply';
    expect(resolveJobApplicationUrl({ applyUrl: url, url: 'https://careers.example.com/jobs/123' })).toBe(url);
  });

  it('normalizes the verified Hermes job-detail route and keeps tracking params', () => {
    expect(resolveJobApplicationUrl({
      applyUrl: 'https://talents.hermes.com/en/sites/CX/jobs/23993/?utm_source=frontaliereticino&utm_campaign=job-board',
    })).toBe('https://talents.hermes.com/en/sites/CX/job/23993?utm_source=frontaliereticino&utm_campaign=job-board');
  });

  it('normalizes the Hermes source URL when no separate apply URL exists', () => {
    expect(resolveJobApplicationUrl({
      url: 'https://talents.hermes.com/en/sites/CX/jobs/23993/?utm_source=frontaliereticino&utm_campaign=job-board',
    })).toBe('https://talents.hermes.com/en/sites/CX/job/23993?utm_source=frontaliereticino&utm_campaign=job-board');
  });

  it('leaves unrelated external URL shapes unchanged', () => {
    const urls = [
      'https://talents.hermes.com/en/sites/CX/job/23993',
      'https://careers.example.com/jobs/23993/',
      'https://careers.example.com/en/sites/CX/jobs/store-manager-23993/',
      'https://careers.example.com/en/sites/CX/jobs/',
    ];
    for (const url of urls) {
      expect(resolveJobApplicationUrl({ applyUrl: url })).toBe(url);
    }

    const unrelatedAtsUrl = 'https://other.example/sites/acme/jobs/123?utm_source=x';
    expect(normalizeExternalJobDetailUrl(unrelatedAtsUrl)).toBe(unrelatedAtsUrl);
    expect(resolveJobApplicationUrl({ applyUrl: unrelatedAtsUrl })).toBe(unrelatedAtsUrl);
  });
});
