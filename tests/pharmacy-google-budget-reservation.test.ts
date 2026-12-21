import { describe, expect, it } from 'vitest';
import { planGooglePlacesReservation } from '../scripts/ci/reserve-pharmacy-google-budget.mjs';
import { enrichPharmacyRecords } from '../scripts/lib/pharmacy-enrichment.mjs';

const checkedAt = '2027-01-01T07:59:59Z';
const currentMonth = '2026-12';
const previousMonth = '2026-11';
const pharmacyIds = Array.from({ length: 11 }, (_, index) => `it-msal-${3907 + index}`);
const config = {
  providers: {
    googlePlaces: {
      enabled: true,
      pharmacyIds,
      maxAgeDays: 30,
      monthlyRequestLimit: 100,
    },
  },
};
const catalogues = [{ pharmacies: pharmacyIds.map((id) => ({ id })) }];

describe('serialized Google Places budget reservation', () => {
  it('allows one branch to reserve the remaining quota and blocks a second branch from the same base', async () => {
    const baseSnapshot = {
      records: {},
      providerUsage: { month: currentMonth, googlePlaces: { requests: 90 } },
    };
    const first = planGooglePlacesReservation({
      catalogues,
      config,
      snapshot: baseSnapshot,
      checkedAt,
    });

    expect(first).toMatchObject({
      allowGoogle: true,
      reason: 'reserved',
      requestCount: 10,
      reservedRequests: 100,
    });
    expect(first.pharmacyIds).toHaveLength(10);

    let requestCount = 0;
    const enrichment = await enrichPharmacyRecords(
      first.pharmacyIds!.map((id) => ({ id, name: id, address: 'Via Roma 1', city: 'Varese' })),
      {
        sources: [],
        providers: {
          googlePlaces: { ...config.providers.googlePlaces, pharmacyIds: first.pharmacyIds },
          facebook: { enabled: false, pharmacyIds: [] },
        },
      },
      {
        checkedAt,
        now: () => Date.parse(checkedAt),
        googleReservationMonth: first.month,
        googleApiKey: 'test-google-key',
        previous: { records: {}, providerUsage: baseSnapshot.providerUsage },
        fetchJson: async () => {
          requestCount += 1;
          return { places: [] };
        },
      },
    );
    expect(requestCount).toBe(10);
    expect(enrichment.providerUsage.googlePlaces.requests).toBe(100);

    const second = planGooglePlacesReservation({
      catalogues,
      config,
      snapshot: baseSnapshot,
      reservation: { month: currentMonth, googlePlaces: { requests: 100 } },
      checkedAt,
    });

    expect(second).toMatchObject({
      allowGoogle: false,
      reason: 'pending_reservation',
      requestCount: 0,
      reservedRequests: 100,
    });
  });

  it('resets an older month but never permits an exhausted current month', () => {
    const nextMonth = planGooglePlacesReservation({
      catalogues,
      config,
      snapshot: {
        records: {},
        providerUsage: { month: previousMonth, googlePlaces: { requests: 100 } },
      },
      reservation: { month: previousMonth, googlePlaces: { requests: 100 } },
      checkedAt,
    });
    expect(nextMonth).toMatchObject({ allowGoogle: true, reservedRequests: 11 });

    const exhausted = planGooglePlacesReservation({
      catalogues,
      config,
      snapshot: {
        records: {},
        providerUsage: { month: currentMonth, googlePlaces: { requests: 100 } },
      },
      reservation: { month: currentMonth, googlePlaces: { requests: 100 } },
      checkedAt,
    });
    expect(exhausted).toMatchObject({ allowGoogle: false, reason: 'budget_exhausted' });
  });

  it('retains December reservations before the reset and opens January only afterwards', () => {
    const snapshot = { providerUsage: { month: '2026-12', googlePlaces: { requests: 95 } } };
    const reservation = { month: '2026-12', googlePlaces: { requests: 99 } };
    const inputs = { catalogues, config, snapshot, reservation };
    expect(planGooglePlacesReservation({ ...inputs, checkedAt })).toMatchObject({
      month: '2026-12', allowGoogle: false, reason: 'pending_reservation', reservedRequests: 99,
    });
    expect(planGooglePlacesReservation({ ...inputs, checkedAt: '2027-01-01T08:00:00Z' })).toMatchObject({
      month: '2027-01', allowGoogle: true, requestCount: 11,
    });
  });

  it.each(['snapshot', 'reservation'])('blocks a future %s without authorizing a write', (source) => {
    const future = { month: '2027-01', googlePlaces: { requests: 5 } };
    const result = planGooglePlacesReservation({
      catalogues, config, checkedAt,
      ...(source === 'snapshot' ? { snapshot: { providerUsage: future } } : { reservation: future }),
    });
    expect(result).toMatchObject({ allowGoogle: false, reason: 'future_ledger', requestCount: 0 });
  });

  it('fails closed when the reservation or current ledger is malformed', () => {
    expect(() => planGooglePlacesReservation({
      catalogues,
      config,
      snapshot: {
        records: {},
        providerUsage: { month: currentMonth, googlePlaces: { requests: 101 } },
      },
      checkedAt,
    })).toThrow('current providerUsage Google Places requests are invalid');

    expect(() => planGooglePlacesReservation({
      catalogues,
      config,
      snapshot: { records: {} },
      reservation: { month: currentMonth, googlePlaces: { requests: 101 } },
      checkedAt,
    })).toThrow('reservation Google Places requests are invalid');
  });
});
