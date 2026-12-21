import { describe, expect, it } from 'vitest';
import {
  GROUP_IDS,
  launchInWindow,
  loadGroupPlan,
  loadMemberDurations,
  lptOrder,
  runGroup,
  stripRelayEnv,
  stripRelayLines,
} from '../scripts/ci/crawler-group-launcher.mjs';
import { _resetStepTiming, stepTiming } from '../scripts/lib/step-timing.mjs';

const member = (slug: string) => ({ slug });
const durations = (members: Record<string, number>) => ({ members });
const slugs = (list: Array<{ slug: string }>) => list.map((m) => m.slug);

describe('ordine di lancio LPT', () => {
  it('mette per primi i membri piu\' lunghi e tiene l\'ordine del roster a parita\'', () => {
    const order = lptOrder([member('a'), member('b'), member('c'), member('d'), member('e')], durations({ a: 2, b: 40, c: 2, d: 10, e: 40 }));
    expect(slugs(order)).toEqual(['b', 'e', 'd', 'a', 'c']);
  });

  it('un membro assente dal file conta come breve e segue il roster dopo i lunghi', () => {
    const order = lptOrder([member('a'), member('nuovo'), member('c'), member('d')], durations({ a: 9, c: 12 }));
    expect(slugs(order)).toEqual(['c', 'a', 'nuovo', 'd']);
  });

  it('senza file dei suggerimenti l\'ordine resta quello del roster', () => {
    const none = loadMemberDurations('/percorso/che/non/esiste.json');
    expect(none).toEqual({ members: {} });
    expect(slugs(lptOrder([member('x'), member('y'), member('z')], none))).toEqual(['x', 'y', 'z']);
  });

  it('il file committed nomina solo membri del roster, con valori da lunghi e non assurdi', () => {
    const hints = loadMemberDurations();
    const roster = new Set(GROUP_IDS.flatMap((group: string) => slugs(loadGroupPlan(group).members)));
    expect(roster.size).toBeGreaterThan(700);
    const named = Object.keys(hints.members);
    expect(named.length).toBeGreaterThan(10);
    for (const slug of named) expect(roster.has(slug), slug).toBe(true);
    for (const value of Object.values(hints.members) as number[]) {
      expect(value).toBeGreaterThanOrEqual(8);
      expect(value).toBeLessThan(120);
    }
    // locarno-film-festival: i 40 minuti misurati erano un download, non il crawl
    expect(named).not.toContain('locarno-film-festival');
  });

  it('il gruppo 15 parte dal membro piu\' lungo del file, non dal primo del roster', () => {
    const members = loadGroupPlan('15').members;
    expect(members.length).toBeGreaterThan(5);
    const first = lptOrder(members)[0];
    const hints = loadMemberDurations().members as Record<string, number>;
    const best = Math.max(...members.map((m: { slug: string }) => hints[m.slug] ?? 0));
    expect(hints[first.slug]).toBe(best);
  });
});

