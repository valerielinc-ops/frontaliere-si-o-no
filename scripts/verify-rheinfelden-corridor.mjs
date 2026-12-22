import { readFile } from 'node:fs/promises';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';

const geometry = JSON.parse(await readFile(new URL('./fixtures/rheinfelden-corridor-osm.json', import.meta.url)));
const EARTH_RADIUS_METERS = 6_371_000;
const RADIANS = Math.PI / 180;
// The nearest different surveyed carriageway to a discriminator is 19.778 m away.
// Eight metres leaves a margin even if both trajectories are displaced by that much.
const ANCHOR_RADIUS_METERS = 8;
// Require nearby measured samples rather than inferring anchors along a long chord.
const SAMPLE_GAP_METERS = 32;

const profiles = geometry.profiles.map(profile => {
  const enteringSwitzerland = profile.direction === 'to-ch';
  const bridge = geometry.ways[profile.ways.at(enteringSwitzerland ? 0 : -1)].points;
  const swissApproach = geometry.ways[profile.ways.at(enteringSwitzerland ? 1 : -2)].points;
  // The Swiss bridge end is less than one anchor radius from boundary way 1558647247.
  // The adjacent A3 point attests a sample farther inside Switzerland.
  const bridgeAnchors = enteringSwitzerland
    ? [bridge[0], bridge.at(-1), swissApproach.at(-1)]
    : [swissApproach[0], bridge[0], bridge.at(-1)];
  const discriminators = profile.discriminators.map(({ way, pointIndex }) => geometry.ways[way].points[pointIndex]);
  return {
    corridorId: profile.corridorId,
    direction: profile.direction,
    anchors: enteringSwitzerland
      ? [...bridgeAnchors, ...discriminators]
      : [...discriminators, ...bridgeAnchors],
  };
});

function distanceMeters([lonA, latA], [lonB, latB]) {
  // Equirectangular distance is sufficient within the short Rheinfelden anchor windows.
  const dx = (lonB - lonA) * Math.cos((latA + latB) * RADIANS / 2);
  return EARTH_RADIUS_METERS * RADIANS * Math.hypot(dx, latB - latA);
}

function routePoints(response) {
  if (response?.routes?.length !== 1 || !Array.isArray(response.routes)) return null;
  const legs = response.routes[0]?.legs;
  if (!Array.isArray(legs) || legs.length === 0) return null;
  const points = [];
  for (const leg of legs) {
    if (!Array.isArray(leg?.points) || leg.points.length < 2) return null;
    for (const point of leg.points) {
      const { longitude, latitude } = point ?? {};
      if (!Number.isFinite(longitude) || Math.abs(longitude) > 180
        || !Number.isFinite(latitude) || Math.abs(latitude) > 90) return null;
      points.push([longitude, latitude]);
    }
  }
  return points;
}

function provesAnchors(points, anchors) {
  let next = 0;
  for (const [index, point] of points.entries()) {
    if (index > 0 && distanceMeters(points[index - 1], point) > SAMPLE_GAP_METERS) next = 0;
    if (distanceMeters(point, anchors[next]) <= ANCHOR_RADIUS_METERS) next++;
    if (next === anchors.length) return true;
  }
  return false;
}

export function verifyRheinfeldenCorridor(response, expectedDirection) {
  if (expectedDirection !== 'to-ch' && expectedDirection !== 'to-de') return null;
  const points = routePoints(response);
  if (!points) return null;
  const matches = profiles.filter(({ anchors }) => provesAnchors(points, anchors));
  if (matches.length !== 1 || matches[0].direction !== expectedDirection
    || profiles.some(({ anchors }) => provesAnchors(points, anchors.toReversed()))) return null;

  const { corridorId, direction } = matches[0];
  return { corridorId, direction, geometryRevision: geometry.source.snapshotTimestamp };
}

if (isInvokedDirectly(import.meta.url)) {
  const [direction, file, ...extra] = process.argv.slice(2);
  try {
    if ((direction !== 'to-ch' && direction !== 'to-de') || !file || extra.length > 0) {
      throw new Error('Uso: node scripts/verify-rheinfelden-corridor.mjs <to-ch|to-de> <risposta.json>');
    }
    const response = JSON.parse(await readFile(file, 'utf8'));
    console.log(JSON.stringify(verifyRheinfeldenCorridor(response, direction)));
  } catch (error) {
    console.error(String(error.message));
    process.exitCode = 2;
  }
}
