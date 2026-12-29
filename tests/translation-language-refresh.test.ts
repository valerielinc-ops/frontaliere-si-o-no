import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { functionWordLanguage } from '../scripts/lib/function-word-language.mjs';
import {
  REFRESH_TEXT_REJECTIONS,
  recordRefreshAttempt,
  refreshAttemptState,
  refreshWorkerFailures,
  storedRefreshAttempts,
} from '../scripts/lib/language-refresh-attempts.mjs';
import { languageRefreshSlots, trackLanguageRefreshCohort, writtenSourceLang } from '../scripts/lib/translation-language-refresh.mjs';
import { isIncomplete } from '../scripts/lib/translation-incomplete.mjs';
import { createSemanticRolloutFromEnv } from '../scripts/lib/local-mt-semantic-rollout.mjs';
import { classifyMopupStructure, queueLanguageRefresh, runMopup } from '../scripts/local-mt-mopup.mjs';

// Invented texts in the shape of the pages seen live on 24-12-2026: an Italian
// body with a French or English second voice, which the confidence threshold of
// the completeness predicate never reaches.
const IT = 'Il nostro cliente è una società di servizi che opera nella regione. Per il potenziamento della squadra '
  + 'cerchiamo una persona che si occupi della consulenza alle famiglie e alle piccole imprese. Il lavoro si svolge '
  + 'presso la sede e sul territorio: questa è una posizione a tempo pieno con formazione interna. Sono richieste '
  + 'buone capacità di ascolto e la volontà di crescere come consulente nella nostra organizzazione.';
const FR = 'Notre client est une entreprise de services active dans la région. Pour renforcer son équipe, nous '
  + 'recherchons une personne qui sera chargée de conseiller les familles et les petites entreprises. Le travail '
  + 'se déroule au siège et sur le terrain : vous êtes à plein temps avec une formation interne. Nous attendons '
  + 'une bonne écoute et la volonté de grandir dans notre organisation avec des collègues expérimentés.';
const DE = 'Unser Kunde ist ein Dienstleistungsunternehmen und in der Region tätig. Für die Verstärkung des Teams '
  + 'suchen wir eine Person, die Familien und kleine Betriebe berät. Die Arbeit findet am Sitz und bei den Kunden '
  + 'statt: es ist eine Stelle im Vollpensum mit einer internen Ausbildung. Wir erwarten, dass Sie gut zuhören '
  + 'und sich mit uns und den Kolleginnen auf eine Entwicklung in der Organisation einlassen.';
const EN = 'Our client is a services company that is active in the region. To strengthen the team we are looking '
  + 'for a person who will advise families and small businesses. The work takes place at the office and with our '
  + 'clients: this is a full time role with internal training. You will be expected to listen well and to grow '
  + 'with us and your colleagues as part of the organisation, with support from the whole team.';
// A second Italian wording: what another slot holds when a translation came back
// in Italian is not byte for byte the crawled body.
const IT_AGAIN = 'La persona che cerchiamo sarà il riferimento della clientela nella zona. Tra i compiti ci sono '
  + 'le visite a domicilio, la preparazione delle offerte e la cura dei contratti che sono già in essere. Offriamo '
  + 'una formazione riconosciuta, orari flessibili e la possibilità di crescere nella nostra rete di agenzie, con '
  + 'il sostegno di colleghi esperti e di un responsabile presente sul territorio per tutta la durata del percorso.';
const wording = (page: string) => `${IT_AGAIN} Il codice della pagina di riferimento è ${page}.`;
// An Italian body with a French closing paragraph, as on the Vezia page.
const MOSTLY_IT = `${IT}\n\n${IT}\n\nNous offrons une place de travail dans une ambiance agréable.`;

const job = (overrides: Record<string, unknown> = {}) => ({
  id: 'sample-1',
  sourceLang: 'it',
  title: 'Consulente',
  titleByLocale: { it: 'Consulente', en: 'Consultant', de: 'Berater', fr: 'Conseiller' },
  description: IT,
  descriptionByLocale: { it: IT, en: EN, de: DE, fr: FR },
  ...overrides,
});

