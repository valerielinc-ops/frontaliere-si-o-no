// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import YAML from 'yaml';

import { RC_TO_ENV } from '../scripts/load-rc-env.mjs';
import { buildExplainerQueueEntry } from '../scripts/lib/social-explainer-publish.mjs';
import { resolveSocialStoryMode } from '../scripts/lib/social-explainer-mode.mjs';
import { groupPostedLedgerForAutomation } from '../scripts/lib/instagram-community-automation.mjs';
import { buildQueueEntry, parseLedger, SOCIAL_CHANNELS } from '../scripts/lib/social-publish-queue.mjs';
import { SOCIAL_PUBLISH_DAILY_CAPS, socialPublishReservationKey } from '../scripts/lib/social-publish-reservations.mjs';
import { buildSocialRobotDeliverySnapshot } from '../scripts/lib/social-robot-delivery-health.mjs';
import { CHANNELS as READINESS_CHANNELS } from '../scripts/lib/social-readiness.mjs';
import { applyConfirmation, parseConfirmArgs } from '../scripts/social-robot/confirm.mjs';
import {
  MAX_STORIES_PER_DAY,
  MAX_STORY_ATTEMPTS,
  STORY_CHANNEL,
  STORY_RECOVERY_WINDOW_HOURS,
  emptyJournal,
  parseJournal,
  pendingStoryPlans,
  pressedToday,
} from '../scripts/social-robot/lib/cadence.mjs';
import { RobotError } from '../scripts/social-robot/lib/flows.mjs';
import {
  declaresAiDisclosureInVideo,
  parseShareTo,
  resolveStoryMode,
  storyAppeared,
} from '../scripts/social-robot/lib/instagram-story.mjs';
import { ghConfirmDispatcher, gitMainReader, isExplainerEntry, issueTitleFor, runRobot, storyVideoOf } from '../scripts/social-robot/lib/robot.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = Date.parse('2026-12-18T09:30:00Z');
const HOUR = 3600_000;
const tempDirs: string[] = [];
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-robot-story-'));
  tempDirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const VIDEO = {
  url: 'https://cdn.frontaliereticino.ch/images/social/video/article-2026-12-18.mp4',
  bytes: 8,
  sha256: 'a'.repeat(64),
  durationMs: 52_000,
  width: 1080,
  height: 1920,
};

function explainer({ day = '2026-12-18', kind = 'article', story = true, aiDisclosureInVideo = true as boolean | 'omit' } = {}) {
  return buildExplainerQueueEntry({
    channel: 'instagram',
    kind,
    day,
    caption: `${kind} ${day}\n\n#frontalieri`,
    coverUrl: `https://cdn.frontaliereticino.ch/images/social/video/${kind}-${day}.jpg`,
    video: { ...VIDEO },
    trace: aiDisclosureInVideo === 'omit' ? null : { aiDisclosureInVideo },
    ledgerEntries: [{ id: `${kind}-slug-${day}`, kind, url: 'https://frontaliereticino.ch/a/', day }],
    story,
    now: NOW,
  });
}

type Deps = Parameters<typeof runRobot>[0];
type Flow = (channel: string, entry: { id: string; video?: unknown }, files: string[], opts: { dryRun: boolean; video?: unknown }) => Promise<Record<string, unknown>>;

const okFlow: Flow = async (channel, _entry, _files, opts) => ({
  status: opts.dryRun ? 'dry-run' : 'published',
  evidence: channel === STORY_CHANNEL ? 'toast: story shared' : 'Reel condiviso',
});

function harness({ queue = { pending: [explainer()] }, journal = emptyJournal(), flow = okFlow, reservationAllowed = true }: { queue?: { pending: unknown[] }; journal?: ReturnType<typeof emptyJournal>; flow?: Flow; reservationAllowed?: boolean } = {}) {
  let stored = journal;
  let clock = NOW;
  const calls = {
    flow: [] as Array<{ channel: string; id: string; dryRun: boolean; files: string[]; video: unknown }>,
    fetched: [] as Array<{ id: string; channel: string; video: unknown }>,
    cleaned: [] as string[],
    dispatch: [] as Array<Record<string, unknown>>,
    issues: [] as Array<{ title: string; description: string; labels: string[] }>,
    reservations: [] as Array<Record<string, unknown>>,
    updates: [] as Array<{ action: string; args: Record<string, unknown> }>,
  };
  const deps = (over: Partial<Deps> = {}): Deps => ({
    cliMode: 'publish',
    rcMode: 'live',
    platforms: ['instagram'],
    storyMode: 'live',
    socialPublishAccountId: 'instagram-test-account',
    socialPublishRepoRoot: ROOT,
    socialPublishReservations: {
      reserveBatch: async (args: Record<string, unknown>) => {
        calls.reservations.push(args);
        return (args.reservations as Array<{ key: string }>).map(({ key }) => ({ key, allowed: reservationAllowed, reason: reservationAllowed ? null : 'daily-cap' }));
      },
      markPublished: async (args: Record<string, unknown>) => { calls.updates.push({ action: 'published', args }); return true; },
      release: async (args: Record<string, unknown>) => { calls.updates.push({ action: 'released', args }); return true; },
    },
    now: () => clock,
    rng: () => 0,
    sleep: async () => {},
    reader: { readQueue: () => queue, readLedger: () => ({ posted: [] }) },
    journalStore: {
      load: () => JSON.parse(JSON.stringify(stored)),
      save: (j: typeof stored) => { stored = JSON.parse(JSON.stringify(j)); },
    },
    fetchImages: async (e: { id: string; channel: string; video: unknown }) => { calls.fetched.push({ id: e.id, channel: e.channel, video: e.video }); return ['/tmp/video.mp4']; },
    cleanupFiles: ({ entry }: { entry: { id: string } }) => { calls.cleaned.push(entry.id); },
    diagnosticsFor: () => path.join(os.homedir(), 'diag'),
    publishWith: async (channel: string, e: { id: string; video?: unknown }, files: string[], o: { dryRun: boolean; video?: unknown }) => {
      calls.flow.push({ channel, id: e.id, dryRun: o.dryRun, files, video: o.video });
      return flow(channel, e, files, o);
    },
    dispatchConfirm: async (args: Record<string, unknown>) => { calls.dispatch.push(args); return { ok: true }; },
    reportIssue: async (issue: { title: string; description: string; labels: string[] }) => { calls.issues.push(issue); },
    log: { log: () => {}, warn: () => {}, error: () => {} },
    ...over,
  }) as Deps;
  return { deps, calls, journal: () => stored, advance: (ms: number) => { clock += ms; } };
}

