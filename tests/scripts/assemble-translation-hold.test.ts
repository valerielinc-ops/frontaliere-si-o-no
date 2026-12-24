// @vitest-environment node
/**
 * Soglia di ammissione agenzie (decisione del proprietario 2026-10-03), sul
 * percorso vero: writeJobsCrawlerSlice → slice → assembleJobsDataset →
 * data/jobs.json + public/data/jobs.json.
 *
 *   (a) un job di agenzia NUOVO con il titolo non tradotto resta nello slice ma
 *       non è in data/jobs.json; con JOBS_INCLUDE_TRANSLATION_HELD=1 (il modo
 *       di translate-pending, la cui fase 2b legge data/jobs.json) c'è;
 *   (b) appena i titoli sono tradotti è pubblicato;
 *   (c) i job non di agenzia e quelli di agenzia già online non cambiano.
 *
 * Lo script legge e scrive sotto la propria ROOT, quindi gira in una copia
 * temporanea della sua chiusura di import (lo stesso schema di
 * assemble-jobs-cache.test.ts, limitato ai file che importa davvero), in un
 * processo figlio. Nessun file tracciato viene toccato.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASSEMBLE_AUX_DATA_INPUTS, listAssembleCodeClosure } from '../../scripts/assemble-jobs-dataset.mjs';
import { heldPopulationSlots } from '../../scripts/lib/job-locale-population.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

type Job = Record<string, any>;

let tmpRoot = '';

function description(n: number) {
  const words = [
    'Für', 'unseren', 'Kunden', 'im', 'Raum', 'Zürich', 'suchen', 'wir', 'eine', 'motivierte', 'Fachperson',
    'mit', 'abgeschlossener', 'Berufslehre', 'und', 'Erfahrung', 'in', 'der', 'Fertigung', 'von', 'Präzisionsteilen',
    'Ihre', 'Aufgaben', 'umfassen', 'Programmieren', 'Einrichten', 'Bedienen', 'moderner', 'Bearbeitungszentren',
    'Qualitätskontrolle', 'gemäss', 'Zeichnung', 'sowie', 'Wartung', 'Maschinen', 'Wir', 'bieten', 'abwechslungsreiche',
    'Tätigkeit', 'attraktive', 'Anstellungsbedingungen', 'kollegiales', 'Team', 'Weiterbildung', 'Arbeitszeit',
    'Montag', 'bis', 'Freitag', 'Schichtbetrieb', 'nach', 'Absprache', 'Referenz', String(n),
  ];
  return words.join(' ');
}

function agencyJob(n: number, overrides: Job = {}): Job {
  const title = `Polymechaniker/in CNC Fertigung ${n}`;
  const desc = description(n);
  return {
    id: `sta-hold-${n}`,
    url: `https://jobs.example.invalid/job/22${n}`,
    slug: `polymechaniker-in-cnc-fertigung-${n}-sta-personal-ag-zurich`,
    slugByLocale: {
      it: `polymechaniker-in-cnc-fertigung-${n}-sta-personal-ag-zurich`,
      en: `polymechaniker-in-cnc-fertigung-${n}-sta-personal-ag-zurich-en`,
      de: `polymechaniker-in-cnc-fertigung-${n}-zurich-sta-ch`,
      fr: `polymechaniker-in-cnc-fertigung-${n}-sta-personal-ag-zurich-fr`,
    },
    company: 'STA Personal AG',
    companyKey: 'sta',
    title,
    sourceLang: 'de',
    titleByLocale: { it: title, en: title, de: title, fr: title },
    description: desc,
    descriptionByLocale: { it: desc, en: desc, de: desc, fr: desc },
    location: 'Zürich',
    addressLocality: 'Zürich',
    canton: 'ZH',
    postedDate: daysAgo(2).slice(0, 10),
    crawledAt: daysAgo(0),
    source: 'Company Careers Crawler',
    ...overrides,
  };
}

function withTranslatedTitles(job: Job): Job {
  return {
    ...job,
    titleByLocale: {
      de: job.title,
      it: `Polimeccanico/a produzione CNC ${job.id}`,
      en: `CNC production polymechanic ${job.id}`,
      fr: `Polymécanicien/ne production CNC ${job.id}`,
    },
  };
}

function writeJson(rel: string, value: unknown) {
  const abs = path.join(tmpRoot, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, JSON.stringify(value, null, 2));
}

function readJson(rel: string) {
  return JSON.parse(fs.readFileSync(path.join(tmpRoot, rel), 'utf8'));
}

function childEnv(extra: Record<string, string> = {}) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key === 'GOOGLE_APPLICATION_CREDENTIALS' || key === 'GITHUB_ACTIONS' || key === 'GITHUB_RUN_ID') continue;
    if (key === 'JOBS_INCLUDE_TRANSLATION_HELD' || key === 'CRAWLER_SLICE_ONLY') continue;
    env[key] = value;
  }
  return { ...env, JOBS_SKIP_RECONCILIATION: '1', ...extra };
}

function runNode(args: string[], extraEnv: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd: tmpRoot,
    env: childEnv(extraEnv),
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (result.status !== 0) {
    throw new Error(`node ${args.join(' ')} exited ${result.status}\n${result.stdout}\n${result.stderr}`);
  }
  return `${result.stdout}\n${result.stderr}`;
}

function assemble(extraEnv: Record<string, string> = {}) {
  // A fresh cache dir per run: the include/exclude projections must each be
  // computed, never restored from the other's snapshot.
  fs.rmSync(path.join(tmpRoot, '.cache'), { recursive: true, force: true });
  const log = runNode(['scripts/assemble-jobs-dataset.mjs', '--no-summaries'], extraEnv);
  return { log, data: readJson('data/jobs.json') as Job[], pub: readJson('public/data/jobs.json') as Job[] };
}

const ids = (jobs: Job[]) => jobs.map((job) => job.id).sort();

beforeAll(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'assemble-translation-hold-'));
  for (const abs of listAssembleCodeClosure()) {
    if (!fs.existsSync(abs) || !abs.startsWith(REPO_ROOT + path.sep)) continue;
    const dest = path.join(tmpRoot, path.relative(REPO_ROOT, abs));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(abs, dest);
  }
  // The tracked reference data the assembly reads at run time. The two
  // multi-MB ledgers (canton pins, orphan slugs) are its own outputs or feed
  // only the reconciliation this test skips, so the sandbox starts without them.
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

describe('soglia di ammissione agenzie — writer + assemblatore reali', () => {
  it('holds only the new untranslated agency arrival, and keeps it in the slice and in the translate-pending projection', () => {
    // Slice as the code BEFORE this change left it: no stamps, untranslated
    // titles, already published.
    const online = agencyJob(1);
    writeJson('data/jobs/by-crawler/sta.json', { crawlerKey: 'sta', assembledAt: daysAgo(1), jobs: [online] });
    // A non-agency crawler with the same untranslated shape.
    const coop = { ...agencyJob(9), id: 'coop-hold-9', companyKey: 'coop', company: 'Coop', url: 'https://jobs.example.invalid/job/229', slug: 'polymechaniker-in-cnc-fertigung-9-coop-zurich', slugByLocale: {} };
    writeJson('data/jobs/by-crawler/coop.json', { crawlerKey: 'coop', assembledAt: daysAgo(1), jobs: [coop] });

    // The crawler re-crawls: the online job again, plus two new arrivals.
    const fresh = [agencyJob(1), agencyJob(2), withTranslatedTitles(agencyJob(3))];
    fs.writeFileSync(path.join(tmpRoot, 'write-slice.mjs'), [
      "import fs from 'node:fs';",
      "import { writeJobsCrawlerSlice } from './scripts/assemble-jobs-dataset.mjs';",
      "writeJobsCrawlerSlice('sta', JSON.parse(fs.readFileSync('fresh.json', 'utf8')));",
    ].join('\n'));
    fs.writeFileSync(path.join(tmpRoot, 'fresh.json'), JSON.stringify(fresh));
    runNode(['write-slice.mjs'], { SKIP_OWNERSHIP_GUARD: '1' });

    const slice = readJson('data/jobs/by-crawler/sta.json').jobs as Job[];
    expect(ids(slice)).toEqual(['sta-hold-1', 'sta-hold-2', 'sta-hold-3']);
    const byId = new Map(slice.map((job) => [job.id, job]));
    expect(byId.get('sta-hold-1')?.translationHoldSince).toBeUndefined();
    expect(byId.get('sta-hold-2')?.translationHoldSince).toBeTruthy();
    expect(byId.get('sta-hold-3')?.translationHoldSince).toBeUndefined();

    const published = assemble();
    expect(ids(published.data)).toEqual(['coop-hold-9', 'sta-hold-1', 'sta-hold-3']);
    expect(ids(published.pub)).toEqual(ids(published.data));
    expect(published.log).toContain('1 job fuori dalla pubblicazione');
    expect(readJson('data/jobs-meta.json').totalJobs).toBe(3);
    // The deploy gate (check-active-jobs-regression) counts published + held.
    expect(readJson('data/jobs-meta.json').translationHold).toMatchObject({ held: 1, byCrawler: { sta: 1 } });
    // The job-locale ratchets' population guard adds the held slots back.
    expect(heldPopulationSlots(readJson('data/jobs-meta.json'), published.data.length)).toEqual({ titles: 3, descriptions: 4 });

    const projection = assemble({ JOBS_INCLUDE_TRANSLATION_HELD: '1' });
    expect(ids(projection.data)).toEqual(['coop-hold-9', 'sta-hold-1', 'sta-hold-2', 'sta-hold-3']);
    // The stamp travels with the job: translate-pending's writers (scatter,
    // relocalize) and its registry guard read it from data/jobs.json.
    expect(projection.data.find((job) => job.id === 'sta-hold-2')?.translationHoldSince).toBeTruthy();
    // The projection is for translate-pending only: the site count is unchanged.
    expect(readJson('data/jobs-meta.json').totalJobs).toBe(3);
    // Held jobs are already inside this data/jobs.json: nothing to add twice.
    expect(heldPopulationSlots(readJson('data/jobs-meta.json'), projection.data.length)).toBeNull();
  });

  it('publishes the held job as soon as its titles are translated', () => {
    const slice = readJson('data/jobs/by-crawler/sta.json');
    slice.jobs = slice.jobs.map((job: Job) => (job.id === 'sta-hold-2' ? withTranslatedTitles(job) : job));
    writeJson('data/jobs/by-crawler/sta.json', slice);
    const published = assemble();
    expect(ids(published.data)).toEqual(['coop-hold-9', 'sta-hold-1', 'sta-hold-2', 'sta-hold-3']);
  });
});

/**
 * Il percorso dei runner dedicati (crawler-template → runDedicatedBaseCrawler):
 * prima della scrittura finale `seedCrawlerSlicesFromDataJobs` sostituisce lo
 * slice su disco con il working set del run. Misurato sui primi crawl dopo la
 * soglia (2026-10-04): fachkraft 156 nuovi, 0 trattenuti, perché lo slice
 * «precedente» letto dallo scrittore conteneva già ogni arrivo. Il confronto
 * va fatto con lo slice del run precedente (lib/crawler-previous-run-slice.mjs).
 */
