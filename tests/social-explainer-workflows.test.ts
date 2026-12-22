import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';

import { PLAIN_WORD_RC_KEYS, RC_TO_ENV } from '../scripts/load-rc-env.mjs';
import { queuePathFor } from '../scripts/lib/social-publish-queue.mjs';
import { ALARM_TITLE } from '../scripts/lib/social-explainer-run.mjs';
import {
  DEFAULT_SOCIAL_EXPLAINER_MODE,
  DEFAULT_SOCIAL_STORY_MODE,
  explainerReplacesLegacy,
  gateLegacy,
  gateRun,
  resolveSocialExplainerMode,
  resolveSocialStoryMode,
} from '../scripts/lib/social-explainer-mode.mjs';
import {
  aiLabelOptions,
  requiresAiLabel,
  RX,
} from '../scripts/social-robot/lib/flows.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const workflow = (name: string) => YAML.parse(read(`.github/workflows/${name}`));

type Step = { name?: string; if?: string; run?: string; uses?: string; env?: Record<string, string>; id?: string; 'continue-on-error'?: boolean };
const steps = (name: string): Step[] => Object.values(workflow(name).jobs as Record<string, { steps: Step[] }>)[0].steps;
const step = (name: string, title: RegExp) => {
  const found = steps(name).find((s) => title.test(s.name ?? ''));
  if (!found) throw new Error(`step ${title} not found in ${name}`);
  return found;
};
const indexOfStep = (name: string, target: Step) => steps(name).findIndex((s) => s.name === target.name);

function tmpEnvFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gh-env-')), 'env');
}

it('reserves high broker effort for the social explainer workflow', () => {
  const highEffortWorkflows = [];
  for (const name of fs.readdirSync(path.join(ROOT, '.github/workflows')).filter((file) => file.endsWith('.yml'))) {
    const source = read(`.github/workflows/${name}`);
    if (!source.includes('codex_reasoning_effort')) continue;
    YAML.visit(YAML.parseDocument(source), {
      Pair(_key, pair) {
        if (YAML.isScalar(pair.key) && pair.key.value === 'codex_reasoning_effort'
          && YAML.isScalar(pair.value) && pair.value.value === 'high') {
          highEffortWorkflows.push(name);
        }
      },
    });
  }
  expect(highEffortWorkflows).toEqual(['social-explainer-video.yml']);
});

