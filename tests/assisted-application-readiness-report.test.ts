import { describe, expect, it } from 'vitest';
import { analyze, render } from '../scripts/assisted-application/readiness-report.mjs';

const at = Date.now();
const horizon = 72 * 3600 * 1000;
const rows = (id: string, quote = 'quote_0') => [
  { question: 'state', model_outcome: 'submitted' },
  { question: 'sent', model_outcome: 'true' },
  { question: 'evidence', model_outcome: quote },
].map((row) => ({ ...row, use: 'portal_page', ref: id, created_at: at, confidence: 1 }));

describe('application readiness', () => {
  it('separates valid proof, absent citations, pending and expired cases', () => {
    const records = [...rows('proved'), ...rows('pending'), ...rows('no-quote', 'none')];
    const receipts = new Map([['proved', [at + 1]]]);
    const data = { records, receipts, attempts: [] };
    expect(analyze({ ...data, now: at + 2 }).portal).toMatchObject({
      known: 1, agree: 1, pending: 1, noQuote: 1, wrongSent: 0,
    });
    const result = analyze({ ...data, now: at + horizon });
    expect(result.portal).toMatchObject({ known: 2, agree: 1, wrongSent: 1 });
    expect(render(result)).toMatch(/^> \*\*NON accendere/);
  });

  it('keeps review values private and counts reviewed required false alarms', () => {
    const data = {
      records: [], receipts: new Map(),
      attempts: [{ id: 'fixture-run', presubmitReviewValues: [{ index: 0, approved: 'invented-approved', reread: 'invented-reread' }], evidence: {
        presubmitCompare: { mode: 'shadow', checked: 10, fields: [
          { status: 'different', required: true, fieldId: 'field-demo' },
        ] },
        fieldMemoryChecks: [{ status: 'same', method: 'fill', rereadAfterTransition: true, noteSaved: true,
          choice: { defaultMethod: 'fill', proposed: 'keyboard', priorFailures: 1 } }],
      } }],
    };
    const initial = analyze(data);
    expect(initial.compare.unreviewed).toBe(1);
    expect(initial.review[0]).toMatchObject({ approved: 'invented-approved', reread: 'invented-reread' });
    const reviewed = analyze({ ...data, labels: { [initial.review[0].key]: 'false_alarm' } });
    expect(reviewed.compare).toMatchObject({ unreviewed: 0, requiredFalse: 1 });
    expect(reviewed.memory).toMatchObject({ decisions: 1, succeeded: 1, unsafe: 1 });
    expect(render(initial)).not.toMatch(/invented|field-demo|fixture-run/);
  });
});
