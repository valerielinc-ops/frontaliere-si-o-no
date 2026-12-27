import { buildReportedJobPostingFixture as buildJobPostingSchema } from '../helpers/reported-job-schema';
/**
 * #3513 — JobPosting PostalAddress coherence.
 *
 * Safe-default street/CAP must anchor on the SAME place as the posting's
 * addressLocality. Audited incoherences:
 *  - EOC job: HQ street+CAP (Viale Officina 3, 6500 Bellinzona) paired with
 *    addressLocality "Lugano" (same canton — the old canton-level gate passed)
 *  - Coop job: Ticino HQ street on a Winterthur (ZH) posting
 *  - UBS job: region name "Ticino" emitted as addressLocality
 *
 * Owner decision 2026-10-24 (Non-Negotiable #3): locality, region, country,
 * street and CAP are always present. Source values and curated HQ tuples win;
 * missing values use a coherent locality-safe fallback.
 */
import { describe, it, expect } from 'vitest';
import MUNICIPALITY_DATA from '../../data/canton-municipalities.json' with { type: 'json' };
import { resolveJobPostingAddress, type JobInput } from '../../build-plugins/shared/jobPostingSchema';
import { resolveLocalityPostalCode } from '../../build-plugins/shared/postalCodes';
import {
  CANTON_CAPITAL_ADDRESSES,
  localityMatchesHq,
  regionLocalityCapital,
  resolveFallbackAddress,
} from '../../build-plugins/shared/companyHqAddresses';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain ESM helper without type declarations
import { sameLocalityAsHq, applyCompanyDefaults, hqPostalCodeForLocality } from '../../scripts/lib/dedicated-crawler-common.mjs';

const OPTS = { locale: 'it', url: 'https://frontaliereticino.ch/cerca-lavoro-ticino/x/' };

const baseJob = {
  title: 'Infermiere/a',
  description: 'Ruolo infermieristico con responsabilità cliniche e collaborazione con il team multidisciplinare della struttura.',
  company: 'EOC',
};

const CANTON_CAPITALS = {
  AG: { city: 'Aarau', postalCode: '5000' },
  AI: { city: 'Appenzell', postalCode: '9050' },
  AR: { city: 'Herisau', postalCode: '9100' },
  BE: { city: 'Bern', postalCode: '3011' },
  BL: { city: 'Liestal', postalCode: '4410' },
  BS: { city: 'Basel', postalCode: '4001' },
  FR: { city: 'Fribourg', postalCode: '1700' },
  GE: { city: 'Genève', postalCode: '1204' },
  GL: { city: 'Glarus', postalCode: '8750' },
  GR: { city: 'Chur', postalCode: '7000' },
  JU: { city: 'Delémont', postalCode: '2800' },
  LU: { city: 'Luzern', postalCode: '6004' },
  NE: { city: 'Neuchâtel', postalCode: '2000' },
  NW: { city: 'Stans', postalCode: '6370' },
  OW: { city: 'Sarnen', postalCode: '6060' },
  SG: { city: 'St. Gallen', postalCode: '9000' },
  SH: { city: 'Schaffhausen', postalCode: '8200' },
  SO: { city: 'Solothurn', postalCode: '4500' },
  SZ: { city: 'Schwyz', postalCode: '6430' },
  TG: { city: 'Frauenfeld', postalCode: '8500' },
  TI: { city: 'Bellinzona', postalCode: '6500' },
  UR: { city: 'Altdorf', postalCode: '6460' },
  VD: { city: 'Lausanne', postalCode: '1003' },
  VS: { city: 'Sion', postalCode: '1950' },
  ZG: { city: 'Zug', postalCode: '6300' },
  ZH: { city: 'Zürich', postalCode: '8001' },
} as const;

