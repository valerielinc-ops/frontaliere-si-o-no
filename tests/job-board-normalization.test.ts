import { describe, expect, it } from 'vitest';
import { normalizeIncomingJob } from '../components/community/JobBoard';
import { dedupeJobsForListing } from '../components/community/JobBoard';
import { buildLocaleJob, buildLocaleJobSlim, buildSlimSeed } from '../build-plugins/shared/slimJobIndex';
import { parseFoglioUfficialeTiPublication } from '../scripts/lib/foglio-ufficiale-ti-job-parser.mjs';
import { resolveJobActionDestination } from '../services/jobApplicationDestination';
import { normalizeListingIdentity } from '../services/jobBoardInventory';
import { hasReliableListingIdentity } from '../scripts/lib/listing-inventory-identity.mjs';

describe('Foglio notices from the crawler to the button', () => {
  const NOW = new Date('2026-12-28T12:00:00.000Z');
  const crawled = (id: string, deadline: string) => {
    const { job } = parseFoglioUfficialeTiPublication({
      meta: {
        id, publicationDate: '2026-12-20T08:00:00.000+01:00', expirationDate: '2027-02-28T23:59:59.000+01:00',
        publicationState: 'PUBLISHED', rubric: 'AI-TI', subRubric: 'AI-TI20', language: 'it', publicationNumber: '1/2026',
        registrationOffice: { displayName: 'Etichetta metadati non usata' },
        title: { it: 'Assunzione di personale', en: 'Personnel recruitment' },
      },
      content: {
        deadlineApplicationDocuments: deadline,
        deliveryOfApplication: { selectType: 'electronically' },
        jobPercentage: '80–100%',
        jobAdvertisement: 'Il municipio cerca una persona per il servizio pubblico, con attività amministrative e di supporto agli uffici comunali. '.repeat(6),
        jobInformation: 'Operatore tecnico comunale',
        registrationOffice: 'Ufficio di prova\nVia della Prova 1\n6500 Bellinzona',
        informationMunicipality: { town: 'Bellinzona', swissZipCode: '6500' },
        url: '',
      },
    }, { now: NOW });
    expect(job).toBeTruthy();
    return job as Record<string, unknown>;
  };

  it.each([
    ['Minusio', 'a79965aa-d316-40f9-8e72-d7d4f634c483', '22.01.2027', {
      kind: 'application',
      href: 'https://concorsi.minusio.ch/index.php?MasterId=g1_10615&id_item=10615&lng=1&node=617&rif=0c8a3fb56e',
    }],
    ['Lugano', '62c70723-4780-4a22-b949-a178c7e714b9', '04.01.2027', {
      kind: 'official-portal',
      href: 'https://egov.lugano.ch/it/services/3/candidatura-online',
    }],
  ])('keeps the reviewed destination of %s through every serialized shape', (_name, id, deadline, destination) => {
    const job = crawled(id, deadline);
    const written = JSON.parse(JSON.stringify(job));
    const shapes = {
      full: written,
      seed: JSON.parse(JSON.stringify(buildSlimSeed(written, 'it'))),
      index: JSON.parse(JSON.stringify(buildLocaleJobSlim(buildLocaleJob(written, 'it')))),
    };
    for (const [shape, value] of Object.entries(shapes)) {
      const listing = normalizeIncomingJob(value);
      expect(listing.externalId, shape).toBe(id);
      expect(resolveJobActionDestination(listing, '', NOW), shape).toEqual(destination);
    }
  });
});

describe('normalizeIncomingJob source provenance', () => {
  it('preserves source JobPosting fields for the selected-job SPA schema', () => {
    const job = normalizeIncomingJob({
      id: 'source-fields',
      title: 'Source job',
      description: 'Source description',
      company: 'Example SA',
      location: 'Lugano',
      canton: 'TI',
      contract: 'full-time',
      employmentType: 'FULL_TIME',
      contractType: 'full-time',
      validThrough: '2030-01-01',
      deadline: '2030-01-01',
      externalId: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
      officialApplicationEvidenceId: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
      officialNoticeApplicationDelivery: 'electronically',
    });

    expect(job).toMatchObject({
      employmentType: 'FULL_TIME',
      contractType: 'full-time',
      validThrough: '2030-01-01',
      deadline: '2030-01-01',
      externalId: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
      officialApplicationEvidenceId: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
      officialNoticeApplicationDelivery: 'electronically',
    });
  });

  it('keeps ambiguous identity proof through the normalized object spread', () => {
    const job = normalizeIncomingJob({ title: 'Cuoco', company: 'Acme' });

    expect(job.id).toMatch(/^listing-[a-f0-9]{64}$/);
    expect(job.slug).toBe('cuoco-acme-ticino');
    expect(hasReliableListingIdentity(job)).toBe(false);
  });

  it('persists ambiguous identity through slim-index JSON reload and SPA dedupe', () => {
    const normalizedSource = normalizeListingIdentity({ title: 'Cuoco', company: 'Acme' });
    const slimJson = JSON.stringify(buildSlimSeed(normalizedSource, 'it'));
    const reloaded = JSON.parse(slimJson) as Record<string, unknown>;
    const first = normalizeIncomingJob(reloaded);
    const second = normalizeIncomingJob({ ...reloaded, salaryMin: 70_000 });

    expect(reloaded.listingIdentityReliable).toBe(false);
    expect(hasReliableListingIdentity(first)).toBe(false);
    expect(dedupeJobsForListing([first, second])).toEqual([first, second]);
  });
});