describe('soglia di ammissione agenzie — dopo il seed dei runner dedicati', () => {
  function stellentreffJob(n: number, overrides: Job = {}): Job {
    return agencyJob(n, {
      id: `stt-hold-${n}`,
      url: `https://jobs.example.invalid/stt/33${n}`,
      slug: `polymechaniker-in-cnc-fertigung-${n}-stellentreff-ag-zurich`,
      slugByLocale: {
        it: `polymechaniker-in-cnc-fertigung-${n}-stellentreff-ag-zurich`,
        en: `polymechaniker-in-cnc-fertigung-${n}-stellentreff-ag-zurich-en`,
        de: `polymechaniker-in-cnc-fertigung-${n}-zurich-stellentreff-ch`,
        fr: `polymechaniker-in-cnc-fertigung-${n}-stellentreff-ag-zurich-fr`,
      },
      company: 'Stellentreff AG',
      companyKey: 'stellentreff',
      ...overrides,
    });
  }

  function runSeededWrite(firstRead: boolean) {
    // The slice the previous run committed: one job, online, untranslated.
    const online = stellentreffJob(1);
    writeJson('data/jobs/by-crawler/stellentreff.json', { crawlerKey: 'stellentreff', assembledAt: daysAgo(1), jobs: [online] });
    // This run's merged working set: the online job, a new untranslated
    // arrival and a new arrival that is already translated.
    writeJson('working-set.json', [stellentreffJob(1), stellentreffJob(2), withTranslatedTitles(stellentreffJob(3))]);
    fs.writeFileSync(path.join(tmpRoot, 'seeded-write.mjs'), [
      "import fs from 'node:fs';",
      "import { readExistingCrawlerJobs, writeJobsCrawlerSlice } from './scripts/assemble-jobs-dataset.mjs';",
      "import { seedCrawlerSlicesFromDataJobs } from './scripts/lib/dedicated-crawler-common.mjs';",
      "import { createAwaitingAdmissionCheck } from './scripts/lib/translation-publication-hold.mjs';",
      "import { computeSlicePartition, publishedSliceFor } from './scripts/lib/crawler-summary-partition.mjs';",
      "if (process.argv[2] === 'first-read') readExistingCrawlerJobs('stellentreff');",
      "seedCrawlerSlicesFromDataJobs(process.cwd(), ['stellentreff'], 'working-set.json');",
      "const working = JSON.parse(fs.readFileSync('working-set.json', 'utf8'));",
      "const awaiting = createAwaitingAdmissionCheck();",
      "const awaitingIds = working.filter((job) => awaiting(job)).map((job) => job.id);",
      "writeJobsCrawlerSlice('stellentreff', working);",
      "const published = publishedSliceFor('stellentreff');",
      "const partition = computeSlicePartition(published.beforeJobs, published.afterJobs);",
      "console.log('RESULT ' + JSON.stringify({ awaitingIds, newIds: partition.newJobs.map((job) => job.id) }));",
    ].join('\n'));
    const log = runNode(['seeded-write.mjs', firstRead ? 'first-read' : 'seed-only'], { SKIP_OWNERSHIP_GUARD: '1' });
    const line = log.split('\n').find((row) => row.startsWith('RESULT '));
    expect(line, log).toBeTruthy();
    const result = JSON.parse(String(line).slice('RESULT '.length));
    const slice = readJson('data/jobs/by-crawler/stellentreff.json').jobs as Job[];
    const heldIds = slice.filter((job) => job.translationHoldSince).map((job) => job.id).sort();
    return { ...result, heldIds, log };
  }

  for (const firstRead of [true, false]) {
    it(`holds the new untranslated arrival even though the seed already wrote it to the slice (${firstRead ? 'runner read first' : 'seed only'})`, () => {
      const { heldIds, awaitingIds, newIds, log } = runSeededWrite(firstRead);
      // The writer judges admission against the previous run's slice, not the
      // seeded file: the new untranslated arrival is held, the online job and
      // the translated arrival are not.
      expect(heldIds).toEqual(['stt-hold-2']);
      expect(log).toContain('1 job trattenuti in attesa di traduzione (1 nuovi), 0 rilasciati, 1 ammessi già tradotti');
      // The slug registry's admission check (mergeAndDeduplicate) runs after
      // the seed too: the held arrival must not enter it.
      expect(awaitingIds).toEqual(['stt-hold-2']);
      // The summary partition counts the two arrivals as new.
      expect([...newIds].sort()).toEqual(['stt-hold-2', 'stt-hold-3']);
    });
  }
});

