import { describe, expect, it, vi } from 'vitest';
import { agreedPageState, pageFingerprint, pageReader, PORTAL_STATE_ROUTES, readPortalPage } from '../scripts/assisted-application/lib/portal/page-decision.mjs';
import { decide } from '../functions/src/lib/decisionModel.js';

// Texts, names and numbers are invented.
const answers = (state: string, sent: boolean, confidence = 0.97) => ({
  state: { answer: state, confidence, provider: 'openai' },
  sent: { answer: sent, confidence, provider: 'openai' },
});

describe('the decision model on a page the rules could not name', () => {
  it.each([
    ['form', false, { route: 'continue' }],
    ['review', false, { route: 'continue' }],
    ['login', false, { route: 'stop', cause: 'account' }],
    ['captcha', false, { route: 'stop', cause: 'captcha' }],
    ['error', false, { route: 'stop', cause: 'portal_refused' }],
    ['closed', false, { route: 'none' }],
    ['submitted', true, { route: 'proof' }],
  ])('a page read as %s picks only a route the runner already has', async (state, sent, expected) => {
    const decideFake = vi.fn(async () => answers(state, sent));
    const read = await readPortalPage({ text: 'Pagina inventata', locale: 'it' }, { decide: decideFake });
    expect(read).toMatchObject({ state, ...expected });
  });

  it('knows no route that closes or settles an order by itself', () => {
    const routes = Object.values(PORTAL_STATE_ROUTES) as Array<{ route: string; cause?: string }>;
    expect(routes.map((entry) => entry.cause).filter(Boolean).sort())
      .toEqual(['account', 'captcha', 'portal_refused']);
    expect(routes.map((entry) => entry.route)).not.toContain('submitted');
  });

  it('is null when the two answers disagree: a «sent» page that is not sent, or a sent flag on a form', async () => {
    expect(agreedPageState(answers('submitted', false))).toBeNull();
    expect(agreedPageState(answers('form', true))).toBeNull();
    expect(await readPortalPage({ text: 'x' }, { decide: async () => answers('submitted', false) })).toBeNull();
  });

  it('is null for a doubt, an unknown state, an error or a provider that fails', async () => {
    const doubt = { state: { answer: null, reason: 'below_threshold' }, sent: { answer: null, reason: 'below_threshold' } };
    expect(await readPortalPage({ text: 'x' }, { decide: async () => doubt })).toBeNull();
    expect(await readPortalPage({ text: 'x' }, { decide: async () => answers('weird', false) })).toBeNull();
    expect(await readPortalPage({ text: 'x' }, { decide: async () => { throw new Error('boom'); } })).toBeNull();
  });

  it('takes the weaker of the two confidences', () => {
    const mixed = { state: { answer: 'form', confidence: 0.99, provider: 'openai' }, sent: { answer: false, confidence: 0.9, provider: 'openai' } };
    expect(agreedPageState(mixed)).toMatchObject({ state: 'form', confidence: 0.9 });
  });

  it('sends the page cut to the limit, with the candidate values behind a function', async () => {
    const decideFake = vi.fn(async () => answers('form', false));
    await readPortalPage({
      text: 'a'.repeat(9_000), locale: 'de', ref: 'order_1',
      candidate: { identity: { fullName: 'Anna Beispiel', email: 'anna@example.test' }, profile: { firstName: 'Anna' } },
    }, { decide: decideFake });
    const input = decideFake.mock.calls[0][0] as any;
    expect(input.text).toHaveLength(5_800);
    expect(input.use).toBe('portal_page');
    expect(input.ref).toBe('order_1');
    expect(input.rules).toEqual({ state: 'unknown', sent: 'unknown' });
    const known = JSON.stringify(await input.known());
    expect(known).toContain('Anna Beispiel');
    expect(known).toContain('anna@example.test');
  });

  it('reads a page once per address and content, and again when the content changes at the same address', async () => {
    const read = vi.fn(async () => ({ state: 'form' }));
    const reader = pageReader(read as any);
    await reader('https://portal.example/a', { text: 'Passo 1' }, {});
    await reader('https://portal.example/a', { text: 'Passo   1\n' }, {});
    expect(read).toHaveBeenCalledTimes(1);
    await reader('https://portal.example/a', { text: 'Passo 2' }, {});
    expect(read).toHaveBeenCalledTimes(2);
    await reader('https://portal.example/b', { text: 'Passo 1' }, {});
    expect(read).toHaveBeenCalledTimes(3);
    expect(pageFingerprint('u', 'a  b')).toBe(pageFingerprint('u', ' a b '));
    expect(pageFingerprint('u', 'a b')).not.toBe(pageFingerprint('v', 'a b'));
  });

  it('stops reading after the cap of one run', async () => {
    const read = vi.fn(async () => ({ state: 'form' }));
    const reader = pageReader(read as any, { maxReads: 3 });
    for (let step = 1; step <= 5; step += 1) await reader('https://portal.example/a', { text: `Passo ${step}` }, {});
    expect(read).toHaveBeenCalledTimes(3);
    expect(await reader('https://portal.example/a', { text: 'Passo 9' }, {})).toBeNull();
    // A page already read still answers.
    expect(await reader('https://portal.example/a', { text: 'Passo 1' }, {})).toEqual({ state: 'form' });
  });
});

