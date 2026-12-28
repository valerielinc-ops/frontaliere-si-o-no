import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  BORDER_SLA_TOLERANCE,
  DEFAULT_ANAGRAFICA_MAX_AGE_HOURS,
  buildReport,
  countSwissCantons,
  detectAnagraficaConflicts,
  detectBorderIdentityCollisions,
  detectMissingSecondaryProvenance,
  detectDutyConflicts,
  evaluateCoverage,
  evaluateBorderHealth,
  evaluateFreshness,
  findBorderOutOfScopeRecords,
  findBorderSourceMismatches,
  normalizeIdentityField,
  observeItalyDutyHorizon,
  observeSwissCantonDutyCoverage,
  ITALY_REQUIRED_DUTY_HORIZON_DAYS,
  formatReport,
  loadDatasets,
  parseIsoDurationMs,
} from '../scripts/check-pharmacy-data-health.mjs';
import ticino from '../data/pharmacies-ticino-complete.json';
import italy from '../data/pharmacies-italy-border.json';
import borderSources from '../data/pharmacy-border-sources.json';
import borderDuties from '../data/pharmacy-duties-ticino.json';
import italyDuties from '../data/pharmacy-duties-italy.json';
import italyDutySources from '../data/pharmacy-duties-italy-sources.json';
import liveSourceRegistry from '../data/pharmacy-sources-registry.json';
import { SKIP_LIVE_DATA } from './helpers/live-data';

const PHARMACY_WORKFLOW = join(__dirname, '..', '.github', 'workflows', 'pharmacy-data-health-monitor.yml');
const BORDER_SYNC_WORKFLOW = join(__dirname, '..', '.github', 'workflows', 'sync-pharmacies-border.yml');

/**
 * Osservatore della dashboard dati farmacie (#6753). Il punto misurato: le
 * quattro dimensioni che `docs/pharmacy-data-policy.md` dichiara (copertura,
 * freschezza, errori di fetch, conflitti) devono produrre un verdetto, e
 * l'assenza della pipeline turni (#6750) NON deve contare come guasto —
 * altrimenti il monitor nasce rosso e viene ignorato.
 */

const NOW = Date.parse('2026-09-04T12:00:00.000Z');
const iso = (daysAgo: number) => new Date(NOW - daysAgo * 86400e3).toISOString();

const registry = {
  sources: {
    ticino: { canton: 'Ticino', status: 'active', sourceType: 'official', fetchFrequency: 'P1D' },
  },
};

const anagrafica = (overrides: Record<string, unknown> = {}) => ({
  _fetchedAt: iso(4),
  _sourceRegions: ['a', 'b', 'c', 'd'],
  _errors: [],
  pharmacies: [
    { id: 'ti-a', slug: 'a', name: 'Alfa', address: 'Via 1', postalCode: '6900', city: 'Lugano', sourceUrl: 'r1' },
    { id: 'ti-b', slug: 'b', name: 'Beta', address: 'Via 2', postalCode: '6850', city: 'Mendrisio', sourceUrl: 'r2' },
  ],
  ...overrides,
});

describe('parseIsoDurationMs', () => {
  it('parses the fetchFrequency forms the registry uses', () => {
    expect(parseIsoDurationMs('P1D')).toBe(86400e3);
    expect(parseIsoDurationMs('P7D')).toBe(7 * 86400e3);
    expect(parseIsoDurationMs('PT6H')).toBe(6 * 3600e3);
  });

  it('returns null on garbage or zero-length durations', () => {
    expect(parseIsoDurationMs('daily')).toBeNull();
    expect(parseIsoDurationMs('P0D')).toBeNull();
    expect(parseIsoDurationMs(undefined)).toBeNull();
  });
});

describe('countSwissCantons', () => {
  it('re-expands the half-canton groups the URL slug file collapses', () => {
    expect(
      countSwissCantons({
        cantons: { TICINO: {}, APPENZELLO: {}, BASILEA: {} },
        cantonGroups: { APPENZELLO: { members: ['AI', 'AR'] }, BASILEA: { members: ['BL', 'BS'] } },
      }),
    ).toBe(5);
  });
});

describe('evaluateCoverage', () => {
  it('counts pharmacies, cities and regions per registered canton', () => {
    const cov = evaluateCoverage(registry, { ticino: anagrafica() }, {}, 26);
    expect(cov.cantonsInRegistry).toBe(1);
    expect(cov.cantonsWithAnagrafica).toBe(1);
    expect(cov.cantonsWithDuties).toBe(0);
    expect(cov.byStatus).toEqual({ active: 1 });
    expect(cov.entries[0]).toMatchObject({ key: 'ticino', pharmacyCount: 2, cityCount: 2, regionsConfigured: 4 });
  });
});