describe('SOCIAL_EXPLAINER_MODE', () => {
  it('defaults to off for anything that is not off, dry or live', () => {
    expect(DEFAULT_SOCIAL_EXPLAINER_MODE).toBe('off');
    for (const value of [undefined, '', 'maybe', 'LIVE ']) {
      expect(resolveSocialExplainerMode({ SOCIAL_EXPLAINER_MODE: value } as never)).toBe(value === 'LIVE ' ? 'live' : 'off');
    }
    expect(resolveSocialExplainerMode({ SOCIAL_EXPLAINER_MODE: 'dry' } as never)).toBe('dry');
  });

  it('is loaded from Remote Config and never masked in logs', () => {
    expect(RC_TO_ENV.SOCIAL_EXPLAINER_MODE).toEqual(['SOCIAL_EXPLAINER_MODE']);
    expect(RC_TO_ENV.SOCIAL_EXPLAINER_VOICE_PROVIDER).toEqual(['SOCIAL_EXPLAINER_VOICE_PROVIDER']);
    expect(PLAIN_WORD_RC_KEYS.has('SOCIAL_EXPLAINER_VOICE_PROVIDER')).toBe(true);
  });

  it('SOCIAL_STORY_MODE: off by default, only off | dry | live, loaded from Remote Config', () => {
    expect(DEFAULT_SOCIAL_STORY_MODE).toBe('off');
    for (const value of [undefined, '', 'maybe', 'true']) expect(resolveSocialStoryMode({ SOCIAL_STORY_MODE: value } as never)).toBe('off');
    expect(resolveSocialStoryMode({ SOCIAL_STORY_MODE: ' Live ' } as never)).toBe('live');
    expect(resolveSocialStoryMode({ SOCIAL_STORY_MODE: 'dry' } as never)).toBe('dry');
    expect(RC_TO_ENV.SOCIAL_STORY_MODE).toEqual(['SOCIAL_STORY_MODE']);
    // off / dry / live are under six characters: the loader never masks them, like SOCIAL_EXPLAINER_MODE
    expect(PLAIN_WORD_RC_KEYS.has('SOCIAL_STORY_MODE')).toBe(false);
  });

  it('the legacy workflows stand down on a SCHEDULE with live, and only then', () => {
    const live = { SOCIAL_EXPLAINER_MODE: 'live' };
    expect(explainerReplacesLegacy({ env: live as never, eventName: 'schedule' })).toBe(true);
    expect(explainerReplacesLegacy({ env: live as never, eventName: 'workflow_dispatch' })).toBe(false);
    for (const mode of ['off', 'dry', undefined]) {
      expect(explainerReplacesLegacy({ env: { SOCIAL_EXPLAINER_MODE: mode } as never, eventName: 'schedule' })).toBe(false);
    }
  });

  it('the legacy gate writes the flag the workflow steps read', () => {
    const file = tmpEnvFile();
    gateLegacy({ env: { SOCIAL_EXPLAINER_MODE: 'live', GITHUB_EVENT_NAME: 'schedule', GITHUB_ENV: file } as never, log: () => {} });
    expect(fs.readFileSync(file, 'utf8')).toBe('SOCIAL_EXPLAINER_REPLACES_LEGACY=true\n');
    const off = tmpEnvFile();
    gateLegacy({ env: { SOCIAL_EXPLAINER_MODE: 'off', GITHUB_EVENT_NAME: 'schedule', GITHUB_ENV: off } as never, log: () => {} });
    expect(fs.readFileSync(off, 'utf8')).toBe('SOCIAL_EXPLAINER_REPLACES_LEGACY=false\n');
  });

  it.each([
    ['schedule', 'off', '', false, false],
    ['schedule', 'dry', '', true, false],
    ['schedule', 'live', '', true, true],
    ['workflow_dispatch', 'off', 'true', true, false],
    ['workflow_dispatch', 'live', 'true', true, false],
    ['workflow_dispatch', 'live', 'false', true, true],
    ['workflow_dispatch', 'off', 'false', true, false],
  ])('the explainer gate: %s + %s + dry_run=%s → run=%s live=%s', (event, mode, dry, run, live) => {
    const file = tmpEnvFile();
    const result = gateRun({ env: { SOCIAL_EXPLAINER_MODE: mode, GITHUB_EVENT_NAME: event, DISPATCH_DRY_RUN: dry, GITHUB_ENV: file } as never, log: () => {} });
    expect(result).toMatchObject({ run, live });
    expect(fs.readFileSync(file, 'utf8')).toBe(`SOCIAL_EXPLAINER_RUN=${run}\nSOCIAL_EXPLAINER_LIVE=${live}\n`);
  });
});

describe('explainer gate on workflow_dispatch', () => {
  const marker = 'site-social-video-cadence@2026-12-19T08:25Z';
  it.each([
    ['off', marker, false, false],
    ['dry', marker, true, false],
    ['live', marker, true, true],
    ['off', undefined, true, false],
    ['off', '   ', true, false],
  ])('mode=%s loop_clock=%s → run=%s live=%s', (mode, loopClock, run, live) => {
    const env = {
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      SOCIAL_EXPLAINER_MODE: mode,
      DISPATCH_DRY_RUN: 'false',
      ...(loopClock === undefined ? {} : { LOOP_CLOCK: loopClock }),
    };
    expect(gateRun({ env, log: () => {} })).toMatchObject({ run, live });
  });
});

const GUARD = "env.SOCIAL_EXPLAINER_REPLACES_LEGACY != 'true'";