describe('buildJobPostingSchema — address coherence (#3513)', () => {
  it('same-canton job in a DIFFERENT city no longer inherits the HQ street/CAP', () => {
    const s = buildJobPostingSchema(
      { ...baseJob, companyKey: 'eoc-ente-ospedaliero-cantonale', addressLocality: 'Lugano', addressRegion: 'TI' },
      OPTS,
    );
    const addr = s.jobLocation.address;
    expect(addr.addressLocality).toBe('Lugano');
    // The Bellinzona HQ tuple is rejected; Lugano receives its own fallback.
    expect(addr.postalCode).toBe('6900');
    expect(addr.streetAddress).toBe('Lugano');
  });

  it('job in the HQ city keeps the curated HQ street/CAP', () => {
    const s = buildJobPostingSchema(
      { ...baseJob, companyKey: 'eoc-ente-ospedaliero-cantonale', addressLocality: 'Bellinzona', addressRegion: 'TI' },
      OPTS,
    );
    const addr = s.jobLocation.address;
    expect(addr.streetAddress).toBe('Viale Officina 3');
    expect(addr.postalCode).toBe('6500');
    expect(addr.addressLocality).toBe('Bellinzona');
  });

  it('job with no city signal still gets the fully-populated HQ address', () => {
    const s = buildJobPostingSchema(
      { ...baseJob, companyKey: 'eoc-ente-ospedaliero-cantonale' },
      OPTS,
    );
    const addr = s.jobLocation.address;
    expect(addr.streetAddress).toBe('Viale Officina 3');
    expect(addr.postalCode).toBe('6500');
    expect(addr.addressLocality).toBe('Bellinzona');
  });

  it('FNZ Zurich posting gets Zurich CAP/region instead of the Lugano HQ pair', () => {
    const s = buildJobPostingSchema(
      {
        ...baseJob,
        company: 'FNZ (Switzerland) AG',
        companyKey: 'fnz',
        addressLocality: 'Zürich',
        addressRegion: 'ZH',
      },
      OPTS,
    );
    const addr = s.jobLocation.address;
    expect(addr.addressLocality).toBe('Zürich');
    expect(addr.addressRegion).toBe('ZH');
    expect(addr.postalCode).toBe('8001');
    expect(addr.streetAddress).toBe('Zürich');
  });

  it('region name shipped as locality ("Ticino") normalizes to a coherent capital locality', () => {
    const s = buildJobPostingSchema(
      { ...baseJob, company: 'UBS', companyKey: 'ubs', addressLocality: 'Ticino', addressRegion: 'TI', postalCode: '6500' },
      OPTS,
    );
    const addr = s.jobLocation.address;
    expect(addr.addressLocality).toBe('Bellinzona'); // never a region as locality
    expect(addr.postalCode).toBe('6500'); // the source CAP, coherent with Bellinzona
    expect(addr.streetAddress).toBe('Bellinzona');
  });

  it('explicit source street+CAP always win over defaults', () => {
    const s = buildJobPostingSchema(
      { ...baseJob, addressLocality: 'Lugano', streetAddress: 'Via Nassa 5', postalCode: '6900' },
      OPTS,
    );
    expect(s.jobLocation.address.streetAddress).toBe('Via Nassa 5');
    expect(s.jobLocation.address.postalCode).toBe('6900');
  });

  it('rejects a known CAP from another locality as a pair, not just as a field (#9108)', () => {
    const s = buildJobPostingSchema(
      {
        ...baseJob,
        addressLocality: 'Lugano',
        addressRegion: 'TI',
        streetAddress: 'Piazza Governo 1',
        postalCode: '6500', // Bellinzona's known CAP, not Lugano's
      },
      OPTS,
    );
    const addr = s.jobLocation.address;
    expect(addr.addressLocality).toBe('Lugano');
    expect(addr.addressRegion).toBe('TI');
    // The incoherent pair is dropped whole; Lugano receives its own tuple.
    expect(addr.postalCode).toBe('6900');
    expect(addr.streetAddress).toBe('Piazza Governo 1');
  });

  it('uses the complete postal snapshot for a municipality outside the curated aliases', () => {
    const s = buildJobPostingSchema(
      {
        ...baseJob,
        addressLocality: 'Novaggio',
        addressRegion: 'TI',
        streetAddress: 'Via del Centro 1',
        postalCode: '6500', // Bellinzona's CAP, not Novaggio's snapshot CAP
      },
      OPTS,
    );
    const addr = s.jobLocation.address;
    expect(addr.addressLocality).toBe('Novaggio');
    expect(addr.addressRegion).toBe('TI');
    expect(addr.postalCode).toBe('6986');
    expect(addr.streetAddress).toBe('Via del Centro 1');
  });

  it('garbage/leaked free-text locality (Hirslanden Arbeitsort leak) never survives into the schema', () => {
    const s = buildJobPostingSchema(
      {
        ...baseJob,
        company: 'Hirslanden Klinik',
        companyKey: 'hirslanden-klinik',
        addressLocality: 'Bern - Futsal Minerva Besetzung per: 1',
        addressRegion: 'BE',
      },
      OPTS,
    );
    const addr = s.jobLocation.address;
    expect(addr.addressLocality).not.toBe('Bern - Futsal Minerva Besetzung per: 1');
    expect(addr.addressLocality).toBe('Bern'); // BE canton-capital fallback, no HQ/city match
    expect(addr.addressRegion).toBe('BE');
    expect(addr.streetAddress).toBe('Bern');
  });

  it('real city from the WRONG canton (Bellinzona/TI text with addressRegion BE) never pairs mismatched', () => {
    const s = buildJobPostingSchema(
      {
        ...baseJob,
        company: 'Hirslanden Klinik',
        companyKey: 'hirslanden-klinik',
        addressLocality: 'Bellinzona',
        addressRegion: 'BE',
      },
      OPTS,
    );
    const addr = s.jobLocation.address;
    expect(addr.addressLocality).not.toBe('Bellinzona');
    expect(addr.addressLocality).toBe('Bern'); // coherent with the authoritative BE region
    expect(addr.addressRegion).toBe('BE');
    expect(addr.postalCode).toBe('3001');
    expect(addr.streetAddress).toBe('Bern');
  });
});

