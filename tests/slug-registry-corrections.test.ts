/**
 * The slug registry is write-once: a slug pinned wrong comes back at every
 * crawl. scripts/lib/slug-registry-corrections.mjs is the one way to change a
 * pin, and these tests run the real load → merge → harden path on it.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applySlugRegistryCorrections,
  fingerprintJob,
  hardenJobLocaleFields,
  loadSlugRegistry,
  mergeAndDeduplicate,
} from '../scripts/lib/dedicated-crawler-common.mjs';
import { repairSourcePostingSlugOwnership, SLUG_REGISTRY_CORRECTIONS } from '../scripts/lib/slug-registry-corrections.mjs';
import { denylistKey, loadRestoreDenylist } from '../scripts/backfill-prev-slugs-from-loss-events.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const tmpDirs: string[] = [];
const previousOverride = process.env.SLUG_REGISTRY_PATH_OVERRIDE;
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  if (previousOverride === undefined) delete process.env.SLUG_REGISTRY_PATH_OVERRIDE;
  else process.env.SLUG_REGISTRY_PATH_OVERRIDE = previousOverride;
});

const correction = {
  key: 'id|example.ch|1234567',
  reason: 'test',
  locales: {
    it: { from: 'gestore-cookie-acme-bern', to: 'elettricista-acme-bern' },
    en: { from: ['cookie-manager-acme-bern-ab12', 'cookie-manager-acme-bern'], to: 'electrician-acme-bern' },
  },
};

it('keeps clinic routes out of Michel cook history without modifying the prior clinic claimant', () => {
  const michel = SLUG_REGISTRY_CORRECTIONS.find(({ key }) => key === 'id|jobalino.ch|1af8bea8f78facaf3dc9f46b4b3caf47')!;
  const claims = Object.fromEntries(Object.entries(michel.locales).map(([locale, slot]) => [locale, [slot.from].flat()[0]]));
  const targets = Object.fromEntries(Object.entries(michel.locales).map(([locale, slot]) => [locale, slot.to]));
  const clinicCurrentSlug = 'estate-2027-apprenticeship-professional-health-efz-professional-health-efz-psychiatry-department-100-privatklinik-meiringen-277b89430b';
  const oldSlugs = [...Object.values(claims), clinicCurrentSlug];
  const cook = {
    id: 'michel-gruppe-ag-e67bba77f50e', url: michel.sourcePosting!.url, canton: 'BE',
    slug: targets.it, slugByLocale: targets,
    previousSlugs: [...oldSlugs, 'legitimate-cook-history'],
    previousSlugsByLocale: {
      it: [...oldSlugs, 'legitimate-cook-history'],
      en: [claims.en, clinicCurrentSlug],
      de: [clinicCurrentSlug],
      fr: [clinicCurrentSlug],
    },
  };
  const clinic = {
    ...structuredClone(cook), id: 'privatklinik-meiringen-7ae63225eb4d',
    url: 'https://my.jobalino.ch/job/1d991810344cccb46bd66587de7fb38a/sommer-2027-lehrstelle-fachfrau-gesundheit-efz-fachmann-gesundheit-efz-versorgungsbereich-psychiatrie',
    slug: clinicCurrentSlug, slugByLocale: { ...claims, it: clinicCurrentSlug },
  };
  const untouched = structuredClone(clinic);
  expect(repairSourcePostingSlugOwnership(clinic)).toBe(false);
  expect(clinic).toEqual(untouched);
  expect(repairSourcePostingSlugOwnership(cook)).toBe(true);
  expect(cook.slugByLocale).toEqual(targets);
  expect(cook.previousSlugs).toEqual(['legitimate-cook-history']);
  expect(cook.previousSlugsByLocale).toEqual({ it: ['legitimate-cook-history'], en: [], de: [], fr: [] });
  expect(repairSourcePostingSlugOwnership(cook)).toBe(false);
  const denylist = loadRestoreDenylist();
  for (const slug of oldSlugs) {
    expect(denylist.has(denylistKey('michel-gruppe-ag.json', slug))).toBe(true);
    expect(denylist.has(denylistKey('privatklinik-meiringen.json', slug))).toBe(false);
  }
});

describe('applySlugRegistryCorrections', () => {
  const wrongEntry = () => ({
    canonicalSlug: 'gestore-cookie-acme-bern',
    slugByLocale: {
      it: 'gestore-cookie-acme-bern',
      en: 'cookie-manager-acme-bern',
      de: 'elektriker-acme-bern',
    },
  });

  it('replaces only the listed wrong values, in any of their forms, once', () => {
    const registry = { [correction.key]: wrongEntry(), 'id|example.ch|7654321': wrongEntry() };

    expect(applySlugRegistryCorrections(registry, [correction])).toBe(3);
    expect(registry[correction.key]).toEqual({
      canonicalSlug: 'elettricista-acme-bern',
      slugByLocale: { it: 'elettricista-acme-bern', en: 'electrician-acme-bern', de: 'elektriker-acme-bern' },
    });
    expect(registry['id|example.ch|7654321']).toEqual(wrongEntry());
    expect(applySlugRegistryCorrections(registry, [correction])).toBe(0);
  });

  it('leaves an entry that holds another value, and tolerates a missing one', () => {
    const other = { canonicalSlug: 'cuoco-acme-bern', slugByLocale: { it: 'cuoco-acme-bern' } };
    const registry = { [correction.key]: structuredClone(other) };

    expect(applySlugRegistryCorrections(registry, [correction])).toBe(0);
    expect(registry[correction.key]).toEqual(other);
    expect(applySlugRegistryCorrections({}, [correction])).toBe(0);
  });

  it('lists each key once, never a truncated one, and never replaces a slug with a wrong one', () => {
    const keys = SLUG_REGISTRY_CORRECTIONS.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const { key, locales } of SLUG_REGISTRY_CORRECTIONS) {
      // `id|jobalino.ch|1` style keys are shared by many postings.
      expect(key).not.toMatch(/\|\d{1,3}$/);
      const slots = Object.values(locales);
      const wrong = new Set(slots.flatMap((slot) => [slot!.from].flat()));
      for (const slot of slots) expect(wrong.has(slot!.to)).toBe(false);
    }
  });
});

describe('writers that parse the registry themselves', () => {
  it('clean-registry-source-copies --apply writes the corrected values back', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-corrections-'));
    tmpDirs.push(dir);
    const registryPath = path.join(dir, 'slug-registry.json');
    const [listed] = SLUG_REGISTRY_CORRECTIONS;
    const wrong = [listed.locales.it!.from].flat()[0];
    fs.writeFileSync(registryPath, JSON.stringify({
      [listed.key]: { canonicalSlug: wrong, slugByLocale: { it: wrong } },
    }));

    execFileSync(process.execPath, ['scripts/clean-registry-source-copies.mjs', '--apply'], {
      env: { ...process.env, SLUG_REGISTRY_PATH_OVERRIDE: registryPath, SLUG_REGISTRY_SLICES_DIR_OVERRIDE: dir },
      stdio: 'pipe',
    });

    const saved = JSON.parse(fs.readFileSync(registryPath, 'utf-8'));
    expect(saved[listed.key].slugByLocale.it).toBe(listed.locales.it!.to);
  }, 60_000);
});

describe('the serial registry writer reconciles attested pins from published slices', () => {
  const vitrea = SLUG_REGISTRY_CORRECTIONS.find(({ sourcePosting }) =>
    sourcePosting?.restoreDenylist?.file === 'vitrea-gesundheit.json')!;
  const source = vitrea.sourcePosting!;
  const legacyKey = 'id|onlyfy.jobs|7';
  const legacy = {
    canonicalSlug: vitrea.locales.de!.from,
    slugByLocale: Object.fromEntries(LOCALES.map((locale) => [locale, vitrea.locales[locale]!.from])),
    canton: 'TG',
  };
  const mpa = {
    id: source.restoreDenylist!.jobId,
    url: source.url.replace('/job/', '/de/job/'),
    sourceLang: 'de',
    canton: source.canton,
    slug: vitrea.locales.it!.to,
    slugByLocale: Object.fromEntries(LOCALES.map((locale) => [locale, vitrea.locales[locale]!.to])),
  };

  function fixture(extraEntries: Record<string, unknown> = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attested-pins-'));
    tmpDirs.push(dir);
    const registryPath = path.join(dir, 'slug-registry.json');
    const slicePath = path.join(dir, source.restoreDenylist!.file);
    fs.writeFileSync(registryPath, JSON.stringify({ [legacyKey]: legacy, ...extraEntries }));
    return {
      read: () => JSON.parse(fs.readFileSync(registryPath, 'utf8')),
      jobs: (jobs: (Omit<typeof mpa, 'canton'> & { canton?: string })[]) => fs.writeFileSync(slicePath, JSON.stringify({ jobs })),
      run: (...args: string[]) => execFileSync(process.execPath, ['scripts/clean-registry-source-copies.mjs', ...args], {
        env: { ...process.env, SLUG_REGISTRY_PATH_OVERRIDE: registryPath, SLUG_REGISTRY_SLICES_DIR_OVERRIDE: dir },
        encoding: 'utf8',
      }),
    };
  }

  it('persists the full fingerprint once and leaves the other posting’s truncated pin intact', () => {
    const { read, jobs, run } = fixture();
    jobs([mpa]);
    expect(run()).toMatch(/Attested pins added:\s+1/);
    expect(read()).toEqual({ [legacyKey]: legacy });

    expect(run('--apply')).toMatch(/Attested pins added:\s+1/);
    const saved = read();
    expect(saved[vitrea.key]).toMatchObject({
      canonicalSlug: mpa.slug,
      slugByLocale: mpa.slugByLocale,
      canton: 'TG',
    });
    expect(saved[legacyKey]).toEqual(legacy);
    expect(run('--apply')).toMatch(/Attested pins added:\s+0/);
    expect(read()).toEqual(saved);
  }, 60_000);

  it('requires the attested source identity and skips a conflicting route claim', () => {
    const { read, jobs, run } = fixture();
    expect(run('--apply')).toMatch(/Attested pins added:\s+0/);
    const foreign = { ...mpa, url: mpa.url.replace('vamed-ag-ch', 'other-employer') };
    expect(fingerprintJob(foreign)).toBe(vitrea.key);
    jobs([foreign]);
    expect(run('--apply')).toMatch(/Attested pins added:\s+0/);

    jobs([mpa, { ...mpa, id: 'other-job', url: source.url.replace(/[^/]+$/, '8otherpostingopaqueid') }]);
    expect(run('--apply')).toMatch(/Attested pin conflicts:\s+1/);
    expect(read()).toEqual({ [legacyKey]: legacy });
  }, 60_000);

  it.each([
    { canton: '   ', conflict: 1 },
    { canton: undefined, conflict: 1 },
    { canton: ' be ', conflict: 0 },
  ])('checks competing registry and slice routes with canton $canton', ({ canton, conflict }) => {
    const competingPin = { canonicalSlug: mpa.slug, canton };
    const registry = fixture({ 'id|example.test|other': competingPin });
    registry.jobs([mpa]);
    const slice = fixture();
    slice.jobs([mpa, {
      ...mpa,
      id: 'other-job',
      url: source.url.replace(/[^/]+$/, '8otherpostingopaqueid'),
      canton,
    }]);

    for (const { run, read } of [registry, slice]) {
      expect(run('--apply')).toContain(`Attested pin conflicts:          ${conflict}`);
      expect(Object.hasOwn(read(), vitrea.key)).toBe(conflict === 0);
      expect(read()[legacyKey]).toEqual(legacy);
    }
  }, 60_000);
});

describe('a corrected pin through the crawl path', () => {
  const url = 'https://fielmann.wd3.myworkdayjobs.com/en/External/job/Sursee/Augenoptiker--w-m-_R-13742-1';
  const listed = SLUG_REGISTRY_CORRECTIONS.find((c) => c.key === fingerprintJob({ url }))!;
  const { from, to } = listed.locales.it!;
  const wrong = [from].flat()[0];

  const slugs = (it: string) => ({
    it,
    en: 'augenoptiker-w-m-d-fielmann-ch-13',
    de: 'augenoptiker-w-m-d-fielmann-ch',
    fr: 'augenoptiker-w-m-d-fielmann-ch-13',
  });
  // The slice as it was before the correction: what a stale writer still holds.
  const staleJob = () => ({
    id: 'fielmann-fd597099f135',
    url,
    title: 'Augenoptiker (w/m/d)',
    company: 'Fielmann Group',
    companyKey: 'fielmann',
    location: 'Sursee',
    canton: 'LU',
    sourceLang: 'de',
    slug: wrong,
    slugByLocale: slugs(wrong),
    titleByLocale: {
      it: 'Ottico (m/f/d)',
      en: 'Opticians (m/f/d)',
      de: 'Augenoptiker (w/m/d)',
      fr: 'Opticiens (h/f/d)',
    },
    description: 'Wir suchen eine Augenoptikerin oder einen Augenoptiker für unsere Niederlassung in Sursee. '.repeat(3),
    descriptionByLocale: Object.fromEntries(LOCALES.map((l) => [l, `${l} `.repeat(80)])),
  });

  it('survives two merge rounds and keeps the old slug as previousSlugs', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-corrections-'));
    tmpDirs.push(dir);
    const registryPath = path.join(dir, 'slug-registry.json');
    fs.writeFileSync(registryPath, JSON.stringify({
      [listed.key]: { canonicalSlug: wrong, canton: 'LU', createdAt: '2026-01-01', slugByLocale: slugs(wrong) },
    }));
    process.env.SLUG_REGISTRY_PATH_OVERRIDE = registryPath;
    expect(loadSlugRegistry()[listed.key].slugByLocale.it).toBe(to);

    let jobs = [staleJob()];
    for (let round = 0; round < 2; round += 1) {
      const { merged } = mergeAndDeduplicate(structuredClone(jobs), [staleJob()], {});
      const dataJobsPath = path.join(dir, 'jobs.json');
      fs.writeFileSync(dataJobsPath, JSON.stringify(merged));
      hardenJobLocaleFields({ dataJobsPath });
      jobs = JSON.parse(fs.readFileSync(dataJobsPath, 'utf-8'));

      expect(jobs).toHaveLength(1);
      expect(jobs[0].slug).toBe(to);
      expect(jobs[0].slugByLocale).toEqual({ ...slugs(wrong), it: to });
      expect((jobs[0] as any).previousSlugsByLocale.it).toContain(wrong);
    }
    const saved = JSON.parse(fs.readFileSync(registryPath, 'utf-8'));
    expect(saved[listed.key].slugByLocale.it).toBe(to);
    expect(saved[listed.key].canonicalSlug).toBe(to);
  });
});

describe('pins of slugs that name no job, or the wrong one', () => {
  it.each([
    ['id|so-h.ch|a69ae1bd-0c6d-4bde-9d59-924e4e7ca79b', 'it',
      'dottore-di-discorso-medico-di-discorso-f-m-d-solothurner-spitaler-ag-soh-olten'],
    ['id|job-room.ch|3b970283-00b2-4c01-9869-0e37ac3ce58c', 'it',
      'macchina-fotografica-con-pianoforte-boutique-hotel-la-rocca-porto-ronco-3b970283'],
    ['id|pbl.ch|80c07f87-4e58-4f7c-af0b-a3481fb4308f', 'fr',
      'consultant-principal-m-m-j-80-100-psychiatrie-baselland-liestal'],
    ['id|schindler.com|1410234933', 'de', 'manager-fur-cookie-einwilligungen-schindler-basel'],
  ])('%s: the %s pin no longer holds the wrong slug', (key, locale, wrong) => {
    const registry = { [key]: { canonicalSlug: wrong, slugByLocale: { [locale]: wrong } } };

    applySlugRegistryCorrections(registry);

    expect(registry[key].slugByLocale[locale]).not.toBe(wrong);
    expect(registry[key].canonicalSlug).not.toBe(wrong);
  });

  // The canonical slug is the Italian route. A pin can hold the banner there
  // while `it` is already right: correcting `en` alone would write the English
  // slug as canonical.
  it.each([
    ['id|schindler.com|1375687533', 'manager-per-cookie-einwilligungen-schindler-st-gallen'],
    ['id|schindler.com|1410234933', 'manager-per-cookie-einwilligungen-schindler-basel'],
  ])('%s: a banner canonical becomes the Italian slug, the Italian pin stays', (key, banner) => {
    const italian = 'apprendistato-come-polimeccanico-schindler';
    const registry = {
      [key]: { canonicalSlug: banner, slugByLocale: { it: italian, en: banner, de: banner } },
    };

    applySlugRegistryCorrections(registry);

    expect(registry[key].canonicalSlug).toMatch(/^apprendistato-/);
    expect(registry[key].slugByLocale.it).toBe(italian);
  });
});
