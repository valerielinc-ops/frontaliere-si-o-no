// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dispatchAstraArticles } from '../scripts/dispatch-astra-articles.mjs';
import {
  articleHoldReason,
  articleJobId,
  articleRunId,
  buildArticleOutbox,
  settleQueuedEntry,
  supersedeOlderPeriods,
} from '../scripts/lib/astra-article-outbox.mjs';

const NOW = new Date('2027-01-02T09:00:00.000Z');
const entry = (cadence: string, period: string, section: string, extra = {}) => ({
  key: `${cadence}/${period}/${section}`, cadence, period, section,
  url: `stats-astra://${cadence}/${period}/${section}`, status: 'pending', createdAt: '2026-12-12T00:00:00.000Z', ...extra,
});
const CONFIG = {
  paused: false, dispatch: 'auto', dispatchSections: ['canton-ti', 'svizzera'], pressSections: ['canton-ti', 'svizzera'],
  maxDaily: 390, maxLaunchDaily: 900, sectionDailyCap: 1, pressSectionDailyCap: 15,
};

/** Firestore in memoria con le sole operazioni usate dallo script. */
function fakeDb(docs: Record<string, any>) {
  const snap = (path: string) => ({ exists: path in docs, data: () => docs[path] });
  const write = (path: string, value: any, merge = false) => {
    const before = docs[path] ?? {};
    docs[path] = merge
      ? { ...before, ...value, launchedBySection: { ...before.launchedBySection, ...value.launchedBySection } }
      : value;
  };
  const doc = (path: string) => ({
    path,
    get: async () => snap(path),
    update: async (value: any) => write(path, { ...docs[path], ...value }),
  });
  return {
    docs,
    doc,
    collection: (name: string) => ({ where: () => ({ active: name }) }),
    runTransaction: async (fn: any) => fn({
      get: async (ref: any) => ref.active
        ? { docs: Object.keys(docs).filter((p) => p.startsWith(`${ref.active}/`) && docs[p].active).map((p) => ({ data: () => docs[p] })) }
        : snap(ref.path),
      set: (ref: any, value: any, options?: any) => write(ref.path, value, options?.merge),
      update: (ref: any, value: any) => write(ref.path, { ...docs[ref.path], ...value }),
    }),
  };
}
const run = (db: any, options = {}) => dispatchAstraArticles({ db, now: NOW, log: () => {}, ...options });
const statusOf = (db: any) => Object.fromEntries(db.docs['config/astra_vehicle_stats'].articleOutbox.map((e: any) => [e.key, e.status]));

