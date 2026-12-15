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

  it('il file delle fasce committato copre esattamente il roster', () => {
    const doc = JSON.parse(fs.readFileSync(TIERS_PATH, 'utf8'));
    const keys = allRosterMembers().map(healthKeyOf);
    expect(keys).toHaveLength(721);
    expect(new Set(Object.keys(expandTiers(doc)))).toEqual(new Set(keys));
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

  it('un membro in cooldown da risposta HTTP ritentabile non e\' dovuto prima della scadenza', () => {
    const [a] = keys;
    const result = planGroup({
      group: '02', plan, tiersDoc, now: NOW,
      health: health({ [a]: 100 }, {
        [a]: {
          status: 'retryable-http-cooldown',
          _lastObservedWorkdayRetryableHttpCooldown: {
            nextAttemptAfter: new Date(NOW.getTime() + 3_600_000).toISOString(),
          },
        },
      }),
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
    expect(errors.join('\n')).toMatch(/overrides\.e\.tier/u);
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
