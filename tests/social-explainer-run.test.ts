import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { normalizeInsightRows } from '../scripts/lib/instagram-insights-report.mjs';
import { scriptWordCount } from '../scripts/lib/social-explainer-script.mjs';
import { loadArticlePrompt } from '../scripts/lib/social-explainer-script-article.mjs';
import {
  ALARM_TITLE,
  addDays,
  cedarLongRewriteRange,
  storyRewriteRange,
  isoWeekday,
  plannedKinds,
  runExplainer,
} from '../scripts/lib/social-explainer-run.mjs';
import {
  EXPLAINER_VARIANT,
  buildExplainerCaption,
  buildExplainerLedgerEntries,
  buildExplainerQueueEntry,
  recentSourceIds,
  slotStatus,
} from '../scripts/lib/social-explainer-publish.mjs';
import { buildQueueEntry, enqueuePost, loadQueue, upsertPending } from '../scripts/lib/social-publish-queue.mjs';
import { createAlarm, createDeps, fetchArticleSource, loadVideoKit, main, parseArgs, resolveInvocation } from '../scripts/post-social-explainer.mjs';

// ───────────────────────── cadence ─────────────────────────

describe('cadence stays the one of the slide posters', () => {
  it('Monday is border + article, every other day article + job', () => {
    expect(isoWeekday('2026-12-14')).toBe(1);
    expect(plannedKinds({ todayIso: '2026-12-14' })).toEqual(['border', 'article']);
    for (const day of ['15', '16', '17', '18', '19', '20']) {
      expect(plannedKinds({ todayIso: `2026-12-${day}` })).toEqual(['article', 'job']);
    }
  });

  it('never plans more than two contents a day (the robot cap is 2 per platform)', () => {
    for (let d = 0; d < 14; d += 1) {
      expect(plannedKinds({ todayIso: addDays('2026-12-14', d) }).length).toBe(2);
    }
  });

  it('honours an explicit --only and refuses unknown contents', () => {
    expect(plannedKinds({ todayIso: '2026-12-15', only: 'border' })).toEqual(['border']);
    expect(plannedKinds({ todayIso: '2026-12-15', only: 'job, article' })).toEqual(['job', 'article']);
    expect(() => plannedKinds({ todayIso: '2026-12-15', only: 'reel' })).toThrow(/sconosciuto/);
  });
});

// ───────────────────────── publish module ─────────────────────────

const VIDEO = { url: 'https://cdn.frontaliereticino.ch/images/social/instagram/article-2026-12-16.mp4', bytes: 1234567, sha256: 'a'.repeat(64), durationMs: 52000, width: 1080, height: 1920 };
const COVER = 'https://cdn.frontaliereticino.ch/images/social/instagram/article-2026-12-16-0.jpg';
const SCRIPT = {
  version: 1, id: 'article-2026-12-16', kind: 'article', day: '2026-12-16',
  sourceUrl: 'https://frontaliereticino.ch/articoli-frontaliere/lamal-vs-cmi/', sourceLabel: 'x',
  summary: 'Il diritto di opzione tra LAMal e Servizio sanitario italiano',
  scenes: [
    { type: 'hook', say: 'Se lavori in Ticino puoi tenere la mutua italiana?', show: { title: 'LAMal o mutua italiana?' } },
    { type: 'outro', say: 'Tu cosa hai scelto?', show: { question: 'Tu cosa hai scelto?', cta: 'Link in bio' } },
  ],
};

describe('queue entry and ledger rows', () => {
  it.each(['instagram', 'tiktok'])('%s: the robot-ready entry keeps the slide id and carries the explainer variant', (channel) => {
    const ledgerEntries = buildExplainerLedgerEntries({ channel, kind: 'article', day: '2026-12-16', items: [{ id: 'lamal-vs-cmi', url: 'https://frontaliereticino.ch/articoli-frontaliere/lamal-vs-cmi/', views: 40 }] });
    const entry = buildExplainerQueueEntry({
      channel, kind: 'article', day: '2026-12-16', caption: buildExplainerCaption({ channel, script: SCRIPT }),
      coverUrl: COVER, video: VIDEO, ledgerEntries, now: Date.parse('2026-12-17T08:30:00Z'),
    });
    expect(entry.id).toBe('article-2026-12-16');
    expect(entry.video).toMatchObject({ creativeVariant: EXPLAINER_VARIANT, width: 1080, height: 1920, sha256: VIDEO.sha256 });
    expect(entry.imageUrls).toEqual([COVER]);
    expect(entry.ledgerEntries[0]).toMatchObject({ id: 'lamal-vs-cmi', kind: 'article', day: '2026-12-16', creativeVariant: 'explainer-v1', creativeId: 'explainer-v1' });
    expect(entry.ledgerEntries[0].url).toContain(`utm_source=${channel}`);
    expect(entry.ledgerEntries[0].url).toContain('utm_content=explainer-v1--lamal-vs-cmi');
    expect(entry.ledgerEntries[0].url).toContain(`utm_campaign=${channel}_daily_article`);
  });

  it('border and job use the campaigns of their own slide posters', () => {
    const border = buildExplainerLedgerEntries({ channel: 'tiktok', kind: 'border', day: '2026-12-10', items: [{ id: '2026-12-10', url: 'https://frontaliereticino.ch/traffico-dogane/x/oggi/' }] });
    expect(border[0].url).toContain('utm_campaign=tiktok_weekly_border');
    const jobs = buildExplainerLedgerEntries({ channel: 'instagram', kind: 'job', day: '2026-12-16', items: [{ id: 'a', url: 'https://frontaliereticino.ch/lavoro-ticino/a/', views: 5 }, { id: 'b', url: 'https://frontaliereticino.ch/lavoro-ticino/b/', views: 4 }] });
    expect(jobs).toHaveLength(2);
    expect(jobs[0].url).toContain('utm_campaign=instagram_daily_job');
  });

  it('refuses a video outside the CDN or with the wrong size', () => {
    const base = { channel: 'instagram', kind: 'article', day: '2026-12-16', caption: 'c', coverUrl: COVER, ledgerEntries: [] };
    expect(() => buildExplainerQueueEntry({ ...base, video: { ...VIDEO, url: 'https://example.com/x.mp4' } })).toThrow(/outside/);
    expect(() => buildExplainerQueueEntry({ ...base, video: { ...VIDEO, width: 720 } })).toThrow(/1080x1920/);
  });

  it('the creative variant is accepted by the queue and the insights objective map', () => {
    expect(() => buildQueueEntry({ channel: 'instagram', kind: 'article', day: '2026-12-16', caption: 'c', imageUrls: [COVER], video: { ...VIDEO, creativeVariant: 'explainer-v1' }, ledgerEntries: [] })).not.toThrow();
    // the insights report derives the objective of an explainer row without help from the row
    const { rows } = normalizeInsightRows([{ id: 'm1', creativeId: 'explainer-v1', views: 100, reach: 80, follows: 3 }]);
    expect(rows[0]).toMatchObject({ creativeId: 'explainer-v1', objective: 'follow', primaryMetric: 'follows' });
  });

  it('captions carry the link-in-bio line, the synthetic-voice note and the hashtags, within the platform limit', () => {
    const lines = Array.from({ length: 5 }, (_, i) => `${i + 1}. ${'Titolo molto lungo '.repeat(10)}`);
    const ig = buildExplainerCaption({ channel: 'instagram', script: { ...SCRIPT, kind: 'job' }, lines });
    const tt = buildExplainerCaption({ channel: 'tiktok', script: SCRIPT });
    for (const caption of [ig, tt]) {
      expect(caption).toContain('Voce sintetica.');
      expect(caption).toMatch(/link in bio|Link in bio/i);
      expect(caption).toContain('#');
      expect(caption.length).toBeLessThanOrEqual(2200);
    }
    expect(tt).toContain('Tu cosa hai scelto?');
  });
});

describe('dedup and slot status', () => {
  const now = Date.parse('2026-12-17T08:00:00Z');
  const ledger = { schemaVersion: 1, posted: [
    { id: 'old-article', kind: 'article', day: '2026-12-01', ts: '2026-12-02T10:00:00Z' },
    { id: 'ancient-article', kind: 'article', day: '2026-10-01', ts: '2026-10-02T10:00:00Z' },
    { id: 'reeled', kind: 'reel', sourceKind: 'article', sourceId: 'reel-source', day: '2026-12-08', ts: '2026-12-09T10:00:00Z' },
    { id: 'a-job', kind: 'job', day: '2026-12-10', ts: '2026-12-10T10:00:00Z' },
    { id: 'ancient-reel', kind: 'reel', sourceKind: 'article', sourceId: 'ancient-reel-source', day: '2026-10-08', ts: '2026-10-09T10:00:00Z' },
  ] };
  const queue = { schemaVersion: 1, pending: [{ id: 'article-2026-12-16', channel: 'tiktok', kind: 'article', day: '2026-12-16', expiresAt: '2026-12-18T00:00:00Z', ledgerEntries: [{ id: 'queued-article', kind: 'article' }] }] };

  // 2026-12-23: a job posted in November was picked again; the robot refused the whole video for it.
  it('excludes everything the publisher would refuse, however old, and the Reels of the last 30 days', () => {
    const used = recentSourceIds({ ledgers: [ledger, { schemaVersion: 1, posted: [] }], queues: [queue], kind: 'article', now });
    expect([...used].sort()).toEqual(['ancient-article', 'old-article', 'queued-article', 'reel-source']);
    expect(used.has('a-job')).toBe(false);
  });

  it('a queued video that carries something already posted does not hold its slot', () => {
    const rows = [{ id: 'fresh', kind: 'job', day: '2026-12-16' }, { id: 'a-job', kind: 'job', day: '2026-12-16' }];
    const dead = { schemaVersion: 1, pending: [{ id: 'job-2026-12-16', channel: 'instagram', kind: 'job', day: '2026-12-16', ledgerEntries: rows }] };
    expect(slotStatus({ ledger, queue: dead, kind: 'job', day: '2026-12-16' })).toBeNull();
    expect(slotStatus({ ledger: { schemaVersion: 1, posted: [] }, queue: dead, kind: 'job', day: '2026-12-16' })).toBe('queued');
  });

  it('a slot being refilled does not exclude its own picks', () => {
    const own = { schemaVersion: 1, pending: [{ id: 'job-2026-12-16', channel: 'instagram', kind: 'job', day: '2026-12-16', expiresAt: '2026-12-18T00:00:00Z', ledgerEntries: [{ id: 'j1', kind: 'job', day: '2026-12-16' }] }] };
    const empty = { schemaVersion: 1, posted: [] };
    expect(recentSourceIds({ ledgers: [empty], queues: [own], kind: 'job', now }).has('j1')).toBe(true);
    expect(recentSourceIds({ ledgers: [empty], queues: [own], kind: 'job', now, exceptDay: '2026-12-16' }).has('j1')).toBe(false);
  });

  it('knows a slot is published (ledger) or queued', () => {
    const published = { schemaVersion: 1, posted: [{ id: 'x', kind: 'article', day: '2026-12-16', queueId: 'article-2026-12-16' }] };
    expect(slotStatus({ ledger: published, queue: { schemaVersion: 1, pending: [] }, kind: 'article', day: '2026-12-16' })).toBe('published');
    expect(slotStatus({ ledger: { schemaVersion: 1, posted: [] }, queue, kind: 'article', day: '2026-12-16' })).toBe('queued');
    expect(slotStatus({ ledger: { schemaVersion: 1, posted: [] }, queue, kind: 'job', day: '2026-12-16' })).toBeNull();
  });
});

