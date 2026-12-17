import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PORTAL_PAGE_QUESTIONS, combineAnswers, evaluate, formatReport, main, parseCases, recommendThreshold,
} from '../scripts/assisted-application/decision-bench.mjs';
import {
  assertOutsideRepo, caseFromInboxMessage, caseFromPortalEvidence, guessLanguage, knownValuesOf,
} from '../scripts/assisted-application/decision-bench-collect.mjs';
import { resetDecisionModelState } from '../functions/src/lib/decisionModel.js';

const FIXTURE = path.resolve(__dirname, 'fixtures', 'decision-bench-cases.jsonl');
const CONFIG = { DECISION_API_ENABLED: '1', DECISION_API_KEY: 'sk-invented', CF_API_TOKEN: 'cf-invented', CF_ACCOUNT_ID: 'acct1' };

// A model that is right except on one text, where it says «submitted» with middling confidence.
function fakeModel(cases: Array<{ text: string; expected: string }>, wrongText: string) {
  return vi.fn(async (_url: string, init: any) => {
    const body = JSON.parse(init.body);
    const found = cases.find((item) => item.text === body.input);
    const wrong = body.input === wrongText;
    const choice = wrong ? 'submitted' : found?.expected;
    const confidence = wrong ? 0.7 : 0.97;
    const sentProbability = (wrong || choice === 'submitted') ? 0.95 : 0.03;
    return {
      ok: true, status: 200,
      json: async () => ({ answers: [{ name: 'state', choice, confidence }, { name: 'sent', probability: sentProbability }] }),
    };
  });
}

beforeEach(() => resetDecisionModelState());

describe('decision-bench', () => {
  const { cases, rejected } = parseCases(readFileSync(FIXTURE, 'utf8'));

  it('reads the invented fixture and skips unreviewed or broken lines without echoing them', () => {
    expect(cases).toHaveLength(14);
    expect(rejected).toEqual([]);
    expect(new Set(cases.map((item: any) => item.lang))).toEqual(new Set(['it', 'de', 'fr', 'en']));
    const mixed = parseCases([
      JSON.stringify({ lang: 'it', expected: 'form', text: 'a', reviewed: false }),
      JSON.stringify({ lang: 'it', expected: 'form', text: 'b', reviewed: true }),
      'not json', JSON.stringify({ lang: 'it', text: 'no label' }),
    ].join('\n'));
    expect(mixed.cases).toHaveLength(1);
    expect(mixed.rejected).toEqual([{ line: 1, reason: 'unreviewed' }, { line: 3, reason: 'invalid' }, { line: 4, reason: 'invalid' }]);
    expect(parseCases(JSON.stringify({ lang: 'it', expected: 'form', text: 'a', reviewed: false }), { includeUnreviewed: true }).cases).toHaveLength(1);
  });

  it('pairs the two answers: a disagreement is no answer, and confidence is the lower of the two', () => {
    const agree = { predicate: 'sent', value: 'submitted' };
    expect(combineAnswers({ state: { answer: 'submitted', confidence: 0.9 }, sent: { answer: true, confidence: 0.8 } }, { primary: 'state', agree }))
      .toEqual({ predicted: 'submitted', confidence: 0.8 });
    expect(combineAnswers({ state: { answer: 'submitted', confidence: 0.9 }, sent: { answer: false, confidence: 0.8 } }, { primary: 'state', agree }))
      .toMatchObject({ predicted: null, disagreed: true });
    expect(combineAnswers({ state: { answer: 'form', confidence: 0.9 }, sent: { answer: true, confidence: 0.8 } }, { primary: 'state', agree }).predicted).toBeNull();
    expect(combineAnswers({ state: { answer: null, reason: 'x' } }, { primary: 'state' }).predicted).toBeNull();
  });

  it('recommends the lowest threshold with no false «submitted» and the accuracy asked', () => {
    const rows = [
      { lang: 'it', expected: 'form', predicted: 'submitted', confidence: 0.7 },
      { lang: 'it', expected: 'form', predicted: 'form', confidence: 0.6 },
      { lang: 'it', expected: 'submitted', predicted: 'submitted', confidence: 0.9 },
      { lang: 'it', expected: 'error', predicted: 'error', confidence: 0.95 },
    ];
    expect(recommendThreshold(rows, { critical: 'submitted' })).toMatchObject({ threshold: 0.71, falseCritical: 0, answered: 2 });
    expect(recommendThreshold([rows[0]], { critical: 'submitted' })).toBeNull();
    const report = evaluate(rows, { critical: 'submitted' });
    expect(report.it).toMatchObject({ cases: 4, falseCritical: 1, enoughCases: false });
    expect(report.all.cases).toBe(4);
    expect(formatReport(report)).toContain('soglia consigliata 0.71');
  });

  it('runs the cases through decide() and reports per language without printing a text', async () => {
    const fetchImpl = fakeModel(cases, cases[1].text);
    const lines: string[] = [];
    const code = await main(['--file', FIXTURE, '--concurrency', '2'], {
      out: (line: string) => lines.push(line),
      deps: { config: CONFIG, readRemote: async () => '', fetchImpl },
    });
    expect(code).toBe(0);
    const printed = lines.join('\n');
    expect(printed).toContain('== it: 4 casi');
    expect(printed).toContain('== all: 14 casi');
    expect(printed).toMatch(/false «critiche» 1/);
    for (const item of cases) expect(printed).not.toContain((item as any).text.slice(0, 25));
    expect(fetchImpl).toHaveBeenCalledTimes(14);
  });

  it('reports no cases with a non-zero exit', async () => {
    const lines: string[] = [];
    expect(await main(['--dir', path.resolve(__dirname, 'fixtures', 'nonexistent-bench-dir')], { out: (line: string) => lines.push(line) })).toBe(1);
    expect(lines.join('')).toContain('Nessun caso');
  });

  it('default questions keep the options in the measured order', () => {
    expect(PORTAL_PAGE_QUESTIONS[0].options.map((option: any) => option.value))
      .toEqual(['submitted', 'form', 'review', 'error', 'login', 'captcha', 'closed']);
  });
});