describe('loadDatasets', () => {
  it('loads a shared Swiss canton duty snapshot through its registry path and key', () => {
    const loaded = loadDatasets(liveSourceRegistry);
    expect(loaded.duties.jura?.duties.length).toBeGreaterThan(0);
  });
});

describe('evaluateFreshness', () => {
  it('holds the anagrafica to the monthly SLA, not to the daily duty cadence', () => {
    const fresh = evaluateFreshness(registry, { ticino: anagrafica() }, {}, NOW);
    expect(fresh.entries[0]).toMatchObject({ kind: 'anagrafica', stale: false });
    const stale = evaluateFreshness(registry, { ticino: anagrafica({ _fetchedAt: iso(40) }) }, {}, NOW);
    expect(stale.entries[0].stale).toBe(true);
    expect(stale.entries[0].maxAgeHours).toBe(DEFAULT_ANAGRAFICA_MAX_AGE_HOURS);
  });

  it.each([
    { ageHours: 24, healthy: true },
    { ageHours: 36, healthy: true },
    { ageHours: 37, healthy: false },
  ])('verdict is healthy=$healthy for a daily duty feed aged $ageHours hours', ({ ageHours, healthy }) => {
    const fetchedAt = new Date(NOW - ageHours * 3600e3).toISOString();
    const report = buildReport({
      registry,
      duties: { ticino: { _fetchedAt: fetchedAt, duties: [] } },
      nowMs: NOW,
    });
    expect(report.healthy).toBe(healthy);
    expect(report.freshness.entries[0]).toMatchObject({ kind: 'turni', maxAgeHours: 36, stale: !healthy });
    if (!healthy) {
      expect(report.problems).toContain('dataset turni ticino stale: età 37.0h oltre lo SLA di 36h');
    }
  });

  it('keeps a shorter registry SLA and caps a feed with no declared frequency', () => {
    const fetchedAt = new Date(NOW - 37 * 3600e3).toISOString();
    const docs = { fast: { _fetchedAt: fetchedAt }, unknown: { _fetchedAt: fetchedAt } };
    const { entries } = evaluateFreshness({ sources: { fast: { fetchFrequency: 'PT6H' } } }, {}, docs, NOW);
    expect(entries).toMatchObject([
      { key: 'fast', maxAgeHours: 12, stale: true },
      { key: 'unknown', maxAgeHours: 36, stale: true },
    ]);
  });

  it('flags a missing or unparsable _fetchedAt as stale', () => {
    const res = evaluateFreshness(registry, { ticino: anagrafica({ _fetchedAt: undefined }) }, {}, NOW);
    expect(res.entries[0]).toMatchObject({ stale: true, ageHours: null });
  });
});

describe('observeSwissCantonDutyCoverage', () => {
  const sourceRegistry = { sources: { jura: { canton: 'Giura', status: 'active' } } };
  const release = (overrides: Record<string, unknown> = {}) => ({
    _fetchedAt: '2026-09-29T12:00:00.000Z',
    _scope: { country: 'CH', canton: 'JU', coverageType: 'canton' },
    _coverage: { coverage: 'covered' },
    _releaseReady: true,
    _state: 'fresh',
    _release: { state: 'fresh' },
    _errors: [],
    _unresolvedIdentities: [],
    duties: [{
      status: 'verified',
      startsAt: '2026-09-26T06:00:00.000Z',
      endsAt: '2026-10-03T06:00:00.000Z',
    }],
    ...overrides,
  });

  it('anchors coverage to the release fetch week, not a later fixed week', () => {
    const observed = observeSwissCantonDutyCoverage(sourceRegistry, { jura: release() });

    expect(observed.entries[0]).toMatchObject({
      key: 'jura',
      weekStart: '2026-09-28',
      verifiedDutyCount: 1,
      covered: true,
      signalled: false,
    });
    expect(observed.unreportedGaps).toEqual([]);
  });

  it('counts an expired interval as source coverage after a fetch later that day', () => {
    const observed = observeSwissCantonDutyCoverage(sourceRegistry, {
      jura: release({
        _fetchedAt: '2026-11-15T13:52:32.000Z',
        duties: [{
          status: 'expired',
          startsAt: '2026-11-15T08:00:00.000Z',
          endsAt: '2026-11-15T11:00:00.000Z',
        }],
      }),
    });

    expect(observed.entries[0]).toMatchObject({
      weekStart: '2026-11-09',
      verifiedDutyCount: 0,
      fetchWeekDutyCount: 1,
      covered: true,
    });
    expect(observed.unreportedGaps).toEqual([]);
  });

  it('fails the health report for a fresh release with no fetch-week coverage', () => {
    const duties = {
      jura: release({
        duties: [{
          status: 'expired',
          startsAt: '2026-09-19T06:00:00.000Z',
          endsAt: '2026-09-26T06:00:00.000Z',
        }],
      }),
    };
    const observed = observeSwissCantonDutyCoverage(sourceRegistry, duties);
    const report = buildReport({
      registry: sourceRegistry,
      duties,
      knownCantonCount: 1,
      nowMs: Date.parse('2026-09-29T12:00:00.000Z'),
    });

    expect(observed.unreportedGaps).toMatchObject([{
      key: 'jura',
      weekStart: '2026-09-28',
      verifiedDutyCount: 0,
      covered: false,
      signalled: false,
    }]);
    expect(report.healthy).toBe(false);
    expect(report.problems).toContain('release turni jura fuori copertura nella settimana del fetch 2026-09-28 senza segnale di errore');
  });

  it('does not duplicate a gap already marked by the release state', () => {
    const observed = observeSwissCantonDutyCoverage(sourceRegistry, {
      jura: release({ _state: 'stale', _releaseReady: false, _errors: ['fetch failed'], duties: [] }),
    });

    expect(observed.entries[0]).toMatchObject({ covered: false, signalled: true });
    expect(observed.unreportedGaps).toEqual([]);
  });
});