describe('functionWordLanguage', () => {
  it('reads each of the four languages', () => {
    expect([IT, EN, DE, FR, MOSTLY_IT].map(functionWordLanguage)).toEqual(['it', 'en', 'de', 'fr', 'it']);
  });

  it('keeps silent on a bilingual, a short or a wordless text', () => {
    expect(functionWordLanguage(`${IT}\n\n${DE}`)).toBe('');
    expect(functionWordLanguage(IT.slice(0, 150))).toBe('');
    expect(functionWordLanguage('Sales Manager, Key Account Specialist, Business Developer. '.repeat(8))).toBe('');
  });

  it('is not moved by foreign trade words', () => {
    const terms = ' Gradito il Fachausweis, il Sozialversicherungsrecht, il Key Account Management e il Customer Care.';
    expect(functionWordLanguage(IT + terms)).toBe('it');
    expect(functionWordLanguage(`${DE} Kenntnisse von Lugano, Bellinzona, Canton Ticino und «lavoro ridotto».`)).toBe('de');
  });
});

describe('languageRefreshSlots', () => {
  const italianEverywhere = job({
    sourceLang: 'fr',
    descriptionByLocale: { it: wording('it'), en: wording('en'), de: wording('de'), fr: wording('fr') },
  });

  it('finds Italian bodies on the other pages and reads the source from the text', () => {
    expect(writtenSourceLang(italianEverywhere)).toBe('it');
    expect(languageRefreshSlots(italianEverywhere)).toEqual(
      ['en', 'de', 'fr'].map((locale) => ({ locale, field: 'description', sourceLang: 'it' })),
    );
  });

  it('finds a mostly Italian French page', () => {
    const found = languageRefreshSlots(job({ descriptionByLocale: { it: IT, en: IT, de: DE, fr: MOSTLY_IT } }));
    expect(found.map((slot) => slot.locale)).toEqual(['en', 'fr']);
  });

  it('does not mark the job incomplete, so no page leaves the sitemap', () => {
    expect(isIncomplete(italianEverywhere)).toBe(false);
    expect(italianEverywhere).not.toHaveProperty('needsRetranslation');
  });

  it('leaves alone correct ads, bilingual sources and suppressed jobs', () => {
    expect(languageRefreshSlots(job())).toEqual([]);
    const bilingual = `${IT}\n\n${DE}`;
    expect(languageRefreshSlots(job({ description: bilingual, descriptionByLocale: { it: bilingual, en: EN, de: bilingual, fr: IT } }))).toEqual([]);
    expect(languageRefreshSlots({ ...italianEverywhere, localeMismatchSuppressed: true })).toEqual([]);
  });
});

describe('the free queue', () => {
  const stored = job({ descriptionByLocale: { it: IT, en: EN, de: DE, fr: IT_AGAIN } });
  const classify = (rawText: string, target = stored) => classifyMopupStructure({
    job: target, locale: 'fr', field: 'description', rawText, languageRefresh: true,
  });

  it('replaces a published body only with a candidate in the page language', () => {
    expect(classify(FR)).toMatchObject({ decision: 'write', languageDriven: true, reason: 'function-words' });
    expect(classify(`${IT} Encore.`)).toMatchObject({ decision: 'skip:candidate-incomplete', reason: 'wrong-language' });
    expect(classify(FR.slice(0, 210))).toMatchObject({ decision: 'skip:candidate-incomplete' });
    expect(classify(FR, job()).decision).toBe('skip:existing-good');
  });

  it('without the refresh flag keeps the published body, as before', () => {
    expect(classifyMopupStructure({ job: stored, locale: 'fr', field: 'description', rawText: FR }).decision)
      .toBe('skip:existing-good');
  });

  it('queues within its budget and never a slot twice', () => {
    const wrong = (n: number) => job({ id: `sample-${n}`, descriptionByLocale: { it: IT, en: IT_AGAIN, de: DE, fr: IT_AGAIN } });
    const candidates = [1, 2, 3].map((n) => {
      const row = wrong(n);
      return { file: 'sample.json', jobIdx: n, job: row, slots: languageRefreshSlots(row) };
    });
    const targets = new Map([['r0', { file: 'sample.json', jobIdx: 1, locale: 'en', field: 'description' }]]);
    const queued = queueLanguageRefresh({
      candidates, popularity: {}, maxSlots: 3, targets, negativeCache: { entries: {} }, now: Date.now(), nextId: 1,
    });
    expect(queued.requests).toHaveLength(3);
    expect(queued.deferred).toBe(2);
    expect(queued.requests.every((request: { from: string }) => request.from === 'it')).toBe(true);
    expect([...targets.values()].filter((t: any) => t.jobIdx === 1 && t.locale === 'en')).toHaveLength(1);
  });

  it('queues nothing when overwrites are off', () => {
    const row = job({ descriptionByLocale: { it: IT, en: IT_AGAIN, de: DE, fr: FR } });
    const queued = queueLanguageRefresh({
      candidates: [{ file: 'sample.json', jobIdx: 0, job: row, slots: languageRefreshSlots(row) }],
      popularity: {}, maxSlots: 0, targets: new Map(), negativeCache: { entries: {} }, now: Date.now(),
    });
    expect(queued).toMatchObject({ requests: [], deferred: 1 });
  });
});

