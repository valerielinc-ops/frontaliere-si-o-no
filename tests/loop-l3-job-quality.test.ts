import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error — the recorder is a dependency-free ESM CI script.
import { recordLoopEvidence } from '../scripts/ci/record-loop-fleet-evidence.mjs';
import {
  readScheduledSummaryKeys,
  runL3,
  validateJobSummaries,
} from '../scripts/ci/loop-l3-job-quality.mjs';

const NOW = new Date('2026-09-12T12:00:00.000Z');

function job(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    slug: 'job-1',
    title: 'Operatore logistico',
    company: 'Example SA',
    companyKey: 'example-sa',
    source: 'Example crawler',
    country: 'CH',
    url: 'https://jobs.example.test/job-1',
    applyUrl: 'https://jobs.example.test/job-1/apply',
    crawledAt: NOW.toISOString(),
    firstSeenAt: NOW.toISOString(),
    ...overrides,
  };
}

function summary(overrides: Record<string, unknown> = {}) {
  return {
    file: 'example.json',
    data: {
      key: 'example',
      generatedAt: NOW.toISOString(),
      total: 1,
      newCount: 1,
      updatedCount: 0,
      removedCount: 0,
      unchangedCount: 0,
      newJobs: [job()],
      updatedJobs: [],
      removedJobs: [],
      unchangedJobs: [],
      ...overrides,
    },
  };
}

function outcomes(overrides: Record<string, unknown> = {}) {
  return {
    generatedAt: NOW.toISOString(),
    independent: true,
    evidence: {
      source: 'job-apply-telemetry',
      sourceRefs: ['job-crawler-summaries', 'application-handoff'],
    },
    eligibleJobSessions: 120,
    validHandoffs: 90,
    applications: 12,
    ...overrides,
  };
}

function tempSource(summaryValue: unknown, outcomeValue: unknown = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-l3-test-'));
  const summaryDir = path.join(dir, 'summaries');
  fs.mkdirSync(summaryDir, { recursive: true });
  fs.writeFileSync(path.join(summaryDir, 'example.json'), `${JSON.stringify(summaryValue)}\n`);
  const outcomePath = path.join(dir, 'outcomes.json');
  if (outcomeValue !== null) fs.writeFileSync(outcomePath, `${JSON.stringify(outcomeValue)}\n`);
  return { dir, summaryDir, outcomePath };
}