describe('the three slide workflows stand down when the explainer replaces them', () => {
  const legacy: Array<[string, RegExp, RegExp[]]> = [
    ['instagram-daily-broadcast.yml', /Load secrets from RC/, [/^Post to Instagram$/, /^Commit posted ledger$/, /Assemble jobs dataset/]],
    ['tiktok-daily-broadcast.yml', /Load browser publishing configuration/, [/^Post to TikTok browser queue$/, /^Commit TikTok browser queue$/, /Assemble jobs dataset/]],
    ['instagram-reel-experiment.yml', /^Load Remote Config$/, [/^Render and queue controlled Reel/, /^Commit Reel browser queue and ledger$/]],
  ];

  it.each(legacy)('%s reads the switch and gates every step that queues or commits', (file, rcStep, guarded) => {
    const rc = step(file, rcStep);
    expect(rc.run).toContain('SOCIAL_EXPLAINER_MODE');
    const all = steps(file);
    const gate = all.find((s) => /explainer video replaces this workflow/.test(s.name ?? ''))!;
    expect(gate.run).toContain('social-explainer-mode.mjs --gate-legacy');
    expect(gate.if).toBe("github.event_name == 'schedule'");
    expect(indexOfStep(file, gate)).toBeGreaterThan(indexOfStep(file, rc));
    for (const title of guarded) {
      const target = step(file, title);
      expect(indexOfStep(file, target), `${target.name} must come after the gate`).toBeGreaterThan(indexOfStep(file, gate));
      expect(target.if, target.name).toContain(GUARD);
    }
  });

  it.each(legacy)('%s: the guard binds the whole condition, not just its last operand', (file, _rc, guarded) => {
    for (const title of guarded) {
      const condition = step(file, title).if as string;
      // `a || b && guard` would leave `a` unguarded: any `||` must sit inside parentheses
      const outside = condition.replace(/\([^()]*(\([^()]*\)[^()]*)*\)/g, '()');
      expect(outside, `${file}: ${title}`).not.toContain('||');
    }
  });

  it('the legacy side-effect steps still follow the rest of their previous conditions', () => {
    expect(step('instagram-daily-broadcast.yml', /^Post to Instagram$/).if).toContain("env.INSTAGRAM_DAILY_SLOT_OVERRIDE != 'skip'");
    expect(step('tiktok-daily-broadcast.yml', /^Post to TikTok browser queue$/).if).toContain("env.SOCIAL_ROBOT_TIKTOK_BROWSER_PUBLISHING_OWNER_APPROVED == 'true'");
    expect(step('instagram-reel-experiment.yml', /^Commit Reel/).if).toContain("env.DRY_RUN != 'true'");
  });

  it('their schedules are unchanged (the rollback is the switch, not a cron edit)', () => {
    expect(workflow('instagram-daily-broadcast.yml').on.schedule.map((s: { cron: string }) => s.cron)).toEqual(['20 8 * * *', '5 7 * * 1']);
    expect(workflow('tiktok-daily-broadcast.yml').on.schedule.map((s: { cron: string }) => s.cron)).toEqual(['25 8 * * *', '10 7 * * 1']);
    expect(workflow('instagram-reel-experiment.yml').on.schedule.map((s: { cron: string }) => s.cron)).toEqual(['30 7 * * 1', '30 7 * * 5']);
  });
});