describe('finestra di lancio', () => {
  it('rimuove lo slot privato dal corpo di lancio generato per stadt-chur', () => {
    const relay = loadGroupPlan('14').members.find((entry: { slug: string }) => entry.slug === 'stadt-chur');
    expect(relay?.launch.run).toContain("export CRAWLER_LAUNCH_RELAY_SLOT='relay-stadt-chur.lock'");
    expect(stripRelayLines(relay!.launch.run)).not.toContain('CRAWLER_LAUNCH_RELAY_SLOT');
    expect(stripRelayEnv(relay!.launch.env ?? {})).not.toHaveProperty('CRAWLER_LAUNCH_RELAY_SLOT');
  });

  it('runGroup passa il corpo di lancio a stripRelayLines nella finestra', () => {
    const [launchBody] = runGroup.toString().match(
      /launchInWindow\(\{\s*members:\s*launchOrder,\s*windowSize,\s*launch:\s*async\s*\(member\)\s*=>\s*\{([\s\S]*?)\n\s*\},\s*isFinished:/u,
    )?.slice(1) ?? [];
    expect(launchBody).toMatch(
      /return execute\(member\.launch,\s*\{\s*id:[^\n]+,\s*run:\s*stripRelayLines\(member\.launch\.run\)/u,
    );
  });

  it('non tiene mai piu\' di `windowSize` membri senza risultato e lancia nell\'ordine dato', async () => {
    const finishAfter: Record<string, number> = { b: 5, e: 2, d: 3, a: 1, c: 1 };
    const launchedAt: Record<string, number> = {};
    const finished = new Set<string>();
    const events: string[] = [];
    let tick = 0;
    let max = 0;
    const inFlight = () => Object.keys(launchedAt).filter((slug) => !finished.has(slug)).length;
    const result = await launchInWindow({
      members: ['b', 'e', 'd', 'a', 'c'].map(member),
      windowSize: 2,
      launch: async (m: { slug: string }) => { events.push(m.slug); launchedAt[m.slug] = tick; max = Math.max(max, inFlight()); },
      isFinished: (m: { slug: string }) => finished.has(m.slug),
      sleep: async () => {
        tick += 1;
        for (const [slug, after] of Object.entries(finishAfter)) if (slug in launchedAt && tick - launchedAt[slug] >= after) finished.add(slug);
      },
      pollMs: 1,
    });
    expect(events).toEqual(['b', 'e', 'd', 'a', 'c']);
    expect(result.launched).toEqual(['b', 'e', 'd', 'a', 'c']);
    expect(max).toBeLessThanOrEqual(2);
    expect(result.timedOut).toBe(0);
  });

  it('senza finestra valida lancia tutto subito, come prima', async () => {
    for (const windowSize of [Number.NaN, 0, undefined]) {
      const events: string[] = [];
      await launchInWindow({
        members: ['a', 'b', 'c'].map(member),
        windowSize: windowSize as number,
        launch: async (m: { slug: string }) => { events.push(m.slug); },
        isFinished: () => false,
        sleep: async () => { throw new Error('non deve attendere'); },
      });
      expect(events).toEqual(['a', 'b', 'c']);
    }
  });

  it('un membro che non scrive mai il risultato non blocca il gruppo: dopo maxWaitMs si lancia il successivo', async () => {
    const events: string[] = [];
    const result = await launchInWindow({
      members: ['a', 'b', 'c'].map(member),
      windowSize: 1,
      launch: async (m: { slug: string }) => { events.push(m.slug); },
      isFinished: () => false,
      sleep: async () => {},
      pollMs: 10,
      maxWaitMs: 30,
    });
    expect(events).toEqual(['a', 'b', 'c']);
    expect(result.timedOut).toBe(2);
  });
});

describe('timestamp per passo', () => {
  it('scrive una riga JSON con il prefisso fisso, l\'ora, il tempo dal processo e dal passo precedente', () => {
    _resetStepTiming();
    const lines: string[] = [];
    let now = Date.parse('2026-12-17T21:00:00.000Z');
    const options = { now: () => now, uptimeSeconds: () => 41.23, write: (line: string) => lines.push(line), env: { JOBS_HOUSEKEEPING_SCOPE: 'membro-di-prova' } as NodeJS.ProcessEnv, registerExit: false };
    stepTiming('step5-localize-start', { jobs: 3 }, options);
    now += 85_000;
    stepTiming('step5-localize-end', {}, options);
    expect(lines[0].startsWith('[step-timing] ')).toBe(true);
    const first = JSON.parse(lines[0].slice('[step-timing] '.length));
    expect(first).toMatchObject({ step: 'step5-localize-start', member: 'membro-di-prova', at: '2026-12-17T21:00:00.000Z', sinceProcessMs: 41230, sinceLastMs: null, jobs: 3 });
    expect(JSON.parse(lines[1].slice('[step-timing] '.length)).sinceLastMs).toBe(85_000);
    _resetStepTiming();
  });

  it('un sink che fallisce non cambia l\'esito', () => {
    _resetStepTiming();
    expect(() => stepTiming('x', {}, { write: () => { throw new Error('sink rotto'); }, registerExit: false })).not.toThrow();
    _resetStepTiming();
  });
});