describe('attempts of a refresh slot', () => {
  const HOUR = 60 * 60 * 1000;
  const request = (id: string, to = 'fr') => ({ id, from: 'it', to });
  // `m…` are the ordinary requests of the queue, `r…` the refresh ones at its end.
  const failures = (requests: Array<{ id: string; from: string; to: string }>, answered: string[], translated: string[], timedOut = false) =>
    refreshWorkerFailures({
      requests,
      answered: new Set(answered),
      translated: new Set(translated),
      timedOut,
      isRefresh: (id: string) => id.startsWith('r'),
    });

  it('counts an empty answer, waits longer each time and stops after three', () => {
    expect(failures([request('m1'), request('r1')], ['m1', 'r1'], ['m1'])).toEqual([{ id: 'r1', reason: 'empty' }]);
    const cache = { entries: {} };
    const start = Date.now();
    recordRefreshAttempt(cache, 'k', 'empty', start);
    expect(refreshAttemptState(cache, 'k', start + 11 * HOUR)).toBe('waiting');
    expect(refreshAttemptState(cache, 'k', start + 13 * HOUR)).toBe('ready');
    recordRefreshAttempt(cache, 'k', 'empty', start);
    expect(refreshAttemptState(cache, 'k', start + 47 * HOUR)).toBe('waiting');
    expect(refreshAttemptState(cache, 'k', start + 49 * HOUR)).toBe('ready');
    recordRefreshAttempt(cache, 'k', 'empty', start);
    expect(refreshAttemptState(cache, 'k', start + 10_000 * HOUR)).toBe('exhausted');
    // the counts survive the rewrite of the cache file
    expect(storedRefreshAttempts(JSON.parse(JSON.stringify(cache)))).toEqual({ attempts: cache.attempts });
    expect(storedRefreshAttempts({ entries: {} })).toEqual({});
  });

  it('on a timeout charges only the request the worker was on', () => {
    const requests = [request('m1'), request('r1'), request('r2')];
    expect(failures(requests, ['m1'], ['m1'], true)).toEqual([{ id: 'r1', reason: 'timeout' }]);
    // the kill caught an ordinary request: no refresh slot was reached
    expect(failures([request('m1'), request('m2'), request('r1')], ['m1'], ['m1'], true)).toEqual([]);
  });

  it('charges nothing for a failure of the service', () => {
    const requests = [request('m1'), request('r1'), request('r2', 'de')];
    expect(failures(requests, ['m1', 'r1', 'r2'], [])).toEqual([]);
    // no translation at all in that direction
    expect(failures(requests, ['m1', 'r1', 'r2'], ['m1'])).toEqual([{ id: 'r1', reason: 'empty' }]);
    expect(REFRESH_TEXT_REJECTIONS.has('skip:semantic-unavailable')).toBe(false);
    expect(REFRESH_TEXT_REJECTIONS.has('skip:semantic-rollback')).toBe(false);
  });

  it('keeps the slot as it is once given up, until its source text changes', () => {
    const now = Date.now();
    const cache: { entries: object; attempts?: object } = { entries: {} };
    const ask = (row: ReturnType<typeof job>) => {
      const targets = new Map<string, any>();
      const queued = queueLanguageRefresh({
        candidates: [{ file: 'sample.json', jobIdx: 0, job: row, slots: languageRefreshSlots(row) }],
        popularity: {}, maxSlots: 10, targets, negativeCache: cache, now,
      });
      return { queued, keys: [...targets.values()].map((target) => target.negativeCacheKey) };
    };
    const stale = job({ descriptionByLocale: { it: IT, en: IT_AGAIN, de: DE, fr: FR } });
    const { keys } = ask(stale);
    expect(keys).toHaveLength(1);
    for (let i = 0; i < 3; i += 1) recordRefreshAttempt(cache, keys[0], 'empty', now);
    expect(ask(stale).queued).toMatchObject({ requests: [], exhausted: 1, waiting: 0 });
    const edited = `${IT} La sede di lavoro è cambiata.`;
    const changed = job({ description: edited, descriptionByLocale: { it: edited, en: IT_AGAIN, de: DE, fr: FR } });
    expect(ask(changed).queued.requests).toHaveLength(1);
  });
});

