import { describe, expect, it } from 'vitest';
import geometry from '../scripts/fixtures/rheinfelden-corridor-osm.json';
import { verifyRheinfeldenCorridor } from '../scripts/verify-rheinfelden-corridor.mjs';

type Point = number[];
type Direction = 'to-ch' | 'to-de';
const ways: Record<string, { points: Point[] }> = geometry.ways;

function surveyed(corridorId: string, direction: Direction) {
  const profile = geometry.profiles.find(row => row.corridorId === corridorId && row.direction === direction)!;
  return profile.ways.flatMap(way => ways[way].points);
}

function dense(points: Point[]) {
  return points.flatMap((point, index) => {
    if (index === 0) return [point];
    const previous = points[index - 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(point[0] - previous[0], point[1] - previous[1]) * 15_000));
    return Array.from({ length: steps }, (_, step) =>
      previous.map((coordinate, axis) => coordinate + (point[axis] - coordinate) * (step + 1) / steps));
  });
}

function response(points: Point[]) {
  const middle = Math.floor(points.length / 2);
  const legs = [points.slice(0, middle + 1), points.slice(middle)];
  return {
    routes: [{
      legs: legs.map(leg => ({
        points: leg.map(([longitude, latitude]) => ({ latitude, longitude })),
      })),
    }],
  };
}

function forEndpoints(points: Point[], direction: Direction) {
  // Synthetic local access legs give both alternatives the same endpoints; the
  // labelled interchange portions alone are taken from the frozen OSM snapshot.
  const commonSouth = [7.760, 47.538];
  if (direction === 'to-ch') {
    const [longitude] = points.at(-1)!;
    return [...points, [longitude, commonSouth[1]], commonSouth];
  }
  return [commonSouth, [points[0][0], commonSouth[1]], ...points];
}

const directions = ['to-ch', 'to-de'] as const;

describe('verifica offline del corridoio Rheinfelden', () => {
  it.each(directions)('distingue Basilea da Zurigo a estremi comuni verso %s', direction => {
    const basel = forEndpoints(surveyed('rheinfelden-basel', direction), direction);
    const zurich = forEndpoints(surveyed('rheinfelden-zurich', direction), direction);
    expect([basel[0], basel.at(-1)]).toEqual([zurich[0], zurich.at(-1)]);
    expect(verifyRheinfeldenCorridor(response(dense(basel)), direction)).toEqual({
      corridorId: 'rheinfelden-basel', direction, geometryRevision: geometry.source.snapshotTimestamp,
    });
    expect(verifyRheinfeldenCorridor(response(dense(zurich)), direction)).toEqual({
      corridorId: 'rheinfelden-zurich', direction, geometryRevision: geometry.source.snapshotTimestamp,
    });
  });

  it.each(directions)('rifiuta tracce rade, parziali, invertite e con ritorno verso %s', direction => {
    const points = surveyed('rheinfelden-basel', direction);
    const terminus = direction === 'to-ch' ? points.slice(0, 4) : points.slice(-4);
    const wrongWay = direction === 'to-ch' ? 'to-de' : 'to-ch';
    expect(verifyRheinfeldenCorridor(response(points), direction)).toBeNull();
    expect(verifyRheinfeldenCorridor(response(dense(terminus)), direction)).toBeNull();
    expect(verifyRheinfeldenCorridor(response(dense(points.toReversed())), direction)).toBeNull();
    expect(verifyRheinfeldenCorridor(response(dense(points)), wrongWay)).toBeNull();
    expect(verifyRheinfeldenCorridor(response(dense([...points, ...points.toReversed()])), direction)).toBeNull();
  });

  it.each(directions)('rifiuta una traccia con il solo estremo tedesco del ponte verso %s', direction => {
    const points = surveyed('rheinfelden-basel', direction);
    const germanEnd = direction === 'to-ch' ? points[0] : points.at(-1)!;
    const swissSection = direction === 'to-ch' ? points.slice(3) : points.slice(0, -3);
    const swissEnd = direction === 'to-ch' ? swissSection[0] : swissSection.at(-1)!;
    // A sampled synthetic detour retains the former anchor and the branch proof
    // but bypasses the Swiss end of the surveyed bridge.
    const detour = [germanEnd[0] + 0.001, (germanEnd[1] + swissEnd[1]) / 2];
    const withoutBridge = direction === 'to-ch'
      ? [germanEnd, detour, ...swissSection]
      : [...swissSection, detour, germanEnd];
    expect(verifyRheinfeldenCorridor(response(dense(withoutBridge)), direction)).toBeNull();
  });

  it('rifiuta più alternative, due prove nella stessa traccia, riepiloghi e punti invalidi', () => {
    const basel = surveyed('rheinfelden-basel', 'to-ch');
    const zurich = surveyed('rheinfelden-zurich', 'to-ch');
    const alternatives = { routes: [...response(dense(basel)).routes, ...response(dense(zurich)).routes] };
    expect(verifyRheinfeldenCorridor(alternatives, 'to-ch')).toBeNull();
    expect(verifyRheinfeldenCorridor(response([...dense(basel), ...dense(zurich)]), 'to-ch')).toBeNull();
    expect(verifyRheinfeldenCorridor({ routes: [{ summary: { travelTimeInSeconds: 120 } }] }, 'to-ch')).toBeNull();
    const invalid = response(dense(basel));
    invalid.routes[0].legs[1].points[0].longitude = Number.NaN;
    expect(verifyRheinfeldenCorridor(invalid, 'to-ch')).toBeNull();
  });
});
