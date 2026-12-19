import { isSpontaneousApplicationTitle } from '../scripts/lib/spontaneous-application.mjs';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain .mjs module
import * as classifier from '../scripts/lib/job-classifier.mjs';
// @ts-expect-error plain .mjs module
import { isDisagreement, pickDisagreements, renderSamples } from '../scripts/crawler-classifier-samples.mjs';
// @ts-expect-error plain .mjs module
import { validateJobUrl, validateJobUrls } from '../scripts/lib/validate-job-url.mjs';
// @ts-expect-error plain .mjs module
import { createSightingBuffer, pendingSpontaneousSightings, recordSpontaneousChannel } from '../scripts/lib/spontaneous-channels.mjs';
import { resetDecisionModelState } from '../functions/src/lib/decisionModel.js';

const { loadFirestoreAdmin, writeShadowRecord } = vi.hoisted(() => ({
  loadFirestoreAdmin: vi.fn(),
  writeShadowRecord: vi.fn(),
}));
vi.mock('../scripts/lib/firestore-admin.mjs', () => {
  loadFirestoreAdmin();
  return { getFirestoreDb: async () => ({ collection: () => ({ add: writeShadowRecord }) }) };
});

const {
  classifierSettings, classifyClosedPage, classifyJobs, closedHint, openQuestions, pageText, resetClassifierState, setClassifierCache,
} = classifier;

const KEY = 'sk-invented-key-0000';
const ENV = (extra: Record<string, string> = {}) => ({
  DECISION_USE_CRAWLER: 'on',
  DECISION_CRAWLER_TASKS: 'spontaneous,closed,language,category,crossborder',
  DECISION_API_ENABLED: '1',
  DECISION_API_KEY: KEY,
  ...extra,
});

type Plan = Record<string, string | number | boolean>;
/** An OpenAI Decisions double: answers each question asked from `plan` (choice value, or predicate probability). */
function modelDouble(plan: Plan, confidence = 0.97) {
  const asked: string[][] = [];
  const fetchImpl = vi.fn(async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    asked.push(body.questions.map((question: { name: string }) => question.name));
    return {
      ok: true,
      status: 200,
      json: async () => ({
        answers: body.questions.map((question: { name: string; type: string }) => (question.type === 'predicate'
          ? { name: question.name, probability: plan[question.name] ? 0.98 : 0.02 }
          : { name: question.name, choice: plan[question.name], confidence })),
      }),
    };
  });
  return { fetchImpl, asked };
}

const job = (extra: Record<string, unknown> = {}) => ({
  id: 'x-1',
  companyKey: 'invented-co',
  title: 'Addetto alle vendite',
  location: 'Lugano',
  url: 'https://careers.invented.example/jobs/1',
  sourceLang: 'it',
  category: 'Altro',
  description: 'Cerchiamo una persona per il negozio di Lugano: accoglienza dei clienti, gestione degli scaffali e della cassa, orario a turni. Offriamo un contratto a tempo indeterminato e formazione continua sul posto di lavoro.',
  ...extra,
});

const run = (jobs: unknown[], env: Record<string, string>, extra: Record<string, unknown> = {}) => classifyJobs(jobs, { env, ...extra });

