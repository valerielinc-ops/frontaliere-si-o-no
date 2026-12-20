import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  runSpecInProduction: vi.fn(),
}));

vi.mock('../scripts/lib/prospector/spec-crawler.mjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../scripts/lib/prospector/spec-crawler.mjs')>();
  return { ...actual, runSpecInProduction: mocks.runSpecInProduction };
});

import { fetchAllBuerstenTechnikJobs } from '../scripts/lib/buersten-technik-job-parser.mjs';

const DETAIL_URL = 'https://www.yousty.ch/de-CH/lehrstellen/profile/12473241-logistiker-in-efz-wattwil-sg-a-b-buersten-technik-ag';
const OTHER_DETAIL_URL = 'https://www.yousty.ch/de-CH/lehrstellen/profile/12473242-produktionsmechaniker-in-efz-wattwil-sg-a-b-buersten-technik-ag';
const DETAIL_TITLE = 'Lehrstelle bei A+B Bürsten-Technik AG in Wattwil als Logistiker/in EFZ';
const DESCRIPTION = [
  'Die Ausbildung bei der A+B Bürsten-Technik AG verbindet praxisnahe Erfahrungen mit fundierter Theorie.',
  'Während der dreijährigen Lehre lernst du wichtige Abläufe kennen und arbeitest mit modernen Systemen und Technologien.',
  'Gemeinsam mit erfahrenen Kolleginnen und Kollegen entwickelst du deine fachlichen Fähigkeiten und übernimmst schrittweise Verantwortung.',
  'Unser dynamisches Arbeitsumfeld fördert Teamarbeit und Eigeninitiative.',
  'Nach Abschluss deiner Ausbildung bieten sich dir langfristige Möglichkeiten.',
  'Bewirb dich jetzt und starte deine berufliche Zukunft bei uns.',
].join(' ');

type ListingOverrides = {
  url?: string;
  sourceUrl?: string | null;
  includeSourceUrl?: boolean;
};

function makeListings({ url = DETAIL_URL, sourceUrl, includeSourceUrl = false }: ListingOverrides = {}) {
  const row: Record<string, unknown> = {
    title: DETAIL_TITLE,
    url,
    location: 'Wattwil',
    addressLocality: 'Wattwil',
    addressRegion: 'SG',
    addressCountry: 'CH',
    country: 'CH',
    postalCode: '9630',
    streetAddress: 'Bleikenstrasse 92',
    description: DESCRIPTION,
    timeType: 'Vollzeit',
  };
  if (includeSourceUrl) row.sourceUrl = sourceUrl;

  const rows = [row] as Array<Record<string, unknown>> & Record<string, unknown>;
  Object.defineProperties(rows, {
    discoveredCount: { value: 1 },
    detailDrop: { value: { candidates: 1, dropped: 0 } },
    observedDetailsByUrl: {
      value: new Map([[DETAIL_URL, {
        status: 200,
        url: DETAIL_URL,
        body: `<html><body><noscript><h1>${DETAIL_TITLE}</h1></noscript></body></html>`,
        detail: {
          youstyApprenticeshipId: 'native-apprenticeship-12473241',
          title: DETAIL_TITLE,
          addressLocality: 'Wattwil',
          location: 'Wattwil',
        },
      }]]),
    },
    titleEvidenceByUrl: {
      value: new Map([[DETAIL_URL, {
        finalTitle: DETAIL_TITLE,
        listingTitle: 'Logistiker/in EFZ, Wattwil',
      }]]),
    },
  });
  return rows;
}

function mockOneListing(overrides?: ListingOverrides) {
  mocks.runSpecInProduction.mockResolvedValueOnce(makeListings(overrides));
}

describe('buersten-technik source detail URL contract', () => {
  beforeEach(() => mocks.runSpecInProduction.mockReset());

  it('accepts the primary explicit Yousty detail URL when optional sourceUrl is absent', async () => {
    mockOneListing();

    await expect(fetchAllBuerstenTechnikJobs()).resolves.toMatchObject([
      { url: DETAIL_URL },
    ]);
  });

  it('accepts an explicit sourceUrl when it agrees with the primary URL', async () => {
    mockOneListing({ sourceUrl: DETAIL_URL, includeSourceUrl: true });

    await expect(fetchAllBuerstenTechnikJobs()).resolves.toMatchObject([
      { url: DETAIL_URL },
    ]);
  });

  it('fails closed when sourceUrl conflicts with the primary URL', async () => {
    mockOneListing({ sourceUrl: OTHER_DETAIL_URL, includeSourceUrl: true });

    await expect(fetchAllBuerstenTechnikJobs())
      .rejects.toThrow('listing detail URL is missing, duplicated, or mismatched');
  });

  it('fails closed when a present sourceUrl is not a canonical vacancy URL', async () => {
    mockOneListing({ sourceUrl: null, includeSourceUrl: true });

    await expect(fetchAllBuerstenTechnikJobs())
      .rejects.toThrow('listing detail URL is missing, duplicated, or mismatched');
  });

  it.each([
    ['a sibling Yousty employer detail', 'https://www.yousty.ch/de-CH/lehrstellen/profile/12473241-logistiker-in-efz-wattwil-sg-other-company-ag'],
    ['a near-match Yousty host', 'https://www.yousty.ch.example.test/de-CH/lehrstellen/profile/12473241-logistiker-in-efz-wattwil-sg-a-b-buersten-technik-ag'],
    ['a near-match employer slug', `${DETAIL_URL}-jobs`],
    ['the company profile instead of a vacancy detail', 'https://www.yousty.ch/de-CH/lehrstellen/firmen/2234171-a-b-buersten-technik-ag'],
    ['a detail URL with query state', `${DETAIL_URL}?next=/jobs`],
  ])('fails closed for %s', async (_description, url) => {
    mockOneListing({ url });

    await expect(fetchAllBuerstenTechnikJobs())
      .rejects.toThrow('listing detail URL is missing, duplicated, or mismatched');
  });
});
