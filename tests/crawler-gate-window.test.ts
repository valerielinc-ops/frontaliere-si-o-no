import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const execFileSync = vi.fn();
vi.mock('node:child_process', () => {
  const mock = { execFileSync: (...args: unknown[]) => execFileSync(...args) };
  return { ...mock, default: mock };
});

const gw = await import('../scripts/ci/crawler-gate-window.mjs');
const plan = await import('../scripts/ci/crawler-wave-plan.mjs');
const { createGithubIssue, crawlerGateWindowFromEnv } = await import('../scripts/lib/github-issue-creator.mjs');

const ISO = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3600 * 1000).toISOString();

describe('finestra del gate = 3 x intervallo della fascia, minimo 96 h', () => {
  it('specchia le fasce del piano d\'ondata', () => {
    for (const def of plan.TIER_DEFINITIONS) expect(gw.TIER_INTERVAL_HOURS[def.tier]).toBe(def.intervalHours);
    expect(Object.keys(gw.TIER_INTERVAL_HOURS).map(Number).sort()).toEqual(plan.TIER_DEFINITIONS.map((d) => d.tier).sort());
    expect(gw.DEFAULT_TIER).toBe(plan.DEFAULT_TIER);
    expect(plan.DEFAULT_TIER).toBe(1);
  });
  it('giornaliera 96 h (3x24=72 sale al minimo), 2 giorni 144 h, 4 giorni 288 h', () => {
    expect(gw.gateWindowHoursForTier(1)).toBe(96);
    expect(gw.gateWindowHoursForTier(2)).toBe(144);
    expect(gw.gateWindowHoursForTier(4)).toBe(288);
    expect(gw.gateWindowHoursForTier(99)).toBe(96); // fascia ignota = la fascia di default (giornaliera), come tierOf
  });
  it('legge crawler-wave-tiers.json con la stessa regola di tierOf (chiave = basename della slice, override, default giornaliero)', () => {
    const doc = { tiers: { 1: 'alpha', 2: 'beta,gamma' }, overrides: { gamma: { tier: 1 } } };
    const m = (slug: string, slice: string | null, crawlerId?: string) => ({ slug, slice, crawlerId: crawlerId ?? slug });
    const members = [
      m('alpha', 'data/jobs/by-crawler/alpha.json'), m('beta', 'data/jobs/by-crawler/beta.json'),
      m('gamma', 'data/jobs/by-crawler/gamma.json'), m('efg', 'data/jobs/by-crawler/efg-international.json', 'efg-international'),
      m('nuovo', null),
    ];
    for (const member of members) {
      expect(gw.tierOfMember(member, doc)).toBe(plan.tierOf(gw.tierKeyOf(member), doc, {}));
    }
    expect(gw.crawlerGateWindows(members, doc)).toEqual({ '*': 96, alpha: 96, beta: 144, gamma: 96, efg: 96, nuovo: 96 });
  });
  it('il file reale e\' valido e ogni valore e\' >= 96', () => {
    const doc = gw.readTiersDoc();
    expect(doc?.tiers).toBeTruthy();
    const windows = gw.crawlerGateWindows([{ slug: 'coop-ticino', slice: 'data/jobs/by-crawler/coop-ticino.json' }, { slug: 'felfel', slice: 'data/jobs/by-crawler/felfel.json' }], doc);
    expect(windows['coop-ticino']).toBe(96);
    expect(windows.felfel).toBe(96); // dal 17-12 tutti giornalieri: il minimo
  });
  it('un file illeggibile non rompe: solo il minimo', () => {
    expect(gw.crawlerGateWindows([{ slug: 'x', slice: null }], gw.readTiersDoc('/nonexistent.json'))).toEqual({ '*': 96, x: 96 });
  });
});