/**
 * Stesso seed, gli altri controlli dello scrittore che confrontano il run con
 * quello precedente. Misurato su 7 giorni di commit dei gruppi crawler mentre
 * leggevano il file seminato: 1.789 firstSeenAt spostati e 1.527 postedDate
 * spostati in avanti; e un crollo 40→5 passava la guardia anti-shrink. Lo
 * slug pubblicato resta nella storia anche col codice precedente: il test lo
 * tiene come invariante.
 */
describe('scrittore degli slice — confronti con il run precedente dopo il seed', () => {
  function acmeJob(n: number, overrides: Job = {}): Job {
    return agencyJob(n, {
      id: `acme-carry-${n}`,
      url: `https://jobs.example.invalid/acme/44${n}`,
      slug: `polymechaniker-in-cnc-fertigung-${n}-acme-zurich`,
      slugByLocale: {
        it: `polymechaniker-in-cnc-fertigung-${n}-acme-zurich`,
        en: `polymechaniker-in-cnc-fertigung-${n}-acme-zurich-en`,
        de: `polymechaniker-in-cnc-fertigung-${n}-zurich-acme-ch`,
        fr: `polymechaniker-in-cnc-fertigung-${n}-acme-zurich-fr`,
      },
      company: 'Acme',
      companyKey: 'acme-carry',
      ...overrides,
    });
  }

  function seededWrite(committed: Job[], working: Job[]) {
    writeJson('data/jobs/by-crawler/acme-carry.json', { crawlerKey: 'acme-carry', assembledAt: daysAgo(1), jobs: committed });
    writeJson('acme-working-set.json', working);
    fs.writeFileSync(path.join(tmpRoot, 'acme-seeded-write.mjs'), [
      "import fs from 'node:fs';",
      "import { readExistingCrawlerJobs, writeJobsCrawlerSlice } from './scripts/assemble-jobs-dataset.mjs';",
      "import { seedCrawlerSlicesFromDataJobs } from './scripts/lib/dedicated-crawler-common.mjs';",
      "readExistingCrawlerJobs('acme-carry');",
      "seedCrawlerSlicesFromDataJobs(process.cwd(), ['acme-carry'], 'acme-working-set.json');",
      "try {",
      "  writeJobsCrawlerSlice('acme-carry', JSON.parse(fs.readFileSync('acme-working-set.json', 'utf8')), { deferShrinkGuardIssue: true });",
      "  console.log('RESULT ' + JSON.stringify({ written: true }));",
      "} catch (err) {",
      "  console.log('RESULT ' + JSON.stringify({ written: false, code: err.code || null, prior: err.shrinkGuard?.priorCount ?? null }));",
      "}",
    ].join('\n'));
    const log = runNode(['acme-seeded-write.mjs'], { SKIP_OWNERSHIP_GUARD: '1' });
    const line = log.split('\n').find((row) => row.startsWith('RESULT '));
    expect(line, log).toBeTruthy();
    return { result: JSON.parse(String(line).slice('RESULT '.length)), log };
  }

  const routeSlugs = (job: Job) => {
    const slugs = new Set<string>();
    const add = (value: unknown) => { if (typeof value === 'string' && value) slugs.add(value); };
    add(job.slug);
    Object.values(job.slugByLocale || {}).forEach(add);
    const previous = job.previousSlugs;
    (Array.isArray(previous) ? previous : Object.values(previous || {}).flat()).forEach(add);
    Object.values(job.previousSlugsByLocale || {}).flat().forEach(add);
    return slugs;
  };

  it('carries firstSeenAt, the earlier postedDate and the published slug over from the previous run, not from the seeded copy', () => {
    const firstSeenAt = daysAgo(12);
    const postedDate = daysAgo(12).slice(0, 10);
    const committed = acmeJob(1, { firstSeenAt, postedDate });
    // The run's working set: the same vacancy re-parsed, without the history
    // fields, with today's listing date and a re-derived slug.
    const reparsed = acmeJob(1, {
      postedDate: daysAgo(0).slice(0, 10),
      slug: 'polymechaniker-in-cnc-fertigung-1-acme-zurich-neu',
      slugByLocale: {
        it: 'polymechaniker-in-cnc-fertigung-1-acme-zurich-neu',
        en: 'polymechaniker-in-cnc-fertigung-1-acme-zurich-neu-en',
        de: 'polymechaniker-in-cnc-fertigung-1-zurich-acme-ch-neu',
        fr: 'polymechaniker-in-cnc-fertigung-1-acme-zurich-neu-fr',
      },
    });
    delete reparsed.firstSeenAt;
    const { result } = seededWrite([committed], [reparsed]);
    expect(result.written).toBe(true);
    const [written] = readJson('data/jobs/by-crawler/acme-carry.json').jobs as Job[];
    expect(written.firstSeenAt).toBe(firstSeenAt);
    expect(String(written.postedDate).slice(0, 10)).toBe(postedDate);
    expect(routeSlugs(written).has('polymechaniker-in-cnc-fertigung-1-acme-zurich')).toBe(true);
  });

  it('does not hand a new posting the firstSeenAt of a sibling that shares the listing URL', () => {
    // Galenica writes `…/it/jobs/#job.id=<n>` for every role; the stable
    // identity drops the fragment, so before this guard every new posting got
    // the firstSeenAt of the last committed one (2026-10-05: 294/294 jobs on
    // the crawler's first-run timestamp) and no CompanyAlert ever fired.
    const old = daysAgo(170);
    const listing = (n: number) => `https://jobs.example.invalid/acme/jobs/#job.id=88${n}`;
    const committed = [1, 2].map((n) => acmeJob(n, { url: listing(n), firstSeenAt: old }));
    const working = [1, 2, 3].map((n) => {
      const reparsed = acmeJob(n, { url: listing(n) });
      delete reparsed.firstSeenAt;
      return reparsed;
    });
    const before = Date.now();
    const { result } = seededWrite(committed, working);
    expect(result.written).toBe(true);
    const written = readJson('data/jobs/by-crawler/acme-carry.json').jobs as Job[];
    const byId = new Map(written.map((job) => [job.id, job]));
    expect(byId.get('acme-carry-1')?.firstSeenAt).toBe(old);
    expect(byId.get('acme-carry-2')?.firstSeenAt).toBe(old);
    expect(Date.parse(String(byId.get('acme-carry-3')?.firstSeenAt))).toBeGreaterThanOrEqual(before - 60_000);
  });

  it('refuses a collapse against the previous run even though the seed already wrote the collapsed set', () => {
    const committed = Array.from({ length: 40 }, (_, i) => acmeJob(i + 1));
    const degraded = committed.slice(0, 5).map((job) => ({ ...job }));
    const { result } = seededWrite(committed, degraded);
    expect(result).toEqual({ written: false, code: 'SHRINK_GUARD_REFUSAL', prior: 40 });
  });
});