describe('observeItalyDutyHorizon', () => {
  const sources = {
    scope: { country: 'IT', provinces: ['CO', 'VA', 'VB'] },
    sources: [
      { province: 'CO' },
      { province: 'VA' },
      { province: 'VB', publication: 'best-effort' },
    ],
  };
  const release = (duties: Array<Record<string, unknown>>) => ({
    _fetchedAt: '2026-10-14T09:44:15.672Z',
    _release: { state: 'fresh' },
    duties,
  });

  it('allows empty weeks between verified duties when the final horizon is long', () => {
    const observed = observeItalyDutyHorizon({
      duties: release([
        { province: 'CO', status: 'verified', endsAt: '2026-10-20T06:30:00.000Z' },
        { province: 'CO', status: 'verified', endsAt: '2027-01-10T06:30:00.000Z' },
        { province: 'VA', status: 'verified', endsAt: '2027-01-12T06:30:00.000Z' },
      ]),
      sources,
    });

    expect(observed.problems).toEqual([]);
    expect(observed.entries).toMatchObject([
      { province: 'CO', verifiedDutyCount: 2, horizonDays: ITALY_REQUIRED_DUTY_HORIZON_DAYS, healthy: true },
      { province: 'VA', verifiedDutyCount: 1, horizonDays: ITALY_REQUIRED_DUTY_HORIZON_DAYS, healthy: true },
    ]);
  });

  it('flags a fresh required province whose final verified duty is too close to the fetch', () => {
    const observed = observeItalyDutyHorizon({
      duties: release([
        { province: 'CO', status: 'verified', endsAt: '2026-11-01T06:30:00.000Z' },
        { province: 'VA', status: 'verified', endsAt: '2027-01-12T06:30:00.000Z' },
      ]),
      sources,
    });

    expect(observed.problems).toHaveLength(1);
    expect(observed.problems[0]).toContain('CO: ultimo turno verificato');
    expect(observed.problems[0]).toContain(`soglia di ${ITALY_REQUIRED_DUTY_HORIZON_DAYS} giorni`);
  });

  it('flags a fresh required province with no verified duty', () => {
    const observed = observeItalyDutyHorizon({
      duties: release([{ province: 'VA', status: 'verified', endsAt: '2027-01-12T06:30:00.000Z' }]),
      sources,
    });

    expect(observed.problems).toContain('CO: release fresh senza turni verificati');
    expect(observed.entries.find((entry) => entry.province === 'CO')).toMatchObject({
      verifiedDutyCount: 0,
      latestVerifiedAt: null,
      healthy: false,
    });
  });

  it('treats a scoped province missing from the source registry as required', () => {
    const observed = observeItalyDutyHorizon({
      duties: release([]),
      sources: { scope: { country: 'IT', provinces: ['CO'] }, sources: [] },
    });

    expect(observed.problems).toContain('CO: release fresh senza turni verificati');
    expect(observed.entries).toMatchObject([{ province: 'CO', healthy: false }]);
  });

  it('treats duplicate source declarations as required, even when the last is best-effort', () => {
    const observed = observeItalyDutyHorizon({
      duties: release([]),
      sources: {
        scope: { country: 'IT', provinces: ['CO'] },
        sources: [
          { province: 'CO', publication: 'required' },
          { province: 'CO', publication: 'best-effort' },
        ],
      },
    });

    expect(observed.problems).toContain('CO: release fresh senza turni verificati');
    expect(observed.problems).toContain('CO: registro fonti Italia duplicato; la provincia resta required');
    expect(observed.entries).toMatchObject([{ province: 'CO', healthy: false }]);
  });

  it('does not narrow the canonical scope around a non-string province value', () => {
    const observed = observeItalyDutyHorizon({
      duties: release([]),
      sources: { scope: { country: 'IT', provinces: ['CO', null] }, sources: [] },
    });

    expect(observed.entries.map((entry) => entry.province)).toEqual(['CO', 'VA', 'VB']);
  });

  it('falls back to the canonical Italy scope when the source registry has no usable scope', () => {
    const observed = observeItalyDutyHorizon({ duties: release([]), sources: { sources: [] } });

    expect(observed.entries.map((entry) => entry.province)).toEqual(['CO', 'VA', 'VB']);
    expect(observed.problems).toEqual([
      'CO: release fresh senza turni verificati',
      'VA: release fresh senza turni verificati',
      'VB: release fresh senza turni verificati',
    ]);
  });

  it('makes the monitor unhealthy for every required province in a stale release', () => {
    const report = buildReport({
      registry: { sources: {} },
      border: {
        sources: { sources: [] },
        ticino: { _fetchedAt: '2026-10-14T00:00:00Z', pharmacies: [] },
        italy: { _fetchedAt: '2026-10-14T00:00:00Z', pharmacies: [] },
        duties: { duties: [] },
        italyDuties: {
          _release: { state: 'stale' },
          _fetchedAt: '2026-10-14T00:00:00Z',
          duties: [{ province: 'CO', status: 'verified', endsAt: '2027-01-01T00:00:00Z' }],
        },
        italySources: {
          scope: { country: 'IT', provinces: ['CO', 'VA'] },
          sources: [
            { province: 'CO', publication: 'required' },
            { province: 'VA', publication: 'required' },
          ],
        },
      },
    });

    expect(report.healthy).toBe(false);
    expect(report.problems.filter((problem) => problem.startsWith('orizzonte turni Italia:'))).toEqual([
      'orizzonte turni Italia: CO: release stale non fresca',
      'orizzonte turni Italia: VA: release stale non fresca',
    ]);
  });
});

