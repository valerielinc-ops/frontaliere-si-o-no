import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  buildStableId,
  extractJobIdentityFromUrl,
  fingerprintJob,
  getRegisteredSlug,
  hardenJobLocaleFields,
  legacyFingerprintJob,
  mergeAndDeduplicate,
  registerJobSlug,
  stableSlugHash,
} from '../scripts/lib/dedicated-crawler-common.mjs';

import {
  buildRecoveryEvidenceIndex,
  loadRestoreDenylist,
  planSliceSlugRecovery,
} from '../scripts/backfill-prev-slugs-from-loss-events.mjs';
import { SLUG_REGISTRY_CORRECTIONS } from '../scripts/lib/slug-registry-corrections.mjs';
import { buildSlug } from '../scripts/lib/regenerate-slugs-helpers.mjs';
import { jobDetailOwnershipRouteClaimsFor } from '../scripts/lib/published-slug-stability.mjs';
import { buildActiveJobBridgePathPlan, planActiveJobCanonAliases } from '../build-plugins/shared/jobCanonBridgePaths';
import { repairAttestedPostingSlugs } from '../scripts/lib/crawler-commit-ownership.mjs';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';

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
  it('does not copy or re-register an overlapping pin without full posting identity', () => {
    const registry: Record<string, any> = { 'id|jobalino.ch|1': legacyEntry() };
    const polluted = { ...care, slug: cook.slug, slugByLocale: cook.slugByLocale };

    expect(getRegisteredSlug(polluted, registry)).toBeNull();
    registerJobSlug(polluted, registry);
    expect(registry[fingerprintJob(care)]).toBeUndefined();
    expect(registry['id|jobalino.ch|1']).toEqual(legacyEntry());

    // A regular numeric posting ID is not rewritten or discarded.
    const numeric = job('1', cook.slug);
    expect(fingerprintJob(numeric)).toBe(legacyFingerprintJob(numeric));
    expect(getRegisteredSlug(numeric, registry)).toEqual(legacyEntry());
  });

  it('does not re-pin a poisoned master after a previous write appended collision suffixes', () => {
    const registry: Record<string, any> = { 'id|jobalino.ch|1': legacyEntry() };
    let polluted = { ...care, slug: cook.slug, slugByLocale: {} };
    for (let cycle = 0; cycle < 3; cycle += 1) {
      expect(getRegisteredSlug(polluted, registry)).toBeNull();
      registerJobSlug(polluted, registry);
      expect(registry[fingerprintJob(care)]).toBeUndefined();
      polluted = { ...polluted, slug: `${polluted.slug}-2` };
    }
    expect(registry['id|jobalino.ch|1']).toEqual(legacyEntry());
  });

  it('refuses a locale-only overlap and keeps a registry entry already keyed by the full ID', () => {
    const registry: Record<string, any> = { 'id|jobalino.ch|1': legacyEntry() };
    registerJobSlug({ ...care, slugByLocale: { ...care.slugByLocale, en: cook.slug } }, registry);
    expect(registry[fingerprintJob(care)]).toBeUndefined();

    registerJobSlug(care, registry);
    expect(getRegisteredSlug({ ...care, slug: cook.slug }, registry)?.canonicalSlug).toBe(care.slug);
    expect(registry['id|jobalino.ch|1']).toEqual(legacyEntry());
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


it('restores the attested MPA posting and all eight historic paths without claiming hospitality paths', () => {
  const locales = ['it', 'en', 'de', 'fr'] as const;
  const correction = SLUG_REGISTRY_CORRECTIONS.find(
    ({ key }) => key === 'id|onlyfy.jobs|7fucdjp7605ic6xi6wk5yn527vbbrr9',
  )!;
  const contaminated = Object.fromEntries(locales.map((locale) => [locale, String(correction.locales[locale]!.from)]));
  const oldRoutes = [
    'medizinische-r-praxisassistentin-80-100-jobsharing-moglich-vitrea-gesundheit-fischingen',
    'medizinische-r-praxisassistentin-80-100-jobsharing-moglich-vitrea-gesundheit-dussnang',
  ];
  const titleByLocale = {
    it: 'Assistente medico 80-100% (condivisione possibile)',
    en: 'Medical assistant 80-100% (job sharing possible)',
    de: 'Medizinische/r PraxisassistentIn 80-100% (Jobsharing möglich)',
    fr: 'Assistant médical 80-100% (part de travail possible)',
  };
  const row = {
    url: 'https://vamed-ag-ch.onlyfy.jobs/de/job/7fucdjp7605ic6xi6wk5yn527vbbrr9',
    id: 'vitrea-gesundheit-0496669fb737',
    company: 'Vitrea Gesundheit',
    location: 'Dussnang',
    canton: 'TG',
    sourceLang: 'de',
    title: titleByLocale.de,
    titleByLocale,
    slug: contaminated.it,
    slugByLocale: { ...contaminated },
    previousSlugs: [...oldRoutes, contaminated.it],
    previousSlugsByLocale: Object.fromEntries(locales.map((locale) => [locale, [...oldRoutes, contaminated[locale]]])),
  };
  const legacy = { ...legacyEntry(), canton: 'TG', canonicalSlug: contaminated.de, slugByLocale: contaminated };
  const registry: Record<string, any> = { 'id|onlyfy.jobs|7': structuredClone(legacy) };
  expect(fingerprintJob(row)).toBe(correction.key);
  const original = structuredClone(row);
  expect(getRegisteredSlug(row, registry)).toBeNull();
  expect(row).toEqual(original);

  const source = path.join(tmp, 'vitrea-direct-stage.json');
  const output = path.join(tmp, 'vitrea-direct-stage.out.json');
  const verdict = path.join(tmp, 'vitrea-direct-stage.verdict');
  fs.writeFileSync(source, JSON.stringify({ jobs: [original] }));
  execFileSync(process.execPath, [
    path.resolve('scripts/lib/crawler-commit-ownership.mjs'),
    'vitrea-gesundheit', source, source, tmp, output, verdict, source,
  ]);
  expect(fs.readFileSync(verdict, 'utf8')).toBe('skipped\n');
  const prepared = JSON.parse(fs.readFileSync(output, 'utf8')).jobs[0];
  expect(prepared.slug).toBe(correction.locales.it!.to);
  expect(prepared.previousSlugs).toEqual(oldRoutes);

  const hardened = path.join(tmp, 'vitrea-harden.json');
  fs.writeFileSync(hardened, JSON.stringify([original]));
  expect(hardenJobLocaleFields({ dataJobsPath: hardened }).changed).toBe(true);
  const persisted = JSON.parse(fs.readFileSync(hardened, 'utf8'))[0];
  expect(persisted.slug).toBe(correction.locales.it!.to);
  expect(persisted.previousSlugs).not.toContain(contaminated.it);

  const regenDirectory = path.join(tmp, 'vitrea-regeneration');
  fs.mkdirSync(regenDirectory);
  const regenSlice = path.join(regenDirectory, 'vitrea-gesundheit.json');
  fs.writeFileSync(regenSlice, JSON.stringify({ jobs: [original] }));
  execFileSync(process.execPath, [path.resolve('scripts/regenerate-slugs-by-locale.mjs')], {
    env: { ...process.env, SLUG_REGENERATION_SLICES_DIR_OVERRIDE: regenDirectory },
  });
  const regenerated = JSON.parse(fs.readFileSync(regenSlice, 'utf8')).jobs[0];
  expect(regenerated.slug).toBe(correction.locales.it!.to);
  expect(regenerated.previousSlugs).not.toContain(contaminated.it);

  registerJobSlug(row, registry);
  expect(registry['id|onlyfy.jobs|7']).toEqual(legacy);

  // A three-way publish can bank an outgoing current slug from its remote side.
  const resurrected = {
    ...structuredClone(row),
    previousSlugs: [...row.previousSlugs, contaminated.it],
    previousSlugsByLocale: { ...row.previousSlugsByLocale, en: [...oldRoutes, contaminated.en] },
  };
  const unrelated = { ...structuredClone(resurrected), url: row.url.replace('vamed-ag-ch', 'other-employer') };
  const unrelatedSnapshot = structuredClone(unrelated);
  repairAttestedPostingSlugs({ jobs: [resurrected, unrelated] });
  expect(resurrected.previousSlugs).toEqual(oldRoutes);
  expect(resurrected.previousSlugsByLocale.en).toEqual(oldRoutes);
  expect(unrelated).toEqual(unrelatedSnapshot);

  // The loss scanner saw these as canonicals on the same ID and URL.
  const recovery = {
    file: 'vitrea-gesundheit.json',
    entries: [{ jobId: row.id, slugs: Object.values(contaminated) }],
    currentJobs: [row],
    evidenceBySlug: buildRecoveryEvidenceIndex([{ commit: '1300582579a8033264a2cf8f48ce4b2bc511b365', jobs: [original] }]),
  };
  const unguarded = planSliceSlugRecovery({ ...recovery, denylist: new Set() });
  expect(unguarded.map(({ decision }) => decision)).toEqual(Array(4).fill('restore'));
  const guarded = planSliceSlugRecovery({ ...recovery, denylist: loadRestoreDenylist() });
  expect(guarded.map(({ decision, reason }) => [decision, reason])).toEqual(Array(4).fill(['reject', 'denylisted']));

  const plan = buildActiveJobBridgePathPlan([row], { winners: {}, reservedHubSlugs: new Set() });
  const aliases = planActiveJobCanonAliases(plan, () => undefined).aliases;
  const claims = jobDetailOwnershipRouteClaimsFor(row, { expired: false });
  expect(claims.some(({ slug }) => Object.values(contaminated).includes(slug))).toBe(false);
  expect(row.previousSlugs).toEqual(oldRoutes);
  for (const locale of locales) {
    const canonical = buildSlug(titleByLocale[locale], row.company, row.location);
    expect(row.slugByLocale[locale]).toBe(canonical);
    expect(registry[correction.key].slugByLocale[locale]).toBe(canonical);
    expect(row.previousSlugsByLocale[locale]).toEqual(oldRoutes);
    const target = buildCanonicalJobDetailPath(locale, row, canonical);
    for (const old of oldRoutes) {
      if (old === canonical) {
        expect(claims.find((claim) => claim.locale === locale && claim.slug === old)?.path).toBe(target.replace(/\/$/, ''));
      } else {
        expect(aliases.find((alias) => alias.locale === locale && alias.slug === old)?.targetPath).toBe(target);
      }
    }
  }
});