describe('social-explainer-video.yml', () => {
  const doc = workflow('social-explainer-video.yml');
  const all = steps('social-explainer-video.yml');
  const job = doc.jobs.build;

  it('runs daily at 08:20, Monday at 07:05 for the border, and once more as a recovery pass', () => {
    expect(doc.on.schedule.map((s: { cron: string }) => s.cron)).toEqual(['20 8 * * *', '5 7 * * 1', '5 10 * * *']);
    expect(job.env.ONLY).toContain("github.event.schedule == '5 7 * * 1' && 'border'");
  });

  it('a manual dispatch is a dry run by default with explicit overrides', () => {
    const inputs = doc.on.workflow_dispatch.inputs;
    expect(Object.keys(inputs)).toEqual(['dry_search_mode', 'only', 'date', 'dry_run', 'dry_voice_provider', 'dry_border_fixture', 'dry_long_cut_weekday', 'loop_clock']);
    expect(inputs.dry_search_mode).toMatchObject({ default: 'remote-config', options: ['remote-config', 'on'] });
    expect(inputs.dry_run.default).toBe('true');
    expect(inputs.dry_voice_provider.default).toBe('remote-config');
    expect(inputs.dry_voice_provider.options).toEqual(['remote-config', 'openai-realtime']);
    expect(inputs.dry_border_fixture).toMatchObject({ required: false, default: false, type: 'boolean' });
    expect(inputs.dry_long_cut_weekday).toMatchObject({
      required: false, default: 'remote-config', type: 'choice', options: ['remote-config', 'sun'],
    });
    // Set only by the Cloud Scheduler loop clock: empty on a hand-started run.
    expect(inputs.loop_clock).toMatchObject({ required: false, default: '' });
  });

  it('allows search override only in a manually requested dry without loop clock', () => {
    const override = step('social-explainer-video.yml', /Select search discovery/);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'search-dispatch-'));
    try {
      const output = path.join(tmp, 'env');
      const env = {
        PATH: process.env.PATH, GITHUB_ENV: output, GITHUB_EVENT_NAME: 'workflow_dispatch',
        LOOP_CLOCK: '', DISPATCH_DRY_RUN: 'true', SOCIAL_EXPLAINER_LIVE: 'false', DRY_SEARCH_MODE: 'on',
      };
      for (const forbidden of [
        { GITHUB_EVENT_NAME: 'schedule' }, { LOOP_CLOCK: 'clock' }, { DISPATCH_DRY_RUN: 'false' },
        { SOCIAL_EXPLAINER_LIVE: 'true' }, { DRY_SEARCH_MODE: 'invalid' },
      ]) {
        const result = spawnSync('bash', ['-c', override.run!], { env: { ...env, ...forbidden } });
        expect(result.status).toBe(1);
        expect(fs.existsSync(output)).toBe(false);
      }
      expect(spawnSync('bash', ['-c', override.run!], { env }).status).toBe(0);
      expect(fs.readFileSync(output, 'utf8')).toBe('SOCIAL_EXPLAINER_SEARCH_MODE=on\n');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects a synthetic border request outside a manual Cedar dry run', () => {
    const validate = step('social-explainer-video.yml', /^Validate the synthetic border dispatch$/);
    const env = {
      PATH: process.env.PATH, GITHUB_EVENT_NAME: 'workflow_dispatch', DRY_BORDER_FIXTURE: 'true',
      DISPATCH_DRY_RUN: 'true', ONLY: 'border', DRY_VOICE_PROVIDER: 'openai-realtime', LOOP_CLOCK: '',
    };
    expect(all[0]).toEqual(validate);
    expect(validate.if).toBe("env.DRY_BORDER_FIXTURE != 'false'");
    expect(spawnSync('bash', ['-c', validate.run!], { env }).status).toBe(0);
    for (const forbidden of [
      { GITHUB_EVENT_NAME: 'schedule' }, { DRY_BORDER_FIXTURE: 'unexpected' },
      { DISPATCH_DRY_RUN: 'false' }, { ONLY: '' }, { ONLY: 'article,border' },
      { DRY_VOICE_PROVIDER: 'remote-config' }, { LOOP_CLOCK: 'clock' },
    ]) {
      expect(spawnSync('bash', ['-c', validate.run!], { env: { ...env, ...forbidden } }).status).toBe(1);
    }
  });

  it('builds only the tracked synthetic border fixture and skips the ordinary writers', () => {
    const file = 'social-explainer-video.yml';
    const synthetic = step(file, /^Build the synthetic border fixture$/);
    expect(synthetic.if).toContain("env.DRY_BORDER_FIXTURE == 'true'");
    expect(synthetic.run).toContain(`test "$SOCIAL_EXPLAINER_LIVE" = 'false'`);
    expect(synthetic.run).toContain('SOCIAL_AI_LABEL_MODE=off node scripts/social-video/build-explainer.mjs');
    expect(synthetic.run).toContain('--script=scripts/social-video/examples/border-attese-settimana.json');
    expect(synthetic.run).toContain('--voice=cedar');
    expect(step(file, /^Load the OpenAI voice credential$/).run).toContain('--only-env=WORKFLOW_API_KEY');
    for (const title of [
      /^Load secrets from Remote Config$/, /^Build the videos and queue them$/, /^Commit the queue entries$/,
      /^Upload the proof artifact$/, /^Upload the QA reports$/, /^Raise the alarm/, /^Resolve the alarm/,
    ]) {
      expect(step(file, title).if).toContain("&& env.DRY_BORDER_FIXTURE == 'false'");
    }
    const evidence = step(file, /^Upload the synthetic border evidence$/) as Step & { with?: { name?: string } };
    expect(evidence.with?.name).toMatch(/^social-explainer-synthetic-border-/);
  });

  it('serialises runs, runs on main only, has permission to commit and enough time', () => {
    expect(doc.concurrency).toEqual({ group: 'social-explainer-video', 'cancel-in-progress': false });
    expect(doc.permissions).toMatchObject({ contents: 'write', issues: 'write' });
    expect(job.if).toBe("github.ref == 'refs/heads/main'");
    expect(job['timeout-minutes']).toBeGreaterThanOrEqual(45);
  });

  it('gates on the switch before spending anything', () => {
    const names = all.map((s) => s.name ?? s.uses ?? '');
    const gateAt = names.findIndex((n) => /Gate on SOCIAL_EXPLAINER_MODE/.test(n));
    expect(all[gateAt].run).toContain('--gate-run');
    expect(all[gateAt - 1].run).toContain('--only-env=SOCIAL_EXPLAINER_MODE');
    const sundaySelection = step('social-explainer-video.yml', /^Select the Sunday article for this dry run$/);
    expect(sundaySelection.if).toBe("env.DRY_LONG_CUT_WEEKDAY != 'remote-config'");
    expect(sundaySelection.run).toMatch(/\"\$SOCIAL_EXPLAINER_RUN\" != 'true'/);
    for (const s of all.slice(gateAt + 1)) {
      if (s.name === sundaySelection.name) continue;
      expect(s.if ?? '', s.name ?? s.uses).toContain('SOCIAL_EXPLAINER_RUN');
    }
  });

  it('installs the kit with its own lockfile, ffmpeg, and caches Chrome and models', () => {
    expect(all.find((s) => s.run?.includes('npm ci --prefix scripts/social-video'))).toBeTruthy();
    expect(all.find((s) => s.run?.includes('apt-get install') && s.run.includes('ffmpeg'))).toBeTruthy();
    const restore = step('social-explainer-video.yml', /Restore Chrome and model cache/);
    expect(restore.uses).toMatch(/^actions\/cache\/restore@/);
    expect(all.find((s) => s.uses?.startsWith('actions/cache@')), 'the single actions/cache saves only when the whole job succeeds').toBeUndefined();
  });

  it('saves the Chrome and model cache after the build, even when a video failed, but only if the model is verified', () => {
    const file = 'social-explainer-video.yml';
    const restore = step(file, /Restore Chrome and model cache/);
    const verify = step(file, /Verify the voice model, Praat, Chrome and transcription cache/);
    const save = step(file, /Save Chrome and model cache/);
    const build = step(file, /Build the videos/);
    const w = (x: Step) => (x as { with?: { key?: string; path?: string } }).with ?? {};
    // the key: lockfile + model manifest + Praat manifest; the same key and paths on both sides
    for (const piece of ['scripts/social-video/package-lock.json', 'model-manifest.json', 'praat-manifest.json']) expect(String(w(restore).key)).toContain(piece);
    expect(w(save).key).toBe(w(restore).key);
    expect(w(save).path).toBe(w(restore).path);
    expect(w(save).path).toContain('scripts/social-video/.cache');
    // the Chrome HyperFrames renders with lives in ~/.cache/hyperframes/chrome: it must be inside the saved paths it is verified against
    expect(w(save).path).toContain('~/.cache/hyperframes/chrome');
    // Parakeet (primary transcription engine), its sherpa-onnx runtime and Whisper (second opinion) are saved too, and the key
    // changes with their manifest: a cache saved before Parakeet existed can never be an exact hit
    for (const dir of ['parakeet', 'optional', 'whisper']) expect(w(save).path).toContain(`~/.cache/hyperframes/${dir}`);
    expect(String(w(restore).key)).toContain('asr-manifest.json');
    const install = step(file, /Install the Parakeet transcription model/);
    expect(install.run).toContain('hyperframes models install parakeet');
    expect(indexOfStep(file, install)).toBeGreaterThan(indexOfStep(file, restore));
    expect(indexOfStep(file, install)).toBeLessThan(indexOfStep(file, build));
    expect(install.if).toContain("steps.video_cache.outputs.cache-hit != 'true'");
    // order: restore → build → verify → save
    expect(indexOfStep(file, restore)).toBeLessThan(indexOfStep(file, build));
    expect(indexOfStep(file, verify)).toBeGreaterThan(indexOfStep(file, build));
    expect(indexOfStep(file, save)).toBeGreaterThan(indexOfStep(file, verify));
    // conditions: always, only for a run that built, never on a hit, never without a verified model
    expect(save.uses).toMatch(/^actions\/cache\/save@/);
    expect(save['continue-on-error']).toBe(true);
    for (const x of [verify, save]) {
      expect(x.if).toContain('always()');
      expect(x.if).toContain("env.SOCIAL_EXPLAINER_RUN == 'true'");
      expect(x.if).toContain("steps.video_cache.outputs.cache-hit != 'true'");
    }
    expect(restore.id).toBe('video_cache');
    expect(verify.id).toBe('model_verify');
    expect(verify['continue-on-error']).toBe(true);
    expect(verify.run).toContain('scripts/social-video/tools/verify-model-cache.mjs');
    expect(verify.run).not.toContain('--no-browser'); // the verification of Chrome is not optional in CI
    expect(save.if).toContain("steps.model_verify.outcome == 'success'");
    // the fail-the-run step stays last and still decides the outcome
    expect(indexOfStep(file, step(file, /Fail the run/))).toBeGreaterThan(indexOfStep(file, save));
  });

  it('writes article scripts through the Codex broker and closes it', () => {
    expect(all.find((s) => s.uses === './.github/actions/setup-claude-haiku-fallback')).toBeTruthy();
    const build = step('social-explainer-video.yml', /Build the videos/);
    expect(build.env?.CODEX_AUTH_BROKER_SOCKET).toContain('codex_auth_broker_socket');
    expect(step('social-explainer-video.yml', /Close the Codex auth broker/).run).toContain('--cleanup');
  });

  it('builds with continue-on-error so what was built is committed, then fails the run', () => {
    const build = step('social-explainer-video.yml', /Build the videos/);
    expect(build['continue-on-error']).toBe(true);
    expect(build.run).toContain('tsx scripts/post-social-explainer.mjs');
    const commit = step('social-explainer-video.yml', /Commit the queue entries/);
    expect(commit.if).toContain('always()');
    expect(indexOfStep('social-explainer-video.yml', commit)).toBeGreaterThan(indexOfStep('social-explainer-video.yml', build));
    const fail = step('social-explainer-video.yml', /Fail the run/);
    expect(fail.if).toContain("steps.build.outcome == 'failure'");
    expect(indexOfStep('social-explainer-video.yml', fail)).toBeGreaterThan(indexOfStep('social-explainer-video.yml', commit));
  });

  it('gives gh a token in the build step, where the alarm is raised and resolved', () => {
    // run 50465061170: without it gh refused, the lookup was "unreliable" and no issue was opened
    const build = step('social-explainer-video.yml', /Build the videos/);
    expect(build.env?.GH_TOKEN).toBe('${{ secrets.GITHUB_TOKEN }}');
  });

  it('closes the alarm on a live run that ended green, with the same exact title', () => {
    const resolve = step('social-explainer-video.yml', /Resolve the alarm when the run is green/);
    // never after a dry run or a failed build: only a live, fully successful run proves recovery
    expect(resolve.if).toContain('success()');
    expect(resolve.if).toContain("steps.build.outcome == 'success'");
    expect(resolve.if).toContain("env.SOCIAL_EXPLAINER_RUN == 'true'");
    expect(resolve.if).toContain("env.SOCIAL_EXPLAINER_LIVE == 'true'");
    expect(resolve['continue-on-error']).toBe(true);
    expect(resolve.env?.GH_TOKEN).toBe('${{ secrets.GITHUB_TOKEN }}');
    expect(resolve.run).toContain('--resolve');
    expect(resolve.run).toContain(`--title "${ALARM_TITLE}"`);
    expect(resolve.run).toContain('--exact-title');
    // before the alarm, which stays the last step
    const alarm = step('social-explainer-video.yml', /Raise the alarm when the run failed outside the build/);
    expect(indexOfStep('social-explainer-video.yml', resolve)).toBeLessThan(indexOfStep('social-explainer-video.yml', alarm));
  });

  it('raises the same alarm when a live run fails outside the build step', () => {
    const alarm = step('social-explainer-video.yml', /Raise the alarm when the run failed outside the build/);
    expect(alarm.if).toContain('failure()');
    // a build that failed under continue-on-error leaves the job green: its outcome is enough on its own
    expect(alarm.if).toContain("(failure() || steps.build.outcome == 'failure')");
    expect(alarm.if).toContain("env.SOCIAL_EXPLAINER_LIVE == 'true'");
    // the build step already raised it, with the failed checks, when it says so: never twice for one run
    expect(alarm.if).toContain("steps.build.outputs.alarm != 'raised'");
    expect(alarm['continue-on-error']).toBe(true);
    expect(alarm.env?.GH_TOKEN).toBe('${{ secrets.GITHUB_TOKEN }}');
    // the stable title of the build step's alarm, so the two land on ONE issue
    expect(alarm.run).toContain(`--title "${ALARM_TITLE}"`);
    expect(alarm.run).toContain('--exact-title');
    expect(alarm.run).toContain('scripts/lib/github-issue-creator.mjs');
    // last step, after the commit of the queue: a lost push is covered too
    expect(indexOfStep('social-explainer-video.yml', alarm)).toBe(all.length - 1);
  });

  it('commits both queues in one commit, with credentials loaded before the push', () => {
    const commit = step('social-explainer-video.yml', /Commit the queue entries/);
    expect(commit.if).toContain("env.SOCIAL_EXPLAINER_LIVE == 'true'");
    // the paths the workflow commits are the ones the code writes: take them from queuePathFor, not from a literal
    // that points at the live queue files
    const queueFiles = ['instagram', 'tiktok'].map((channel) => path.relative(ROOT, queuePathFor(ROOT, channel)));
    expect(commit.run).toContain(queueFiles.join(' '));
    expect(commit.run).toContain('[skip ci]');
    const run = commit.run as string;
    expect(run.indexOf('load-rc-env.mjs --only-env=GITHUB_PAT')).toBeGreaterThan(-1);
    expect(run.indexOf('load-rc-env.mjs --only-env=GITHUB_PAT')).toBeLessThan(run.indexOf('git-push-with-retry.sh'));
    // posted ledgers are the robot's: this workflow never touches them
    expect(run).not.toContain('-posted.json');
  });

  it('keeps the QA report of every video, live runs included', () => {
    const qa = step('social-explainer-video.yml', /Upload the QA reports/);
    expect(qa.if).toContain('always()');
    expect(qa.if).not.toContain('SOCIAL_EXPLAINER_LIVE');
    expect(qa['continue-on-error']).toBe(true);
    expect(qa.uses).toMatch(/^actions\/upload-artifact@/);
    expect((qa as { with?: { path?: string } }).with?.path).toContain('*-qa.json');
  });

  it('uploads the dry proof artifact with the generated captions when it did not queue', () => {
    const upload = step('social-explainer-video.yml', /Upload the proof artifact/);
    expect(upload.if).toContain("env.SOCIAL_EXPLAINER_LIVE != 'true'");
    expect(upload.uses).toMatch(/^actions\/upload-artifact@/);
    expect((upload as Step & { with?: { path?: string } }).with?.path).toBe('${{ runner.temp }}/social-explainer');
    expect(read('scripts/post-social-explainer.mjs')).toContain("path.join(outDir, 'captions.json')");
  });
});