/**
 * Issue 9852: the canton capital's street/CAP never completes the address of a
 * DIFFERENT locality. Such a locality gets its own postal snapshot and a
 * localized deterministic street fallback.
 */
function expectNoCapitalTupleBesideAnotherLocality(address: {
  addressLocality: string;
  addressRegion: string;
  postalCode?: string;
  streetAddress?: string;
}) {
  const capital = CANTON_CAPITAL_ADDRESSES[address.addressRegion];
  if (address.addressLocality === capital.addressLocality) return;
  expect(address.streetAddress, `${address.addressLocality}: capital street`).not.toBe(capital.streetAddress);
  expect(address.postalCode, `${address.addressLocality}: capital CAP`).not.toBe(capital.postalCode);
}

describe('buildJobPostingSchema — no canton-capital street/CAP beside another locality (#9852)', () => {
  it.each([
    ['Pully', 'VD'],
    ['Aubonne', 'VD'],
    ['Weinfelden', 'TG'],
  ])('%s %s keeps its locality and receives a local fallback tuple', (locality, region) => {
    const addr = buildJobPostingSchema({ ...baseJob, addressLocality: locality, addressRegion: region }, OPTS)
      .jobLocation.address;
    expect(addr).toMatchObject({ '@type': 'PostalAddress', addressLocality: locality, addressRegion: region, addressCountry: 'CH' });
    expect(addr.streetAddress).toBe(locality);
    expect(/^\d{4}$/.test(addr.postalCode)).toBe(true);
    expectNoCapitalTupleBesideAnotherLocality(addr);
  });

  it('Villars-sur-Ollon VD (a locality of Ollon, curated alias) gets its official CAP 1884', () => {
    // Not a BFS municipality: the CAP comes from the directory's locality rows.
    expect(resolveLocalityPostalCode('Villars-sur-Ollon', 'VD')).toBe('1884');
    const addr = buildJobPostingSchema(
      { ...baseJob, addressLocality: 'Villars-sur-Ollon', addressRegion: 'VD' },
      OPTS,
    ).jobLocation.address;
    expect(addr).toMatchObject({
      '@type': 'PostalAddress',
      postalCode: '1884',
      addressLocality: 'Villars-sur-Ollon',
      addressRegion: 'VD',
      addressCountry: 'CH',
    });
    expectNoCapitalTupleBesideAnotherLocality(addr);
  });

  it('rejects the capital CAP a crawler stamped on another locality, keeps it on the capital', () => {
    const arisdorf = buildJobPostingSchema(
      {
        ...baseJob,
        addressLocality: 'Arisdorf',
        addressRegion: 'BL',
        postalCode: '4410',
        streetAddress: 'Rathausstrasse 36',
        streetAddressSource: 'canton-capital-table',
      },
      OPTS,
    ).jobLocation.address;
    expect(arisdorf).toMatchObject({ addressLocality: 'Arisdorf' });
    expect(arisdorf).toMatchObject({ postalCode: '4422' });
    expect(arisdorf.streetAddress).toBe('Arisdorf');
    expectNoCapitalTupleBesideAnotherLocality(arisdorf);

    const liestal = buildJobPostingSchema(
      {
        ...baseJob,
        addressLocality: 'Liestal',
        addressRegion: 'BL',
        postalCode: '4410',
        streetAddress: 'Rathausstrasse 36',
        streetAddressSource: 'canton-capital-table',
      },
      OPTS,
    ).jobLocation.address;
    expect(liestal).toMatchObject({ addressLocality: 'Liestal', postalCode: '4410', streetAddress: 'Liestal' });

    // canton-postal-fallback's representative ZH CAP (Zürich 8000) on Brütten.
    const brutten = buildJobPostingSchema(
      { ...baseJob, addressLocality: 'Brütten', addressRegion: 'ZH', postalCode: '8000' },
      OPTS,
    ).jobLocation.address;
    expect(brutten).toMatchObject({ addressLocality: 'Brütten' });
    expect(brutten).toMatchObject({ postalCode: '8311' });
    // A default CAP that IS the locality's own stays (Massagno shares 6900).
    const massagno = buildJobPostingSchema(
      { ...baseJob, addressLocality: 'Massagno', addressRegion: 'TI', postalCode: '6900' },
      OPTS,
    ).jobLocation.address;
    expect(massagno.postalCode).toBe('6900');
  });

  it('a known locality without any CAP of its own keeps the locality the page shows (review of #9870)', () => {
    // "Oerlikon" is a curated ZH alias that the official directory does not
    // list. The page shows Oerlikon, so the JSON-LD must too, with a complete
    // deterministic tuple (owner decision 2026-10-24).
    const addr = resolveJobPostingAddress({ addressLocality: 'Oerlikon', addressRegion: 'ZH' }, 'it');
    expect(addr.addressLocality).toBe('Oerlikon');
    expect(addr.addressRegion).toBe('ZH');
    expect(addr.postalCode).toBe('8001');
    expect(addr.streetAddress).toBe('Oerlikon');
    expect(buildJobPostingSchema({ ...baseJob, addressLocality: 'Oerlikon', addressRegion: 'ZH' }, OPTS)
      .jobLocation.address.addressLocality).toBe('Oerlikon');
  });

  it('the SPA JobBoard JobPosting gets every address from the same resolver', () => {
    // JobBoard replaces the static JSON-LD at runtime; its source hints must
    // still resolve to Pully's own complete tuple.
    const input = {
      ...baseJob,
      location: 'Pully',
      canton: 'VD',
      addressLocality: 'Pully',
      addressRegion: 'VD',
      postalCode: '6900',
      streetAddress: '',
    } satisfies JobInput;
    const expected = resolveJobPostingAddress(input, 'fr');
    const jobBoardAddress = buildJobPostingSchema(input, { ...OPTS, locale: 'fr' }).jobLocation.address;

    expect(expected).toMatchObject({
      '@type': 'PostalAddress',
      postalCode: '1009',
      addressLocality: 'Pully',
      addressRegion: 'VD',
      addressCountry: 'CH',
    });
    expect(jobBoardAddress).toEqual(expected);
  });

  it('remote and multi-location JobBoard postings never pair "Switzerland" with a concrete CAP or street (review of #9870)', () => {
    // A country-level address cannot carry the postalCode/streetAddress that
    // Non-Negotiable #3 makes mandatory, so JobBoard no longer rewrites the
    // locality to "Switzerland"/"CH": a remote posting keeps one coherent
    // place tuple, as on the static page, and remoteness stays in
    // jobLocationType (TELECOMMUTE) and applicantLocationRequirements.
    const remote = buildJobBoardPosting({
      addressLocality: 'Pully',
      location: 'Pully',
      canton: 'VD',
      postalCode: '1009',
      streetAddress: 'Avenue de Lavaux 1',
    }, true);
    const remoteAddress = remote.jobLocation.address;
    expect(remoteAddress.addressLocality).not.toBe('Switzerland');
    expect(remoteAddress.addressRegion).not.toBe('CH');
    expect(remoteAddress).toEqual(resolveJobPostingAddress({
      addressLocality: 'Pully',
      addressRegion: 'VD',
      postalCode: '1009',
      streetAddress: 'Avenue de Lavaux 1',
    }, 'fr'));
    expect(remote.jobLocationType).toBe('TELECOMMUTE');
    expect(remote.applicantLocationRequirements).toEqual({ '@type': 'Country', name: 'CH' });

    // A multi-location label is not a locality: the canton capital stands in
    // as the required locality, with the complete capital tuple.
    const multi = buildJobBoardPosting({
      addressLocality: 'Lugano · Bellinzona · Mendrisio',
      location: 'Lugano · Bellinzona · Mendrisio',
      canton: 'TI',
    }, false, 'it');
    expect(multi.jobLocation.address).toEqual({
      '@type': 'PostalAddress',
      streetAddress: 'Bellinzona',
      postalCode: CANTON_CAPITAL_ADDRESSES.TI.postalCode,
      addressLocality: CANTON_CAPITAL_ADDRESSES.TI.addressLocality,
      addressRegion: 'TI',
      addressCountry: 'CH',
    });
    expect(multi.jobLocationType).toBeUndefined();
    expect(multi.applicantLocationRequirements).toBeUndefined();
  });

  it('every BFS municipality resolves to a CAP of its own, canton-scoped', () => {
    const missing: string[] = [];
    for (const [canton, data] of Object.entries(MUNICIPALITY_DATA.cantons)) {
      for (const municipality of data.municipalities) {
        if (!/^\d{4}$/.test(resolveLocalityPostalCode(municipality, canton))) missing.push(`${canton}|${municipality}`);
      }
    }
    expect(missing).toEqual([]);
    // Disambiguated homonyms reach their own canton's CAP.
    expect(resolveLocalityPostalCode('Küsnacht', 'ZH')).toBe('8700');
    expect(resolveLocalityPostalCode('Wald', 'AR')).toBe('9044');
    expect(resolveLocalityPostalCode('Gossau', 'ZH')).toBe('8625');
    expect(resolveLocalityPostalCode('Gossau', 'SG')).toBe('9200');
    // An unknown locality has no CAP, instead of borrowing the capital's.
    expect(resolveLocalityPostalCode('Nowhere-sur-Rien', 'VD')).toBe('');
  });
});

