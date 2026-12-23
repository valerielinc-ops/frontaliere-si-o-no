/**
 * The slug of a registered job must not move between the crawl and
 * regenerate-slugs-by-locale.mjs, in the SOURCE locale either.
 *
 * hardenJobLocaleFields pins every registered locale; the regeneration used to
 * skip the registry for the source locale and align the slug to the
 * title-derived URL already in the served ledger. 2026-12-19..22: 206 returns
 * on 84 postings of fachkraft and sta, `…-willisau-luzern-sta-ch` against
 * `…-sta-personal-ag-willisau`, each new posting starting again.
 *
 * The real script runs in a child process, so the test covers its main loop.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fingerprintJob,
  hardenJobLocaleFields,
  resetHardenCache,
} from '../scripts/lib/dedicated-crawler-common.mjs';
import { deduplicateAssembledJobsBySlug } from '../scripts/lib/assemble-job-slug-dedup.mjs';
import { jobDetailPathsFor } from '../scripts/lib/published-slug-stability.mjs';

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'regenerate-slugs-by-locale.mjs');
const LOCALES = ['it', 'en', 'de', 'fr'] as const;

type Job = Record<string, any>;

let dir = '';
let slicePath = '';
let jobsPath = '';

const readJobs = (): Job[] => JSON.parse(fs.readFileSync(slicePath, 'utf8')).jobs;
const writeJobs = (jobs: Job[]) => fs.writeFileSync(slicePath, JSON.stringify({ jobs }));

/** One crawl or housekeeping run: harden the slice in a "new process". */
function harden(): Job[] {
  fs.writeFileSync(jobsPath, JSON.stringify(readJobs()));
  resetHardenCache();
  hardenJobLocaleFields({ dataJobsPath: jobsPath, fillEmptyWithSourceCopy: false });
  writeJobs(JSON.parse(fs.readFileSync(jobsPath, 'utf8')));
  return readJobs();
}

function regenerate(...args: string[]): Job[] {
  execFileSync(process.execPath, [SCRIPT, ...args], { env: process.env, stdio: 'pipe' });
  return readJobs();
}

function setup(jobs: Job[], registry: Record<string, unknown>, served: [Job, string, string][]) {
  writeJobs(jobs);
  fs.writeFileSync(path.join(dir, 'registry.json'), JSON.stringify(registry));
  fs.writeFileSync(path.join(dir, 'ledger.json'), JSON.stringify(Object.fromEntries(
    served.flatMap(([job, locale, slug]) => jobDetailPathsFor(locale, slug, job).map((p) => [p, '2026-11-20'])),
  )));
}

const REGISTERED_DE = 'geraetebauer-in-fuer-musterteile-willisau-luzern-muster-ch';
const TITLE_DE = 'geraetebauer-in-fuer-musterteile-muster-personal-ag-willisau';

function makeJob(overrides: Job = {}): Job {
  return {
    id: 'muster-personal-990021',
    url: 'https://www.muster-personal.example/stellen/990021',
    title: 'Geraetebauer/in fuer Musterteile',
    company: 'Muster Personal AG',
    location: 'Willisau',
    addressLocality: 'Willisau',
    canton: 'LU',
    sourceLang: 'de',
    slug: 'costruttore-di-apparecchi-per-campioni-muster-personal-ag-willisau',
    titleByLocale: {
      it: 'Costruttore di apparecchi per campioni',
      en: 'Device builder for sample parts',
      de: 'Geraetebauer/in fuer Musterteile',
      fr: "Constructeur d'appareils pour échantillons",
    },
    slugByLocale: {
      it: 'costruttore-di-apparecchi-per-campioni-muster-personal-ag-willisau',
      en: 'device-builder-for-sample-parts-muster-personal-ag-willisau',
      de: REGISTERED_DE,
      fr: 'constructeur-d-appareils-pour-echantillons-muster-personal-ag-willisau',
    },
    ...overrides,
  };
}

const entryOf = (job: Job, extra: Job = {}) => ({
  canonicalSlug: job.slug,
  slugByLocale: { ...job.slugByLocale },
  createdAt: '2026-09-29',
  canton: job.canton,
  ...extra,
});