// ───────────────────────── the run ─────────────────────────

/** What the kit's buildExplainer returns for a real voice: provider, a passed re-transcription, the AI disclosure proven. */
const kitResult = (outDir: string, extra: Record<string, unknown> = {}) => ({
  videoPath: path.join(outDir, 'v.mp4'), coverPath: path.join(outDir, 'c.png'), durationMs: 51000, width: 1080, height: 1920, bytes: 1000, sha256: 'b'.repeat(64),
  voice: { provider: 'supertonic', id: 'M1' }, aiDisclosureInVideo: true,
  checksSummary: { ok: true, total: 2, blockingFailed: [], advisoryFailed: [] },
  qa: { ok: true, checks: [{ name: 'lufs', ok: true }, { name: 'ritrascrizione', ok: true, detail: '97% delle parole ritrovate' }] },
  ...extra,
});

function makeWorld({ ga = true, kitFails = false, scriptFails = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explainer-run-'));
  const files = { instagram: path.join(dir, 'ig-queue.json'), tiktok: path.join(dir, 'tt-queue.json') } as Record<string, string>;
  const ledgers: Record<string, { schemaVersion: number; posted: object[] }> = { instagram: { schemaVersion: 1, posted: [] }, tiktok: { schemaVersion: 1, posted: [] } };
  const built: string[] = [];
  const uploads: string[] = [];
  const manifests = new Map<string, any>();
  const saved: Record<string, any>[] = [];
  const alarm = { raise: vi.fn(async () => {}), resolve: vi.fn(async () => {}) };
  const buildExplainer = vi.fn(async (script: { id: string }, { outDir }: { outDir: string }) => {
    if (kitFails) throw new Error('chrome did not start');
    built.push(script.id);
    return kitResult(outDir);
  });
  const jobPicks = [1, 2, 3, 4, 5, 6].map((n) => ({ slug: `job-${n}`, path: `/lavoro-ticino/job-${n}`, views: 100 - n }));
  const deps = {
    ledger: (channel: string) => ledgers[channel],
    queue: (channel: string) => loadQueue(files[channel]),
    enqueue: (channel: string, entry: object, now: number) => enqueuePost(files[channel], entry, now),
    loadKit: async () => ({ buildExplainer, validateExplainerScript: () => ({ ok: true, errors: [] }), synthesizeExplainerVoice: vi.fn() }),
    toJpeg: async () => Buffer.from('jpg'),
    uploadVideo: async (_f: string, { channel, keyPrefix }: { channel: string; keyPrefix: string }) => { uploads.push(`${channel}/${keyPrefix}.mp4`); return `https://cdn.frontaliereticino.ch/images/social/${channel}/${keyPrefix}.mp4`; },
    uploadCover: async (_b: Buffer, { channel, keyPrefix }: { channel: string; keyPrefix: string }) => `https://cdn.frontaliereticino.ch/images/social/${channel}/${keyPrefix}-0.jpg`,
    saveArtifacts: async (payload: object) => { saved.push(payload); },
    article: {
      prompt: 'P',
      candidates: async () => (ga ? [{ slug: 'art-1', path: '/articoli-frontaliere/art-1', title: 'A', views: 9 }] : []),
      fetchSource: async () => ({ title: 'A', text: 'x'.repeat(500) }),
      generate: async () => { if (scriptFails) throw new Error('down'); return '{}'; },
      verify: async () => { throw new Error('reviewer not wired in this fixture'); },
    },
    job: {
      viewsSource: 'ga4-yesterday',
      candidates: async () => jobPicks,
      record: (slug: string) => ({ slug, titleByLocale: { it: `Operatore di produzione ${slug.replace('job-', '')}` }, company: 'Azienda SA', addressLocality: 'Lugano' }),
    },
    border: {
      weekStart: (todayIso: string) => addDays(todayIso, -7),
      week: async (todayIso: string) => ({
        hourly: [['chiasso-brogeda', 8, 6, 12, 1.2], ['gaggiolo', 16, 5, 9, 1.6], ['ponte-tresa', 7, 4, 8, 1.4], ['san-pietro', 16, 4, 7, 1.5]].map(([slug, hour, avg, max, bestAvg]) => ({
          slug,
          worst: { hour, avg, max, samples: 5, days: 5, windowFrom: hour, windowTo: (hour as number) + 1 },
          best: { hour: (hour as number) - 1, avg: bestAvg, max: 3, samples: 5, days: 5 },
        })),
        weekStart: addDays(todayIso, -7), weekEnd: addDays(todayIso, -1),
        displayName: (s: string) => ({ 'chiasso-brogeda': 'Chiasso Brogeda', gaggiolo: 'Gaggiolo (Cantello-Stabio)', 'ponte-tresa': 'Ponte Tresa', 'san-pietro': 'San Pietro (Clivio-Stabio)' } as Record<string, string>)[s],
        pagePath: (s: string) => `/traffico-dogane/${s}/oggi/`,
      }),
    },
    env: {} as NodeJS.ProcessEnv,
    // the voice guard: a real provider (the tests of the guard itself change this)
    voice: { provider: 'supertonic', allowFixture: false } as { provider?: string; allowFixture: boolean; live?: boolean },
    manifest: {
      load: (kind: string, slotDay: string) => manifests.get(`${kind}-${slotDay}`) ?? null,
      save: (record: { kind: string; slotDay: string }) => { manifests.set(`${record.kind}-${record.slotDay}`, JSON.parse(JSON.stringify(record))); },
    },
    alarm,
  };
  return { dir, files, ledgers, built, uploads, manifests, saved, alarm, deps, buildExplainer };
}

const run = (world: ReturnType<typeof makeWorld>, opts: Record<string, unknown> = {}) => runExplainer({
  mode: 'live', day: '2026-12-16', todayIso: '2026-12-17', outRoot: path.join(world.dir, 'out'), deps: world.deps as never,
  now: Date.parse('2026-12-17T08:30:00Z'), log: () => {}, only: 'job', ...opts,
});

describe('taglio lungo domenicale', () => {
  const sunday = { only: 'article', todayIso: '2026-12-20' };

  function articleWorld({ extraScenes = 2, durationMs = 84_000, storyMode = 'live' } = {}) {
    const world = makeWorld();
    const prompt = loadArticlePrompt();
    const text = /FONTE DELL'ESEMPIO:\n([\s\S]*?)\n\nCOPIONE DELL'ESEMPIO:/.exec(prompt)![1];
    const script = JSON.parse(/COPIONE DELL'ESEMPIO:\n([\s\S]*)$/.exec(prompt)![1]);
    const extra = [
      { type: 'document', show: { title: "Acquisto della bici", lines: ["Conserva la ricevuta"] }, say: "Tieni da parte la ricevuta della bici elettrica quando fai l'acquisto. La ricevuta serve per la domanda del bonus di Valdombra. Presenta la domanda con la ricevuta. Ricorda che senza la ricevuta il bonus non viene pagato." },
      { type: 'document', show: { title: "Domanda in Comune", lines: ["Verifica i requisiti"] }, say: "Controlla dove vivi prima di presentare la domanda al Comune. Se abiti fuori Valdombra devi lavorare in Comune. Conserva il documento di acquisto. Tieni a mente la scadenza indicata per presentare la domanda." },
      { type: 'document', show: { title: "Tetto sul prezzo", lines: ["Tetto sul bonus"] }, say: "Il tetto sul prezzo vale anche se puoi chiedere il bonus." },
    ];
    script.scenes.splice(-1, 0, ...extra.slice(0, extraScenes));
    const generate = vi.fn(async () => JSON.stringify(script));
    const passage = text.split(/\n+/).find((line) => line.length > 40)!.slice(0, 90);
    Object.assign(world.deps.article, {
      prompt,
      fetchSource: async () => ({ title: 'Bonus bici', text }),
      generate,
      verify: async (messages: { content: string }[]) => JSON.stringify({
        affermazioni: [...messages[1].content.matchAll(/^\s*\[(\d+)\] \((?:voce|card)\)/gm)].map((m) => ({ n: Number(m[1]), verdetto: 'sostenuta', citazione: passage, correzione: '' })),
        ganci: [0, 1, 2].map((g) => ({ g, verdetto: 'sostenuta', citazione: passage, concretezza: 1, posta: 1, sorpresa: 1 })),
        attualita: { verdetto: 'attuale', motivo: 'la regola vale ancora', citazione: passage },
      }),
    });
    Object.assign(world.deps, { storyMode });
    world.deps.env.SOCIAL_LONG_CUT_WEEKDAY = 'sun';
    world.buildExplainer.mockImplementation(async (_script, { outDir }) => kitResult(outDir, { durationMs }));
    return { ...world, generate, draft: script };
  }

  it.each([2, 3])('accetta le scene long aggiunte (%i) e conserva profilo e hash nel recupero', async (extraScenes) => {
    const world = articleWorld({ extraScenes });
    const result = await run(world, sunday);
    expect(result.results[0], JSON.stringify(result.results[0])).toMatchObject({ status: 'queued' });
    expect(world.generate).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ content: expect.stringContaining('deve durare da 80 a 88 secondi') })]),
      expect.anything(),
    );
    const manifest = world.manifests.get('article-2026-12-16');
    expect(manifest).toMatchObject({ profile: 'long', script: { profile: 'long' }, video: { durationMs: 84_000 } });
    expect(manifest.script.scenes).toHaveLength(9 + extraScenes);
    expect(manifest.story).toBeUndefined();
    expect(loadQueue(world.files.instagram).pending[0].story).toBeUndefined();
    expect(loadQueue(world.files.instagram).pending[0].profile).toBe('long');
    fs.rmSync(world.files.tiktok);
    world.deps.env.SOCIAL_LONG_CUT_WEEKDAY = 'off';
    const recovered = await run(world, { ...sunday, todayIso: '2026-12-21' });
    expect(recovered.results[0]).toMatchObject({ status: 'queued', reused: true, sha256: manifest.video.sha256 });
    const entry = loadQueue(world.files.tiktok).pending[0];
    expect(entry).toMatchObject({ profile: 'long', video: { sha256: manifest.video.sha256 } });
    expect(entry.story).toBeUndefined();
    expect(world.buildExplainer).toHaveBeenCalledTimes(1);
  });

  it('estimates a condensed rewrite from the measured Cedar pace', () => {
    expect(cedarLongRewriteRange(205, 98.77)).toEqual({ min: 169, max: 180, target: 174 });
    expect(cedarLongRewriteRange(205, 88)).toBeNull();
    expect(cedarLongRewriteRange(205, 300)).toBeNull();
  });

  it.each([true, false])('rewrites and verifies the same source once (second take fits: %s)', async (fits) => {
    const world = articleWorld();
    const verify = vi.spyOn(world.deps.article, 'verify');
    const source = vi.spyOn(world.deps.article, 'fetchSource');
    const condensed = structuredClone(world.draft);
    condensed.scenes.splice(-2, 1);
    world.generate.mockResolvedValueOnce(JSON.stringify(world.draft)).mockResolvedValueOnce(JSON.stringify(condensed));
    const tooLong = Object.assign(new Error('outside delivery window'), {
      code: 'CEDAR_LONG_DURATION', durationSec: 98.77,
    });
    world.buildExplainer.mockRejectedValueOnce(tooLong);
    if (!fits) world.buildExplainer.mockRejectedValueOnce(tooLong);

    const result = await run(world, { ...sunday, mode: fits ? 'live' : 'dry' });
    expect(result.results[0]).toMatchObject({ status: fits ? 'queued' : 'failed' });
    expect(world.generate).toHaveBeenCalledTimes(2);
    expect(verify).toHaveBeenCalledTimes(2);
    expect(source).toHaveBeenCalledTimes(1);
    expect(world.buildExplainer).toHaveBeenCalledTimes(2);
    const [original] = world.buildExplainer.mock.calls[0];
    const [rewritten, options] = world.buildExplainer.mock.calls[1];
    const range = cedarLongRewriteRange(scriptWordCount(original), 98.77)!;
    expect(rewritten).toMatchObject({ profile: 'long', sourceUrl: original.sourceUrl });
    expect(options).toMatchObject({ longWordRange: range });
    expect(scriptWordCount(rewritten)).toBeLessThan(scriptWordCount(original));
    if (fits) {
      expect(world.manifests.get('article-2026-12-16')).toMatchObject({
        meaning: { modelCalls: 4 }, profile: 'long', script: rewritten,
      });
    } else {
      expect(world.uploads).toEqual([]);
      expect(world.manifests.size).toBe(0);
    }
  });

  it('falls back to standard in live after a second Cedar duration failure', async () => {
    const world = articleWorld();
    const condensed = structuredClone(world.draft);
    condensed.scenes.splice(-2, 1);
    const standard = /COPIONE DELL'ESEMPIO:\n([\s\S]*)$/.exec(loadArticlePrompt())![1];
    world.generate
      .mockResolvedValueOnce(JSON.stringify(world.draft))
      .mockResolvedValueOnce(JSON.stringify(condensed))
      .mockResolvedValueOnce(standard);
    const tooLong = Object.assign(new Error('outside delivery window'), {
      code: 'CEDAR_LONG_DURATION', durationSec: 98.77,
    });
    world.buildExplainer.mockRejectedValueOnce(tooLong).mockRejectedValueOnce(tooLong)
      .mockImplementationOnce(async (_script, { outDir }) => kitResult(outDir));
    const result = await run(world, sunday);
    expect(result.results[0]).toMatchObject({ status: 'queued' });
    expect(world.buildExplainer).toHaveBeenCalledTimes(3);
    expect(world.buildExplainer.mock.calls.map(([script]) => script.profile)).toEqual(['long', 'long', undefined]);
    expect(world.manifests.get('article-2026-12-16').script.profile).toBeUndefined();
  });

  describe('un articolo standard più lungo di una storia', () => {
    // 2026-12-28, 29 and 30: 131 words measured 58.4 s and 127 words 63.2 s, and no article video went out for two days
    const standard = { only: 'article', todayIso: '2026-12-21' };
    const tooLong = (value: number) => Object.assign(new Error(`controlli bloccanti falliti: durata ${value} s`), {
      qa: { checks: [{ name: 'durata', ok: false, advisory: false, value }, { name: 'lufs', ok: true }] },
    });
    function standardWorld() {
      const world = articleWorld({ extraScenes: 0, durationMs: 51_000 });
      world.deps.env.SOCIAL_LONG_CUT_WEEKDAY = 'off';
      const condensed = structuredClone(world.draft);
      const drop = (text: string) => {
        const scene = condensed.scenes.find((s: { say?: string }) => s.say?.includes(text));
        scene.say = scene.say.replace(text, '').trim();
      };
      drop('Dopo quella data il bonus non viene pagato.');
      drop('Il pagamento arriva entro 60 giorni.');
      return { ...world, condensed };
    }

    it('estimates the words that fit from the measured take, above the kit floor', () => {
      expect(storyRewriteRange(127, 63.17)).toEqual({ min: 110, max: 114, target: 112 });
      expect(storyRewriteRange(131, 58.37)).toEqual({ min: 110, max: 127, target: 119 });
      expect(storyRewriteRange(127, 58)).toBeNull();
      expect(storyRewriteRange(120, 70)).toBeNull();
      expect(storyRewriteRange(127, null as never)).toBeNull();
    });

    it.each(['the kit refuses the length', 'the kit accepts it but a story does not'])('is condensed and built once more when %s', async (when) => {
      const world = standardWorld();
      world.generate.mockResolvedValueOnce(JSON.stringify(world.draft)).mockResolvedValueOnce(JSON.stringify(world.condensed));
      if (when.startsWith('the kit refuses')) world.buildExplainer.mockRejectedValueOnce(tooLong(62.5));
      else world.buildExplainer.mockImplementationOnce(async (_script, { outDir }) => kitResult(outDir, { durationMs: 58_500 }));
      const result = await run(world, standard);
      expect(result.results[0], JSON.stringify(result.results[0])).toMatchObject({ status: 'queued' });
      expect(world.buildExplainer).toHaveBeenCalledTimes(2);
      const [first, second] = world.buildExplainer.mock.calls.map(([script]) => script);
      expect(scriptWordCount(second)).toBeLessThan(scriptWordCount(first));
      expect(second.profile).toBeUndefined();
      expect(second.sourceUrl).toBe(first.sourceUrl);
      // the condensed script goes through the reviewer again, and it is the one on record
      expect(world.manifests.get('article-2026-12-16')).toMatchObject({ script: second, meaning: { modelCalls: 4 }, story: true });
    });

    it('retries a duration miss when the only other blocker is card motion', async () => {
      const world = standardWorld();
      world.generate.mockResolvedValueOnce(JSON.stringify(world.draft)).mockResolvedValueOnce(JSON.stringify(world.condensed));
      world.buildExplainer.mockRejectedValueOnce(Object.assign(new Error('controlli bloccanti falliti'), {
        qa: { checks: [
          { name: 'durata', ok: false, advisory: false, value: 63.1 },
          { name: 'card: movimento e riempimento', ok: false, advisory: false, maxStaticSec: 3.27 },
        ] },
      }));

      const result = await run(world, standard);

      expect(result.results[0]).toMatchObject({ status: 'queued' });
      expect(world.buildExplainer).toHaveBeenCalledTimes(2);
      const [first, second] = world.buildExplainer.mock.calls.map(([script]) => script);
      expect(scriptWordCount(second)).toBeLessThan(scriptWordCount(first));
      expect(world.manifests.get('article-2026-12-16')).toMatchObject({ script: second, story: true });
    });

    it('stops without a video when the second take is still too long, or the rewrite does not pass', async () => {
      const still = standardWorld();
      still.generate.mockResolvedValueOnce(JSON.stringify(still.draft)).mockResolvedValueOnce(JSON.stringify(still.condensed));
      still.buildExplainer.mockRejectedValueOnce(tooLong(62.5)).mockRejectedValueOnce(tooLong(60));
      expect((await run(still, standard)).results[0]).toMatchObject({ status: 'failed', reason: expect.stringContaining('durata 60 s') });
      expect(still.buildExplainer).toHaveBeenCalledTimes(2);

      // the kit takes up to 59 s, a story 58: the length of the second take is measured again before anything is queued
      const overStory = standardWorld();
      overStory.generate.mockResolvedValueOnce(JSON.stringify(overStory.draft)).mockResolvedValueOnce(JSON.stringify(overStory.condensed));
      for (const durationMs of [58_400, 58_500]) {
        overStory.buildExplainer.mockImplementationOnce(async (_script, { outDir }) => kitResult(outDir, { durationMs }));
      }
      expect((await run(overStory, standard)).results[0]).toMatchObject({ status: 'failed', reason: 'video: dura 58.5 s, oltre i 58 s di una storia' });
      expect(overStory.buildExplainer).toHaveBeenCalledTimes(2);
      expect(overStory.uploads).toEqual([]);
      expect(overStory.manifests.size).toBe(0);

      const unchanged = standardWorld(); // the writer keeps sending the same 130 words
      unchanged.buildExplainer.mockRejectedValueOnce(tooLong(62.5));
      expect((await run(unchanged, standard)).results[0]).toMatchObject({ status: 'failed', reason: expect.stringContaining('riscrittura per la durata standard non verificata') });
      expect(unchanged.buildExplainer).toHaveBeenCalledTimes(1);
      expect(unchanged.generate).toHaveBeenCalledTimes(3);
      expect(unchanged.uploads).toEqual([]);
    });

    it('does not rewrite when something else than the length failed', async () => {
      const world = standardWorld();
      world.buildExplainer.mockRejectedValueOnce(Object.assign(new Error('controlli bloccanti falliti'), {
        qa: { checks: [{ name: 'durata', ok: false, value: 62 }, { name: 'lufs', ok: false }] },
      }));
      expect((await run(world, standard)).results[0]).toMatchObject({ status: 'failed' });
      expect(world.generate).toHaveBeenCalledTimes(1);
    });
  });

  it('con alternate prende il lungo un giorno sì e uno no', async () => {
    for (const [todayIso, long] of [['2026-12-25', true], ['2026-12-24', false]] as const) {
      const world = articleWorld();
      world.deps.env.SOCIAL_LONG_CUT_WEEKDAY = 'alternate';
      await run(world, { only: 'article', todayIso, mode: 'dry' });
      expect(world.generate).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ content: expect.stringContaining(long ? 'deve durare da 80 a 88 secondi' : 'di meno di 58 secondi') })]),
        expect.anything(),
      );
    }
  });

  it('in live, se il lungo non nasce costruisce l’articolo standard', async () => {
    const world = articleWorld({ durationMs: 75_000 });
    const lines: string[] = [];
    await run(world, { ...sunday, log: (line: string) => lines.push(line) });
    expect(lines.join('\n')).toContain('costruisco quello standard');
    expect(world.generate).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ content: expect.stringContaining('di meno di 58 secondi a velocità naturale') })]),
      expect.anything(),
    );
  });

  it.each([[75_000, 'failed'], [80_000, 'built'], [88_000, 'built'], [89_000, 'failed']])(
    '%i ms produce %s in dry senza code o manifest',
    async (durationMs, status) => {
      const world = articleWorld({ durationMs: Number(durationMs), storyMode: 'dry' });
      const result = await run(world, { ...sunday, mode: 'dry' });
      expect(result.results[0], JSON.stringify(result.results[0])).toMatchObject({ status });
      expect(world.buildExplainer).toHaveBeenCalledTimes(1);
      expect(world.uploads).toEqual([]);
      expect(world.manifests.size).toBe(0);
      expect(loadQueue(world.files.instagram).pending).toEqual([]);
    },
  );

  it.each([[undefined, '2026-12-20'], ['off', '2026-12-20'], ['sun', '2026-12-21']])(
    'mantiene il contratto standard con flag %s e data %s',
    async (flag, todayIso) => {
      const world = articleWorld();
      if (flag === undefined) delete world.deps.env.SOCIAL_LONG_CUT_WEEKDAY;
      else world.deps.env.SOCIAL_LONG_CUT_WEEKDAY = flag;
      const result = await run(world, { ...sunday, todayIso });
      expect(result.results[0]).toMatchObject({ status: 'failed' });
      expect(world.buildExplainer).not.toHaveBeenCalled();
      expect(world.generate).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ content: expect.stringContaining('di meno di 58 secondi a velocità naturale') })]),
        expect.anything(),
      );
    },
  );

  it.each([{ story: true }, { video: { ...VIDEO, durationMs: 79_000 } }])(
    'rifiuta in recupero il manifest long incompatibile (%j)', async (override) => {
      const world = articleWorld();
      await run(world, sunday);
      const key = 'article-2026-12-16';
      world.manifests.set(key, { ...world.manifests.get(key), ...override });
      fs.rmSync(world.files.tiktok);
      const result = await run(world, sunday);
      expect(result.results[0]).toMatchObject({ status: 'failed' });
      expect(loadQueue(world.files.tiktok).pending).toEqual([]);
      expect(world.buildExplainer).toHaveBeenCalledTimes(1);
    },
  );
});