describe('buildJobPostingSchema — parenthetical-only BFS municipalities (#6147)', () => {
  it('a bare city name that only exists as "<City> (XX)" in the gazetteer is NOT replaced by the canton capital', () => {
    const s = buildJobPostingSchema(
      { ...baseJob, addressLocality: 'Küsnacht', addressRegion: 'ZH' },
      OPTS,
    );
    const addr = s.jobLocation.address;
    expect(addr.addressLocality).toBe('Küsnacht'); // not the ZH capital "Zürich"
    expect(addr.addressRegion).toBe('ZH');
  });

  it('disambiguation is canton-scoped: the same bare name under the WRONG region still falls back, never guesses', () => {
    const s = buildJobPostingSchema(
      { ...baseJob, addressLocality: 'Oberwil', addressRegion: 'ZH' }, // Oberwil is BL, not ZH
      OPTS,
    );
    const addr = s.jobLocation.address;
    expect(addr.addressLocality).not.toBe('Oberwil');
    expect(addr.addressLocality).toBe('Zürich'); // ZH capital fallback, no invented canton
    expect(addr.addressRegion).toBe('ZH');
  });

  it('a homonym across three cantons resolves via the job canton, not the first BFS match', () => {
    for (const region of ['AR', 'BE', 'ZH']) { // Wald exists in all three, parenthetical-only in the gazetteer
      const s = buildJobPostingSchema({ ...baseJob, addressLocality: 'Wald', addressRegion: region }, OPTS);
      expect(s.jobLocation.address.addressLocality).toBe('Wald');
      expect(s.jobLocation.address.addressRegion).toBe(region);
    }
  });
});