// Derived from the same nightly snapshot the monitor reads (see the comment
// on the first live-data case): pinned literals went red at 749 -> 751.
const italyCount = (code: string) => (italy.pharmacies as Array<{ province?: string }>).filter((p) => p.province === code).length;
const BORDER_TOTAL = ticino.pharmacies.length + italy.pharmacies.length;

describe('evaluateBorderHealth', () => {
  // conta i record reali di data/pharmacies-*.json, risincronizzati ogni notte: rosso possibile senza cambi di codice
  it.skipIf(SKIP_LIVE_DATA)('reports all four policy jurisdictions and their real record counts', () => {
    const health = evaluateBorderHealth({
      sources: borderSources,
      ticino,
      italy,
      duties: borderDuties,
      italyDuties,
      italySources: italyDutySources,
      nowMs: Date.parse(ticino._fetchedAt) + 3600e3,
    });
    expect(health.jurisdictions).toMatchObject([
      { key: 'CH-TI', sourceStatus: 'active', recordCount: ticino.pharmacies.length },
      { key: 'IT-CO', sourceStatus: 'active', recordCount: italyCount('CO') },
      { key: 'IT-VA', sourceStatus: 'active', recordCount: italyCount('VA') },
      { key: 'IT-VB', sourceStatus: 'active', recordCount: italyCount('VB') },
    ]);
    expect(health.totalRecords).toBe(BORDER_TOTAL);
    expect(health.fetchErrors).toEqual([]);
    expect(health.outOfScopeRecords).toEqual([]);
    expect(health.sourceMismatches).toEqual([]);
    expect(health.identityCollisions).toEqual([]);
    expect(health.missingSecondaryProvenance).toEqual([]);
    expect(health.validationErrors).toEqual([]);
    expect(health.italyDutyHorizon.problems).toEqual([]);
    expect(health.italyDutyHorizon.entries).toMatchObject([
      { province: 'CO', healthy: true },
      { province: 'VA', healthy: true },
    ]);
    expect(health.jurisdictions[1].maxAgeHours).toBe(24 * BORDER_SLA_TOLERANCE);
  });

  it('fails closed on stale snapshots, out-of-scope records and secondary values without provenance', () => {
    const stale = {
      _fetchedAt: iso(3),
      _errors: ['timeout'],
      pharmacies: [
        { id: 'it-a', slug: 'a', name: 'Alfa', address: 'Via 1', postalCode: '1', city: 'Como', country: 'IT', province: 'CO', sourceType: 'official', sourceUrl: 'https://source.test' },
        { id: 'it-b', slug: 'b', name: 'Beta', address: 'Via 2', postalCode: '2', city: 'Novara', country: 'IT', province: 'NO', sourceType: 'official', sourceUrl: 'https://source.test' },
        { id: 'it-c', slug: 'c', name: 'Gamma', address: 'Via 3', postalCode: '3', city: 'Como', country: 'IT', province: 'CO', phone: '+39 1', sourceType: 'directory', sourceUrl: 'https://source.test' },
      ],
    };
    const health = evaluateBorderHealth({
      sources: { sources: {
        'ticino-complete': { status: 'active', fetchFrequency: 'P30D', officialSourceUrl: 'https://source.test' },
        'italy-border': { status: 'active', fetchFrequency: 'P1D', officialSourceUrl: 'https://source.test' },
        'osm-enrichment': { status: 'active', fetchFrequency: 'P30D', officialSourceUrl: 'https://source.test', license: 'ODbL 1.0' },
      } },
      ticino: { _fetchedAt: iso(1), pharmacies: [] },
      italy: stale,
      duties: { duties: [] },
      nowMs: NOW,
    });
    expect(health.jurisdictions.find((entry) => entry.key === 'IT-CO')).toMatchObject({ stale: true, fetchErrorCount: 1 });
    expect(health.outOfScopeRecords).toHaveLength(1);
    expect(health.missingSecondaryProvenance).toEqual([{ jurisdiction: 'IT', pharmacyId: 'it-c', field: 'phone' }]);
    expect(health.fetchErrors).toMatchObject([{ key: 'italy-border', count: 1 }]);
  });

  it('rejects a snapshot timestamp in the future', () => {
    const health = evaluateBorderHealth({
      sources: borderSources,
      ticino: { ...ticino, _fetchedAt: new Date(NOW + 3600e3).toISOString() },
      italy: { ...italy, _fetchedAt: iso(1) },
      duties: borderDuties,
      nowMs: NOW,
    });
    expect(health.jurisdictions.find((entry) => entry.key === 'CH-TI')).toMatchObject({
      stale: true,
      reason: expect.stringContaining('futuro'),
    });
  });
});

