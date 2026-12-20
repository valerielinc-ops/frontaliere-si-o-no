import { describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  readPreviousTicinoSnapshots,
  reconcileTicinoDutyReferences,
  TICINO_SECONDARY_SOURCE_URLS,
} from '../scripts/import-pharmacies-border.mjs';
import { slugifyPharmacy } from '../scripts/lib/pharmacy-border-parser.mjs';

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
