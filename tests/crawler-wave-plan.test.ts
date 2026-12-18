import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TIER,
  DUE_SLACK_HOURS,
  TIERS_PATH,
  allRosterMembers,
  computeTiers,
  expandTiers,
  packTiers,
  healthKeyOf,
  intervalHoursForTier,
  planGroup,
  regenerateTiers,
  tierOf,
  validateTiersDoc,
  backoffMultiplier,
  BACKOFF_MAX_INTERVAL_HOURS,
} from '../scripts/ci/crawler-wave-plan.mjs';
import { loadGroupPlan } from '../scripts/ci/crawler-group-launcher.mjs';

const NOW = new Date('2026-12-15T21:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

describe('fasce delle ondate crawler', () => {
  it('tutti i membri sono giornalieri, qualunque sia il rango; le fasce 2 e 4 esistono solo per override', () => {
    const keys = Array.from({ length: 721 }, (_, i) => `k${String(i).padStart(3, '0')}`);
    const crawlers = Object.fromEntries(keys.map((key, i) => [key, { _lastObservedJobs: 1000 - i }]));
    const tiers = computeTiers({ crawlers }, keys);
    expect(new Set(Object.values(tiers))).toEqual(new Set([1]));
    expect(Object.keys(tiers)).toHaveLength(721);
    // anche un membro senza annunci osservati e uno senza voce nel health
    expect(Object.values(computeTiers({ crawlers: {} }, ['a', 'b']))).toEqual([1, 1]);
    expect([1, 2, 4].map(intervalHoursForTier)).toEqual([24, 48, 96]);
    expect(() => intervalHoursForTier(3)).toThrow();
    expect(DEFAULT_TIER).toBe(1);
    expect(DUE_SLACK_HOURS).toBe(8);
  });

  it('un override per chiave vince su file e calcolo', () => {
    expect(tierOf('a', { tiers: { a: 4 }, overrides: { a: { tier: 1 } } }, { a: 2 })).toBe(1);
    expect(tierOf('a', { tiers: { a: 4 } }, { a: 2 })).toBe(4);
    expect(tierOf('a', { tiers: { 4: 'a,b', 1: 'c' } }, { a: 2 })).toBe(4);
    expect(tierOf('a', null, { a: 2 })).toBe(2);
    expect(tierOf('nuovo', null, {})).toBe(1);
    expect(tierOf('nuovo', { overrides: { nuovo: { tier: 4 } } }, {})).toBe(4); // la valvola per rallentare un membro
  });

  it('il file delle fasce non ha voci stantie; un membro del roster assente dal file riceve la fascia di default', () => {
    const doc = JSON.parse(fs.readFileSync(TIERS_PATH, 'utf8'));
    const keys = allRosterMembers().map(healthKeyOf);
    // il roster cresce quando il ciclo automatico aggiunge un crawler: un membro nuovo, non ancora nel file, NON
    // deve far diventare rosso main (il piano gli da' la fascia calcolata, cioe' la giornaliera).
    // Quello che il file non puo' avere sono voci di membri che nel roster non ci sono piu'.
    expect(keys.length).toBeGreaterThanOrEqual(721);
    const inFile = Object.keys(expandTiers(doc));
    const stale = inFile.filter((key) => !keys.includes(key));
    expect(stale, `voci stantie nel file delle fasce: ${stale.join(', ')}`).toEqual([]);
    const missing = keys.filter((key) => !inFile.includes(key));
    for (const key of missing) expect(tierOf(key, doc, {}), `fascia di default di ${key}`).toBe(1);
    expect(Object.values(expandTiers(doc)).every((tier) => tier === 1)).toBe(true);
    // la fascia calcolata (rango per annunci osservati) vince sul default quando c'e'
    expect(tierOf('membro-nuovo', doc, { 'membro-nuovo': 1 })).toBe(1);
    expect(packTiers(expandTiers(doc))).toEqual(doc.tiers);
    expect(regenerateTiers({ health: { crawlers: {} }, previous: doc, now: NOW }).overrides).toEqual(doc.overrides);
  });
});

describe('membri dovuti di un gruppo', () => {
  const plan = loadGroupPlan('02');
  const keys = plan.members.map(healthKeyOf);
  const health = (age: Record<string, number>, extra: Record<string, object> = {}) => ({
    crawlers: Object.fromEntries(keys.map((key) => [key, { _lastObservedJobs: 1, _lastObservedFreshnessAt: hoursAgo(age[key] ?? 0), ...(extra[key] ?? {}) }])),
  });
  const tiersDoc = { tiers: Object.fromEntries(keys.map((key) => [key, 1])), overrides: {} };

  it('e\' dovuto da (intervallo - DUE_SLACK_HOURS) in poi', () => {
    const [a, b] = keys;
    const result = planGroup({ group: '02', plan, health: health({ [a]: 24 - DUE_SLACK_HOURS, [b]: 24 - DUE_SLACK_HOURS - 1 }), tiersDoc, now: NOW });
    expect(result.due).toContain(plan.members[0].slug);
    expect(result.due).not.toContain(plan.members[1].slug);
    expect(result.forced).toBeNull();
  });

  it('un gruppo ha sempre almeno un membro (altrimenti il ledger lo legge not_persisted)', () => {
    const result = planGroup({ group: '02', plan, health: health({}), tiersDoc, now: NOW });
    expect(result.due).toHaveLength(1);
    expect(result.forced).toBe(result.due[0]);
  });

  it('un membro in cooldown con ripresa futura non e\' dovuto', () => {
    const [a] = keys;
    const result = planGroup({
      group: '02', plan, tiersDoc, now: NOW,
      health: health({ [a]: 100 }, { [a]: { status: 'rate-limited-cooldown', _lastObservedRateLimit: { nextAttemptAfter: new Date(NOW.getTime() + 3_600_000).toISOString() } } }),
    });
    expect(result.due).not.toContain(plan.members[0].slug);
    expect(result.skipped.find((item: { slug: string }) => item.slug === plan.members[0].slug)?.reason).toBe('cooldown');
  });

  it('senza freschezza nota e\' dovuto; il gruppo di quarantena esegue tutto', () => {
    const noFreshness = { crawlers: Object.fromEntries(keys.map((key) => [key, { _lastObservedJobs: 1 }])) };
    expect(planGroup({ group: '02', plan, health: noFreshness, tiersDoc, now: NOW }).due).toHaveLength(plan.members.length);
    const quarantine = loadGroupPlan('25');
    const result = planGroup({ group: '25', plan: quarantine, health: { crawlers: {} }, now: NOW });
    expect(result.quarantine).toBe(true);
    expect(result.due).toEqual(quarantine.members.map((m: { slug: string }) => m.slug));
  });

  it('un membro assente dal file delle fasce e\' pianificato con la fascia di default, senza errori', () => {
    const emptyDoc = { tiers: {}, overrides: {} };
    const fresh = { crawlers: Object.fromEntries(keys.map((key) => [key, { _lastObservedFreshnessAt: hoursAgo(10) }])) };
    // senza voci nel file la fascia viene dal rango (oggi sempre la 1) e, per una chiave fuori dal rango, dal default
    // giornaliero: nessun errore e solo fasce valide. Con 10 ore di freschezza non e' dovuto nessun membro
    // (24 h meno 8 di margine = 16 h): il gruppo ne forza uno.
    const result = planGroup({ group: '02', plan, health: fresh, tiersDoc: emptyDoc, now: NOW });
    expect(result.due).toHaveLength(1);
    expect(result.skipped.length).toBe(plan.members.length - 1);
    expect(result.skipped.every((item: { tier: number }) => [1, 2, 4].includes(item.tier))).toBe(true);
  });

  it('i path usati non sono assoluti', () => {
    expect(path.isAbsolute(path.relative(process.cwd(), TIERS_PATH))).toBe(false);
  });
});

describe('freshness delle osservazioni generation-ledger summary-missing', () => {
  const publishedAt = new Date(NOW.getTime() - 9 * 24 * 3_600_000).toISOString();
  const recentAt = hoursAgo(1);
  const summaryMissing = (generatedAt: string | null = publishedAt, membershipAttested: boolean | null = true) => ({
    _lastObservedFreshnessAt: recentAt,
    _lastObservedFreshnessSource: 'generation-ledger',
    _lastObservedAbortKind: 'summary-missing',
    ...(membershipAttested === null ? {} : { _lastObservedSummaryMissing: { membershipAttested } }),
    _lastObservedGeneratedAt: generatedAt,
  });
  const makeHealth = (plan: ReturnType<typeof loadGroupPlan>, overrides: Record<string, object> = {}) => ({
    crawlers: Object.fromEntries(plan.members.map((member) => {
      const key = healthKeyOf(member);
      return [key, {
        _lastObservedJobs: 3,
        _lastObservedEmptyOk: false,
        _lastObservedFreshnessAt: recentAt,
        _lastObservedFreshnessSource: 'summary',
        _lastObservedGeneratedAt: recentAt,
        ...(overrides[key] ?? {}),
      }];
    })),
  });
  const tiersFor = (plan: ReturnType<typeof loadGroupPlan>, tierOverrides: Record<string, number> = {}) => ({
    tiers: Object.fromEntries(plan.members.map((member) => [healthKeyOf(member), tierOverrides[healthKeyOf(member)] ?? 1])),
    overrides: {},
  });

  it('pianifica swatchgroup in group 06 sulla summary pubblicata, non sul receipt del ledger', () => {
    const plan = loadGroupPlan('06');
    const swatchgroup = plan.members.find((member) => member.slug === 'swatchgroup');
    expect(swatchgroup).toBeDefined();
    const key = healthKeyOf(swatchgroup!);
    const health = makeHealth(plan, { [key]: summaryMissing() });
    const before = structuredClone(health);

    const result = planGroup({ group: '06', plan, health, tiersDoc: tiersFor(plan), now: NOW });

    expect(result.due).toEqual(['swatchgroup']);
    expect(result.forced).toBeNull();
    expect(health).toEqual(before); // planning non riscrive la prova di assenza o i dati del crawler
  });

  it('usa la stessa regola per un crawler non Swatch, senza eccezioni per nome o gruppo', () => {
    const plan = loadGroupPlan('02');
    const target = plan.members.find((member) => !/swatch/iu.test(member.slug));
    expect(target).toBeDefined();
    const key = healthKeyOf(target!);
    const result = planGroup({
      group: '02', plan, health: makeHealth(plan, { [key]: summaryMissing() }),
      tiersDoc: tiersFor(plan), now: NOW,
    });
    expect(result.due).toContain(target!.slug);
    expect(result.forced).toBeNull();
  });

  it('freschezza generata assente resta unknown e quindi dovuta', () => {
    const plan = loadGroupPlan('06');
    const swatchgroup = plan.members.find((member) => member.slug === 'swatchgroup')!;
    const key = healthKeyOf(swatchgroup);
    const result = planGroup({
      group: '06', plan, health: makeHealth(plan, { [key]: summaryMissing(null) }),
      tiersDoc: tiersFor(plan), now: NOW,
    });
    expect(result.due).toContain('swatchgroup');
    expect(result.forced).toBeNull();
  });

  it('membership non attestata o assente non usa né il receipt né una generatedAt ambigua come freshness', () => {
    const plan = loadGroupPlan('06');
    const swatchgroup = plan.members.find((member) => member.slug === 'swatchgroup')!;
    const key = healthKeyOf(swatchgroup);
    for (const membership of [false, null]) {
      const result = planGroup({
        group: '06', plan,
        // Entrambi i timestamp sono recenti: solo trattare l'identità come unknown rende il target due.
        health: makeHealth(plan, { [key]: summaryMissing(recentAt, membership) }),
        tiersDoc: tiersFor(plan), now: NOW,
      });
      expect(result.due, `membershipAttested=${String(membership)}`).toContain('swatchgroup');
      expect(result.forced).toBeNull();
    }
  });

  it('una summary recente empty-ok resta fresca e il cooldown futuro continua a sopprimere il target', () => {
    const plan = loadGroupPlan('06');
    const target = plan.members.find((member) => member.slug === 'swatchgroup')!;
    const witness = plan.members.find((member) => member.slug !== target.slug)!;
    const targetKey = healthKeyOf(target);
    const witnessKey = healthKeyOf(witness);
    const health = makeHealth(plan, {
      [targetKey]: { _lastObservedEmptyOk: true, _lastObservedJobs: 0 },
      [witnessKey]: { _lastObservedFreshnessAt: hoursAgo(30), _lastObservedGeneratedAt: hoursAgo(30) },
    });
    const result = planGroup({ group: '06', plan, health, tiersDoc: tiersFor(plan), now: NOW });
    expect(result.due).toContain(witness.slug);
    expect(result.due).not.toContain(target.slug);
    expect(result.forced).toBeNull();

    const cooled = makeHealth(plan, {
      [targetKey]: {
        ...summaryMissing(),
        status: 'rate-limited-cooldown',
        _lastObservedRateLimit: { nextAttemptAfter: new Date(NOW.getTime() + 3_600_000).toISOString() },
      },
      [witnessKey]: { _lastObservedFreshnessAt: hoursAgo(30), _lastObservedGeneratedAt: hoursAgo(30) },
    });
    const cooldownResult = planGroup({ group: '06', plan, health: cooled, tiersDoc: tiersFor(plan), now: NOW });
    expect(cooldownResult.due).toContain(witness.slug);
    expect(cooldownResult.due).not.toContain(target.slug);
    expect(cooldownResult.skipped.find((item: { slug: string }) => item.slug === target.slug)?.reason).toBe('cooldown');
    expect(cooldownResult.forced).toBeNull();
  });

  it('mantiene gli intervalli tier 1/2/4 e il backoff sulla summary pubblicata', () => {
    const plan = loadGroupPlan('02');
    const [target, witness] = plan.members;
    const targetKey = healthKeyOf(target);
    const witnessKey = healthKeyOf(witness);
    for (const tier of [1, 2, 4]) {
      const result = planGroup({
        group: '02', plan,
        health: makeHealth(plan, {
          [targetKey]: { ...summaryMissing(hoursAgo(30)), status: 'broken', consecutiveEmptyRuns: 0 },
          [witnessKey]: { _lastObservedFreshnessAt: hoursAgo(120), _lastObservedGeneratedAt: hoursAgo(120) },
        }),
        tiersDoc: tiersFor(plan, { [targetKey]: tier }), now: NOW,
      });
      expect(result.due).toContain(witness.slug);
      expect(result.due.includes(target.slug), `tier ${tier}`).toBe(tier === 1);
      expect(result.forced).toBeNull();
    }

    const backoff = planGroup({
      group: '02', plan,
      health: makeHealth(plan, {
        [targetKey]: { ...summaryMissing(hoursAgo(72)), status: 'broken', consecutiveEmptyRuns: 10 },
        [witnessKey]: { _lastObservedFreshnessAt: hoursAgo(120), _lastObservedGeneratedAt: hoursAgo(120) },
      }),
      tiersDoc: tiersFor(plan), now: NOW,
    });
    expect(backoff.due).toContain(witness.slug);
    expect(backoff.due).not.toContain(target.slug);
    expect(backoff.skipped.find((item: { slug: string }) => item.slug === target.slug)?.reason).toBe('backoff');
    expect(backoff.forced).toBeNull();
  });
});

describe('cadenza giornaliera: la freschezza e\' l\'ora di chiusura del gruppo, non l\'avvio dell\'ondata', () => {
  const WAVE_START = new Date('2026-12-17T21:00:00Z');
  const NEXT_WAVE = new Date('2026-12-18T21:00:00Z');
  const at = (iso: string) => new Date(iso).toISOString();
  const plan = loadGroupPlan('02');
  const keys = plan.members.map(healthKeyOf);
  const daily = { tiers: Object.fromEntries(keys.map((key) => [key, 1])), overrides: {} };
  const healthAt = (fresh: Record<string, string>, extra: Record<string, object> = {}) => ({
    crawlers: Object.fromEntries(keys.map((key) => [key, { _lastObservedJobs: 1, _lastObservedFreshnessAt: fresh[key], ...(extra[key] ?? {}) }])),
  });
  const dueAt = (now: Date, fresh: Record<string, string>, extra: Record<string, object> = {}) => planGroup({ group: '02', plan, health: healthAt(fresh, extra), tiersDoc: daily, now });

  it('un gruppo che chiude fino alle 05:00Z (8 h dopo l\'avvio) e\' di nuovo dovuto alle 21:00Z; oltre non ancora', () => {
    for (const closed of ['2026-12-17T21:40:00Z', '2026-12-17T23:59:00Z', '2026-12-18T01:30:00Z', '2026-12-18T03:00:00Z', '2026-12-18T04:59:00Z', '2026-12-18T05:00:00Z']) {
      const result = dueAt(NEXT_WAVE, Object.fromEntries(keys.map((key) => [key, at(closed)])));
      expect(result.due, `chiuso alle ${closed}`).toHaveLength(plan.members.length);
      expect(result.forced).toBeNull();
    }
    // oltre la soglia (16 h) il membro non e' dovuto: la slack deve restare >= alla durata dell'ondata
    const late = dueAt(NEXT_WAVE, Object.fromEntries(keys.map((key) => [key, at('2026-12-18T05:30:00Z')])));
    expect(late.due).toHaveLength(1);
    expect(late.forced).toBe(late.due[0]);
    expect(DUE_SLACK_HOURS).toBe(8);
    expect(24 - DUE_SLACK_HOURS).toBe(16);
  });

  it('la regola di prima (slack 4 h, soglia 20 h) avrebbe saltato un gruppo chiuso dopo le 01:00Z: ora e\' dovuto', () => {
    const fresh = Object.fromEntries(keys.map((key) => [key, at('2026-12-18T02:40:00Z')])); // 18 h 20 min alle 21:00Z
    const result = dueAt(NEXT_WAVE, fresh);
    expect(24 - 4).toBeGreaterThan(18.33); // con la soglia di 20 h non lo era
    expect(result.due).toHaveLength(plan.members.length);
  });

  it('tutti i 728 membri del roster sono dovuti alle 21:00Z se il loro gruppo ha chiuso entro le 05:00Z del giorno prima', () => {
    const members = allRosterMembers();
    const freshness = at('2026-12-18T04:30:00Z');
    const health = { crawlers: Object.fromEntries(members.map((member) => [healthKeyOf(member), { _lastObservedJobs: 1, _lastObservedFreshnessAt: freshness }])) };
    const tiers = JSON.parse(fs.readFileSync(TIERS_PATH, 'utf8'));
    let due = 0;
    for (const group of [...new Set(members.map((member) => member.group))]) {
      const result = planGroup({ group, health, tiersDoc: tiers, now: NEXT_WAVE });
      due += result.due.length;
    }
    expect(due).toBe(members.length);
    expect(members.length).toBeGreaterThanOrEqual(728);
  });

  it('il retry della stessa notte (01:00Z, 03:00Z, 05:00Z) non rilancia i membri gia\' fatti, solo quelli del giorno prima', () => {
    const [a, b, c] = keys;
    // a e b sono stati fatti alle 22:10Z da questa ondata; c e' rimasto indietro (ultimo giro: 26 h fa)
    const fresh = Object.fromEntries(keys.map((key) => [key, at('2026-12-16T19:00:00Z')]));
    fresh[a] = at('2026-12-17T22:10:00Z');
    fresh[b] = at('2026-12-17T22:10:00Z');
    for (const retry of ['2026-12-18T01:00:00Z', '2026-12-18T03:00:00Z', '2026-12-18T05:00:00Z']) {
      const result = dueAt(new Date(retry), fresh);
      expect(result.due, retry).not.toContain(plan.members[0].slug);
      expect(result.due, retry).not.toContain(plan.members[1].slug);
      expect(result.due, retry).toContain(plan.members[2].slug);
      expect(result.skipped.filter((item: { slug: string }) => [plan.members[0].slug, plan.members[1].slug].includes(item.slug)).every((item: { reason: string }) => item.reason === 'not-due')).toBe(true);
    }
    expect(WAVE_START.getTime()).toBeLessThan(new Date('2026-12-18T01:00:00Z').getTime());
    expect(c).toBeTruthy();
  });

  it('il backoff dei broken e la deroga dello store non cambiano: solo la soglia della fascia scende a 16 h', () => {
    const [a, b] = keys;
    const fresh = Object.fromEntries(keys.map((key) => [key, at('2026-12-18T01:00:00Z')]));
    // broken x4 (10 esecuzioni vuote): 96 h - 8 = 88 h; a 20 h di freschezza non e' dovuto, con lo store si'
    const blocked = { status: 'broken', consecutiveEmptyRuns: 10 };
    const without = dueAt(NEXT_WAVE, fresh, { [a]: blocked });
    expect(without.due).not.toContain(plan.members[0].slug);
    expect(without.skipped.find((item: { slug: string }) => item.slug === plan.members[0].slug)?.reason).toBe('backoff');
    const withStore = planGroup({ group: '02', plan, health: healthAt(fresh, { [a]: blocked }), tiersDoc: daily, now: NEXT_WAVE, storeFresh: new Set([a]) });
    expect(withStore.due).toContain(plan.members[0].slug);
    expect(withStore.byStore).toEqual([plan.members[0].slug]);
    expect(b).toBeTruthy();
  });
});

describe('validazione del file delle fasce', () => {
  it('un override fuori da 1/2/4 e\' un errore esplicito', () => {
    expect(() => tierOf('a', { overrides: { a: { tier: 3 } } }, {})).toThrow(/override della fascia di a.*3.*non ammesso/u);
    expect(() => tierOf('a', { overrides: { a: { tier: 'x' } } }, {})).toThrow(/non ammesso/u);
    expect(tierOf('a', { overrides: { a: { tier: 2 } } }, {})).toBe(2);
  });

  it('validateTiersDoc elenca tutti gli errori insieme: fasce impacchettate, per chiave e override', () => {
    expect(validateTiersDoc(null)).toEqual([]);
    expect(validateTiersDoc({ tiers: { 1: 'a', 2: 'b', 4: 'c' }, overrides: { d: { tier: 4 } } })).toEqual([]);
    const errors = validateTiersDoc({ tiers: { 3: 'a,b', 1: 'c', z: 7 }, overrides: { d: { tier: 5 }, e: {} } });
    expect(errors).toHaveLength(4);
    expect(errors.join('\n')).toMatch(/tiers\.3/u);
    expect(errors.join('\n')).toMatch(/overrides\.d\.tier/u);
    expect(errors.join('\n')).toMatch(/overrides\.e: manca/u);
  });

  it('planGroup rifiuta il file non valido PRIMA di valutare qualsiasi membro, con tutti gli errori', () => {
    const plan = loadGroupPlan('02');
    const slug = plan.members[0].slug;
    expect(() => planGroup({
      group: '02',
      health: { crawlers: {} },
      tiersDoc: { tiers: {}, overrides: { [healthKeyOf(plan.members[0])]: { tier: 3 }, altro: { tier: 8 } } },
      now: NOW,
      plan,
    })).toThrow(/nessun piano calcolato.*overrides\./su);
    expect(slug).toBeTruthy();
  });
});

describe('backoff dei membri rotti', () => {
  it('il moltiplicatore cresce con le esecuzioni vuote consecutive e ha un tetto', () => {
    const broken = (runs: number) => ({ status: 'broken', consecutiveEmptyRuns: runs });
    expect([0, 4].map((runs) => backoffMultiplier(broken(runs)))).toEqual([1, 1]);
    expect([5, 9].map((runs) => backoffMultiplier(broken(runs)))).toEqual([2, 2]);
    expect([10, 14].map((runs) => backoffMultiplier(broken(runs)))).toEqual([4, 4]);
    expect([15, 49, 500].map((runs) => backoffMultiplier(broken(runs)))).toEqual([8, 8, 8]);
  });

  it('un membro sano, sconosciuto o in cooldown non va mai in backoff, e l\'override `backoff: false` lo spegne', () => {
    expect(backoffMultiplier({ status: 'healthy', consecutiveEmptyRuns: 40 })).toBe(1);
    expect(backoffMultiplier({ status: 'unknown', consecutiveEmptyRuns: 40 })).toBe(1);
    expect(backoffMultiplier({ status: 'rate-limited-cooldown', consecutiveEmptyRuns: 40 })).toBe(1);
    expect(backoffMultiplier(undefined)).toBe(1);
    expect(backoffMultiplier({ status: 'broken', consecutiveEmptyRuns: 40 }, { backoff: false })).toBe(1);
    expect(backoffMultiplier({ status: 'broken', consecutiveEmptyRuns: 'x' })).toBe(1);
  });

  describe('nel piano', () => {
    const plan = loadGroupPlan('02');
    const keys = plan.members.map(healthKeyOf);
    const tiersDoc = (overrides = {}) => ({ tiers: Object.fromEntries(keys.map((key) => [key, 1])), overrides });
    const health = (broken: Record<string, object>, ages: Record<string, number>) => ({
      crawlers: Object.fromEntries(keys.map((key) => [key, { _lastObservedJobs: 1, _lastObservedFreshnessAt: hoursAgo(ages[key] ?? 0), ...(broken[key] ?? {}) }])),
    });

    it('un membro con 10 esecuzioni vuote (x4) non e\' dovuto a 24 h ma lo e\' dopo 96 h, e il motivo e\' backoff', () => {
      const [a, b] = keys;
      const blocked = { status: 'broken', consecutiveEmptyRuns: 10 };
      const early = planGroup({ group: '02', plan, tiersDoc: tiersDoc(), now: NOW, health: health({ [a]: blocked }, { [a]: 30, [b]: 30 }) });
      expect(early.due).not.toContain(plan.members[0].slug);
      expect(early.due).toContain(plan.members[1].slug);
      expect(early.skipped.find((item: { slug: string }) => item.slug === plan.members[0].slug)?.reason).toBe('backoff');
      const later = planGroup({ group: '02', plan, tiersDoc: tiersDoc(), now: NOW, health: health({ [a]: blocked }, { [a]: 24 * 4 - DUE_SLACK_HOURS, [b]: 30 }) });
      expect(later.due).toContain(plan.members[0].slug);
    });

    it('a parita\' di tutto, senza backoff lo stesso membro sarebbe dovuto: l\'override `backoff: false` lo riporta alla fascia', () => {
      const [a, b] = keys;
      const blocked = { status: 'broken', consecutiveEmptyRuns: 15 };
      const base = { group: '02', plan, now: NOW, health: health({ [a]: blocked }, { [a]: 30, [b]: 30 }) };
      expect(planGroup({ ...base, tiersDoc: tiersDoc() }).due).not.toContain(plan.members[0].slug);
      expect(planGroup({ ...base, tiersDoc: tiersDoc({ [a]: { backoff: false } }) }).due).toContain(plan.members[0].slug);
    });

    it('l\'intervallo non supera mai il tetto: con x8 su fascia da 4 giorni resta 16 giorni', () => {
      expect(BACKOFF_MAX_INTERVAL_HOURS).toBe(384);
      const [a, b] = keys;
      const tier4 = { tiers: Object.fromEntries(keys.map((key) => [key, 4])), overrides: {} };
      const blocked = { status: 'broken', consecutiveEmptyRuns: 30 };
      const at = (hours: number) => planGroup({ group: '02', plan, tiersDoc: tier4, now: NOW, health: health({ [a]: blocked }, { [a]: hours, [b]: 200 }) });
      expect(at(384 - DUE_SLACK_HOURS - 1).due).not.toContain(plan.members[0].slug);
      expect(at(384 - DUE_SLACK_HOURS).due).toContain(plan.members[0].slug);
    });
  });
});