describe('border sync cadence', () => {
  it('keeps the daily Italian source aligned with a daily catalogue workflow', () => {
    const workflow = readFileSync(BORDER_SYNC_WORKFLOW, 'utf8');
    expect(borderSources.sources['italy-border'].fetchFrequency).toBe('P1D');
    expect(workflow).toContain("cron: '23 4 * * *'");
    expect(readFileSync(PHARMACY_WORKFLOW, 'utf8')).toContain("cron: '10 6 * * *'");
  });
});

describe('border identity and provenance helpers', () => {
  it('detects cross-jurisdiction collisions without flagging distinct records', () => {
    const records = [
      { jurisdiction: 'CH-TI', pharmacy: { id: 'same', slug: 'same', name: 'Alfa', postalCode: '6900', address: 'Via 1', country: 'CH', canton: 'Ticino' } },
      { jurisdiction: 'IT-CO', pharmacy: { id: 'same', slug: 'other', name: 'Alfa', postalCode: '6900', address: 'Via 1', country: 'IT', province: 'CO' } },
      { jurisdiction: 'IT-VA', pharmacy: { id: 'different', slug: 'different', name: 'Beta', postalCode: '1', address: 'Via 2', country: 'IT', province: 'VA' } },
    ];
    expect(detectBorderIdentityCollisions(records).map((collision) => collision.field)).toEqual(['id', 'identity']);
    expect(findBorderOutOfScopeRecords(records)).toEqual([]);
    expect(findBorderSourceMismatches([
      { jurisdiction: 'CH-TI', sourceKey: 'ticino-complete', pharmacy: { id: 'it-in-ch', name: 'Italia in Ticino', country: 'IT', province: 'CO' } },
      { jurisdiction: 'IT', sourceKey: 'italy-border', pharmacy: { id: 'ch-in-it', name: 'Svizzera in Italia', country: 'CH', canton: 'Ticino' } },
    ])).toHaveLength(2);
  });

  it('only permits explicitly whitelisted official record fields without fieldSources', () => {
    expect(detectMissingSecondaryProvenance([{
      jurisdiction: 'CH-TI',
      sourceKey: 'ticino-complete',
      pharmacy: {
        id: 'official-phone',
        phone: '+41 91 000 00 00',
        sourceType: 'official',
        sourceUrl: 'https://www.ofct.ch/luganese/',
        dataAvailability: { phone: 'verified' },
      },
    }])).toEqual([]);
    expect(detectMissingSecondaryProvenance([{
      jurisdiction: 'IT',
      sourceKey: 'italy-border',
      pharmacy: {
        id: 'unlisted-phone',
        phone: '+39 000 000 000',
        sourceType: 'official',
        sourceUrl: 'https://www.dati.salute.gov.it/it/dataset/farmacie/',
        dataAvailability: { phone: 'verified' },
      },
    }])).toEqual([{ jurisdiction: 'IT', pharmacyId: 'unlisted-phone', field: 'phone' }]);
  });
});

