import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { analyze, decisionApiEnabled, reconcileSwitches, render } from '../scripts/assisted-application/readiness-report.mjs';

const at = Date.now();
const horizon = 72 * 3600 * 1000;
const sinkIdFor = (value: string) => {
  const hex = createHash('sha256').update(value).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
const rows = (id: string, quote = 'quote_0') => {
  const sink_id = sinkIdFor(id);
  return [
    { question: 'state', model_outcome: 'submitted' },
    { question: 'sent', model_outcome: 'true' },
    { question: 'evidence', model_outcome: quote },
  ].map((row) => ({ ...row, sink_correlation_version: 1, sink_id, use: 'portal_page', ref: id, created_at: at, confidence: 1 }));
};
const healthySources = { firestore: 'available', uploads: 'available', remoteConfig: 'available', labels: 'available', decisionApiEnabled: true };

describe('non-secret decision prerequisite', () => {
  it('reports only a boolean for a uniform 0/1 template value and unknown for missing or mixed values', () => {
    const parameter = (value: string, conditionalValues = {}) => ({ defaultValue: { value }, conditionalValues });
    expect(decisionApiEnabled({ parameters: { DECISION_API_ENABLED: parameter('1') } })).toBe(true);
    expect(decisionApiEnabled({ parameters: { DECISION_API_ENABLED: parameter('0') } })).toBe(false);
    expect(decisionApiEnabled({ parameters: { DECISION_API_ENABLED: parameter('1', { cohort: { value: '0' } }) } })).toBeNull();
    expect(decisionApiEnabled({ parameters: { DECISION_API_ENABLED: parameter('1', { cohort: { useInAppDefault: true } }) } })).toBe(true);
    expect(decisionApiEnabled({ parameters: { DECISION_API_ENABLED: parameter('secret-or-unknown') } })).toBeNull();
    expect(decisionApiEnabled({ parameterGroups: { Runner: { parameters: { DECISION_API_ENABLED: parameter('1') } } } })).toBeNull();
    expect(decisionApiEnabled({})).toBeNull();
  });
});

describe('application readiness', () => {
  it('counts a repeated keyed question once and keeps the first outcome', () => {
    const records = rows('proved').map((row) => ({ ...row, page_key: 'fixture-page' }));
    const data = { receipts: new Map([['proved', [at + 1]]]), attempts: [], now: at + 2 };
    const report = analyze({ ...data, records });
    expect(report.recent.portal).toBe(3);
    expect(report.portal).toMatchObject({ known: 1, agree: 1 });
    const duplicate = analyze({ ...data, records: [...records, { ...records[0], model_outcome: 'error' }] });
    expect(duplicate.portal).toEqual(report.portal);
    expect(duplicate.recent.portal).toBe(report.recent.portal);
    expect(duplicate.sources).toMatchObject({ recordsRead: 4, portalRecordsRead: 4, pageGroups: 1 });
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
          ...Array.from({ length: 9 }, () => ({ status: 'same', required: false })),
        ] },
        fieldMemoryChecks: [{ status: 'same', method: 'fill', rereadAfterTransition: true, noteSaved: true,
          choice: { mode: 'shadow', defaultMethod: 'fill', proposed: 'keyboard', priorFailures: 1 } }],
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

  it('distinguishes a healthy empty source from an unavailable source and fails closed', async () => {
    const empty = analyze({
      records: [], attempts: [], receipts: new Map(), sourceStatus: healthySources,
      uploadStats: { enumerated: 5, matching: 0, failed: 0 },
    });
    expect(empty.sources).toMatchObject({
      firestore: 'available', recordsRead: 0, portalRecordsRead: 0,
      uploads: 'available', uploadsEnumerated: 5, uploadFilesMatching: 0, uploadPayloadsRead: 0,
    });
    expect(render(empty)).toContain('records letti 0 (0 portal)');

    const failed = analyze({
      records: [], attempts: [], receipts: new Map(),
      sourceStatus: { ...healthySources, firestore: 'unavailable', uploads: 'incomplete' },
    });
    Object.assign(failed.portal, { known: 20, agree: 20 });
    failed.compare.checked = 10;
    failed.memory.decisions = 10;
    const { config, rc } = fixture();
    const reconciled = await reconcileSwitches(failed, config, rc, { apply: true });
    expect(reconciled.states).toEqual({ [portal]: 'shadow', [compare]: 'shadow', [memory]: 'shadow' });
    expect(reconciled.allOn).toBe(false);
    expect(rc.publishTemplate).not.toHaveBeenCalled();
    expect(render(failed, reconciled)).toContain('| Pagina del portale | non verificabile |');
  });

  it('counts incomplete, low-confidence and provider-failed portal groups separately', () => {
    const record = (id: string, question: string, model_outcome: string, confidence = 1, failure?: string) => ({
      use: 'portal_page', ref: id, created_at: at, text_hash: id, question, model_outcome, confidence, locale: 'it',
      sink_correlation_version: 1, sink_id: sinkIdFor(id),
      ...(failure ? { failure } : {}),
    });
    const records = [
      record('incomplete', 'state', 'form'),
      record('low-confidence', 'state', 'form', 0.4), record('low-confidence', 'sent', 'false', 0.99),
      record('low-confidence', 'evidence', 'quote_0', 0.99),
      record('provider-failure', 'state', 'form', 0.99, 'network'), record('provider-failure', 'sent', 'false', 0.99, 'network'),
      record('provider-failure', 'evidence', 'quote_0'),
      record('doubtful', 'state', 'unknown'), record('doubtful', 'sent', 'false'), record('doubtful', 'evidence', 'quote_0'),
    ];
    const report = analyze({ records, attempts: [], receipts: new Map(), sourceStatus: healthySources });
    expect(report.sources).toMatchObject({ portalRecordsRead: 10, pageGroups: 4, incomplete: 1, lowConfidence: 1, providerFailures: 1 });
    expect(report.portal.doubtful).toBe(1);
    expect(report.portal.known).toBe(0);
  });

  it('keeps the documented legacy cohort visible and excludes it from active portal readiness', async () => {
    const activeIds = Array.from({ length: 20 }, (_, index) => `active-${index}`);
    const legacyIds = Array.from({ length: 20 }, (_, index) => `legacy-${index}`);
    const legacyRows = (id: string) => rows(id).map(({ sink_correlation_version, sink_id, ...record }) => record);
    const records = [
      ...activeIds.flatMap((id) => rows(id)),
      ...legacyIds.flatMap((id) => legacyRows(id)),
    ];
    const attempts = [
      ...activeIds.map((id) => ({ at, evidence: {
        decisionSinkCorrelationVersion: 1,
        readinessTelemetry: { version: 2, shadowSinkSuccess: 1, shadowSinkFailure: 0,
          sinkResults: [{ sinkId: sinkIdFor(id), saved: true }] },
      } })),
      ...legacyIds.map(() => ({ at, evidence: {} })),
    ];
    const receipts = new Map([...activeIds, ...legacyIds].map((id) => [id, [at + 1]]));
    const report = analyze({
      records, attempts, receipts, sourceStatus: healthySources,
      uploadStats: { enumerated: 40, matching: 40, failed: 0 },
    });
    expect(report.sources).toMatchObject({
      pageGroups: 40, activePageGroups: 20, legacyPageGroups: 20,
      portalTelemetryPayloads: 20, legacyPortalTelemetryPayloads: 20,
      portalTelemetryUnobservedPayloads: 0, sinkSuccess: 20, sinkUnmatched: 0,
    });
    expect(report.portal).toMatchObject({ known: 20, agree: 20 });
    expect(render(report)).toContain('coorte attiva 20, legacy 20');

    const { config, rc } = fixture();
    const reconciled = await reconcileSwitches(report, config, rc, { apply: true });
    expect(reconciled.states[portal]).toBe('on');
    expect(rc.publishTemplate).toHaveBeenCalledOnce();
  });

  it('correlates duplicate retries to their persisted sink identity at the readiness threshold', async () => {
    const pageIds = Array.from({ length: 20 }, (_, index) => `duplicate-retry-${index}`);
    const records = pageIds.flatMap((id) => rows(id));
    const attempts = pageIds.map((id) => ({ at, evidence: {
      decisionSinkCorrelationVersion: 1,
      readinessTelemetry: { version: 2, shadowSinkSuccess: 1, shadowSinkFailure: 0,
        sinkResults: [{ sinkId: sinkIdFor(`${id}-retry`), saved: true, duplicateOf: sinkIdFor(id) }] },
    } }));
    const receipts = new Map(pageIds.map((id) => [id, [at + 1]]));
    const report = analyze({
      records, attempts, receipts, sourceStatus: healthySources,
      uploadStats: { enumerated: 20, matching: 20, failed: 0 },
    });
    expect(report.portal).toMatchObject({ known: 20, agree: 20 });
    expect(report.sources).toMatchObject({
      portalTelemetryPayloads: 20, sinkSuccess: 20, sinkDuplicates: 20, sinkUnmatched: 0,
    });
    expect(render(report)).toContain('retry già persistiti 20');

    const { config, rc } = fixture();
    const reconciled = await reconcileSwitches(report, config, rc, { apply: true });
    expect(reconciled.states[portal]).toBe('on');
    expect(rc.publishTemplate).toHaveBeenCalledOnce();
  });

  it('treats a malformed persisted retry identity as unobserved and blocks readiness', async () => {
    const pageIds = Array.from({ length: 20 }, (_, index) => `malformed-retry-${index}`);
    const records = pageIds.flatMap((id) => rows(id));
    const attempts = pageIds.map((id) => ({ at, evidence: {
      decisionSinkCorrelationVersion: 1,
      readinessTelemetry: { version: 2, shadowSinkSuccess: 1, shadowSinkFailure: 0,
        sinkResults: [{ sinkId: sinkIdFor(`${id}-retry`), saved: true, duplicateOf: 'not-a-sink-id' }] },
    } }));
    const receipts = new Map(pageIds.map((id) => [id, [at + 1]]));
    const report = analyze({
      records, attempts, receipts, sourceStatus: healthySources,
      uploadStats: { enumerated: 20, matching: 20, failed: 0 },
    });
    expect(report.sources).toMatchObject({ portalTelemetryMalformedPayloads: 20, portalTelemetryUnobservedPayloads: 20, sinkSuccess: 0 });

    const { config, rc } = fixture();
    const reconciled = await reconcileSwitches(report, config, rc, { apply: true });
    expect(reconciled.states[portal]).toBe('shadow');
    expect(rc.publishTemplate).not.toHaveBeenCalled();
  });

  it('blocks readiness when an active upload has no sink telemetry', async () => {
    const pageIds = Array.from({ length: 20 }, (_, index) => `missing-telemetry-${index}`);
    const records = pageIds.flatMap((id) => rows(id));
    const attempts = pageIds.map((id, index) => ({ at, evidence: index === 0 ? {
      decisionSinkCorrelationVersion: 1,
    } : {
      decisionSinkCorrelationVersion: 1,
      readinessTelemetry: { version: 2, shadowSinkSuccess: 1, shadowSinkFailure: 0,
        sinkResults: [{ sinkId: sinkIdFor(id), saved: true }] },
    } }));
    const receipts = new Map(pageIds.map((id) => [id, [at + 1]]));
    const report = analyze({
      records, attempts, receipts, sourceStatus: healthySources,
      uploadStats: { enumerated: 20, matching: 20, failed: 0 },
    });
    expect(report.portal).toMatchObject({ known: 20, agree: 20 });
    expect(report.sources).toMatchObject({
      portalTelemetryUnobservedPayloads: 1, legacyPortalTelemetryPayloads: 0,
      sinkSuccess: 19, sinkUnmatched: 1,
    });

    const { config, rc } = fixture();
    const reconciled = await reconcileSwitches(report, config, rc, { apply: true });
    expect(reconciled.states[portal]).toBe('shadow');
    expect(rc.publishTemplate).not.toHaveBeenCalled();
  });

  it.each(['unrecognized', '__proto__'])('keeps an active group with unknown question %s fail-closed instead of classifying it as legacy', async (question) => {
    const sinkId = sinkIdFor(question);
    const report = analyze({
      records: [{
        use: 'portal_page', ref: question, created_at: at, text_hash: question,
        mode: 'shadow', question, sink_correlation_version: 1, sink_id: sinkId,
      }],
      attempts: [{ at, evidence: {
        decisionSinkCorrelationVersion: 1,
        readinessTelemetry: { version: 2, shadowSinkSuccess: 1, shadowSinkFailure: 0,
          sinkResults: [{ sinkId, saved: true }] },
      } }],
      receipts: new Map(), sourceStatus: healthySources,
      uploadStats: { enumerated: 1, matching: 1, failed: 0 },
    });
    expect(report.sources).toMatchObject({
      activePageGroups: 1, legacyPageGroups: 0, incomplete: 1,
      pageSinkGroupsUnkeyed: 1, sinkUnmatched: 2,
    });

    Object.assign(report.portal, { known: 20, agree: 20 });
    const { config, rc } = fixture();
    const reconciled = await reconcileSwitches(report, config, rc, { apply: true });
    expect(reconciled.states[portal]).toBe('shadow');
    expect(rc.publishTemplate).not.toHaveBeenCalled();
  });

  it('does not promote the portal switch at the sample threshold when a portal group is incomplete', async () => {
    const records = Array.from({ length: 20 }, (_, index) => rows(`valid-${index}`)).flat();
    records.push(...['state', 'sent'].map((question) => ({
      use: 'portal_page', ref: 'incomplete', created_at: at, text_hash: 'incomplete',
      question, model_outcome: question === 'state' ? 'form' : 'false', rules_outcome: question === 'state' ? 'form' : 'false',
      confidence: 1, locale: 'it', sink_correlation_version: 1, sink_id: sinkIdFor('incomplete'),
    })));
    const receipts = new Map(Array.from({ length: 20 }, (_, index) => [`valid-${index}`, [at + 1]]));
    const attemptIds = [...Array.from({ length: 20 }, (_, index) => `valid-${index}`), 'incomplete'];
    const attempts = attemptIds.map((id) => ({ at, evidence: {
      decisionSinkCorrelationVersion: 1,
      readinessTelemetry: { version: 2, shadowSinkSuccess: 1, shadowSinkFailure: 0,
        sinkResults: [{ sinkId: sinkIdFor(id), saved: true }] },
    } }));
    const report = analyze({
      records, attempts, receipts, sourceStatus: healthySources,
      uploadStats: { enumerated: 21, matching: 21, failed: 0 },
    });
    expect(report.portal).toMatchObject({ known: 20, agree: 20 });
    expect(report.sources).toMatchObject({ incomplete: 1, sinkUnmatched: 2, telemetryUnobservedPayloads: 0 });

    const { config, rc } = fixture();
    config.parameters[compare].defaultValue.value = 'on';
    config.parameterGroups.Runner.parameters[memory].defaultValue.value = 'on';
    report.compare.checked = 10;
    report.memory.decisions = 10;
    const reconciled = await reconcileSwitches(report, config, rc, { apply: true });
    expect(reconciled.states[portal]).toBe('shadow');
    expect(rc.publishTemplate).not.toHaveBeenCalled();
  });

  it('blocks portal readiness when sink successes exceed the page-group count', async () => {
    const pageIds = Array.from({ length: 20 }, (_, index) => `sink-count-${index}`);
    const records = pageIds.flatMap((id) => rows(id));
    const receipts = new Map(pageIds.map((id) => [id, [at + 1]]));
    const attempts = [...pageIds, 'extra-page'].map((id) => ({ at, evidence: {
      decisionSinkCorrelationVersion: 1,
      readinessTelemetry: { version: 2, shadowSinkSuccess: 1, shadowSinkFailure: 0,
        sinkResults: [{ sinkId: sinkIdFor(id), saved: true }] },
    } }));
    const report = analyze({
      records, attempts, receipts, sourceStatus: healthySources,
      uploadStats: { enumerated: 21, matching: 21, failed: 0 },
    });
    expect(report.portal).toMatchObject({ known: 20, agree: 20 });
    expect(report.sources).toMatchObject({ pageGroups: 20, sinkSuccess: 21, sinkUnmatched: 1 });

    const { config, rc } = fixture();
    const reconciled = await reconcileSwitches(report, config, rc, { apply: true });
    expect(reconciled.states[portal]).toBe('shadow');
    expect(rc.publishTemplate).not.toHaveBeenCalled();
  });

  it('blocks portal readiness when sink successes use the wrong identity at an otherwise equal count', async () => {
    const pageIds = Array.from({ length: 20 }, (_, index) => `sink-count-${index}`);
    const records = pageIds.flatMap((id) => rows(id));
    const receipts = new Map(pageIds.map((id) => [id, [at + 1]]));
    const attemptedIds = [...pageIds.slice(0, 19), 'different-page'];
    const attempts = attemptedIds.map((id) => ({ at, evidence: {
      decisionSinkCorrelationVersion: 1,
      readinessTelemetry: { version: 2, shadowSinkSuccess: 1, shadowSinkFailure: 0,
        sinkResults: [{ sinkId: sinkIdFor(id), saved: true }] },
    } }));
    const report = analyze({
      records, attempts, receipts, sourceStatus: healthySources,
      uploadStats: { enumerated: 20, matching: 20, failed: 0 },
    });
    expect(report.portal).toMatchObject({ known: 20, agree: 20 });
    expect(report.sources).toMatchObject({
      pageGroups: 20, portalTelemetryPayloads: 20, portalTelemetryUnobservedPayloads: 0,
      sinkSuccess: 20, sinkFailure: 0, sinkUnmatched: 2,
    });

    const { config, rc } = fixture();
    const reconciled = await reconcileSwitches(report, config, rc, { apply: true });
    expect(reconciled.states[portal]).toBe('shadow');
    expect(rc.publishTemplate).not.toHaveBeenCalled();
  });

  it.each([
    { mode: 'shadow', checked: 10 },
    { mode: 'shadow', checked: 10, fields: [{ status: 'mystery' }] },
  ])('does not promote the compare switch at the threshold for a malformed envelope %#', async (malformed) => {
    const valid = {
      mode: 'shadow', checked: 10,
      fields: Array.from({ length: 10 }, () => ({ status: 'same', required: false })),
    };
    const attempts = [valid, malformed].map((presubmitCompare) => ({ evidence: {
      decisionSinkCorrelationVersion: 1,
      readinessTelemetry: { version: 2, shadowSinkSuccess: 0, shadowSinkFailure: 0, sinkResults: [] },
      presubmitCompare,
    } }));
    const report = analyze({
      records: [], attempts, receipts: new Map(), sourceStatus: healthySources,
      uploadStats: { enumerated: 2, matching: 2, failed: 0 },
    });
    expect(report.compare.checked).toBe(10);
    expect(report.sources).toMatchObject({ uploads: 'incomplete', malformedComparePayloads: 1 });

    const { config, rc } = fixture();
    config.parameters[portal].defaultValue.value = 'on';
    config.parameterGroups.Runner.parameters[memory].defaultValue.value = 'on';
    report.memory.decisions = 10;
    const reconciled = await reconcileSwitches(report, config, rc, { apply: true });
    expect(reconciled.states[compare]).toBe('shadow');
    expect(rc.publishTemplate).not.toHaveBeenCalled();
  });

  it('counts upload denominators and sink outcomes, and keeps the portal switch shadow after a sink failure', async () => {
    const savedSinkId = sinkIdFor('sink-failure');
    const failedSinkId = sinkIdFor('sink-failure-extra');
    const attempts = [
      { id: 'fixture-a', at, evidence: {
        decisionSinkCorrelationVersion: 1,
        readinessTelemetry: { version: 2, shadowSinkSuccess: 1, shadowSinkFailure: 1, sinkResults: [
          { sinkId: savedSinkId, saved: true }, { sinkId: failedSinkId, saved: false },
        ] },
        presubmitCompare: { mode: 'shadow', checked: 4, fields: Array.from({ length: 4 }, () => ({ status: 'same' })) }, fieldMemoryChecks: [],
      } },
      { id: 'fixture-b', at, evidence: {
        presubmitCompare: { mode: 'shadow', checked: 5, fields: Array.from({ length: 5 }, () => ({ status: 'same' })) }, fieldMemoryChecks: [],
      } },
    ];
    const report = analyze({
      records: rows('sink-failure'), attempts, receipts: new Map([['sink-failure', [at + 1]]]),
      sourceStatus: healthySources, uploadStats: { enumerated: 8, matching: 2, failed: 0 },
    });
    expect(report.sources).toMatchObject({
      uploadsEnumerated: 8, uploadFilesMatching: 2, uploadPayloadsRead: 2, uploadPayloadsFailed: 0,
      comparePayloads: 2, compareFields: 9, memoryPayloads: 2, memoryChecks: 0,
      telemetryPayloads: 1, telemetryUnobservedPayloads: 1, sinkSuccess: 1, sinkFailure: 1,
    });
    Object.assign(report.portal, { known: 20, agree: 20 });
    report.memory.decisions = 9;
    const { config, rc } = fixture();
    const reconciled = await reconcileSwitches(report, config, rc, { apply: true });
    expect(reconciled.states[portal]).toBe('shadow');
    expect(rc.publishTemplate).not.toHaveBeenCalled();
    expect(render(report, reconciled)).toContain('sink ok 1, falliti 1');
  });

  it('marks a malformed present memory choice incomplete at the sample threshold', async () => {
    const validChoice = { mode: 'shadow', proposed: 'keyboard', defaultMethod: 'fill', priorFailures: 1 };
    const checks = [
      ...Array.from({ length: 10 }, () => ({
        method: 'fill', status: 'same', noteSaved: true, rereadAfterTransition: true, choice: validChoice,
      })),
      { method: 'fill', status: 'same', noteSaved: true, rereadAfterTransition: true, choice: 'malformed' },
    ];
    const report = analyze({
      records: [], receipts: new Map(), attempts: [{ at, evidence: {
        decisionSinkCorrelationVersion: 1,
        readinessTelemetry: { version: 2, shadowSinkSuccess: 0, shadowSinkFailure: 0, sinkResults: [] },
        fieldMemoryChecks: checks,
      } }], sourceStatus: healthySources,
      uploadStats: { enumerated: 1, matching: 1, failed: 0 },
    });
    expect(report.memory.decisions).toBe(0);
    expect(report.sources).toMatchObject({ uploads: 'incomplete', malformedMemoryPayloads: 1 });

    const { config, rc } = fixture();
    Object.assign(report.portal, { known: 20, agree: 20 });
    report.compare.checked = 10;
    report.memory.decisions = 10;
    const reconciled = await reconcileSwitches(report, config, rc, { apply: true });
    expect(reconciled.states[memory]).toBe('shadow');
    expect(rc.publishTemplate).not.toHaveBeenCalled();
  });

  it('accepts a memory check with no choice as a valid non-decision', () => {
    const report = analyze({
      records: [], receipts: new Map(), attempts: [{ at, evidence: {
        fieldMemoryChecks: [{ method: 'fill', status: 'same' }],
      } }], sourceStatus: healthySources,
      uploadStats: { enumerated: 1, matching: 1, failed: 0 },
    });
    expect(report.sources).toMatchObject({ uploads: 'available', malformedMemoryPayloads: 0 });
    expect(report.memory.decisions).toBe(0);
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
  const report = analyze({
    records: [], attempts: [], receipts: new Map(), sourceStatus: healthySources,
    uploadStats: { enumerated: 0, matching: 0, failed: 0 },
  });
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
          ...Array.from({ length: 9 }, () => ({ status: 'same', required: false })),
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