const storyRows = (j: ReturnType<typeof emptyJournal>) => j.attempts.filter((a: { channel: string }) => a.channel === STORY_CHANNEL) as Array<Record<string, any>>;

describe('taglio lungo senza storia', () => {
  it.each([['dry', false], ['live', true]] as const)(
    'esclude il profilo long con modalità storia %s e marcatura %s', async (storyMode, story) => {
      const entry = { ...explainer({ story }), profile: 'long' };
      const h = harness({ queue: { pending: [entry] } });
      const result = await runRobot(h.deps({ storyMode }));
      expect(h.calls.flow.map((call) => call.channel)).toEqual(['instagram']);
      expect(result.storyResults).toEqual([]);
      expect(h.journal().attempts.filter((row: { storyPlan?: unknown }) => row.storyPlan)).toEqual([]);
    },
  );

  it.each([1, 25])('ignora un piano long in recupero anche dopo %i ore', async (hours) => {
    const journal = emptyJournal();
    journal.attempts.push({
      channel: 'instagram',
      queueId: 'article-2026-12-18',
      outcome: 'published',
      at: new Date(NOW - hours * HOUR).toISOString(),
      storyPlan: { video: { ...VIDEO, profile: 'long' } },
    });
    const h = harness({ queue: { pending: [] }, journal });
    const result = await runRobot(h.deps());
    expect(result.storyResults).toEqual([]);
    expect(h.calls.fetched).toEqual([]);
    expect(h.calls.issues).toEqual([]);
  });
});

describe('SOCIAL_STORY_MODE', () => {
  it('is off unless Remote Config says dry or live, and reaches the robot through the snapshot loader', () => {
    expect(resolveStoryMode({})).toBe('off');
    expect(resolveStoryMode({ SOCIAL_STORY_MODE: 'LIVE ' })).toBe('live');
    expect(resolveStoryMode({ SOCIAL_STORY_MODE: 'dry' })).toBe('dry');
    expect(resolveStoryMode({ SOCIAL_STORY_MODE: 'yes' })).toBe('off');
    // the robot cannot import the kit's reader (the launchd snapshot carries only its folder), so the two must agree by test
    for (const raw of [undefined, '', 'off', 'dry', 'live', ' LIVE ', 'Dry', 'yes', 'true', '1']) {
      const env = raw === undefined ? {} : { SOCIAL_STORY_MODE: raw };
      expect(resolveStoryMode(env)).toBe(resolveSocialStoryMode(env));
    }
    expect(RC_TO_ENV.SOCIAL_STORY_MODE).toContain('SOCIAL_STORY_MODE');
    expect(fs.readFileSync(path.join(ROOT, 'scripts/social-robot/launchd.sh'), 'utf8')).toMatch(/--only-env=[^ ]*SOCIAL_STORY_MODE/);
  });

  it('does nothing about stories when the switch is off', async () => {
    const h = harness();
    const out = await runRobot(h.deps({ storyMode: 'off' }));
    expect(out.results[0]).toMatchObject({ outcome: 'published' });
    expect(out.storyResults).toEqual([]);
    expect(h.calls.flow.map((c) => c.channel)).toEqual(['instagram']);
    expect(h.calls.reservations).toHaveLength(1);
    expect(storyRows(h.journal())).toEqual([]);
    expect(h.journal().attempts[0].storyPlan).toBeUndefined();
  });
});