describe('superseded article memory', () => {
  it('skips a remembered slug and remembers new rejections even if the article fails', async () => {
    const world = makeWorld();
    const fetchSource = vi.fn(async (_pick: { slug: string }) => ({
      title: 'A', text: 'La consultazione sulle alternative termina il 9 ottobre.', publishedAt: '2026-10-09',
    }));
    const superseded = vi.fn(() => ['remembered']);
    const rememberSuperseded = vi.fn();
    const generate = vi.fn();
    Object.assign(world.deps.article, {
      candidates: async () => ['remembered', 'expired'].map((slug) => ({ slug, path: `/articoli-frontaliere/${slug}`, views: 9 })),
      fetchSource, generate, superseded, rememberSuperseded,
    });
    try {
      const result = await run(world, { only: 'article' });
      expect(result.ok).toBe(false);
      expect(superseded).toHaveBeenCalledWith('2026-12-17');
      expect(fetchSource).toHaveBeenCalledTimes(1);
      expect(fetchSource).toHaveBeenCalledWith(expect.objectContaining({ slug: 'expired' }));
      expect(generate).not.toHaveBeenCalled();
      expect(rememberSuperseded).toHaveBeenCalledExactlyOnceWith([
        { slug: 'expired', motivo: expect.stringMatching(/notizia scaduta/) },
      ], '2026-12-17');
    } finally {
      fs.rmSync(world.dir, { recursive: true, force: true });
    }
  });

  it('asks whether an article is still current before writing, and remembers the ones that are not', async () => {
    const world = makeWorld();
    const passage = 'La consultazione pubblica sulle alternative si è chiusa in ottobre.';
    const rememberSuperseded = vi.fn();
    const generate = vi.fn();
    const screen = vi.fn(async () => JSON.stringify({ attualita: { verdetto: 'superata', motivo: 'consultazione chiusa', citazione: passage } }));
    Object.assign(world.deps.article, {
      candidates: async () => [{ slug: 'chiusa', path: '/articoli-frontaliere/chiusa', views: 9 }],
      fetchSource: async () => ({ title: 'A', text: passage, publishedAt: '2026-10-09' }),
      generate, screen, rememberSuperseded,
    });
    try {
      const result = await run(world, { only: 'article' });
      expect(result.ok).toBe(false);
      expect(screen).toHaveBeenCalledTimes(1);
      expect(generate).not.toHaveBeenCalled();
      expect(rememberSuperseded).toHaveBeenCalledExactlyOnceWith([
        { slug: 'chiusa', motivo: 'notizia superata: consultazione chiusa' },
      ], '2026-12-17');
    } finally {
      fs.rmSync(world.dir, { recursive: true, force: true });
    }
  });

  it('a rejected article goes behind the ones not tried yet, and the new rejections are remembered', async () => {
    const world = makeWorld();
    const tried: string[] = [];
    const rememberRejected = vi.fn();
    const rejected = vi.fn(() => ['alfa', 'beta', 'gamma']);
    Object.assign(world.deps.article, {
      candidates: async () => ['alfa', 'beta', 'gamma', 'delta', 'epsilon'].map((slug) => ({ slug, path: `/articoli-frontaliere/${slug}`, views: 9 })),
      fetchSource: async (pick: { slug: string }) => {
        tried.push(pick.slug);
        return { title: 'A', text: 'Una regola che vale ancora oggi per tutti i frontalieri.', publishedAt: '2026-10-09' };
      },
      generate: async () => 'non è un copione',
      rejected, rememberRejected,
    });
    try {
      const result = await run(world, { only: 'article' });
      expect(result.ok).toBe(false);
      expect(rejected).toHaveBeenCalledWith('2026-12-17');
      expect(tried).toEqual(['delta', 'epsilon', 'alfa']);
      expect(rememberRejected).toHaveBeenCalledExactlyOnceWith(
        ['delta', 'epsilon', 'alfa'].map((slug) => ({ slug, motivo: expect.any(String) })), '2026-12-17');
    } finally {
      fs.rmSync(world.dir, { recursive: true, force: true });
    }
  });

  it('keeps the rejected articles for seven days, in a file of their own', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explainer-rejected-'));
    const today = '2026-12-17';
    const { article } = createDeps({ day: addDays(today, -1), outRoot: dir, root: dir, log: () => {} });
    try {
      article.rememberRejected([{ slug: 'vecchio', motivo: 'm' }], addDays(today, -8));
      article.rememberRejected([{ slug: 'al-limite', motivo: 'm' }], addDays(today, -7));
      article.rememberRejected([{ slug: 'nuovo', motivo: 'm' }], today);
      expect(article.rejected(today)).toEqual(['al-limite', 'nuovo']);
      expect(article.superseded(today)).toEqual([]);
      expect(fs.readdirSync(path.join(dir, 'data', 'social-explainer'))).toEqual(['rejected-articles.json']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the live run has the model to ask', () => {
    const { article } = createDeps({ day: '2026-12-16', outRoot: os.tmpdir(), root: os.tmpdir(), log: () => {} });
    expect(article.screen).toBeTypeOf('function');
  });

  it('reads, updates and prunes the versioned file in the injected root', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explainer-superseded-'));
    const today = '2026-12-17';
    const log = vi.fn();
    const { article } = createDeps({ day: addDays(today, -1), outRoot: dir, root: dir, log });
    const file = path.join(dir, 'data', 'social-explainer', 'superseded-articles.json');
    try {
      expect(article.superseded(today)).toEqual([]);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('ENOENT'));
      article.rememberSuperseded([{ slug: 'old', motivo: 'scaduta' }], addDays(today, -31));
      article.rememberSuperseded([
        { slug: 'zeta', motivo: 'al limite' }, { slug: 'beta', motivo: 'prima revisione' },
      ], addDays(today, -30));
      expect(article.superseded(today)).toEqual(['beta', 'zeta']);
      article.rememberSuperseded([{ slug: 'beta', motivo: 'nuova revisione' }, { slug: 'alfa', motivo: 'scaduta' }], today);
      const raw = fs.readFileSync(file, 'utf8');
      const articles = {
        alfa: { day: today, motivo: 'scaduta' },
        beta: { day: today, motivo: 'nuova revisione' },
        zeta: { day: addDays(today, -30), motivo: 'al limite' },
      };
      expect(raw).toBe(`${JSON.stringify({ schemaVersion: 1, articles }, null, 2)}\n`);
      fs.writeFileSync(file, '{');
      log.mockClear();
      expect(article.superseded(today)).toEqual([]);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('superseded-articles.json non disponibile'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a live run queues one video on both platforms', () => {
  it('hands the kit the SAME environment the voice guard checked (SOCIAL_EXPLAINER_VOICE_PROVIDER=supertonic)', async () => {
    const world = makeWorld();
    const env = { SOCIAL_EXPLAINER_VOICE_PROVIDER: 'supertonic' };
    (world.deps as Record<string, unknown>).env = env;
    expect((await run(world)).ok).toBe(true);
    expect(world.buildExplainer).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ env }));
  });

  it('builds the job video once and queues the SAME video on Instagram and TikTok', async () => {
    const world = makeWorld();
    const result = await run(world);
    expect(result.ok).toBe(true);
    expect(world.buildExplainer).toHaveBeenCalledTimes(1);
    expect(world.uploads.sort()).toEqual(['instagram/job-2026-12-16.mp4', 'tiktok/job-2026-12-16.mp4']);
    for (const channel of ['instagram', 'tiktok']) {
      const [entry] = loadQueue(world.files[channel]).pending;
      expect(entry).toMatchObject({ id: 'job-2026-12-16', channel, kind: 'job' });
      expect(entry.video.creativeVariant).toBe('explainer-v1');
      expect(entry.ledgerEntries).toHaveLength(5);
      expect(entry.ledgerEntries[0].creativeVariant).toBe('explainer-v1');
    }
    expect(world.alarm.resolve).toHaveBeenCalledWith({ title: ALARM_TITLE });
    expect(world.alarm.raise).not.toHaveBeenCalled();
  });

  describe('every video also as a story (SOCIAL_STORY_MODE)', () => {
    const queued = (world: ReturnType<typeof makeWorld>) => ['instagram', 'tiktok'].map((c) => loadQueue(world.files[c]).pending[0]);

    it('off (the default): no story field in the queue nor in the record', async () => {
      const world = makeWorld();
      await run(world);
      for (const entry of queued(world)) expect(entry).not.toHaveProperty('story');
      expect(world.manifests.get('job-2026-12-16')).not.toHaveProperty('story');
    });

    it('dry: the record says story, the queue entry does not', async () => {
      const world = makeWorld();
      (world.deps as any).storyMode = 'dry';
      await run(world);
      expect(world.manifests.get('job-2026-12-16').story).toBe(true);
      for (const entry of queued(world)) expect(entry).not.toHaveProperty('story');
    });

    it('live: the record and both queue entries say story, and the queue stays readable as before', async () => {
      const world = makeWorld();
      (world.deps as any).storyMode = 'live';
      await run(world);
      expect(world.manifests.get('job-2026-12-16').story).toBe(true);
      for (const entry of queued(world)) {
        expect(entry.story).toBe(true);
        expect(entry).toMatchObject({ id: 'job-2026-12-16', kind: 'job', video: { creativeVariant: 'explainer-v1' } });
      }
    });

    it('a recovered platform gets the story field from the live switch, on the same video', async () => {
      const world = makeWorld();
      (world.deps as any).storyMode = 'live';
      await run(world);
      fs.writeFileSync(world.files.tiktok, JSON.stringify({ schemaVersion: 1, pending: [] }));
      await run(world);
      expect(world.built).toHaveLength(1);
      expect(loadQueue(world.files.tiktok).pending[0].story).toBe(true);
    });

    it('a video longer than a story fails with the switch on, and never when it is off', async () => {
      const long = makeWorld();
      (long.deps as any).storyMode = 'dry';
      long.buildExplainer.mockImplementation(async (_s: unknown, { outDir }: { outDir: string }) => kitResult(outDir, { durationMs: 59500 }));
      const result = await run(long);
      expect(result.ok).toBe(false);
      expect(result.results[0].reason).toMatch(/oltre i 58 s di una storia/);
      expect(loadQueue(long.files.instagram).pending).toHaveLength(0);

      const off = makeWorld();
      off.buildExplainer.mockImplementation(async (_s: unknown, { outDir }: { outDir: string }) => kitResult(outDir, { durationMs: 59500 }));
      expect((await run(off)).ok).toBe(true);
    });
  });

  it('the traceability of the video, with the AI disclosure, lands in the queue, the ledger and the record', async () => {
    const world = makeWorld();
    world.buildExplainer.mockImplementation(async (_s: unknown, { outDir }: { outDir: string }) => kitResult(outDir, {
      kitVersion: '1.2.0', voiceDirection: { version: 'regia-2', style: 'calma' }, hookMotif: 'queue', hookType: 'quiz',
      checksSummary: { ok: true, total: 2, blockingFailed: [], advisoryFailed: [] },
    }));
    await run(world);
    const record = world.manifests.get('job-2026-12-16');
    expect(record.trace).toMatchObject({ kitVersion: '1.2.0', voiceId: 'M1', voiceDirection: 'regia-2/calma', hookMotif: 'queue', hookType: 'quiz', qaOutcome: 'ok · 2/2 superati', aiDisclosureInVideo: true });
    expect(record.aiDisclosureInVideo).toBe(true);
    for (const channel of ['instagram', 'tiktok']) {
      const [entry] = loadQueue(world.files[channel]).pending;
      expect(entry.video.explainer).toMatchObject({ kitVersion: '1.2.0', voiceId: 'M1' });
      expect(entry.ledgerEntries[0]).toMatchObject({ kitVersion: '1.2.0', voiceId: 'M1', hookMotif: 'queue', aiDisclosureInVideo: true });
      expect(entry.aiDisclosureInVideo).toBe(true);
    }
  });

  describe('the voice guard: no fixture voice ever reaches the queue', () => {
    const queuedCount = (world: ReturnType<typeof makeWorld>) => ['instagram', 'tiktok'].reduce((n, c) => n + loadQueue(world.files[c]).pending.length, 0);

    for (const provider of [undefined, '', 'fixture']) {
      for (const mode of ['live', 'dry'] as const) {
        it(`level 1: provider ${JSON.stringify(provider)} in a ${mode} run builds nothing and reports the error`, async () => {
          const world = makeWorld();
          world.deps.voice = { provider, allowFixture: false };
          const result = await run(world, mode === 'dry' ? { dryRun: true, mode: 'dry' } : {});
          expect(result.ok).toBe(false);
          expect(result.results[0].reason).toMatch(/^voce: SOCIAL_EXPLAINER_VOICE_PROVIDER/);
          expect(world.buildExplainer).not.toHaveBeenCalled();
          expect(world.uploads).toEqual([]);
          expect(queuedCount(world)).toBe(0);
          // the same road as every other error: a live run raises the alarm
          if (mode === 'live') expect(world.alarm.raise).toHaveBeenCalled();
        });
      }
    }

    it('level 1: the fixture voice is possible only with the explicit option, and never live', async () => {
      const proof = makeWorld();
      proof.deps.voice = { provider: 'fixture', allowFixture: true };
      proof.buildExplainer.mockImplementation(async (_s: unknown, { outDir }: { outDir: string }) => kitResult(outDir, { voice: { provider: 'fixture', id: 'fixture' }, aiDisclosureInVideo: false, qa: { ok: true, checks: [] } }));
      const dry = await run(proof, { dryRun: true, mode: 'dry' });
      expect(dry.ok).toBe(true);
      expect(proof.buildExplainer).toHaveBeenCalledTimes(1);

      const live = makeWorld();
      live.deps.voice = { provider: 'fixture', allowFixture: true };
      const result = await run(live);
      expect(result.ok).toBe(false);
      expect(result.results[0].reason).toMatch(/--allow-fixture-voice/);
      expect(live.buildExplainer).not.toHaveBeenCalled();
      expect(queuedCount(live)).toBe(0);
    });

    it('level 1 runs before the script: no model is called for a run that cannot be built', async () => {
      const world = makeWorld();
      world.deps.voice = { provider: undefined, allowFixture: false };
      const generate = vi.fn(async () => '{}');
      world.deps.article.generate = generate;
      await run(world, { only: 'article' });
      expect(generate).not.toHaveBeenCalled();
    });

    const refuse = async (result: Record<string, unknown>, reason: RegExp) => {
      const world = makeWorld();
      world.buildExplainer.mockImplementation(async (_s: unknown, { outDir }: { outDir: string }) => kitResult(outDir, result));
      const out = await run(world);
      expect(out.ok).toBe(false);
      expect(out.results[0].reason).toMatch(reason);
      expect(world.uploads).toEqual([]);
      expect(queuedCount(world)).toBe(0);
      expect(world.manifests.size).toBe(0);
      expect(world.alarm.raise).toHaveBeenCalled();
    };

    it('the entry point: the provider comes from the environment, the fixture option only from the command line, and never with SOCIAL_EXPLAINER_LIVE=true', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explainer-deps-'));
      const deps = (env: Record<string, string>, allowFixtureVoice = false) => createDeps({ day: '2026-12-16', outRoot: dir, env, root: dir, allowFixtureVoice, log: () => {} }).voice;
      expect(deps({})).toEqual({ provider: '', allowFixture: false, live: false });
      expect(deps({ SOCIAL_EXPLAINER_VOICE_PROVIDER: ' Supertonic ', SOCIAL_EXPLAINER_LIVE: 'true' })).toEqual({ provider: 'supertonic', allowFixture: false, live: true });
      expect(parseArgs([]).allowFixtureVoice).toBe(false);
      expect(parseArgs(['--allow-fixture-voice']).allowFixtureVoice).toBe(true);
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const code = await main(['--allow-fixture-voice'], { SOCIAL_EXPLAINER_MODE: 'live', SOCIAL_EXPLAINER_LIVE: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch' } as never);
      expect(code).toBe(1);
      expect(errors.mock.calls.flat().join(' ')).toMatch(/--allow-fixture-voice è rifiutato con SOCIAL_EXPLAINER_LIVE=true/);
      errors.mockRestore();
    });

    it('level 2: a result with the fixture provider, or the fixture voice id, is refused before the upload', async () => {
      await refuse({ voice: { provider: 'fixture', id: 'fixture' } }, /segnale sintetico/);
      await refuse({ voice: 'fixture' }, /segnale sintetico/);
      await refuse({ voice: { provider: 'supertonic', id: 'fixture' } }, /segnale sintetico/);
    });

    it('level 2: a result whose checks hold no passed re-transcription is refused (missing, skipped or failed)', async () => {
      await refuse({ qa: { ok: true, checks: [{ name: 'lufs', ok: true }] } }, /non contengono la ritrascrizione/);
      await refuse({ qa: undefined }, /non contengono la ritrascrizione/);
      await refuse({ qa: { ok: true, checks: [{ name: 'ritrascrizione', ok: true, advisory: true, skipped: true, detail: 'non eseguita' }] } }, /ritrascrizione non è superata \(saltata\)/);
      await refuse({ qa: { ok: true, checks: [{ name: 'ritrascrizione', ok: false, detail: '40%' }] } }, /ritrascrizione non è superata \(fallita\)/);
      await refuse({ checksSummary: { ok: false, total: 2, blockingFailed: ['lufs'], advisoryFailed: [] } }, /controlli bloccanti falliti: lufs/);
    });

    it('level 2: a result without aiDisclosureInVideo: true is refused', async () => {
      await refuse({ aiDisclosureInVideo: false }, /aiDisclosureInVideo/);
      await refuse({ aiDisclosureInVideo: undefined }, /aiDisclosureInVideo/);
    });

    it('Cedar con off conserva la prova di assenza e le didascalie senza nota nel dry e nella coda', async () => {
      const world = makeWorld();
      world.deps.env.SOCIAL_AI_LABEL_MODE = 'off';
      world.deps.voice.provider = 'openai-realtime';
      world.buildExplainer.mockImplementation(async (_s: unknown, { outDir }: { outDir: string }) => kitResult(outDir, {
        voice: { provider: 'openai-realtime', id: 'cedar' }, aiDisclosureInVideo: false,
      }));
      const dry = await run(world, { dryRun: true });
      expect(dry.ok).toBe(true);
      expect(world.uploads).toEqual([]);
      expect(Object.keys(world.saved[0].captions).sort()).toEqual(['instagram', 'tiktok']);
      for (const caption of Object.values(world.saved[0].captions)) expect(caption).not.toContain('Voce sintetica.');
      expect((await run(world)).ok).toBe(true);
      expect(world.saved.at(-1)).not.toHaveProperty('captions');
      expect(world.manifests.get('job-2026-12-16').trace.voiceProvider).toBe('openai-realtime');
      for (const channel of ['instagram', 'tiktok']) {
        const entry = loadQueue(world.files[channel]).pending[0];
        expect(entry.aiDisclosureInVideo).toBe(false);
        expect(entry.caption).not.toContain('Voce sintetica.');
      }
      world.deps.env.SOCIAL_AI_LABEL_MODE = 'on';
      world.buildExplainer.mockClear();
      fs.writeFileSync(world.files.tiktok, JSON.stringify({ schemaVersion: 1, pending: [] }));
      expect((await run(world)).results[0]).toMatchObject({ status: 'queued', channels: ['tiktok'] });
      expect(world.buildExplainer).not.toHaveBeenCalled();
      expect(loadQueue(world.files.tiktok).pending[0].caption).not.toContain('Voce sintetica.');
    });

    it('con off e fallback Supertonic la riga e la nota sono richieste', async () => {
      const world = makeWorld();
      world.deps.env.SOCIAL_AI_LABEL_MODE = 'off';
      world.deps.voice.provider = 'openai-realtime';
      expect((await run(world)).ok).toBe(true);
      const manifest = world.manifests.get('job-2026-12-16');
      expect(manifest.aiDisclosureInVideo).toBe(true);
      expect(manifest.trace.voiceProvider).toBe('supertonic');
      expect(loadQueue(world.files.instagram).pending[0].caption).toContain('Voce sintetica.');
    });

    it('a good result goes through and carries aiDisclosureInVideo in the queue entry and the record', async () => {
      const world = makeWorld();
      const out = await run(world);
      expect(out.ok).toBe(true);
      for (const channel of ['instagram', 'tiktok']) expect(loadQueue(world.files[channel]).pending[0].aiDisclosureInVideo).toBe(true);
      expect(world.manifests.get('job-2026-12-16').aiDisclosureInVideo).toBe(true);
    });
  });

  it('an article video keeps the verdicts of the meaning check in the proof artifact and in the record of the slot', async () => {
    const prompt = fs.readFileSync(new URL('../scripts/lib/social-explainer-article-prompt.md', import.meta.url), 'utf8');
    const text = /FONTE DELL'ESEMPIO:\n([\s\S]*?)\n\nCOPIONE DELL'ESEMPIO:/.exec(prompt)![1];
    const raw = /COPIONE DELL'ESEMPIO:\n([\s\S]*)$/.exec(prompt)![1];
    const passage = text.split(/\n+/).find((l) => l.length > 40)!.slice(0, 90);
    const world = makeWorld();
    world.deps.article.fetchSource = async () => ({ title: 'Bonus bici', text });
    world.deps.article.generate = async () => raw;
    world.deps.article.verify = async (messages: { content: string }[]) => {
      const user = messages[1].content;
      const claims = [...user.matchAll(/^\s*\[(\d+)\] \((?:voce|card)\)/gm)].map((m) => Number(m[1]));
      return JSON.stringify({
        affermazioni: claims.map((n) => ({ n, verdetto: 'sostenuta', citazione: passage, correzione: '' })),
        ganci: [0, 1, 2].map((g) => ({ g, verdetto: 'sostenuta', citazione: passage, concretezza: 1, posta: 1, sorpresa: 1 })),
        // the reviewer is told today's date and answers on the currency of the article
        attualita: { verdetto: 'attuale', motivo: 'la regola vale ancora', citazione: passage },
      });
    };
    const result = await run(world, { only: 'article' });
    expect(result.results[0]).toMatchObject({ status: 'queued' });
    const artifact = world.saved.at(-1);
    expect(artifact.meaning.freshness).toMatchObject({ verdetto: 'attuale' });
    expect(artifact.meaning.claims.length).toBeGreaterThan(8);
    expect(artifact.meaning.claims.every((c: { verdetto: string }) => c.verdetto === 'sostenuta')).toBe(true);
    expect(world.manifests.get('article-2026-12-16').meaning.modelCalls).toBe(2);
  });

  it('an article whose meaning check cannot run produces no video and raises the alarm', async () => {
    const world = makeWorld();
    const result = await run(world, { only: 'article' });
    expect(result.results[0]).toMatchObject({ status: 'failed' });
    expect(world.buildExplainer).not.toHaveBeenCalled();
    expect(world.alarm.raise).toHaveBeenCalled();
  });

  it('the recovery pass is idempotent: a second run builds, uploads and queues nothing', async () => {
    const world = makeWorld();
    await run(world);
    world.buildExplainer.mockClear();
    world.uploads.length = 0;
    const before = fs.readFileSync(world.files.instagram, 'utf8');
    const again = await run(world);
    expect(again.results[0].status).toBe('skipped');
    expect(world.buildExplainer).not.toHaveBeenCalled();
    expect(world.uploads).toEqual([]);
    expect(fs.readFileSync(world.files.instagram, 'utf8')).toBe(before);
  });

  // 2026-12-23, run 51404495566: 126 words of long roles came out at 60.7 s and no video was published.
  it('builds a job video that is too long once more, with the words that fit its measured length', async () => {
    const world = makeWorld();
    const said: number[] = [];
    const tooLong = (value: number) => Object.assign(new Error(`controlli bloccanti falliti: durata ${value} s`), {
      qa: { checks: [{ name: 'durata', ok: false, advisory: false, value }, { name: 'lufs', ok: true }] },
    });
    const kit = await world.deps.loadKit();
    world.deps.loadKit = async () => ({
      ...kit,
      buildExplainer: vi.fn(async (script: { scenes: { say: string }[] }, opts: { outDir: string }) => {
        said.push(script.scenes.reduce((sum, scene) => sum + scene.say.split(/\s+/u).length, 0));
        if (said.length === 1) throw tooLong(62);
        return kit.buildExplainer(script, opts);
      }),
    });
    const result = await run(world, { only: 'job' });
    expect(result.results.map((r: { status: string }) => r.status)).toEqual(['queued']);
    expect(said).toHaveLength(2);
    expect(said[1]).toBeLessThan(said[0]);
  });

  it('builds again when the video passes the kit but is too long for a story', async () => {
    const world = makeWorld();
    const kit = await world.deps.loadKit();
    let builds = 0;
    world.deps.loadKit = async () => ({
      ...kit,
      buildExplainer: vi.fn(async (script: unknown, opts: { outDir: string }) => {
        builds += 1;
        const video = await kit.buildExplainer(script, opts);
        return builds === 1 ? { ...video, durationMs: 58_500 } : video;
      }),
    });
    (world.deps as { storyMode?: string }).storyMode = 'live';
    const result = await run(world, { only: 'job' });
    expect(result.results.map((r: { status: string }) => r.status)).toEqual(['queued']);
    expect(builds).toBe(2);
  });

  it('does not build again when something else than the length failed', async () => {
    const world = makeWorld();
    const buildExplainer = vi.fn(async () => {
      throw Object.assign(new Error('controlli bloccanti falliti'), {
        qa: { checks: [{ name: 'durata', ok: false, value: 62 }, { name: 'lufs', ok: false }] },
      });
    });
    const kit = await world.deps.loadKit();
    world.deps.loadKit = async () => ({ ...kit, buildExplainer });
    const result = await run(world, { only: 'job' });
    expect(result.results.map((r: { status: string }) => r.status)).toEqual(['failed']);
    expect(buildExplainer).toHaveBeenCalledTimes(1);
  });

  it('a queued video the publisher will never post is replaced by one without the repeated job', async () => {
    const world = makeWorld();
    await run(world, { only: 'job' });
    const first = loadQueue(world.files.instagram).pending[0] as { ledgerEntries: { id: string; kind: string }[] };
    const repeated = first.ledgerEntries[1];
    for (const channel of ['instagram', 'tiktok']) world.ledgers[channel].posted.push({ id: repeated.id, kind: repeated.kind, day: '2026-11-01', ts: '2026-11-01T10:00:00Z' });
    const builds = world.buildExplainer.mock.calls.length;
    const result = await run(world, { only: 'job' });
    expect(result.results.map((r: { status: string }) => r.status)).toEqual(['queued']);
    expect(world.buildExplainer.mock.calls.length).toBe(builds + 1);
    const pending = loadQueue(world.files.instagram).pending as { ledgerEntries: { id: string }[] }[];
    expect(pending).toHaveLength(1);
    expect(pending[0].ledgerEntries.map((e) => e.id)).not.toContain(repeated.id);
  });

  it.each(['with', 'without'])('never builds a second, different video when one channel already has the slot (%s the saved one)', async (saved) => {
    const world = makeWorld();
    await run(world, { only: 'job' });
    if (saved === 'without') world.deps.manifest.load = () => null;
    const first = loadQueue(world.files.instagram).pending[0] as { ledgerEntries: { id: string; kind: string }[] };
    const repeated = first.ledgerEntries[1];
    // TikTok keeps its queued video; only Instagram would refuse it
    world.ledgers.instagram.posted.push({ id: repeated.id, kind: repeated.kind, day: '2026-11-01', ts: '2026-11-01T10:00:00Z' });
    const builds = world.buildExplainer.mock.calls.length;
    const result = await run(world, { only: 'job' });
    expect(result.results.map((r: { status: string }) => r.status)).toEqual(['skipped']);
    expect(world.buildExplainer.mock.calls.length).toBe(builds);
    expect(loadQueue(world.files.tiktok).pending).toHaveLength(1);
  });

  it('a published slot is not rebuilt either', async () => {
    const world = makeWorld();
    for (const channel of ['instagram', 'tiktok']) world.ledgers[channel].posted.push({ id: 'job-1', kind: 'job', day: '2026-12-16', queueId: 'job-2026-12-16' });
    const result = await run(world);
    expect(result.results[0]).toMatchObject({ status: 'skipped' });
    expect(world.buildExplainer).not.toHaveBeenCalled();
  });

  it('the recovery pass fills only the platform that is missing', async () => {
    const world = makeWorld();
    await run(world);
    fs.writeFileSync(world.files.tiktok, JSON.stringify({ schemaVersion: 1, pending: [] }));
    const again = await run(world);
    expect(again.results[0], JSON.stringify(again.results[0].reason)).toMatchObject({ status: 'queued', channels: ['tiktok'] });
    expect(loadQueue(world.files.tiktok).pending).toHaveLength(1);
  });

  it('a missing platform gets THE SAME video: same url, same sha, same script, nothing rebuilt', async () => {
    const world = makeWorld();
    await run(world);
    const first = loadQueue(world.files.instagram).pending[0];
    // TikTok lost its entry; the other platform already published: its queue entry is gone, only the ledger remains
    fs.writeFileSync(world.files.tiktok, JSON.stringify({ schemaVersion: 1, pending: [] }));
    world.ledgers.instagram.posted.push({ id: 'job-1', kind: 'job', day: '2026-12-16', queueId: 'job-2026-12-16' });
    fs.writeFileSync(world.files.instagram, JSON.stringify({ schemaVersion: 1, pending: [] }));
    world.buildExplainer.mockClear();
    world.uploads.length = 0;
    const again = await run(world);
    expect(again.results[0]).toMatchObject({ status: 'queued', channels: ['tiktok'], reused: true });
    expect(world.buildExplainer).not.toHaveBeenCalled();
    expect(world.uploads).toEqual([]);
    const [entry] = loadQueue(world.files.tiktok).pending;
    expect(entry.video.sha256).toBe(first.video.sha256);
    expect(entry.video.bytes).toBe(first.video.bytes);
    expect(entry.video.url).toBe(world.manifests.get('job-2026-12-16').urls.tiktok.video);
    expect(entry.ledgerEntries.map((e: { id: string }) => e.id)).toEqual(first.ledgerEntries.map((e: { id: string }) => e.id));
    expect(entry.caption).toContain(first.caption.split('\n')[0]);
  });

  it('a run that dies between the two uploads is completed from the record, not rebuilt', async () => {
    const world = makeWorld();
    const realUpload = world.deps.uploadVideo;
    let calls = 0;
    world.deps.uploadVideo = async (...args: Parameters<typeof realUpload>) => { calls += 1; if (calls === 2) throw new Error('r2 down'); return realUpload(...args); };
    const broken = await run(world);
    expect(broken.results[0]).toMatchObject({ status: 'failed' });
    expect(world.buildExplainer).toHaveBeenCalledTimes(1);
    world.deps.uploadVideo = realUpload;
    const fixed = await run(world);
    expect(fixed.results[0]).toMatchObject({ status: 'queued', reused: true });
    expect(world.buildExplainer).toHaveBeenCalledTimes(1);
    expect(loadQueue(world.files.instagram).pending[0].video.sha256).toBe('b'.repeat(64));
    expect(loadQueue(world.files.tiktok).pending[0].video.sha256).toBe('b'.repeat(64));
  });

  describe('partial failures: one platform, one source, one ceiling', () => {
    const queued = (world: ReturnType<typeof makeWorld>, channel: string) => loadQueue(world.files[channel]).pending;
    const failing = (world: ReturnType<typeof makeWorld>, channel: string) => {
      const real = world.deps.enqueue;
      let armed = true;
      world.deps.enqueue = (c: string, entry: object, now: number) => { if (armed && c === channel) { armed = false; throw new Error(`${channel} queue is read-only`); } return real(c, entry, now); };
    };

    for (const [broken, other] of [['tiktok', 'instagram'], ['instagram', 'tiktok']] as const) {
      it(`the record is written but the ${broken} queue fails: the recovery reuses the same video and completes only ${broken}`, async () => {
        const world = makeWorld();
        failing(world, broken);
        const first = await run(world);
        expect(first.results[0]).toMatchObject({ status: 'failed' });
        expect(first.results[0].reason).toMatch(/coda/);
        expect(world.alarm.raise).toHaveBeenCalledTimes(1);
        // the record exists, with the urls of what was already uploaded
        expect(Object.keys(world.manifests.get('job-2026-12-16').urls).length).toBeGreaterThan(0);
        const uploadsBefore = world.uploads.length;
        const otherBefore = JSON.stringify(queued(world, other));

        const second = await run(world);
        expect(second.results[0]).toMatchObject({ status: 'queued', reused: true });
        expect(world.buildExplainer).toHaveBeenCalledTimes(1);          // the same video: never rebuilt
        expect(world.uploads.length).toBeLessThanOrEqual(uploadsBefore + 1);
        expect(queued(world, broken)).toHaveLength(1);                  // completed
        expect(queued(world, other)).toHaveLength(1);                   // no twin
        // what the other platform already held is untouched (instagram is queued first: tiktok has nothing yet when instagram fails)
        if (otherBefore !== '[]') expect(JSON.stringify(queued(world, other))).toBe(otherBefore);
        expect(queued(world, broken)[0].video.sha256).toBe('b'.repeat(64));
        expect(queued(world, other)[0].video.sha256).toBe('b'.repeat(64));
        for (const channel of ['instagram', 'tiktok']) expect(queued(world, channel)[0].ledgerEntries).toHaveLength(5);
        // and a third run has nothing left to do
        const third = await run(world);
        expect(third.results[0]).toMatchObject({ status: 'skipped' });
        expect(queued(world, 'instagram')).toHaveLength(1);
        expect(queued(world, 'tiktok')).toHaveLength(1);
      });
    }

    it('a source that answers 200 with malformed JSON fails the article only: the job of the day goes on', async () => {
      const world = makeWorld();
      world.deps.article.fetchSource = fetchArticleSource;
      const generate = vi.fn(async () => '{}');
      world.deps.article.generate = generate;
      vi.stubGlobal('fetch', vi.fn(async () => new Response('{"title": "Bonus", "body": <html>', { status: 200, headers: { 'content-type': 'application/json' } })));
      try {
        const result = await run(world, { only: 'article,job' });
        const byKind = Object.fromEntries(result.results.map((r: { kind: string }) => [r.kind, r]));
        expect(byKind.article).toMatchObject({ status: 'failed' });
        expect(byKind.article.reason).toMatch(/testo leggibile/);
        expect(byKind.job).toMatchObject({ status: 'queued' });
        expect(generate).not.toHaveBeenCalled();
        expect(world.alarm.raise).toHaveBeenCalledTimes(1);
        expect(queued(world, 'instagram').map((e: { kind: string }) => e.kind)).toEqual(['job']);
        expect(queued(world, 'tiktok').map((e: { kind: string }) => e.kind)).toEqual(['job']);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    const exampleArticle = () => {
      const prompt = fs.readFileSync(new URL('../scripts/lib/social-explainer-article-prompt.md', import.meta.url), 'utf8');
      return { text: /FONTE DELL'ESEMPIO:\n([\s\S]*?)\n\nCOPIONE DELL'ESEMPIO:/.exec(prompt)![1], raw: /COPIONE DELL'ESEMPIO:\n([\s\S]*)$/.exec(prompt)![1] };
    };

    it('the ceiling of model calls reached while WRITING: no further call, the article fails, the job goes on', async () => {
      const world = makeWorld();
      const generate = vi.fn(async () => '{"non": "un copione"}');
      const verify = vi.fn(async () => '{}');
      Object.assign(world.deps.article, { generate, verify, maxModelCalls: 2 });
      const result = await run(world, { only: 'article,job' });
      const byKind = Object.fromEntries(result.results.map((r: { kind: string }) => [r.kind, r]));
      expect(generate).toHaveBeenCalledTimes(2);
      expect(verify).not.toHaveBeenCalled();
      expect(byKind.article).toMatchObject({ status: 'failed' });
      expect(byKind.article.reason).toMatch(/tetto di invocazioni del modello raggiunto \(2\)/);
      expect(byKind.job).toMatchObject({ status: 'queued' });
      expect(world.buildExplainer).toHaveBeenCalledTimes(1); // only the job's video
      expect(queued(world, 'instagram').map((e: { kind: string }) => e.kind)).toEqual(['job']);
    });

    it('the ceiling reached during the MEANING CHECK: no further call, no video from the article, the job goes on', async () => {
      const { text, raw } = exampleArticle();
      const world = makeWorld();
      world.deps.article.fetchSource = async () => ({ title: 'Bonus bici', text });
      const generate = vi.fn(async () => raw);
      const verify = vi.fn(async () => 'non è JSON'); // an invalid reply: one retry is allowed, the ceiling forbids it
      Object.assign(world.deps.article, { generate, verify, maxModelCalls: 2 });
      const result = await run(world, { only: 'article,job' });
      const byKind = Object.fromEntries(result.results.map((r: { kind: string }) => [r.kind, r]));
      expect(generate).toHaveBeenCalledTimes(1);
      expect(verify).toHaveBeenCalledTimes(1);
      expect(byKind.article).toMatchObject({ status: 'failed' });
      expect(byKind.article.reason).toMatch(/tetto di invocazioni del modello raggiunto \(2\)/);
      expect(byKind.job).toMatchObject({ status: 'queued' });
      expect(world.buildExplainer).toHaveBeenCalledTimes(1);
      expect(queued(world, 'tiktok').map((e: { kind: string }) => e.kind)).toEqual(['job']);
    });
  });

  describe('the article script is written while the video of the other content is built', () => {
    const prompt = () => fs.readFileSync(new URL('../scripts/lib/social-explainer-article-prompt.md', import.meta.url), 'utf8');
    const example = () => ({ text: /FONTE DELL'ESEMPIO:\n([\s\S]*?)\n\nCOPIONE DELL'ESEMPIO:/.exec(prompt())![1], raw: /COPIONE DELL'ESEMPIO:\n([\s\S]*)$/.exec(prompt())![1] });
    const passage = (text: string) => text.split(/\n+/).find((l) => l.length > 40)!.slice(0, 90);
    const approve = (text: string) => async (messages: { content: string }[]) => {
      const user = messages[1].content;
      return JSON.stringify({
        affermazioni: [...user.matchAll(/^\s*\[(\d+)\] \((?:voce|card)\)/gm)].map((m) => ({ n: Number(m[1]), verdetto: 'sostenuta', citazione: passage(text), correzione: '' })),
        ganci: [0, 1, 2].map((g) => ({ g, verdetto: 'sostenuta', citazione: passage(text), concretezza: 1, posta: 1, sorpresa: 1 })),
        attualita: { verdetto: 'attuale', motivo: 'ok', citazione: '' },
      });
    };
    /** A world whose article script and kit builds are instrumented: an event log, and how many builds run at once. */
    function instrumented({ writer }: { writer: (events: string[], gates: { jobBuilt: Promise<void> }) => Promise<string> }) {
      const { text, raw } = example();
      const world = makeWorld();
      const events: string[] = [];
      let running = 0;
      let maxRunning = 0;
      let jobBuilt!: () => void;
      const gates = { jobBuilt: new Promise<void>((resolve) => { jobBuilt = resolve; }) };
      world.deps.loadKit = async () => ({
        validateExplainerScript: () => ({ ok: true, errors: [] }),
        synthesizeExplainerVoice: vi.fn(),
        buildExplainer: vi.fn(async (script: { id: string; kind: string }, { outDir }: { outDir: string }) => {
          running += 1; maxRunning = Math.max(maxRunning, running);
          events.push(`build:${script.kind}:start`);
          await new Promise((resolve) => setTimeout(resolve, 20));
          events.push(`build:${script.kind}:end`);
          running -= 1;
          if (script.kind === 'job') jobBuilt();
          return kitResult(outDir);
        }),
      });
      world.deps.article.fetchSource = async () => ({ title: 'Bonus bici', text });
      world.deps.article.generate = async () => { events.push('write:start'); const out = await writer(events, gates); events.push('write:end'); return out; };
      world.deps.article.verify = approve(text);
      return { world, events, raw, text, maxRunning: () => maxRunning };
    }
    const within = <T,>(promise: Promise<T>, ms = 3000) => Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the article script waited for a job video that was never built in parallel')), ms))]);

    it('the model call of the article starts before the job video is done and ends after it: they overlap', async () => {
      const ctx = instrumented({ writer: async (_events, gates) => { await within(gates.jobBuilt); return ctx.raw; } });
      const result = await run(ctx.world, { only: 'article,job' });
      expect(result.results.map((r: { kind: string; status: string }) => `${r.kind}:${r.status}`)).toEqual(['article:queued', 'job:queued']);
      const at = (e: string) => ctx.events.indexOf(e);
      expect(at('write:start')).toBeLessThan(at('build:job:end'));
      expect(at('write:end')).toBeGreaterThan(at('build:job:end'));
      // the kit builds one video at a time (Chrome, ffmpeg and the voice take the CPU): the article's starts after the job's
      expect(at('build:article:start')).toBeGreaterThan(at('build:job:end'));
      expect(ctx.maxRunning()).toBe(1);
    });

    it('the queue order is the planned one — the article first, then the job — although the job was ready first', async () => {
      const ctx = instrumented({ writer: async (_events, gates) => { await within(gates.jobBuilt); return ctx.raw; } });
      await run(ctx.world, { only: 'article,job' });
      for (const channel of ['instagram', 'tiktok']) expect(loadQueue(ctx.world.files[channel]).pending.map((e: { kind: string }) => e.kind)).toEqual(['article', 'job']);
      expect(ctx.world.uploads.map((u: string) => u.split('/')[1])).toEqual(['article-2026-12-16.mp4', 'article-2026-12-16.mp4', 'job-2026-12-16.mp4', 'job-2026-12-16.mp4']);
    });

    it('the article failing does not stop the job, whose video is built meanwhile and queued', async () => {
      const ctx = instrumented({ writer: async (_events, gates) => { await within(gates.jobBuilt); throw new Error('Codex down'); } });
      const result = await run(ctx.world, { only: 'article,job' });
      expect(result.results.map((r: { kind: string; status: string }) => `${r.kind}:${r.status}`)).toEqual(['article:failed', 'job:queued']);
      expect(ctx.events).not.toContain('build:article:start');
      expect(loadQueue(ctx.world.files.instagram).pending.map((e: { kind: string }) => e.kind)).toEqual(['job']);
      expect(ctx.world.alarm.raise).toHaveBeenCalledTimes(1);
    });

    it('the job failing to build does not stop the article', async () => {
      const ctx = instrumented({ writer: async () => ctx.raw });
      const kit = await ctx.world.deps.loadKit();
      const real = kit.buildExplainer;
      ctx.world.deps.loadKit = async () => ({ ...kit, buildExplainer: vi.fn(async (script: { kind: string }, opts: { outDir: string }) => { if (script.kind === 'job') throw new Error('chrome did not start'); return real(script, opts); }) });
      const result = await run(ctx.world, { only: 'article,job' });
      expect(result.results.map((r: { kind: string; status: string }) => `${r.kind}:${r.status}`)).toEqual(['article:queued', 'job:failed']);
      expect(loadQueue(ctx.world.files.tiktok).pending.map((e: { kind: string }) => e.kind)).toEqual(['article']);
    });

    it('something nobody planned for in one content is that content\'s failure, never the run\'s', async () => {
      const ctx = instrumented({ writer: async () => ctx.raw });
      const realLedger = ctx.world.deps.ledger;
      let calls = 0;
      ctx.world.deps.ledger = (channel: string) => { calls += 1; if (calls === 1) throw new Error('ledger unreadable'); return realLedger(channel); };
      const result = await run(ctx.world, { only: 'article,job' });
      expect(result.results.map((r: { status: string }) => r.status)).toEqual(['failed', 'queued']);
      expect(result.results[0].reason).toMatch(/imprevisto: ledger unreadable/);
    });

    it('idempotent: a second run of the day builds nothing, uploads nothing and queues nothing', async () => {
      const ctx = instrumented({ writer: async () => ctx.raw });
      await run(ctx.world, { only: 'article,job' });
      const before = fs.readFileSync(ctx.world.files.instagram, 'utf8');
      ctx.events.length = 0;
      ctx.world.uploads.length = 0;
      const again = await run(ctx.world, { only: 'article,job' });
      expect(again.results.map((r: { status: string }) => r.status)).toEqual(['skipped', 'skipped']);
      expect(ctx.events).toEqual([]);
      expect(ctx.world.uploads).toEqual([]);
      expect(fs.readFileSync(ctx.world.files.instagram, 'utf8')).toBe(before);
    });

    it('a dry run overlaps the same way and builds both without queueing', async () => {
      const ctx = instrumented({ writer: async (_events, gates) => { await within(gates.jobBuilt); return ctx.raw; } });
      const result = await run(ctx.world, { only: 'article,job', mode: 'dry' });
      expect(result.results.map((r: { status: string }) => r.status)).toEqual(['built', 'built']);
      expect(loadQueue(ctx.world.files.instagram).pending).toEqual([]);
    });
  });

  it('Monday: border first, then the article, each in its own slot', async () => {
    const world = makeWorld();
    world.deps.article.generate = async () => { throw new Error('model down'); };
    const result = await run(world, { todayIso: '2026-12-14', only: null });
    expect(result.results.map((r: { kind: string }) => r.kind)).toEqual(['border', 'article']);
    expect(result.results[0], JSON.stringify(result.results[0].errors ?? result.results[0].reason)).toMatchObject({ status: 'queued', slotDay: '2026-12-07' });
    expect(loadQueue(world.files.instagram).pending[0].id).toBe('border-2026-12-07');
  });
});

describe('modes: only live queues', () => {
  it.each(['dry', 'off'])('%s builds a proof and uploads/queues nothing', async (mode) => {
    const world = makeWorld();
    const result = await run(world, { mode });
    expect(result.live).toBe(false);
    expect(result.results[0].status).toBe('built');
    expect(world.uploads).toEqual([]);
    expect(fs.existsSync(world.files.instagram)).toBe(false);
    expect(world.alarm.raise).not.toHaveBeenCalled();
  });

  it('a dry_run request wins over live', async () => {
    const world = makeWorld();
    const result = await run(world, { dryRun: true });
    expect(result.live).toBe(false);
    expect(world.uploads).toEqual([]);
  });
});

describe('failures raise one alarm and never fall back to slides', () => {
  it('a video that cannot be built is an error + alarm, nothing queued', async () => {
    const world = makeWorld({ kitFails: true });
    const result = await run(world);
    expect(result.ok).toBe(false);
    expect(result.results[0]).toMatchObject({ status: 'failed' });
    expect(result.results[0].reason).toMatch(/video: chrome did not start/);
    expect(world.alarm.raise).toHaveBeenCalledTimes(1);
    expect(world.alarm.resolve).not.toHaveBeenCalled();
    expect(fs.existsSync(world.files.instagram)).toBe(false);
  });

  it('an article script that cannot be written is an error + alarm', async () => {
    const world = makeWorld({ scriptFails: true });
    const result = await run(world, { only: 'article' });
    expect(result.ok).toBe(false);
    expect(result.results[0].reason).toMatch(/copione/);
    expect(world.alarm.raise).toHaveBeenCalledTimes(1);
  });

  it('missing GA4 data is an error, not a silent skip', async () => {
    const world = makeWorld({ ga: false });
    const result = await run(world, { only: 'article' });
    expect(result.results[0].status).toBe('failed');
    expect(result.results[0].reason).toMatch(/GA4/);
  });

  it('one content failing does not stop the other from being queued', async () => {
    const world = makeWorld({ scriptFails: true });
    const result = await run(world, { only: null, todayIso: '2026-12-17' });
    expect(result.results.map((r: { status: string }) => r.status)).toEqual(['failed', 'queued']);
    expect(loadQueue(world.files.instagram).pending.map((e: { id: string }) => e.id)).toEqual(['job-2026-12-16']);
  });

  it('the alarm uses one stable, deduplicated title', async () => {
    const created: { title: string; exactTitle: boolean }[] = [];
    const alarm = createAlarm({
      env: { GITHUB_REPOSITORY: 'o/r', GITHUB_SERVER_URL: 'https://github.com', GITHUB_RUN_ID: '9' } as never,
      log: () => {},
      load: async () => ({ createGithubIssue: async (args: { title: string; exactTitle: boolean }) => { created.push(args); }, resolveGithubIssue: vi.fn() }),
    });
    await alarm.raise({ results: [{ kind: 'article', slotDay: '2026-12-16', reason: 'copione: x', errors: ['e1'] }] });
    expect(created).toEqual([expect.objectContaining({ title: 'Robot social: video explainer non generato', exactTitle: true })]);
  });

  it('tells the workflow alarm=raised only for an issue really written', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explainer-output-'));
    const output = path.join(dir, 'out');
    const raise = async (persisted: boolean) => createAlarm({
      env: { GITHUB_OUTPUT: output } as never,
      log: () => {},
      load: async () => ({ createGithubIssue: async () => ({ persisted }), resolveGithubIssue: vi.fn() }),
    }).raise({ results: [{ kind: 'job', slotDay: '2026-12-18', reason: 'video: x', errors: [] }] });
    await raise(false);
    expect(fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '').toBe('');
    await raise(true);
    expect(fs.readFileSync(output, 'utf8')).toBe('alarm=raised\n');
  });
});

describe('invocation and kit loading', () => {
  it('a scheduled run under off exits at once; a manual one is only a proof', () => {
    const args = { only: null, date: null, out: null, dryRun: false };
    expect(resolveInvocation({ args, env: { SOCIAL_EXPLAINER_MODE: 'off', GITHUB_EVENT_NAME: 'schedule' } as never, now: Date.parse('2026-12-17T08:20:00Z') })).toMatchObject({ skip: true });
    expect(resolveInvocation({ args, env: { SOCIAL_EXPLAINER_MODE: 'off', GITHUB_EVENT_NAME: 'workflow_dispatch' } as never })).toMatchObject({ skip: false, dryRun: true });
    expect(resolveInvocation({ args, env: { SOCIAL_EXPLAINER_MODE: 'live', GITHUB_EVENT_NAME: 'schedule' } as never, now: Date.parse('2026-12-17T08:20:00Z') })).toMatchObject({ skip: false, dryRun: false, todayIso: '2026-12-17' });
    expect(resolveInvocation({ args: { ...args, dryRun: true }, env: { SOCIAL_EXPLAINER_MODE: 'live' } as never })).toMatchObject({ dryRun: true });
  });

  const marker = 'site-social-video-cadence@2026-12-19T08:25Z';
  it.each([
    ['off', marker, true, true],
    ['dry', marker, false, true],
    ['live', marker, false, false],
    ['off', undefined, false, true],
    ['off', '   ', false, true],
  ])('dispatch with mode=%s loop_clock=%s → skip=%s dryRun=%s', (mode, loopClock, skip, dryRun) => {
    const args = { only: null, date: null, out: null, dryRun: false };
    const env = {
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      SOCIAL_EXPLAINER_MODE: mode,
      DISPATCH_DRY_RUN: 'false',
      ...(loopClock === undefined ? {} : { LOOP_CLOCK: loopClock }),
    };
    expect(resolveInvocation({ args, env })).toMatchObject({ skip, dryRun });
  });

  it('a missing kit says how to install it, instead of a bare import error', async () => {
    await expect(loadVideoKit(path.join(os.tmpdir(), 'no-such-kit-dir'))).rejects.toThrow(/npm ci --prefix scripts\/social-video/);
  });

  it('upsert keeps a border entry and an article entry side by side (different kinds)', () => {
    const mk = (kind: string, day: string) => buildQueueEntry({ channel: 'tiktok', kind, day, caption: 'c', imageUrls: [COVER], video: { ...VIDEO, creativeVariant: 'explainer-v1' }, ledgerEntries: [] });
    let queue = upsertPending({ schemaVersion: 1, pending: [] }, mk('border', '2026-12-07'));
    queue = upsertPending(queue, mk('article', '2026-12-16'));
    expect(queue.pending.map((e: { id: string }) => e.id)).toEqual(['border-2026-12-07', 'article-2026-12-16']);
  });
});

it.each([undefined, 'off', 'ON', 'on'])('enables discovery only for the explicit on RC value: %s', (mode) => {
  const deps = createDeps({ env: { SOCIAL_EXPLAINER_SEARCH_MODE: mode }, day: '2026-12-16', outRoot: os.tmpdir() });
  expect(deps.discovery).toBe(mode === 'on');
  expect(typeof deps.article.topSearchQuery).toBe(mode === 'on' ? 'function' : 'undefined');
});

describe('diagnostica rifiuto kit', () => {
  it('riporta solo campi e motivi consentiti senza render o coda', async () => {
    const world = makeWorld();
    const errors = ['scenes[1].show.items[0].subtitle: niente markup nel testo', 'scenes[2].say: caratteri di controllo non ammessi', 'scenes[2].show.lines[0]: niente markup nel testo', 'segreto arbitrario', 'altro', 'sesto'];
    world.deps.loadKit = async () => ({ buildExplainer: world.buildExplainer, validateExplainerScript: () => ({ ok: false, errors }), synthesizeExplainerVoice: vi.fn() });
    const log = vi.fn();
    const enqueue = vi.spyOn(world.deps, 'enqueue');
    const result = await run(world, { log });
    const output = log.mock.calls.flat().join(' ');
    expect(output).toContain(errors[0]);
    expect(output).toContain(errors[1]);
    expect(output).toContain(errors[2]);
    expect(output).not.toContain('segreto arbitrario');
    expect(output).not.toContain('sesto');
    expect(result.results[0].status).toBe('failed');
    expect(world.buildExplainer).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });
});
