import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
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
  it('top 100 -> 1 giorno, 101-300 -> 2, resto -> 4 (721 membri)', () => {
    const keys = Array.from({ length: 721 }, (_, i) => `k${String(i).padStart(3, '0')}`);
    const crawlers = Object.fromEntries(keys.map((key, i) => [key, { _lastObservedJobs: 1000 - i }]));
    const tiers = computeTiers({ crawlers }, keys);
    const count = (t: number) => Object.values(tiers).filter((v) => v === t).length;
    expect([count(1), count(2), count(4)]).toEqual([100, 200, 421]);
    expect(tiers.k000).toBe(1);
    expect(tiers.k100).toBe(2);
    expect(tiers.k300).toBe(4);
    expect([1, 2, 4].map(intervalHoursForTier)).toEqual([24, 48, 96]);
    expect(() => intervalHoursForTier(3)).toThrow();
  });

  it('un override per chiave vince su file e calcolo', () => {
    expect(tierOf('a', { tiers: { a: 4 }, overrides: { a: { tier: 1 } } }, { a: 2 })).toBe(1);
    expect(tierOf('a', { tiers: { a: 4 } }, { a: 2 })).toBe(4);
    expect(tierOf('a', { tiers: { 4: 'a,b', 1: 'c' } }, { a: 2 })).toBe(4);
    expect(tierOf('a', null, { a: 2 })).toBe(2);
    expect(tierOf('nuovo', null, {})).toBe(4);
  });

  it('il file delle fasce non ha voci stantie; un membro del roster assente dal file riceve la fascia di default', () => {
    const doc = JSON.parse(fs.readFileSync(TIERS_PATH, 'utf8'));
    const keys = allRosterMembers().map(healthKeyOf);
    // il roster cresce quando il ciclo automatico aggiunge un crawler: un membro nuovo, non ancora nel file, NON
    // deve far diventare rosso main (il piano gli da' la fascia calcolata o, senza annunci osservati, quella da 4 giorni).
    // Quello che il file non puo' avere sono voci di membri che nel roster non ci sono piu'.
    expect(keys.length).toBeGreaterThanOrEqual(721);
    const inFile = Object.keys(expandTiers(doc));
    const stale = inFile.filter((key) => !keys.includes(key));
    expect(stale, `voci stantie nel file delle fasce: ${stale.join(', ')}`).toEqual([]);
    const missing = keys.filter((key) => !inFile.includes(key));
    for (const key of missing) expect(tierOf(key, doc, {}), `fascia di default di ${key}`).toBe(4);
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

  it('e\' dovuto da (intervallo - 4 h) in poi', () => {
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
    // senza voci nel file la fascia viene dal rango per annunci osservati (qui nessuno: ordine per chiave) e, per una
    // chiave fuori dal rango, dal default da 4 giorni: nessun errore e solo fasce valide. Con 10 ore di freschezza non
    // e' dovuto nessun membro (la fascia piu' corta e' 24 h meno 4 di margine): il gruppo ne forza uno.
    const result = planGroup({ group: '02', plan, health: fresh, tiersDoc: emptyDoc, now: NOW });
    expect(result.due).toHaveLength(1);
    expect(result.skipped.length).toBe(plan.members.length - 1);
    expect(result.skipped.every((item: { tier: number }) => [1, 2, 4].includes(item.tier))).toBe(true);
  });

  it('i path usati non sono assoluti', () => {
    expect(path.isAbsolute(path.relative(process.cwd(), TIERS_PATH))).toBe(false);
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