describe('story after the post', () => {
  it('posts the story of the same video after the confirmed Reel, with its own journal row, confirmation and reservation', async () => {
    const h = harness();
    const out = await runRobot(h.deps());
    expect(h.calls.flow.map((c) => [c.channel, c.dryRun])).toEqual([['instagram', false], [STORY_CHANNEL, false]]);
    expect(h.calls.flow[1]).toMatchObject({ id: 'article-2026-12-18', files: ['/tmp/video.mp4'] });
    expect(out.results).toEqual([expect.objectContaining({ channel: 'instagram', outcome: 'published' })]);
    expect(out.storyResults).toEqual([expect.objectContaining({ channel: STORY_CHANNEL, outcome: 'published', source: 'post', confirmDispatched: true })]);
    expect(h.calls.dispatch.map((d) => d.channel)).toEqual(['instagram', STORY_CHANNEL]);
    expect(h.calls.dispatch[1]).toMatchObject({ queueId: 'article-2026-12-18', evidence: 'toast: story shared' });
    const [post, story] = h.journal().attempts as Array<Record<string, any>>;
    expect(post).toMatchObject({ channel: 'instagram', outcome: 'published', confirmDispatched: true });
    expect(post.storyPlan.video).toMatchObject({ url: VIDEO.url, sha256: VIDEO.sha256, aiDisclosureInVideo: true });
    expect(story).toMatchObject({ channel: STORY_CHANNEL, queueId: 'article-2026-12-18', outcome: 'published', confirmDispatched: true });
    // the shared Instagram story cap: a reservation in the `story` group, closed once the proof is journalled
    const storyReservation = h.calls.reservations.find((r) => r.capGroup === 'story');
    expect(storyReservation).toMatchObject({ platform: 'instagram', capGroup: 'story' });
    expect((storyReservation as { reservations: Array<{ key: string }> }).reservations[0].key).toBe('instagram:story:article-2026-12-18');
    expect(h.calls.updates.map((u) => [u.action, u.args.capGroup])).toEqual([['published', undefined], ['published', 'story']]);
  });

  it('does not press a story the queue did not mark, and says so', async () => {
    const h = harness({ queue: { pending: [explainer({ story: false })] } });
    const out = await runRobot(h.deps());
    expect(out.results[0]).toMatchObject({ outcome: 'published' });
    expect(out.storyResults).toEqual([expect.objectContaining({ outcome: 'skipped', reason: 'story-not-marked' })]);
    expect(h.calls.flow.map((c) => c.channel)).toEqual(['instagram']);
  });

  it('never posts a story for a slide post', async () => {
    const h = harness({ queue: { pending: [buildQueueEntry({ channel: 'instagram', kind: 'article', day: '2026-12-18', caption: 'x', imageUrls: ['https://cdn.frontaliereticino.ch/images/social/instagram/a-0.jpg'], ledgerEntries: [{ id: 'a', kind: 'article', url: 'https://frontaliereticino.ch/a/', day: '2026-12-18' }], now: NOW }) as never] } });
    const out = await runRobot(h.deps());
    expect(out.results[0]).toMatchObject({ outcome: 'published' });
    expect(out.storyResults).toEqual([]);
  });

  it('in dry mode rehearses the story up to Share, with no reservation, no confirmation and no recovery plan', async () => {
    const h = harness();
    const out = await runRobot(h.deps({ storyMode: 'dry' }));
    expect(out.results[0]).toMatchObject({ outcome: 'published' });
    expect(h.calls.flow.map((c) => [c.channel, c.dryRun])).toEqual([['instagram', false], [STORY_CHANNEL, true]]);
    expect(out.storyResults).toEqual([expect.objectContaining({ outcome: 'dry-run' })]);
    expect(h.calls.reservations.filter((r) => r.capGroup === 'story')).toEqual([]);
    expect(h.calls.dispatch.map((d) => d.channel)).toEqual(['instagram']);
    expect((h.journal().attempts[0] as Record<string, any>).storyPlan).toBeUndefined();
    expect(storyRows(h.journal())[0]).toMatchObject({ outcome: 'dry-run' });
  });

  it('in dry mode rehearses a kit video the queue has not marked yet, but never a legacy Reel that carries a video', async () => {
    const unmarked = explainer({ story: false });
    expect(unmarked.story).toBeUndefined();
    expect(isExplainerEntry(unmarked)).toBe(true);
    const marked = harness({ queue: { pending: [unmarked] } });
    const rehearsed = await runRobot(marked.deps({ storyMode: 'dry' }));
    expect(rehearsed.storyResults).toEqual([expect.objectContaining({ outcome: 'dry-run' })]);

    // the legacy Reel of the experiment workflow: a video, but no kit trace and no story mark
    const legacy = buildQueueEntry({
      channel: 'instagram',
      kind: 'reel',
      day: '2026-12-18',
      caption: 'reel 2026-12-18\n\n#frontalieri',
      imageUrls: ['https://cdn.frontaliereticino.ch/images/social/video/reel-2026-12-18.jpg'],
      video: { ...VIDEO },
      ledgerEntries: [{ id: 'reel-slug-2026-12-18', kind: 'reel', url: 'https://frontaliereticino.ch/a/', day: '2026-12-18' }],
      now: NOW,
    });
    expect(isExplainerEntry(legacy)).toBe(false);
    const other = harness({ queue: { pending: [legacy] } });
    const out = await runRobot(other.deps({ storyMode: 'dry' }));
    expect(out.results[0]).toMatchObject({ outcome: 'published' });
    expect(out.storyResults).toEqual([expect.objectContaining({ outcome: 'skipped', reason: 'story-not-marked' })]);
    expect(other.calls.flow.map((c) => c.channel)).toEqual(['instagram']);
    expect(storyRows(other.journal())).toEqual([]);
  });

  it('a dry run of the robot (not publishing) rehearses the story too, and never presses', async () => {
    const h = harness();
    const out = await runRobot(h.deps({ cliMode: 'dry-run' }));
    expect(out.dryRun).toBe(true);
    expect(h.calls.flow.map((c) => [c.channel, c.dryRun])).toEqual([['instagram', true], [STORY_CHANNEL, true]]);
    expect(out.storyResults[0]).toMatchObject({ outcome: 'dry-run' });
    expect(h.calls.dispatch).toEqual([]);
  });
});

