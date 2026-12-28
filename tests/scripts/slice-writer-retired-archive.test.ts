// @vitest-environment node
/**
 * Invariant: a posting that a slice write retires lands in the expired archive
 * with its title, so the build emits the expired soft-landing and not the
 * noindex «Offerta non verificata» stub (build-plugins/shared/jobArchiveEvidence.ts).
 *
 * Measured on 2026-11-12: Città di Locarno (b56ac5328bf0, 2026-11-07), Guess
 * (2cef9bb5b374, 2026-11-05) and Sintetica (d2f9db568bf6, 2026-11-10) dropped
 * postings with GSC clicks through bespoke runners that call
 * writeJobsCrawlerSlice directly; none of them reached
 * data/jobs/expired/by-crawler, and the live pages became stubs. The writer is
 * the common funnel of ~119 runners, so the archive step lives there.
 *
 * The writer runs in a child process on a temporary copy of its import closure
 * (same scheme as slice-writer-observation-heartbeat.test.ts): no tracked file
 * is read or written.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ASSEMBLE_AUX_DATA_INPUTS,
  listAssembleCodeClosure,
  retiredSliceRows,
} from '../../scripts/assemble-jobs-dataset.mjs';
import { medimeoWorkplaceContinuityRoutes, prepareMedimeoWorkplaceHolds } from '../../scripts/lib/medimeo-workplace-hold.mjs';
import { jobDetailOwnershipRouteClaimsFor } from '../../scripts/lib/published-slug-stability.mjs';
import { localeRouteKeys } from '../../scripts/lib/expired-jobs-archive.mjs';
import {
  ARTIFICIALY_JAZZHR_LISTING,
  artificialyJazzHrStableId,
  confirmArtificialyJazzHrRetirements,
} from '../../scripts/lib/artificialy-jazzhr.mjs';
import { mergeArtificialySourceRows } from '../../scripts/update-artificialy-jobs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();
const KEY = 'comune-ritirato';

type Job = Record<string, any>;

let tmpRoot = '';
let activeSlicePath: (key: string) => string;

function description(n: number) {
  return [
    'Il', 'Municipio', 'apre', 'un', 'concorso', 'per', 'la', 'cancelleria', 'comunale', 'La', 'persona',
    'si', 'occupera', 'della', 'gestione', 'degli', 'atti', 'dello', 'sportello', 'al', 'pubblico', 'e',
    'della', 'corrispondenza', 'con', 'gli', 'uffici', 'cantonali', 'Requisiti', 'attestato', 'federale',
    'di', 'capacita', 'esperienza', 'in', 'amministrazione', 'pubblica', 'buona', 'conoscenza', 'del',
    'tedesco', 'Entrata', 'in', 'servizio', 'da', 'convenire', 'Riferimento', String(n),
  ].join(' ');
}

function posting(n: number, overrides: Job = {}): Job {
  const title = `Impiegata amministrativa ${n}`;
  const slug = `impiegata-amministrativa-${n}-comune-ritirato-locarno`;
  return {
    id: `${KEY}-${n}`,
    url: `https://www.comune-ritirato.invalid/concorsi/${n}`,
    slug,
    slugByLocale: { it: slug },
    company: 'Comune Ritirato',
    companyKey: KEY,
    title,
    sourceLang: 'it',
    titleByLocale: { it: title, de: `Verwaltungsangestellte ${n}`, en: `Administrative clerk ${n}`, fr: `Employée administrative ${n}` },
    description: description(n),
    descriptionByLocale: { it: description(n) },
    location: 'Locarno',
    addressLocality: 'Locarno',
    canton: 'TI',
    postedDate: daysAgo(3).slice(0, 10),
    firstSeenAt: daysAgo(20),
    crawledAt: daysAgo(1),
    source: 'Dedicated Parser',
    ...overrides,
  };
}

function findFiles(name: string, under: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.isSymbolicLink()) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.name === name) found.push(abs);
    }
  };
  walk(under);
  return found;
}

/** The expired slice the writer persisted, found under the temporary root. */
function expiredSlice(key = KEY): Job[] {
  const files = findFiles(`${key}.json`, tmpRoot).filter((file) => file.includes(`${path.sep}expired${path.sep}`));
  if (files.length === 0) return [];
  expect(files).toHaveLength(1);
  return JSON.parse(fs.readFileSync(files[0], 'utf8'));
}

