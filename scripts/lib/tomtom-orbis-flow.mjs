import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'

const FLOW_LAYER = 'Traffic flow'
const MAX_DISTANCE_M = 8
const MIN_DISTANCE_EACH_SIDE_M = 20
const SAMPLE_STEP_M = 4
const METRES_PER_DEGREE = 111_195

/**
 * Decode the Orbis v1 vector flow layer in memory. Tile coordinates are XYZ.
 * An empty protobuf is a valid empty vector tile.
 * @param {Uint8Array | ArrayBuffer | null | undefined} bytes
 * @param {{ x: number, y: number, z: number }} tile
 */
export function decodeTomtomOrbisFlowTile(bytes, { x, y, z }) {
  if (bytes == null) return { status: 'missing-tile', features: [] }
  if (!Number.isInteger(z) || z < 0 || z > 22 || [x, y].some(
    (index) => !Number.isInteger(index) || index < 0 || index >= 2 ** z,
  )) {
    throw new RangeError('Invalid Orbis flow tile coordinates')
  }

  try {
    const reader = new PbfReader(bytes)
    const { layers } = new VectorTile(reader)
    if (reader.pos !== reader.length) throw new Error('Invalid vector tile length')

    const flow = layers[FLOW_LAYER]
    if (!flow) return { status: 'empty-tile', features: [] }
    if (!Number.isSafeInteger(flow.extent) || flow.extent <= 0) {
      throw new Error('Invalid flow layer extent')
    }

    const features = []
    for (let index = 0; index < flow.length; index += 1) {
      const feature = flow.feature(index)
      if (feature.type !== 2) throw new Error('Expected a flow line')
      const lines = feature.loadGeometry()
      if (reader.pos > reader.length || !lines.length || lines.some((line) => line.length < 2)) {
        throw new Error('Invalid flow line geometry')
      }
      const size = flow.extent * 2 ** z
      const coordinates = lines.map((line) => line.map((point) => {
        const worldX = (point.x + flow.extent * x) / size
        const worldY = (point.y + flow.extent * y) / size
        return [worldX * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * worldY))) * 180 / Math.PI]
      }))

      const properties = feature.properties
      const speed = properties.relative_speed
      const closed = properties.road_closure
      const validSpeed = typeof speed === 'number' && speed >= 0 && speed <= 1
      const validClosure = closed === undefined || typeof closed === 'boolean'

      features.push({
        lines: coordinates,
        clipped: lines.some((line) => line.some((point) => (
          point.x <= 0 || point.y <= 0 || point.x >= flow.extent || point.y >= flow.extent
        ))),
        relativeSpeed: validSpeed ? speed : null,
        roadClosure: closed === true,
        partOfTwoWayRoad: properties.part_of_two_way_road === true,
        validSignal: validClosure && (validSpeed || (speed === undefined && closed === true)),
      })
    }
    return { status: 'decoded', features }
  } catch {
    return { status: 'corrupt-tile', features: [] }
  }
}

function makeSegments(points) {
  const segments = []
  let along = 0
  for (let i = 1; i < points.length; i += 1) {
    const [x, y] = points[i - 1]
    const dx = points[i][0] - x
    const dy = points[i][1] - y
    const length = Math.hypot(dx, dy)
    if (!length) continue
    segments.push({ x, y, dx, dy, length, along })
    along += length
  }
  return segments
}

function projectToLine([x, y], segments) {
  let best = { distance: Infinity, along: 0 }
  for (const segment of segments) {
    const { x: fromX, y: fromY, dx, dy, length, along } = segment
    const fraction = Math.max(0, Math.min(1, ((x - fromX) * dx + (y - fromY) * dy) / length ** 2))
    const distance = Math.hypot(x - fromX - fraction * dx, y - fromY - fraction * dy)
    if (distance < best.distance) best = { distance, along: along + fraction * length }
  }
  return best
}

function* sampleLine(segments) {
  for (const { x, y, dx, dy, length } of segments) {
    const steps = Math.ceil(length / SAMPLE_STEP_M)
    for (let step = 0; step < steps; step += 1) {
      yield [x + dx * step / steps, y + dy * step / steps]
    }
  }
  const last = segments.at(-1)
  yield [last.x + last.dx, last.y + last.dy]
}

function fitCorridor(segments, corridor) {
  let first
  let previous
  let forward = true
  for (const sample of sampleLine(segments)) {
    const { distance, along } = projectToLine(sample, corridor)
    if (distance > MAX_DISTANCE_M) return null
    if (previous !== undefined && (along < previous - 0.01
      || along - previous > SAMPLE_STEP_M + 2 * MAX_DISTANCE_M)) {
      forward = false
    }
    first ??= along
    previous = along
  }
  return { first, last: previous, forward }
}

/**
 * Attribute a decoded feature only when it fits exactly one reference geometry
 * and progresses across its anchor in order. Pass both directions of the
 * crossing together. A corridor is an ordered, verified reference polyline in WGS84,
 * with a WGS84 anchor on the crossing. This is a local crossing projection.
 * @param {{ lines: number[][][], clipped: boolean, validSignal: boolean,
 * relativeSpeed: number | null, roadClosure: boolean }} feature
 * @param {{ id: string, coordinates: number[][], anchor: number[] }[]} corridors
 */
export function matchTomtomOrbisFlowFeature(feature, corridors) {
  if (corridors.length !== 2 || corridors[0].id === corridors[1].id) {
    return { status: 'ambiguous', reason: 'missing-reference-direction' }
  }
  if (feature.clipped || feature.lines.length !== 1) {
    return { status: 'ambiguous', reason: 'incomplete-geometry' }
  }
  const line = feature.lines[0]
  const [originLon, originLat] = line[0]
  const longitudeScale = METRES_PER_DEGREE * Math.cos(originLat * Math.PI / 180)
  const toMetres = ([lon, lat]) => [(lon - originLon) * longitudeScale, (lat - originLat) * METRES_PER_DEGREE]
  const segments = makeSegments(line.map(toMetres))
  if (!segments.length) return { status: 'ambiguous', reason: 'incomplete-geometry' }

  const candidates = []
  for (const corridor of corridors) {
    const reference = makeSegments(corridor.coordinates.map(toMetres))
    const anchor = projectToLine(toMetres(corridor.anchor), reference)
    if (!(anchor.distance <= MAX_DISTANCE_M)) {
      return { status: 'ambiguous', reason: 'missing-reference-direction' }
    }
    const fit = fitCorridor(segments, reference)
    if (fit) candidates.push({ corridor, anchor, fit })
  }
  if (candidates.length === 0) return { status: 'unmatched' }
  // Both directions on the same geometry are competing evidence, even when
  // the encoded line runs in the same order as one of them.
  if (candidates.length > 1) return { status: 'ambiguous', reason: 'competing-corridors' }

  const [{ corridor, anchor, fit }] = candidates
  if (!fit.forward
    || fit.first > anchor.along - MIN_DISTANCE_EACH_SIDE_M
    || fit.last < anchor.along + MIN_DISTANCE_EACH_SIDE_M) {
    return { status: 'ambiguous', reason: 'insufficient-direction-evidence' }
  }

  if (!feature.validSignal) return { status: 'invalid-signal', corridorId: corridor.id }
  return {
    status: 'matched',
    corridorId: corridor.id,
    relativeSpeed: feature.relativeSpeed,
    roadClosure: feature.roadClosure,
  }
}