describe('conflict detection', () => {
  it('catches duplicate ids, slugs and the same pharmacy emitted by two regions', () => {
    const doc = anagrafica({
      pharmacies: [
        { id: 'ti-a', slug: 'a', name: 'Alfa', address: 'Via 1', postalCode: '6900', sourceUrl: 'r1' },
        { id: 'ti-a', slug: 'a', name: 'Alfa', address: 'Via 1', postalCode: '6900', sourceUrl: 'r2' },
      ],
    });
    const types = detectAnagraficaConflicts('ticino', doc).map((c) => c.type);
    expect(types).toContain('duplicate-id');
    expect(types).toContain('duplicate-slug');
    expect(types).toContain('duplicate-identity');
  });

  it('flags a verified row that was already expired when the snapshot was fetched', () => {
    const conflicts = detectDutyConflicts(
      'ticino',
      { duties: [{ id: 'd1', status: 'verified', endsAt: iso(1), fetchedAt: iso(0), coverageName: 'Lugano' }] },
      NOW,
    );
    expect(conflicts.map((c) => c.type)).toEqual(['duty-expired-but-verified']);
  });

  it('does not call a verified snapshot row a conflict after it naturally expires', () => {
    const conflicts = detectDutyConflicts(
      'jura',
      {
        duties: [{
          id: 'd-fetched-before-expiry',
          status: 'verified',
          endsAt: '2026-09-30T06:00:00.000Z',
          fetchedAt: '2026-09-29T23:28:35.341Z',
          coverageName: 'Moutier',
        }],
      },
      Date.parse('2026-09-30T12:00:00.000Z'),
    );
    expect(conflicts).toEqual([]);
  });

  it('flags conflicting duties', () => {
    const conflicts = detectDutyConflicts('ticino', { duties: [{ id: 'd2', status: 'conflicting' }] }, NOW);
    expect(conflicts.map((c) => c.type)).toEqual(['duty-conflicting']);
  });
});

describe('buildReport', () => {
  it('is healthy on the current shape of the data — a missing duty pipeline is expected, not a fault', () => {
    const report = buildReport({ registry, datasets: { ticino: anagrafica() }, knownCantonCount: 26, nowMs: NOW });
    expect(report.problems).toEqual([]);
    expect(report.healthy).toBe(true);
    expect(report.dutiesPipeline.available).toBe(false);
  });

  it('reports an "active" source that publishes no dataset at all', () => {
    const report = buildReport({ registry, datasets: {}, duties: {}, knownCantonCount: 26, nowMs: NOW });
    expect(report.healthy).toBe(false);
    expect(report.problems.join('\n')).toContain('è "active" ma non esiste alcun dataset');
  });

  it('surfaces blocked sources, fetch errors and staleness together', () => {
    const report = buildReport({
      registry: { sources: { ...registry.sources, vaud: { canton: 'Vaud', status: 'blocked' } } },
      datasets: { ticino: anagrafica({ _fetchedAt: iso(40), _errors: ['timeout su /luganese/'] }) },
      knownCantonCount: 26,
      nowMs: NOW,
    });
    const joined = report.problems.join('\n');
    expect(joined).toContain('vaud');
    expect(joined).toContain('stale');
    expect(joined).toContain('errore/i di fetch');
    expect(report.fetchErrors[0]).toMatchObject({ key: 'ticino', count: 1 });
  });

  describe('audit verdicts (#8705)', () => {
    const audited = (status: string, verdict: string, auditedDaysAgo: number) => ({
      canton: 'Vaud',
      status,
      sourceType: 'association',
      fetchFrequency: 'P1D',
      audit: {
        verdict,
        auditedAt: iso(auditedDaysAgo),
        reason: 'Lettura della pagina della fonte.',
        evidenceUrl: 'https://garde.svph.ch/',
      },
    });
    const withVaud = (vaud: Record<string, unknown>) => ({
      sources: { ...registry.sources, vaud, bern: { canton: 'Berna', status: 'unverified' } },
    });
    const build = (vaud: Record<string, unknown>) =>
      buildReport({ registry: withVaud(vaud), datasets: { ticino: anagrafica(), vaud: anagrafica() }, knownCantonCount: 26, nowMs: NOW });

    it('lists non-active entries without an audit as unaudited and counts the verdicts', () => {
      const coverage = evaluateCoverage(withVaud(audited('unverified', 'partial-or-proximity', 5)), {}, {}, 26);
      expect(coverage.unaudited).toEqual(['bern']);
      expect(coverage.auditVerdicts).toEqual({ 'complete-feed': 0, 'partial-or-proximity': 1, 'no-machine-readable': 0 });
      expect(coverage.entries.find((e) => e.key === 'vaud')).toMatchObject({ audit: 'partial-or-proximity' });
      expect(coverage.entries.find((e) => e.key === 'bern')).toMatchObject({ audit: null });
    });

    it('keeps an unaudited source out of the problems', () => {
      expect(build(audited('unverified', 'no-machine-readable', 5)).problems).toEqual([]);
    });

    it('asks for onboarding when a complete feed has no connector, not when it is active', () => {
      const pending = build(audited('unverified', 'complete-feed', 5));
      expect(pending.problems.join('\n')).toContain('fonte vaud ha un feed completo verificato il');
      expect(pending.problems.join('\n')).toContain('onboarding da aprire');
      expect(build(audited('active', 'complete-feed', 5)).problems).toEqual([]);
    });

    it('flags an audit older than 90 days, not one inside the window', () => {
      expect(build(audited('unverified', 'partial-or-proximity', 91)).problems.join('\n')).toContain('audit vaud scaduto');
      expect(build(audited('unverified', 'partial-or-proximity', 89)).problems).toEqual([]);
    });

    it('prints the unaudited count and the verdict counts on the dashboard', () => {
      const lines = formatReport(build(audited('unverified', 'partial-or-proximity', 5))).join('\n');
      expect(lines).toContain('Cantoni non attivi senza verdetto di audit: 1');
      expect(lines).toContain('Verdetti di audit: complete-feed=0 partial-or-proximity=1 no-machine-readable=0');
    });

    it('flags an audit dated more than a day in the future', () => {
      expect(build(audited('unverified', 'partial-or-proximity', -30)).problems.join('\n')).toContain('audit vaud nel futuro');
      expect(build(audited('unverified', 'partial-or-proximity', 0)).problems).toEqual([]);
    });

    it('does not count an out-of-list verdict as an audit', () => {
      const coverage = evaluateCoverage(withVaud(audited('unverified', 'looks-fine', 5)), {}, {}, 26);
      expect(coverage.unaudited).toEqual(['bern', 'vaud']);
      expect(Object.keys(coverage.auditVerdicts)).toEqual(['complete-feed', 'partial-or-proximity', 'no-machine-readable']);
    });

    // giudica il registry reale con l'orologio vero (audit oltre 90 giorni): rosso possibile senza cambi di codice
    it.skipIf(SKIP_LIVE_DATA)('raises no audit problem on the real registry', () => {
      const report = buildReport({ registry: liveSourceRegistry, knownCantonCount: 26, nowMs: Date.now() });
      expect(report.problems.filter((p) => p.startsWith('audit ') || p.includes('onboarding da aprire'))).toEqual([]);
      expect(report.dashboard.join('\n')).toContain(`senza verdetto di audit: ${report.coverage.unaudited.length}`);
    });
  });

  it('formats a dashboard that names every dimension', () => {
    const lines = formatReport(
      buildReport({ registry, datasets: { ticino: anagrafica() }, knownCantonCount: 26, nowMs: NOW }),
    ).join('\n');
    expect(lines).toContain('Copertura: 1/26');
    expect(lines).toContain('Freschezza anagrafica/ticino');
    expect(lines).toContain('Errori di fetch: 0');
    expect(lines).toContain('Conflitti: 0');
  });
});

