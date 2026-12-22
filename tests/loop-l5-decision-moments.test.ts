import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { main, runL5, validateDecisionMoments } from '../scripts/ci/loop-l5-decision-moments.mjs';

const NOW = new Date('2026-09-12T12:00:00.000Z');

function relativeIso(hoursFromNow: number) {
  return new Date(NOW.getTime() + hoursFromNow * 3_600_000).toISOString();
}

function fuel(overrides: Record<string, unknown> = {}) {
  return {
    generatedAt: NOW.toISOString(),
    sources: { switzerland: { latestObservedUpdate: NOW.toISOString(), stationCount: 10, dieselStationCount: 9 }, exchangeRate: { chfPerEur: 0.95 } },
    summary: { municipalityCount: 10, municipalitiesWithItalyPrices: 8, municipalitiesWithSwissComparison: 6, cheaperItalyCount: 2, cheaperSwissCount: 3, tieCount: 1 },
    ...overrides,
  };
}

function border(overrides: Record<string, unknown> = {}) {
  return { updatedAt: NOW.toISOString(), perCrossing: { chiasso: { waitTimeMinutes: 3, approachMinutes: 2, totalCrossingMinutes: 5, status: 'green', source: 'here', lastUpdate: NOW.toISOString() } }, ...overrides };
}

function pharmacies(overrides: Record<string, unknown> = {}) {
  return { _fetchedAt: NOW.toISOString(), _pharmacyCount: 1, pharmacies: [{ id: 'p1', name: 'Farmacia Uno', city: 'Chiasso', country: 'CH', sourceUrl: 'https://ofct.example.test/p1', lastVerifiedAt: NOW.toISOString() }], ...overrides };
}

function duties(overrides: Record<string, unknown> = {}) {
  return { _fetchedAt: NOW.toISOString(), duties: [{ id: 'd1', pharmacyId: 'p1', startsAt: '2026-09-12T06:00:00.000Z', endsAt: '2026-09-13T06:00:00.000Z', sourceUrl: 'https://ofct.example.test/duties', status: 'verified' }], ...overrides };
}

function outcomes(overrides: Record<string, unknown> = {}) {
  return {
    generatedAt: NOW.toISOString(),
    independent: true,
    evidence: {
      source: 'ga4-decision-surface-export',
      sourceRefs: ['decision-surfaces', 'ga4-decision-surface'],
    },
    eligibleDecisionSessions: 120,
    nextUsefulActions: 45,
    ...overrides,
  };
}

function tempSource(outcomeValue: unknown = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-l5-test-'));
  const files: Record<string, string> = {};
  for (const [name, value] of Object.entries({ fuel: fuel(), border: border(), pharmacies: pharmacies(), duties: duties() })) {
    files[name] = path.join(dir, `${name}.json`);
    fs.writeFileSync(files[name], `${JSON.stringify(value)}\n`);
  }
  files.outcomes = path.join(dir, 'outcomes.json');
  if (outcomeValue !== null) fs.writeFileSync(files.outcomes, `${JSON.stringify(outcomeValue)}\n`);
  return { dir, files };
}

function validate(overrides: Record<string, unknown> = {}, outcomeValue: unknown = outcomes()) {
  return validateDecisionMoments({ fuel: fuel(), border: border(), pharmacies: pharmacies(), duties: duties(), outcomes: outcomeValue, ...overrides }, { now: NOW });
}