describe('the AI disclosure written in the video', () => {
  it('permits the story and reserves its cap when the disclosure mode is explicitly off', async () => {
    const h = harness({ queue: { pending: [explainer({ aiDisclosureInVideo: false })] } });
    const out = await runRobot(h.deps({ aiLabelMode: 'off' }));
    expect(out.storyResults).toEqual([expect.objectContaining({ outcome: 'published' })]);
    expect(h.calls.reservations.filter((r) => r.capGroup === 'story')).toHaveLength(1);
  });

  it.each([
    ['missing', 'omit'],
    ['false', false],
  ])('refuses a live story when the record says %s, without touching the browser flow, the post or the cap', async (_label, declared) => {
    const h = harness({ queue: { pending: [explainer({ aiDisclosureInVideo: declared as boolean | 'omit' })] } });
    const out = await runRobot(h.deps());
    expect(out.results[0]).toMatchObject({ channel: 'instagram', outcome: 'published' });
    expect(h.calls.flow.map((c) => c.channel)).toEqual(['instagram']);
    expect(out.storyResults).toEqual([expect.objectContaining({ outcome: 'error', errorClass: 'ai-disclosure-missing' })]);
    expect(storyRows(h.journal())[0]).toMatchObject({ outcome: 'error', errorClass: 'ai-disclosure-missing', final: true });
    expect(h.calls.issues).toHaveLength(1);
    expect(h.calls.issues[0].title).toBe(issueTitleFor(STORY_CHANNEL));
    // refused before it takes a slot of the shared story cap
    expect(h.calls.reservations.filter((r) => r.capGroup === 'story')).toEqual([]);
    expect(h.calls.updates.map((u) => u.action)).toEqual(['published']);
    expect(pressedToday(h.journal(), STORY_CHANNEL, NOW)).toBe(0);
  });

  it('is never retried: the dead end is final and the recovery skips it', async () => {
    const h = harness({ queue: { pending: [explainer({ aiDisclosureInVideo: 'omit' })] } });
    await runRobot(h.deps());
    expect(pendingStoryPlans(h.journal(), { now: NOW + HOUR })).toEqual({ due: [], expired: [] });
  });

  it('declaresAiDisclosureInVideo accepts exactly true', () => {
    expect(declaresAiDisclosureInVideo({ aiDisclosureInVideo: true })).toBe(true);
    for (const value of [undefined, false, 'true', 1, null]) expect(declaresAiDisclosureInVideo({ aiDisclosureInVideo: value })).toBe(false);
    expect(declaresAiDisclosureInVideo(undefined)).toBe(false);
  });

  it('reads the disclosure from the queue entry the kit trace fills, and only a literal true counts', () => {
    expect(explainer().aiDisclosureInVideo).toBe(true);
    expect(explainer({ aiDisclosureInVideo: 'omit' })).not.toHaveProperty('aiDisclosureInVideo');
    expect(storyVideoOf(explainer())).toMatchObject({ url: VIDEO.url, aiDisclosureInVideo: true });
    expect(storyVideoOf(explainer({ aiDisclosureInVideo: false })).aiDisclosureInVideo).toBe(false);
    expect(storyVideoOf(explainer({ aiDisclosureInVideo: 'omit' })).aiDisclosureInVideo).toBe(false);
    // the copy inside the video metadata says the same thing
    expect(storyVideoOf({ video: { ...VIDEO, explainer: { aiDisclosureInVideo: true } } }).aiDisclosureInVideo).toBe(true);
    expect(storyVideoOf({ aiDisclosureInVideo: 'true', video: { ...VIDEO } }).aiDisclosureInVideo).toBe(false);
  });
});

describe('a story error never touches the post', () => {
  it('keeps the post published and the next posts going when the Facebook Page cannot be unticked', async () => {
    const flow: Flow = async (channel, entry, files, opts) => {
      if (channel === STORY_CHANNEL) throw new RobotError('story-selection', 'Share to shows "Frontaliere Ticino and frontaliereticino"', { step: 'story-share-to' });
      return okFlow(channel, entry, files, opts);
    };
    const h = harness({ flow });
    const out = await runRobot(h.deps());
    expect(out.results).toEqual([expect.objectContaining({ channel: 'instagram', outcome: 'published' })]);
    expect(out.storyResults).toEqual([expect.objectContaining({ outcome: 'error', errorClass: 'story-selection' })]);
    expect(h.calls.dispatch.map((d) => d.channel)).toEqual(['instagram']);
    expect(storyRows(h.journal())[0]).toMatchObject({ outcome: 'error', errorClass: 'story-selection', step: 'story-share-to' });
    expect(h.calls.issues).toHaveLength(1);
    expect(h.calls.updates.at(-1)?.action).toBe('released');
    // the story channel stays usable: the error was not a press and is not a login wall
    expect(h.journal().pausedUntil[STORY_CHANNEL]).toBeUndefined();
  });

  it('a login wall in Business Suite pauses the story channel only', async () => {
    const flow: Flow = async (channel, entry, files, opts) => {
      if (channel === STORY_CHANNEL) throw new RobotError('login-required', 'Business Suite asks to log in', { step: 'story-open' });
      return okFlow(channel, entry, files, opts);
    };
    const h = harness({ flow });
    await runRobot(h.deps());
    expect(h.journal().pausedUntil[STORY_CHANNEL]).toBeTruthy();
    expect(h.journal().pausedUntil.instagram).toBeUndefined();
    expect(h.calls.issues[0].labels).toContain('needs-human');
  });

  it('an unexpected throw inside the story step is contained: the post stays published', async () => {
    const h = harness();
    const out = await runRobot(h.deps({
      reader: { readQueue: () => ({ pending: [explainer()] }), readLedger: (c: string) => { if (c === STORY_CHANNEL) throw new Error('ledger unreadable'); return { posted: [] }; } },
    }));
    expect(out.results).toEqual([expect.objectContaining({ channel: 'instagram', outcome: 'published' })]);
    expect(out.storyResults).toEqual([expect.objectContaining({ outcome: 'error', errorClass: 'unexpected' })]);
    expect(h.calls.flow.map((c) => c.channel)).toEqual(['instagram']);
  });

  it('a press without proof holds the story channel only, never presses again, and the posts continue', async () => {
    let storyPresses = 0;
    const flow: Flow = async (channel, entry, files, opts) => {
      if (channel === STORY_CHANNEL) {
        storyPresses += 1;
        throw new RobotError('confirmation-missing', 'no toast and no new story', { step: 'confirmation', pressed: true });
      }
      return okFlow(channel, entry, files, opts);
    };
    const queue = { pending: [explainer()] };
    const h = harness({ queue, flow });
    const first = await runRobot(h.deps());
    expect(first.results[0]).toMatchObject({ outcome: 'published' });
    expect(first.storyResults[0]).toMatchObject({ outcome: 'unconfirmed', errorClass: 'confirmation-missing' });
    expect(storyRows(h.journal())[0]).toMatchObject({ outcome: 'unconfirmed' });
    expect(h.calls.issues[0].labels).toContain('needs-human');
    expect(h.calls.issues[0].description).toContain('Storie attive');
    // the reservation of a pressed story stays held
    expect(h.calls.updates.map((u) => u.action)).toEqual(['published']);

    // next window: a new post comes out, the story channel is held and nothing is pressed there
    queue.pending = [explainer({ day: '2026-12-19', kind: 'job' })];
    h.advance(9 * HOUR);
    const second = await runRobot(h.deps());
    expect(second.results[0]).toMatchObject({ outcome: 'published', queueId: 'job-2026-12-19' });
    expect(second.storyResults[0]).toMatchObject({ outcome: 'held' });
    expect(storyPresses).toBe(1);
    // and the recovery does not try the held story again
    expect(h.calls.flow.filter((c) => c.channel === STORY_CHANNEL)).toHaveLength(1);
  });
});