describe('normalizeIdentityField', () => {
  it('collapses whitespace and strips diacritics so the same pharmacy from two regions still collides', () => {
    expect(normalizeIdentityField('Via  Nassa  5')).toBe(normalizeIdentityField('Via Nassa 5'));
    expect(normalizeIdentityField('Lugàno ')).toBe('lugano');
    expect(normalizeIdentityField(undefined)).toBe('');
  });

  it('catches a cross-region duplicate whose address only differs by spacing', () => {
    const doc = {
      pharmacies: [
        { id: 'ti-a', slug: 'a', name: 'Alfa', address: 'Via Nassa 5', postalCode: '6900', sourceUrl: 'r1' },
        { id: 'ti-b', slug: 'b', name: 'Alfa', address: 'Via  Nassa  5', postalCode: '6900', sourceUrl: 'r2' },
      ],
    };
    expect(detectAnagraficaConflicts('ticino', doc).map((c) => c.type)).toEqual(['duplicate-identity']);
  });

  it('does not collapse two distinct pharmacies onto a degenerate key when a field normalizes to empty', () => {
    const doc = {
      pharmacies: [
        { id: 'ti-a', slug: 'a', name: 'Alfa', address: '   ', postalCode: '6900', sourceUrl: 'r1' },
        { id: 'ti-b', slug: 'b', name: 'Alfa', address: '\u00a0', postalCode: '6900', sourceUrl: 'r2' },
      ],
    };
    expect(detectAnagraficaConflicts('ticino', doc)).toEqual([]);
  });
});

describe('the identity check against the real dataset', () => {
  // giudica la snapshot reale data/pharmacies-ticino-complete.json: rosso possibile senza cambi di codice
  it.skipIf(SKIP_LIVE_DATA)('reports zero conflicts on the complete Ticino snapshot, so the monitor is born green', () => {
    expect(ticino.pharmacies.length).toBeGreaterThan(100);
    expect(detectAnagraficaConflicts('ticino', ticino)).toEqual([]);
  });
});