describe('shared locality helpers (#3513)', () => {
  it('resolveFallbackAddress returns a coherent capital tuple for all 26 cantons', () => {
    expect(MUNICIPALITY_DATA.totalMunicipalities).toBe(2110);
    expect(Object.keys(CANTON_CAPITALS)).toHaveLength(26);

    for (const [canton, expected] of Object.entries(CANTON_CAPITALS)) {
      const cantonData = MUNICIPALITY_DATA.cantons[canton as keyof typeof MUNICIPALITY_DATA.cantons];
      const aliases = cantonData && 'aliases' in cantonData && Array.isArray(cantonData.aliases)
        ? cantonData.aliases
        : [];
      const municipalities = [
        ...(cantonData?.municipalities || []),
        ...aliases,
      ];
      const hasCapital = municipalities.some((municipality) => municipality === expected.city
        || municipality.replace(/\s*\([A-Z]{2}\)$/i, '') === expected.city);
      expect(hasCapital, `${canton} capital must exist in BFS municipality data`).toBe(true);
      expect(CANTON_CAPITAL_ADDRESSES[canton]).toMatchObject({
        addressLocality: expected.city,
        postalCode: expected.postalCode,
        addressRegion: canton,
      });

      const address = resolveFallbackAddress(undefined, expected.city, canton);
      expect(address).toMatchObject({
        addressLocality: expected.city,
        postalCode: expected.postalCode,
        addressRegion: canton,
      });
      expect(address.streetAddress).toBeTruthy();
    }
  });

  it('never keeps a non-capital city with the capital postal code', () => {
    const address = resolveFallbackAddress(undefined, 'Heiden', 'AR');

    expect(address).toMatchObject({
      addressLocality: 'Herisau',
      postalCode: '9100',
      addressRegion: 'AR',
    });
  });

  it('keeps the nine newly covered capital CAPs as the source states them in emitted JobPosting schema', () => {
    for (const canton of ['AI', 'AR', 'BL', 'GL', 'JU', 'NW', 'OW', 'SZ', 'UR'] as const) {
      const expected = CANTON_CAPITALS[canton];
      const schema = buildJobPostingSchema({
        ...baseJob,
        addressLocality: expected.city,
        addressRegion: canton,
        postalCode: expected.postalCode,
      }, OPTS);

      expect(schema.jobLocation.address).toMatchObject({
        addressLocality: expected.city,
        postalCode: expected.postalCode,
        addressRegion: canton,
      });
    }
  });

  it('localityMatchesHq accepts exact cities and verified canton decorations, never a city prefix', () => {
    const hq = { addressLocality: 'Bellinzona', addressRegion: 'TI' };
    expect(localityMatchesHq('', hq)).toBe(true);
    expect(localityMatchesHq('Bellinzona', hq)).toBe(true);
    expect(localityMatchesHq('Bellinzona (TI)', hq)).toBe(true);
    expect(localityMatchesHq('Bellinzona (CH-TI)', hq)).toBe(true);
    expect(localityMatchesHq('Bellinzona, Ticino', hq)).toBe(true);
    expect(localityMatchesHq('Bellinzona Centro', hq)).toBe(false);
    expect(localityMatchesHq('Lugano', hq)).toBe(false);
    expect(localityMatchesHq('Zürich Flughafen', {
      addressLocality: 'Zürich', addressRegion: 'ZH',
    })).toBe(false);
    expect(localityMatchesHq('---', { addressLocality: '---', addressRegion: 'TI' })).toBe(false);
  });

  it('regionLocalityCapital maps region names and leaves real cities alone', () => {
    expect(regionLocalityCapital('Ticino')?.addressLocality).toBe('Bellinzona');
    expect(regionLocalityCapital('Tessin')?.addressLocality).toBe('Bellinzona');
    expect(regionLocalityCapital('Lugano')).toBeNull();
    expect(regionLocalityCapital('')).toBeNull();
  });

  it('resolveFallbackAddress no longer returns HQ for a same-canton different city', () => {
    const addr = resolveFallbackAddress('eoc-ente-ospedaliero-cantonale', 'lugano');
    expect(addr.streetAddress).not.toBe('Viale Officina 3');
    expect(addr.streetAddress.length).toBeGreaterThan(0);
    expect(addr.addressRegion).toBe('TI');
  });

  it('uses a curated non-TI HQ when the city is absent', () => {
    expect(resolveFallbackAddress('microsoft')).toMatchObject({
      addressLocality: 'Zürich',
      addressRegion: 'ZH',
      postalCode: '8058',
      streetAddress: 'The Circle 02',
    });
  });
});

