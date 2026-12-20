import { expect, it } from 'vitest';
import { fetchAllProdynaComJobs } from '../scripts/lib/prodyna-com-job-parser.mjs';
import { extractRuntimeDetailFields } from '../scripts/lib/prospector/detail-extract.mjs';

const origin = 'https://www.prodyna.com';
const description = 'The engineer designs, builds, and supports reliable software for international customers. The role includes planning technical work, collaborating with product teams, documenting decisions, reviewing implementations, and improving operational processes. Applicants should bring practical experience, clear communication, and a strong interest in learning. The position offers a stable team, flexible working arrangements, professional development, and opportunities to contribute to projects used by customers across several industries.';

type TestCandidate = {
  title: string;
  location: string | null;
  division: string | null;
  schemaCountryCode: string;
  duplicateDivision?: boolean;
  secondDivision?: string;
  duplicateLocation?: boolean;
  secondLocation?: string;
};

const countryCodeByDivision: Record<string, string> = {
  'PRODYNA - Austria': 'AT',
  'PRODYNA - Germany': 'DE',
  'PRODYNA - Greece': 'GR',
  'PRODYNA - Serbia': 'RS',
  'PRODYNA - Switzerland': 'CH',
  'PRODYNA - UK': 'GB',
};

function detailHtml({
  url,
  title,
  location,
  division,
  schemaCountryCode,
  duplicateDivision,
  duplicateLocation,
  secondDivision,
  secondLocation,
}: TestCandidate & { url: string }) {
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    url,
    title,
    description,
    hiringOrganization: { '@type': 'Organization', name: 'PRODYNA' },
    jobLocation: {
      '@type': 'Place',
      address: {
        '@type': 'PostalAddress',
        addressLocality: location,
        addressCountry: schemaCountryCode,
      },
    },
  };
  const divisionField = division == null
    ? ''
    : `<div class="meta-item"><div class="min-width-97">Division</div><div class="dm-mono">${division}</div></div>`;
  const locationField = location == null
    ? ''
    : `<div class="meta-item"><div class="min-width-97">Location</div><div class="dm-mono">${location}</div></div>`;
  const secondDivisionField = secondDivision == null
    ? ''
    : `<div class="meta-item"><div class="min-width-97">Division</div><div class="dm-mono">${secondDivision}</div></div>`;
  const secondLocationField = secondLocation == null
    ? ''
    : `<div class="meta-item"><div class="min-width-97">Location</div><div class="dm-mono">${secondLocation}</div></div>`;
  return `<script type="application/ld+json">${JSON.stringify(schema)}</script>${divisionField}${secondDivisionField}${duplicateDivision ? divisionField : ''}${locationField}${secondLocationField}${duplicateLocation ? locationField : ''}`;
}

function xmlEscape(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;',
  })[character]);
}

function buildRuntime(candidates: TestCandidate[]) {
  const pages = new Map([[`${origin}/robots.txt`, 'User-agent: *\nAllow: /']]);
  const items = candidates.map((candidate, index) => {
    const url = `${origin}/jobs/prodyna-test-${index + 1}`;
    pages.set(url, detailHtml({ url, ...candidate }));
    return `<item><title>${xmlEscape(candidate.title || `PRODYNA role ${index + 1}`)}</title><link>${url}</link></item>`;
  });
  pages.set(`${origin}/jobs/rss.xml`, `<rss version="2.0"><channel><title>Careers</title>${items.join('')}</channel></rss>`);
  return {
    fetchImpl: async (url: string) => {
      const body = pages.get(String(url));
      return new Response(body ?? '', { status: body ? 200 : 404 });
    },
    lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    sleepImpl: async () => {},
    retries: 0,
    disableWafProxy: true,
  };
}

const swissLocations = ['Basel', 'Bern', 'Zurich'];
const foreignLocationGroups: Array<[string, Array<[string, number]>]> = [
  ['PRODYNA - Austria', [['Vienna', 5]]],
  ['PRODYNA - Germany', [
    ['Frankfurt am Main', 11], ['Dusseldorf', 10], ['Stuttgart', 9],
    ['Munich', 9], ['Hamburg', 9], ['Berlin', 9],
  ]],
  ['PRODYNA - Greece', [['Athens', 3], ['Thessaloniki', 1]]],
  ['PRODYNA - Serbia', [['Belgrade', 1]]],
  ['PRODYNA - UK', [['London', 2]]],
];