describe('report payload consumed by the workflow', () => {
  it('carries the rendered dashboard so the workflow reads it with jq, not a regex on U+2500 separators', () => {
    const report = buildReport({ registry, datasets: { ticino: anagrafica() }, knownCantonCount: 26, nowMs: NOW });
    expect(Array.isArray(report.dashboard)).toBe(true);
    expect(report.dashboard.join('\n')).toContain('Copertura: 1/26');
  });

  it('names the catalogue workflow as the way out when the anagrafica goes stale', () => {
    const report = buildReport({
      registry,
      datasets: { ticino: anagrafica({ _fetchedAt: iso(40) }) },
      knownCantonCount: 26,
      nowMs: NOW,
    });
    expect(report.problems.join('\n')).toContain('sync-pharmacies-border');
  });

  // asserisce i conteggi reali (751 record, 193 IT-CO) delle snapshot farmacie: rosso possibile senza cambi di codice
  it.skipIf(SKIP_LIVE_DATA)('includes the border health panel in the machine-readable report and dashboard', () => {
    const report = buildReport({
      registry,
      datasets: { ticino: anagrafica() },
      duties: { ticino: { _fetchedAt: iso(1), duties: [] } },
      knownCantonCount: 26,
      nowMs: NOW,
      border: {
        sources: borderSources,
        ticino: { ...ticino, _fetchedAt: iso(1) },
        italy: { ...italy, _fetchedAt: iso(1) },
        duties: borderDuties,
        italyDuties,
        italySources: italyDutySources,
      },
    });
    expect(report.healthy).toBe(true);
    expect(report.border).toMatchObject({ totalRecords: BORDER_TOTAL, outOfScopeRecords: [], identityCollisions: [], missingSecondaryProvenance: [] });
    expect(report.dashboard.join('\n')).toContain(`Perimetro operativo: 4 giurisdizioni · ${BORDER_TOTAL} record`);
    expect(report.dashboard.join('\n')).toContain(`IT-CO [active] — ${italyCount('CO')} record`);
    expect(report.dashboard.join('\n')).toContain(`Orizzonte turni Italia: soglia ${ITALY_REQUIRED_DUTY_HORIZON_DAYS}g`);
    expect(report.dashboard.join('\n')).toContain('IT-CO [required] — ultimo turno');
    expect(report.dashboard.join('\n')).toContain('Errori fetch perimetro: 0');
    expect(report.dashboard.join('\n')).toContain('Record nella snapshot della fonte errata: 0');
  });

  it('turns a border health failure into an unhealthy build report', () => {
    const report = buildReport({
      registry,
      datasets: { ticino: anagrafica() },
      duties: { ticino: { _fetchedAt: iso(1), duties: [] } },
      knownCantonCount: 26,
      nowMs: NOW,
      border: {
        sources: borderSources,
        ticino: { ...ticino, _fetchedAt: iso(70) },
        italy: { ...italy, _fetchedAt: iso(1) },
        duties: borderDuties,
      },
    });
    expect(report.healthy).toBe(false);
    expect(report.problems.join('\n')).toContain('dataset perimetro CH-TI stale');
  });
});

describe('recovery issue lifecycle', () => {
  it('the clean path resolves both the degraded-data and workflow-failure titles', () => {
    const workflow = readFileSync(PHARMACY_WORKFLOW, 'utf8');
    const cleanStep = workflow.slice(workflow.indexOf('Resolve issue on clean dashboard'));
    expect(cleanStep).toContain('--title "[pharmacy-data-health] dato farmacie degradato');
    expect(cleanStep).toContain('--title "Workflow Failure: ${{ github.workflow }}"');
  });
});

describe('manual health monitor dry run', () => {
  it('runs the reader with read-only permissions and separates all issue writes into the schedule', () => {
    const { jobs } = parse(readFileSync(PHARMACY_WORKFLOW, 'utf8'));
    const dryRun = jobs['dry-run'];
    expect(jobs.check.if).toBe("github.event_name == 'schedule'");
    expect(jobs.check.permissions.issues).toBe('write');
    expect(dryRun.if).toBe("github.event_name == 'workflow_dispatch'");
    expect(dryRun.permissions).toEqual({ contents: 'read' });
    expect(dryRun.steps[0].with['persist-credentials']).toBe(false);
    const scripts = dryRun.steps.flatMap((step: { run?: string }) => step.run ? [step.run] : []);
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain('node scripts/check-pharmacy-data-health.mjs');
    expect(scripts[0]).not.toMatch(/github-issue-creator|gh |git push|GH_TOKEN/);
    expect(dryRun.steps.at(-1).with.name).toBe('pharmacy-data-health-dry-run');
  });
});