describe('L5 Decision Moments', () => {
  it('accepts fresh surfaces and explicit next-action outcomes', () => {
    const verdict = validate();
    expect(verdict).toMatchObject({ ok: true, quality: 'observed' });
    expect(verdict.snapshot.outcomes).toMatchObject({ eligibleDecisionSessions: 120, nextUsefulActions: 45 });
    expect(verdict.candidates.map((candidate) => candidate.surface)).toEqual(['border', 'pharmacy']);
  });

  it('recognizes every domain duty status while rejecting unknown states', () => {
    for (const status of ['pending_review', 'expired', 'conflicting']) {
      const verdict = validate({ duties: duties({ duties: [{ ...duties().duties[0], status }] }) });
      expect(verdict.issues).not.toContain('duties[0]: status is invalid');
    }

    const verdict = validate({ duties: duties({ duties: [{ ...duties().duties[0], status: 'unknown' }] }) });
    expect(verdict.issues).toContain('duties[0]: status is invalid');
  });

  it('keeps emitted candidates inside the validated registry policy', () => {
    const registry = JSON.parse(fs.readFileSync('data/loop-fleet/loop-registry.json', 'utf8'));
    const verdict = validateDecisionMoments({ fuel: fuel(), border: border(), pharmacies: pharmacies(), duties: duties(), outcomes: outcomes() }, { now: NOW, registry });
    expect(verdict).toMatchObject({ ok: true, quality: 'observed' });
    expect(verdict.snapshot.registry).toMatchObject({ loopId: 'L5', maxAutonomy: 'A3' });
    expect(verdict.candidates.every((candidate) => candidate.actionClass === 'candidate')).toBe(true);
    expect(verdict.candidates.every((candidate) => ['A0', 'A1', 'A2', 'A3'].includes(candidate.autonomy))).toBe(true);
  });

  it('does not treat an outcome as measured when registry evidence is incomplete', () => {
    const registry = JSON.parse(fs.readFileSync('data/loop-fleet/loop-registry.json', 'utf8'));
    const verdict = validateDecisionMoments({
      fuel: fuel(),
      border: border(),
      pharmacies: pharmacies(),
      duties: duties(),
      outcomes: outcomes({ evidence: { source: 'ga4-decision-surface-export', sourceRefs: ['decision-surfaces'] } }),
    }, { now: NOW, registry });

    expect(verdict.ok).toBe(false);
    expect(verdict.quality).toBe('partial');
    expect(verdict.snapshot.outcomes.quality).toBe('partial');
    expect(verdict.issues.join(' ')).toContain('must include registry source refs: ga4-decision-surface');
  });

  it('keeps missing outcomes partial and metrics numeric zeros', () => {
    const verdict = validate({}, null);
    expect(verdict.quality).toBe('partial');
    expect(verdict.snapshot.outcomes).toMatchObject({
      missing: true,
      independent: false,
      eligibleDecisionSessions: 0,
      nextUsefulActions: 0,
    });
    expect(typeof verdict.snapshot.outcomes.eligibleDecisionSessions).toBe('number');
    expect(typeof verdict.snapshot.outcomes.nextUsefulActions).toBe('number');
  });

  it('requires an explicit independent evidence assertion', () => {
    const verdict = validate({}, outcomes({ independent: false }));
    expect(verdict.ok).toBe(false);
    expect(verdict.issues.join(' ')).toContain('independent must be explicitly true');
  });

  it('rejects an unreconciled crossing and an impossible useful-action count', () => {
    const verdict = validate({ border: border({ perCrossing: { chiasso: { waitTimeMinutes: 3, approachMinutes: 2, totalCrossingMinutes: 99, status: 'green', source: 'here', lastUpdate: NOW.toISOString() } } }) }, outcomes({ nextUsefulActions: 121 }));
    expect(verdict.ok).toBe(false);
    expect(verdict.issues.join(' ')).toContain('total minutes do not reconcile');
    expect(verdict.issues.join(' ')).toContain('exceeds eligibleDecisionSessions');
  });

  it('marks stale data and protects the observation window from future timestamps', async () => {
    const verdict = validate({ fuel: fuel({ generatedAt: relativeIso(-120) }) });
    expect(verdict.quality).toBe('stale');
    expect(verdict.snapshot.sources.fuel.stale).toBe(true);
    const source = tempSource(outcomes({ generatedAt: relativeIso(6) }));
    const result = await runL5({ now: NOW, fuelPath: source.files.fuel, borderPath: source.files.border, pharmacyPath: source.files.pharmacies, dutyPath: source.files.duties, outcomePath: source.files.outcomes, logger: { log() {} } });
    expect(result.decision.startedAt).toBe(NOW.toISOString());
  });

  it('does not export measured next-action metrics when a surface is stale', async () => {
    const source = tempSource(outcomes());
    const staleFuel = JSON.parse(fs.readFileSync(source.files.fuel, 'utf8'));
    staleFuel.generatedAt = relativeIso(-120);
    fs.writeFileSync(source.files.fuel, `${JSON.stringify(staleFuel)}\n`);

    const result = await runL5({
      now: NOW,
      fuelPath: source.files.fuel,
      borderPath: source.files.border,
      pharmacyPath: source.files.pharmacies,
      dutyPath: source.files.duties,
      outcomePath: source.files.outcomes,
      logger: { log() {} },
    });

    expect(result.verdict.quality).toBe('stale');
    expect(result.outcome).toMatchObject({
      status: 'stale',
      independent: false,
      numerator: null,
      denominator: null,
      eligibleDecisionSessions: 120,
      nextUsefulActions: 45,
    });
    expect(result.observation).toMatchObject({ quality: 'stale', numerator: null, denominator: null });
  });

  it('does not manufacture a zero rate from an empty decision cohort', async () => {
    const source = tempSource(outcomes({ eligibleDecisionSessions: 0, nextUsefulActions: 0 }));
    const result = await runL5({ now: NOW, fuelPath: source.files.fuel, borderPath: source.files.border, pharmacyPath: source.files.pharmacies, dutyPath: source.files.duties, outcomePath: source.files.outcomes, logger: { log() {} } });
    expect(result.verdict.quality).toBe('zero');
    expect(result.outcome).toMatchObject({
      status: 'partial',
      independent: false,
      numerator: null,
      denominator: null,
      eligibleDecisionSessions: 0,
      nextUsefulActions: 0,
      metrics: { eligibleDecisionSessions: 0, nextUsefulActions: 0 },
    });
    expect(result.observation.numerator).toBeNull();
    expect(result.observation.denominator).toBeNull();
  });

  it('writes stale-label actions without changing published surfaces', async () => {
    const source = tempSource(null);
    const reportDir = path.join(source.dir, 'report');
    const issues: unknown[] = [];
    const result = await runL5({ now: NOW, fuelPath: source.files.fuel, borderPath: source.files.border, pharmacyPath: source.files.pharmacies, dutyPath: source.files.duties, outcomePath: source.files.outcomes, reportDir, apply: true, issue: true, createIssueImpl: async (payload) => { issues.push(payload); return { persisted: true }; }, logger: { log() {} } });
    expect(result.actionsWritten).toBe(true);
    const actions = JSON.parse(fs.readFileSync(path.join(reportDir, 'l5-safe-actions.json'), 'utf8'));
    expect(actions).toMatchObject({ noDarkPatterns: true });
    expect(actions.actions[0]).toMatchObject({ autonomy: 'A3', publishedDataUntouched: true });
    expect(JSON.parse(fs.readFileSync(path.join(reportDir, 'l5-result.json'), 'utf8'))).toMatchObject({ ok: false, issued: true, actionsWritten: true });
    expect(issues).toHaveLength(1);
  });

  it('accepts a crossing nobody measured without a source', () => {
    const unmeasured = {
      waitQuality: 'unavailable', waitTimeMinutes: null, approachMinutes: null,
      totalCrossingMinutes: null, status: null, lastUpdate: NOW.toISOString(),
    };
    const verdict = validate({ border: border({ perCrossing: { sempione: unmeasured } }) });
    expect(verdict.issues.filter((issue: string) => issue.startsWith('border'))).toEqual([]);
  });

  it('exports an explicit partial outcome when telemetry is unavailable', async () => {
    const source = tempSource(null);
    const reportDir = path.join(source.dir, 'report');
    const result = await runL5({
      now: NOW,
      fuelPath: source.files.fuel,
      borderPath: source.files.border,
      pharmacyPath: source.files.pharmacies,
      dutyPath: source.files.duties,
      outcomePath: source.files.outcomes,
      reportDir,
      logger: { log() {} },
    });
    expect(result.outcome).toMatchObject({
      loopId: 'L5',
      status: 'partial',
      independent: false,
      eligibleDecisionSessions: 0,
      nextUsefulActions: 0,
      metrics: { eligibleDecisionSessions: 0, nextUsefulActions: 0 },
      safeToAct: false,
      publishedDataUntouched: true,
    });
    expect(JSON.parse(fs.readFileSync(path.join(reportDir, 'l5-outcome.json'), 'utf8')))
      .toMatchObject({ loopId: 'L5', status: 'partial', independent: false });
    expect(JSON.parse(fs.readFileSync(path.join(reportDir, 'l5-result.json'), 'utf8')).outcome)
      .toMatchObject({ loopId: 'L5', status: 'partial' });
  });

  it('does not claim issue persistence when the issue writer declines it', async () => {
    const source = tempSource();
    const reportDir = path.join(source.dir, 'report');
    await expect(runL5({ now: NOW, fuelPath: source.files.fuel, borderPath: source.files.border, pharmacyPath: source.files.pharmacies, dutyPath: source.files.duties, outcomePath: source.files.outcomes, reportDir, issue: true, createIssueImpl: async () => ({ persisted: false }), logger: { log() {} } })).rejects.toThrow('L5 issue persistence failed');
    expect(fs.existsSync(path.join(reportDir, 'l5-result.json'))).toBe(false);
  });

  it('keeps missing source unmeasurable', async () => {
    const source = tempSource();
    const result = await runL5({ now: NOW, fuelPath: path.join(source.dir, 'missing.json'), borderPath: source.files.border, pharmacyPath: source.files.pharmacies, dutyPath: source.files.duties, logger: { log() {} } });
    expect(result.verdict.quality).toBe('unmeasurable');
    expect(result.observation.denominator).toBeNull();
  });

  it('emits numeric outcomes on the shipped dry-run path and does not treat stale-over-TTL as an improvement', async () => {
    const source = tempSource(null);
    const stalePharmacies = JSON.parse(fs.readFileSync(source.files.pharmacies, 'utf8'));
    stalePharmacies._fetchedAt = new Date(Date.now() - 300 * 3_600_000).toISOString();
    fs.writeFileSync(source.files.pharmacies, `${JSON.stringify(stalePharmacies)}\n`);

    const lines: string[] = [];
    const result = await main({
      argv: [
        '--json',
        '--dry-run',
        '--fuel', source.files.fuel,
        '--border', source.files.border,
        '--pharmacies', source.files.pharmacies,
        '--duties', source.files.duties,
        '--outcomes', source.files.outcomes,
      ],
      logger: { log(message: string) { lines.push(String(message)); } },
    });

    const payload = JSON.parse(lines.join('\n'));
    expect(typeof payload.outcomes.eligibleDecisionSessions).toBe('number');
    expect(typeof payload.outcomes.nextUsefulActions).toBe('number');
    expect(Number.isInteger(payload.outcomes.eligibleDecisionSessions)).toBe(true);
    expect(Number.isInteger(payload.outcomes.nextUsefulActions)).toBe(true);
    expect(typeof payload.outcome.eligibleDecisionSessions).toBe('number');
    expect(typeof payload.outcome.nextUsefulActions).toBe('number');
    expect(typeof payload.verdict.snapshot.outcomes.eligibleDecisionSessions).toBe('number');
    expect(typeof payload.verdict.snapshot.outcomes.nextUsefulActions).toBe('number');
    expect(typeof payload.verdict.snapshot.sources.pharmacies.ageHours).toBe('number');
    expect(payload.verdict.snapshot.sources.pharmacies.stale).toBe(true);
    expect(payload.verdict.quality).toBe('stale');
    expect(payload.verdict.ok).toBe(false);
    expect(payload.decision.decision).not.toBe('observing');
    expect(payload.outcome.independent).toBe(false);
    expect(payload.outcome.safeToAct).toBe(false);
    expect(payload.issued).toBe(false);
    expect(result.verdict.issues.join(' ')).toMatch(/pharmacies\._fetchedAt is \d+\.\d+h old \(max 96h\)/);
  });

  it('does not persist a result when issue creation fails', async () => {
    const source = tempSource();
    const reportDir = path.join(source.dir, 'report');
    await expect(runL5({ now: NOW, fuelPath: source.files.fuel, borderPath: source.files.border, pharmacyPath: source.files.pharmacies, dutyPath: source.files.duties, outcomePath: source.files.outcomes, reportDir, issue: true, createIssueImpl: async () => { throw new Error('issue service unavailable'); }, logger: { log() {} } })).rejects.toThrow('issue service unavailable');
    expect(fs.existsSync(path.join(reportDir, 'l5-result.json'))).toBe(false);
  });
});