/** Every route the job answers on in `locale`: active slug and redirects. */
const routes = (job: Job, locale: string) => [job.slugByLocale[locale], ...(job.previousSlugsByLocale?.[locale] || [])];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'source-slug-pin-'));
  fs.mkdirSync(path.join(dir, 'slices'));
  slicePath = path.join(dir, 'slices', 'muster-personal.json');
  jobsPath = path.join(dir, 'jobs.json');
  vi.stubEnv('SLUG_REGENERATION_SLICES_DIR_OVERRIDE', path.join(dir, 'slices'));
  vi.stubEnv('SLUG_REGISTRY_PATH_OVERRIDE', path.join(dir, 'registry.json'));
  vi.stubEnv('URL_FIRST_SEEN_PATH_OVERRIDE', path.join(dir, 'ledger.json'));
  vi.stubEnv('SLUG_REGENERATION_PROOF_PATH', '');
  vi.stubEnv('RUNNER_TEMP', '');
  vi.stubEnv('SKIP_AI_TRANSLATION', '1');
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetHardenCache();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('source-locale slug between crawl and regeneration', () => {
  it('keeps the registered German slug while only the title-derived URL was served', () => {
    const job = makeJob();
    // The state that oscillated: the title-derived URL is live, the registered
    // one has not reached a sitemap yet.
    setup([{ ...job, slugByLocale: { ...job.slugByLocale, de: TITLE_DE } }],
      { [fingerprintJob(job)]: entryOf(job) }, [[job, 'de', TITLE_DE]]);

    const seen: string[] = [];
    for (let run = 0; run < 3; run += 1) {
      seen.push(regenerate()[0].slugByLocale.de);
      seen.push(harden()[0].slugByLocale.de);
    }

    expect(seen).toEqual(Array(6).fill(REGISTERED_DE));
    const final = readJobs()[0];
    // The served URL keeps answering, and the other locales did not move.
    expect(routes(final, 'de')).toContain(TITLE_DE);
    for (const locale of ['it', 'en', 'fr']) {
      expect(final.slugByLocale[locale]).toBe(job.slugByLocale[locale]);
    }
  });

  it('leaves a registered source slug alone in the narrow alignment mode too', () => {
    const job = makeJob();
    setup([job], { [fingerprintJob(job)]: entryOf(job) }, [[job, 'de', TITLE_DE]]);
    expect(regenerate('--align-unserved-only')[0].slugByLocale.de).toBe(REGISTERED_DE);
  });

  it('still aligns an unregistered source slug to the served title-derived URL', () => {
    const job = makeJob();
    setup([job], {}, [[job, 'de', TITLE_DE]]);
    const [aligned] = regenerate();
    expect(aligned.slugByLocale.de).toBe(TITLE_DE);
    expect(routes(aligned, 'de')).toContain(REGISTERED_DE);
  });
});

describe('two postings registered with one plain slug', () => {
  /** The assembler: distinct postings on one Italian route, all but one suffixed. */
  const assemble = () => {
    writeJobs(deduplicateAssembledJobsBySlug(readJobs()).jobs);
    return readJobs();
  };
  const slugs = (jobs: Job[]) => jobs.map((job) => [job.id, job.slug, job.slugByLocale.it]).sort();

  it('keeps the suffix the assembler minted instead of pinning both to the plain slug', () => {
    const first = makeJob({ sourceLang: 'it', title: 'Costruttore di apparecchi per campioni' });
    const second = { ...first, id: 'muster-personal-990022', url: 'https://www.muster-personal.example/stellen/990022' };
    setup([first, second], { [fingerprintJob(first)]: entryOf(first), [fingerprintJob(second)]: entryOf(second) }, []);

    const settled = slugs(assemble());
    expect(new Set(settled.map(([, , slug]) => slug)).size).toBe(2);
    for (let run = 0; run < 2; run += 1) {
      expect(slugs(regenerate())).toEqual(settled);
      expect(slugs(harden())).toEqual(settled);
      expect(slugs(assemble())).toEqual(settled);
    }
  });
});

describe('a source URL reused for another vacancy', () => {
  it('does not pin the new posting to the slugs of the old one', () => {
    const old = makeJob();
    const oldEntry = entryOf(old);
    // The old posting moved to its own URL and still owns its slugs.
    const moved = makeJob({ id: 'muster-personal-990021-2', url: `${old.url}-2` });
    const reused = makeJob({
      title: 'Teamleitung Solaranlagen',
      company: 'Beispiel Solar AG',
      location: 'Gwatt',
      addressLocality: 'Gwatt',
      canton: 'BE',
      titleByLocale: {
        it: 'Responsabile impianti solari',
        en: 'Solar plant team lead',
        de: 'Teamleitung Solaranlagen',
        fr: "Chef d'équipe installations solaires",
      },
    });
    setup([reused, moved], { [fingerprintJob(old)]: oldEntry, [fingerprintJob(moved)]: entryOf(moved) }, []);

    regenerate();
    harden();
    const stable = regenerate();
    const [newPosting, oldPosting] = stable;
    for (const locale of LOCALES) {
      expect(newPosting.slugByLocale[locale], locale).toContain('beispiel-solar-ag-gwatt');
      expect(oldPosting.slugByLocale[locale], locale).toBe(old.slugByLocale[locale]);
    }
    // Settled: another round moves nothing.
    harden();
    expect(regenerate().map((job) => job.slugByLocale)).toEqual(stable.map((job) => job.slugByLocale));
  });
});