describe('caps and idempotency', () => {
  it(`stops at ${MAX_STORIES_PER_DAY} stories a day without opening the browser flow`, async () => {
    const journal = emptyJournal();
    for (const [i, day] of ['2026-12-16', '2026-12-17'].entries()) {
      journal.attempts.push({ channel: STORY_CHANNEL, queueId: `article-${day}`, at: new Date(NOW - (i + 1) * HOUR).toISOString(), outcome: 'published', confirmDispatched: true } as never);
    }
    expect(pressedToday(journal, STORY_CHANNEL, NOW)).toBe(MAX_STORIES_PER_DAY);
    const h = harness({ journal });
    const out = await runRobot(h.deps());
    expect(out.results[0]).toMatchObject({ outcome: 'published' });
    expect(out.storyResults).toEqual([expect.objectContaining({ outcome: 'cap', reason: 'robot-daily-cap' })]);
    expect(h.calls.flow.map((c) => c.channel)).toEqual(['instagram']);
    expect(h.calls.reservations.filter((r) => r.capGroup === 'story')).toEqual([]);
  });

  it('respects the shared Instagram story cap in Firestore: a denied reservation presses nothing', async () => {
    const reservationCalls: Array<Record<string, unknown>> = [];
    const h = harness();
    const base = h.deps();
    const out = await runRobot({
      ...base,
      socialPublishReservations: {
        ...base.socialPublishReservations,
        reserveBatch: async (args: Record<string, unknown>) => {
          reservationCalls.push(args);
          const allowed = args.capGroup !== 'story';
          return (args.reservations as Array<{ key: string }>).map(({ key }) => ({ key, allowed, reason: allowed ? null : 'daily-cap' }));
        },
      },
    } as Deps);
    expect(out.results[0]).toMatchObject({ outcome: 'published' });
    expect(out.storyResults).toEqual([expect.objectContaining({ outcome: 'cap', reason: 'daily-cap' })]);
    expect(h.calls.flow.map((c) => c.channel)).toEqual(['instagram']);
    expect(reservationCalls.map((r) => r.capGroup ?? 'feed')).toEqual(['feed', 'story']);
  });

  it('a story already pressed for a queue id is never pressed twice, not even by the recovery', async () => {
    const h = harness();
    await runRobot(h.deps());
    expect(h.calls.flow.filter((c) => c.channel === STORY_CHANNEL)).toHaveLength(1);
    h.advance(6 * HOUR);
    const again = await runRobot(h.deps({ reader: { readQueue: () => ({ pending: [] }), readLedger: () => ({ posted: [] }) } }));
    expect(h.calls.flow.filter((c) => c.channel === STORY_CHANNEL)).toHaveLength(1);
    expect(again.storyResults).toEqual([]);
  });

  it('re-sends a story confirmation that did not reach the ledger, on the story channel, outside the post confirmation list', async () => {
    const h = harness();
    await runRobot(h.deps({ dispatchConfirm: async (args: Record<string, unknown>) => { h.calls.dispatch.push(args); return { ok: args.channel !== STORY_CHANNEL }; } }));
    expect(storyRows(h.journal())[0].confirmDispatched).toBe(false);
    h.advance(3 * HOUR);
    const again = await runRobot(h.deps({ reader: { readQueue: () => ({ pending: [] }), readLedger: () => ({ posted: [] }) } }));
    expect(h.calls.dispatch.filter((d) => d.channel === STORY_CHANNEL)).toHaveLength(2);
    expect(storyRows(h.journal())[0].confirmDispatched).toBe(true);
    // the story retry is reported apart: it never shows up among the post retries that decide the exit code
    expect(again.confirmationRetries.every((retry: { channel: string }) => retry.channel === 'instagram')).toBe(true);
    expect(again.storyConfirmationRetries).toEqual([expect.objectContaining({ channel: STORY_CHANNEL, confirmDispatched: true })]);
  });
});

