import { describe, expect, it, vi } from 'vitest';
import { analyze, reconcileSwitches, render } from '../scripts/assisted-application/readiness-report.mjs';

const at = Date.now();
const horizon = 72 * 3600 * 1000;
const rows = (id: string, quote = 'quote_0') => [
  { question: 'state', model_outcome: 'submitted' },
  { question: 'sent', model_outcome: 'true' },
  { question: 'evidence', model_outcome: quote },
].map((row) => ({ ...row, use: 'portal_page', ref: id, created_at: at, confidence: 1 }));

describe('application readiness', () => {
  it('counts a repeated keyed question once and keeps the first outcome', () => {
    const records = rows('proved').map((row) => ({ ...row, page_key: 'fixture-page' }));
    const data = { receipts: new Map([['proved', [at + 1]]]), attempts: [], now: at + 2 };
    const report = analyze({ ...data, records });
    expect(report.recent.portal).toBe(3);
    expect(report.portal).toMatchObject({ known: 1, agree: 1 });
    expect(analyze({ ...data, records: [...records, { ...records[0], model_outcome: 'error' }] })).toEqual(report);
  });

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

const portal = 'DECISION_USE_PORTAL_PAGE';
const compare = 'ASSISTED_APPLICATION_PRESUBMIT_COMPARE';
const memory = 'ASSISTED_APPLICATION_FIELD_MEMORY';

function fixture(state = 'shadow') {
  const parameter = () => ({
    defaultValue: { value: state },
    conditionalValues: { p0_mask_public_fetch: { useInAppDefault: true } },
  });
  const config = {
    get etag() { return '"fixture-etag"'; },
    conditions: [{ name: 'p0_mask_public_fetch', expression: 'true' }],
    parameters: { [portal]: parameter(), [compare]: parameter() },
    parameterGroups: { Runner: { parameters: { [memory]: parameter() } } },
  };
  const report = analyze({ records: [], attempts: [], receipts: new Map() });
  const rc = {
    createTemplateFromJSON: (json: string) => JSON.parse(json),
    validateTemplate: vi.fn(async (next) => ({ ...next, etag: '"validation-etag"' })),
    publishTemplate: vi.fn(async (next) => next),
  };
  return { config, report, rc };
}

describe('readiness switch reconciliation', () => {
  it('turns on only the ready grouped flag and preserves the mask byte for byte', async () => {
    const { config, report, rc } = fixture();
    report.memory.decisions = 10;
    const result = await reconcileSwitches(report, config, rc, { apply: true, now: new Date(at) });
    expect(result.states).toEqual({ [portal]: 'shadow', [compare]: 'shadow', [memory]: 'on' });
    expect(rc.validateTemplate).toHaveBeenCalledOnce();
    expect(rc.publishTemplate).toHaveBeenCalledOnce();
    const next = rc.publishTemplate.mock.calls[0][0];
    expect(next.etag).toBe(config.etag);
    expect(next.parameters).toEqual(config.parameters);
    expect(JSON.stringify(next.conditions)).toBe(JSON.stringify(config.conditions));
    expect(JSON.stringify(next.parameterGroups.Runner.parameters[memory].conditionalValues))
      .toBe(JSON.stringify(config.parameterGroups.Runner.parameters[memory].conditionalValues));
    expect(render(report, result)).toContain(`acceso da solo il ${new Date(at).toISOString().slice(0, 10)}`);
  });

  it.each(['off', 'unknown'])('blocks activation with violations, unreviewed fields, or a default of %s', async (state) => {
    const { config, report, rc } = fixture();
    config.parameterGroups.Runner.parameters[memory].defaultValue.value = state;
    Object.assign(report.portal, { known: 20, agree: 20, noQuote: 1 });
    Object.assign(report.compare, { checked: 10, unreviewed: 1 });
    report.memory.decisions = 10;
    const result = await reconcileSwitches(report, config, rc, { apply: true });
    expect(result.states).toEqual({ [portal]: 'shadow', [compare]: 'shadow', [memory]: state });
    expect(rc.publishTemplate).not.toHaveBeenCalled();
  });

  it('returns on flags with violations to shadow in the same publication', async () => {
    const { config, report, rc } = fixture('on');
    report.portal.wrongSent = 2;
    report.compare.requiredFalse = 1;
    report.memory.unsafe = 3;
    const result = await reconcileSwitches(report, config, rc, { apply: true });
    expect(result.states).toEqual({ [portal]: 'shadow', [compare]: 'shadow', [memory]: 'shadow' });
    expect(result.allOn).toBe(false);
    expect(rc.publishTemplate).toHaveBeenCalledOnce();
    expect(render(report, result)).toMatch(/^> \*\*Rimesso in ombra da solo: DECISION_USE_PORTAL_PAGE, wrongSent=2/);
  });

  it.each(['Errore di pubblicazione', 'Conflitto ETag'])('reports %s without recording a change', async (message) => {
    const { config, report, rc } = fixture('on');
    const before = JSON.stringify(config);
    report.portal.noQuote = 1;
    rc.publishTemplate.mockRejectedValueOnce(new Error(message));
    const result = await reconcileSwitches(report, config, rc, { apply: true });
    expect(rc.publishTemplate).toHaveBeenCalledOnce();
    expect(JSON.stringify(config)).toBe(before);
    expect(result.states[portal]).toBe('on');
    expect(result.allOn).toBe(false);
    expect(result.applied).toEqual([]);
    expect(render(report, result)).toContain('Pubblicazione Remote Config fallita');
  });

  it('ignores the useInAppDefault mask when computing allOn', async () => {
    const { config, report, rc } = fixture('on');
    const result = await reconcileSwitches(report, config, rc, { apply: true });
    expect(result.allOn).toBe(true);
    expect(rc.publishTemplate).not.toHaveBeenCalled();
  });

  it('keeps allOn false when an explicit conditional is shadow', async () => {
    const { config, report, rc } = fixture('on');
    Object.assign(config.parameters[portal].conditionalValues, { cohort: { value: 'shadow' } });
    expect((await reconcileSwitches(report, config, rc, { apply: true })).allOn).toBe(false);
  });

  it('reports an off cohort and leaves a ready default in shadow', async () => {
    const { config, report, rc } = fixture();
    Object.assign(config.parameters[compare].conditionalValues, { cohort: { value: 'off' } });
    report.compare.checked = 10;
    const result = await reconcileSwitches(report, config, rc, { apply: true });
    expect(result.states[compare]).toBe('shadow');
    expect(rc.publishTemplate).not.toHaveBeenCalled();
    expect(render(report, result)).toContain('coorte impostata su off');
  });

  it('previews both changes without validating or publishing in report-only mode', async () => {
    const { config, report, rc } = fixture();
    config.parameters[compare].defaultValue.value = 'on';
    report.compare.requiredFalse = 1;
    report.memory.decisions = 10;
    const result = await reconcileSwitches(report, config, rc);
    expect(rc.validateTemplate).not.toHaveBeenCalled();
    expect(rc.publishTemplate).not.toHaveBeenCalled();
    expect(result.states).toEqual({ [portal]: 'shadow', [compare]: 'on', [memory]: 'shadow' });
    expect(render(report, result)).toContain(`accenderei: ${memory}`);
    expect(render(report, result)).toContain(`rimetterei in ombra: ${compare}, requiredFalse=1`);
  });
});

describe('violations collected while on', () => {
  it('rolls back a reviewed required false alarm and both forms of unsafe method reuse', async () => {
    const { config, rc } = fixture('on');
    const choice = { mode: 'on', proposed: 'keyboard', defaultMethod: 'fill', priorFailures: 0 };
    const data = {
      records: rows('no-quote', 'none').map((row) => ({ ...row, mode: 'on' })),
      receipts: new Map(),
      attempts: [{ id: 'example-on', evidence: {
        presubmitCompare: { mode: 'on', checked: 10, fields: [
          { status: 'different', required: true, fieldId: 'example-required' },
        ] },
        fieldMemoryChecks: [
          { method: 'keyboard', choice, applyFailed: true },
          { method: 'keyboard', choice, status: 'different', noteSaved: true, rereadAfterTransition: true },
          { method: 'keyboard', choice, status: 'different', noteSaved: false, rereadAfterTransition: true },
          { method: 'fill', choice, applyFailed: true },
        ],
      } }],
    };
    const initial = analyze(data);
    expect(initial.compare).toMatchObject({ checked: 10, differences: 1, unreviewed: 1 });
    const report = analyze({ ...data, labels: { [initial.review[0].key]: 'false_alarm' } });
    expect(report.portal.noQuote).toBe(1);
    expect(report.compare).toMatchObject({ requiredFalse: 1, unreviewed: 0 });
    expect(report.memory).toMatchObject({ unsafe: 2, failed: 2, unknown: 1 });
    const result = await reconcileSwitches(report, config, rc, { apply: true });
    expect(result.states).toEqual({ [portal]: 'shadow', [compare]: 'shadow', [memory]: 'shadow' });
  });
});