function completeSourcePopulation(): TestCandidate[] {
  const candidates: TestCandidate[] = [];
  for (let index = 0; index < 9; index += 1) {
    candidates.push({
      title: `Swiss engineer ${index + 1}`,
      location: swissLocations[index % swissLocations.length],
      division: 'PRODYNA - Switzerland',
      schemaCountryCode: 'CH',
    });
  }
  for (const [division, locationCounts] of foreignLocationGroups) {
    for (const [location, count] of locationCounts) {
      for (let index = 0; index < count; index += 1) {
        candidates.push({
          title: `Foreign engineer ${division} ${index + 1}`,
          location,
          division,
          schemaCountryCode: countryCodeByDivision[division],
        });
      }
    }
  }
  return candidates;
}

it('accepts the complete 9-Swiss / 69-foreign source population using Division and Location together', async () => {
  const jobs = await fetchAllProdynaComJobs(buildRuntime(completeSourcePopulation()));

  expect(jobs).toHaveLength(9);
  expect(jobs.map((job) => job.canton).sort()).toEqual([
    'BE', 'BE', 'BE', 'BS', 'BS', 'BS', 'ZH', 'ZH', 'ZH',
  ]);
  expect(jobs.every((job) => job.country === 'CH' && job.addressCountry === 'CH')).toBe(true);
  expect(jobs.some((job) => Object.hasOwn(job, 'sourceCountryEvidence'))).toBe(false);
});

it('reconciles a recognized structured country name with the Division ISO country', async () => {
  const candidates = completeSourcePopulation();
  const greekCandidate = candidates.find((candidate) => candidate.division === 'PRODYNA - Greece');
  if (!greekCandidate) throw new Error('expected a source-observed Greek candidate');
  greekCandidate.schemaCountryCode = 'Greece';

  const jobs = await fetchAllProdynaComJobs(buildRuntime(candidates));

  expect(jobs).toHaveLength(9);
});

it('accepts a lowercase assigned ISO-2 code for the same source country', async () => {
  const candidates = completeSourcePopulation();
  const greekCandidate = candidates.find((candidate) => candidate.division === 'PRODYNA - Greece');
  if (!greekCandidate) throw new Error('expected a source-observed Greek candidate');
  greekCandidate.schemaCountryCode = 'gr';

  const jobs = await fetchAllProdynaComJobs(buildRuntime(candidates));

  expect(jobs).toHaveLength(9);
});

it('normalizes Division case and whitespace without broadening its source label', async () => {
  const candidates = completeSourcePopulation();
  const greekCandidate = candidates.find((candidate) => candidate.division === 'PRODYNA - Greece');
  if (!greekCandidate) throw new Error('expected a source-observed Greek candidate');
  greekCandidate.division = '  pRoDyNa   -   gReEcE  ';
  greekCandidate.schemaCountryCode = 'Greece';

  const jobs = await fetchAllProdynaComJobs(buildRuntime(candidates));

  expect(jobs).toHaveLength(9);
});

it('keeps a normalized Division map collision unknown and fail-closed', () => {
  const url = `${origin}/jobs/prodyna-map-collision`;
  const candidate: TestCandidate = {
    title: 'Senior Engineer Athens',
    location: 'Athens',
    division: 'PRODYNA - Greece',
    schemaCountryCode: 'Greece',
  };
  const detail = extractRuntimeDetailFields({
    companyKey: 'prodyna-com',
    detailLocationLabel: 'Location',
    detailLocationMetadataClass: 'meta-item',
    detailCountryLabel: 'Division',
    detailCountryMap: {
      'PRODYNA - Greece': 'GR',
      '  prodyna   -   greece  ': 'AT',
    },
  }, detailHtml({ url, ...candidate }), url);

  expect(detail.authoritativeLocationConflict).toBe(true);
  expect(detail.sourceCountryEvidence).toEqual({ status: 'unknown' });
});

it('accent-folds configured aliases when reconciling source country evidence', () => {
  const url = `${origin}/jobs/cote-divoire-alias`;
  const candidate: TestCandidate = {
    title: 'Senior Engineer Abidjan',
    location: 'Abidjan',
    division: "PRODYNA - Côte d'Ivoire",
    schemaCountryCode: "Côte d'Ivoire",
  };
  const detail = extractRuntimeDetailFields({
    companyKey: 'prodyna-com',
    detailLocationLabel: 'Location',
    detailLocationMetadataClass: 'meta-item',
    detailCountryLabel: 'Division',
    detailCountryMap: { "PRODYNA - Côte d'Ivoire": 'CI' },
    detailCountryAliases: { "Cote d'Ivoire": 'CI' },
  }, detailHtml({ url, ...candidate }), url);

  expect(detail.authoritativeLocationConflict).not.toBe(true);
  expect(detail.sourceCountryEvidence).toEqual({ status: 'resolved', countryCode: 'CI' });
  expect(detail.addressCountry).toBe('CI');
});