describe('il creatore usa la finestra per membro solo se la variabile c\'e\'', () => {
  it('crawlerGateWindowFromEnv: slug esatto, poi "*", altrimenti null; titoli non crawler ignorati', () => {
    const env = { CRAWLER_FAILURE_GATE_WINDOWS: JSON.stringify({ '*': 96, felfel: 144 }) };
    expect(crawlerGateWindowFromEnv('Crawler Failure: Run felfel', env)).toBe(144);
    expect(crawlerGateWindowFromEnv('Crawler Failure: Run altro', env)).toBe(96);
    expect(crawlerGateWindowFromEnv('Workflow Failure: Crawler Group 03', env)).toBeNull();
    expect(crawlerGateWindowFromEnv('Crawler Failure: Run felfel', {})).toBeNull();
    expect(crawlerGateWindowFromEnv('Crawler Failure: Run felfel', { CRAWLER_FAILURE_GATE_WINDOWS: 'non json' })).toBeNull();
  });

  const key = 'transient-key: Crawler Failure: Run felfel';
  function arrange() {
    execFileSync.mockReset();
    execFileSync.mockImplementation((_c: string, args: string[]) => {
      if (args[0] === 'issue' && args[1] === 'list') {
        const isLedger = args.some((a) => typeof a === 'string' && a.includes('Crawler transient failures'));
        return isLedger ? JSON.stringify([{ number: 7, title: 'Crawler transient failures (rolling ledger)', url: 'u', closedAt: null }]) : '[]';
      }
      if (args[0] === 'issue' && args[1] === 'view') {
        // due occorrenze precedenti a 24 h e 60 h: dentro 96 h, fuori da 48 h (la seconda)
        return JSON.stringify({ comments: [{ createdAt: ISO(24), body: key }, { createdAt: ISO(60), body: key }] });
      }
      if (args[0] === 'issue' && args[1] === 'create') return 'https://github.com/o/r/issues/90';
      return '';
    });
  }
  const run = () => createGithubIssue({ title: 'Crawler Failure: Run felfel', description: 'x', priority: 2, labels: ['Bug'], workflow: 'Run felfel' } as any);
  const created = () => execFileSync.mock.calls.filter((c) => c[1][0] === 'issue' && c[1][1] === 'create').map((c) => c[1][c[1].indexOf('--title') + 1]);

  beforeEach(() => { delete process.env.CRAWLER_FAILURE_GATE_WINDOWS; });
  afterEach(() => { delete process.env.CRAWLER_FAILURE_GATE_WINDOWS; });

  it('senza la variabile resta il default di 48 h: la seconda occorrenza non conta (comportamento invariato)', async () => {
    arrange();
    const res: any = await run();
    expect(res.ledger).toBe(true);
    expect(created()).not.toContain('Crawler Failure: Run felfel');
  });
  it('con 144 h (fascia 2) le due occorrenze contano: la terza apre la issue vera', async () => {
    arrange();
    process.env.CRAWLER_FAILURE_GATE_WINDOWS = JSON.stringify({ '*': 96, felfel: 144 });
    const res: any = await run();
    expect(res.number).toBe(90);
    expect(created()).toContain('Crawler Failure: Run felfel');
  });
  it('un --gate-window-hours esplicito vince sulla variabile', async () => {
    arrange();
    process.env.CRAWLER_FAILURE_GATE_WINDOWS = JSON.stringify({ felfel: 144 });
    const res: any = await createGithubIssue({ title: 'Crawler Failure: Run felfel', description: 'x', priority: 2, labels: ['Bug'], gateWindowHours: 48 } as any);
    expect(res.ledger).toBe(true);
  });
});

describe('issue di gruppo: 96 h', () => {
  it('il reporter di gruppo passa gateWindowHours 96', async () => {
    const mod = await import('../scripts/ci/crawler-wave-report.mjs');
    const out = await mod.reportGroupOutcome({
      group: '03', result: { ok: false, phase: 'commit', exitCode: 42, mode: 'commit' }, mode: 'commit',
      env: { GH_TOKEN: 'x', GH_REPO: 'valerielinc-ops/frontaliere-si-o-no' }, log: () => {},
      create: async (r: any) => r,
    });
    expect(out.report.gateWindowHours).toBe(96);
    expect(mod.GROUP_GATE_WINDOW_HOURS).toBe(96);
  });
});
