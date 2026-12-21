/**
 * Costruisce due geometrie direzionali a partire da way OSM già individuate.
 * Il catalogo pubblico serve a riconciliare gli slug. La frontiera e i punti
 * di routing derivano esclusivamente dal tracciato e dalla relazione CH 51701.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const EARTH_RADIUS_METERS = 6_371_008.8;
const RADIANS = Math.PI / 180;
const OFFSET_METERS = 1_000;
const DRIVABLE_ROADS = new Set([
  'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link',
  'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'unclassified',
  'residential', 'living_street', 'service',
]);
const MOTOR_ACCESS = new Set(['yes', 'designated', 'permissive']);
const MOTOR_MODES = new Set(['motorcar', 'motor_vehicle', 'vehicle']);

function pointBetween(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function distance([lonA, latA], [lonB, latB]) {
  const phi = (latB - latA) * RADIANS;
  const lambda = (lonB - lonA) * RADIANS;
  const h = Math.sin(phi / 2) ** 2
    + Math.cos(latA * RADIANS) * Math.cos(latB * RADIANS) * Math.sin(lambda / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(h));
}

function segments(points) {
  return points.slice(1).map((point, index) => [points[index], point]);
}

function allowedWay(tags, orientation) {
  const direction = orientation === 1 ? 'forward' : 'backward';
  const access = tags[`motorcar:${direction}`] ?? tags.motorcar
    ?? tags[`motor_vehicle:${direction}`] ?? tags.motor_vehicle
    ?? tags[`vehicle:${direction}`] ?? tags.vehicle ?? tags[`access:${direction}`] ?? tags.access;
  if (tags.highway === 'motorway_link' && tags.oneway === undefined) return false;
  if (!DRIVABLE_ROADS.has(tags.highway) || tags.area === 'yes'
    || ['driveway', 'parking_aisle', 'emergency_access'].includes(tags.service)) return false;
  if (Object.keys(tags).some(key => /^(?:access|vehicle|motor_vehicle|motorcar|oneway)(?::[^:]+)?\:conditional$/.test(key))) return false;
  if (access !== undefined && !MOTOR_ACCESS.has(access)) return false;
  const implicit = tags.highway === 'motorway' || tags.junction === 'roundabout';
  const oneWay = tags['oneway:motorcar'] ?? tags['oneway:motor_vehicle'] ?? tags['oneway:vehicle'] ?? tags.oneway ?? (implicit ? 'yes' : 'no');
  if (oneWay === 'no' || oneWay === '0' || oneWay === 'false') return true;
  if (oneWay === '-1') return orientation === -1;
  return ['yes', '1', 'true'].includes(oneWay) && orientation === 1;
}

function makeLegs(chain, roads) {
  let length = 0;
  let previousNode;
  const legs = [];
  for (const [id, orientation] of chain) {
    const way = roads[id];
    if (!way || ![1, -1].includes(orientation) || !allowedWay(way[1], orientation)) {
      throw new Error(`Senso o accesso auto senza prova sulla way ${id}`);
    }
    const [, , ids, coords] = way;
    if (ids.length !== coords.length || ids.length < 2) throw new Error(`Way ${id} incompleta`);
    const nodes = orientation === 1 ? ids : ids.toReversed();
    const points = orientation === 1 ? coords : coords.toReversed();
    if (previousNode !== undefined && previousNode !== nodes[0]) {
      throw new Error(`Way ${id} non connessa all'estremità precedente`);
    }
    segments(points).forEach(([a, b], index) => {
      const size = distance(a, b);
      if (size === 0) return;
      legs.push({ a, b, fromNode: nodes[index], toNode: nodes[index + 1], id, orientation, start: length, size });
      length += size;
    });
    previousNode = nodes.at(-1);
  }
  return { legs, length };
}

function insideSwitzerland([lon, lat], boundary) {
  let inside = false;
  for (const [[x1, y1], [x2, y2]] of boundary) {
    if ((y1 > lat) !== (y2 > lat) && lon < x1 + (x2 - x1) * (lat - y1) / (y2 - y1)) inside = !inside;
  }
  return inside;
}

function cross([ux, uy], [vx, vy]) {
  return ux * vy - uy * vx;
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1]];
}

function intersection(a, b, c, d) {
  const u = subtract(b, a);
  const v = subtract(d, c);
  const w = subtract(c, a);
  const denominator = cross(u, v);
  if (Math.abs(denominator) < 1e-15) {
    if (Math.abs(cross(w, u)) < 1e-15) {
      const axis = Math.abs(u[0]) >= Math.abs(u[1]) ? 0 : 1;
      const cAlong = (c[axis] - a[axis]) / u[axis];
      const dAlong = (d[axis] - a[axis]) / u[axis];
      const overlap = Math.min(1, Math.max(cAlong, dAlong)) - Math.max(0, Math.min(cAlong, dAlong));
      if (overlap * distance(a, b) > 0.05) throw new Error('Il tratto coincide con la frontiera');
    }
    return null;
  }
  const t = cross(w, v) / denominator;
  const s = cross(w, u) / denominator;
  const epsilon = 1e-8;
  if (t < -epsilon || t > 1 + epsilon || s < -epsilon || s > 1 + epsilon) return null;
  return Math.max(0, Math.min(1, t));
}

function pointOnLegs(legs, offset) {
  const leg = legs.find(candidate => candidate.start + candidate.size >= offset);
  if (!leg) throw new Error('Distanza oltre le way verificate');
  return pointBetween(leg.a, leg.b, (offset - leg.start) / leg.size);
}

function verifyTransitions(used, snapshot) {
  for (let index = 1; index < used.length; index++) {
    const before = used[index - 1];
    const after = used[index];
    const via = before.toNode;
    if (via !== after.fromNode) throw new Error('Discontinuità nel segmento attraversato');
    if (before.fromNode === after.toNode) throw new Error(`Inversione al nodo ${via}`);
    const tags = snapshot.barriers[via];
    if (tags && !['toll_booth', 'border_control', 'cattle_grid'].includes(tags.barrier)
      && !MOTOR_ACCESS.has(tags.motorcar ?? tags.motor_vehicle ?? tags.vehicle ?? tags.access)) {
      throw new Error(`Accesso auto da verificare al nodo ${via}`);
    }
    for (const [relation, restriction, members] of snapshot.restrictions) {
      const from = members.filter(([type, , role]) => type === 'w' && role === 'from');
      const type = restriction.type?.split(':')[1];
      if ((type && !MOTOR_MODES.has(type))
        || restriction.except?.split(';').some(mode => MOTOR_MODES.has(mode.trim()))
        || !from.some(([, ref]) => ref === before.id)) continue;
      const viaNodes = members.filter(([type, , role]) => type === 'n' && role === 'via');
      const viaWays = members.filter(([type, , role]) => type === 'w' && role === 'via');
      if (viaWays.some(([, ref]) => ref === after.id) && before.id !== after.id) {
        throw new Error(`Restrizione via-way ${relation} da verificare`);
      }
      if (!viaNodes.some(([, ref]) => ref === via)) continue;
      const modes = restriction['restriction:motorcar'] ?? restriction['restriction:motor_vehicle']
        ?? restriction['restriction:vehicle'] ?? restriction.restriction;
      const conditional = ['restriction:conditional', ...[...MOTOR_MODES].map(mode => `restriction:${mode}:conditional`)]
        .some(key => key in restriction);
      const destinationMatches = members.some(([type, ref, role]) => type === 'w' && role === 'to' && ref === after.id);
      if ((modes?.startsWith('no_') && destinationMatches && !(modes === 'no_u_turn' && before.id === after.id))
        || (modes?.startsWith('only_') && !destinationMatches)
        || conditional) {
        throw new Error(`Restrizione di svolta ${relation}`);
      }
    }
  }
}

function rounded(point) {
  return point.map(value => Number(value.toFixed(7)));
}

export function buildDirection(snapshot, chain, toSwitzerland) {
  const { legs, length } = makeLegs(chain, snapshot.roads);
  const boundary = Object.entries(snapshot.boundary).flatMap(([id, [, , points]]) =>
    segments(points).map(points => [Number(id), points]));
  const crossings = [];
  for (const leg of legs) {
    for (const [way, [a, b]] of boundary) {
      const t = intersection(leg.a, leg.b, a, b);
      if (t === null) continue;
      const offset = leg.start + leg.size * t;
      const existing = crossings.find(candidate => Math.abs(candidate.offset - offset) < 0.05);
      if (existing) existing.boundaryWays.add(way);
      else crossings.push({ offset, boundaryWays: new Set([way]) });
    }
  }
  if (crossings.length !== 1) throw new Error(`Attraversamenti frontiera trovati ${crossings.length}, atteso uno`);
  const [{ offset, boundaryWays }] = crossings;
  if (offset < OFFSET_METERS || length - offset < OFFSET_METERS) {
    throw new Error('Meno di 1 km di strada verificata su un lato');
  }
  const before = offset - OFFSET_METERS;
  const after = offset + OFFSET_METERS;
  const origin = pointOnLegs(legs, before);
  const destination = pointOnLegs(legs, after);
  const edges = boundary.map(([, points]) => points);
  if (insideSwitzerland(origin, edges) !== !toSwitzerland
    || insideSwitzerland(destination, edges) !== toSwitzerland) {
    throw new Error('I lati del confine non corrispondono al verso');
  }
  const used = legs.filter(leg => leg.start < after && leg.start + leg.size > before);
  verifyTransitions(used, snapshot);
  const ways = [];
  for (const { id, orientation } of used) {
    if (ways.at(-1)?.id !== id) ways.push({ id, version: snapshot.roads[id][0], orientation });
  }
  return {
    origin: rounded(origin),
    border: rounded(pointOnLegs(legs, offset)),
    destination: rounded(destination),
    distanceMeters: OFFSET_METERS,
    ways,
    boundaryWays: [...boundaryWays].sort((a, b) => a - b),
  };
}

const DIRECTION_KEYS = ['toSwitzerland', 'fromSwitzerland'];

export function buildRoutingDataset(catalogue, snapshot, review) {
  if (typeof snapshot.timestamp !== 'string' || !Number.isFinite(Date.parse(snapshot.timestamp))
    || !/^[0-9a-f]{64}$/.test(snapshot.sha256 ?? '')
    || !Number.isSafeInteger(snapshot.relationVersion) || snapshot.relationVersion < 1) {
    throw new Error('Provenienza snapshot incompleta');
  }
  const slugs = new Set(catalogue.map(crossing => crossing.slug));
  const reviewed = Object.keys(review);
  if (slugs.size !== catalogue.length || reviewed.length !== slugs.size
    || reviewed.some(slug => !slugs.has(slug))) {
    throw new Error('Le decisioni devono coprire ogni slug del catalogo una sola volta');
  }
  const records = Object.fromEntries(catalogue.map(crossing => {
    const decision = review[crossing.slug];
    if (!decision.evidence?.trim()) throw new Error(`Motivazione mancante: ${crossing.slug}`);
    if (crossing.canton === 'TI' && decision.manualReview !== true) {
      throw new Error(`Riesame manuale TI mancante: ${crossing.slug}`);
    }
    const common = { evidence: decision.evidence, ...(decision.manualReview ? { manualReview: true } : {}) };
    if (decision.reason) {
      if (DIRECTION_KEYS.some(direction => decision[direction])) {
        throw new Error(`Punti non ammessi per un'eccezione: ${crossing.slug}`);
      }
      return [crossing.slug, { status: 'unavailable', reason: decision.reason, ...common }];
    }
    const directions = Object.fromEntries(DIRECTION_KEYS.map(direction => {
      if (!Array.isArray(decision[direction]) || !decision[direction].length) {
        throw new Error(`Way da verificare: ${crossing.slug} ${direction}`);
      }
      try {
        return [direction, buildDirection(snapshot, decision[direction], direction === 'toSwitzerland')];
      } catch (error) {
        throw new Error(`${crossing.slug} ${direction}: ${error.message}`, { cause: error });
      }
    }));
    return [crossing.slug, { status: 'verified', ...common, ...directions }];
  }));
  return {
    source: {
      attribution: '© OpenStreetMap contributors',
      licence: 'ODbL-1.0',
      attributionUrl: 'https://www.openstreetmap.org/copyright',
      extractUrl: 'https://planet.osm.ch/switzerland-padded.osm.pbf',
      timestamp: snapshot.timestamp,
      sha256: snapshot.sha256,
      boundaryRelation: { id: 51701, version: snapshot.relationVersion },
    },
    records,
  };
}

async function main(args) {
  const { borderCrossings } = await import('../data/borderCrossings.ts');
  const { slugifyCrossingName } = await import('../services/borderCrossingSlug.ts');
  const catalogue = borderCrossings.map(({ canton, name, lat, lng, type, waitSource, trafficLevel }) => ({
    canton, name, lat, lng, type, waitSource, trafficLevel, slug: slugifyCrossingName(name),
  }));
  if (args.length === 1 && args[0] === '--catalogue') {
    console.log(JSON.stringify(catalogue));
    return;
  }
  const check = args[0] === '--check';
  const [snapshotPath, reviewPath, target] = check ? args.slice(1) : args;
  if (!snapshotPath || !reviewPath || !target || args.length !== (check ? 4 : 3)) {
    throw new Error('Uso: node scripts/build-border-routing-geometry.mjs [--check] <snapshot.json.gz> <review.json> <output.json>');
  }
  const snapshot = JSON.parse(gunzipSync(readFileSync(snapshotPath)));
  const selection = JSON.parse(readFileSync(reviewPath, 'utf8'));
  const dataset = buildRoutingDataset(catalogue, snapshot, selection);
  const json = `${JSON.stringify(dataset, null, 2)}\n`;
  if (check) {
    if (readFileSync(target, 'utf8') !== json) throw new Error('Il dataset tracciato differisce dal replay');
  } else {
    writeFileSync(target, json);
  }
  const verified = Object.values(dataset.records).filter(record => record.status === 'verified').length;
  console.log(`${verified} geometrie verificate, ${catalogue.length - verified} eccezioni su ${catalogue.length} valichi`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(process.argv.slice(2));
}