const invalidSourceCandidates: Array<[string, TestCandidate]> = [
  ['missing Division', {
    title: 'Unclassified source candidate', division: null, location: 'Vienna', schemaCountryCode: 'AT',
  }],
  ['duplicate Division', {
    title: 'Unclassified source candidate', division: 'PRODYNA - Germany', location: 'Berlin', schemaCountryCode: 'DE',
    duplicateDivision: true,
  }],
  ['duplicate Location', {
    title: 'Unclassified source candidate', division: 'PRODYNA - Germany', location: 'Berlin', schemaCountryCode: 'DE',
    duplicateLocation: true,
  }],
  ['near-match Division', {
    title: 'Unclassified source candidate', division: 'PRODYNA - Germany Services', location: 'Berlin', schemaCountryCode: 'DE',
  }],
  ['near-match Division punctuation', {
    title: 'Unclassified source candidate', division: 'PRODYNA—Greece', location: 'Athens', schemaCountryCode: 'GR',
  }],
  ['unknown Location', {
    title: 'Unclassified source candidate', division: 'PRODYNA - Germany', location: 'Berlin Region', schemaCountryCode: 'DE',
  }],
  ['Division and Location conflict', {
    title: 'Unclassified source candidate', division: 'PRODYNA - Austria', location: 'Basel', schemaCountryCode: 'AT',
  }],
  ['Division and embedded Swiss canton conflict', {
    title: 'Unclassified source candidate', division: 'PRODYNA - Germany', location: 'Berlin (BE)', schemaCountryCode: 'DE',
  }],
  ['Swiss Division and foreign Location conflict', {
    title: 'Unclassified source candidate', division: 'PRODYNA - Switzerland', location: 'Berlin', schemaCountryCode: 'CH',
  }],
  ['structured country and Division conflict', {
    title: 'Unclassified source candidate', division: 'PRODYNA - Austria', location: 'Vienna', schemaCountryCode: 'DE',
  }],
  ['normalized structured country and Division conflict', {
    title: 'Unclassified source candidate', division: 'PRODYNA - Austria', location: 'Vienna', schemaCountryCode: 'Greece',
  }],
  ['unrecognized structured country and Division conflict', {
    title: 'Unclassified source candidate', division: 'PRODYNA - Germany', location: 'Berlin', schemaCountryCode: 'Atlantis',
  }],
  ['unassigned two-letter structured country and Division conflict', {
    title: 'Unclassified source candidate', division: 'PRODYNA - Germany', location: 'Berlin', schemaCountryCode: 'ZZ',
  }],
  ['missing Location', {
    title: 'Unclassified source candidate', division: 'PRODYNA - Germany', location: null, schemaCountryCode: 'DE',
  }],
];

it.each(invalidSourceCandidates)('rejects a full snapshot with %s, even below the shared 15%% drop threshold', async (_label, invalid) => {
  const candidates: TestCandidate[] = Array.from({ length: 9 }, (_, index) => ({
    title: `Swiss engineer ${index + 1}`,
    location: swissLocations[index % swissLocations.length],
    division: 'PRODYNA - Switzerland',
    schemaCountryCode: 'CH',
  }));
  candidates.push({
    title: invalid.title,
    location: invalid.location,
    division: invalid.division,
    schemaCountryCode: invalid.schemaCountryCode,
    ...(invalid.duplicateDivision ? { duplicateDivision: true } : {}),
    ...(invalid.secondDivision ? { secondDivision: invalid.secondDivision } : {}),
    ...(invalid.duplicateLocation ? { duplicateLocation: true } : {}),
    ...(invalid.secondLocation ? { secondLocation: invalid.secondLocation } : {}),
  });

  await expect(fetchAllProdynaComJobs(buildRuntime(candidates))).rejects.toMatchObject({
    specRuntimeObservation: expect.objectContaining({ listingCount: 10 }),
  });
});

it('rejects conflicting duplicate Division values instead of classifying the row as foreign', async () => {
  const candidates: TestCandidate[] = Array.from({ length: 9 }, (_, index) => ({
    title: `Swiss engineer ${index + 1}`,
    location: swissLocations[index % swissLocations.length],
    division: 'PRODYNA - Switzerland',
    schemaCountryCode: 'CH',
  }));
  candidates.push({
    title: 'Conflicting source candidate',
    location: 'Berlin',
    division: 'PRODYNA - Germany',
    schemaCountryCode: 'DE',
    secondDivision: 'PRODYNA - Switzerland',
  });

  await expect(fetchAllProdynaComJobs(buildRuntime(candidates))).rejects.toMatchObject({
    specRuntimeObservation: expect.objectContaining({ listingCount: 10 }),
  });
});