/**
 * `seeded`: the dedicated-runner path, where runDedicatedBaseCrawler replaces
 * the slice file with this run's working set before the final write, so the
 * file on disk no longer holds the rows the merge dropped.
 * `proof`: the housekeeping path of writeJobsCrawlerSliceVerified.
 */
function runWriter(fresh: Job[], {
  seeded = false, proof, key = KEY, exactProof, expectedError, observedIds, pkbSnapshot,
}: {
  seeded?: boolean; proof?: Job[]; key?: string; exactProof?: Job[]; expectedError?: string;
  observedIds?: string[]; pkbSnapshot?: 'complete' | 'incomplete';
} = {}) {
  fs.writeFileSync(path.join(tmpRoot, 'fresh.json'), JSON.stringify(fresh));
  fs.writeFileSync(path.join(tmpRoot, 'proof.json'), JSON.stringify(exactProof ?? proof ?? []));
  fs.writeFileSync(path.join(tmpRoot, 'write-slice.mjs'), [
    "import fs from 'node:fs';",
    "import { readExistingCrawlerJobs, writeJobsCrawlerSlice, writeJobsCrawlerSliceVerified } from './scripts/assemble-jobs-dataset.mjs';",
    exactProof ? "import { writeArtificialySlice } from './scripts/update-artificialy-jobs.mjs';" : '',
    pkbSnapshot ? "import { planPkbAuthoritativeSnapshot, writePkbAuthoritativeSlice } from './scripts/update-pkb-private-bank-jobs.mjs';" : '',
    "import { seedCrawlerSlicesFromDataJobs } from './scripts/lib/dedicated-crawler-common.mjs';",
    "const fresh = JSON.parse(fs.readFileSync('fresh.json', 'utf8'));",
    "const proof = JSON.parse(fs.readFileSync('proof.json', 'utf8'));",
    seeded ? `seedCrawlerSlicesFromDataJobs(process.cwd(), ['${KEY}'], 'fresh.json');` : '',
    pkbSnapshot
      ? `const prior = readExistingCrawlerJobs('${key}');
        const { mergedJobs, activeSourceIds } = planPkbAuthoritativeSnapshot(prior, fresh, {
          complete: ${pkbSnapshot === 'complete'}, declaredTotal: fresh.length, detailsParsed: fresh.length, detailsBuilt: fresh.length,
        });
        await writePkbAuthoritativeSlice(mergedJobs, prior, activeSourceIds);`
      : exactProof
      ? 'await writeArtificialySlice(fresh, [], proof);'
      : proof
      ? `await writeJobsCrawlerSliceVerified('${key}', fresh, { housekeepingProof: proof.map((job) => ({ job, reason: 'thin-source', definitive: true })) });`
      : observedIds
      ? `writeJobsCrawlerSlice('${key}', fresh, {
          forbidRetirement: true, observedJobs: fresh.filter((job) => ${JSON.stringify(observedIds)}.includes(job.id)),
        });`
      : `writeJobsCrawlerSlice('${key}', fresh);`,
  ].join('\n'));
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key === 'GOOGLE_APPLICATION_CREDENTIALS' || key === 'GITHUB_ACTIONS' || key === 'GITHUB_RUN_ID') continue;
    env[key] = value;
  }
  // The housekeeping sidecar is bound to a run: give the child a fake one,
  // written under the temporary root.
  const runEnv: Record<string, string> = proof || exactProof || pkbSnapshot
    ? { GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1', RUNNER_TEMP: tmpRoot }
    : {};
  const result = spawnSync(process.execPath, ['write-slice.mjs'], {
    cwd: tmpRoot,
    env: { ...env, ...runEnv, PATH: `${path.join(tmpRoot, 'bin')}${path.delimiter}${env.PATH || ''}`, SKIP_OWNERSHIP_GUARD: '1', CRAWLER_SLICE_ONLY: '1' },
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (expectedError) {
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(expectedError);
  } else if (result.status !== 0) {
    throw new Error(`write-slice.mjs exited ${result.status}\n${result.stdout}\n${result.stderr}`);
  }
  return `${result.stdout}\n${result.stderr}`;
}

beforeAll(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slice-writer-retired-'));
  tmpRoot = root;
  activeSlicePath = (key) => path.join(root, 'data', 'jobs', 'by-crawler', `${key}.json`);
  const runners = ['update-artificialy-jobs.mjs', 'update-pkb-private-bank-jobs.mjs'];
  fs.mkdirSync(path.join(tmpRoot, 'bin'));
  fs.writeFileSync(path.join(tmpRoot, 'bin', 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const closure = new Set(runners.flatMap((runner) =>
    [...listAssembleCodeClosure(path.join(REPO_ROOT, 'scripts', runner))]));
  for (const abs of closure) {
    if (!fs.existsSync(abs) || !abs.startsWith(REPO_ROOT + path.sep)) continue;
    const dest = path.join(tmpRoot, path.relative(REPO_ROOT, abs));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(abs, dest);
  }
  for (const rel of ASSEMBLE_AUX_DATA_INPUTS) {
    const src = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(src)) continue;
    const stat = fs.statSync(src);
    if (stat.isFile() && stat.size > 1_000_000) continue;
    fs.mkdirSync(path.dirname(path.join(tmpRoot, rel)), { recursive: true });
    fs.cpSync(src, path.join(tmpRoot, rel), { recursive: true });
  }
  fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(tmpRoot, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(tmpRoot, 'package.json'), JSON.stringify({ type: 'module' }));
});

afterAll(() => {
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('writeJobsCrawlerSlice archives the rows it retires', () => {
  it('an ordinary drop by a bespoke runner (Locarno shape) leaves a titled archive record', () => {
    const all = [1, 2, 3, 4, 5, 6].map((n) => posting(n));
    runWriter(all);
    expect(expiredSlice()).toEqual([]);

    // One bando of six closes at the source: 6 -> 5 is below the shrink
    // guard, so before the fix nothing archived it.
    const log = runWriter(all.filter((job) => job.id !== `${KEY}-3`));
    expect(log).toContain('Retired archive guard: archived 1 removed job(s)');

    const archived = expiredSlice();
    expect(archived.map((entry) => entry.slug)).toEqual([posting(3).slug]);
    expect(archived[0].title).toBe(posting(3).title);
    expect(archived[0].titleByLocale?.de).toBe(posting(3).titleByLocale.de);
    expect(typeof archived[0].expiredAt).toBe('string');
  });

  it('is idempotent: a repeated write does not rewrite the archive record', () => {
    const before = expiredSlice();
    runWriter([1, 2, 4, 5, 6].map((n) => posting(n)));
    expect(expiredSlice()).toEqual(before);
  });

  it('a renamed posting (same id, old slug in its history) is not retired', () => {
    const renamedSlug = 'impiegata-amministrativa-al-50-2-comune-ritirato-locarno';
    const renamed = posting(2, {
      title: 'Impiegata amministrativa al 50% 2',
      slug: renamedSlug,
      slugByLocale: { it: renamedSlug },
      previousSlugs: [posting(2).slug],
    });
    runWriter([posting(1), renamed, posting(4), posting(5), posting(6)]);
    expect(expiredSlice().map((entry) => entry.slug)).not.toContain(posting(2).slug);
  });
});

/**
 * Invariant (2026-11-28, wave 10df597a2d5): every locale route of a posting
 * that leaves the slice is still held afterwards, by a live row or by the
 * archive. The writer used to call a row «not retired» as soon as ONE of its
 * slugs was answered by a live row; store chains share a generic slug across
 * dozens of postings (Denner, `verkaufer-in-denner`), so the other routes of
 * the dropped posting were lost.
 */
describe('no route of a dropped posting is lost', () => {
  const SHARED = 'shop-assistant-comune-ritirato';
  const withRoutes = (n: number, overrides: Job = {}) => posting(n, {
    slugByLocale: { it: posting(n).slug, en: SHARED },
    previousSlugsByLocale: { de: [`alte-verwaltungsstelle-${n}`], fr: [`ancien-poste-${n}`] },
    ...overrides,
  });
  const all = () => [1, 2, 3, 4, 5, 6].map((n) => withRoutes(n));
  const without = (...numbers: number[]) => all().filter((job) => !numbers.some((n) => job.id === `${KEY}-${n}`));
  const routes = (rows: Job[]): string[] => rows.flatMap((row) => [...localeRouteKeys(row)]);
  const writtenSlice = (): Job[] => {
    const files = findFiles(`${KEY}.json`, tmpRoot)
      .filter((file) => path.basename(path.dirname(file)) === 'by-crawler')
      .filter((file) => !file.includes(`${path.sep}expired${path.sep}`) && !file.includes('summaries'));
    expect(files).toHaveLength(1);
    return JSON.parse(fs.readFileSync(files[0], 'utf8')).jobs;
  };
  const lostRoutes = (before: Job[]) => {
    const held = new Set(routes([...writtenSlice(), ...expiredSlice()]));
    return routes(before).filter((route) => !held.has(route));
  };
  const reset = () => {
    for (const file of findFiles(`${KEY}.json`, tmpRoot)) fs.rmSync(file);
  };

  it('a dropped posting sharing one generic slug with a live row, on the seeded dedicated-runner path', () => {
    reset();
    runWriter(all());
    const before = writtenSlice();
    runWriter(without(3), { seeded: true });
    expect(lostRoutes(before)).toEqual([]);
  });

  it('a revived posting dropped again: the titled record under its slug does not hold the new routes', () => {
    reset();
    runWriter(all());
    runWriter(without(3));
    const revived = withRoutes(3, {
      previousSlugsByLocale: { de: ['alte-verwaltungsstelle-3', 'neue-verwaltungsstelle-3'], fr: ['ancien-poste-3'] },
    });
    runWriter([...without(3), revived]);
    const before = writtenSlice();
    runWriter(without(3), { seeded: true });
    expect(lostRoutes(before)).toEqual([]);
  });

  it('an ordinary drop written together with a housekeeping proof for another one', () => {
    reset();
    runWriter(all());
    const before = writtenSlice();
    runWriter(without(3, 5), { seeded: true, proof: [withRoutes(5)] });
    expect(lostRoutes(before)).toEqual([]);
  });

  it('does not rewrite the archive once every route is held', () => {
    const snapshot = expiredSlice();
    runWriter(without(3, 5), { seeded: true });
    expect(expiredSlice()).toEqual(snapshot);
  });
});

describe('retiredSliceRows()', () => {
  it('returns rows absent from the write by identity and by route', () => {
    const prior = [posting(1), posting(2), posting(3)];
    expect(retiredSliceRows(prior, [posting(1), posting(2)]).map((job) => job.id)).toEqual([`${KEY}-3`]);
  });

  it('keeps a row whose slug survives on another written row (collapsed duplicate)', () => {
    const survivor = posting(1, { previousSlugs: [posting(3).slug] });
    expect(retiredSliceRows([posting(1), posting(3)], [survivor])).toEqual([]);
  });

  it('keeps a row handed to another crawler key by the ownership guard', () => {
    expect(retiredSliceRows([posting(1), posting(2)], [posting(1)], [posting(2)])).toEqual([]);
  });

  it('has nothing to retire without a previous slice', () => {
    expect(retiredSliceRows(null, [posting(1)])).toEqual([]);
    expect(retiredSliceRows([], [posting(1)])).toEqual([]);
  });
});

it('rejects an incomplete Artificialy shrink atomically, then archives only the proven closure', async () => {
  const key = 'artificialy';
  const previous = [
    posting(1, {
      id: artificialyJazzHrStableId('ClosedRole1'), companyKey: key, company: 'Artificialy',
      url: `${ARTIFICIALY_JAZZHR_LISTING}ClosedRole1/role`,
    }),
    posting(3, {
      id: 'legacy-role', companyKey: key, company: 'Artificialy',
      url: 'https://www.linkedin.com/jobs/view/4462149285/',
    }),
  ];
  runWriter(previous, { key });
  const slice = activeSlicePath(key);
  const stored = JSON.parse(fs.readFileSync(slice, 'utf8')).jobs as Job[];
  const proof = await confirmArtificialyJazzHrRetirements(stored, {
    fetchReceipt: { listingCompletion: 'complete' }, listedPostingIds: ['ListedRole1'],
  }, { fetchImpl: async () => new Response('Not Found', { status: 404 }) });
  expect(proof).toHaveLength(1);

  const before = fs.readFileSync(slice, 'utf8');
  const accepted = mergeArtificialySourceRows(stored, [], proof).mergedTarget;
  expect(accepted.map(({ id }) => id)).toEqual(['legacy-role']);
  const boilerplate = "L'azienda è un'azienda internazionale leader nel settore. Ha collaboratori in tutto il mondo e offre opportunità uniche.";
  const degraded = accepted.map((job) => ({ ...job, description: boilerplate, descriptionByLocale: { it: boilerplate } }));
  const rejectedLog = runWriter(degraded, {
    key, exactProof: proof, expectedError: 'Refusing shrink without exact JazzHR closure evidence for every removed row',
  });

  expect(rejectedLog).toContain('quarantined 1 marker-phrase boilerplate job(s)');
  expect(rejectedLog).toContain('Shrink guard FAILED for artificialy: 0/2 jobs');
  expect(fs.readFileSync(slice, 'utf8')).toBe(before);
  expect(expiredSlice(key)).toEqual([]);

  runWriter(accepted, { key, exactProof: proof });
  const remaining = JSON.parse(fs.readFileSync(slice, 'utf8')).jobs as Job[];
  expect(remaining.map(({ id }) => id).sort()).toEqual(stored.filter(({ id }) => id !== proof[0].job.id).map(({ id }) => id).sort());
  expect(expiredSlice(key)).toEqual([expect.objectContaining({
    id: proof[0].job.id, slug: proof[0].job.slug, title: proof[0].job.title,
  })]);
});

it('allows a partial detail upsert only when exact prior rows survive with their old heartbeat', () => {
  const key = 'partial-detail-writer';
  const previous = [1, 2].map((id) => posting(id, { companyKey: key, referenceNumber: String(id) }));
  runWriter(previous, { key });
  const file = activeSlicePath(key);
  const before = fs.readFileSync(file, 'utf8');
  const stored = JSON.parse(before).jobs as Job[];
  const fresh = posting(3, { companyKey: key, referenceNumber: '3' });

  runWriter([stored[0], fresh], {
    key, observedIds: [fresh.id], expectedError: 'refusing a slice that would remove or rekey an existing posting',
  });
  expect(fs.readFileSync(file, 'utf8')).toBe(before);
  expect(expiredSlice(key)).toEqual([]);

  runWriter([...stored, fresh], { key, observedIds: [fresh.id] });
  const written = JSON.parse(fs.readFileSync(file, 'utf8')).jobs as Job[];
  expect(written).toHaveLength(3);
  expect(written.find((job) => job.id === fresh.id)?.crawledAt).not.toBe(fresh.crawledAt);
  for (const prior of stored) {
    expect(written.find((job) => job.id === prior.id)?.crawledAt).toBe(prior.crawledAt);
  }
  expect(expiredSlice(key)).toEqual([]);
});

it('retires only absent PKB requisition 32 and preserves the active URL of requisition 33', () => {
  const key = 'pkb-private-bank';
  const activeAuditor = 'junior-internal-auditor-pkb-private-bank-lugano';
  const retiredAuditor = 'junior-internal-auditor-pkb-private-bank-sa-lugano-b8c9808943';
  const job = (id: number, slug: string, other = {}) => posting(id, {
    id: `${key}-${id}`, company: 'PKB Private Bank SA', companyKey: key,
    title: id === 31 ? 'Compliance Officer' : 'Junior Internal Auditor',
    url: `https://careers.pkb.ch/job/view-job.php?id=${id}-lugano&language=it`,
    slug, slugByLocale: { it: slug }, location: 'Lugano', addressLocality: 'Lugano',
    ...other,
  });
  const primary = job(31, 'compliance-officer-pkb-private-bank-lugano');
  const retired = job(32, retiredAuditor, {
    previousSlugs: [activeAuditor],
    previousSlugsByLocale: { it: [activeAuditor] },
  });
  const live = job(33, activeAuditor);
  const file = activeSlicePath(key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const storedSlice = (jobs: Job[]) => JSON.stringify({ crawlerKey: key, jobs });
  const before = storedSlice([primary, retired, live]);
  fs.writeFileSync(file, before);

  runWriter([primary, live], { key, pkbSnapshot: 'incomplete', expectedError: 'snapshot is incomplete' });
  expect(fs.readFileSync(file, 'utf8')).toBe(before);
  expect(expiredSlice(key)).toEqual([]);

  const unverifiable = storedSlice([primary, { ...retired, url: 'https://pkb.ch/careers?id=32' }, live]);
  fs.writeFileSync(file, unverifiable);
  runWriter([primary, live], { key, pkbSnapshot: 'complete', expectedError: 'identity is missing or ambiguous' });
  expect(fs.readFileSync(file, 'utf8')).toBe(unverifiable);
  expect(expiredSlice(key)).toEqual([]);

  fs.writeFileSync(file, before);
  runWriter([primary, {
    ...live, id: 'pkb-private-bank-fresh-33', url: live.url.replace('33-lugano', '33-audit-lugano'),
  }], { key, pkbSnapshot: 'complete' });
  const active = JSON.parse(fs.readFileSync(file, 'utf8')).jobs as Job[];
  expect(active.map(({ id }) => id).sort()).toEqual([primary.id, live.id].sort());
  expect(active.find(({ id }) => id === live.id)?.slug).toBe(activeAuditor);
  const archived = expiredSlice(key);
  expect(archived).toEqual([expect.objectContaining({ id: retired.id, slug: retiredAuditor })]);
  const pathsFor = (row: Job, expired: boolean) => jobDetailOwnershipRouteClaimsFor(row, { expired })
    .map(({ path }) => path?.replace(/\/?$/u, '/')).filter(Boolean);
  const archivePaths = pathsFor(archived[0], true);
  const liveAuditorPaths = pathsFor(active.find(({ id }) => id === live.id)!, false);
  expect(archivePaths).toContain(`/cerca-lavoro-ticino/${retiredAuditor}/`);
  expect(liveAuditorPaths).toContain(`/cerca-lavoro-ticino/${activeAuditor}/`);
  expect(archivePaths.filter((route) => liveAuditorPaths.includes(route))).toEqual([]);

  const beforeActive = fs.readFileSync(file);
  const archiveFile = findFiles(`${key}.json`, tmpRoot).find((name) => name.includes(`${path.sep}expired${path.sep}`))!;
  const beforeArchive = fs.readFileSync(archiveFile);
  const boilerplate = "L'azienda è un'azienda internazionale leader nel settore. Ha collaboratori in tutto il mondo e offre opportunità uniche.";
  const unseen = job(34, 'finance-officer-pkb-private-bank-lugano', {
    title: 'Finance Officer',
    description: boilerplate,
    descriptionByLocale: { it: boilerplate },
  });
  const rejected = runWriter([...active, unseen], {
    key, pkbSnapshot: 'complete',
    expectedError: 'declared=3, prepared=2, uniqueIds=2',
  });
  expect(rejected).toContain('quarantined 1 marker-phrase boilerplate job(s)');
  expect(fs.readFileSync(file)).toEqual(beforeActive);
  expect(fs.readFileSync(archiveFile)).toEqual(beforeArchive);
});


it('preserves all verified published Medimeo routes when the slice retires a workplace-held posting', () => {
  const key = 'medimeo';
  const url = 'https://medimeo.ch/job/oberaerztin-oberarzt-psychiatrie-privatklinik-80-100-eine-neue-klinik-von-anfang-an-mitpraegen-3858/';
  const raw = posting(3858, {
    id: 'medimeo-edd2b251dd18', url, companyKey: key, company: 'Medimeo AG',
    location: 'Basel', addressLocality: 'Basel', canton: 'BS', postalCode: '4051',
    slug: 'medimeospecialista-3858', slugByLocale: {
      it: 'medimeospecialista-3858', en: 'medimeospecialist-3858',
      de: 'medimeofacharzt-3858', fr: 'medimeospecialiste-3858',
    },
  });
  const [held] = prepareMedimeoWorkplaceHolds([raw], { unresolved: [url] });
  const paths = medimeoWorkplaceContinuityRoutes([held]).map(({ path }) => path);
  expect(paths.length).toBeGreaterThan(4);
  const keep = Array.from({ length: 10 }, (_, index) => posting(3900 + index, {
    id: `medimeo-kept-${index}`, url: `https://medimeo.ch/job/test-${3900 + index}/`,
    companyKey: key, company: 'Medimeo AG',
  }));
  runWriter([...keep, held], { key });
  expect(JSON.parse(fs.readFileSync(activeSlicePath(key), 'utf8')).jobs).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: raw.id, workplaceVerificationHold: held.workplaceVerificationHold })]),
  );
  runWriter(keep, { key });
  expect(JSON.parse(fs.readFileSync(activeSlicePath(key), 'utf8')).jobs.some(({ id }) => id === raw.id)).toBe(false);
  const archived = expiredSlice(key).find(({ id }) => id === raw.id);
  expect(archived).toMatchObject({ id: raw.id, location: '', addressLocality: '' });
  const archivedPaths = jobDetailOwnershipRouteClaimsFor(archived, { expired: true })
    .map(({ path }) => path && path.replace(/\/?$/u, '/'));
  expect(archivedPaths).toEqual(expect.arrayContaining(paths));
});