describe('applyCompanyDefaults — crawler-side stamping (#3513)', () => {
  it('does not stamp HQ street/CAP on a same-canton job in a different city', () => {
    const job = applyCompanyDefaults(
      { addressLocality: 'Lugano', location: 'Lugano' },
      'eoc-ente-ospedaliero-cantonale',
    );
    expect(job.streetAddress).toBeUndefined();
    expect(job.postalCode).toBeUndefined();
    expect(job.addressRegion).toBe('TI'); // region default still applied
  });

  it('keeps the crawler canton for a homonymous city during HQ hardening', () => {
    const job = applyCompanyDefaults(
      { addressLocality: 'Buchs', location: 'Buchs', canton: 'AG' },
      'eoc-ente-ospedaliero-cantonale',
    );
    expect(job.addressRegion).toBe('AG');
    expect(job.streetAddress).toBeUndefined();
    expect(job.postalCode).toBeUndefined();
  });

  it('still stamps HQ street/CAP when the job is in the HQ city or has no city', () => {
    const inHqCity = applyCompanyDefaults({ addressLocality: 'Bellinzona' }, 'eoc-ente-ospedaliero-cantonale');
    expect(inHqCity.streetAddress).toBe('Viale Officina 3');
    expect(inHqCity.postalCode).toBe('6500');
    const noCity = applyCompanyDefaults({}, 'eoc-ente-ospedaliero-cantonale');
    expect(noCity.streetAddress).toBe('Viale Officina 3');
    expect(noCity.addressLocality).toBe('Bellinzona');
  });

  it('sameLocalityAsHq uses the shared exact locality and verified canton semantics', () => {
    expect(sameLocalityAsHq('', 'Bellinzona', 'TI')).toBe(true);
    expect(sameLocalityAsHq('Bellinzona, Ticino', 'Bellinzona', 'TI')).toBe(true);
    expect(sameLocalityAsHq('Bellinzona Centro', 'Bellinzona', 'TI')).toBe(false);
    expect(sameLocalityAsHq('Zürich Flughafen', 'Zürich', 'ZH')).toBe(false);
    expect(sameLocalityAsHq('Winterthur', 'Manno', 'TI')).toBe(false);
    expect(sameLocalityAsHq('Dübendorf-Stettbach', 'Dübendorf', 'ZH')).toBe(false);
  });
});