describe('L3 Job Quality → Apply', () => {
  it('keeps malformed summary entries visible instead of throwing while reading aggregate metadata', () => {
    const verdict = validateJobSummaries([null], { outcomes: outcomes(), now: NOW });
    expect(verdict.ok).toBe(false);
    expect(verdict.issues.join(' ')).toContain('summary is not an object');
  });

  it('accepts complete summaries and keeps the handoff metric explicit', () => {
    const verdict = validateJobSummaries([summary()], { outcomes: outcomes(), now: NOW });
    expect(verdict).toMatchObject({ ok: true, quality: 'observed' });
    expect(verdict.snapshot.outcomes).toMatchObject({ eligibleJobSessions: 120, validHandoffs: 90 });
  });

  it.each([
    ['aborted 429 receipt', {
      abortKind: 'connection-level-fetch',
      fetchReceipt: { fetchOutcome: null, listingTerminalStatus: 429, httpStatuses: [{ status: 429 }] },
    }],
    ['exhausted retry', { lastFetchOutcome: 'exhausted_retry' }],
    ['unavailable feed endpoint', { lastFetchOutcome: 'feed_endpoint_unavailable' }],
    ['anti-bot refusal', { lastFetchOutcome: 'anti_bot_block' }],
  ])('does not treat a recent %s summary as source-fresh', (_label, failure) => {
    const verdict = validateJobSummaries([summary(failure)], { outcomes: outcomes(), now: NOW });

    expect(verdict).toMatchObject({
      ok: false,
      quality: 'stale',
      snapshot: {
        freshSummaries: 0,
        staleSummaries: 1,
        staleSummaryIssueCount: 1,
        sourceFailedSummaries: 1,
        jobsInspected: 0,
        validJobs: 0,
      },
    });
    expect(verdict.issues.join(' ')).toContain('source refresh failed');
  });

  it('does not publish a handoff metric from the old slice retained after a failed refresh', async () => {
    const failedSummary = {
      ...summary().data,
      abortKind: 'connection-level-fetch',
      lastFetchOutcome: 'exhausted_retry',
      fetchReceipt: { fetchOutcome: 'exhausted_retry', httpStatuses: [{ status: 429 }] },
    };
    const source = tempSource(failedSummary, outcomes());
    const result = await runL3({
      now: NOW,
      summaryDir: source.summaryDir,
      outcomePath: source.outcomePath,
      reportDir: source.dir,
      logger: { log() {} },
    });

    expect(result.verdict).toMatchObject({ ok: false, quality: 'stale' });
    expect(result.verdict.snapshot).toMatchObject({ sourceFailedSummaries: 1, validJobs: 0, jobsInspected: 0 });
    expect(result.outcome).toMatchObject({ status: 'partial', independent: false, numerator: null, denominator: null });
    expect(result.observation).toMatchObject({ numerator: null, denominator: null });
  });

  it('keeps legacy summaries without an explicitly failed receipt compatible', () => {
    const verdict = validateJobSummaries([summary({
      fetchReceipt: { phase: 'detail', fetchOutcome: null, httpStatuses: [{ status: 404 }] },
    })], { outcomes: outcomes(), now: NOW });

    expect(verdict).toMatchObject({ ok: true, quality: 'observed' });
    expect(verdict.snapshot).toMatchObject({ freshSummaries: 1, staleSummaries: 0, sourceFailedSummaries: 0, validJobs: 1 });
  });

  it('accepts a retried 429 when the receipt records a successful final source read', () => {
    const verdict = validateJobSummaries([summary({
      lastFetchOutcome: 'ok',
      fetchReceipt: {
        fetchOutcome: 'ok',
        listingTerminalStatus: 200,
        httpStatuses: [{ status: 429 }, { status: 200 }],
      },
    })], { outcomes: outcomes(), now: NOW });

    expect(verdict).toMatchObject({ ok: true, quality: 'observed' });
    expect(verdict.snapshot).toMatchObject({ freshSummaries: 1, staleSummaries: 0, sourceFailedSummaries: 0 });
  });

  it('accepts a 404 pagination terminator only when the collector recorded completion', () => {
    const accepted = validateJobSummaries([summary({
      fetchReceipt: {
        fetchOutcome: null,
        listingTerminalStatus: 404,
        listingCompletion: 'complete',
      },
    })], { outcomes: outcomes(), now: NOW });
    expect(accepted).toMatchObject({ ok: true, quality: 'observed' });
    expect(accepted.snapshot).toMatchObject({ freshSummaries: 1, staleSummaries: 0, sourceFailedSummaries: 0 });

    const incomplete = validateJobSummaries([summary({
      fetchReceipt: {
        fetchOutcome: null,
        listingTerminalStatus: 404,
        listingCompletion: 'incomplete',
      },
    })], { outcomes: outcomes(), now: NOW });
    expect(incomplete).toMatchObject({ ok: false, quality: 'stale' });
    expect(incomplete.issues.join(' ')).toContain('listing completion is incomplete');
  });

  it('does not let an expected detail 404 make a successful listing stale', () => {
    const verdict = validateJobSummaries([summary({
      lastFetchOutcome: 'ok',
      fetchReceipt: {
        phase: 'detail',
        fetchOutcome: 'ok',
        listingTerminalStatus: 200,
        httpStatuses: [
          { status: 200, url: 'https://jobs.example.test/jobs' },
          { status: 404, url: 'https://jobs.example.test/job/closed' },
        ],
      },
    })], { outcomes: outcomes(), now: NOW });

    expect(verdict).toMatchObject({ ok: true, quality: 'observed' });
    expect(verdict.snapshot).toMatchObject({ freshSummaries: 1, staleSummaries: 0, validJobs: 1 });
  });

  it('treats a terminal listing 429 as stale without relying on a per-page status vector', () => {
    const verdict = validateJobSummaries([summary({
      fetchReceipt: {
        phase: 'listing',
        fetchOutcome: null,
        // Even a contradictory completion marker must never override a 429.
        listingCompletion: 'complete',
        listingTerminalStatus: 429,
      },
    })], { outcomes: outcomes(), now: NOW });

    expect(verdict).toMatchObject({
      ok: false,
      quality: 'stale',
      snapshot: { freshSummaries: 0, staleSummaries: 1, sourceFailedSummaries: 1, validJobs: 0 },
    });
    expect(verdict.issues.join(' ')).toContain('terminal listing HTTP 429');
  });

  it('keeps a source-backed handoff independent when only a sibling summary is stale', async () => {
    const source = tempSource(summary().data, outcomes());
    fs.writeFileSync(path.join(source.summaryDir, 'stale.json'), `${JSON.stringify({
      ...summary().data,
      key: 'stale',
      generatedAt: '2026-09-01T12:00:00.000Z',
      total: 0,
      newCount: 0,
      newJobs: [],
    })}\n`);
    const issues: Array<{ title: string; description: string; reason: string; loopTitles: string[] }> = [];
    const result = await runL3({
      now: NOW,
      summaryDir: source.summaryDir,
      outcomePath: source.outcomePath,
      reportDir: source.dir,
      issue: true,
      createIssueImpl: async (payload) => { issues.push(payload); },
      logger: { log() {} },
    });

    expect(result.verdict).toMatchObject({
      ok: false,
      quality: 'partial',
      snapshot: {
        freshSummaries: 1,
        staleSummaries: 1,
        staleSummaryIssueCount: 1,
        staleSummaryDetails: [expect.objectContaining({
          file: expect.stringContaining('stale.json'),
          generatedAt: '2026-09-01T12:00:00.000Z',
          ageHours: 264,
          maxAgeHours: 36,
        })],
        invalidJobs: 0,
      },
    });
    expect(result.verdict.issues).toEqual(expect.arrayContaining([
      expect.stringContaining('stale.json: summary is stale (264.0h old; max 36h)'),
    ]));
    expect(result.outcome).toMatchObject({
      status: 'observed',
      independent: true,
      numerator: 90,
      denominator: 120,
    });
    expect(result.observation).toMatchObject({ numerator: null, denominator: null });
    expect(result.decision.decision).toBe('candidate');

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      title: 'L3 Job Quality: apply handoff cannot be trusted',
      loopTitles: ['L3 Job Quality: apply handoff cannot be trusted'],
      reason: expect.stringMatching(/^Aggiornamento delle sorgenti incompleto; handoff osservato/),
    });
    expect(issues[0].description).toContain('Invalid jobs: 0');
    expect(issues[0].description).toContain('Handoff outcome: observed');
    expect(issues[0].description).not.toContain('quarantena runner-local');

    const recorded = recordLoopEvidence({ loopId: 'L3', reportDir: source.dir, now: NOW });
    expect(recorded.health).toMatchObject({
      ok: false,
      outcome: { status: 'observed', independent: true, numerator: 90, denominator: 120 },
      outcomeErrors: [],
    });
  });

  it('excludes retired crawler summaries from the active freshness verdict', async () => {
    const source = tempSource(summary().data, outcomes());
    const retired = ['bally', 'knowledge-lab', 'pzm-muensingen'];
    for (const key of retired) {
      fs.writeFileSync(path.join(source.summaryDir, `${key}.json`), `${JSON.stringify({
        ...summary().data,
        key,
        generatedAt: '2026-09-01T12:00:00.000Z',
      })}\n`);
    }
    const quarantinePath = path.join(source.dir, 'crawler-quarantine.json');
    fs.writeFileSync(quarantinePath, `${JSON.stringify({
      schemaVersion: 1,
      retired: Object.fromEntries(retired.map((key) => [key, { reason: 'fixture' }])),
    })}\n`);

    const result = await runL3({
      now: NOW,
      summaryDir: source.summaryDir,
      outcomePath: source.outcomePath,
      quarantinePath,
      reportDir: source.dir,
      logger: { log() {} },
    });

    expect(result.verdict).toMatchObject({
      ok: true,
      quality: 'observed',
      candidates: [],
      snapshot: {
        discoveredSummaryCount: 4,
        summaryCount: 1,
        ignoredRetiredSummaries: 3,
        retiredSummaryKeys: retired,
        freshSummaries: 1,
        staleSummaries: 0,
        invalidJobs: 0,
      },
    });
    expect(result.outcome).toMatchObject({
      status: 'observed',
      independent: true,
      numerator: 90,
      denominator: 120,
    });
    expect(fs.readFileSync(path.join(source.dir, 'l3-report.md'), 'utf8'))
      .toContain('- Retired summaries ignored: 3');
  });

  it('excludes stale summaries for crawlers removed from the generation roster', () => {
    const verdict = validateJobSummaries([
      summary(),
      {
        file: 'company.json',
        data: {
          ...summary().data,
          key: 'company',
          generatedAt: '2026-09-01T12:00:00.000Z',
        },
      },
    ], {
      outcomes: outcomes(),
      now: NOW,
      scheduledSummaryKeys: ['example'],
    });

    expect(verdict).toMatchObject({
      ok: true,
      quality: 'observed',
      snapshot: {
        discoveredSummaryCount: 2,
        summaryCount: 1,
        ignoredInactiveSummaries: 1,
        inactiveSummaryKeys: ['company'],
        staleSummaries: 0,
        invalidJobs: 0,
      },
    });
    expect(verdict.issues).not.toContain(expect.stringContaining('company.json: summary is stale'));
  });

  it('uses declared primary slice names when a crawler id maps to a grouped summary file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-l3-roster-'));
    const rosterPath = path.join(dir, 'crawler-generation-roster.json');
    fs.writeFileSync(rosterPath, `${JSON.stringify({
      primarySlices: {
        burkhalter: 'data/jobs/by-crawler/burkhalter-group.json',
        example: 'data/jobs/by-crawler/example.json',
      },
    })}\n`);

    const scheduledSummaryKeys = readScheduledSummaryKeys(rosterPath);
    expect(scheduledSummaryKeys).toEqual(['burkhalter-group', 'example']);

    const verdict = validateJobSummaries([
      summary(),
      {
        file: 'burkhalter-group.json',
        data: {
          ...summary().data,
          key: 'burkhalter-group',
          newJobs: [job({
            id: 'burkhalter-job',
            slug: 'burkhalter-job',
            url: 'https://jobs.example.test/burkhalter-job',
            applyUrl: undefined,
          })],
        },
      },
    ], { outcomes: outcomes(), now: NOW, scheduledSummaryKeys });

    expect(verdict).toMatchObject({
      ok: false,
      quality: 'partial',
      issues: [expect.stringContaining('applyUrl is missing or is not an HTTPS URL')],
      snapshot: {
        summaryCount: 2,
        ignoredInactiveSummaries: 0,
        jobsInspected: 2,
        invalidJobs: 1,
      },
    });
  });

  it('requires the CH country field for the three quarantined Swiss-only producers', () => {
    for (const key of ['yellowshark', 'tether', 'bitfinex']) {
      const verdict = validateJobSummaries([
        summary({ key, newJobs: [job({ country: undefined })] }),
      ], { outcomes: outcomes(), now: NOW });

      expect(verdict.ok).toBe(false);
      expect(verdict.issues.join(' ')).toContain('country is missing or not CH');
    }
  });

  it('keeps country optional for unrelated crawler summaries', () => {
    const verdict = validateJobSummaries([
      summary({ newJobs: [job({ country: undefined })] }),
    ], { outcomes: outcomes(), now: NOW });

    expect(verdict.ok).toBe(true);
  });

  it('does not treat a numerically complete export as independent without its provenance contract', () => {
    const verdict = validateJobSummaries([summary()], {
      outcomes: outcomes({ independent: false }),
      now: NOW,
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.snapshot.outcomes.independent).toBe(false);
    expect(verdict.issues.join(' ')).toContain('independent must be explicitly true');
  });

  it('does not turn job counts or URLs into application outcomes', () => {
    const verdict = validateJobSummaries([summary()], { outcomes: null, now: NOW });
    expect(verdict.ok).toBe(false);
    expect(verdict.quality).toBe('partial');
    expect(verdict.snapshot.outcomes.eligibleJobSessions).toBeNull();
  });

  it('does not manufacture a zero handoff rate from an empty outcome cohort', async () => {
    const source = tempSource(summary().data, outcomes({ eligibleJobSessions: 0, validHandoffs: 0, applications: 0 }));
    const result = await runL3({
      now: NOW,
      summaryDir: source.summaryDir,
      outcomePath: source.outcomePath,
      logger: { log() {} },
    });
    expect(result.verdict.quality).toBe('zero');
    expect(result.observation.numerator).toBeNull();
    expect(result.observation.denominator).toBeNull();
  });

  it('quarantines a missing apply URL as a candidate', () => {
    const verdict = validateJobSummaries([summary({ newJobs: [job({ applyUrl: undefined })] })], { outcomes: outcomes(), now: NOW });
    expect(verdict.quality).toBe('partial');
    expect(verdict.candidates[0]).toMatchObject({ actionClass: 'quarantine+pr', reversible: true });
    expect(verdict.candidates[0].issueCodes.join(' ')).toContain('applyUrl');
  });

  it('accepts attested written Foglio notices without relaxing electronic handoff checks', () => {
    const key = 'foglio-ufficiale-ti';
    const publicationId = 'b5d59f85-77ed-4487-92b0-190383768d75';
    const pdf = `https://www.amtsblattportal.ch/api/v1/publications/${publicationId}/pdf`;
    const written = job({
      id: `${key}-${publicationId}`, companyKey: key, externalId: publicationId,
      url: pdf, applyUrl: undefined, officialNoticeApplicationDelivery: 'writing',
    });
    const validate = (overrides = {}, file = `${key}.json`) => validateJobSummaries([{
      ...summary({ key, newJobs: [{ ...written, ...overrides }] }), file,
    }], { outcomes: outcomes(), now: NOW });

    expect(validate().snapshot.invalidJobs).toBe(0);
    expect(validate().snapshot.outcomes.validHandoffs).toBe(90);
    for (const overrides of [
      { officialNoticeApplicationDelivery: 'electronically' },
      { officialNoticeApplicationDelivery: 'electronicallyAndWriting' },
      { officialNoticeApplicationDelivery: undefined },
      { url: `${pdf}?other=1` },
      { externalId: 'other-id' },
      { applyUrl: 'http://example.test/application' },
      { applyUrl: pdf },
      { applyUrl: `${pdf}?download=1` },
      { applyUrl: 'https://www.amtsblattportal.ch/api/v1/publications/another-publication/pdf' },
    ]) {
      expect(validate(overrides).candidates[0].issueCodes.join(' ')).toContain('applyUrl');
    }
    expect(validate({}, 'other.json').snapshot.invalidJobs).toBe(1);
  });

  it('accepts only a current exact registered Foglio direct target and rejects expired or portal targets', () => {
    const key = 'foglio-ufficiale-ti';
    const publicationId = 'a79965aa-d316-40f9-8e72-d7d4f634c483';
    const pdf = `https://www.amtsblattportal.ch/api/v1/publications/${publicationId}/pdf`;
    const directTarget = 'https://concorsi.minusio.ch/index.php?MasterId=g1_10615&id_item=10615&lng=1&node=617&rif=0c8a3fb56e';
    const directJob = job({
      id: `${key}-${publicationId}`,
      companyKey: key,
      externalId: publicationId,
      url: pdf,
      applyUrl: directTarget,
      officialApplicationEvidenceId: publicationId,
      officialNoticeApplicationDelivery: 'electronically',
      deadline: '2027-01-22',
      validThrough: '2027-01-22T23:59:59.999Z',
      validThroughSource: 'source',
    });
    const validate = (posting, now = NOW) => {
      const current = now.toISOString();
      return validateJobSummaries([{
        file: `${key}.json`,
        data: {
          ...summary({ key, generatedAt: current, newJobs: [posting] }).data,
          generatedAt: current,
        },
      }], {
        outcomes: outcomes({ generatedAt: current }),
        now,
      });
    };

    expect(validate(directJob).snapshot.invalidJobs).toBe(0);

    const afterDeadline = new Date('2027-01-23T00:00:00.000Z');
    const expired = {
      ...directJob,
      crawledAt: afterDeadline.toISOString(),
      firstSeenAt: afterDeadline.toISOString(),
    };
    const expiredVerdict = validate(expired, afterDeadline);
    expect(expiredVerdict.snapshot.invalidJobs).toBe(1);
    expect(expiredVerdict.candidates[0].issueCodes).toContain(
      'applyUrl registered direct evidence is stale or mismatched',
    );
    const legacyExpiredVerdict = validate({
      ...expired,
      officialApplicationEvidenceId: undefined,
    }, afterDeadline);
    expect(legacyExpiredVerdict.snapshot.invalidJobs).toBe(1);
    expect(legacyExpiredVerdict.candidates[0].issueCodes).toContain(
      'applyUrl registered direct evidence is stale or mismatched',
    );

    const portalJob = {
      ...directJob,
      id: 'foglio-ufficiale-ti-62c70723-4780-4a22-b949-a178c7e714b9',
      externalId: '62c70723-4780-4a22-b949-a178c7e714b9',
      url: 'https://www.amtsblattportal.ch/api/v1/publications/62c70723-4780-4a22-b949-a178c7e714b9/pdf',
      applyUrl: 'https://egov.lugano.ch/it/services/3/candidatura-online',
      officialApplicationEvidenceId: '62c70723-4780-4a22-b949-a178c7e714b9',
      deadline: '2027-01-04',
      validThrough: '2027-01-04T23:59:59.999Z',
    };
    const portalVerdict = validate(portalJob);
    expect(portalVerdict.snapshot.invalidJobs).toBe(1);
    expect(portalVerdict.candidates[0].issueCodes).toContain(
      'applyUrl registered direct evidence is stale or mismatched',
    );

    // As the crawler writes it: the general portal is never copied into `applyUrl`.
    const crawledPortal = { ...portalJob, applyUrl: undefined, officialApplicationEvidenceId: undefined };
    expect(validate(crawledPortal).snapshot.invalidJobs).toBe(0);
    const afterPortalDeadline = new Date('2027-01-05T00:00:00.000Z');
    expect(validate({
      ...crawledPortal,
      crawledAt: afterPortalDeadline.toISOString(),
      firstSeenAt: afterPortalDeadline.toISOString(),
    }, afterPortalDeadline).candidates[0].issueCodes).toContain('applyUrl is missing or is not an HTTPS URL');
    expect(validate({ ...crawledPortal, externalId: 'another-publication' }).snapshot.invalidJobs).toBe(1);
  });

  it('rejects inconsistent crawler counts and duplicate identities', () => {
    const first = summary({ newJobs: [job(), job({ id: 'job-2', slug: 'job-2' })], newCount: 1 });
    const second = summary({ file: 'other.json', data: { ...summary().data, key: 'other', newJobs: [], newCount: 0, updatedJobs: [job()] } });
    const verdict = validateJobSummaries([first, second], { outcomes: outcomes(), now: NOW });
    expect(verdict.ok).toBe(false);
    expect(verdict.issues.join(' ')).toContain('does not match');
    expect(verdict.issues.join(' ')).toContain('duplicate identity');
  });

  it('rejects a duplicate identity inside one evidence list', () => {
    const verdict = validateJobSummaries([summary({
      total: 2,
      newCount: 0,
      updatedCount: 2,
      newJobs: [],
      updatedJobs: [job(), job({ title: 'Operatore logistico aggiornato' })],
    })], { outcomes: outcomes(), now: NOW });
    expect(verdict.ok).toBe(false);
    expect(verdict.issues.join(' ')).toContain('duplicate identity id:job-1');
  });

  it('accepts an identical record repeated by an explicitly declared Swatch aggregate', () => {
    const member = summary({ key: 'eta-sa-swatch-group' });
    const aggregate = summary({ key: 'swatchgroup', aggregateOf: ['eta-sa-swatch-group'] });
    member.file = 'eta-sa-swatch-group.json';
    aggregate.file = 'swatchgroup.json';

    const verdict = validateJobSummaries([member, aggregate], { outcomes: outcomes(), now: NOW });

    expect(verdict.ok).toBe(true);
    expect(verdict.snapshot.duplicateIdentities).toBe(0);
    expect(verdict.issues).toEqual([]);
  });

  it('still rejects aggregate rows that differ from the declared owner posting', () => {
    const member = summary({ key: 'eta-sa-swatch-group' });
    const aggregate = summary({
      key: 'swatchgroup',
      aggregateOf: ['eta-sa-swatch-group'],
      newJobs: [job({ url: 'https://jobs.example.test/other' })],
    });
    member.file = 'eta-sa-swatch-group.json';
    aggregate.file = 'swatchgroup.json';

    const verdict = validateJobSummaries([member, aggregate], { outcomes: outcomes(), now: NOW });

    expect(verdict.ok).toBe(false);
    expect(verdict.snapshot.duplicateIdentities).toBe(1);
    expect(verdict.issues.join(' ')).toContain('duplicate identity id:job-1');
  });

  it('rejects an inconsistent active total and never measures its outcome', async () => {
    const inconsistent = summary({
      total: 2,
      written: 1,
      newCount: 1,
      updatedCount: 0,
      unchangedCount: 0,
    });
    const verdict = validateJobSummaries([inconsistent], { outcomes: outcomes(), now: NOW });
    expect(verdict).toMatchObject({ ok: false, quality: 'partial' });
    expect(verdict.issues.join(' ')).toContain('total (2) does not match');
    const source = tempSource({ ...inconsistent.data }, outcomes());
    const result = await runL3({
      now: NOW,
      summaryDir: source.summaryDir,
      outcomePath: source.outcomePath,
      logger: { log() {} },
    });
    expect(result.observation.numerator).toBeNull();
    expect(result.observation.denominator).toBeNull();
  });

  it('marks an all-stale source and never inverts the decision window for future outcomes', () => {
    const verdict = validateJobSummaries(
      [summary({ generatedAt: '2026-09-01T12:00:00.000Z' })],
      { outcomes: outcomes({ generatedAt: '2026-09-12T18:00:00.000Z' }), now: NOW, maxAgeHours: 36 },
    );
    expect(verdict.quality).toBe('stale');
    const source = tempSource({ ...summary().data, generatedAt: '2026-09-01T12:00:00.000Z' }, { ...outcomes(), generatedAt: '2026-09-12T18:00:00.000Z' });
    return runL3({
      now: NOW,
      summaryDir: source.summaryDir,
      outcomePath: source.outcomePath,
      logger: { log() {} },
    }).then((result) => {
      expect(result.decision.startedAt).toBe(NOW.toISOString());
      expect(Date.parse(result.decision.expiresAt)).toBeGreaterThan(Date.parse(result.decision.startedAt));
    });
  });

  it('writes reversible actions, quarantine and a separate persistence result', async () => {
    const source = tempSource({ ...summary().data, newJobs: [job({ applyUrl: 'javascript:alert(1)' })] }, null);
    const reportDir = path.join(source.dir, 'report');
    const issues: unknown[] = [];
    const result = await runL3({
      now: NOW,
      summaryDir: source.summaryDir,
      outcomePath: source.outcomePath,
      reportDir,
      apply: true,
      issue: true,
      createIssueImpl: async (payload) => { issues.push(payload); },
      logger: { log() {} },
    });
    expect(result.actionsWritten).toBe(true);
    expect(result.quarantineWritten).toBe(true);
    expect(result.issued).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(reportDir, 'l3-quarantine.json'), 'utf8')))
      .toMatchObject({ publishedSourceUntouched: true, records: [{ reversible: true }] });
    expect(JSON.parse(fs.readFileSync(path.join(reportDir, 'l3-result.json'), 'utf8')))
      .toMatchObject({ ok: false, issued: true, actionsWritten: true, quarantineWritten: true });
    expect(JSON.parse(fs.readFileSync(path.join(reportDir, 'l3-outcome.json'), 'utf8')))
      .toMatchObject({ loopId: 'L3', safeToAct: false, handoffIsNotApplication: true, publishedDataUntouched: true });
    expect(issues).toEqual([expect.objectContaining({
      title: 'L3 Job Quality: apply handoff cannot be trusted',
      description: expect.stringContaining('quarantena runner-local'),
      reason: expect.stringContaining('esito canonico dell’handoff: partial'),
    })]);
  });

  it('keeps a missing summary directory unmeasurable with null metrics', async () => {
    const result = await runL3({
      now: NOW,
      summaryDir: path.join(os.tmpdir(), 'loop-l3-no-such-directory'),
      logger: { log() {} },
    });
    expect(result.verdict.quality).toBe('unmeasurable');
    expect(result.observation.numerator).toBeNull();
    expect(result.observation.denominator).toBeNull();
  });

  it('does not write a persisted result when issue creation fails', async () => {
    const source = tempSource(summary().data, null);
    const reportDir = path.join(source.dir, 'report');
    await expect(runL3({
      now: NOW,
      summaryDir: source.summaryDir,
      outcomePath: source.outcomePath,
      reportDir,
      issue: true,
      createIssueImpl: async () => { throw new Error('issue service unavailable'); },
      logger: { log() {} },
    })).rejects.toThrow('issue service unavailable');
    expect(fs.existsSync(path.join(reportDir, 'l3-result.json'))).toBe(false);
  });
});