describe('the AI label of the robot', () => {
  it('is required only for explainer-v1 entries', () => {
    expect(requiresAiLabel({ creativeVariant: 'explainer-v1' })).toBe(true);
    expect(requiresAiLabel({ creativeVariant: 'answer-voice-v1' })).toBe(false);
    expect(requiresAiLabel(undefined)).toBe(false);
  });

  it('the owner knob overrides the per-platform default', () => {
    expect(aiLabelOptions({})).toEqual({ aiLabelMode: 'on' });
    expect(aiLabelOptions({ SOCIAL_ROBOT_AI_LABEL_REQUIRED: 'false' })).toEqual({ aiLabelMode: 'on', aiLabelRequired: false });
    expect(aiLabelOptions({ SOCIAL_ROBOT_AI_LABEL_REQUIRED: 'TRUE' })).toEqual({ aiLabelMode: 'on', aiLabelRequired: true });
    expect(aiLabelOptions({ SOCIAL_ROBOT_AI_LABEL_REQUIRED: 'boh' })).toEqual({ aiLabelMode: 'on' });
  });

  it.each([
    "AI-generated content",
    'Contenuti generati dall\'IA',
    'Contenuto generato da IA',
    'KI-generierter Inhalt'.replace('KI-generierter', 'KI-generiert'),
    "Contenu généré par l'IA",
  ])('TikTok selector matches «%s»', (label) => {
    expect(RX.ttAiLabel.test(label)).toBe(true);
  });

  it.each(['Add AI label', 'Aggiungi etichetta IA', 'KI-Kennzeichnung', 'Étiquette IA'])('Instagram selector matches «%s»', (label) => {
    expect(RX.igAiLabel.test(label)).toBe(true);
  });

  it('does not match unrelated settings', () => {
    for (const label of ['Allow comments', 'Consenti commenti', 'Show more', 'Mostra altro']) {
      expect(RX.ttAiLabel.test(label)).toBe(false);
      expect(RX.igAiLabel.test(label)).toBe(false);
    }
  });

  it('the expander labels are exact, so a long sentence is never clicked', () => {
    expect(RX.ttShowMore.test('Mostra altro')).toBe(true);
    expect(RX.ttShowMore.test('Mostra altro e disattiva tutto')).toBe(false);
  });

  it('keeps explainer-v1 in the literal sets of flows.mjs (the launchd snapshot copies no lib files for it)', () => {
    const source = read('scripts/social-robot/lib/flows.mjs');
    expect(source).toMatch(/TIKTOK_SPOKEN_CREATIVES = new Set\(\[[^\]]*'explainer-v1'/);
    expect(source).toMatch(/AI_LABEL_CREATIVES = new Set\(\['explainer-v1'\]\)/);
    expect(source).not.toMatch(/^import .*social-explainer/m);
  });

  it('the robot journals the outcome of the label', () => {
    const robot = read('scripts/social-robot/lib/robot.mjs');
    expect(robot.match(/aiLabel: res\.aiLabel/g)?.length).toBeGreaterThanOrEqual(4);
    expect(robot).toContain("'ai-label-missing'");
    // an unconfirmed hold or a platform pause is for a pressed post, not for a missing label
    const cadence = read('scripts/social-robot/lib/cadence.mjs');
    expect(cadence).not.toContain('ai-label-missing');
  });
});
