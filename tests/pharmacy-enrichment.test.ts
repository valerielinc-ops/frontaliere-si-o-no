import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import enrichmentConfig from '../data/pharmacy-enrichment-sources.json';
import enrichmentSnapshot from '../data/pharmacy-enrichment.json';
import { applyPublicFacebookDiscovery, buildPharmacyEnrichmentSnapshot, enrichPharmacyRecords, extractPdfFacts, parseItalianHours, validatePharmacyEnrichmentConfig, validatePharmacyEnrichmentSnapshot } from '../scripts/lib/pharmacy-enrichment.mjs';
import { validatePharmacyEnrichmentConfig as validateDependencyFreeConfig, validatePharmacyEnrichmentSnapshot as validateDependencyFreeSnapshot } from '../scripts/lib/pharmacy-enrichment-validation.mjs';
import { mergePharmacyEnrichment } from '../services/pharmacies/enrichment';
import { pharmacyById } from '../services/pharmacies/data';
import { buildPharmacyTitle, pharmacyNameForSeo } from '../services/pharmacies/title';
import type { Pharmacy } from '../services/pharmacies/types';

const pharmacy: Pharmacy = {
  id: 'it-msal-3907', name: 'FARMACIA INTERNAZIONALE DI CASCIAGO DEL DOTT. ALFA & C. S.A.S.',
  address: 'Via Giacomo Matteotti, 43', city: 'Casciago', postalCode: '21020', country: 'IT',
  slug: 'farmacia-internazionale-casciago', phone: '+39 0332 227362',
  sourceUrl: 'https://registro.example/', sourceType: 'official', lastVerifiedAt: '2026-10-05T12:00:00.000Z',
};
const sanGiorgio: Pharmacy = {
  ...pharmacy, id: 'ti-ofct-6946-farmacia-san-giorgio-ponte-capriasca', name: 'Farmacia San Giorgio',
  slug: 'farmacia-san-giorgio-ponte-capriasca', city: 'Ponte Capriasca', country: 'CH',
  address: 'Palazzo Anturium, Via alle Scuole 28', postalCode: '6946', phone: undefined,
};
const bregnano: Pharmacy = {
  ...pharmacy, id: 'it-msal-21338', name: 'Farmacia comunale di Bregnano SRL',
  slug: 'farmacia-comunale-bregnano', city: 'Bregnano', address: 'Viale Kennedy, 19/M',
  postalCode: '22070', phone: undefined,
};
const sanGiorgioSource = enrichmentConfig.sources.find((source) => source.id === 'san-giorgio-pharmasuisse-vostra-farmacia')!;
const bregnanoSource = enrichmentConfig.sources.find((source) => source.id === 'bregnano-ats-insubria-2026')!;
const sanGiorgioHtml = readFileSync(new URL('./fixtures/pharmacy-enrichment/vostra-farmacia-san-giorgio.html', import.meta.url), 'utf8');
const bregnanoPdfText = readFileSync(new URL('./fixtures/pharmacy-enrichment/ats-insubria-bregnano-2026.txt', import.meta.url), 'utf8');
const checkedAt = '2026-10-05T12:00:00.000Z';

const municipalityHtml = `
  <html>
    <head><meta property="article:modified_time" content="2024-05-27T11:04:52+00:00"></head>
    <body>
      <h1>Farmacia internazionale di Casciago</h1>
      <p>Via Giacomo Matteotti, 43 — Casciago (VA)</p>
      <a href="tel:+390332227362">+390332227362</a>
      <a href="mailto:farmaciadicasciago@enterpoint.it">farmaciadicasciago@enterpoint.it</a>
      <section><h2>Orario per il pubblico</h2><p>Orario continuato da lunedì a sabato: 8.30-20.00</p></section>
      <p>Consegna a domicilio.</p>
      <p>Ingresso e parcheggio accessibile in sedia a rotelle.</p>
    </body>
  </html>
`;

const atsPdfText = `
  SEDE TERRITORIALE DI VARESE
  ed. luglio 2025
  COMUNE RAGIONE SOCIALE INDIRIZZO TELEFONO DESCRIZIONE DISTRETTO
  CASCIAGO FARMACIA INTERNAZIONALE DI CASCIAGO DEL DOTT. ALFA & C. S.A.S.
  VIA MATTEOTTI, 43 0332227362 VARESE
`;

const pnrrPdfText = `
  Decreto di erogazione FR25 — domanda FR-2025-0218
  FARMACIA INTERNAZIONALE DI CASCIAGO DEL DOTT. ALFA & C. S.A.S.
  Via Giacomo Matteotti, 43 — 21020 Casciago (VA)
  P.IVA 04109170128
`;

const atokaLegalEntityHtml = `
  <html><body>
    <h1>Farmacia Internazionale Di Casciago Del Dott. Alfa &amp; C. S.a.s.</h1>
    <p>Sede legale: Via Matteotti, 43, 21020, Casciago (VA)</p>
    <p>P.IVA: 04109170128 47.73.10: Commercio al dettaglio di medicinali</p>
  </body></html>
`;

function localConfig(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    sources: [],
    providers: {
      googlePlaces: { enabled: false, pharmacyIds: [] },
      facebook: { enabled: false, pharmacyIds: [] },
    },
    ...overrides,
  };
}