describe('counts of ads that are gone', () => {
  it('leave the cache, while the counts of live slots stay', () => {
    const now = Date.now();
    const row = job({ descriptionByLocale: { it: IT, en: IT_AGAIN, de: DE, fr: FR } });
    const cache: { entries: object; attempts?: Record<string, unknown> } = { entries: {} };
    const candidates = [{ file: 'sample.json', jobIdx: 0, job: row, slots: languageRefreshSlots(row) }];
    const targets = new Map<string, any>();
    queueLanguageRefresh({ candidates, popularity: {}, maxSlots: 10, targets, negativeCache: cache, now });
    const live = [...targets.values()][0].negativeCacheKey;
    recordRefreshAttempt(cache, live, 'empty', now);
    recordRefreshAttempt(cache, 'ad-no-longer-there', 'empty', now);
    // overwrites off: nothing is queued, the counts are still pruned
    const prune = (allSlicesSeen: boolean) => queueLanguageRefresh({
      candidates, popularity: {}, maxSlots: 0, targets: new Map(), negativeCache: cache, now, allSlicesSeen,
    });
    // a slice that could not be read may still hold the ad of a count
    expect(prune(false).pruned).toBe(0);
    expect(Object.keys(cache.attempts!)).toHaveLength(2);
    expect(prune(true).pruned).toBe(1);
    expect(Object.keys(cache.attempts!)).toEqual([live]);
  });
});

describe('persisted refresh cohort', () => {
  it('counts the original slots across runs and distinguishes missing fields and scan gaps', () => {
    const original = job({ descriptionByLocale: { en: IT, fr: IT } });
    const removed = job({ id: 'removed', descriptionByLocale: { en: IT } });
    const baseline = trackLanguageRefreshCohort(null);
    baseline.start(
      [original, removed].map((job) => ({ job, slots: languageRefreshSlots(job) })),
      new Date().toISOString(), 'baseline',
    );
    baseline.mark({ job: original, field: 'description', locale: 'en' }, 'attempted');
    baseline.mark({ job: original, field: 'description', locale: 'en' }, 'accepted');
    expect(baseline.report(true).locales.en).toMatchObject({ candidates: 2, wrong: 2 });
    const followup = trackLanguageRefreshCohort(JSON.parse(JSON.stringify(baseline.state)));
    const newcomer = job({ id: 'new', descriptionByLocale: { en: IT } });
    followup.start([{ job: newcomer, slots: languageRefreshSlots(newcomer) }], new Date().toISOString(), 'later');
    followup.observe(newcomer);
    followup.observe(job({ descriptionByLocale: { en: EN, fr: IT } }));
    expect(followup.report(true)).toMatchObject({
      runId: 'baseline',
      locales: {
        en: { candidates: 2, attempted: 1, accepted: 1, wrong: 0, correct: 1, missing: 1 },
        fr: { candidates: 1, attempted: 0, accepted: 0, wrong: 1, correct: 0, missing: 0 },
      },
    });
    expect(followup.report(false).locales.en).toMatchObject({ missing: 0, unknown: 1 });
  });
});