describe('hqPostalCodeForLocality — HQ CAP fallback of a crawler (#9841)', () => {
  it('keeps the HQ CAP only at the HQ or where the locality needs it as a Swiss anchor', () => {
    // At the HQ, with a verified canton decoration, or without a city.
    expect(hqPostalCodeForLocality('Dübendorf', 'Dübendorf', '8600')).toBe('8600');
    expect(hqPostalCodeForLocality('Dübendorf (ZH)', 'Dübendorf', '8600', 'ZH')).toBe('8600');
    expect(hqPostalCodeForLocality('', 'Dübendorf', '8600')).toBe('8600');
    // Another known Swiss city: no HQ CAP, the assembler derives the city's own.
    expect(hqPostalCodeForLocality('Chur', 'Dübendorf', '8600')).toBe('');
    expect(hqPostalCodeForLocality('Uznach', 'St. Gallen', '9007')).toBe('');
    expect(hqPostalCodeForLocality('Olten', 'Zürich', '8005')).toBe('');
    // Ambiguous name: the assembler whitelist needs a Swiss CAP on record.
    expect(hqPostalCodeForLocality('Biel', 'Dübendorf', '8600')).toBe('8600');
    expect(hqPostalCodeForLocality('Wil', 'St. Gallen', '9007')).toBe('9007');
    // No HQ CAP configured: unchanged.
    expect(hqPostalCodeForLocality('Chur', 'Dübendorf', undefined)).toBeUndefined();
  });
});

describe('FNZ country-only national fallback', () => {
  it('keeps the fallback city, postal code, and region aligned', () => {
    const s = buildJobPostingSchema(
      {
        ...baseJob,
        company: 'FNZ (Switzerland) AG',
        companyKey: 'fnz',
        location: 'Switzerland',
        addressLocality: 'Bern',
        addressRegion: 'BE',
        postalCode: '3011',
        streetAddress: 'Bundesplatz 3',
        streetAddressSource: 'canton-capital-table',
      },
      OPTS,
    );
    expect(s.jobLocation.address).toMatchObject({
      addressLocality: 'Bern',
      addressRegion: 'BE',
      postalCode: '3011',
      streetAddress: 'Bern',
    });
    expect(Object.values(s.jobLocation.address).every(Boolean)).toBe(true);
  });
});

/**
 * Review finding bace4dae1710 (JobBoard.tsx, remote and multi-location
 * postings). JobBoard delegates the JSON-LD object to the shared
 * `buildJobPostingSchema`; exercise that same builder so the test asserts the
 * emitted behavior instead of depending on the component's source layout.
 */