describe('the three switches with the real model module', () => {
  const settings = (mode: string) => ({ DECISION_USE_PORTAL_PAGE: mode, DECISION_API_ENABLED: '1', DECISION_API_KEY: 'test-key' });
  const provider = () => vi.fn(async () => ({
    ok: true, status: 200,
    json: async () => ({ answers: [{ name: 'state', choice: 'form', confidence: 0.96 }, { name: 'sent', probability: 0.02 }, { name: 'evidence', choice: 'none', confidence: 0.98 }] }),
  }));

  it.each([
    ['submitted', 'CANDIDATURA\n INVIATA.', 'Candidatura inviata.', 'submitted'],
    ['submitted', 'Compila il modulo.', 'Candidatura inviata.', null],
    ['submitted', 'Grazie per la visita.', 'Grazie per la visita.', null],
    ['submitted', 'Candidatura inviata.', undefined, null],
    ['error', 'Indirizzo: campo obbligatorio.', 'Campo obbligatorio.', 'form'],
    ['error', 'Impossibile inviare la candidatura.', 'Impossibile inviare la candidatura.', 'error'],
    ['error', 'Compila il modulo.', 'Impossibile inviare la candidatura.', null],
  ])('checks the evidence for %s on %j', async (choice, text, evidence, expected) => {
    const fetchImpl = async (_url: string, request: RequestInit) => {
      const questions = JSON.parse(String(request.body)).questions;
      const evidenceQuestion = questions.find((question: any) => question.name === 'evidence');
      expect(evidenceQuestion.type).toBe('choice');
      const selected = evidenceQuestion.choices.find((option: any) => option.value.startsWith('quote_'));
      return {
        ok: true,
        json: async () => ({ answers: [
          { name: 'state', choice, confidence: 0.99 },
          { name: 'sent', probability: choice === 'submitted' ? 0.99 : 0.01 },
          ...(evidence ? [{ name: 'evidence', choice: selected?.value ?? 'none', confidence: 0.99 }] : []),
        ] }),
      };
    };
    const result = await readPortalPage({ text }, { config: settings('on'), fetchImpl });
    expect(result?.state ?? null).toBe(expected);
  });

  it('records the model, certain rules and observed route for a shadow page', async () => {
    const shadowSink = vi.fn(async (_records: any[]) => {});
    const result = await readPortalPage({
      text: 'Modulo di candidatura inventato', locale: 'it', ref: 'order_9',
      shadowOnly: true, pageKey: 'invented-page', routeOutcome: 'advanced',
      observeRules: async () => ({ state: 'form', sent: false }),
    }, { config: settings('shadow'), fetchImpl: provider(), shadowSink });
    expect(result).toBeNull();
    expect(shadowSink.mock.calls[0][0]).toContainEqual(expect.objectContaining({
      use: 'portal_page', mode: 'shadow', question: 'state', model_outcome: 'form',
      rules_outcome: 'form', page_key: 'invented-page', route_outcome: 'advanced',
    }));
  });

  it('requires the evidence choice in Clef and resolves it to the visible quote', async () => {
    const fetchImpl = vi.fn(async (url: string, request: RequestInit) => {
      if (url.includes('openai')) return { ok: false, status: 503 };
      const { questions } = JSON.parse(String(request.body));
      expect(questions.evidence.type).toBe('choice');
      expect(questions.evidence.criteria.quote_0).toBe('Candidatura inviata.');
      return { ok: true, json: async () => ({ result: { answers: {
        state: { choice: 'submitted', confidence: 0.99 },
        sent: { noul: 0.99 },
        evidence: { choice: 'quote_0', confidence: 0.99 },
      } } }) };
    });
    const config = { ...settings('on'), CF_API_TOKEN: 'test-token', CF_ACCOUNT_ID: 'example' };
    expect(await readPortalPage({ text: 'Candidatura inviata.' }, { config, fetchImpl }))
      .toMatchObject({ state: 'submitted', provider: 'clef' });
  });

  it('off never leaves the process and answers null', async () => {
    const fetchImpl = provider();
    const shadowSink = vi.fn(async () => {});
    const read = await readPortalPage({ text: 'Pagina inventata' }, { config: settings('off'), fetchImpl, shadowSink });
    expect(read).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(shadowSink).not.toHaveBeenCalled();
  });

  it('shadow asks and records, and still answers null', async () => {
    const fetchImpl = provider();
    const shadowSink = vi.fn(async () => {});
    const read = await readPortalPage({ text: 'Pagina inventata', locale: 'it', ref: 'order_9' }, { config: settings('shadow'), fetchImpl, shadowSink });
    expect(read).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const records = (shadowSink.mock.calls as any)[0][0];
    expect(records.map((record: any) => [record.use, record.question, record.rules_outcome, record.model_outcome, record.ref]))
      .toEqual([['portal_page', 'state', 'unknown', 'form', 'order_9'], ['portal_page', 'sent', 'unknown', 'false', 'order_9'], ['portal_page', 'evidence', null, 'none', 'order_9']]);
  });

  it('on answers with the route', async () => {
    const read = await readPortalPage({ text: 'Pagina inventata' }, { config: settings('on'), fetchImpl: provider() });
    expect(read).toMatchObject({ state: 'form', route: 'continue', provider: 'openai' });
  });

  it('decide is the one that was imported', () => {
    expect(typeof decide).toBe('function');
  });
});