describe('decision-bench-collect', () => {
  const order = { applicantName: 'Anna Beispiel', applicantEmail: 'anna.beispiel@example.test', candidateAlias: { address: 'anna-x1@candidature.example.test' } };
  const known = knownValuesOf(order, { fullName: 'Anna Beispiel', address: { city: 'Lugano' } });

  it('turns the saved post-click page into a cleaned, unreviewed case labelled by the rules', () => {
    const found: any = caseFromPortalEvidence({
      event: { type: 'submit_succeeded' },
      evidence: { finalOutcomes: ['confirmed'], afterSubmitSnapshot: { url: 'https://portal.example.test/done', text: 'Grazie Anna Beispiel, candidatura inviata. Conferma a anna.beispiel@example.test. Sede: Lugano' } },
    }, known);
    expect(found).toMatchObject({ source: 'portal', rules: 'confirmed', expected: 'submitted', reviewed: false, lang: 'it' });
    expect(found.text).toContain('candidatura inviata');
    for (const leaked of ['Anna', 'Beispiel', 'example.test', 'Lugano']) expect(found.text).not.toContain(leaked);
    expect(found.id).toMatch(/^[0-9a-f]{16}$/);
  });

  it('keeps no label for an outcome only a person can judge, and nothing when no page text was saved', () => {
    const ambiguous = caseFromPortalEvidence({ evidence: { finalOutcomes: ['ambiguous'], afterSubmitSnapshot: { text: 'Bitte warten Sie' } } }, known);
    expect(ambiguous).toMatchObject({ rules: 'ambiguous', expected: '' });
    expect(caseFromPortalEvidence({ evidence: { finalOutcomes: ['confirmed'] } }, known)).toBeNull();
    expect(caseFromPortalEvidence({ evidence: { afterSubmitSnapshot: { text: '   ' } } }, known)).toBeNull();
  });

  it('reads a raw employer message with its category, cleaned', () => {
    const raw = Buffer.from([
      'From: hr@employer.example.test', 'Subject: Ihre Bewerbung', 'Content-Type: text/plain; charset=utf-8', '',
      'Guten Tag Anna Beispiel, wir haben Ihre Bewerbung erhalten. Antwort an anna.beispiel@example.test',
    ].join('\r\n'));
    const found: any = caseFromInboxMessage(raw, { category: 'auto_acknowledgement' }, known);
    expect(found).toMatchObject({ source: 'inbox', rules: 'auto_acknowledgement', lang: 'de', reviewed: false });
    expect(found.text).toContain('Ihre Bewerbung');
    expect(found.text).not.toContain('Beispiel');
    expect(caseFromInboxMessage(raw, {}, known)).toBeNull();
  });

  it('guesses the language and refuses an output file inside the repository', () => {
    expect(['Grazie, la candidatura non è stata inviata', 'Your application has been received, thank you', 'Merci, votre candidature est transmise'].map(guessLanguage))
      .toEqual(['it', 'en', 'fr']);
    expect(guessLanguage('12345')).toBe('xx');
    expect(() => assertOutsideRepo(path.resolve(__dirname, '..', 'tmp-cases.jsonl'))).toThrow(/outside the repository/);
    expect(() => assertOutsideRepo(path.join(path.parse(process.cwd()).root, 'private-cases', 'a.jsonl'))).not.toThrow();
  });
});
