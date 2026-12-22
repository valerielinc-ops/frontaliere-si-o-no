import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { TIKTOK_VIDEO_CREATIVE_VARIANTS, isTikTokAnswerFormatAssigned, resolveTikTokVideoCreativeVariant } from '../scripts/lib/tiktok-video-creative.mjs';
import { buildExplainerLedgerEntries, buildExplainerQueueEntry, explainerTrace, summarizeChecks } from '../scripts/lib/social-explainer-publish.mjs';
import { EXPLAINER_TRACE_KEYS, OPTIONAL_EXPLAINER_TRACE_KEYS, confirmQueueEntry, parseLedger, parseQueue, sanitizeExplainerTrace } from '../scripts/lib/social-publish-queue.mjs';

const ROOT = path.resolve(__dirname, '..');

/**
 * The explainer kit (scripts/social-video) is the ONLY place that synthesises a voice or composes a video with a
 * voice. These are the old slide / «risposta a voce» files that still do, kept as a quick rollback until the PR that
 * removes the old path (a dedicated PR, 30 days after the activation of SOCIAL_EXPLAINER_MODE=live). The list is
 * CLOSED: three files, none can be added. The test has no clock: the removal is a tracked task, not a date that turns
 * the suite red on its own.
 */
const LEGACY_EXCEPTIONS: Record<string, { why: string }> = {
  'scripts/lib/tiktok-answer-format.mjs': { why: '`answer-voice-v1`: the old Gemini TTS voice, already retired (always unassigned)' },
  'scripts/lib/social-carousel-video.mjs': { why: 'slide videos; `renderAnswerVideo` muxes the old answer-voice track' },
  'scripts/post-to-tiktok.mjs': { why: 'the slide poster that still imports the answer-voice format' },
};

/** What a voice or a voiced video looks like in code: the old answer-voice helpers and the TTS vendors. */
const VOICE_PATTERNS: Array<[string, RegExp]> = [
  ['the answer-voice helpers', /\b(?:synthesizeAnswerVoice|renderAnswerVideo|planAnswerTimeline|buildAnswerVoiceScript)\b/],
  ['a TTS endpoint or model', /(?:generativelanguage[^\n]*tts|gemini-[\w.-]*tts|texttospeech|audio\/speech|speechSynthesis|text-to-speech)/i],
  ['a TTS vendor', /\b(?:elevenlabs|supertonic|piper-tts|coqui|fal\.ai|api\.together|mistral[^\n]*voxtral|minimax)\b/i],
];

const SOCIAL_FILE = /^scripts\/(?:(?:post-|social-|instagram-|tiktok-)[^/]*\.(?:mjs|js|ts|sh)|social-robot\/.*\.(?:mjs|js|sh)|social-copy\/.*\.(?:mjs|js|sh)|lib\/(?:social|instagram|tiktok)-[^/]*\.(?:mjs|js|ts|sh))$/;

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'social-video' ? [] : walk(full);
    return [full];
  });
}

const socialFiles = walk(path.join(ROOT, 'scripts'))
  .map((f) => path.relative(ROOT, f).split(path.sep).join('/'))
  .filter((f) => SOCIAL_FILE.test(f))
  .filter((f) => !f.endsWith('social-explainer-single-path.test.ts'));