describe('richieste di articoli ASTRA verso il generatore del corpus', () => {
  it('conserva la cadenza: un periodo nuovo apre una settimanale o due mensili, uno gia\' visto nessuna', () => {
    const previous = { weekly: { latest: { period: '2026-W52' } }, monthly: { latest: { period: '2026-12' } }, articleOutbox: [] };
    const keys = (week: string, month: string) => buildArticleOutbox(previous, week, month, 'x').map((e: any) => e.key);
    expect(keys('2026-W53', '2026-12')).toEqual(['weekly/2026-W53/frontaliere']);
    expect(keys('2026-W52', '2027-01')).toEqual(['monthly/2027-01/frontaliere', 'monthly/2027-01/svizzera']);
    expect(keys('2026-W52', '2026-12')).toEqual([]);
  });

  it('il refresh non perde le richieste chiuse ne\' quelle consegnate', () => {
    const statuses = ['queued', 'generated', 'drafted', 'superseded', 'failed', 'dispatched'];
    const articleOutbox = statuses.map((status, i) => entry('weekly', `2026-W4${i}`, 'frontaliere', { status }));
    expect(buildArticleOutbox({ articleOutbox }, '', '', 'x').map((e: any) => e.status)).toEqual(statuses);
  });

  it('dell\'arretrato consegna solo l\'ultima settimana e chiude le altre con il motivo', async () => {
    const db = fakeDb({
      'config/corpus_runner': CONFIG,
      'corpus_runner_stats/2027-01-02': { launched: 10, generated: 5, launchedBySection: { svizzera: 4 } },
      'config/astra_vehicle_stats': { articleOutbox: ['50', '51', '52', '53'].map((w) => entry('weekly', `2026-W${w}`, 'frontaliere')) },
    });
    const { queued } = await run(db);
    expect(queued).toEqual(['weekly/2026-W53/frontaliere']);
    expect(statusOf(db)).toEqual({
      'weekly/2026-W50/frontaliere': 'superseded', 'weekly/2026-W51/frontaliere': 'superseded',
      'weekly/2026-W52/frontaliere': 'superseded', 'weekly/2026-W53/frontaliere': 'queued',
    });
    expect(db.docs['config/astra_vehicle_stats'].articleOutbox[0])
      .toMatchObject({ supersededBy: '2026-W53', reason: expect.stringContaining('2026-W53') });
    // Contratto del runner: `enqueue` in runner/lib/vm-dispatch.mjs, argomenti di steps/generate.sh.
    const url = 'stats-astra://weekly/2026-W53/frontaliere';
    expect(db.docs[`corpus_runner_queue/${articleJobId(url)}`]).toEqual({
      kind: 'generate', args: ['generate', '--section', 'canton-ti', '--url', url], env: { STATS_ASTRA_CANTON_TI: '1' },
      status: 'queued', active: true, queuedAt: NOW, attempts: 0,
    });
    expect(db.docs['corpus_runner_stats/2027-01-02']).toMatchObject({ launched: 11, launchedBySection: { svizzera: 4, 'canton-ti': 1 } });
  });

  it('stesso periodo = un solo articolo: un secondo giro non riconsegna', async () => {
    const db = fakeDb({
      'config/corpus_runner': CONFIG,
      'config/astra_vehicle_stats': { articleOutbox: [entry('monthly', '2026-12', 'svizzera')] },
    });
    await run(db);
    expect((await run(db)).queued).toEqual([]);
    const [item] = db.docs['config/astra_vehicle_stats'].articleOutbox;
    db.docs[`corpus_runner_queue/${articleJobId(item.url)}`] = { status: 'done', active: false, exitCode: 0 };
    db.docs[`corpus_runner_funnel/2027-01-02/runs/${articleRunId(item)}`] = { outcome: 'generated', reason: 'article' };
    expect((await run(db)).queued).toEqual([]);
    expect(statusOf(db)).toEqual({ 'monthly/2026-12/svizzera': 'generated' });
  });

  it('non riconsegna una bozza salvata: le traduzioni le riprende il generatore', async () => {
    const db = fakeDb({
      'config/corpus_runner': CONFIG,
      'config/astra_vehicle_stats': { articleOutbox: [entry('weekly', '2026-W53', 'frontaliere')] },
    });
    await run(db);
    const [item] = db.docs['config/astra_vehicle_stats'].articleOutbox;
    db.docs[`corpus_runner_queue/${articleJobId(item.url)}`] = { status: 'done', active: false, exitCode: 0 };
    db.docs[`corpus_runner_funnel/2027-01-02/runs/${articleRunId(item)}`] = {
      outcome: 'no-article', reason: 'declared',
      rows: [{ phase: 'candidate', outcome: 'rejected', reason: 'translation-incomplete' }],
    };
    expect((await run(db)).queued).toEqual([]);
    expect(statusOf(db)).toEqual({ 'weekly/2026-W53/frontaliere': 'drafted' });
  });

  it('ritenta un rifiuto al massimo tre volte, poi lo segnala', async () => {
    const db = fakeDb({
      'config/corpus_runner': CONFIG,
      'config/astra_vehicle_stats': { articleOutbox: [entry('weekly', '2026-W53', 'frontaliere')] },
    });
    let failed: string[] = [];
    let delivered = 0;
    for (let day = 0; day < 6; day += 1) {
      const result = await run(db, { now: new Date(NOW.getTime() + day * 86_400_000) });
      delivered += result.queued.length;
      failed = failed.concat(result.failed);
      const [item] = db.docs['config/astra_vehicle_stats'].articleOutbox;
      if (item.status !== 'queued') continue;
      db.docs[`corpus_runner_queue/${articleJobId(item.url)}`] = { status: 'done', active: false, exitCode: 1 };
      // Avviata dopo mezzanotte: il funnel sta sotto il giorno dopo.
      const started = new Date(Date.parse(item.queuedAt) + 86_400_000).toISOString().slice(0, 10);
      db.docs[`corpus_runner_funnel/${started}/runs/${articleRunId(item)}`] = { outcome: 'rejected-by-gate', reason: 'x' };
    }
    expect(delivered).toBe(3);
    expect(failed).toEqual(['weekly/2026-W53/frontaliere (rejected-by-gate/x)']);
    expect(statusOf(db)).toEqual({ 'weekly/2026-W53/frontaliere': 'failed' });
  });

  it('una sosta per quota non consuma tentativi e un esito illeggibile non si ripete', () => {
    const queued = entry('weekly', '2026-W53', 'frontaliere', { status: 'queued', attempts: 3, queuedAt: NOW.toISOString() });
    const settle = (job: any, outcome: any) => settleQueuedEntry(queued, { job, run: outcome, now: 'x' });
    const done = { status: 'done', active: false, exitCode: 0 };
    expect(settle(done, { outcome: 'skipped', reason: 'codex-quota-exhausted' })).toMatchObject({ status: 'pending', attempts: 2 });
    expect(settle({ active: true }, null)).toBe(queued);
    expect(settle(done, null)).toMatchObject({ status: 'dispatched', outcome: 'unknown' });
    expect(settle({ status: 'handed-off', active: false }, null)).toMatchObject({ status: 'dispatched', outcome: 'cloud-run' });
    expect(settle({ ...done, exitCode: 137 }, null)).toMatchObject({ status: 'failed', outcome: 'exit-137' });
  });

  it('resta dentro i tetti del tick', () => {
    const hold = (config = {}, stats = {}, activeJobs: any[] = []) =>
      articleHoldReason({ config: { ...CONFIG, ...config }, stats, activeJobs, section: 'canton-ti' });
    const job = { kind: 'generate', args: ['generate', '--section', 'canton-ti'] };
    expect(hold()).toBeNull();
    expect(hold({ paused: true })).toMatch(/pausa/);
    expect(hold({ dispatch: 'run' })).toMatch(/coda/);
    expect(hold({ dispatchSections: ['svizzera'] })).toMatch(/coda/);
    expect(hold({ maxDaily: 6 }, { generated: 5 }, [job])).toMatch(/di articoli/);
    expect(hold({}, { launched: 900 })).toMatch(/lanci/);
    expect(hold({}, { sections: { 'canton-ti': 14 } }, [job])).toMatch(/sezione/);
  });

  it('una richiesta che trova un tetto raggiunto resta in attesa; --reopen riapre una mensile chiusa', async () => {
    const db = fakeDb({
      'config/corpus_runner': { ...CONFIG, maxLaunchDaily: 0 },
      'config/astra_vehicle_stats': { articleOutbox: [entry('monthly', '2026-12', 'svizzera', { status: 'dispatched' })] },
    });
    expect((await run(db)).queued).toEqual([]);
    expect(statusOf(db)).toEqual({ 'monthly/2026-12/svizzera': 'dispatched' });
    await run(db, { reopen: ['monthly/2026-12/svizzera'] });
    expect(statusOf(db)).toEqual({ 'monthly/2026-12/svizzera': 'pending' });
    await expect(run(db, { reopen: ['monthly/2099-01/svizzera'] })).rejects.toThrow('inesistenti');
  });

  it('una settimana gia\' consegnata non viene chiusa da una piu\' recente', () => {
    const outbox = [entry('weekly', '2026-W52', 'frontaliere', { status: 'queued' }), entry('weekly', '2026-W53', 'frontaliere')];
    expect(supersedeOlderPeriods(outbox, 'x').map((e: any) => e.status)).toEqual(['queued', 'pending']);
  });

  it('il workflow consegna dopo il refresh e non chiama piu\' il vecchio repository', () => {
    const workflow = readFileSync(new URL('../.github/workflows/refresh-astra-vehicle-stats.yml', import.meta.url), 'utf8');
    expect(workflow.indexOf('node scripts/dispatch-astra-articles.mjs'))
      .toBeGreaterThan(workflow.indexOf('node scripts/refresh-astra-vehicle-stats.mjs'));
    expect(workflow).not.toMatch(/CORPUS_|generate-article\.yml/);
  });
});