describe('pharmacy enrichment', () => {
  it('validates the checked-in registry and snapshot', async () => {
    expect(validatePharmacyEnrichmentConfig(enrichmentConfig)).toEqual([]);
    expect(validatePharmacyEnrichmentSnapshot(enrichmentSnapshot)).toEqual([]);
    expect(validateDependencyFreeConfig(enrichmentConfig)).toEqual([]);
    expect(validateDependencyFreeSnapshot(enrichmentSnapshot)).toEqual([]);
    const catalogued = Object.keys(enrichmentSnapshot.records)
      .map(pharmacyById)
      .filter((record) => record !== undefined);
    const result = await enrichPharmacyRecords(catalogued, localConfig(), { previous: enrichmentSnapshot });
    expect(result.warnings).toEqual([]);
  });

  it('accepts a published fact only with its own verified provenance', () => {
    const verifiedAt = new Date().toISOString();
    const source = { url: 'https://pharmacy.example/', sourceType: 'official', checkedAt: verifiedAt };
    const record = {
      checkedAt: verifiedAt,
      phone: '+41 00 000 00 00',
      openingHours: [
        { dayOfWeek: 'monday', opens: '22:00', closes: '02:00' },
        { dayOfWeek: 'tuesday', opens: '', closes: '', isClosed: true },
      ],
      googlePlaceId: 'test-place-id',
      fieldSources: { phone: source, openingHours: source },
    };
    const validate = (candidate: Record<string, unknown>) => validateDependencyFreeSnapshot({
      schemaVersion: 1,
      generatedAt: verifiedAt,
      records: { synthetic: candidate },
    });
    expect(validate(record)).toEqual([]);
    expect(validate({ ...record, fieldSources: { openingHours: source } })).toContain('synthetic.phone: field source is required');
    expect(validate({
      ...record,
      fieldSources: { phone: { ...source, checkedAt: 'invalid' }, openingHours: source },
    })).toContain('synthetic.phone: field source is invalid');
  });

  it.each([
    ['reviews', { reviews: [] }],
    ['photos', { photos: [] }],
    ['nested aggregateRating', { nested: { aggregateRating: {} } }],
    ['rating', { rating: 5 }],
    ['userRatingCount', { userRatingCount: 1 }],
    ['photos in a fact', { services: [{ photos: [] }] }],
    ['invalid fieldSources container', { fieldSources: [] }],
    ['invalid externalSources container', { externalSources: {} }],
    ['invalid openingHours container', { openingHours: {} }],
    ['invalid hour', { openingHours: [{ dayOfWeek: 'monday', opens: '24:30', closes: '02:00' }] }],
  ] as const)('rejects unsupported or malformed snapshot data: %s', (_label, value) => {
    const verifiedAt = new Date().toISOString();
    const source = { url: 'https://pharmacy.example/', sourceType: 'official', checkedAt: verifiedAt };
    const fields = {
      ...('openingHours' in value ? { openingHours: source } : {}),
      ...('services' in value ? { services: source } : {}),
    };
    expect(validateDependencyFreeSnapshot({
      schemaVersion: 1,
      generatedAt: verifiedAt,
      records: { synthetic: { checkedAt: verifiedAt, fieldSources: fields, ...value } },
    }).length).toBeGreaterThan(0);
  });

  it('rejects a forbidden field inside otherwise valid source metadata', () => {
    const verifiedAt = new Date().toISOString();
    const source = {
      url: 'https://pharmacy.example/',
      sourceType: 'google_business_profile',
      checkedAt: verifiedAt,
      label: 'Example pharmacy',
      fields: [],
      placeId: 'test-place-id',
    };
    const validate = (externalSource: Record<string, unknown>) => validateDependencyFreeSnapshot({
      schemaVersion: 1,
      generatedAt: verifiedAt,
      records: { synthetic: { checkedAt: verifiedAt, externalSources: [externalSource] } },
    });
    expect(validate(source)).toEqual([]);
    expect(validate({ ...source, reviews: [] })).toContain('synthetic: externalSources contains unsupported properties or invalid sources');
  });

  it('parses the official municipal page with field-level provenance', async () => {
    expect(parseItalianHours('Orario continuato da lunedì a sabato: 8.30-20.00; domenica chiuso')).toEqual(expect.arrayContaining([
      { dayOfWeek: 'monday', opens: '08:30', closes: '20:00' },
      { dayOfWeek: 'sunday', opens: '', closes: '', isClosed: true },
    ]));
    const result = await enrichPharmacyRecords([pharmacy], localConfig({
      sources: [{ ...enrichmentConfig.sources[0] }],
    }), {
      checkedAt,
      fetchDocument: async () => municipalityHtml,
    });
    const record = result.records[pharmacy.id];

    expect(result.warnings).toEqual([]);
    expect(record).toMatchObject({
      checkedAt,
      phone: '+390332227362',
      contactEmail: 'farmaciadicasciago@enterpoint.it',
      openingHours: expect.arrayContaining([
        { dayOfWeek: 'monday', opens: '08:30', closes: '20:00' },
        { dayOfWeek: 'saturday', opens: '08:30', closes: '20:00' },
      ]),
      services: ['Consegna a domicilio', 'Accesso senza barriere'],
    });
    expect(record.externalSources).toEqual([expect.objectContaining({
      label: 'Comune di Casciago',
      sourceType: 'official',
      sourceUpdatedAt: '2024-05-27T11:04:52.000Z',
      status: 'verified',
    })]);
    expect(record.fieldSources?.openingHours).toMatchObject({ sourceType: 'official', checkedAt });
  });

  it('does not publish facts when an allow-listed page fails identity matching', async () => {
    const result = await enrichPharmacyRecords([pharmacy], localConfig({
      sources: [{ ...enrichmentConfig.sources[0] }],
    }), {
      checkedAt,
      fetchDocument: async () => '<html><body><h1>Altra farmacia</h1><p>Varese</p></body></html>',
    });

    expect(result.records[pharmacy.id]).toEqual({ checkedAt });
    expect(result.warnings).toEqual([expect.stringContaining('page did not match it-msal-3907')]);
  });

  it('extracts only the matched phone from an allow-listed official PDF row', async () => {
    const source = {
      id: 'casciago-ats-insubria-2025',
      pharmacyId: pharmacy.id,
      kind: 'pdf',
      url: 'https://www.ats-insubria.it/documentazione?catid=1048&id=3760&m=0&task=download.send',
      label: 'ATS Insubria',
      sourceType: 'official',
      fields: ['phone'],
      status: 'active',
    } as const;
    expect(extractPdfFacts(atsPdfText, pharmacy, source)).toMatchObject({
      matched: true,
      facts: { phone: '0332227362' },
      sourceUpdatedAt: '2025-07-01T00:00:00.000Z',
    });

    const result = await enrichPharmacyRecords([pharmacy], localConfig({ sources: [source] }), {
      checkedAt,
      fetchPdfText: async () => atsPdfText,
    });
    expect(result.warnings).toEqual([]);
    expect(result.records[pharmacy.id]).toMatchObject({ phone: '0332227362' });
    expect(result.records[pharmacy.id].externalSources).toEqual([expect.objectContaining({
      label: 'ATS Insubria',
      sourceType: 'official',
      fields: ['phone'],
      sourceUpdatedAt: '2025-07-01T00:00:00.000Z',
    })]);
  });

  it('publishes San Giorgio phone from the pharmaSuisse source with field provenance and ignores mobile/hours', async () => {
    expect(sanGiorgioSource).toMatchObject({
      pharmacyId: sanGiorgio.id,
      kind: 'html',
      url: 'https://vostra-farmacia.ch/it/179/pharmacy',
      sourceType: 'association',
      fields: ['phone'],
      status: 'active',
    });

    const result = await enrichPharmacyRecords([sanGiorgio], localConfig({
      sources: [sanGiorgioSource],
    }), {
      checkedAt,
      fetchDocument: async () => sanGiorgioHtml,
    });
    const record = result.records[sanGiorgio.id];

    expect(result.warnings).toEqual([]);
    expect(record).toMatchObject({ phone: '+41 91 945 41 01' });
    expect(record).not.toHaveProperty('openingHours');
    expect(record.fieldSources?.phone).toMatchObject({
      url: sanGiorgioSource.url,
      sourceType: 'association',
      checkedAt,
    });
    expect(record.externalSources).toEqual([expect.objectContaining({
      url: sanGiorgioSource.url,
      label: 'pharmaSuisse — Vostra Farmacia',
      sourceType: 'association',
      fields: ['phone'],
      status: 'verified',
    })]);
    expect(mergePharmacyEnrichment(sanGiorgio, record).phone).toBe('+41 91 945 41 01');
  });

  it('selects a labelled primary phone when HTML has multiple tel links and fails closed when labels are ambiguous', async () => {
    const mobileFirstHtml = sanGiorgioHtml.replace(
      /(<li><h4>Telefono<\/h4>[\s\S]*?<\/li>\s*)(<li><h4>Mobile<\/h4>[\s\S]*?<\/li>)/,
      '$2$1',
    );
    const sourceConfig = localConfig({ sources: [sanGiorgioSource] });
    const reordered = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
      checkedAt,
      fetchDocument: async () => mobileFirstHtml,
    });
    expect(reordered.records[sanGiorgio.id].phone).toBe('+41 91 945 41 01');

    const ambiguous = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <a href="tel:+41919454101">+41 91 945 41 01</a>
          <a href="tel:+41793257262">+41 79 325 72 62</a>
        </body></html>`,
    });
    expect(ambiguous.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(ambiguous.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');
  });

  it.each([
    { name: 'first-party phone on its own row', expected: true },
    { name: 'mixed contact labels on the same row', separator: ' ', expected: false },
    { name: 'municipal footer telephone', sourceType: 'official', expected: false },
    { name: 'another telephone elsewhere', extra: '<footer><a href="tel:0000000003">Altro</a></footer>', expected: false },
    { name: 'conflicting accessible label', attributes: 'aria-label="Mobile"', expected: false },
    { name: 'matching accessible label in an ambiguous paragraph', attributes: 'aria-label="Telefono"', expected: false },
    { name: 'same pharmacy name with another civic number', address: 'Via degli Esempi 88', expected: false },
    { name: 'page unavailable', unavailable: true, expected: false },
  ])('limits the separate-row phone fallback to a $name', async ({
    expected, separator = '<br>\n', sourceType = 'pharmacy', extra = '', attributes = '',
    address = 'Via degli Esempi 8', unavailable = false,
  }) => {
    const branch = {
      ...pharmacy, id: 'synthetic-phone-branch', name: 'Farmacia Esempio',
      city: 'Esempi', address: 'Via degli Esempi 8', postalCode: '00000', phone: undefined,
    };
    const source = {
      id: 'synthetic-phone-branch', pharmacyId: branch.id, url: 'https://pharmacy.example/',
      label: 'Sede sintetica', kind: 'html', sourceType, fields: ['phone'], status: 'active',
    };
    const result = await enrichPharmacyRecords([branch], localConfig({ sources: [source] }), {
      checkedAt,
      fetchDocument: async () => {
        if (unavailable) throw new Error('HTTP 404');
        return '<h1>Farmacia Esempio</h1><div>' + address + ', 00000 Esempi</div>'
          + '<p>Contatti<br>\ntel <a href="tel:0000000001" ' + attributes + '>0000000001</a>'
          + separator + 'WhatsApp <a href="https://wa.me/0000000002">0000000002</a></p>' + extra
          + '<section><h2>Festivi</h2><p>25 dicembre: chiuso</p><p>Turni di guardia</p></section>';
      },
    });
    const record = result.records[branch.id];
    if (expected) {
      expect(record.phone).toBe('0000000001');
      expect(record.fieldSources).toEqual({ phone: { url: source.url, sourceType, checkedAt } });
    } else {
      expect(record).not.toHaveProperty('phone');
      expect(record).not.toHaveProperty('fieldSources');
    }
    expect(record).not.toHaveProperty('openingHours');
    expect(record).not.toHaveProperty('duty');
  });

  it.each([
    { primaryLabel: 'Telefono', secondaryLabel: 'Cellulare' },
    { primaryLabel: 'Telefon', secondaryLabel: 'Mobil' },
    { primaryLabel: 'Téléphone', secondaryLabel: 'Portable' },
  ])('keeps per-link ownership in one contact item for $primaryLabel/$secondaryLabel in either order', async ({ primaryLabel, secondaryLabel }) => {
    const sourceConfig = localConfig({ sources: [sanGiorgioSource] });
    const contactSets = [
      [
        { label: primaryLabel, phone: '+41 91 945 41 01' },
        { label: secondaryLabel, phone: '+41 79 325 72 62' },
      ],
      [
        { label: secondaryLabel, phone: '+41 79 325 72 62' },
        { label: primaryLabel, phone: '+41 91 945 41 01' },
      ],
    ];

    for (const contacts of contactSets) {
      const contactHtml = `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <ul><li>${contacts.map(({ label, phone }) => (
            `<h4>${label}</h4><a href="tel:${phone.replace(/\s/g, '')}">${phone}</a>`
          )).join('')}</li></ul>
        </body></html>`;
      const result = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
        checkedAt,
        fetchDocument: async () => contactHtml,
      });
      expect(result.records[sanGiorgio.id].phone).toBe('+41 91 945 41 01');
    }

    const secondaryOnly = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <ul><li><h4>${secondaryLabel}</h4><a href="tel:+41793257262">+41 79 325 72 62</a></li></ul>
        </body></html>`,
    });
    expect(secondaryOnly.records[sanGiorgio.id]).not.toHaveProperty('phone');
  });

  it('associates an adjacent table header with its own phone link', async () => {
    const sourceConfig = localConfig({ sources: [sanGiorgioSource] });
    const tableCases = [
      `
        <table>
          <thead><tr><th scope="col">Telefono</th><th scope="col">Mobile</th></tr></thead>
          <tbody><tr>
            <td><a href="tel:+41919454101">+41 91 945 41 01</a></td>
            <td><a href="tel:+41793257262">+41 79 325 72 62</a></td>
          </tr></tbody>
        </table>`,
      `
        <table><tbody>
          <tr><th scope="row">Téléphone</th><td><a href="tel:+41919454101">+41 91 945 41 01</a></td></tr>
          <tr><th scope="row">Portable</th><td><a href="tel:+41793257262">+41 79 325 72 62</a></td></tr>
        </tbody></table>`,
    ];

    for (const table of tableCases) {
      const result = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
        checkedAt,
        fetchDocument: async () => `
          <html><body><h1>Farmacia San Giorgio</h1>
            <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>${table}
          </body></html>`,
      });
      expect(result.records[sanGiorgio.id].phone).toBe('+41 91 945 41 01');
    }
  });

  it('combines all unspanned column headers across thead rows and fails on conflicting duplicates', async () => {
    const sourceConfig = localConfig({ sources: [sanGiorgioSource] });
    const multipleRows = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <table><thead>
            <tr><th scope="col">Contatti</th><th scope="col">Contatti</th></tr>
            <tr><th scope="col">Telefono</th><th scope="col">Mobile</th></tr>
            <tr><th scope="col">Telefon</th><th scope="col">Mobil</th></tr>
          </thead><tbody><tr>
            <td><a href="tel:+41919454101">+41 91 945 41 01</a></td>
            <td><a href="tel:+41793257262">+41 79 325 72 62</a></td>
          </tr></tbody></table>
        </body></html>`,
    });
    expect(multipleRows.records[sanGiorgio.id].phone).toBe('+41 91 945 41 01');

    const conflictingRows = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <table><thead>
            <tr><th scope="col">Telefono</th><th scope="col">Mobile</th></tr>
            <tr><th scope="col">Mobile</th><th scope="col">Telefono</th></tr>
          </thead><tbody><tr>
            <td><a href="tel:+41919454101">+41 91 945 41 01</a></td>
            <td><a href="tel:+41793257262">+41 79 325 72 62</a></td>
          </tr></tbody></table>
        </body></html>`,
    });
    expect(conflictingRows.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(conflictingRows.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');

    const duplicateTheadSections = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <table>
            <thead><tr><th scope="col">Telefono</th></tr></thead>
            <thead><tr><th scope="col">Mobile</th></tr></thead>
            <tbody><tr><td><a href="tel:+41919454101">+41 91 945 41 01</a></td></tr></tbody>
          </table>
        </body></html>`,
    });
    expect(duplicateTheadSections.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(duplicateTheadSections.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');

    const spanningHeader = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <table><thead>
            <tr><th scope="col" colspan="2">Telefono</th></tr>
            <tr><th scope="col">Fisso</th><th scope="col">Mobile</th></tr>
          </thead><tbody><tr>
            <td><a href="tel:+41919454101">+41 91 945 41 01</a></td>
            <td><a href="tel:+41793257262">+41 79 325 72 62</a></td>
          </tr></tbody></table>
        </body></html>`,
    });
    expect(spanningHeader.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(spanningHeader.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');
  });

  it('requires a matching thead stub before mapping row-header tables by column position', async () => {
    const sourceConfig = localConfig({ sources: [sanGiorgioSource] });
    const withoutStub = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <table><thead><tr>
            <th scope="col">Telefono</th><th scope="col">Mobile</th>
          </tr></thead><tbody><tr>
            <th scope="row">Farmacia San Giorgio</th>
            <td><a href="tel:+41919454101">+41 91 945 41 01</a></td>
            <td><a href="tel:+41793257262">+41 79 325 72 62</a></td>
          </tr></tbody></table>
        </body></html>`,
    });
    expect(withoutStub.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(withoutStub.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');

    const withStub = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <table><thead><tr>
            <th scope="col">Farmacia</th><th scope="col">Telefono</th><th scope="col">Mobile</th>
          </tr></thead><tbody><tr>
            <th scope="row">Farmacia San Giorgio</th>
            <td><a href="tel:+41919454101">+41 91 945 41 01</a></td>
            <td><a href="tel:+41793257262">+41 79 325 72 62</a></td>
          </tr></tbody></table>
        </body></html>`,
    });
    expect(withStub.records[sanGiorgio.id].phone).toBe('+41 91 945 41 01');
  });

  it.each([
    { primaryLabel: 'Telefono', secondaryLabel: 'Cellulare' },
    { primaryLabel: 'Telefon', secondaryLabel: 'Mobil' },
    { primaryLabel: 'Téléphone', secondaryLabel: 'Portable' },
  ])('resolves unique external aria-labelledby terms for $primaryLabel/$secondaryLabel', async ({ primaryLabel, secondaryLabel }) => {
    const result = await enrichPharmacyRecords([sanGiorgio], localConfig({ sources: [sanGiorgioSource] }), {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <span id="primary-phone-label">${primaryLabel}</span>
          <span id="secondary-phone-label">${secondaryLabel}</span>
          <ul>
            <li><a aria-labelledby="secondary-phone-label" href="tel:+41793257262">+41 79 325 72 62</a></li>
            <li><a aria-labelledby="primary-phone-label" href="tel:+41919454101">+41 91 945 41 01</a></li>
          </ul>
        </body></html>`,
    });
    expect(result.records[sanGiorgio.id].phone).toBe('+41 91 945 41 01');
  });

  it('lets a valid current-link IDREF resolve ownership after an earlier tel link without reusing its label', async () => {
    const sourceConfig = localConfig({ sources: [sanGiorgioSource] });
    const contactSets = [
      [
        { labelId: 'primary-phone-label', phone: '+41 91 945 41 01' },
        { labelId: 'secondary-phone-label', phone: '+41 79 325 72 62' },
      ],
      [
        { labelId: 'secondary-phone-label', phone: '+41 79 325 72 62' },
        { labelId: 'primary-phone-label', phone: '+41 91 945 41 01' },
      ],
    ];

    for (const contacts of contactSets) {
      const result = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
        checkedAt,
        fetchDocument: async () => `
          <html><body><h1>Farmacia San Giorgio</h1>
            <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
            <span id="primary-phone-label">Telefono</span>
            <span id="secondary-phone-label">Mobile</span>
            <ul><li>${contacts.map(({ labelId, phone }) => (
              `<a aria-labelledby="${labelId}" href="tel:${phone.replace(/\s/g, '')}">${phone}</a>`
            )).join('')}</li></ul>
          </body></html>`,
      });
      expect(result.records[sanGiorgio.id].phone).toBe('+41 91 945 41 01');
    }

    const conflictingLabels = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <ul><li><h4>Telefono</h4>
            <a aria-label="Mobile" href="tel:+41793257262">+41 79 325 72 62</a>
          </li></ul>
        </body></html>`,
    });
    expect(conflictingLabels.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(conflictingLabels.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');
  });

  it('fails closed for unresolved, duplicate, or conflicting external aria-labelledby ids', async () => {
    const sourceConfig = localConfig({ sources: [sanGiorgioSource] });
    const labeledHtml = [
      '<a aria-labelledby="missing-label" href="tel:+41919454101">+41 91 945 41 01</a>',
      '<span id="duplicate-label">Telefono</span><span id="duplicate-label">Mobile</span><a aria-labelledby="duplicate-label" href="tel:+41919454101">+41 91 945 41 01</a>',
      '<span id="primary-label">Telefono</span><span id="mobile-label">Mobile</span><a aria-labelledby="primary-label mobile-label" href="tel:+41919454101">+41 91 945 41 01</a>',
    ];

    for (const labels of labeledHtml) {
      const result = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
        checkedAt,
        fetchDocument: async () => `
          <html><body><h1>Farmacia San Giorgio</h1>
            <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>${labels}
          </body></html>`,
      });
      expect(result.records[sanGiorgio.id]).not.toHaveProperty('phone');
      expect(result.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');
    }
  });

  it.each([
    { primaryLabel: 'Telefono', secondaryLabel: 'Cellulare' },
    { primaryLabel: 'Telefon', secondaryLabel: 'Mobil' },
    { primaryLabel: 'Téléphone', secondaryLabel: 'Portable' },
  ])('associates definition-list terms with their own numbers for $primaryLabel/$secondaryLabel', async ({ primaryLabel, secondaryLabel }) => {
    const sourceConfig = localConfig({ sources: [sanGiorgioSource] });
    const contactSets = [
      [
        { label: primaryLabel, phone: '+41 91 945 41 01' },
        { label: secondaryLabel, phone: '+41 79 325 72 62' },
      ],
      [
        { label: secondaryLabel, phone: '+41 79 325 72 62' },
        { label: primaryLabel, phone: '+41 91 945 41 01' },
      ],
    ];

    for (const contacts of contactSets) {
      const result = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
        checkedAt,
        fetchDocument: async () => `
          <html><body><h1>Farmacia San Giorgio</h1>
            <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
            <dl>${contacts.map(({ label, phone }) => (
              `<dt>${label}</dt><dd><a href="tel:${phone.replace(/\s/g, '')}">${phone}</a></dd>`
            )).join('')}</dl>
          </body></html>`,
      });
      expect(result.records[sanGiorgio.id].phone).toBe('+41 91 945 41 01');
    }

    const secondaryOnly = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <dl><dt>${secondaryLabel}</dt><dd><a href="tel:+41793257262">+41 79 325 72 62</a></dd></dl>
        </body></html>`,
    });
    expect(secondaryOnly.records[sanGiorgio.id]).not.toHaveProperty('phone');
  });

  it.each([
    ['Mobile', 'Telefono'],
    ['Telefono', 'Mobile'],
  ])('fails closed when definition terms conflict: %s / %s', async (...terms) => {
    const result = await enrichPharmacyRecords([sanGiorgio], localConfig({ sources: [sanGiorgioSource] }), {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <dl>${terms.map((term) => `<dt>${term}</dt>`).join('')}
            <dd><a href="tel:+41793257262">+41 79 325 72 62</a></dd>
          </dl>
        </body></html>`,
    });
    expect(result.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(result.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');
  });

  it.each([
    ['Mobile', 'Telefono'],
    ['Telefono', 'Mobile'],
  ])('fails closed when separate labels conflict before one phone link: %s / %s', async (...labels) => {
    const result = await enrichPharmacyRecords([sanGiorgio], localConfig({ sources: [sanGiorgioSource] }), {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <ul><li>${labels.map((label) => `<h4>${label}</h4>`).join('')}
            <a href="tel:+41793257262">+41 79 325 72 62</a>
          </li></ul>
        </body></html>`,
    });
    expect(result.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(result.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');
  });

  it('does not reuse a phone label after a discarded tel link in the same contact item', async () => {
    const pharmacyWithExistingPhone = { ...sanGiorgio, phone: '+41 91 945 41 01' };
    const result = await enrichPharmacyRecords([pharmacyWithExistingPhone], localConfig({ sources: [sanGiorgioSource] }), {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <ul><li><h4>Telefono</h4>
            <a href="tel:123">int. 123</a>
            <a href="tel:+41919454101">+41 91 945 41 01</a>
          </li></ul>
        </body></html>`,
    });
    expect(result.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(result.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');
  });

  it('does not treat a label inside a discarded tel link as owned by the next link', async () => {
    const pharmacyWithExistingPhone = { ...sanGiorgio, phone: '+41 91 945 41 01' };
    const result = await enrichPharmacyRecords([pharmacyWithExistingPhone], localConfig({ sources: [sanGiorgioSource] }), {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <ul><li>
            <a href="tel:123"><span>Telefono</span>int. 123</a>
            <a href="tel:+41919454101">+41 91 945 41 01</a>
          </li></ul>
        </body></html>`,
    });
    expect(result.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(result.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');
  });

  it('allows a separate sibling label after a discarded tel link to own the next link', async () => {
    const result = await enrichPharmacyRecords([sanGiorgio], localConfig({ sources: [sanGiorgioSource] }), {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <ul><li>
            <a href="tel:123">int. 123</a>
            <span>Telefono</span>
            <a href="tel:+41919454101">+41 91 945 41 01</a>
          </li></ul>
        </body></html>`,
    });
    expect(result.records[sanGiorgio.id].phone).toBe('+41 91 945 41 01');
  });

  it('keeps an unknown table context from erasing a prior-link ownership reset', async () => {
    const pharmacyWithExistingPhone = { ...sanGiorgio, phone: '+41 91 945 41 01' };
    const result = await enrichPharmacyRecords([pharmacyWithExistingPhone], localConfig({ sources: [sanGiorgioSource] }), {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <table><tbody><tr><td><strong>Telefono</strong>
            <a href="tel:123">int. 123</a>
            <a href="tel:+41919454101">+41 91 945 41 01</a>
          </td></tr></tbody></table>
        </body></html>`,
    });
    expect(result.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(result.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');
  });

  it('recognizes terms inside a grouped definition-list wrapper', async () => {
    const result = await enrichPharmacyRecords([sanGiorgio], localConfig({ sources: [sanGiorgioSource] }), {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <dl><div><dt>Mobile</dt>
            <dd><a href="tel:+41793257262">+41 79 325 72 62</a></dd>
          </div></dl>
        </body></html>`,
    });
    expect(result.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(result.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');
  });

  it('lets a per-link table label refine a general phone column and rejects conflicting labels', async () => {
    const sourceConfig = localConfig({ sources: [sanGiorgioSource] });
    const mobileUnderPhoneHeader = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <table><thead><tr><th scope="col">Telefono</th></tr></thead>
            <tbody><tr><td><strong>Mobile</strong>
              <a href="tel:+41793257262">+41 79 325 72 62</a>
            </td></tr></tbody>
          </table>
        </body></html>`,
    });
    expect(mobileUnderPhoneHeader.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(mobileUnderPhoneHeader.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');

    const conflictingLabel = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <table><thead><tr><th scope="col">Telefono</th></tr></thead>
            <tbody><tr><td><strong>Telefono / Mobile</strong>
              <a href="tel:+41919454101">+41 91 945 41 01</a>
            </td></tr></tbody>
          </table>
        </body></html>`,
    });
    expect(conflictingLabel.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(conflictingLabel.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');

    const conflictingRowHeader = await enrichPharmacyRecords([sanGiorgio], sourceConfig, {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <table><tbody><tr>
            <th scope="row">Mobile</th>
            <td><strong>Telefono</strong>
              <a href="tel:+41919454101">+41 91 945 41 01</a>
            </td>
          </tr></tbody></table>
        </body></html>`,
    });
    expect(conflictingRowHeader.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(conflictingRowHeader.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');
  });

  it('fails closed when one contact label combines phone and mobile markers for multiple numbers', async () => {
    const result = await enrichPharmacyRecords([sanGiorgio], localConfig({ sources: [sanGiorgioSource] }), {
      checkedAt,
      fetchDocument: async () => `
        <html><body><h1>Farmacia San Giorgio</h1>
          <p>Via alle Scuole 28, 6946 Ponte Capriasca</p>
          <ul><li><h4>Telefono / Mobile</h4>
            <a href="tel:+41919454101">+41 91 945 41 01</a>
            <a href="tel:+41793257262">+41 79 325 72 62</a>
          </li></ul>
        </body></html>`,
    });
    expect(result.records[sanGiorgio.id]).not.toHaveProperty('phone');
    expect(result.records[sanGiorgio.id]).not.toHaveProperty('fieldSources');
  });

  it('publishes only the identity-matched Bregnano phone from the ATS Insubria PDF', async () => {
    expect(bregnanoSource).toMatchObject({
      pharmacyId: bregnano.id,
      kind: 'pdf',
      url: 'https://www.ats-insubria.it/amministrazione-trasparente-cat?catid=1048&id=3760%3Aelenco-farmacie&task=download.send',
      sourceType: 'official',
      fields: ['phone'],
      status: 'active',
    });

    const result = await enrichPharmacyRecords([bregnano], localConfig({
      sources: [bregnanoSource],
    }), {
      checkedAt,
      fetchPdfText: async () => bregnanoPdfText,
    });
    const record = result.records[bregnano.id];

    expect(result.warnings).toEqual([]);
    expect(record).toMatchObject({ phone: '0314978928' });
    expect(record).not.toHaveProperty('openingHours');
    expect(record.fieldSources?.phone).toMatchObject({
      url: bregnanoSource.url,
      sourceType: 'official',
      checkedAt,
    });
    expect(record.externalSources).toEqual([expect.objectContaining({
      url: bregnanoSource.url,
      label: 'ATS Insubria — Elenco farmacie (04.09.2026)',
      sourceType: 'official',
      fields: ['phone'],
      status: 'verified',
    })]);
    expect(mergePharmacyEnrichment(bregnano, record).phone).toBe('0314978928');
    expect(extractPdfFacts(bregnanoPdfText, {
      ...bregnano,
      address: 'Viale Kennedy, 99/M',
    }, bregnanoSource)).toMatchObject({ matched: false, facts: {} });
  });

  it('rejects an official PDF row that lacks the pharmacy identity anchors', async () => {
    const result = await enrichPharmacyRecords([pharmacy], localConfig({
      sources: [{
        id: 'wrong-pdf',
        pharmacyId: pharmacy.id,
        kind: 'pdf',
        url: 'https://example.com/pharmacies.pdf',
        label: 'Unrelated PDF',
        sourceType: 'official',
        fields: ['phone'],
        status: 'active',
      }],
    }), {
      checkedAt,
      fetchPdfText: async () => 'CASCIAGO FARMACIA DEL BORGO VIA MATTEOTTI, 43 0332111222 VARESE',
    });
    expect(result.records[pharmacy.id]).toEqual({ checkedAt });
    expect(result.warnings).toEqual([expect.stringContaining('PDF did not match it-msal-3907')]);
  });

  it('extracts a matched VAT number from a public legal-entity document', async () => {
    const source = {
      id: 'casciago-pnrr-2026-0218',
      pharmacyId: pharmacy.id,
      kind: 'pdf',
      url: 'https://www.strutturapnrr.gov.it/media/2ilmk4mv/260310-decreto-n-32-2026-di-erogazione-fr25-ddg-40-n-01-signed.pdf',
      label: 'Struttura di missione PNRR',
      sourceType: 'official',
      fields: ['vatNumber'],
      status: 'active',
    } as const;
    expect(extractPdfFacts(pnrrPdfText, pharmacy, source)).toMatchObject({
      matched: true,
      facts: { vatNumber: '04109170128' },
    });

    const result = await enrichPharmacyRecords([pharmacy], localConfig({ sources: [source] }), {
      checkedAt,
      fetchPdfText: async () => pnrrPdfText,
    });
    expect(result.warnings).toEqual([]);
    expect(result.records[pharmacy.id]).toMatchObject({ vatNumber: '04109170128' });
    expect(result.records[pharmacy.id].fieldSources?.vatNumber).toMatchObject({ sourceType: 'official' });
  });

  it('does not copy one PDF row VAT number to a different matched pharmacy row', () => {
    const alpha = { ...pharmacy, name: 'Farmacia Alfa', city: 'Roma', address: 'Via Alfa 1', phone: '' };
    const beta = { ...pharmacy, name: 'Farmacia Beta', city: 'Milano', address: 'Via Beta 2', phone: '' };
    const source = { fields: ['vatNumber'] } as const;
    const pdf = 'Farmacia Alfa Via Alfa 1 Roma P. IVA 12345678901; Farmacia Beta Via Beta 2 Milano';

    expect(extractPdfFacts(pdf, alpha, source).facts.vatNumber).toBe('12345678901');
    expect(extractPdfFacts(pdf, beta, source).facts.vatNumber).toBeUndefined();
    const nextEntity = 'Farmacia Alfa\nVia Alfa 1 Roma\nBeta SRL\nP. IVA 12345678901';
    expect(extractPdfFacts(nextEntity, alpha, source).facts.vatNumber).toBeUndefined();
  });

  it('accepts a public directory address that abbreviates the official street name', async () => {
    const source = {
      id: 'casciago-atoka-legal-entity',
      pharmacyId: pharmacy.id,
      kind: 'html',
      url: 'https://atoka.io/public/it/azienda/farmacia-internazionale-di-casciago-del-dott-massimo-de-bernardi-c-sas/7601ad2f09a8',
      label: 'Atoka — scheda impresa pubblica',
      sourceType: 'directory',
      fields: ['vatNumber'],
      status: 'active',
    } as const;
    const result = await enrichPharmacyRecords([pharmacy], localConfig({ sources: [source] }), {
      checkedAt,
      fetchDocument: async () => atokaLegalEntityHtml,
    });
    expect(result.warnings).toEqual([]);
    expect(result.records[pharmacy.id]).toMatchObject({ vatNumber: '04109170128' });
    expect(result.records[pharmacy.id].externalSources).toEqual([expect.objectContaining({
      sourceType: 'directory',
      fields: ['vatNumber'],
    })]);
  });

  it('ritira la partita IVA della società precedente e conserva i fatti della sede', async () => {
    const oldName = 'Farmàcia Alfa, Dott. Esempio & C. S.a.s.';
    const base = { ...pharmacy, name: oldName };
    const sources = [
      { id: 'pdf-societa', url: 'https://registro.example/documento.pdf', kind: 'pdf', sourceType: 'official', fields: ['vatNumber'] },
      { id: 'pagina-societa', url: 'https://farmacia.example/', kind: 'html', sourceType: 'pharmacy', fields: ['vatNumber', 'phone'] },
    ].map((source) => ({ ...source, pharmacyId: base.id, status: 'active', label: source.id }));
    const config = localConfig({ sources });
    const options = {
      checkedAt,
      fetchPdfText: async () => `Farmacia Alfa Esempio & C SAS\n${base.address}, ${base.city}\nP.IVA 12345678901`,
      fetchDocument: async () => `<h1>${oldName.replace('&', '&amp;')}</h1><p>${base.address}, ${base.city}</p>`
        + '<p>P.IVA 12345678901</p><a href="tel:+390000000001">Telefono</a>',
    };
    const first = await enrichPharmacyRecords([base], config, options);
    const record = first.records[base.id];
    expect(record.fieldSources.vatNumber).toMatchObject({
      url: sources[0].url, legalEntityName: 'Farmacia Alfa Esempio & C SAS',
    });
    expect(record.externalSources).toHaveLength(2);
    expect(record.phone).toBe('+390000000001');
    const previous = { records: { [base.id]: { ...record, googlePlaceId: 'test-place-id' } } };
    const reformatted = await enrichPharmacyRecords([{ ...base, name: 'FARMACIA ALFA ESEMPIO & C società in accomandita semplice' }],
      localConfig(), { previous });
    expect(reformatted.records[base.id].vatNumber).toBe('12345678901');
    expect(reformatted.warnings).toEqual([]);

    const changed = await enrichPharmacyRecords([{ ...base, name: 'Farmacia Alfa Esempio & C SRL' }],
      config, { ...options, previous });
    expect(changed.records[base.id]).toMatchObject({
      phone: record.phone,
      googlePlaceId: 'test-place-id',
      externalSources: [expect.objectContaining({ url: sources[1].url, fields: ['phone'] })],
    });
    expect(changed.records[base.id]).not.toHaveProperty('vatNumber');
    expect(changed.records[base.id].fieldSources).not.toHaveProperty('vatNumber');
    expect(changed.warnings).toContainEqual(expect.stringContaining('partita IVA ritirata'));
    expect(record.vatNumber).toBe('12345678901');
  });

  it.each([
    ['la riga nomina un altro gestore', '<p>Gestore Beta SRL, P.IVA 12345678901</p>', undefined],
    ['il gestore sta nella riga precedente', '<p>Gestore: Beta SRL</p><p>P.IVA 12345678901</p>', undefined],
    ['il gestore sta dopo un a capo', '<p>Gestore Beta<br>P.IVA 12345678901</p>', undefined],
    ['la riga nomina la farmacia e poi un terzo', '<p>Farmacia Alfa SRL, gestore Beta, P.IVA 12345678901</p>', undefined],
    ['un testo libero separa il titolo dal numero', '<p>Sito a cura di Mario Esempio</p><p>P.IVA 12345678901</p>', undefined],
    ['la riga nomina la stessa società', '<p>Gestore Beta</p><p>Farmacia Alfa S.r.l., Via Alfa 1, P.IVA 12345678901</p>', '12345678901'],
    ['due numeri attribuiti alla stessa società', '<p>P.IVA 12345678901</p><p>Farmacia Alfa SRL, P.IVA 10987654321</p>', undefined],
    ['un secondo titolo invita a iscriversi', '<p>P.IVA 12345678901</p><h1>Iscriviti ora</h1><p>Editore Beta SRL, P.IVA 10987654321</p>', '12345678901'],
    ['solo recapiti seguono il titolo', '<div><span>Sede legale:</span> Via Alfa 1, 00000 Esempi</div><div><span>P.IVA:</span> 12345678901</div>', '12345678901'],
  ])('lega la partita IVA alla società del titolo: %s', async (_label, rows, expected) => {
    const alfa = { ...pharmacy, name: 'Farmacia Alfa SRL', address: 'Via Alfa 1', city: 'Esempi' };
    const source = { id: 'pagina', pharmacyId: alfa.id, kind: 'html', url: 'https://farmacia.example/', label: 'Pagina', sourceType: 'pharmacy', fields: ['vatNumber'], status: 'active' };
    const result = await enrichPharmacyRecords([alfa], localConfig({ sources: [source] }), {
      checkedAt,
      fetchDocument: async () => `<main><h1>Farmacia Alfa SRL</h1>${rows}<p>Via Alfa 1, 00000 Esempi</p></main>`,
    });
    expect(result.records[alfa.id]?.vatNumber).toBe(expected);
  });

  it('usa il nome ufficiale di Casciago per il titolo dopo il cambio societario', () => {
    const renamed = { ...pharmacy, name: 'LAFARMACIA.CASCIAGO SRL' };
    expect(pharmacyNameForSeo(renamed.name)).toBe('LAFARMACIA.CASCIAGO');
    expect(buildPharmacyTitle(renamed, [renamed])).toBe('LAFARMACIA.CASCIAGO — Casciago');
  });

  it('does not accept a city-only street token as an HTML identity match', async () => {
    const cityStreetPharmacy = { ...pharmacy, id: 'it-test-roma', name: 'Farmacia Roma', city: 'Roma', address: 'Via Roma 1', phone: '' };
    const source = {
      pharmacyId: cityStreetPharmacy.id,
      kind: 'html',
      url: 'https://example.com/farmacia-roma',
      label: 'Public directory',
      sourceType: 'directory',
      fields: ['phone'],
      status: 'active',
    } as const;
    const result = await enrichPharmacyRecords([cityStreetPharmacy], localConfig({ sources: [source] }), {
      checkedAt,
      fetchDocument: async () => '<html><body><h1>Farmacia Roma</h1><p>Roma 1</p><a href="tel:+39000000000">+39 000 000000</a></body></html>',
    });

    expect(result.records[cityStreetPharmacy.id]).toEqual({ checkedAt });
    expect(result.warnings).toEqual([expect.stringContaining('page did not match it-test-roma')]);
  });

  it('uses Google Places only through the authorised API adapter and excludes ratings', async () => {
    let request: { url: string; init: Record<string, any> } | undefined;
    const result = await enrichPharmacyRecords([pharmacy], localConfig({
      providers: {
        googlePlaces: { enabled: true, pharmacyIds: [pharmacy.id] },
        facebook: { enabled: false, pharmacyIds: [] },
      },
    }), {
      checkedAt,
      now: () => Date.parse(checkedAt),
      googleApiKey: 'test-google-key',
      fetchJson: async (url: string, init: Record<string, any>) => {
        request = { url, init };
        return {
          places: [{
            id: 'ChIJ3907',
            displayName: { text: pharmacy.name },
            formattedAddress: `${pharmacy.address}, ${pharmacy.city}`,
            internationalPhoneNumber: '+39 0332 227362',
            websiteUri: 'https://farmacia.example/',
            googleMapsUri: 'https://maps.google.com/?cid=3907',
            regularOpeningHours: { periods: [{ open: { day: 1, hour: 8, minute: 30 }, close: { day: 1, hour: 20, minute: 0 } }] },
            rating: 5,
            userRatingCount: 99,
          }] as any,
        };
      },
    });

    expect(request?.url).toBe('https://places.googleapis.com/v1/places:searchText');
    expect(request?.init.method).toBe('POST');
    expect(request?.init.headers['X-Goog-Api-Key']).toBe('test-google-key');
    expect(request?.init.headers['X-Goog-FieldMask']).toBe('places.id,places.displayName,places.formattedAddress');
    expect(result.warnings).toEqual([]);
    expect(result.records[pharmacy.id]).toMatchObject({
      googlePlaceId: 'ChIJ3907',
    });
    expect(result.records[pharmacy.id]).not.toHaveProperty('phone');
    expect(result.records[pharmacy.id]).not.toHaveProperty('website');
    expect(result.records[pharmacy.id]).not.toHaveProperty('openingHours');
    expect(JSON.stringify(result.records[pharmacy.id])).not.toContain('rating');
    expect(result.records[pharmacy.id].externalSources).toEqual([expect.objectContaining({
      sourceType: 'google_business_profile',
      placeId: 'ChIJ3907',
      fields: [],
    })]);
    expect(validatePharmacyEnrichmentSnapshot(buildPharmacyEnrichmentSnapshot(
      { schemaVersion: 1, generatedAt: checkedAt, records: {}, warnings: [] },
      result,
      checkedAt,
    ))).toEqual([]);
  });

  it.each(['', 'invalid', '2026-12'])('skips a missing, invalid or stale reservation (%s) after the reset', async (googleReservationMonth) => {
    const checkedAt = '2027-01-01T08:00:00Z';
    let calls = 0;
    const result = await enrichPharmacyRecords([pharmacy], localConfig({
      providers: {
        googlePlaces: { enabled: true, pharmacyIds: [pharmacy.id] },
        facebook: { enabled: false, pharmacyIds: [] },
      },
    }), {
      checkedAt,
      googleReservationMonth,
      now: () => Date.parse(checkedAt),
      googleApiKey: 'test-google-key',
      fetchJson: async () => { calls++; return { places: [] }; },
    });
    expect(calls).toBe(0);
    expect(result.warnings).toEqual([expect.stringContaining('current Pacific billing month')]);
  });

  it('stops a batch at midnight Pacific and never overwrites a future usage ledger', async () => {
    const checkedAt = '2027-01-01T07:59:59Z';
    let now = Date.parse(checkedAt);
    let calls = 0;
    const second = { ...pharmacy, id: 'it-test-next' };
    const config = localConfig({
      providers: {
        googlePlaces: { enabled: true, pharmacyIds: [pharmacy.id, second.id] },
        facebook: { enabled: false, pharmacyIds: [] },
      },
    });
    const options = {
      checkedAt,
      googleReservationMonth: '2026-12',
      now: () => now,
      googleApiKey: 'test-google-key',
      fetchJson: async () => { calls++; now += 1000; return { places: [] }; },
    };
    const providerUsage = { month: '2027-01', googlePlaces: { requests: 4 } };
    const future = await enrichPharmacyRecords([pharmacy, second], config, {
      ...options, previous: { records: {}, providerUsage },
    });
    expect(calls).toBe(0);
    expect(future.providerUsage).toEqual(providerUsage);

    const crossed = await enrichPharmacyRecords([pharmacy, second], config, options);
    expect(calls).toBe(1);
    expect(crossed.providerUsage).toEqual({ month: '2026-12', googlePlaces: { requests: 1 } });
    expect(crossed.warnings).toContainEqual(expect.stringContaining('current Pacific billing month'));
  });

  it('stops the Google lane after a credential/project 403 instead of burning the free quota', async () => {
    const secondPharmacy = { ...pharmacy, id: 'it-msal-3908', name: 'Farmacia seconda' };
    let requestCount = 0;
    const result = await enrichPharmacyRecords([pharmacy, secondPharmacy], localConfig({
      providers: {
        googlePlaces: { enabled: true, pharmacyIds: [pharmacy.id, secondPharmacy.id] },
        facebook: { enabled: false, pharmacyIds: [] },
      },
    }), {
      checkedAt,
      now: () => Date.parse(checkedAt),
      googleApiKey: 'owner-kept-key',
      fetchJson: async () => {
        requestCount += 1;
        throw Object.assign(new Error('HTTP 403 for restricted API key'), { status: 403 });
      },
    });

    expect(requestCount).toBe(1);
    expect(result.providerUsage.googlePlaces.requests).toBe(1);
    expect(result.warnings).toEqual([
      'googlePlaces: disabled for this run after HTTP 403; API key/project restriction requires owner action',
    ]);
  });

  it('stops the Google lane on 429 without retrying the reserved request', async () => {
    const secondPharmacy = { ...pharmacy, id: 'it-msal-3908', name: 'Farmacia seconda' };
    let requestCount = 0;
    const result = await enrichPharmacyRecords([pharmacy, secondPharmacy], localConfig({
      providers: {
        googlePlaces: { enabled: true, pharmacyIds: [pharmacy.id, secondPharmacy.id] },
        facebook: { enabled: false, pharmacyIds: [] },
      },
    }), {
      checkedAt,
      now: () => Date.parse(checkedAt),
      googleApiKey: 'owner-kept-key',
      fetchJson: async () => {
        requestCount += 1;
        throw Object.assign(new Error('HTTP 429 quota'), { status: 429 });
      },
    });

    expect(requestCount).toBe(1);
    expect(result.providerUsage.googlePlaces.requests).toBe(1);
    expect(result.warnings).toEqual([
      'googlePlaces: disabled for this run after HTTP 429; rate limit/quota response is not retried',
    ]);
  });

  it('rejects a same-street Google candidate without name and civic-number anchors', async () => {
    const wrongNumber = pharmacy.address.replace(/\b\d+[a-z]?\b/i, '99');
    const result = await enrichPharmacyRecords([pharmacy], localConfig({
      providers: {
        googlePlaces: { enabled: true, pharmacyIds: [pharmacy.id] },
        facebook: { enabled: false, pharmacyIds: [] },
      },
    }), {
      checkedAt,
      now: () => Date.parse(checkedAt),
      googleApiKey: 'test-google-key',
      fetchJson: async () => ({
        places: [{
          id: 'ChIJ-wrong-branch',
          displayName: { text: 'Farmacia del Borgo' },
          formattedAddress: `${wrongNumber}, ${pharmacy.city}`,
        }],
      }),
    });

    expect(result.records[pharmacy.id]).toEqual({ checkedAt });
    expect(result.warnings).toEqual([expect.stringContaining('no sufficiently certain place match')]);
  });

  it('hard-stops Google requests at the configured monthly budget', async () => {
    let requestCount = 0;
    const config = localConfig({
      providers: {
        googlePlaces: { enabled: true, pharmacyIds: [pharmacy.id], maxAgeDays: 30, monthlyRequestLimit: 1 },
        facebook: { enabled: false, pharmacyIds: [] },
      },
    });
    const fetchJson = async () => {
      requestCount += 1;
      return { places: [] };
    };
    const first = await enrichPharmacyRecords([pharmacy], config, {
      checkedAt,
      now: () => Date.parse(checkedAt),
      googleApiKey: 'test-google-key',
      fetchJson,
    });

    expect(requestCount).toBe(1);
    expect(first.providerUsage).toEqual({ month: '2026-10', googlePlaces: { requests: 1 } });

    const second = await enrichPharmacyRecords([pharmacy], config, {
      previous: { records: first.records, providerUsage: first.providerUsage },
      checkedAt,
      now: () => Date.parse(checkedAt),
      googleApiKey: 'test-google-key',
      fetchJson,
    });

    expect(requestCount).toBe(1);
    expect(second.warnings).toEqual([expect.stringContaining('monthly request limit reached (1)')]);
    expect(second.providerUsage.googlePlaces.requests).toBe(1);
  });

  it('fails closed on an exhausted or malformed Google usage ledger', async () => {
    let requestCount = 0;
    const config = localConfig({
      providers: {
        googlePlaces: { enabled: true, pharmacyIds: [pharmacy.id], monthlyRequestLimit: 101 },
        facebook: { enabled: false, pharmacyIds: [] },
      },
    });

    expect(validatePharmacyEnrichmentConfig(config)).toContain(
      'googlePlaces: monthlyRequestLimit cannot exceed 100',
    );

    const result = await enrichPharmacyRecords([pharmacy], config, {
      previous: {
        records: {},
        providerUsage: { month: '2026-10', googlePlaces: { requests: 101 } },
      },
      checkedAt,
      now: () => Date.parse(checkedAt),
      googleApiKey: 'test-google-key',
      fetchJson: async () => {
        requestCount += 1;
        return { places: [] };
      },
    });

    expect(requestCount).toBe(0);
    expect(result.providerUsage).toEqual({ month: '2026-10', googlePlaces: { requests: 100 } });
    expect(result.warnings).toEqual([expect.stringContaining('monthly request limit reached (100)')]);
  });

  it('uses Facebook only with an authorised page and publishes reusable facts, not reviews', async () => {
    const result = await enrichPharmacyRecords([pharmacy], localConfig({
      providers: {
        googlePlaces: { enabled: false, pharmacyIds: [] },
        facebook: { enabled: true, pharmacyIds: [pharmacy.id] },
      },
    }), {
      checkedAt,
      facebookPageId: 'page-3907',
      facebookAccessToken: 'test-page-token',
      fetchJson: async () => ({
        name: pharmacy.name,
        link: 'https://www.facebook.com/farmaciainternazionaledicasciago',
        phone: '+39 0332 227362',
        website: 'https://farmacia.example/',
        emails: ['farmaciadicasciago@enterpoint.it'],
        location: { city: pharmacy.city, street: pharmacy.address },
        hours: { mon_1_open: '08:30', mon_1_close: '20:00' },
        rating: 5,
        reviews: [{ message: 'not imported' }],
      }),
    });

    expect(result.warnings).toEqual([]);
    expect(result.records[pharmacy.id]).toMatchObject({
      phone: '+39 0332 227362',
      contactEmail: 'farmaciadicasciago@enterpoint.it',
    });
    expect(JSON.stringify(result.records[pharmacy.id])).not.toContain('reviews');
    expect(result.records[pharmacy.id].externalSources).toEqual([expect.objectContaining({ sourceType: 'facebook' })]);
  });

  it('keeps a matched Facebook source as corroboration when official facts win', async () => {
    const result = await enrichPharmacyRecords([pharmacy], localConfig({
      providers: {
        googlePlaces: { enabled: false, pharmacyIds: [] },
        facebook: { enabled: true, pharmacyIds: [pharmacy.id] },
      },
    }), {
      previous: {
        records: {
          [pharmacy.id]: {
            checkedAt,
            phone: '+39 0332 227362',
            fieldSources: {
              phone: {
                url: enrichmentConfig.sources[0].url,
                sourceType: 'official',
                checkedAt,
              },
            },
            externalSources: [{
              url: enrichmentConfig.sources[0].url,
              label: enrichmentConfig.sources[0].label,
              sourceType: 'official',
              checkedAt,
              fields: ['phone'],
              status: 'verified',
            }],
          },
        },
      },
      checkedAt,
      facebookPageId: 'page-3907',
      facebookAccessToken: 'test-page-token',
      fetchJson: async () => ({
        name: pharmacy.name,
        link: 'https://www.facebook.com/farmaciainternazionaledicasciago',
        phone: '+39 0332 227362',
        location: { city: pharmacy.city, street: pharmacy.address },
      }),
    });

    expect(result.warnings).toEqual([]);
    expect(result.records[pharmacy.id].phone).toBe('+39 0332 227362');
    expect(result.records[pharmacy.id].fieldSources?.phone).toMatchObject({ sourceType: 'official' });
    expect(result.records[pharmacy.id].externalSources).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceType: 'official' }),
      expect.objectContaining({
        sourceType: 'facebook',
        fields: ['phone'],
        url: 'https://www.facebook.com/farmaciainternazionaledicasciago',
      }),
    ]));
  });

  it('imports only identity-matched public Facebook facts into the enrichment snapshot', () => {
    const records: Record<string, any> = { [pharmacy.id]: { checkedAt } };
    const warnings: string[] = [];
    applyPublicFacebookDiscovery(records, [pharmacy], {
      candidates: [{
        pharmacyId: pharmacy.id,
        status: 'candidate_publicly_verified',
        verified: {
          matched: true,
          pageUrl: 'https://www.facebook.com/farmacia-internazionale-casciago',
          facts: {
            phone: '+39 0332 227362',
            openingHours: [{ dayOfWeek: 'monday', opens: '08:30', closes: '20:00' }],
            rating: 5,
          },
        },
      }],
    }, checkedAt, warnings);

    expect(warnings).toEqual([]);
    expect(records[pharmacy.id]).toMatchObject({ phone: '+39 0332 227362' });
    expect(records[pharmacy.id].openingHours).toEqual([{ dayOfWeek: 'monday', opens: '08:30', closes: '20:00' }]);
    expect(JSON.stringify(records[pharmacy.id])).not.toContain('rating');
    expect(records[pharmacy.id].externalSources).toEqual([expect.objectContaining({
      sourceType: 'facebook',
      url: 'https://www.facebook.com/farmacia-internazionale-casciago',
    })]);
  });

  it('sanitizes untrusted public Facebook facts before storing them', () => {
    const records: Record<string, any> = { [pharmacy.id]: { checkedAt } };
    const warnings: string[] = [];
    applyPublicFacebookDiscovery(records, [pharmacy], {
      candidates: [{
        pharmacyId: pharmacy.id,
        status: 'candidate_publicly_verified',
        verified: {
          matched: true,
          pageUrl: 'https://www.facebook.com/farmacia-internazionale-casciago',
          facts: {
            website: 'javascript:alert(1)',
            contactEmail: 'not-an-email',
            openingHours: [{ dayOfWeek: 'monday', opens: '25:00', closes: '20:00' }],
          },
        },
      }],
    }, checkedAt, warnings);

    expect(warnings).toEqual([]);
    expect(records[pharmacy.id]).toEqual({ checkedAt });
  });

  it('allows an official enrichment to replace a directory value, but not the reverse', () => {
    const base = {
      ...pharmacy,
      phone: '+39 000 000000',
      fieldSources: {
        phone: {
          url: 'https://www.openstreetmap.org/node/3907',
          sourceType: 'directory' as const,
          checkedAt,
          license: 'ODbL 1.0',
        },
      },
    } as Pharmacy;
    const official = {
      checkedAt,
      phone: '+39 0332 227362',
      fieldSources: {
        phone: { url: 'https://comune.casciago.va.it/farmacia', sourceType: 'official' as const, checkedAt },
      },
      externalSources: [{
        url: 'https://comune.casciago.va.it/farmacia',
        label: 'Comune di Casciago',
        sourceType: 'official' as const,
        checkedAt,
        fields: ['phone' as const],
      }],
    };
    const officialRecord = mergePharmacyEnrichment(base, official);
    expect(officialRecord.phone).toBe('+39 0332 227362');

    const lowerTrust = mergePharmacyEnrichment(officialRecord, {
      ...official,
      phone: '+39 111 111111',
      fieldSources: {
        phone: { url: 'https://www.openstreetmap.org/node/3907', sourceType: 'directory', checkedAt },
      },
    });
    expect(lowerTrust.phone).toBe('+39 0332 227362');
  });

  it('keeps the legal entity in the body while making the SEO title extractable', () => {
    expect(pharmacyNameForSeo(pharmacy.name)).toBe('FARMACIA INTERNAZIONALE DI CASCIAGO');
    const title = buildPharmacyTitle(pharmacy, [pharmacy]);
    expect(title).toBe('Farmacia Internazionale di Casciago — Casciago');
    expect(title).not.toContain('…');
  });

  it.each([
    ['Farmacia Alfa S.A.S.', 'Farmacia Alfa'],
    ['Farmacia Beta s.r.l.', 'Farmacia Beta'],
    ['Farmacia Gamma S.N.C.', 'Farmacia Gamma'],
    ['Farmacia Delta & C.SAS', 'Farmacia Delta'],
    ['Farmacia Epsilon & C. S.a.s.', 'Farmacia Epsilon'],
    ['Farmacia Zeta S.a.s. della HSA Farma S.r.l.', 'Farmacia Zeta'],
    ['Farmacia Eta S.A.S. DELLA HSA FARMA S.R.L.', 'Farmacia Eta'],
    ['Farmacia Theta S.a.s. della Cooperativa della Salute S.r.l.', 'Farmacia Theta'],
  ])('removes the terminal Italian company form from %s', (name, expected) => {
    expect(pharmacyNameForSeo(name)).toBe(expected);
  });

  it.each([
    'Farmacia Alfa & C. Centro',
    'Farmacia Beta S.A.S. Centro',
    'Farmacia Gamma S.a.s. della HSA Farma',
    'Farmacia İX S.a.s. della HSA Farma',
    'Farmacia Delta S.a.s. della HSA Farma S.r.l. Centro',
  ])('preserves non-terminal company-form near-match %s', (name) => {
    expect(pharmacyNameForSeo(name)).toBe(name);
  });

  it('removes punctuation only when a terminal company suffix is removed', () => {
    expect(pharmacyNameForSeo('Farmacia Alfa, S.a.s.')).toBe('Farmacia Alfa');
    expect(pharmacyNameForSeo('Farmacia Beta, & C.SAS')).toBe('Farmacia Beta');
    expect(pharmacyNameForSeo('Farmacia Gamma, S.a.s. della HSA Farma S.r.l.')).toBe('Farmacia Gamma');
    expect(pharmacyNameForSeo('Farmacia Delta, & C. Centro')).toBe('Farmacia Delta, & C. Centro');
  });

  it('keeps Unicode prefixes intact while removing terminal ownership suffixes', () => {
    expect(pharmacyNameForSeo('Farmacia İX S.a.s. della HSA Farma S.r.l.')).toBe('Farmacia İX');
  });

  it('builds clean, complete local titles from the reported directory records', () => {
    const farm = { ...pharmacy, name: 'FARMACIA ALFA & C.SAS', city: 'Lavena Ponte Tresa' };
    expect(buildPharmacyTitle(farm, [farm])).toBe('Farmacia Alfa — Lavena Ponte Tresa');
    const ponteChiasso = { ...pharmacy, name: 'Farmacia di Ponte Chiasso S.a.s. della HSA Farma S.r.l.', city: 'Como' };
    expect(buildPharmacyTitle(ponteChiasso, [ponteChiasso])).toBe('Farmacia di Ponte Chiasso — Como');
  });

  it('aggiunge gli orari localizzati solo se il nome intero e la città entrano nel limite', () => {
    const openingHours: Pharmacy['openingHours'] = [{ dayOfWeek: 'monday', opens: '08:30', closes: '20:00' }];
    const short = { ...pharmacy, id: 'titolo-breve', name: 'FARMACIA S. G.B. DI SAN GIORGIO', city: 'Como', openingHours };
    const long = { ...pharmacy, id: 'titolo-lungo', name: 'Farmacia Santissima Trinità di Ponte', city: 'Casciago', openingHours };
    const noHours = { ...short, id: 'senza-orari', name: 'Farmacia Beta', openingHours: [] };
    const catalogue = [short, long, noHours];

    expect(buildPharmacyTitle(short, catalogue)).toBe('Farmacia S. G.B. di San Giorgio — Como: orari');
    expect(buildPharmacyTitle(short, catalogue, 'en')).toBe('Farmacia S. G.B. di San Giorgio — Como');
    expect(buildPharmacyTitle(noHours, catalogue)).toBe('Farmacia Beta — Como');
    const named = (name: string) => buildPharmacyTitle({ ...noHours, id: name, name }, []);
    expect(named('FARMACIA DR.FABIO ESEMPIO')).toBe('Farmacia Dr.Fabio Esempio — Como');
    expect(named("FARMACIA SANT'ANNA DELLA DR.SSA ESEMPIO")).toBe("Farmacia Sant'Anna della Dr.ssa Esempio — Como");
    expect(named('LAFARMACIA.COMO')).toBe('LAFARMACIA.COMO — Como');
    expect(buildPharmacyTitle(long, catalogue)).toBe('Farmacia Santissima Trinità di Ponte — Casciago');
  });

  it('keeps whole name tokens and removes separators left at the title budget boundary', () => {
    const commaBoundary = {
      ...pharmacy,
      id: 'title-boundary-comma',
      name: 'Farmacia Alpha, Supercalifragilistica Gamma',
      city: 'Lavena Ponte Tresa',
    };
    expect(pharmacyNameForSeo(commaBoundary.name)).toBe(commaBoundary.name);
    expect(buildPharmacyTitle(commaBoundary, [commaBoundary])).toBe('Farmacia Alpha — Lavena Ponte Tresa');

    const longNameToken = 'Farmaciainternazionalespecialisticadiclassemondiale';
    const longTokenPharmacy = { ...pharmacy, id: 'title-long-token', name: longNameToken, city: 'Como' };
    expect(buildPharmacyTitle(longTokenPharmacy, [longTokenPharmacy])).toBe(`${longNameToken} — Como`);
  });
});
