import { describe, expect, it } from 'vitest';

import {
  aggregateTrafficHistoryDocuments,
  PUBLIC_TRAFFIC_HISTORY_MIN_SNAPSHOTS,
  PUBLIC_TRAFFIC_HISTORY_PAGE_SIZE,
  PUBLIC_TRAFFIC_HISTORY_TARGETS,
} from '../functions/src/publicTrafficHistoryData.js';
import { readPublicTrafficHistory } from '../functions/src/publicTrafficHistory.js';

// Monday 5 January 2026, 06:00 UTC: 07:00 in Switzerland.
const MONDAY_AT_SEVEN = '2026-01-05T06:00:00Z';

function historyDocument(lastUpdate: string, totalCrossingMinutes: number) {
  const date = new Date(lastUpdate);
  return { data: () => ({
    lastUpdate: { toDate: () => date }, dayOfWeek: date.getUTCDay(), hour: date.getUTCHours(),
    waitTimeMinutes: totalCrossingMinutes, approachMinutes: 0,
    crossingProvider: 'tomtom', approachProvider: 'here', waitQuality: 'live',
  }) };
}

describe('public traffic history read model', () => {
  it('keeps the minimum sample and averages only valid readings', () => {
    const documents = [
      ...Array.from({ length: PUBLIC_TRAFFIC_HISTORY_MIN_SNAPSHOTS - 1 }, () => historyDocument(MONDAY_AT_SEVEN, 10)),
      historyDocument(MONDAY_AT_SEVEN, 20),
      historyDocument(MONDAY_AT_SEVEN, 30),
      historyDocument('not a date', 999),
      historyDocument('2026-01-05T07:00:00Z', Number.NaN),
      { lastUpdate: MONDAY_AT_SEVEN, waitTimeMinutes: 999, source: 'geoapify' },
      { lastUpdate: MONDAY_AT_SEVEN, waitTimeMinutes: 0, crossingProvider: 'tomtom', waitQuality: 'live' },
    ];

    const counts = {};
    expect(aggregateTrafficHistoryDocuments(documents, undefined, counts)).toEqual({ 1: { 7: 11 } });
    expect(counts).toEqual({ 1: { 7: 21 } });
    expect(aggregateTrafficHistoryDocuments(documents.slice(0, PUBLIC_TRAFFIC_HISTORY_MIN_SNAPSHOTS - 1))).toBeNull();
  });

  it('groups by Swiss weekday and hour, in winter and in summer', () => {
    const repeat = (lastUpdate: string) => Array.from(
      { length: PUBLIC_TRAFFIC_HISTORY_MIN_SNAPSHOTS },
      () => historyDocument(lastUpdate, 5),
    );

    expect(aggregateTrafficHistoryDocuments(repeat('2026-01-05T16:00:00Z'))).toEqual({ 1: { 17: 5 } });
    expect(aggregateTrafficHistoryDocuments(repeat('2026-07-06T16:00:00Z'))).toEqual({ 1: { 18: 5 } });
    // Sunday 23:30 UTC is already Monday in Switzerland.
    expect(aggregateTrafficHistoryDocuments(repeat('2026-01-04T23:30:00Z'))).toEqual({ 1: { 0: 5 } });
  });

  it('reads one bounded sample per configured crossing', async () => {
    const calls: Array<{ path: string[]; orderBy: string; limit: number }> = [];
    const db = {
      collection: (...path: string[]) => ({
        orderBy: (field: string) => ({
          limit: (limit: number) => ({
            get: async () => {
              calls.push({ path, orderBy: field, limit });
              return {
                docs: Array.from(
                  { length: PUBLIC_TRAFFIC_HISTORY_MIN_SNAPSHOTS },
                  (_, index) => historyDocument(MONDAY_AT_SEVEN, index + 1),
                ),
              };
            },
          }),
        }),
      }),
    };

    const result = await readPublicTrafficHistory(db);

    expect(calls).toHaveLength(PUBLIC_TRAFFIC_HISTORY_TARGETS.length);
    expect(calls.every(call => call.path[0] === 'trafficHistory' && call.path[2] === 'snapshots')).toBe(true);
    expect(calls.every(call => call.orderBy === 'lastUpdate' && call.limit === PUBLIC_TRAFFIC_HISTORY_PAGE_SIZE)).toBe(true);
    expect(Object.keys(result)).toEqual(PUBLIC_TRAFFIC_HISTORY_TARGETS.map(target => target.name));
    expect(result['Chiasso - Strada']).toEqual({ 1: { 7: 11 } });
  });
});
