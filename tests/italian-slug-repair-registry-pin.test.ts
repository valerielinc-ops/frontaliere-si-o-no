/**
 * The Italian slug of a registered job must not move between two writers.
 *
 * hardenJobLocaleFields restores the registry pin, then translateMissingJobLocales
 * ran its own "German word in the Italian slug" repair WITHOUT the registry and
 * undid the pin at every crawl; regenerate-slugs-by-locale.mjs put it back at
 * every translate run. 2026-12-19..22: 248 crawl-side and 186 regenerate-side
 * flips on volg-fenaco alone, always between a slug with a German word and one
 * without.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  hardenJobLocaleFields,
  registryPinnedLocaleSlug,
  resetHardenCache,
  translateMissingJobLocales,
} from '../scripts/lib/dedicated-crawler-common.mjs';

const PINNED_IT = 'apprendistato-come-detailhandelsfachfrau-mann-cfc-bottega-prova-wolfwil';
const DERIVED_IT = 'apprendistato-come-impiegata-o-del-commercio-al-dettaglio-afc-bottega-prova-wolfwil';
const DE = 'lehrstelle-als-detailhandelsfachfrau-mann-efz-bottega-prova-wolfwil';
const JOB_URL = 'https://recruitingapp-2908.umantis.com/Vacancies/990011/Description/1';
const REGISTRY_KEY = 'id|recruitingapp-2908.umantis.com|990011';

let dir = '';
let jobsPath = '';
let registryPath = '';

function makeJob(overrides: Record<string, unknown> = {}) {
  return {
    id: 'bottega-prova-990011',
    url: JOB_URL,
    title: 'Lehrstelle als Detailhandelsfachfrau/mann EFZ',
    company: 'Bottega Prova',
    location: 'Wolfwil',
    addressLocality: 'Wolfwil',
    sourceLang: 'de',
    slug: PINNED_IT,
    titleByLocale: {
      it: 'Apprendistato come impiegata/o del commercio al dettaglio AFC',
      en: 'Apprenticeship as a retail specialist',
      de: 'Lehrstelle als Detailhandelsfachfrau/mann EFZ',
      fr: "Place d'apprentissage dans le commerce de détail CFC",
    },
    slugByLocale: {
      it: PINNED_IT,
      en: 'apprenticeship-as-a-retail-specialist-bottega-prova-wolfwil',
      de: DE,
      fr: 'place-d-apprentissage-dans-le-commerce-de-detail-cfc-bottega-prova-wolfwil',
    },
    ...overrides,
  };
}

const writeRegistry = (registry: unknown) => fs.writeFileSync(registryPath, JSON.stringify(registry));
const writeJob = (job: unknown) => fs.writeFileSync(jobsPath, JSON.stringify([job]));
const readJob = () => JSON.parse(fs.readFileSync(jobsPath, 'utf-8'))[0];

/** One crawl: a new process hardens the file, then runs the translation pass. */
async function crawl() {
  resetHardenCache();
  await translateMissingJobLocales({ dataJobsPath: jobsPath });
  return readJob();
}

/** One housekeeping run: a new process that only hardens the file. */
function housekeeping() {
  resetHardenCache();
  hardenJobLocaleFields({ dataJobsPath: jobsPath, fillEmptyWithSourceCopy: false });
  return readJob();
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'it-slug-repair-'));
  jobsPath = path.join(dir, 'jobs.json');
  registryPath = path.join(dir, 'registry.json');
  vi.stubEnv('SLUG_REGISTRY_PATH_OVERRIDE', registryPath);
  vi.stubEnv('SKIP_AI_TRANSLATION', '1');
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetHardenCache();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Italian slug repair after translation', () => {
  it('keeps a registry-pinned slug with a German word across crawls and regenerations', async () => {
    const entry = {
      canonicalSlug: PINNED_IT,
      slugByLocale: { ...makeJob().slugByLocale },
      createdAt: '2026-09-29',
      canton: 'SO',
    };
    writeRegistry({ [REGISTRY_KEY]: entry });
    // The slice as the previous crawls left it: title-derived slug, pinned master.
    writeJob(makeJob({ slugByLocale: { ...makeJob().slugByLocale, it: DERIVED_IT } }));

    const seen: string[] = [];
    for (let run = 0; run < 3; run += 1) {
      const job = await crawl();
      seen.push(job.slugByLocale.it);
      // What regenerate-slugs-by-locale.mjs writes for a pinned locale.
      expect(registryPinnedLocaleSlug(entry, 'it', 'de', { sourceTitle: job.title })).toBe(PINNED_IT);
      seen.push(housekeeping().slugByLocale.it);
    }

    expect(seen).toEqual(Array(6).fill(PINNED_IT));
    const job = readJob();
    expect(job.slug).toBe(PINNED_IT);
    // The title-derived URL the old repair published keeps resolving.
    expect(job.previousSlugsByLocale.it).toContain(DERIVED_IT);
    expect(job.previousSlugsByLocale.it).not.toContain(PINNED_IT);
  });

  it('gives an unregistered job the same slug in the crawl and in housekeeping', async () => {
    writeRegistry({});
    // A long posting whose Italian title still carries German words: the two
    // repairs used to cut the same derived slug at 120 and at 180 characters.
    const title = 'Lehrstelle als Detailhandelsfachfrau/mann EFZ Lebensmittel und Getränke mit Verkauf im Dorfladen, Lager und Kundenberatung für die ganze Region';
    writeJob(makeJob({
      title,
      titleByLocale: { ...makeJob().titleByLocale, de: title, it: title.replace('Lehrstelle', 'Apprendistato') },
    }));

    const first = (await crawl()).slugByLocale.it;
    expect(housekeeping().slugByLocale.it).toBe(first);
    expect((await crawl()).slugByLocale.it).toBe(first);
  });

  it('still repairs an unregistered slug and keeps the replaced route', async () => {
    writeRegistry({});
    writeJob(makeJob());
    resetHardenCache();
    hardenJobLocaleFields({ dataJobsPath: jobsPath });
    // Same process, same file: hardening is cached, only the repair under test runs.
    writeJob(makeJob());
    await translateMissingJobLocales({ dataJobsPath: jobsPath });

    const job = readJob();
    expect(job.slugByLocale.it).toBe(DERIVED_IT);
    expect(job.slug).toBe(DERIVED_IT);
    expect(job.previousSlugsByLocale.it).toContain(PINNED_IT);
  });
});