function buildJobBoardPosting(job: Partial<JobInput>, isRemote: boolean, locale = 'fr') {
  return buildJobPostingSchema({
    ...baseJob,
    ...job,
    isRemote,
  }, {
    locale,
    url: 'https://frontaliereticino.ch/cerca-lavoro-ticino/test-job/',
  });
}

const COUNTRY_LEVEL = /^(?:switzerland|schweiz|suisse|svizzera|ch)$/i;

describe('JobBoard runtime JobPosting — remote and multi-location address (review finding bace4dae1710)', () => {
  it('remote Pully posting: jobLocation.address is never a Switzerland/CH address holding a concrete CAP or street', () => {
    const posting = buildJobBoardPosting({
      addressLocality: 'Pully',
      location: 'Pully',
      canton: 'VD',
      postalCode: '1009',
      streetAddress: 'Avenue de Lavaux 1',
    }, true);
    const address = posting.jobLocation.address;
    // The acceptance criterion, literally: no Switzerland/CH locality or region.
    expect(COUNTRY_LEVEL.test(address.addressLocality)).toBe(false);
    expect(address.addressRegion).not.toBe('CH');
    expect(JSON.stringify(address)).not.toMatch(/Switzerland/);
    // …so 1009 and the street can only appear inside their own place's tuple.
    expect(address).toEqual({
      '@type': 'PostalAddress',
      addressLocality: 'Pully',
      addressRegion: 'VD',
      addressCountry: 'CH',
      postalCode: '1009',
      streetAddress: 'Avenue de Lavaux 1',
    });
    // Remoteness is carried by the remote-only members, not by the address.
    expect(posting.jobLocationType).toBe('TELECOMMUTE');
    expect(posting.applicantLocationRequirements).toEqual({ '@type': 'Country', name: 'CH' });
  });

  it('multi-location posting: the canton capital as a complete locality tuple', () => {
    const posting = buildJobBoardPosting({
      addressLocality: 'Lugano · Bellinzona · Mendrisio',
      location: 'Lugano · Bellinzona · Mendrisio',
      canton: 'TI',
    }, false);
    const address = posting.jobLocation.address;
    expect(COUNTRY_LEVEL.test(address.addressLocality)).toBe(false);
    expect(address.addressRegion).not.toBe('CH');
    expect(address).toEqual({
      '@type': 'PostalAddress',
      streetAddress: CANTON_CAPITAL_ADDRESSES.TI.addressLocality,
      postalCode: CANTON_CAPITAL_ADDRESSES.TI.postalCode,
      addressLocality: CANTON_CAPITAL_ADDRESSES.TI.addressLocality,
      addressRegion: 'TI',
      addressCountry: 'CH',
    });
    expect(posting.jobLocationType).toBeUndefined();
    expect(posting.applicantLocationRequirements).toBeUndefined();
  });

  it('on-site posting keeps the same single-place address (no country-level branch left)', () => {
    const posting = buildJobBoardPosting({
      addressLocality: 'Pully',
      location: 'Pully',
      canton: 'VD',
    }, false);
    expect(posting.jobLocation.address).toEqual({
      '@type': 'PostalAddress',
      streetAddress: 'Pully',
      postalCode: '1009',
      addressLocality: 'Pully',
      addressRegion: 'VD',
      addressCountry: 'CH',
    });
    expect(COUNTRY_LEVEL.test(posting.jobLocation.address.addressLocality)).toBe(false);
  });
});

describe('canonical locality labels keep the emitted address coherent', () => {
  it.each([
    ['Biel', 'BE', 'Biel/Bienne', '2502'],
    ['Oberwil', 'ZG', 'Oberwil b. Zug', '6317'],
    ['Serfontana', 'TI', 'Morbio Inferiore', '6834'],
    ['St-Maurice', 'VS', 'Saint-Maurice', '1890'],
    ['Domat', 'GR', 'Domat/Ems', '7013'],
    ['Hirslanden Corporate Office', 'ZH', 'Opfikon', '8152'],
  ])('%s resolves to %s with its own postal locality', (sourceLocality, region, expectedLocality, expectedPostalCode) => {
    const address = buildJobPostingSchema({
      ...baseJob,
      addressLocality: sourceLocality,
      addressRegion: region,
    }, OPTS).jobLocation.address;

    expect(address).toMatchObject({
      addressLocality: expectedLocality,
      addressRegion: region,
      postalCode: expectedPostalCode,
    });
    expectNoCapitalTupleBesideAnotherLocality(address);
  });
});