/**
 * PwC scrive un record per ogni città dello stesso annuncio, con lo stesso URL:
 * lo slice ne tiene uno e gli altri tornano non tradotti a ogni crawl. Il
 * collasso degli id doppi passava il loro `needsRetranslation` al record
 * tenuto, completo e identico al run precedente: 45 riaccensioni in cinque
 * ondate (21-23 dicembre 2026), sempre sugli stessi annunci.
 */
describe('scrittore degli slice — flag ereditato da un doppione collassato', () => {
  const KEY = 'acme-cities';
  const pairs = JSON.parse(fs.readFileSync(
    path.join(REPO_ROOT, 'tests', 'fixtures', 'crawler-retranslation-flag', 'real-pairs.json'),
    'utf8',
  )) as { case: string; before: Job }[];
  const complete = (overrides: Job = {}): Job => {
    const job = structuredClone(pairs.find((entry) => entry.case === 'source-unchanged')!.before);
    delete job.needsRetranslation;
    return { ...job, id: `${KEY}-1`, companyKey: KEY, url: 'https://jobs.example.invalid/cities/551', crawledAt: daysAgo(0), ...overrides };
  };
  // The same vacancy in a second city, as the parser emits it: source text in
  // every title slot, no translated description, crawled a moment earlier.
  const otherCity = (job: Job): Job => ({
    ...structuredClone(job),
    titleByLocale: { it: job.title, en: job.title, de: job.title, fr: job.title },
    descriptionByLocale: { [job.sourceLang]: job.description },
    crawledAt: new Date(Date.parse(job.crawledAt) - 1000).toISOString(),
    needsRetranslation: true,
  });

  function write(committed: Job[], working: Job[]) {
    writeJson(`data/jobs/by-crawler/${KEY}.json`, { crawlerKey: KEY, assembledAt: daysAgo(1), jobs: committed });
    writeJson('cities-fresh.json', working);
    fs.writeFileSync(path.join(tmpRoot, 'cities-write.mjs'), [
      "import fs from 'node:fs';",
      "import { readExistingCrawlerJobs, writeJobsCrawlerSlice } from './scripts/assemble-jobs-dataset.mjs';",
      `readExistingCrawlerJobs('${KEY}');`,
      `writeJobsCrawlerSlice('${KEY}', JSON.parse(fs.readFileSync('cities-fresh.json', 'utf8')));`,
    ].join('\n'));
    const log = runNode(['cities-write.mjs'], { SKIP_OWNERSHIP_GUARD: '1' });
    expect(log).toContain('1 duplicate(s) collapsed');
    const jobs = readJson(`data/jobs/by-crawler/${KEY}.json`).jobs as Job[];
    expect(jobs).toHaveLength(1);
    return jobs[0];
  }

  it('does not re-queue the kept record when it is unchanged and complete', () => {
    const kept = write([complete({ crawledAt: daysAgo(1) })], [otherCity(complete()), complete()]);
    expect(kept.titleByLocale).toEqual(complete().titleByLocale);
    expect(kept.needsRetranslation).toBeUndefined();
  });

  it('keeps the translated record when both cities were built in the same millisecond', () => {
    const published = complete();
    const twin = { ...otherCity(published), crawledAt: published.crawledAt, previousSlugsByLocale: { it: ['vecchio-uno', 'vecchio-due', 'vecchio-tre'] } };
    const kept = write([complete({ crawledAt: daysAgo(1) })], [twin, published]);
    expect(kept.titleByLocale).toEqual(published.titleByLocale);
    expect(kept.needsRetranslation).toBeUndefined();
  });

  it('keeps the flag when the source text of the kept record changed', () => {
    const changed = complete();
    changed.description = `${changed.description}\nNuovo paragrafo: l'annuncio descrive ora anche un turno di notte.`;
    changed.descriptionByLocale = { ...changed.descriptionByLocale, [changed.sourceLang]: changed.description };
    const kept = write([complete({ crawledAt: daysAgo(1) })], [otherCity(changed), changed]);
    expect(kept.needsRetranslation).toBe(true);
  });

  it('keeps the flag the previous run had already stored', () => {
    const kept = write([complete({ crawledAt: daysAgo(1), needsRetranslation: true })], [otherCity(complete()), complete()]);
    expect(kept.needsRetranslation).toBe(true);
  });
});
