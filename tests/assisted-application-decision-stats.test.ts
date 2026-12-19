import { describe, expect, it } from 'vitest';
import { buildDecisionStats, handleDecisionStats, sentRefsToCheck } from '../functions/src/assistedApplicationDecisionStats.js';

const NOW = Date.UTC(2026, 11, 17, 9, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

// Invented records, shaped like the ones decisionModel.js writes in `decision_shadow`.
const record = (over: Record<string, unknown>) => ({
  use: 'inbox', locale: 'it', question: 'category', rules_outcome: 'other', model_outcome: 'rejection',
  confidence: 0.95, provider: 'openai', failure: null, ms: 900, ref: null, created_at: new Date(NOW - 2 * DAY), ...over,
});
const portal = (over: Record<string, unknown>) => record({ use: 'portal_page', question: 'state', rules_outcome: 'unknown', model_outcome: 'form', ...over });

describe('the panel row of each use', () => {
  it('counts cases, answers above the threshold and agreement with the rules, per language', () => {
    const stats = buildDecisionStats({
      nowMs: NOW,
      modes: { inbox: 'shadow' },
      records: [
        record({ model_outcome: 'other' }),
        record({ model_outcome: 'rejection' }),
        record({ model_outcome: 'rejection', confidence: 0.5 }),
        record({ model_outcome: null, confidence: null, provider: 'none', failure: 'http_500', ms: 100 }),
        record({ mode: 'on', locale: 'fr' }),
        record({ locale: 'de', model_outcome: 'other' }),
        record({ question: 'other_question' }),
        record({ created_at: new Date(NOW - 40 * DAY) }),
      ],
    });
    const inbox = stats.uses.find((row: any) => row.use === 'inbox')!;
    expect(inbox).toMatchObject({ mode: 'shadow', threshold: 0.85, cases: 5, answered: 3, failed: 1, byLocale: { it: 4, de: 1 }, languagesReady: 0 });
    expect(inbox.agreement).toEqual({ compared: 3, agree: 2 });
    expect(inbox.falseSent).toBeNull();
    expect(inbox.providers).toEqual([{ provider: 'openai', count: 4 }, { provider: 'none', count: 1 }]);
    expect(inbox.medianMs).toBe(900);
    expect(stats.uses.map((row: any) => row.use)).toEqual(['portal_page', 'inbox']);
  });

  it('compares nothing for the portal page, where the rules had no label', () => {
    const stats = buildDecisionStats({ nowMs: NOW, records: [portal({}), portal({})] });
    const page = stats.uses.find((row: any) => row.use === 'portal_page')!;
    expect(page.agreement).toEqual({ compared: 0, agree: 0 });
    expect(page.mode).toBe('off');
  });

  it('counts a false «sent»: read as sent above the threshold, and the order was not sent a day later', () => {
    const sent = (ref: string, over: Record<string, unknown> = {}) => portal({ model_outcome: 'submitted', ref, ...over });
    const records = [
      sent('ok'), sent('wrong'), sent('missing-order'),
      sent('active', { mode: 'on' }),
      sent('too-fresh', { created_at: new Date(NOW - 2 * 60 * 60 * 1000) }),
      sent('below', { confidence: 0.6 }),
    ];
    expect(sentRefsToCheck(records, { nowMs: NOW }).sort()).toEqual(['missing-order', 'ok', 'wrong']);
    const stats = buildDecisionStats({ nowMs: NOW, records, orderSent: new Map([['ok', true], ['wrong', false], ['below', false], ['too-fresh', false]]) });
    const page = stats.uses.find((row: any) => row.use === 'portal_page')!;
    expect(page.falseSent).toEqual({ checked: 2, wrong: 1 });
  });

  it('knows when a language has enough cases', () => {
    const records = Array.from({ length: 31 }, () => record({ locale: 'fr' }));
    const stats = buildDecisionStats({ nowMs: NOW, records });
    expect(stats.uses.find((row: any) => row.use === 'inbox')!.languagesReady).toBe(1);
  });
});

describe('the endpoint read', () => {
  it('reads the records, the orders behind «sent» readings and the switches, and returns sums only', async () => {
    const docs = [
      portal({ model_outcome: 'submitted', ref: 'order_a' }),
      portal({ model_outcome: 'submitted', ref: 'order_b' }),
    ].map((data) => ({ data: () => data }));
    const orders: Record<string, any> = { order_a: { submissionStatus: 'submitted' }, order_b: { submissionStatus: 'in_progress' } };
    const db = {
      collection: (name: string) => (name === 'decision_shadow'
        ? { where: () => ({ limit: () => ({ get: async () => ({ docs }) }) }) }
        : { doc: (id: string) => ({ get: async () => ({ exists: Boolean(orders[id]), data: () => orders[id] }) }) }),
    };
    const result = await handleDecisionStats(db, { nowMs: NOW, readSetting: async (name: string) => (name === 'DECISION_USE_PORTAL_PAGE' ? 'shadow' : '') });
    expect(result.status).toBe(200);
    const page = result.body.stats.uses.find((row: any) => row.use === 'portal_page');
    expect(page).toMatchObject({ mode: 'shadow', cases: 2, falseSent: { checked: 2, wrong: 1 } });
    expect(JSON.stringify(result.body)).not.toContain('order_a');
  });

  const dbWith = (docs: any[], orders: Record<string, any>, batches: number[] = []) => ({
    collection: (name: string) => (name === 'decision_shadow'
      ? { where: () => ({ limit: (count: number) => ({ get: async () => ({ docs: docs.slice(0, count) }) }) }) }
      : { doc: (id: string) => ({ id }) }),
    getAll: async (...refs: Array<{ id: string }>) => {
      batches.push(refs.length);
      return refs.map((ref) => ({ exists: Boolean(orders[ref.id]), data: () => orders[ref.id] }));
    },
  });

  it('reads every eligible order, in bounded batches: 201 readings, 201 orders, one not sent', async () => {
    const docs = Array.from({ length: 201 }, (_, index) => ({ data: () => portal({ model_outcome: 'submitted', ref: `order_${index}` }) }));
    const orders: Record<string, any> = Object.fromEntries(docs.map((_, index) => [`order_${index}`, { submissionStatus: index === 200 ? 'in_progress' : 'submitted' }]));
    const batches: number[] = [];
    const result = await handleDecisionStats(dbWith(docs, orders, batches), { nowMs: NOW });
    const page = result.body.stats.uses.find((row: any) => row.use === 'portal_page');
    expect(page.falseSent).toEqual({ checked: 201, wrong: 1 });
    expect(batches).toEqual([100, 100, 1]);
  });

  it('is partial only when there are more records than the cap', async () => {
    const make = (count: number) => Array.from({ length: count }, () => ({ data: () => record({}) }));
    expect((await handleDecisionStats(dbWith(make(5000), {}), { nowMs: NOW })).body.stats.partial).toBe(false);
    expect((await handleDecisionStats(dbWith(make(5001), {}), { nowMs: NOW })).body.stats.partial).toBe(true);
  });
});
