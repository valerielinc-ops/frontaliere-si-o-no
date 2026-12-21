import { buildDirection } from '../build-border-routing-geometry.mjs';

export const SHADOW_CROSSINGS = ['chiasso-centro', 'chiasso-brogeda', 'gaggiolo', 'ponte-tresa', 'zenna-dirinella'];
export const SHADOW_DIRECTIONS = ['toSwitzerland', 'fromSwitzerland'];
const ZOOM = 17;

function tileAt([lon, lat]) {
  const side = 2 ** ZOOM;
  return {
    z: ZOOM,
    x: Math.floor((lon + 180) / 360 * side),
    y: Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * side),
  };
}

export function makeTrafficShadowCorridors(snapshot, dataset, review) {
  const { source, records } = dataset;
  if (snapshot.timestamp !== source.timestamp || snapshot.sha256 !== source.sha256
    || snapshot.relationVersion !== source.boundaryRelation.version) {
    throw new Error('shadow-geometry-provenance-mismatch');
  }
  const crossings = SHADOW_CROSSINGS.map((slug) => {
    if (records[slug]?.status !== 'verified') throw new Error(`shadow-geometry-unverified:${slug}`);
    const corridors = SHADOW_DIRECTIONS.map((direction) => {
      const { coordinates, ...evidence } = buildDirection(
        snapshot, review[slug][direction], direction === 'toSwitzerland', undefined, { includeCoordinates: true },
      );
      const expected = records[slug][direction];
      for (const key of ['origin', 'border', 'destination', 'ways', 'boundaryWays', 'distanceMeters']) {
        if (JSON.stringify(expected[key]) !== JSON.stringify(evidence[key])) {
          throw new Error(`shadow-geometry-mismatch:${slug}:${direction}:${key}`);
        }
      }
      return { id: direction, anchor: evidence.border, coordinates, tile: tileAt(evidence.border) };
    });
    return { slug, corridors };
  });
  return { source, crossings };
}

export function trafficShadowTiles(crossings) {
  const tiles = new Map();
  for (const crossing of crossings) {
    for (const corridor of crossing.corridors) {
      const { z, x, y } = corridor.tile;
      const key = `orbis-v1-free-flow-${z}-${x}-${y}`;
      if (!tiles.has(key)) tiles.set(key, { key, tile: corridor.tile, targets: [] });
      tiles.get(key).targets.push({ crossing, direction: corridor.id });
    }
  }
  return tiles.values();
}
