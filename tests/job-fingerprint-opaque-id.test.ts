import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  buildStableId,
  extractJobIdentityFromUrl,
  fingerprintJob,
  getRegisteredSlug,
  legacyFingerprintJob,
  mergeAndDeduplicate,
  registerJobSlug,
  stableSlugHash,
} from '../scripts/lib/dedicated-crawler-common.mjs';

const HASH_A = '1af0aaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HASH_B = '1dd0bbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const HASH_LETTER = 'fa00cccccccccccccccccccccccccccc';

const job = (path: string, slug: string, extra: Record<string, unknown> = {}) => ({
  url: `https://my.jobalino.ch/job/${path}`,
  slug,
  slugByLocale: { it: slug, de: `${slug}-de` },
  sourceLang: 'de',
  canton: 'BE',
  title: slug,
  company: 'Esempio AG',
  location: 'Berna',
  ...extra,
});

const cook = job(`${HASH_A}/koechin`, 'cuoco-esempio-berna');
const care = job(`${HASH_B}/lehrstelle`, 'apprendista-cura-clinica-thun');

const legacyEntry = () => ({
  canonicalSlug: 'cuoco-esempio-berna',
  slugByLocale: { it: 'cuoco-esempio-berna', de: 'cuoco-esempio-berna-de' },
  createdAt: '2026-01-01',
  canton: 'BE',
});

// The merge writes the slug registry: point it away from the tracked file.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'opaque-id-'));
beforeAll(() => { process.env.SLUG_REGISTRY_PATH_OVERRIDE = path.join(tmp, 'slug-registry.json'); });
afterAll(() => {
  delete process.env.SLUG_REGISTRY_PATH_OVERRIDE;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('opaque ids in job URLs', () => {
  it('reads an id that starts with digits as a whole', () => {
    expect(extractJobIdentityFromUrl(cook.url)).toBe(`jobalino.ch|${HASH_A}`);
    expect(extractJobIdentityFromUrl('https://www.careers-page.com/esempio/job/8XR39963'))
      .toBe('careers-page.com|8xr39963');
    expect(fingerprintJob(cook)).not.toBe(fingerprintJob(care));
  });

  it('reads a hash that starts with a letter instead of the title after it', () => {
    expect(extractJobIdentityFromUrl(`https://my.jobalino.ch/job/${HASH_LETTER}/koch`))
      .toBe(`jobalino.ch|${HASH_LETTER}`);
  });

  it('keeps the number of a number-then-title id', () => {
    expect(extractJobIdentityFromUrl('https://x.teamtailor.com/jobs/7887338-projektleiter'))
      .toBe('teamtailor.com|7887338');
    expect(extractJobIdentityFromUrl('https://careers.hilti.group/job/17627-fr'))
      .toBe('hilti.group|17627');
    expect(extractJobIdentityFromUrl('https://www.linkedin.com/jobs/view/1234567890'))
      .toBe('linkedin.com|1234567890');
  });

  it('merge keeps two ads that shared the truncated id', () => {
    expect(legacyFingerprintJob(cook)).toBe(legacyFingerprintJob(care));
    const stored = [cook, care].map((j, i) => ({ ...j, id: `id-${i}`, crawledAt: '2026-12-01T00:00:00Z' }));
    const { merged, duplicateExisting } = mergeAndDeduplicate(stored, [], {}, { localizeExistingOnly: true });
    expect(duplicateExisting).toBe(0);
    expect(merged.map((j: { id: string }) => j.id).sort()).toEqual(['id-0', 'id-1']);
  });

  it('leaves the published slug hash where it was', () => {
    // Derived from the truncated key, so two such ads still share it.
    expect(stableSlugHash(cook)).toBe(stableSlugHash(care));
  });

  it('gives two ads without an id two ids, and keeps a stored one', () => {
    expect(buildStableId(cook)).not.toBe(buildStableId(care));

    // The admission gate is not what is under test here.
    const opts = { localizeExistingOnly: true };
    const fresh = mergeAndDeduplicate([], [cook, care], {}, opts).merged;
    expect(new Set(fresh.map((j: { id: string }) => j.id)).size).toBe(2);

    const stored = { ...cook, id: 'company-stored', crawledAt: '2026-12-01T00:00:00Z' };
    const again = mergeAndDeduplicate([stored], [cook], {}, opts).merged;
    expect(again.map((j: { id: string }) => j.id)).toEqual(['company-stored']);
  });
});

describe('registry entries filed under a truncated id', () => {
  it('serves the entry to the job that carries its slug, under the new key', () => {
    const registry: Record<string, any> = { 'id|jobalino.ch|1': legacyEntry() };
    const found = getRegisteredSlug(cook, registry);

    expect(found?.canonicalSlug).toBe('cuoco-esempio-berna');
    expect(registry[fingerprintJob(cook)]).toEqual(legacyEntry());
    expect(registry['id|jobalino.ch|1']).toEqual(legacyEntry());
    expect(found).not.toBe(registry['id|jobalino.ch|1']);
  });

  it('does not hand it to another ad, which is registered with its own slug', () => {
    const registry: Record<string, any> = { 'id|jobalino.ch|1': legacyEntry() };
    // The sibling's slug among the old routes is not proof of ownership.
    const polluted = { ...care, previousSlugs: ['cuoco-esempio-berna'] };

    expect(getRegisteredSlug(polluted, registry)).toBeNull();
    registerJobSlug(polluted, registry);
    expect(registry[fingerprintJob(care)].canonicalSlug).toBe('apprendista-cura-clinica-thun');
    expect(registry['id|jobalino.ch|1']).toEqual(legacyEntry());
  });
});