describe('recovery within 24 hours', () => {
  const failingFirst = () => {
    let failures = 1;
    const flow: Flow = async (channel, entry, files, opts) => {
      if (channel === STORY_CHANNEL && failures > 0) {
        failures -= 1;
        throw new RobotError('ui-loading-timeout', 'the composer kept loading', { step: 'story-processing' });
      }
      return okFlow(channel, entry, files, opts);
    };
    return flow;
  };
  const emptyReader = { readQueue: () => ({ pending: [] }), readLedger: () => ({ posted: [] }) };

  it('posts a story that failed in its window, in the next one, from the verified video, and cleans up', async () => {
    const h = harness({ flow: failingFirst() });
    await runRobot(h.deps());
    expect(storyRows(h.journal())).toHaveLength(1);
    h.advance(7 * HOUR);
    const next = await runRobot(h.deps({ reader: emptyReader }));
    expect(next.storyResults).toEqual([expect.objectContaining({ outcome: 'published', source: 'recovery', queueId: 'article-2026-12-18' })]);
    expect(h.calls.fetched).toHaveLength(2);
    expect(h.calls.fetched[1]).toEqual({ id: 'article-2026-12-18', channel: 'instagram', video: expect.objectContaining({ sha256: VIDEO.sha256, aiDisclosureInVideo: true }) });
    expect(h.calls.cleaned).toEqual(['article-2026-12-18', 'article-2026-12-18']);
    expect(storyRows(h.journal()).map((r) => r.outcome)).toEqual(['error', 'published']);
    expect(h.calls.dispatch.filter((d) => d.channel === STORY_CHANNEL)).toHaveLength(1);
    // and then it is done
    h.advance(HOUR);
    await runRobot(h.deps({ reader: emptyReader }));
    expect(h.calls.flow.filter((c) => c.channel === STORY_CHANNEL)).toHaveLength(2);
  });

  it(`gives up after ${STORY_RECOVERY_WINDOW_HOURS} hours: one expired row, one issue thread, no browser`, async () => {
    const h = harness({ flow: failingFirst() });
    await runRobot(h.deps());
    h.advance((STORY_RECOVERY_WINDOW_HOURS + 1) * HOUR);
    const next = await runRobot(h.deps({ reader: emptyReader }));
    expect(next.storyResults).toEqual([expect.objectContaining({ outcome: 'expired', queueId: 'article-2026-12-18' })]);
    expect(storyRows(h.journal()).map((r) => r.errorClass)).toEqual(['ui-loading-timeout', 'story-expired']);
    expect(h.calls.flow.filter((c) => c.channel === STORY_CHANNEL)).toHaveLength(1);
    expect(h.calls.issues.every((i) => i.title === issueTitleFor(STORY_CHANNEL))).toBe(true);
    // the expiry is written once
    h.advance(HOUR);
    await runRobot(h.deps({ reader: emptyReader }));
    expect(storyRows(h.journal())).toHaveLength(2);
  });

  it(`stops after ${MAX_STORY_ATTEMPTS} failed attempts`, async () => {
    const flow: Flow = async (channel, entry, files, opts) => {
      if (channel === STORY_CHANNEL) throw new RobotError('ui-loading-timeout', 'loading', { step: 'story-processing' });
      return okFlow(channel, entry, files, opts);
    };
    const h = harness({ flow });
    await runRobot(h.deps());
    for (let i = 0; i < 4; i += 1) {
      h.advance(2 * HOUR);
      await runRobot(h.deps({ reader: emptyReader }));
    }
    expect(h.calls.flow.filter((c) => c.channel === STORY_CHANNEL)).toHaveLength(MAX_STORY_ATTEMPTS);
    expect(storyRows(h.journal()).at(-1)).toMatchObject({ errorClass: 'story-expired', final: true });
    // one thread: the first failure and the expiry, not one issue per retry
    expect(h.calls.issues.length).toBeLessThanOrEqual(2);
  });

  it.each(['story-facebook-option', 'story-read-failed'])('%s stops before Share: an error row (not unconfirmed), no hold, tried again at the next round', async (errorClass) => {
    let failures = 1;
    const flow: Flow = async (channel, entry, files, opts) => {
      if (channel === STORY_CHANNEL && failures > 0) {
        failures -= 1;
        throw new RobotError(errorClass as never, 'the «share as a Facebook reel» switch cannot be read (draft discarded)', { step: 'story-facebook-option' });
      }
      return okFlow(channel, entry, files, opts);
    };
    const h = harness({ flow });
    const first = await runRobot(h.deps());
    expect(first.results[0]).toMatchObject({ outcome: 'published' });
    expect(first.storyResults).toEqual([expect.objectContaining({ outcome: 'error', errorClass })]);
    expect(storyRows(h.journal())[0]).toMatchObject({ outcome: 'error', errorClass, message: expect.stringContaining('cannot be read') });
    expect(storyRows(h.journal())[0].final).not.toBe(true);
    // nothing was pressed: the reservation is released, there is no unconfirmed row, and the channel is not held
    expect(h.calls.updates.map((u) => u.action)).toEqual(['published', 'released']);
    expect(storyRows(h.journal()).some((r) => r.outcome === 'unconfirmed')).toBe(false);
    h.advance(7 * HOUR);
    const next = await runRobot(h.deps({ reader: emptyReader }));
    expect(next.storyResults).toEqual([expect.objectContaining({ outcome: 'published', source: 'recovery' })]);
    expect(h.calls.dispatch.filter((d) => d.channel === STORY_CHANNEL)).toHaveLength(1);
  });

  it('does not recover in a dry run or with the switch on dry', async () => {
    const h = harness({ flow: failingFirst() });
    await runRobot(h.deps());
    h.advance(3 * HOUR);
    await runRobot(h.deps({ reader: emptyReader, cliMode: 'dry-run' }));
    await runRobot(h.deps({ reader: emptyReader, storyMode: 'dry' }));
    expect(h.calls.flow.filter((c) => c.channel === STORY_CHANNEL)).toHaveLength(1);
  });

  it('a journal written by this version is a valid journal', async () => {
    const h = harness({ flow: failingFirst() });
    await runRobot(h.deps());
    expect(() => parseJournal(JSON.stringify(h.journal()))).not.toThrow();
  });
});

