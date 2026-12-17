import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { normalizeInsightRows } from '../scripts/lib/instagram-insights-report.mjs';
import {
  ALARM_TITLE,
  addDays,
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
import { createAlarm, loadVideoKit, resolveInvocation } from '../scripts/post-social-explainer.mjs';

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
  ] };
  const queue = { schemaVersion: 1, pending: [{ id: 'article-2026-12-16', channel: 'tiktok', kind: 'article', day: '2026-12-16', expiresAt: '2026-12-18T00:00:00Z', ledgerEntries: [{ id: 'queued-article', kind: 'article' }] }] };

  it('excludes what either platform posted or queued in the last 30 days, a Reel of the same article included', () => {
    const used = recentSourceIds({ ledgers: [ledger, { schemaVersion: 1, posted: [] }], queues: [queue], kind: 'article', now });
    expect([...used].sort()).toEqual(['old-article', 'queued-article', 'reel-source']);
    expect(used.has('ancient-article')).toBe(false);
    expect(used.has('a-job')).toBe(false);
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
    return { videoPath: path.join(outDir, 'v.mp4'), coverPath: path.join(outDir, 'c.png'), durationMs: 51000, width: 1080, height: 1920, bytes: 1000, sha256: 'b'.repeat(64), voice: 'fixture' };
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

describe('a live run queues one video on both platforms', () => {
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
      long.buildExplainer.mockImplementation(async (_s: unknown, { outDir }: { outDir: string }) => ({ videoPath: path.join(outDir, 'v.mp4'), coverPath: path.join(outDir, 'c.png'), durationMs: 59500, width: 1080, height: 1920, bytes: 1000, sha256: 'b'.repeat(64), voice: 'fixture' }));
      const result = await run(long);
      expect(result.ok).toBe(false);
      expect(result.results[0].reason).toMatch(/oltre i 58 s di una storia/);
      expect(loadQueue(long.files.instagram).pending).toHaveLength(0);

      const off = makeWorld();
      off.buildExplainer.mockImplementation(async (_s: unknown, { outDir }: { outDir: string }) => ({ videoPath: path.join(outDir, 'v.mp4'), coverPath: path.join(outDir, 'c.png'), durationMs: 59500, width: 1080, height: 1920, bytes: 1000, sha256: 'b'.repeat(64), voice: 'fixture' }));
      expect((await run(off)).ok).toBe(true);
    });
  });

  it('the traceability of the video lands in the queue, the ledger and the record, and is null where the kit says nothing', async () => {
    const world = makeWorld();
    world.buildExplainer.mockImplementation(async (_s: unknown, { outDir }: { outDir: string }) => ({
      videoPath: path.join(outDir, 'v.mp4'), coverPath: path.join(outDir, 'c.png'), durationMs: 51000, width: 1080, height: 1920, bytes: 1000, sha256: 'b'.repeat(64),
      voice: { provider: 'supertonic', id: 'M1' }, kitVersion: '1.2.0', qa: { ok: true, checks: [{ name: 'lufs', ok: true }, { name: 'asr', ok: true }] },
    }));
    await run(world);
    const record = world.manifests.get('job-2026-12-16');
    expect(record.trace).toMatchObject({ kitVersion: '1.2.0', voiceId: 'M1', voiceDirection: null, qaOutcome: 'ok · 2/2 bloccanti' });
    for (const channel of ['instagram', 'tiktok']) {
      const [entry] = loadQueue(world.files[channel]).pending;
      expect(entry.video.explainer).toMatchObject({ kitVersion: '1.2.0', voiceId: 'M1' });
      expect(entry.ledgerEntries[0]).toMatchObject({ kitVersion: '1.2.0', voiceId: 'M1', hookMotif: null });
    }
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
      });
    };
    const result = await run(world, { only: 'article' });
    expect(result.results[0]).toMatchObject({ status: 'queued' });
    const artifact = world.saved.at(-1);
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
});

describe('invocation and kit loading', () => {
  it('a scheduled run under off exits at once; a manual one is only a proof', () => {
    const args = { only: null, date: null, out: null, dryRun: false };
    expect(resolveInvocation({ args, env: { SOCIAL_EXPLAINER_MODE: 'off', GITHUB_EVENT_NAME: 'schedule' } as never, now: Date.parse('2026-12-17T08:20:00Z') })).toMatchObject({ skip: true });
    expect(resolveInvocation({ args, env: { SOCIAL_EXPLAINER_MODE: 'off', GITHUB_EVENT_NAME: 'workflow_dispatch' } as never })).toMatchObject({ skip: false, dryRun: true });
    expect(resolveInvocation({ args, env: { SOCIAL_EXPLAINER_MODE: 'live', GITHUB_EVENT_NAME: 'schedule' } as never, now: Date.parse('2026-12-17T08:20:00Z') })).toMatchObject({ skip: false, dryRun: false, todayIso: '2026-12-17' });
    expect(resolveInvocation({ args: { ...args, dryRun: true }, env: { SOCIAL_EXPLAINER_MODE: 'live' } as never })).toMatchObject({ dryRun: true });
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
