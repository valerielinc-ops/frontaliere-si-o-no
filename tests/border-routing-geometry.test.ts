import { describe, expect, it } from 'vitest';
import { buildDirection, buildRoutingDataset } from '../scripts/build-border-routing-geometry.mjs';

// OSM sintetico per il test. Nessun punto della fixture è destinato al dataset.
function fixture() {
  return {
    timestamp: '2020-01-01T00:00:00Z',
    sha256: 'a'.repeat(64),
    relationVersion: 2,
    boundary: { 81: ['outer', 3, [[8, 46], [8, 47], [9, 47], [9, 46], [8, 46]]] },
    roads: {
      101: [2, { highway: 'primary', oneway: 'yes' }, [1, 2, 3], [[8.5, 45.985], [8.5, 46], [8.5, 46.015]]],
      102: [4, { highway: 'primary', oneway: 'yes' }, [4, 5, 6], [[8.4998, 46.015], [8.4998, 46], [8.4998, 45.985]]],
      103: [1, { highway: 'residential' }, [7, 8, 9], [[8.52, 45.985], [8.52, 46], [8.52, 46.015]]],
      104: [1, { highway: 'primary', access: 'private' }, [10, 11], [[8.55, 45.985], [8.55, 46.015]]],
      105: [1, { highway: 'primary' }, [12, 13], [[8.56, 45.994], [8.56, 46.006]]],
      106: [2, { highway: 'primary' }, [14, 15], [[8.58, 45.981], [8.58, 45.997]]],
      107: [3, { highway: 'primary' }, [15, 16], [[8.58, 45.997], [8.58, 46.02]]],
    },
    barriers: {},
    restrictions: [],
  };
}

describe('buildDirection', () => {
  it('preserva le due carreggiate e interpola i punti lungo le way', () => {
    const snapshot = fixture();
    const entering = buildDirection(snapshot, [[101, 1]], true);
    const leaving = buildDirection(snapshot, [[102, 1]], false);
    expect(entering).toMatchObject({
      border: [8.5, 46], distanceMeters: 1_000,
      ways: [{ id: 101, version: 2, orientation: 1 }], boundaryWays: [81],
    });
    expect(entering.origin[1]).toBeCloseTo(45.991, 3);
    expect(entering.destination[1]).toBeCloseTo(46.009, 3);
    expect(leaving).toMatchObject({ border: [8.4998, 46], ways: [{ id: 102, version: 4, orientation: 1 }] });
    expect(leaving.origin[1]).toBeGreaterThan(46);
    expect(leaving.destination[1]).toBeLessThan(46);
  });

  it('inverte un tracciato soltanto quando la way consente entrambi i versi', () => {
    const snapshot = fixture();
    const entering = buildDirection(snapshot, [[103, 1]], true);
    const leaving = buildDirection(snapshot, [[103, -1]], false);
    expect(leaving.origin).toEqual(entering.destination);
    expect(leaving.destination).toEqual(entering.origin);
    expect(() => buildDirection(snapshot, [[101, -1]], false)).toThrow('Senso o accesso');
  });

  it('rifiuta accesso ristretto, tratto corto, verso sbagliato e way disconnesse', () => {
    const snapshot = fixture();
    expect(() => buildDirection(snapshot, [[104, 1]], true)).toThrow('Senso o accesso');
    expect(() => buildDirection(snapshot, [[105, 1]], true)).toThrow('Meno di 1 km');
    expect(() => buildDirection(snapshot, [[101, 1]], false)).toThrow('lati del confine');
    expect(() => buildDirection(snapshot, [[103, 1], [106, 1]], true)).toThrow('non connessa');
  });

  it('applica le restrizioni al nodo lungo la catena', () => {
    const chain = [[106, 1], [107, 1]];
    const snapshot = fixture();
    expect(buildDirection(snapshot, chain, true).ways.map(way => way.id)).toEqual([106, 107]);
    expect(() => buildDirection({ ...snapshot, barriers: { 15: { barrier: 'bollard' } } }, chain, true))
      .toThrow('Accesso auto');
    expect(() => buildDirection({ ...snapshot, restrictions: [
      [74, { restriction: 'no_left_turn' }, [['w', 106, 'from'], ['n', 15, 'via'], ['w', 107, 'to']]],
    ] }, chain, true)).toThrow('Restrizione di svolta 74');
  });
});

describe('buildRoutingDataset', () => {
  const catalogue = [{ slug: 'un-valico', canton: 'TI' }];
  const exception = { evidence: 'Traffico auto escluso nella fixture', reason: 'closed' };

  it('richiede copertura esatta del catalogo e riesame manuale TI', () => {
    expect(() => buildRoutingDataset(catalogue, fixture(), {})).toThrow('ogni slug');
    expect(() => buildRoutingDataset(catalogue, fixture(), { 'un-valico': exception }))
      .toThrow('Riesame manuale TI');
  });

  it('rifiuta uno snapshot senza provenienza verificabile', () => {
    expect(() => buildRoutingDataset(catalogue, { ...fixture(), sha256: '' }, {}))
      .toThrow('Provenienza snapshot');
  });

  it('conserva solo il motivo per un esito senza coordinate', () => {
    const decision = { ...exception, manualReview: true };
    const key = 'un-valico';
    expect(buildRoutingDataset(catalogue, fixture(), { [key]: decision }).records[key])
      .toEqual({ status: 'unavailable', ...decision });
    expect(() => buildRoutingDataset(catalogue, fixture(), { [key]: { ...decision, toSwitzerland: [[101, 1]] } }))
      .toThrow('Punti non ammessi');
  });
});