describe('Share to', () => {
  it('reads which accounts are selected from the trigger text', () => {
    expect(parseShareTo('frontaliereticino')).toMatchObject({ hasHandle: true, onlyHandle: true });
    expect(parseShareTo('Frontaliere Ticino and frontaliereticino')).toMatchObject({ hasHandle: true, onlyHandle: false });
    expect(parseShareTo('Frontaliere Ticino e frontaliereticino')).toMatchObject({ onlyHandle: false });
    expect(parseShareTo('Frontaliere Ticino')).toMatchObject({ hasHandle: false, onlyHandle: false });
    expect(parseShareTo('  FrontaliereTicino ')).toMatchObject({ onlyHandle: true });
    expect(parseShareTo('')).toMatchObject({ hasHandle: false });
  });

  it('only a story that was not in the active list before is proof', () => {
    expect(storyAppeared({ ids: ['a'], empty: false }, { ids: ['a', 'b'], empty: false })).toBe(true);
    expect(storyAppeared({ ids: ['a'], empty: false }, { ids: ['a'], empty: false })).toBe(false);
    expect(storyAppeared({ ids: [], empty: true }, { ids: [], empty: false })).toBe(true);
    expect(storyAppeared({ ids: [], empty: true }, { ids: [], empty: true })).toBe(false);
    expect(storyAppeared(null, { ids: ['a'], empty: false })).toBe(false);
    // a list that could not be read proves nothing, before or after
    expect(storyAppeared({ ids: [], empty: false, unreadable: true }, { ids: ['a'], empty: false })).toBe(false);
    expect(storyAppeared({ ids: [], empty: true }, { ids: ['a'], empty: false, unreadable: true })).toBe(false);
  });
});

describe('story ledger and confirmation workflow', () => {
  it('writes one row per story into its own ledger, leaves the post ledger and the queue alone, and is idempotent', () => {
    const root = tempDir();
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    const queue = { schemaVersion: 1, pending: [{ id: 'job-2026-12-19', channel: 'instagram' }] };
    fs.writeFileSync(path.join(root, 'data', 'instagram-queue.json'), JSON.stringify(queue));
    fs.writeFileSync(path.join(root, 'data', 'instagram-posted.json'), JSON.stringify({ schemaVersion: 1, posted: [{ id: 'x', queueId: 'article-2026-12-18' }] }));
    const args = { root, channel: 'instagram', queueId: 'article-2026-12-18', confirmedAt: '2026-12-18T09:40:00Z', evidence: 'toast: story shared', fallbackLedgerEntries: [], story: true };
    const first = applyConfirmation(args);
    expect(first).toMatchObject({ alreadyConfirmed: false, source: 'story' });
    const ledger = JSON.parse(fs.readFileSync(path.join(root, 'data', 'instagram-story-posted.json'), 'utf8'));
    expect(ledger.posted).toEqual([expect.objectContaining({ id: 'article-2026-12-18', kind: 'story', queueId: 'article-2026-12-18', sourceKind: 'article', day: '2026-12-18', via: 'playwright-robot', robotEvidence: 'toast: story shared', ts: '2026-12-18T09:40:00.000Z' })]);
    expect(parseLedger(ledger).posted).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'data', 'instagram-queue.json'), 'utf8'))).toEqual(queue);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'data', 'instagram-posted.json'), 'utf8')).posted).toHaveLength(1);
    expect(applyConfirmation(args)).toMatchObject({ alreadyConfirmed: true, ledgerEntries: [] });
    expect(JSON.parse(fs.readFileSync(path.join(root, 'data', 'instagram-story-posted.json'), 'utf8')).posted).toHaveLength(1);
  });

  it('reads --story only on the instagram channel', () => {
    const base = ['--queue-id=article-2026-12-18', '--confirmed-at=2026-12-18T09:40:00Z'];
    expect(parseConfirmArgs(['--channel=instagram', '--story', ...base]).story).toBe(true);
    expect(parseConfirmArgs(['--channel=instagram', '--story=true', ...base]).story).toBe(true);
    expect(parseConfirmArgs(['--channel=instagram', ...base]).story).toBe(false);
    expect(() => parseConfirmArgs(['--channel=tiktok', '--story', ...base])).toThrow(/instagram/);
  });

  it('the workflow takes a story input, shares the instagram concurrency group and checks out the story ledger', () => {
    const text = fs.readFileSync(path.join(ROOT, '.github/workflows/social-robot-confirm.yml'), 'utf8');
    const workflow = YAML.parse(text);
    expect(workflow.on.workflow_dispatch.inputs.story).toMatchObject({ type: 'boolean', required: false });
    expect(workflow.on.workflow_dispatch.inputs.channel.options).toEqual(['instagram', 'tiktok']);
    expect(workflow.concurrency.group).toBe('${{ inputs.channel }}-daily-broadcast');
    expect(text).toContain('/data/instagram-story-posted.json');
    expect(text).toContain('ARGS+=("--story")');
  });

  it('the dispatcher sends the story as channel instagram + story=true, the post as before', async () => {
    const sent: string[][] = [];
    const dispatch = ghConfirmDispatcher({ exec: ((_bin: string, args: string[]) => { sent.push(args); return ''; }) as never });
    await dispatch({ channel: STORY_CHANNEL, queueId: 'article-2026-12-18', confirmedAt: '2026-12-18T09:40:00Z', evidence: 'toast', ledgerEntries: [] });
    await dispatch({ channel: 'instagram', queueId: 'article-2026-12-18', confirmedAt: '2026-12-18T09:40:00Z', evidence: 'ok', ledgerEntries: [] });
    expect(sent[0]).toEqual(expect.arrayContaining(['channel=instagram', 'story=true']));
    expect(sent[1]).toEqual(expect.arrayContaining(['channel=instagram']));
    expect(sent[1]).not.toContain('story=true');
  });

  it('an empty story ledger is the default until the first story is confirmed on main', () => {
    const reader = gitMainReader({ repoDir: '/nonexistent', exec: ((_bin: string, args: string[]) => { if (args.includes('fetch')) return ''; throw new Error('not on main'); }) as never, log: { log() {}, warn() {}, error() {} } as never });
    expect(reader.readLedger(STORY_CHANNEL)).toEqual({ schemaVersion: 1, posted: [] });
    expect(() => reader.readLedger('instagram')).toThrow(/posted ledger/);
    expect(fs.existsSync(path.join(ROOT, 'data/instagram-story-posted.json'))).toBe(true);
  });
});

