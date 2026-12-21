import { PbfWriter } from 'pbf'
import { describe, expect, it } from 'vitest'
import {
  decodeTomtomOrbisFlowTile,
  matchTomtomOrbisFlowFeature,
} from '../scripts/lib/tomtom-orbis-flow.mjs'

const TILE = { x: 68_756, y: 46_775, z: 17 }
const EXTENT = 4096
type GridPoint = [number, number]
type Properties = Record<string, boolean | number | string>
type FixtureFeature = { lines: GridPoint[][]; properties: Properties }

function flowTile(features: FixtureFeature[], layerName = 'Traffic flow') {
  const writer = new PbfWriter()
  writer.writeMessage(3, (_, layer) => {
    layer.writeStringField(1, layerName)
    layer.writeVarintField(5, EXTENT)
    layer.writeVarintField(15, 2)
    const keys = [...new Set(features.flatMap(({ properties }) => Object.keys(properties)))]
    keys.forEach((key) => layer.writeStringField(3, key))
    let valueIndex = 0
    for (const feature of features) {
      const tags = Object.entries(feature.properties).flatMap(([key, value]) => {
        layer.writeMessage(4, (item, field) => {
          if (typeof item === 'boolean') field.writeBooleanField(7, item)
          if (typeof item === 'number') field.writeDoubleField(3, item)
          if (typeof item === 'string') field.writeStringField(1, item)
        }, value)
        return [keys.indexOf(key), valueIndex++]
      })
      layer.writeMessage(2, (_, item) => {
        item.writePackedVarint(2, tags)
        item.writeVarintField(3, 2)
        let previousX = 0
        let previousY = 0
        const commands = feature.lines.flatMap(([first, ...rest]) => {
          const delta = ([x, y]: GridPoint) => {
            const dx = x - previousX
            const dy = y - previousY
            previousX = x
            previousY = y
            return [dx < 0 ? -2 * dx - 1 : 2 * dx, dy < 0 ? -2 * dy - 1 : 2 * dy]
          }
          return [9, ...delta(first), 8 * rest.length + 2, ...rest.flatMap(delta)]
        })
        item.writePackedVarint(4, commands)
      }, null)
    }
  }, null)
  return writer.finish()
}

function referencePoint([gridX, gridY]: GridPoint) {
  const worldSize = 2 ** TILE.z
  const lon = (TILE.x + gridX / EXTENT) * 360 / worldSize - 180
  const webMercatorY = Math.PI * (1 - 2 * (TILE.y + gridY / EXTENT) / worldSize)
  const lat = 360 / Math.PI * Math.atan(Math.exp(webMercatorY)) - 90
  return [lon, lat]
}

const northbound: GridPoint[] = [[1700, 3500], [1700, 2000], [1750, 650]]
const southbound: GridPoint[] = [[2400, 650], [2400, 2000], [2450, 3500]]
const corridors = [
  { id: 'northbound', coordinates: northbound.map(referencePoint), anchor: referencePoint(northbound[1]) },
  { id: 'southbound', coordinates: southbound.map(referencePoint), anchor: referencePoint(southbound[1]) },
]

function decode(features: FixtureFeature[]) {
  return decodeTomtomOrbisFlowTile(flowTile(features), TILE)
}

describe('Orbis v1 offline flow pilot', () => {
  it('attributes both distinct directions and separates zero speed from closure', () => {
    const tile = decode([
      { lines: [northbound], properties: { relative_speed: 0, part_of_two_way_road: true } },
      { lines: [southbound], properties: { road_closure: true } },
    ])

    expect(tile.status).toBe('decoded')
    expect(tile.features.map((feature) => matchTomtomOrbisFlowFeature(feature, corridors))).toEqual([
      { status: 'matched', corridorId: 'northbound', relativeSpeed: 0, roadClosure: false },
      { status: 'matched', corridorId: 'southbound', relativeSpeed: null, roadClosure: true },
    ])
    expect(tile.features[0].partOfTwoWayRoad).toBe(true)
  })

  it('rejects coincident opposing references even with an ordered line and a two-way tag', () => {
    const coincident = [
      corridors[0],
      { ...corridors[1], coordinates: [...corridors[0].coordinates].reverse(), anchor: corridors[0].anchor },
    ]
    const tile = decode([{ lines: [northbound], properties: { relative_speed: 0.5, part_of_two_way_road: true } }])

    expect(matchTomtomOrbisFlowFeature(tile.features[0], coincident))
      .toEqual({ status: 'ambiguous', reason: 'competing-corridors' })
    expect(matchTomtomOrbisFlowFeature(tile.features[0], corridors.slice(0, 1)))
      .toEqual({ status: 'ambiguous', reason: 'missing-reference-direction' })
  })

  it.each<{ name: string; lines: GridPoint[][]; reason: string }>([
    { name: 'clipped at the tile boundary', lines: [[[1700, 4096], ...northbound]], reason: 'incomplete-geometry' },
    { name: 'multipart', lines: [northbound.slice(0, 2), northbound.slice(1)], reason: 'incomplete-geometry' },
    { name: 'only one side of the anchor', lines: [northbound.slice(0, 2)], reason: 'insufficient-direction-evidence' },
    { name: 'too little distance across the anchor', lines: [[[1700, 2050], [1700, 1950]]], reason: 'insufficient-direction-evidence' },
    { name: 'opposite order', lines: [[...northbound].reverse()], reason: 'insufficient-direction-evidence' },
  ])('preserves ambiguity when geometry is $name', ({ lines, reason }) => {
    const tile = decode([{ lines, properties: { relative_speed: 0.5 } }])

    expect(matchTomtomOrbisFlowFeature(tile.features[0], corridors)).toEqual({ status: 'ambiguous', reason })
  })

  it('rejects a line whose endpoints fit but whose interior leaves the reference', () => {
    const tile = decode([{
      lines: [[northbound[0], [2000, 2000], northbound[2]]],
      properties: { relative_speed: 0.5 },
    }])

    expect(matchTomtomOrbisFlowFeature(tile.features[0], corridors)).toEqual({ status: 'unmatched' })
  })

  it.each<Properties>([
    {},
    { relative_speed: 1.1 },
    { relative_speed: '0' },
    { relative_speed: 0.7, road_closure: 'true' },
  ])('preserves geometry attribution without promoting invalid signal %j', (properties) => {
    const tile = decode([{ lines: [northbound], properties }])

    expect(matchTomtomOrbisFlowFeature(tile.features[0], corridors))
      .toEqual({ status: 'invalid-signal', corridorId: 'northbound' })
  })

  it('distinguishes missing, empty and corrupt tiles', () => {
    const valid = flowTile([{ lines: [northbound], properties: { relative_speed: 0 } }])
    const otherLayer = flowTile([{ lines: [northbound], properties: {} }], 'Traffic incidents')
    const corruptLength = Uint8Array.from([0x1a, 0x10, 0x0a, 0x0c, 0x54])

    expect(decodeTomtomOrbisFlowTile(null, TILE)).toEqual({ status: 'missing-tile', features: [] })
    expect(decodeTomtomOrbisFlowTile(new Uint8Array(), TILE)).toEqual({ status: 'empty-tile', features: [] })
    expect(decodeTomtomOrbisFlowTile(otherLayer, TILE)).toEqual({ status: 'empty-tile', features: [] })
    expect(decodeTomtomOrbisFlowTile(valid.subarray(0, -1), TILE)).toEqual({ status: 'corrupt-tile', features: [] })
    expect(decodeTomtomOrbisFlowTile(corruptLength, TILE)).toEqual({ status: 'corrupt-tile', features: [] })
  })
})
