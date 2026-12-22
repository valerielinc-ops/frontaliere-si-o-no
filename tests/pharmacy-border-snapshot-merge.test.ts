import { describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  alignTicinoCivicSuffix,
  buildTicinoCatalogueWithIdentityRecovery,
  finalizeTicinoCatalogue,
  readPreviousTicinoSnapshots,
  reconcileTicinoDutyReferences,
  repairTicinoCatalogueIdentityCollisions,
  TICINO_SECONDARY_SOURCE_URLS,
} from '../scripts/import-pharmacies-border.mjs';
import { validateRetiredTicinoSlugs } from '../scripts/check-pharmacy-border-data.mjs';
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

  describe('retired slugs and OFCT phones', () => {
    const sourceUrl = TICINO_SECONDARY_SOURCE_URLS[0];
    const fetchedAt = '2026-12-22T00:00:00.000Z';
    const place = { city: 'Città Esempio', postalCode: '6999' };
    const pdf = {
      ...place, id: 'ti-ofct-esempio', slug: 'farmacia-esempio-sa', name: 'Farmacia Esempio SA',
      address: 'Via Fittizia', sourceUrl: TICINO_PHARMACY_PDF_URL, sourceType: 'official',
    };
    const old = { ...place, slug: 'esempio', name: 'Esempio', address: 'Via Fittizia 148', retiredAt: fetchedAt };
    const ofct = { ...place, name: 'Esempio', address: 'Via Fittizia 148', phone: '+41 91 000 00 01', sourceUrl };
    const alias = { country: 'CH', city: place.city, slug: old.slug };

    type Overrides = {
      pharmacies?: object[]; retired?: object[]; rows?: object[]; published?: object[]; duties?: object[];
    };
    const run = ({ pharmacies = [pdf], retired = [old], rows = [ofct], published = [], duties = [] }: Overrides = {}) => {
      const result = finalizeTicinoCatalogue({
        catalogue: { pharmacies }, duties: { _fetchedAt: fetchedAt, duties }, regionalRows: rows,
        registry: { schemaVersion: 1, retired }, published: { pharmacies: published }, fetchedAt,
      });
      expect(validateRetiredTicinoSlugs(result.registry, result.catalogue)).toEqual([]);
      return result;
    };

    it('uses the alias and the OFCT phone when one source omits the civic', () => {
      const { catalogue, registry } = run({ rows: [ofct, { ...ofct }] });
      expect(catalogue.pharmacies).toEqual([{
        ...pdf,
        phone: ofct.phone,
        urlAliases: [alias],
        fieldSources: { phone: { url: sourceUrl, sourceType: 'official', checkedAt: fetchedAt } },
        dataAvailability: { phone: 'verified' },
      }]);
      expect(registry.retired).toEqual([old]);
    });

    it.each([
      ['a conflicting civic', [{ ...pdf, address: 'Via Fittizia 12' }], 'civico in conflitto'],
        ['another street', [{ ...pdf, address: 'Via Diversa 148' }], 'indirizzo diverso'],
      ['a square with the same name', [{ ...pdf, address: 'Piazza Fittizia 148' }], 'indirizzo diverso'],
      ['another name', [{ ...pdf, name: 'Farmacia Estranea' }], 'nessun record attuale'],
      ['two candidates', [pdf, { ...pdf, id: 'ti-altra', slug: 'farmacia-esempio-due', name: 'Farmacia Esempio Due' }], 'più record'],
    ])('leaves slug and phone unresolved for %s', (_label, pharmacies, reason) => {
      const { catalogue, registry } = run({ pharmacies });
      expect(catalogue.pharmacies).toEqual(pharmacies);
      expect(registry.retired).toEqual([{ ...old, unresolved: expect.stringContaining(reason) }]);
    });

    it('does not choose between two retired or regional sites of one record', () => {
      const twin = { ...old, slug: 'esempio-2', address: 'Via Fittizia 9' };
      const { catalogue, registry } = run({
        retired: [old, twin], rows: [ofct, { ...ofct, address: twin.address, phone: '+41 91 000 00 02' }],
      });
      expect(catalogue.pharmacies).toEqual([pdf]);
      expect(registry.retired.every(({ unresolved }: { unresolved?: string }) => unresolved)).toBe(true);
    });

    it('accepts another postcode only with identical name, street and civic', () => {
      const moved = { ...pdf, postalCode: '6998', address: 'via Fittizia 148' };
      const { catalogue } = run({ pharmacies: [moved] });
      expect(catalogue.pharmacies[0]).toMatchObject({ urlAliases: [alias] });
      // Il telefono OFCT richiede invece lo stesso CAP.
      expect(catalogue.pharmacies[0]).not.toHaveProperty('phone');
      for (const altered of [{ address: 'Via Fittizia' }, { name: 'Farmacia Esempio Nord' }]) {
        expect(run({ pharmacies: [{ ...moved, ...altered }] }).registry.retired[0]).toHaveProperty('unresolved');
      }
    });

    it('matches an abbreviated given name, and an omitted one only with the civic', () => {
      const street = (oldAddress: string, address: string) => run({
        retired: [{ ...old, address: oldAddress }], pharmacies: [{ ...pdf, address }], rows: [],
      }).registry.retired[0].unresolved;
      expect(street('Via Ada Fittizia 3', 'Via A. Fittizia')).toBeUndefined();
      expect(street('Via Elio Fittizio 3', 'Via E. Fittizio')).toBeUndefined();
      expect(street('Via ai Fittizi', 'Via Fittizi 3')).toBeUndefined();
      expect(street('Via Fittizia 3', 'Via Ada Fittizia 3')).toBeUndefined();
      expect(street('Via Fittizia 3', 'Via Ada Fittizia')).toContain('indirizzo diverso');
    });

    it('reads the street and civic inside a building label, and one missing civic letter', () => {
      const street = (oldAddress: string, address: string) => run({
        retired: [{ ...old, address: oldAddress }], pharmacies: [{ ...pdf, address }], rows: [],
      }).registry.retired[0].unresolved;
      expect(street('Via Fittizia 56 A', 'Via Fittizia 56a Centro Inventato')).toBeUndefined();
      expect(street('Via Fittizia 33', 'Centro Inventato, via Fittizia 33')).toBeUndefined();
      expect(street('Viale A. Fittizio 20.3', 'via A. Fittizio 20/3')).toBeUndefined();
      expect(street('Via Fittizia 24a', 'Via Fittizia 24')).toBeUndefined();
      expect(street('Via Fittizia 24a', 'Via Fittizia 24 B')).toContain('civico in conflitto');
      expect(street('Via Fittizia 20.3', 'Via Fittizia 20/4')).toContain('civico in conflitto');
      expect(street('Piazza Inventata', 'via Fittizia 2, Centro Inventata')).toContain('indirizzo diverso');
    });

    it('never replaces a phone that is already published', () => {
      const phone = '+41 91 000 00 09';
      expect(run({ pharmacies: [{ ...pdf, phone }] }).catalogue.pharmacies[0]).toMatchObject({ phone });
    });

    it('repeats the same aliases, phone source and registry at the next run', () => {
      const others = Array.from({ length: 199 }, (_, i) => ({
        id: 'unrelated-' + i, slug: 'unrelated-' + i, name: 'Sede fittizia ' + i,
        address: 'Via Altra ' + i, city: 'Altra città', postalCode: '6997',
      }));
      const pdfRow = { ...place, name: pdf.name, address: pdf.address };
      const next = (rows: object[], previous: object[], retired: object[], published = previous) => {
        const catalogue = buildTicinoCatalogueWithIdentityRecovery(
          { parsed: { rows }, previous: { pharmacies: previous }, fetchedAt }, null, []);
        return run({ pharmacies: catalogue.pharmacies, retired, published });
      };
      const published = { ...ofct, id: 'ti-esempio', slug: 'esempio', address: 'Via Fittizia 148', sourceType: 'official' };
      // Primo giro: la scheda OFCT sparisce dal catalogo ed entra da sola nel registro.
      const first = next([pdfRow, ...others], [published, ...others], []);
      expect(first.registry.retired).toEqual([old]);
      const record = first.catalogue.pharmacies.find(({ name }: { name: string }) => name === pdf.name);
      expect(record).toMatchObject({ phone: ofct.phone, urlAliases: [alias], fieldSources: { phone: { url: sourceUrl } } });

      const second = next([pdfRow, ...others], first.catalogue.pharmacies, first.registry.retired);
      expect(second.catalogue).toEqual(first.catalogue);
      expect(second.registry).toEqual(first.registry);

      // Senza PDF la scheda storica rientra dallo snapshot legacy: resta un ponte.
      const withoutPdf = next([], [...second.catalogue.pharmacies, published], second.registry.retired, second.catalogue.pharmacies);
      expect(withoutPdf.catalogue.pharmacies.map(({ slug }: { slug: string }) => slug))
        .toEqual(second.catalogue.pharmacies.map(({ slug }: { slug: string }) => slug));
      expect(withoutPdf.catalogue.pharmacies.find(({ name }: { name: string }) => name === pdf.name))
        .toMatchObject({ phone: ofct.phone, urlAliases: [alias] });
      expect(withoutPdf.registry).toEqual(first.registry);
    });

    it('moves a duty from the retired record to the canonical one', () => {
      const legacy = { ...old, id: 'ti-esempio', sourceUrl, sourceType: 'official' };
      const { catalogue, duties } = run({
        pharmacies: [pdf, legacy], duties: [{ id: 'duty', pharmacyId: legacy.id }],
      });
      expect(catalogue.pharmacies.map(({ id }: { id: string }) => id)).toEqual([pdf.id]);
      expect(duties.duties).toEqual([{ id: 'duty', pharmacyId: pdf.id }]);
    });

    it('never keeps an alias equal to the canonical slug of another record', () => {
      const newcomer = { ...pdf, id: 'ti-nuova', slug: old.slug, name: 'Farmacia Nuova', address: 'Via Terza 1' };
      const { catalogue } = run({ pharmacies: [{ ...pdf, urlAliases: [alias] }, newcomer], rows: [] });
      expect(catalogue.pharmacies).toEqual([pdf, newcomer]);
    });

    it('reports a retired slug without a page, an alias or a reason', () => {
      expect(validateRetiredTicinoSlugs({ retired: [old] }, { pharmacies: [pdf] }))
        .toEqual([expect.stringContaining('esempio')]);
      expect(() => run({ retired: [old, old] })).toThrow('malformed');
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