it('keeps the same baseline in the mop-up cache across complete scans', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'language-refresh-cohort-'));
  try {
    const cachePath = join(dir, 'negative-cache.bin');
    const slicePath = join(dir, 'cohort.json');
    const run = () => runMopup({
      dryRun: false,
      maxJobs: 1,
      rollout: createSemanticRolloutFromEnv({}, { overwritesEnabled: false }),
      sliceDir: dir,
      cachePath,
    });
    writeFileSync(slicePath, JSON.stringify({ jobs: [
      job({ descriptionByLocale: { it: IT, en: EN, de: DE, fr: MOSTLY_IT } }),
    ] }));
    await run();
    const baseline = JSON.parse(readFileSync(cachePath, 'utf8')).refreshCohort;
    expect(Object.values(baseline.baselines[Object.keys(baseline.baselines)[0]].slots)).toEqual([{ jobId: 'sample-1', field: 'description', locale: 'fr' }]);
    writeFileSync(slicePath, JSON.stringify({ jobs: [
      job(),
      job({ id: 'new', descriptionByLocale: { it: IT, en: EN, de: DE, fr: MOSTLY_IT } }),
    ] }));
    await run();
    expect(JSON.parse(readFileSync(cachePath, 'utf8')).refreshCohort).toEqual(baseline);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('keeps competing baselines distinct and merges slot progress with the production JSON merge', () => {
  const dir = mkdtempSync(join(tmpdir(), 'refresh-cohort-merge-'));
  try {
    const [basePath, remotePath, localPath, mergedPath] = ['base', 'remote', 'local', 'merged'].map(
      name => join(dir, `${name}.json`),
    );
    const shell = readFileSync(join(import.meta.dirname, '../scripts/lib/git-commit-data.sh'), 'utf8');
    const merge = shell.match(/^merge_json_3way\(\) \{[\s\S]*?^NODE\n\}/m)?.[0];
    if (!merge) throw new Error('Cannot locate the production JSON merge function');
    function mergeSnapshots(base: unknown, remote: unknown, local: unknown) {
      writeFileSync(basePath, JSON.stringify({ refreshCohort: base }));
      writeFileSync(remotePath, JSON.stringify({ refreshCohort: remote }));
      writeFileSync(localPath, JSON.stringify({ refreshCohort: local }));
      execFileSync('bash', ['-c', `${merge}\nmerge_json_3way "$@"`, 'cohort-merge',
        basePath, remotePath, localPath, mergedPath, '', 'data/local-mt-negative-cache.json',
      ]);
      return JSON.parse(readFileSync(mergedPath, 'utf8')).refreshCohort;
    }
    const now = Date.now();
    const firstJob = job({ descriptionByLocale: { en: IT, fr: IT } });
    const laterJob = job({ id: 'later', descriptionByLocale: { de: IT } });
    const first = trackLanguageRefreshCohort(null);
    first.start([{ job: firstJob, slots: languageRefreshSlots(firstJob) }], new Date(now).toISOString(), 'first');
    const later = trackLanguageRefreshCohort(null);
    later.start([{ job: laterJob, slots: languageRefreshSlots(laterJob) }], new Date(now + 1).toISOString(), 'later');
    const initial = mergeSnapshots(undefined, first.state, later.state);
    expect(Object.keys(initial.baselines)).toHaveLength(2);
    const remote = trackLanguageRefreshCohort(structuredClone(initial));
    const local = trackLanguageRefreshCohort(structuredClone(initial));
    remote.mark({ job: firstJob, field: 'description', locale: 'en' }, 'attempted');
    local.mark({ job: firstJob, field: 'description', locale: 'en' }, 'attempted');
    local.mark({ job: firstJob, field: 'description', locale: 'en' }, 'accepted');
    remote.mark({ job: firstJob, field: 'description', locale: 'fr' }, 'attempted');
    const final = trackLanguageRefreshCohort(mergeSnapshots(initial, remote.state, local.state));
    expect(final.report(true)).toMatchObject({
      runId: 'first',
      locales: {
        en: { candidates: 1, attempted: 1, accepted: 1 },
        fr: { candidates: 1, attempted: 1, accepted: 0 },
        de: { candidates: 0 },
      },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
