import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { RC_TO_ENV } from '../scripts/load-rc-env.mjs';
import {
  captionFingerprint, resolveThreadsWebMode, runThreadsWeb, threadsWebCandidates, threadsWebCaption,
} from '../scripts/social-robot/lib/threads-web.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const roots: string[] = [];
afterAll(() => roots.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const HOUR = 3_600_000;
const now = new Date(Date.now());
const BIO = '🔎 Per dettagli e fonti: link in bio.';
const entry = (id: string, ageHours = 1, extra = {}) => ({
  id,
  createdAt: new Date(now.getTime() - ageHours * HOUR).toISOString(),
  caption: `Domanda di prova ${id}\n\nPrima voce inventata\n\n${BIO}`,
  video: { url: `https://cdn.frontaliereticino.ch/images/social/instagram/${id}.mp4`, sha256: `sha-${id}`, explainer: {} },
  ...extra,
});

function harness(queue: unknown[], flowResult: (args: any) => Promise<any>) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'threads-web-'));
  roots.push(stateDir);
  const calls: any[] = [];
  const issues: string[] = [];
  const run = (mode = 'live') => runThreadsWeb({
    mode,
    stateDir,
    now: () => now,
    readQueue: () => ({ pending: queue }),
    openPage: async () => ({}),
    download: async () => '/dev/null',
    flow: async (args: any) => { calls.push(args); return flowResult(args); },
    reportIssue: async ({ description }: any) => { issues.push(description); },
    log: { warn: () => {} },
  });
  return { run, calls, issues, stateDir };
}

describe('Threads dal profilo del robot', () => {
  it('è spento di default e cede il passo al publisher via API', () => {
    expect(resolveThreadsWebMode({})).toBe('off');
    expect(resolveThreadsWebMode({ SOCIAL_THREADS_WEB_MODE: 'Live ' })).toBe('live');
    expect(resolveThreadsWebMode({ SOCIAL_THREADS_WEB_MODE: 'live', SOCIAL_VIDEO_THREADS_MODE: 'live' })).toBe('off');
  });

  it('il flag arriva al robot da Remote Config', () => {
    expect(RC_TO_ENV.SOCIAL_THREADS_WEB_MODE).toContain('SOCIAL_THREADS_WEB_MODE');
    expect(fs.readFileSync(path.join(ROOT, 'scripts/social-robot/launchd.sh'), 'utf8')).toMatch(/--only-env=[^ ]*SOCIAL_THREADS_WEB_MODE/);
  });

  it('accorcia il corpo e tiene il rimando alle fonti entro 500 caratteri', () => {
    const caption = threadsWebCaption(`${'parola '.repeat(120)}\n\n${BIO}`);
    expect(caption.length).toBeLessThanOrEqual(500);
    expect(caption.endsWith(BIO)).toBe(true);
  });

  it('due testi con lo stesso inizio restano distinti', () => {
    const head = 'Titolo che si ripete ogni giorno. '.repeat(7);
    expect(captionFingerprint(`${head}Voce di lunedì`)).not.toBe(captionFingerprint(`${head}Voce di martedì`));
  });

  it('sceglie il video più recente e scarta quelli vecchi o senza kit', () => {
    const picked = threadsWebCandidates([{ pending: [
      entry('vecchio', 40), entry('prima', 5), entry('ultima', 1),
      entry('legacy', 1, { video: { url: 'u', sha256: 'x' } }),
    ] }], now);
    expect(picked.map((e: any) => e.id)).toEqual(['ultima', 'prima']);
  });

  it('pubblica una volta al giorno', async () => {
    const h = harness([entry('a')], async ({ beforePress }) => { beforePress(); return { status: 'posted', permalink: '/p' }; });
    expect((await h.run()).status).toBe('posted');
    expect((await h.run()).status).toBe('daily-cap');
    expect(h.calls).toHaveLength(1);
  });

  it('dopo un clic senza prova non ripreme', async () => {
    const h = harness([entry('a')], async ({ beforePress }) => { beforePress(); throw new Error('rete'); });
    expect((await h.run()).status).toBe('unconfirmed');
    const page = {
      goto: async () => {},
      getByText: () => ({ first: () => ({ waitFor: async () => {} }) }),
      locator: () => ({ innerText: async () => captionFingerprint(entry('a').caption) }),
    };
    const second = await runThreadsWeb({
      mode: 'live', stateDir: h.stateDir, now: () => now, readQueue: () => ({ pending: [entry('a')] }),
      openPage: async () => page, flow: async () => { throw new Error('non deve ripremere'); }, log: { warn: () => {} },
    });
    expect(second.status).toBe('posted');
    expect(h.calls).toHaveLength(1);
    expect(h.issues).toHaveLength(1);
  }, 30_000);

  it('in prova a secco non scrive alcuna pubblicazione', async () => {
    const h = harness([entry('a')], async ({ dryRun }) => ({ status: dryRun ? 'dry' : 'posted' }));
    expect((await h.run('dry')).status).toBe('dry');
    const state = JSON.parse(fs.readFileSync(path.join(h.stateDir, 'threads-web.json'), 'utf8'));
    expect(state.posts).toEqual([]);
  });

  it('uno stato illeggibile ferma la pubblicazione', async () => {
    const h = harness([entry('a')], async () => ({ status: 'posted' }));
    fs.writeFileSync(path.join(h.stateDir, 'threads-web.json'), '{rotto');
    expect((await h.run()).status).toBe('error');
    expect(h.calls).toHaveLength(0);
  });
});