describe('one path for every video with a voice', () => {
  it('scans the social scripts (the guard is not vacuous)', () => {
    expect(socialFiles.length).toBeGreaterThan(30);
    expect(socialFiles).toContain('scripts/post-social-explainer.mjs');
    expect(socialFiles).toContain('scripts/social-robot/lib/robot.mjs');
  });

  it('no social script outside the kit synthesises a voice or composes a voiced video, except the listed old files', () => {
    const offenders: string[] = [];
    for (const file of socialFiles) {
      if (LEGACY_EXCEPTIONS[file]) continue;
      const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
      for (const [label, pattern] of VOICE_PATTERNS) {
        // comments and the retired-provider messages are not code: only look at lines that are not comments
        const hit = text.split('\n').find((line) => !/^\s*(?:\/\/|\*|\/\*|#)/.test(line) && pattern.test(line));
        if (hit) offenders.push(`${file}: ${label} → ${hit.trim().slice(0, 120)}`);
      }
    }
    expect(offenders, `Only scripts/social-video may do this. Move it into the kit, (the list of old slide files is closed).\n${offenders.join('\n')}`).toEqual([]);
  });

  it('only the explainer entry points load the kit', () => {
    const code = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').filter((line) => !/^\s*(?:\/\/|\*|\/\*|#)/.test(line)).join('\n');
    const loaders = socialFiles.filter((f) => /['"\/]social-video['"\/]/.test(code(f)) && !/\.md$/.test(f));
    // the kit loader; other files only NAME its folder in a comment-free string (the script contract's limits)
    expect(loaders.filter((f) => /import\(|loadVideoKit|build-explainer/.test(code(f)))).toEqual(['scripts/post-social-explainer.mjs']);
  });

  it('the list of exceptions is closed: three files, each still existing and still needing its exception', () => {
    // closed list: a new exception is a decision of the owner, not a line added to make a test pass
    expect(Object.keys(LEGACY_EXCEPTIONS).sort()).toEqual(['scripts/lib/social-carousel-video.mjs', 'scripts/lib/tiktok-answer-format.mjs', 'scripts/post-to-tiktok.mjs']);
    for (const [file, { why }] of Object.entries(LEGACY_EXCEPTIONS)) {
      expect(fs.existsSync(path.join(ROOT, file)), `${file} no longer exists: delete its exception (${why})`).toBe(true);
      const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
      const needed = VOICE_PATTERNS.some(([, pattern]) => text.split('\n').some((line) => !/^\s*(?:\/\/|\*|\/\*|#)/.test(line) && pattern.test(line)));
      expect(needed, `${file} no longer has voice code: delete its exception`).toBe(true);
    }
  });
});

describe('with SOCIAL_EXPLAINER_MODE=live the old TikTok formats cannot come out', () => {
  const LIVE = { SOCIAL_EXPLAINER_MODE: 'live', TIKTOK_VIDEO_CREATIVE_MODE: 'experiment', TIKTOK_VIDEO_CREATIVE_ROLLOUT_PERCENT: '100', TIKTOK_VIDEO_CREATIVE_NEW_FORMAT_ROLLOUT_PERCENT: '100', TIKTOK_ANSWER_FORMAT_ROLLOUT_PERCENT: '100' };

  it('the answer-voice format is never assigned, in any mode or rollout', () => {
    for (const mode of ['live', 'dry', 'off', undefined]) {
      for (let i = 0; i < 50; i += 1) {
        expect(isTikTokAnswerFormatAssigned({ queueId: `article-2026-12-${i}`, env: { ...LIVE, SOCIAL_EXPLAINER_MODE: mode } })).toBe(false);
      }
    }
  });

  it('no experiment arm is assigned in live: always the plain control', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(resolveTikTokVideoCreativeVariant({ queueId: `job-2026-12-${i}`, env: LIVE })).toBe(TIKTOK_VIDEO_CREATIVE_VARIANTS.CONTROL);
    }
  });

  it('with the mode off or dry the experiment is exactly what it was', () => {
    const arms = new Set<string>();
    for (let i = 0; i < 400; i += 1) arms.add(resolveTikTokVideoCreativeVariant({ queueId: `job-2026-12-${i}`, env: { ...LIVE, SOCIAL_EXPLAINER_MODE: 'off' } }));
    expect(arms.size).toBeGreaterThan(1);
    expect(resolveTikTokVideoCreativeVariant({ queueId: 'job-2026-12-01', env: { ...LIVE, SOCIAL_EXPLAINER_MODE: 'dry', TIKTOK_VIDEO_CREATIVE_ROLLOUT_PERCENT: '0' } })).toBe(TIKTOK_VIDEO_CREATIVE_VARIANTS.CONTROL);
  });
});

describe('traceability of an explainer video', () => {
  const script = { scenes: [{ type: 'hook', show: { motif: 'queue', title: 'x' } }] };
  const qa = { ok: true, checks: [{ name: 'a', ok: true }, { name: 'b', ok: true }, { name: 'c', ok: false, advisory: true }] };

  it('reads what buildExplainer returned and says null for what it did not', () => {
    const full = explainerTrace({ video: { kitVersion: '1.4.0', voice: { provider: 'supertonic', id: 'M1', direction: 'regia-2' }, hookType: 'myth', qa }, script });
    expect(full).toEqual({ kitVersion: '1.4.0', voiceId: 'M1', voiceDirection: 'regia-2', hookMotif: 'queue', hookType: 'myth', qaOutcome: 'ok · 2/2 bloccanti · 1 avvisi', aiDisclosureInVideo: null, voiceProvider: 'supertonic' });
    const bare = explainerTrace({ video: {}, script: { scenes: [{ type: 'hook', show: {} }] } });
    expect(bare).toEqual({ kitVersion: null, voiceId: null, voiceDirection: null, hookMotif: null, hookType: null, qaOutcome: null, aiDisclosureInVideo: null });
    expect(Object.keys(bare)).toEqual(EXPLAINER_TRACE_KEYS.filter((key: string) => !OPTIONAL_EXPLAINER_TRACE_KEYS.includes(key)));
  });

  it('keeps the legacy trace shape for a voice ID without provider evidence', () => {
    const legacy = explainerTrace({ video: { voice: 'M1' } });
    expect(legacy.voiceId).toBe('M1');
    expect(Object.keys(legacy)).toEqual(EXPLAINER_TRACE_KEYS.filter((key: string) => !OPTIONAL_EXPLAINER_TRACE_KEYS.includes(key)));
    expect(explainerTrace({ video: { voice: 'M1', qa: { provider: ' Supertonic ' } } }).voiceProvider).toBe('supertonic');
  });

  it('keeps the keyword, provenance and hook family through sanitized trace', () => {
    const script = { searchKeyword: 'detrazioni fiscali', searchKeywordSource: 'gsc', hookFamily: 'mito' };
    expect(sanitizeExplainerTrace(explainerTrace({ script }))).toMatchObject(script);
  });

  it('keeps only an attested rendered theme in the durable trace', () => {
    expect(sanitizeExplainerTrace(explainerTrace({ video: { qa: { theme: 'collage' } } }))).toHaveProperty('theme', 'collage');
    expect(sanitizeExplainerTrace(explainerTrace({ video: { theme: 'attuale' } }))).toHaveProperty('theme', 'attuale');
    expect(sanitizeExplainerTrace(explainerTrace({ video: { theme: 'ab' } }))).not.toHaveProperty('theme');
    expect(sanitizeExplainerTrace({ theme: 'ab' })).not.toHaveProperty('theme');
  });

  it('summarises the checks: a failed blocking check is «non ok»', () => {
    expect(summarizeChecks({ ok: false, checks: [{ ok: true }, { ok: false }] })).toBe('non ok · 1/2 bloccanti');
    expect(summarizeChecks(undefined)).toBeNull();
    expect(summarizeChecks({ checks: [] })).toBeNull();
  });

  it('lands in the ledger rows and in the queue video, and the queue still validates', () => {
    const trace = explainerTrace({ video: { kitVersion: '1.4.0', voice: { id: 'M1' }, theme: 'collage', qa }, script });
    const items = [{ id: 'a-1', url: 'https://frontaliereticino.ch/articoli-frontaliere/a-1/', views: 5 }];
    for (const channel of ['instagram', 'tiktok'] as const) {
      const rows = buildExplainerLedgerEntries({ channel, kind: 'article', day: '2026-12-16', items, trace });
      expect(rows[0]).toMatchObject({ creativeVariant: 'explainer-v1', kitVersion: '1.4.0', voiceId: 'M1', hookMotif: 'queue', voiceDirection: null, theme: 'collage' });
      const entry = buildExplainerQueueEntry({
        channel, kind: 'article', day: '2026-12-16', caption: 'c', coverUrl: 'https://cdn.frontaliereticino.ch/images/social/x.jpg',
        video: { url: 'https://cdn.frontaliereticino.ch/images/social/x.mp4', bytes: 10, sha256: 'a'.repeat(64), durationMs: 50000, width: 1080, height: 1920 },
        ledgerEntries: rows, trace, now: Date.parse('2026-12-17T08:00:00Z'),
      });
      expect(entry.video).toMatchObject({ creativeVariant: 'explainer-v1', explainer: trace });
    }
  });

  it('the Instagram hookType keeps its legacy value until the kit reports one', () => {
    const items = [{ id: 'a-1', url: 'https://frontaliereticino.ch/x/' }];
    expect(buildExplainerLedgerEntries({ channel: 'instagram', kind: 'article', day: '2026-12-16', items })[0].hookType).toBe('question-or-myth');
    expect(buildExplainerLedgerEntries({ channel: 'instagram', kind: 'article', day: '2026-12-16', items, trace: { hookType: 'myth' } })[0].hookType).toBe('myth');
    expect(buildExplainerLedgerEntries({ channel: 'tiktok', kind: 'article', day: '2026-12-16', items })[0].hookType).toBeNull();
  });

  it('the queue keeps only the known keys and only short strings', () => {
    expect(sanitizeExplainerTrace({ kitVersion: '1', voiceId: 'x'.repeat(500), extra: 'no', hookMotif: 7, voiceDirection: { a: 1 } }))
      .toEqual({ kitVersion: '1', voiceId: null, voiceDirection: null, hookMotif: '7', hookType: null, qaOutcome: null, aiDisclosureInVideo: null });
    expect(sanitizeExplainerTrace({ aiDisclosureInVideo: true })?.aiDisclosureInVideo).toBe(true);
    expect(sanitizeExplainerTrace({ aiDisclosureInVideo: 'yes' })?.aiDisclosureInVideo).toBeNull();
    expect(sanitizeExplainerTrace(undefined)).toBeNull();
    expect(sanitizeExplainerTrace([])).toBeNull();
  });
});

describe('the story field is ignored by what reads the queue today', () => {
  it('a queue entry with story: true is kept as it is and confirms like any other', () => {
    const items = [{ id: 'a-1', url: 'https://frontaliereticino.ch/articoli-frontaliere/a-1/', views: 5 }];
    const rows = buildExplainerLedgerEntries({ channel: 'tiktok', kind: 'article', day: '2026-12-16', items });
    const entry = buildExplainerQueueEntry({
      channel: 'tiktok', kind: 'article', day: '2026-12-16', caption: 'c', coverUrl: 'https://cdn.frontaliereticino.ch/images/social/x.jpg',
      video: { url: 'https://cdn.frontaliereticino.ch/images/social/x.mp4', bytes: 10, sha256: 'a'.repeat(64), durationMs: 50000, width: 1080, height: 1920 },
      ledgerEntries: rows, story: true, now: Date.parse('2026-12-17T08:00:00Z'),
    });
    expect(entry.story).toBe(true);
    const queue = parseQueue({ schemaVersion: 1, pending: [entry] });
    expect(queue.pending[0].story).toBe(true);
    const confirmed = confirmQueueEntry({ queue, ledger: parseLedger(null), queueId: 'article-2026-12-16', confirmedAt: '2026-12-17T09:00:00Z', evidence: 'ok', fallbackLedgerEntries: [] });
    expect(confirmed.queue.pending).toHaveLength(0);
    expect(confirmed.ledgerEntries[0]).not.toHaveProperty('story');
    // a plain entry never gets the field
    expect(buildExplainerQueueEntry({
      channel: 'tiktok', kind: 'article', day: '2026-12-16', caption: 'c', coverUrl: 'https://cdn.frontaliereticino.ch/images/social/x.jpg',
      video: { url: 'https://cdn.frontaliereticino.ch/images/social/x.mp4', bytes: 10, sha256: 'a'.repeat(64), durationMs: 50000, width: 1080, height: 1920 },
      ledgerEntries: rows, now: Date.parse('2026-12-17T08:00:00Z'),
    })).not.toHaveProperty('story');
  });
});

describe('the length of a video lives in one file', () => {
  it('the limits file is the only place with the numbers: the validator, the prompt and the job and border modules read it', () => {
    const limits = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/lib/social-explainer-limits.json'), 'utf8'));
    expect(limits.spokenWords.max).toBe(135);
    expect(limits.storyMaxSeconds).toBe(58);
    const prompt = fs.readFileSync(path.join(ROOT, 'scripts/lib/social-explainer-article-prompt.md'), 'utf8');
    expect(prompt).toMatch(/\{\{MAX_WORDS\}\}/);
    expect(prompt).not.toMatch(/\b145\b|\b190\b|\b58\b/);
    for (const file of ['social-explainer-script-job.mjs', 'social-explainer-script-border.mjs', 'social-explainer-script-article.mjs', 'social-explainer-run.mjs']) {
      expect(fs.readFileSync(path.join(ROOT, 'scripts/lib', file), 'utf8'), file).not.toMatch(/\b145\b/);
    }
  });
});