// What the story channel must NOT change in its neighbours (the sibling files of the delivery chain, checked one by one)
describe('the story channel next to the post channel', () => {
  it('a story that failed, stayed unconfirmed or lost its confirmation never changes the health of the post channel', async () => {
    const flow: Flow = async (channel, entry, files, opts) => {
      if (channel === STORY_CHANNEL) throw new RobotError('confirmation-missing', 'no toast and no new story', { step: 'confirmation', pressed: true });
      return okFlow(channel, entry, files, opts);
    };
    const h = harness({ flow });
    const out = await runRobot(h.deps({ dispatchConfirm: async (args: Record<string, unknown>) => ({ ok: args.channel !== STORY_CHANNEL }) }));
    expect(out.storyResults[0]).toMatchObject({ outcome: 'unconfirmed' });
    // the robot hands the delivery snapshot only the post rows, and the snapshot filters by channel on top of that
    expect(out.results.every((r: { channel: string }) => r.channel === 'instagram')).toBe(true);
    expect(out.confirmationRetries.every((r: { channel: string }) => r.channel === 'instagram')).toBe(true);
    const snapshot = (results: unknown[]) => buildSocialRobotDeliverySnapshot({
      startedAt: new Date(NOW), recordedAt: new Date(NOW + 60_000), mode: 'live', dryRun: false,
      channels: [{ channel: 'instagram', state: 'eligible' }],
      results, confirmationRetries: out.confirmationRetries,
      queues: { instagram: { schemaVersion: 1, pending: [] } }, ledgers: { instagram: { schemaVersion: 1, posted: [] } },
    });
    const clean = snapshot(out.results).channels[0];
    expect(clean).toMatchObject({ channel: 'instagram', outcome: 'published', publishedCount: 1, confirmationDispatchFailureCount: 0 });
    // even a story row that strayed into the list does not count as an Instagram result
    const strayed = snapshot([...out.results, ...out.storyResults]).channels[0];
    expect(strayed).toEqual(clean);
    // and the story is not a delivery channel: a snapshot cannot name it, so it cannot make the post channel look idle
    expect(SOCIAL_CHANNELS).not.toContain(STORY_CHANNEL);
    expect(READINESS_CHANNELS).not.toContain(STORY_CHANNEL);
  });

  it('the robot cap of 2 stories a day sits inside the shared Instagram story cap, with keys apart from the post', () => {
    expect(SOCIAL_PUBLISH_DAILY_CAPS.instagramStory).toBe(6);
    expect(MAX_STORIES_PER_DAY).toBeLessThanOrEqual(SOCIAL_PUBLISH_DAILY_CAPS.instagramStory);
    expect(socialPublishReservationKey('instagram', 'story', 'article-2026-12-18')).toBe('instagram:story:article-2026-12-18');
    expect(socialPublishReservationKey('instagram', 'story', 'article-2026-12-18'))
      .not.toBe(socialPublishReservationKey('instagram', 'post', 'article-2026-12-18'));
  });

  it('a confirmed story row carries nothing the community automation or the story insights would pick up', () => {
    const root = tempDir();
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    applyConfirmation({ root, channel: 'instagram', queueId: 'article-2026-12-18', confirmedAt: '2026-12-18T09:40:00Z', evidence: 'toast: story shared', fallbackLedgerEntries: [], story: true });
    const rows = JSON.parse(fs.readFileSync(path.join(root, 'data', 'instagram-story-posted.json'), 'utf8')).posted;
    // the follow-up story of the community automation is chosen by `followUpFormat` and the insights by `storyId`: neither is here
    for (const row of rows) {
      expect(row).not.toHaveProperty('followUpFormat');
      expect(row).not.toHaveProperty('storyId');
      expect(row).not.toHaveProperty('mediaId');
    }
    expect(groupPostedLedgerForAutomation({ posted: rows }).every((group: { followUpFormat?: string }) => !String(group.followUpFormat || '').startsWith('story-'))).toBe(true);
  });
});
