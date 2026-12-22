import { describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  alignTicinoCivicSuffix,
  buildTicinoCatalogueWithIdentityRecovery,
  readPreviousTicinoSnapshots,
  reconcileTicinoDutyReferences,
  repairTicinoCatalogueIdentityCollisions,
  TICINO_SECONDARY_SOURCE_URLS,
} from '../scripts/import-pharmacies-border.mjs';
import { slugifyPharmacy, TICINO_PHARMACY_PDF_URL } from '../scripts/lib/pharmacy-border-parser.mjs';

describe('Ticino previous snapshot merge', () => {
  it('keeps legacy identities while disambiguating a slug already owned by the complete snapshot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pharmacy-ticino-slug-merge-'));
    try {
      const completePath = join(root, 'complete.json');
      const legacyPath = join(root, 'legacy.json');
      await writeFile(completePath, JSON.stringify({ pharmacies: [{ id: 'ti-complete', slug: 'benu-giubiasco-giubiasco' }] }));
      await writeFile(legacyPath, JSON.stringify({ pharmacies: [{
        id: 'ti-duty',
        slug: 'benu-giubiasco-giubiasco',
        urlAliases: [
          { country: 'CH', city: 'Lugano', slug: 'benu-giubiasco-giubiasco' },
          { country: 'CH', city: 'Bellinzona', slug: 'benu-giubiasco-legacy' },
        ],
      }] }));

      const merged = await readPreviousTicinoSnapshots({ completePath, legacyPath });

      expect(merged.pharmacies).toEqual([
        { id: 'ti-complete', slug: 'benu-giubiasco-giubiasco' },
        {
          id: 'ti-duty',
          slug: 'benu-giubiasco-giubiasco-2',
          urlAliases: [{ country: 'CH', city: 'Bellinzona', slug: 'benu-giubiasco-legacy' }],
        },
      ]);
      expect(new Set(merged.pharmacies.map((pharmacy) => pharmacy.slug)).size).toBe(merged.pharmacies.length);
      expect(merged.pharmacies[1].urlAliases).not.toContainEqual({ country: 'CH', city: 'Lugano', slug: 'benu-giubiasco-giubiasco' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('restores both historical duty references using two corroborated regional addresses', () => {
    const sourceUrl = TICINO_SECONDARY_SOURCE_URLS[0];
    const locality = { city: 'Città Esempio', postalCode: '6900', sourceUrl, sourceType: 'official' };
    const eden = { ...locality, name: 'Eden', address: 'Via Ada Fittizia 26', phone: '+41 00 000 00 01' };
    const station = { ...locality, name: 'Stazione', address: 'Via Ada Fittizia 2' };
    const legacyEden = { ...eden, id: 'ti-eden', slug: 'eden' };
    const legacyStation = { ...station, id: 'ti-stazione', slug: 'stazione' };
    const legacy = { pharmacies: [legacyEden, legacyStation] };
    const corruptStation = { ...legacyStation, ...eden, latitude: 46, longitude: 8 };
    const cantonEden = {
      ...legacyEden, name: 'Farmacia Eden', address: 'Via Fittizia 26', sourceUrl: TICINO_PHARMACY_PDF_URL,
    };
    const previous = { pharmacies: [cantonEden, corruptStation] };
    const fetchedAt = new Date().toISOString();
    const stagedDuties = {
      duties: [
        { id: 'duty-eden', pharmacyId: legacyEden.id, _sourceIdentity: eden, fetchedAt, status: 'verified' },
        { id: 'duty-stazione', pharmacyId: legacyStation.id, _sourceIdentity: station, fetchedAt, status: 'verified' },
      ],
    };

    for (const rows of [[eden], [station], [eden, station, { ...station, address: 'Via Ada Fittizia 4' }]]) {
      const incomplete = repairTicinoCatalogueIdentityCollisions(previous, legacy, rows, fetchedAt);
      expect(incomplete.pharmacies).toEqual(previous.pharmacies);
      expect(() => reconcileTicinoDutyReferences(incomplete, stagedDuties)).toThrow('ambiguous catalogue identity');
    }

    const thirdAddress = { pharmacies: [{ ...cantonEden, address: 'Via Terza 26' }, corruptStation] };
    const unchanged = repairTicinoCatalogueIdentityCollisions(thirdAddress, legacy, [eden, station], fetchedAt);
    expect(unchanged.pharmacies).toEqual(thirdAddress.pharmacies);
    expect(() => reconcileTicinoDutyReferences(unchanged, stagedDuties)).toThrow('ambiguous catalogue identity');

    const repaired = repairTicinoCatalogueIdentityCollisions(previous, legacy, [eden, station], fetchedAt);
    const { catalogue, duties } = reconcileTicinoDutyReferences(repaired, stagedDuties);
    expect(duties.duties.map((duty) => duty.pharmacyId)).toEqual([legacyEden.id, legacyStation.id]);
    expect(catalogue.pharmacies.find(({ id }) => id === legacyStation.id)).toMatchObject(legacyStation);
    expect(catalogue.pharmacies.find(({ id }) => id === legacyStation.id)).not.toHaveProperty('latitude');
  });

  describe('documented two-site recovery', () => {
    const sourceUrl = TICINO_SECONDARY_SOURCE_URLS[0];
    const fetchedAt = '2026-12-22T00:00:00.000Z';
    const owner = { id: 'ti-owner', names: ['Farmacia Esempio Centro'], address: 'Via Fittizia 1' };
    const displaced = { id: 'ti-displaced', names: ['Farmacia Esempio Nord'], address: 'Via Fittizia 80' };
    const pair = {
      city: 'Città Esempio', sourceUrl, postalCode: '6900', cantonPostalCode: '6904',
      cantonName: 'Farmacia Esempio', owner, displaced,
    };
    const regionalRows = [owner, displaced].map((site) => ({
      name: site.names[0], city: pair.city, address: site.address, postalCode: pair.postalCode, sourceUrl,
    }));
    const legacyRows = [owner, displaced].map((site, index) => ({
      id: site.id, slug: 'legacy-' + site.id, ...regionalRows[index], sourceType: 'official',
    }));
    const legacy = { pharmacies: legacyRows };
    const canton = {
      ...legacyRows[0], name: pair.cantonName, sourceUrl: TICINO_PHARMACY_PDF_URL,
      postalCode: pair.cantonPostalCode, slug: 'owner-public-slug',
    };
    const corrupted = { ...legacyRows[1], ...regionalRows[0], latitude: 46, longitude: 8 };
    const unaffected = Array.from({ length: 198 }, (_, i) => ({
      id: 'unrelated-' + i, slug: 'unrelated-' + i, name: 'Sede fittizia ' + i,
      address: 'Via Altra ' + i, city: 'Altra città', postalCode: '6999',
    }));
    const previous = { pharmacies: [canton, corrupted, ...unaffected] };
    const complete = [canton, { ...legacyRows[1], sourceUrl: TICINO_PHARMACY_PDF_URL }, ...unaffected];
    const staged = { duties: [{
      id: 'duty-owner', pharmacyId: owner.id, _sourceIdentity: regionalRows[0], fetchedAt, status: 'verified',
    }] };

    it.each([['PDF completo', complete], ['preservato', []]] as const)('preserva i due ID nel ramo %s', (_mode, rows) => {
      const regionalDisplaced = { ...regionalRows[1], phone: '+41 91 123 45 67' };
      const result = buildTicinoCatalogueWithIdentityRecovery({ parsed: { rows: [...rows] }, previous, fetchedAt },
        legacy, [regionalRows[0], regionalDisplaced, { ...regionalDisplaced, phone: '+41 (91) 123-45-67' }], pair);
      expect(result.pharmacies).toHaveLength(200);
      expect(result.pharmacies.find(({ id }) => id === owner.id)).toMatchObject({
        ...regionalRows[0], slug: canton.slug,
      });
      const recovered = result.pharmacies.find(({ id }) => id === displaced.id);
      expect(recovered).toMatchObject(legacyRows[1]);
      expect(recovered).not.toHaveProperty('latitude');
      expect(result.pharmacies.map(({ id }) => id).sort()).toEqual(previous.pharmacies.map(({ id }) => id).sort());
      expect(reconcileTicinoDutyReferences(result, staged).duties.duties[0].pharmacyId).toBe(owner.id);
      const next = buildTicinoCatalogueWithIdentityRecovery({ parsed: { rows: complete }, previous: result, fetchedAt },
        legacy, regionalRows, pair);
      expect(next.pharmacies.find(({ id }) => id === owner.id)).toMatchObject(regionalRows[0]);
      expect(reconcileTicinoDutyReferences(next, staged).duties.duties[0].pharmacyId).toBe(owner.id);
    });

    it('arresta il recupero per evidenza mancante, terzo titolare o profilo discordante', () => {
      const run = (pharmacies = previous.pharmacies, proofs = regionalRows) =>
        buildTicinoCatalogueWithIdentityRecovery({ parsed: { rows: [] }, previous: { pharmacies }, fetchedAt },
          legacy, proofs, pair);
      for (const altered of [[], [{ ...regionalRows[1], address: 'Via Fittizia 8' }],
        [{ ...regionalRows[1], city: 'Altra città' }]]) {
        expect(() => run(previous.pharmacies, [regionalRows[0], ...altered])).toThrow('ambiguous catalogue identity');
      }
      expect(() => run([...previous.pharmacies, { ...canton, id: 'third' }])).toThrow('ambiguous catalogue identity');
      expect(() => run([canton, { ...corrupted, name: 'Farmacia Estranea' }, ...unaffected]))
        .toThrow('ambiguous catalogue identity');
      expect(previous.pharmacies[1]).toBe(corrupted);
    });

    it('arresta il recupero quando la stessa sede ha due numeri distinti', () => {
      const proof = { ...regionalRows[1], phone: '+41 91 123 45 67' };
      expect(() => buildTicinoCatalogueWithIdentityRecovery({ parsed: { rows: [] }, previous, fetchedAt },
        legacy, [regionalRows[0], proof, { ...proof, phone: '+41 91 123 45 68' }], pair))
        .toThrow('ambiguous catalogue identity');
    });
  });

  describe('civic letter written by one source only', () => {
    const sourceUrl = TICINO_SECONDARY_SOURCE_URLS[0];
    const fetchedAt = '2026-12-22T00:00:00.000Z';
    const site = {
      name: 'Farmacia Esempio', city: 'Città Esempio', postalCode: '6900', phone: '+41 91 123 45 67',
    };
    const stored = {
      ...site, id: 'ti-esempio', slug: 'farmacia-esempio', address: 'Viale Fittizio 21',
      sourceUrl, sourceType: 'official',
    };
    const pdf = { ...site, phone: undefined, address: 'Viale Fittizio 21B' };
    const ofct = { ...site, address: 'Viale Fittizio 21', sourceUrl };
    const others = Array.from({ length: 199 }, (_, i) => ({
      id: 'unrelated-' + i, slug: 'unrelated-' + i, name: 'Sede fittizia ' + i,
      address: 'Via Altra ' + i, city: 'Altra città', postalCode: '6999',
    }));
    const complete = [pdf, ...others];

    it('keeps one record with its ID, slug and phone, also without the PDF at the next run', () => {
      const result = buildTicinoCatalogueWithIdentityRecovery(
        { parsed: { rows: complete }, previous: { pharmacies: [stored, ...others] }, fetchedAt, requiredIds: [stored.id] },
        null, [ofct, { ...ofct, phone: '+41 (91) 123-45-67' }]);
      const same = result.pharmacies.filter(({ name }) => name === site.name);
      expect(same).toHaveLength(1);
      expect(same[0]).toMatchObject({ id: stored.id, slug: stored.slug, phone: site.phone, address: pdf.address });

      const next = buildTicinoCatalogueWithIdentityRecovery(
        { parsed: { rows: [] }, previous: result, fetchedAt, requiredIds: [stored.id], secondaryRows: [ofct] },
        null, [ofct]);
      expect(next.pharmacies.filter(({ name }) => name === site.name).map(({ id }) => id)).toEqual([stored.id]);
    });

    it.each([
      ['another number', { pdfRows: [{ ...pdf, address: 'Viale Fittizio 22B' }] }],
      ['two different letters', { previousAddress: 'Viale Fittizio 21A' }],
      ['another street', { pdfRows: [{ ...pdf, address: 'Via Diversa 21B' }] }],
      ['another phone', { ofctRows: [{ ...ofct, phone: '+41 91 765 43 21' }] }],
      ['another phone in the PDF', { pdfRows: [{ ...pdf, phone: '+41 91 765 43 21' }] }],
      ['two PDF sites with the name', { pdfRows: [pdf, { ...pdf, address: 'Viale Fittizio 40' }] }],
    ])('leaves the stored civic alone for %s', (_label, altered: {
      pdfRows?: object[]; ofctRows?: object[]; previousAddress?: string;
    }) => {
      const record = { ...stored, address: altered.previousAddress ?? stored.address };
      const aligned = alignTicinoCivicSuffix({ pharmacies: [record] },
        altered.pdfRows ?? [pdf], altered.ofctRows ?? [{ ...ofct, address: record.address }]);
      expect(aligned.pharmacies[0].address).toBe(record.address);
    });
  });

  it('allocates a supplemental collision slug before adding the new pharmacy record', () => {
    const row = {
      name: 'Farmacia Nuova',
      city: 'Lugano',
      postalCode: '6900',
      address: 'Via Cantonale 10',
      sourceUrl: TICINO_SECONDARY_SOURCE_URLS[0],
    };
    const baseSlug = slugifyPharmacy(`${row.name} ${row.city}`);
    const catalogue = {
      _sourceSecondary: [],
      pharmacies: [{
        id: 'existing-pharmacy-with-colliding-slug',
        slug: baseSlug,
        name: 'Farmacia Preesistente',
        city: 'Lugano',
        postalCode: '6901',
        address: 'Via Diversa 1',
      }],
    };
    const stagedDuties = {
      duties: [{
        id: 'duty-new-pharmacy',
        pharmacyId: 'unresolved-duty-pharmacy',
        sourceUrl: row.sourceUrl,
        fetchedAt: '2026-12-01T00:00:00.000Z',
        status: 'pending_review',
        _sourceIdentity: { name: row.name, postalCode: row.postalCode, city: row.city },
      }],
      _regionalCatalogueRows: [row],
    };

    const result = reconcileTicinoDutyReferences(catalogue, stagedDuties);
    const slugs = result.catalogue.pharmacies.map(({ slug }) => slug);

    expect(result.catalogue.pharmacies).toHaveLength(2);
    expect(slugs).toContain(baseSlug);
    expect(slugs).toContain(`${baseSlug}-2`);
    expect(new Set(slugs).size).toBe(2);
    expect(result.duties.duties[0].pharmacyId).toBe(`ti-ofct-6900-${baseSlug}`);
  });
});