beforeEach(() => {
  resetClassifierState();
  resetDecisionModelState();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('settings', () => {
  it('is off by default and with no task, and needs the global switch', () => {
    expect(classifierSettings({}).active).toBe(false);
    expect(classifierSettings(ENV({ DECISION_CRAWLER_TASKS: '' })).active).toBe(false);
    expect(classifierSettings(ENV({ DECISION_API_ENABLED: '' })).active).toBe(false);
    expect(classifierSettings(ENV({ DECISION_USE_CRAWLER: 'off' })).active).toBe(false);
    expect(classifierSettings(ENV({ DECISION_USE_CRAWLER: 'maybe' })).mode).toBe('off');
  });

  it('reads the list of tasks, ignoring unknown names, and the cap', () => {
    const settings = classifierSettings(ENV({ DECISION_CRAWLER_TASKS: ' Closed ; language, nonsense', DECISION_CRAWLER_MAX_CALLS: '12' }));
    expect([...settings.tasks].sort()).toEqual(['closed', 'language']);
    expect(settings.maxCalls).toBe(12);
    expect(classifierSettings(ENV()).maxCalls).toBe(200);
    expect(classifierSettings(ENV({ DECISION_CRAWLER_MAX_CALLS: '-3' })).maxCalls).toBe(200);
  });
});

describe('per-task modes', () => {
  it('batches live category and level with shadow crossborder, and promotes only the shadow cache entry', async () => {
    const env = ENV({ DECISION_USE_CRAWLER: 'shadow', DECISION_CRAWLER_TASKS: 'category:on,crossborder' });
    const posting = () => job({ description: 'Cerchiamo un addetto alle vendite. Domicilio in Svizzera richiesto.' });
    const first = posting();
    const model = modelDouble({ category: 'sales', level: 'mid', crossborder: false });
    const shadowSink = vi.fn();
    await run([first], env, { fetchImpl: model.fetchImpl, shadowSink });
    expect(model.asked).toEqual([['category', 'level', 'crossborder']]);
    expect(first).toMatchObject({ category: 'sales', experienceLevel: 'mid' });
    expect(first).not.toHaveProperty('classifierHints');
    expect(shadowSink.mock.calls[0][0]).toMatchObject([
      { question: 'category', mode: 'on' },
      { question: 'level', mode: 'on' },
      { question: 'crossborder', mode: 'shadow' },
    ]);

    const promoted = posting();
    await run([promoted], { ...env, DECISION_CRAWLER_TASKS: 'category:on,crossborder:on' }, { fetchImpl: model.fetchImpl, shadowSink });
    expect(model.asked[1]).toEqual(['crossborder']);
    expect(promoted).toHaveProperty('classifierHints.crossBorder', 'unfit');
  });

  it('honours an explicit shadow closing task and the global off switch', async () => {
    const page = { html: '<p>Diese Stelle ist nicht mehr verfügbar.</p>' };
    const model = modelDouble({ closed: true });
    const shadowSink = vi.fn();
    const env = ENV({ DECISION_CRAWLER_TASKS: 'closed:shadow' });
    expect((await classifyClosedPage(page, { env, fetchImpl: model.fetchImpl, shadowSink })).reason).toBe('shadow');
    expect(shadowSink).toHaveBeenCalledOnce();
    const off = { ...env, DECISION_USE_CRAWLER: 'off', DECISION_CRAWLER_TASKS: 'closed:on,category:on' };
    expect((await classifyClosedPage(page, { env: off, fetchImpl: model.fetchImpl })).reason).toBe('off');
    expect((await run([job()], off, { fetchImpl: model.fetchImpl })).asked).toBe(0);
    expect(model.fetchImpl).toHaveBeenCalledOnce();
  });
});

describe('where the rules do not decide', () => {
  const tasks = new Set(['spontaneous', 'language', 'category', 'crossborder']);
  const names = (target: unknown, mode = 'shadow') => openQuestions(target, { tasks, mode }).map((entry: { question: { name: string } }) => entry.question.name);

  it('asks category and level only for a generic category or a missing level', () => {
    expect(names(job())).toEqual(['category', 'level']);
    expect(names(job({ category: 'Ingegneria', experienceLevel: 'senior' }))).toEqual([]);
    expect(names(job({ category: 'other', experienceLevel: 'mid' }))).toEqual(['category']);
  });

  it('leaves a title the spontaneous rule already catches to the rule, and asks the weak cue', () => {
    expect(names(job({ title: 'Candidatura spontanea', category: 'x', experienceLevel: 'mid' }))).toEqual([]);
    expect(names(job({ title: 'Talent pool', category: 'x', experienceLevel: 'mid' }))).toEqual([]);
    expect(names(job({ title: 'Open application', category: 'x', experienceLevel: 'mid' }))).toEqual(['spontaneous']);
  });

  it('asks the language when the detector doubts the parser, and in on only where the field is empty', () => {
    const german = job({ sourceLang: 'it', category: 'x', experienceLevel: 'mid', description: 'Wir suchen eine Fachperson für unsere Filiale in Lugano mit Erfahrung im Verkauf und Freude am Umgang mit Kunden. Wir bieten einen unbefristeten Vertrag.' });
    expect(names(german)).toEqual(['language']);
    expect(names(german, 'on')).toEqual([]);
    expect(names({ ...german, sourceLang: '' }, 'on')).toEqual(['language']);
  });

  it('asks the cross-border question only on a residence or permit cue', () => {
    expect(names(job({ category: 'x', experienceLevel: 'mid' }))).toEqual([]);
    const cue = job({ category: 'x', experienceLevel: 'mid', description: `${job().description} Domicilio in Svizzera richiesto.` });
    expect(names(cue)).toEqual(['crossborder']);
  });
});

describe('off: nothing happens', () => {
  it.each([
    ['no switch', {}],
    ['switch off', ENV({ DECISION_USE_CRAWLER: 'off' })],
    ['no task', ENV({ DECISION_CRAWLER_TASKS: '' })],
    ['no global switch', ENV({ DECISION_API_ENABLED: '' })],
  ])('%s: no call, jobs identical byte for byte', async (_label, env) => {
    const jobs = [job(), job({ url: 'https://careers.invented.example/jobs/2', experienceLevel: '' })];
    const before = JSON.stringify(jobs);
    const net = modelDouble({ category: 'sales', level: 'junior' });
    const report = await run(jobs, env as Record<string, string>, { fetchImpl: net.fetchImpl });
    expect(net.fetchImpl).not.toHaveBeenCalled();
    expect(JSON.stringify(jobs)).toBe(before);
    expect(report.asked).toBe(0);
  });

  it('classifyClosedPage asks nothing and the URL check is unchanged', async () => {
    const net = modelDouble({ closed: true });
    expect(await classifyClosedPage({ url: 'https://x.example/', html: '<p>closed</p>' }, { env: {}, fetchImpl: net.fetchImpl })).toEqual({ closed: null, confidence: null, reason: 'off' });
    expect(net.fetchImpl).not.toHaveBeenCalled();
  });
});

describe('shadow: records, changes nothing', () => {
  it('skips the default shadow sink under Vitest or NODE_ENV=test and warns once', async () => {
    const net = modelDouble({ category: 'sales', level: 'junior' });
    const env = ENV({ DECISION_USE_CRAWLER: 'shadow' });
    try {
      vi.stubEnv('VITEST', 'true');
      vi.stubEnv('NODE_ENV', 'production');
      expect((await run([job()], env, { fetchImpl: net.fetchImpl })).asked).toBe(1);

      resetClassifierState();
      vi.stubEnv('VITEST', undefined);
      vi.stubEnv('NODE_ENV', 'test');
      expect((await run([job()], env, { fetchImpl: net.fetchImpl })).asked).toBe(1);

      expect(loadFirestoreAdmin).not.toHaveBeenCalled();
      expect(writeShadowRecord).not.toHaveBeenCalled();
      expect(console.warn).toHaveBeenCalledExactlyOnceWith('job-classifier: shadow records not written in tests');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('asks once per posting with every open question, records rules against model, leaves the jobs identical', async () => {
    const jobs = [job()];
    const before = JSON.stringify(jobs);
    const net = modelDouble({ category: 'sales', level: 'junior' });
    const sink = vi.fn(async () => {});
    const report = await run(jobs, ENV({ DECISION_USE_CRAWLER: 'shadow' }), { fetchImpl: net.fetchImpl, shadowSink: sink });
    expect(net.asked).toEqual([['category', 'level']]);
    expect(report.asked).toBe(1);
    expect(JSON.stringify(jobs)).toBe(before);
    const records = (sink.mock.calls[0] as unknown as [Array<Record<string, unknown>>])[0];
    expect(records.map((record) => [record.question, record.rules_outcome, record.model_outcome])).toEqual([
      ['category', 'other', 'sales'],
      ['level', null, 'junior'],
    ]);
    expect(records[0]).toMatchObject({ use: 'crawler', job_ref: 'https://careers.invented.example/jobs/1', crawler: 'invented-co' });
    expect(JSON.stringify(records)).not.toContain('negozio di Lugano');
  });
});

describe('on: fills only what is empty or generic', () => {
  it('fills a generic category and a missing level', async () => {
    const jobs = [job()];
    const net = modelDouble({ category: 'sales', level: 'junior' });
    const report = await run(jobs, ENV(), { fetchImpl: net.fetchImpl });
    expect(jobs[0]).toMatchObject({ category: 'sales', experienceLevel: 'junior' });
    expect(report.applied).toEqual({ category: 2 });
  });

  it('never overwrites a value of the employer, and does not even ask', async () => {
    const jobs = [job({ category: 'Sanità / Ospedali', experienceLevel: 'senior', sourceLang: 'it' })];
    const before = JSON.stringify(jobs);
    const net = modelDouble({ category: 'tech', level: 'intern', language: 'de' });
    await run(jobs, ENV(), { fetchImpl: net.fetchImpl });
    expect(net.fetchImpl).not.toHaveBeenCalled();
    expect(JSON.stringify(jobs)).toBe(before);
  });

  it('does not write a model answer that is «other» or below the threshold', async () => {
    const jobs = [job({ experienceLevel: 'mid' })];
    await run(jobs, ENV(), { fetchImpl: modelDouble({ category: 'other' }).fetchImpl });
    expect(jobs[0].category).toBe('Altro');
    const unsure = [job({ experienceLevel: 'mid' })];
    await run(unsure, ENV(), { fetchImpl: modelDouble({ category: 'sales' }, 0.4).fetchImpl });
    expect(unsure[0].category).toBe('Altro');
  });

  it('fills an empty language but not the language the parser wrote', async () => {
    const description = 'Wir suchen eine Fachperson für unsere Filiale in Lugano mit Erfahrung im Verkauf und Freude am Umgang mit Kunden. Wir bieten einen unbefristeten Vertrag.';
    const empty = [job({ sourceLang: '', category: 'x', experienceLevel: 'mid', description })];
    await run(empty, ENV(), { fetchImpl: modelDouble({ language: 'de' }).fetchImpl });
    expect(empty[0].sourceLang).toBe('de');
  });

  it('proposes a spontaneous posting to the channels sidecar as a sighting and keeps the posting', async () => {
    const buffer = createSightingBuffer();
    const recordChannel = (entry: unknown) => recordSpontaneousChannel(entry, { buffer });
    const jobs = [job({ company: 'Invented Co', title: 'Open application', category: 'x', experienceLevel: 'mid' })];
    await run(jobs, ENV(), { fetchImpl: modelDouble({ spontaneous: true }).fetchImpl, recordChannel });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].classifierHints).toEqual({ spontaneous: true });
    expect(pendingSpontaneousSightings({ sourceCrawler: 'invented-co', buffer })).toMatchObject([
      { url: 'https://careers.invented.example/jobs/1', title: 'Open application', sourceCrawler: 'invented-co', seenInFeed: true },
    ]);
    // shadow proposes nothing
    const quiet = createSightingBuffer();
    await run([job({ title: 'Open application', category: 'x', experienceLevel: 'mid' })], ENV({ DECISION_USE_CRAWLER: 'shadow' }), {
      fetchImpl: modelDouble({ spontaneous: true }).fetchImpl, shadowSink: async () => {}, recordChannel: (entry: unknown) => recordSpontaneousChannel(entry, { buffer: quiet }),
    });
    expect(pendingSpontaneousSightings({ buffer: quiet })).toEqual([]);
  });

  it('keeps every posting: advisory hints only, nothing is removed', async () => {
    const jobs = [
      job({ title: 'Open application', category: 'x', experienceLevel: 'mid' }),
      job({ url: 'https://careers.invented.example/jobs/9', category: 'x', experienceLevel: 'mid', description: `${job().description} Domicilio in Svizzera richiesto.` }),
    ];
    const out = await run(jobs, ENV(), { fetchImpl: modelDouble({ spontaneous: true, crossborder: false }).fetchImpl });
    expect(jobs).toHaveLength(2);
    expect(jobs[0].classifierHints).toEqual({ spontaneous: true });
    expect(jobs[1].classifierHints).toEqual({ crossBorder: 'unfit' });
    expect(out.applied).toEqual({ spontaneous: 1, crossborder: 1 });
  });
});

describe('cost bounds', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => job({ url: `https://careers.invented.example/jobs/${i}`, description: `${job().description} Posizione numero ${i}.` }));

  it('stops at the cap of calls', async () => {
    const net = modelDouble({ category: 'sales', level: 'mid' });
    const report = await run(many(6), ENV({ DECISION_CRAWLER_MAX_CALLS: '2' }), { fetchImpl: net.fetchImpl });
    expect(net.fetchImpl).toHaveBeenCalledTimes(2);
    expect(report).toMatchObject({ asked: 2, skipped: 4 });
  });

  it('never asks an unchanged text twice, across rounds, in shadow and in on', async () => {
    const cache = new Map();
    const shared = { get: (key: string) => cache.get(key) ?? null, set: (key: string, value: unknown) => { cache.set(key, value); } };
    const net = modelDouble({ category: 'sales', level: 'junior' });
    const first = many(3);
    await run(first, ENV(), { fetchImpl: net.fetchImpl, cache: shared });
    expect(net.fetchImpl).toHaveBeenCalledTimes(3);
    const second = many(3);
    const report = await run(second, ENV(), { fetchImpl: net.fetchImpl, cache: shared });
    expect(net.fetchImpl).toHaveBeenCalledTimes(3);
    expect(report).toMatchObject({ asked: 0, cached: 6 });
    // the cached answers are applied to the fresh copy
    expect(second.map((entry) => entry.category)).toEqual(['sales', 'sales', 'sales']);
    // a changed text is a new fingerprint
    await run([job({ description: `${job().description} Aggiornato.` })], ENV(), { fetchImpl: net.fetchImpl, cache: shared });
    expect(net.fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('a shadow marker does not answer once the mode is on, and an outage is not cached', async () => {
    const cache = new Map();
    const shared = { get: (key: string) => cache.get(key) ?? null, set: (key: string, value: unknown) => { cache.set(key, value); } };
    const net = modelDouble({ category: 'sales', level: 'junior' });
    await run([job()], ENV({ DECISION_USE_CRAWLER: 'shadow' }), { fetchImpl: net.fetchImpl, cache: shared, shadowSink: async () => {} });
    await run([job()], ENV({ DECISION_USE_CRAWLER: 'shadow' }), { fetchImpl: net.fetchImpl, cache: shared, shadowSink: async () => {} });
    expect(net.fetchImpl).toHaveBeenCalledTimes(1);
    const target = job();
    await run([target], ENV(), { fetchImpl: net.fetchImpl, cache: shared });
    expect(net.fetchImpl).toHaveBeenCalledTimes(2);
    expect(target.category).toBe('sales');

    const down = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }));
    const fresh = new Map();
    await run([job({ title: 'Altro ruolo' })], ENV(), { fetchImpl: down, cache: { get: (key: string) => fresh.get(key) ?? null, set: (key: string, value: unknown) => { fresh.set(key, value); } } });
    expect(fresh.size).toBe(0);
  });

  it('uses the cache of the caller when one is registered', async () => {
    const cache = new Map();
    setClassifierCache({ get: (key: string) => cache.get(key) ?? null, set: (key: string, value: unknown) => { cache.set(key, value); } });
    const net = modelDouble({ category: 'sales', level: 'junior' });
    await run([job()], ENV(), { fetchImpl: net.fetchImpl });
    expect(cache.size).toBe(2);
  });
});

describe('closed', () => {
  const page = '<html><body><h1>Cassiere</h1><p>Questa offerta è chiusa dal 1 marzo.</p></body></html>';

  it('shadow records and answers null; on answers true above the threshold; a page without a cue is not asked', async () => {
    const sink = vi.fn(async () => {});
    const net = modelDouble({ closed: true });
    expect(await classifyClosedPage({ url: 'https://x.example/a', html: page }, { env: ENV({ DECISION_USE_CRAWLER: 'shadow' }), fetchImpl: net.fetchImpl, shadowSink: sink }))
      .toEqual({ closed: null, confidence: null, reason: 'shadow' });
    expect(sink).toHaveBeenCalledTimes(1);
    expect((await classifyClosedPage({ url: 'https://x.example/b', html: `${page} ` }, { env: ENV(), fetchImpl: net.fetchImpl })).closed).toBe(true);
    const calls = net.fetchImpl.mock.calls.length;
    expect((await classifyClosedPage({ url: 'https://x.example/c', html: '<p>Cerchiamo un cassiere.</p>' }, { env: ENV(), fetchImpl: net.fetchImpl })).reason).toBe('no_cue');
    expect(net.fetchImpl.mock.calls.length).toBe(calls);
  });

  it('ignores closure cues inside non-rendered blocks and preserves the visible posting', async () => {
    const net = modelDouble({ closed: true });
    const html = `<h1>Cassiere</h1>
      <template><template>Posizione chiusa</template>Posizione chiusa</template>
      <script>const status = "Posizione chiusa";</script>
      <style>p::after { content: "Posizione chiusa"; }</style>
      <noscript>Posizione chiusa</noscript>
      <div hidden="false"><div>Posizione chiusa</div>Posizione chiusa</div>
      <aside aria-hidden="TRUE"><span>Posizione chiusa</span></aside>
      <div style="color:red; DISPLAY : none !important; display:block"><p>Posizione chiusa</p></div>
      <div style="visibility: hidden">Posizione chiusa
        <span style="visibility: visible">Candidati &amp; presentati.</span>
      </div>
      <p aria-hidden="false" style="display:none; display:block">Invia il CV.</p>`;

    expect(pageText(html)).toBe('Cassiere Candidati & presentati. Invia il CV.');
    expect(await classifyClosedPage({ html }, { env: ENV(), fetchImpl: net.fetchImpl }))
      .toEqual({ closed: null, confidence: null, reason: 'no_cue' });
    expect(net.fetchImpl).not.toHaveBeenCalled();

    expect(await classifyClosedPage({ html: '<p>Posizione <b>chiusa</b>.</p>' }, { env: ENV(), fetchImpl: net.fetchImpl }))
      .toMatchObject({ closed: true, reason: 'model' });
    expect(net.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('keeps the active Phenom page state through its startup visibility guard', () => {
    const shell = '<body class="job-page" data-ph-id="inventato" style="visibility:hidden">';
    expect(pageText(shell +
      '<main ph-page-state="exists">Candidati ora.</main>' +
      '<section class="hide" ph-page-state="expired">Posizione chiusa.</section>'))
      .toBe('Candidati ora.');
    expect(pageText(shell +
      '<main class="hide" ph-page-state="exists">Candidati ora.</main>' +
      '<section ph-page-state="expired">Posizione chiusa.</section>'))
      .toBe('Posizione chiusa.');
  });

  it('validateJobUrl: without closedHint nothing is read or asked; with it the posting stays valid and the suspicion travels apart', async () => {
    const net = modelDouble({ closed: true });
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body?: string }) => {
      if (String(url).includes('api.openai.com')) return net.fetchImpl(url, init as { body: string });
      return new Response(page, { status: 200, headers: { 'content-type': 'text/html' } });
    }));
    try {
      // the switch is on, but the caller passes no hint: the e-mail jobs are in this case
      for (const [name, value] of Object.entries(ENV())) vi.stubEnv(name, value);
      expect(await validateJobUrl('https://careers.invented.example/jobs/1', { id: 'a' })).toEqual({
        id: 'a', valid: true, status: 200, reason: 'ok',
      });
      expect(net.fetchImpl).not.toHaveBeenCalled();
      const hint = closedHint({ env: ENV() });
      const suspected = await validateJobUrl('https://careers.invented.example/jobs/1', { id: 'a', closedHint: hint });
      expect(suspected).toEqual({
        id: 'a', valid: true, status: 200, reason: 'ok', modelHint: 'closed', modelConfidence: 0.98,
      });
      // what cleanup-jobs and the publish-time check both do with the results of validateJobUrls: they act on `valid: false` only
      const [checked] = await validateJobUrls([{ id: 'a', url: 'https://careers.invented.example/jobs/1' }], { closedHint: hint });
      expect(checked.valid === false).toBe(false);
      expect(checked.definitive).toBeUndefined();
      // shadow: the hint answers nothing, the result is the plain «ok»
      resetClassifierState();
      setClassifierCache(null);
      const shadowHint = closedHint({ env: ENV({ DECISION_USE_CRAWLER: 'shadow' }), shadowSink: vi.fn(async () => {}) });
      expect(await validateJobUrl('https://careers.invented.example/jobs/2', { id: 'b', closedHint: shadowHint })).toEqual({
        id: 'b', valid: true, status: 200, reason: 'ok',
      });
    } finally {
      vi.unstubAllEnvs();
      vi.stubGlobal('fetch', original);
    }
  });

  // The code, not the comments: block and line comments are removed first (a `//` inside a string, as in a URL, is kept).
  const withoutComments = (source: string) => source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
  const readsClassifierOrSwitch = (source: string) => {
    const code = withoutComments(source);
    return /\bDECISION_/u.test(code)
      || /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"`][^'"`]*job-classifier/u.test(code);
  };

  it('validate-job-url.mjs reads no environment and imports nothing from the classifier', () => {
    const source = readFileSync(new URL('../scripts/lib/validate-job-url.mjs', import.meta.url), 'utf8');
    expect(readsClassifierOrSwitch(source)).toBe(false);
  });

  it('the check stays strict: a source that really imports the classifier or reads the switch is rejected, a comment is not', () => {
    expect(readsClassifierOrSwitch("import { closedHint } from './job-classifier.mjs';\nexport const a = 1;")).toBe(true);
    expect(readsClassifierOrSwitch("export const a = async () => (await import('./job-classifier.mjs')).closedHint();")).toBe(true);
    expect(readsClassifierOrSwitch("const { closedHint } = require('./job-classifier.mjs');")).toBe(true);
    expect(readsClassifierOrSwitch('export const a = process.env.DECISION_USE_CRAWLER;')).toBe(true);
    expect(readsClassifierOrSwitch("export const a = 1; // see job-classifier.mjs and DECISION_USE_CRAWLER\n/* DECISION_X in job-classifier */")).toBe(false);
  });
});

describe('a model judgement never removes a posting', () => {
  const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

  it('no removal branch reads the hint, and the consumers act on valid: false only', () => {
    for (const file of ['scripts/cleanup-jobs.mjs', 'scripts/lib/shared-jobs-crawler.mjs', 'scripts/assemble-jobs-dataset.mjs', 'scripts/lib/dedicated-crawler-common.mjs']) {
      expect(read(file), file).not.toMatch(/modelHint|modelConfidence|model:closed/u);
    }
    expect(read('scripts/cleanup-jobs.mjs')).toContain('c.valid === false');
    expect(read('scripts/lib/shared-jobs-crawler.mjs')).toContain('if (!vr.valid)');
    expect(read('scripts/assemble-jobs-dataset.mjs')).toContain('result.valid === false && result.definitive === true');
  });
});

describe('samples of disagreements', () => {
  const record = (extra: Record<string, unknown>) => ({
    use: 'crawler', question: 'category', rules_outcome: 'other', model_outcome: 'sales', confidence: 0.9, provider: 'openai',
    failure: null, text_hash: 'h0', locale: 'it', job_ref: 'https://careers.invented.example/jobs/1', ...extra,
  });

  it('keeps answered disagreements only', () => {
    expect(isDisagreement(record({}))).toBe(true);
    expect(isDisagreement(record({ model_outcome: 'other' }))).toBe(false);
    expect(isDisagreement(record({ model_outcome: null }))).toBe(false);
    expect(isDisagreement(record({ failure: 'timeout' }))).toBe(false);
    expect(isDisagreement(record({ use: 'inbox' }))).toBe(false);
    expect(isDisagreement(record({ rules_outcome: false, model_outcome: 'true', question: 'spontaneous' }))).toBe(true);
  });

  it('takes at most 50 per use, one per posting and question, level counted under category', () => {
    const records = [
      ...Array.from({ length: 80 }, (_, i) => record({ text_hash: `c${i}` })),
      record({ text_hash: 'c0' }),
      record({ text_hash: 'active', mode: 'on' }),
      ...Array.from({ length: 5 }, (_, i) => record({ question: 'level', rules_outcome: null, model_outcome: 'mid', text_hash: `l${i}` })),
      ...Array.from({ length: 3 }, (_, i) => record({ question: 'spontaneous', rules_outcome: false, model_outcome: 'true', text_hash: `s${i}` })),
    ];
    const picked = pickDisagreements(records, { perUse: 50, seed: 3 });
    expect(picked.category.total).toBe(85);
    expect(picked.category.sample).toHaveLength(50);
    expect(picked.spontaneous.sample).toHaveLength(3);
    expect(picked.closed).toEqual({ total: 0, sample: [] });
    expect(pickDisagreements(records, { perUse: 50, seed: 3 })).toEqual(picked);
    expect(renderSamples(picked)).toContain('## spontaneous: 3 of 3 disagreements');
  });
});


describe('spontaneous application titles', () => {
  it.each([
    'Candidatura spontanea',
    'Candidature spontanée',
    'Postulation spontanée',
    'Initiativbewerbung',
    'Spontanbewerbung',
    'Blindbewerbung',
    'Spontaneous application',
    'Unsolicited application',
    ['EPFL 2026 : Talent Community / Future Opportunities', 'EPFL'],
    'Talent Pool',
    'Talent Pool Zürich',
    ['Nestlé — Talent Pool — Bern', 'Nestlé Suisse SA'],
    'Candidatura spontanea - Talent Pool',
    'Talent Pool - for Future Opportunities',
    'Talent Pool — Spontaneous Application',
    ...['Candidatura spontanea', 'Candidature spontanée', 'Initiativbewerbung',
      'Spontanbewerbung', 'Open application', 'General application'].map((label) => `Talent Pool — ${label}`),
    'Talent Community Ticino',
    'Vivier de talents',
    'Vivier de talents Genève',
    'Bacino di talenti',
    'Talentpool (m/w/d)',
    'Talent Pool – future opportunities',
    'Talent Community / Initiativbewerbung',
    ['Sonova | Talent-Pool St. Moritz 2026 (m/w/d) : open application', 'Sonova'],
  ].map((entry): [string, string?] => typeof entry === 'string' ? [entry] : [entry[0], entry[1]]))(
    'recognizes the application container in %s', (title, company) => {
      expect(isSpontaneousApplicationTitle(title, { company })).toBe(true);
    },
  );

  it.each([
    ['Nestlé — Talent Pool — Bern', undefined, false],
    ['Software Engineer - Talent Pool', 'Nestlé', false],
    ['EPFL 2026 : Talent Community / Future Opportunities', 'Sonova', false],
    ['nestle 2026 — Talent Pool — Bern', 'Nestlé Suisse SA', true],
  ] as const)('checks the employer evidence in %s', (title, company, expected) => {
    expect(isSpontaneousApplicationTitle(title, { company })).toBe(expected);
  });

  it.each([
    'Talent Pool Manager',
    'Talent Community Specialist',
    'Head of Talent Pool',
    'Talent Pool Coordinator (m/w/d)',
    'Human Resources | Talent Community Senior Partner',
    'Talent-Pool-Koordinatorin (m/w/d)',
    'Leitung Talentpool',
    'Vivier de talents : Responsable du recrutement',
    'Chargée du vivier de talents',
    'Bacino di talenti – Coordinatrice',
    'Responsabile del bacino di talenti',
    'Software Engineer supporting the talent pool',
    'Talent Pool - Operations Internship (m/w/d)',
    'Vivier de talent - Technicien de maintenance 5x8',
    ...['Bern', 'St.Gallen', 'Chur', 'Luzern', 'Basel', 'Zürich'].map(
      (city) => `Talent Community ${city} - Aufzug Monteur/Reparateur/Servicetechniker (m/w/d)`,
    ),
    'Talentpool Pflegefachperson HF 80-100%',
    'Talent pool: Software Engineer',
    'Candidatura spontanea - Talent Pool — Software Engineer',
    'Talent Pool - for Software Engineer',
    'Talent Pool — Candidatura spontanea — Software Engineer',
    'Talent Pool Zürich – Analyst / Initiativbewerbung',
    'Software Engineer : Talent Pool',
    'Logistique – Vivier de talents',
    'Sonova Engineer | Talent Pool',
    'Talent Pool Zürich Engineer',
  ])('keeps the vacancy %s', (title) => {
    expect(isSpontaneousApplicationTitle(title)).toBe(false);
  });
});
