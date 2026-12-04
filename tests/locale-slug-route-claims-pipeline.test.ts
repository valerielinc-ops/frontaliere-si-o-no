// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  fingerprintJob,
  hardenJobLocaleFields,
  stableSlugHash,
  appendSlugDisambiguator,
} from '../scripts/lib/dedicated-crawler-common.mjs';
import { runLocaleSlugRouteClaims, serializeRouteOwners } from '../scripts/lib/locale-slug-route-claims.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();
const PLAIN_DE = 'verkaeufer-food-beispiel-handel-zuerich';
const FIRST_SEEN = daysAgo(40);

function fixtureJob(id: string, datePosted: string) {
  return {
    id,
    slug: `${id}-it-slug`,
    title: 'Verkaeufer Food',
    company: 'Beispiel Handel AG',
    companyKey: 'beispiel-handel',
    location: 'Zuerich',
    addressLocality: 'Zuerich',
    canton: 'ZH',
    url: `https://jobs.example.test/vacancy/${id}`,
    sourceLang: 'de',
    crawledAt: daysAgo(0),
    datePosted,
    firstSeenAt: FIRST_SEEN,
    titleByLocale: { it: 'Venditore Food', en: 'Food Seller', de: 'Verkaeufer Food', fr: 'Vendeur Food' },
    descriptionByLocale: {
      it: 'Descrizione di prova per la posizione di venditore nel reparto alimentare di un negozio di Zurigo, con compiti di vendita e assistenza.',
      en: 'Test description for the food seller position in a Zurich store, with sales and customer service duties across the whole shift.',
      de: 'Testbeschreibung fuer die Stelle als Verkaeufer im Lebensmittelbereich einer Filiale in Zuerich mit Verkauf und Kundenberatung.',
      fr: 'Description de test pour le poste de vendeur au rayon alimentaire dun magasin de Zurich avec vente et conseil a la clientele.',
    },
    slugByLocale: {
      it: `${id}-it-slug`,
      en: `${id}-en-slug`,
      de: PLAIN_DE,
      fr: `${id}-fr-slug`,
    },
  };
}

type Fixture = ReturnType<typeof fixtureJob>;

let tmp: string;
const previousRegistryOverride = process.env.SLUG_REGISTRY_PATH_OVERRIDE;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'route-claims-pipeline-'));
});
afterEach(() => {
  if (previousRegistryOverride === undefined) delete process.env.SLUG_REGISTRY_PATH_OVERRIDE;
  else process.env.SLUG_REGISTRY_PATH_OVERRIDE = previousRegistryOverride;
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** The registry as the crawlers wrote it: every claimant pins the plain DE slug. */
function writeRegistry(jobs: Fixture[]) {
  const registry: Record<string, unknown> = {};
  for (const job of jobs) {
    registry[fingerprintJob(job)] = {
      canonicalSlug: job.slugByLocale.it,
      canton: 'ZH',
      createdAt: '2026-10-01',
      slugByLocale: { ...job.slugByLocale },
    };
  }
  const registryPath = path.join(tmp, 'slug-registry.json');
  fs.writeFileSync(registryPath, JSON.stringify(registry));
  process.env.SLUG_REGISTRY_PATH_OVERRIDE = registryPath;
}

/** One deploy: assembled jobs.json -> hardenJobLocaleFields -> route claims. */
function deploy(label: string, jobs: Fixture[], ownersPath: string, today: string) {
  const dataJobsPath = path.join(tmp, `jobs-${label}.json`);
  fs.writeFileSync(dataJobsPath, JSON.stringify(jobs));
  const hardened = hardenJobLocaleFields({ dataJobsPath, includeJobs: true });
  const hardenedJobs = hardened.jobs as Fixture[];
  const result = runLocaleSlugRouteClaims({ jobs: hardenedJobs, root: ROOT, ownersPath, today });
  expect(result.skipped).toBe(false);
  return Object.fromEntries(hardenedJobs.map((job) => [job.id, job]));
}

describe('locale slug route claims after the registry pin (assembler output -> harden -> claims)', () => {
  it('shows the registry pin restoring the plain slug, so the claims must run after it', () => {
    const jobs = [fixtureJob('co-aaa111', daysAgo(1)), fixtureJob('co-bbb222', daysAgo(3))];
    writeRegistry(jobs);
    const ownersPath = path.join(tmp, 'owners.json');
    fs.writeFileSync(ownersPath, serializeRouteOwners({}, '2026-11-01T00:00:00.000Z'));

    // Claims first, then hardening: the pin puts the plain slug back.
    const early = JSON.parse(JSON.stringify(jobs)) as Fixture[];
    runLocaleSlugRouteClaims({ jobs: early, root: ROOT, ownersPath, today: '2026-12-04' });
    expect(early[1].slugByLocale.de).not.toBe(PLAIN_DE);
    const earlyPath = path.join(tmp, 'early.json');
    fs.writeFileSync(earlyPath, JSON.stringify(early));
    const hardened = hardenJobLocaleFields({ dataJobsPath: earlyPath, includeJobs: true }).jobs as Fixture[];
    expect(hardened.find((job) => job.id === 'co-bbb222')?.slugByLocale.de).toBe(PLAIN_DE);
  });

  it('keeps the suffix across deploys even when the loser becomes the most recent and the holder expires', () => {
    const ownersPath = path.join(tmp, 'owners.json');
    fs.writeFileSync(ownersPath, serializeRouteOwners({}, '2026-11-01T00:00:00.000Z'));
    const holder1 = fixtureJob('co-aaa111', daysAgo(2));
    const loser1 = fixtureJob('co-bbb222', daysAgo(5));
    writeRegistry([holder1, loser1]);

    // Deploy 1: both come back from the slices with the plain slug.
    const first = deploy('1', [holder1, loser1], ownersPath, '2026-12-04');
    const suffixed = appendSlugDisambiguator(PLAIN_DE, stableSlugHash(loser1));
    expect(first['co-aaa111'].slugByLocale.de).toBe(PLAIN_DE);
    expect(first['co-bbb222'].slugByLocale.de).toBe(suffixed);

    // Deploy 2: fresh slices again (the deploy output was never committed) and
    // the loser now has the newer datePosted.
    const second = deploy('2', [fixtureJob('co-aaa111', daysAgo(8)), fixtureJob('co-bbb222', daysAgo(0))], ownersPath, '2026-12-05');
    expect(second['co-aaa111'].slugByLocale.de).toBe(PLAIN_DE);
    expect(second['co-bbb222'].slugByLocale.de).toBe(suffixed);

    // Deploy 3: the holder is gone; the loser keeps its suffix.
    const third = deploy('3', [fixtureJob('co-bbb222', daysAgo(0))], ownersPath, '2026-12-06');
    expect(third['co-bbb222'].slugByLocale.de).toBe(suffixed);
    expect(third['co-bbb222'].slugByLocale.de).not.toBe(PLAIN_DE);
  });
});
