import { describe, expect, it } from 'vitest';

import { buildStationSlug as buildStationSlugTs } from '../build-plugins/fuelDailyData';
import { collectSwissStationContexts } from '../build-plugins/fuelDailyPagesPlugin';
import { buildDataset } from '../scripts/generate-fuel-prices-dataset.mjs';
import { buildStationSlug } from '../scripts/lib/fuel-station-slug.mjs';
import { assignSwissStationRoutes, recordSwissStationRoutes } from '../scripts/lib/fuel-swiss-station-routes.mjs';

const station = (id: string, houseNumber: number, over: Record<string, unknown> = {}) => ({
  id,
  name: 'Eni',
  brand: 'Eni',
  address: `Via Inventata ${houseNumber}, 6900 Lugano`,
  lat: 46.0,
  lng: 8.95,
  sp95PriceChf: 1.8,
  dieselPriceChf: 1.9,
  dieselSource: 'api',
  ...over,
});
const outdated = (id: string, houseNumber: number) => station(id, houseNumber, {
  sp95PriceChf: null,
  dieselPriceChf: null,
  dieselSource: 'unknown',
  lastKnownPrices: { sp95: { priceChf: 1.7, updatedAt: null } },
});
const slugs = (stations: ReturnType<typeof station>[], recorded = {}) =>
  Object.fromEntries(assignSwissStationRoutes(stations, recorded).map(({ station: s, zone, slug }) => [s.id, `${zone}/${slug}`]));

const national = (stations: ReturnType<typeof station>[], previousNational: unknown = null) => buildDataset({
  municipalities: [],
  italyExtractedAt: null,
  swissStations: [],
  nationalSwissStations: stations,
  italyByMunicipality: new Map(),
  previousNational,
  exchangeRate: { chfPerEur: 0.94, eurPerChf: 1.06 },
} as unknown as Parameters<typeof buildDataset>[0]).national;

describe('address of a Ticino station page', () => {
  it('numbers namesakes in list order when nothing is recorded, inside their own zone', () => {
    expect(slugs([station('a', 1), station('b', 2), station('c', 3, { address: 'Via Inventata 3, 6600 Locarno' })])).toEqual({
      a: 'lugano/eni-via-inventata', b: 'lugano/eni-via-inventata-2', c: 'locarno/eni-via-inventata',
    });
  });

  it('gives no page to a station never priced, or priced only by our own estimate', () => {
    const never = station('a', 1, { sp95PriceChf: null, dieselPriceChf: null });
    const estimated = station('b', 2, { sp95PriceChf: null, dieselSource: 'derived' });
    expect(slugs([never, estimated, station('c', 3)])).toEqual({ c: 'lugano/eni-via-inventata' });
  });

  it('leaves a published address to its station when a namesake that sorts first comes back', () => {
    const published = recordSwissStationRoutes([station('b', 2), station('c', 3)]);
    expect(slugs([outdated('a', 1), station('b', 2), station('c', 3)], published)).toEqual({
      a: 'lugano/eni-via-inventata-3', b: 'lugano/eni-via-inventata', c: 'lugano/eni-via-inventata-2',
    });
  });

  it('gives a new station with the same name the next free address and moves nobody', () => {
    const published = recordSwissStationRoutes([station('b', 2), station('c', 3)]);
    // Listed first and unknown to the record: the case that used to push the others along.
    expect(slugs([station('new', 1), station('b', 2), station('c', 3)], published)).toEqual({
      new: 'lugano/eni-via-inventata-3', b: 'lugano/eni-via-inventata', c: 'lugano/eni-via-inventata-2',
    });
  });

  it('remembers an address cut at 80 characters right after a word', () => {
    // «eni-» + 75 characters: the hyphen of the next word falls on position 80.
    const address = `${'x'.repeat(75)} Inventata, 6900 Lugano`;
    const long = station('a', 1, { address });
    const published = recordSwissStationRoutes([long]);
    expect(Object.keys(published)).toEqual([`lugano/eni-${'x'.repeat(75)}`]);
    // A new namesake listed first does not take it over.
    const namesake = station('new', 2, { name: 'Altra stazione', address });
    expect(slugs([namesake, long], published).a).toBe(`lugano/eni-${'x'.repeat(75)}`);
    expect(buildStationSlugTs(long)).toBe(buildStationSlug(long));
    expect(buildStationSlugTs(long).endsWith('-')).toBe(false);
  });

  it('does not depend on the order of the list once recorded', () => {
    const list = [station('a', 1), station('b', 2), station('c', 3), outdated('d', 4)];
    const published = recordSwissStationRoutes(list);
    const expected = slugs(list, published);
    expect(new Set(Object.values(expected)).size).toBe(4);
    expect(slugs([...list].reverse(), published)).toEqual(expected);
    expect(slugs([list[2], list[0], list[3], list[1]], published)).toEqual(expected);
  });

  it('keeps the address of a missing station for its return', () => {
    const published = recordSwissStationRoutes([station('a', 1), station('b', 2)]);
    const without = recordSwissStationRoutes([station('b', 2), station('c', 3)], published);
    expect(without['lugano/eni-via-inventata']).toMatchObject({ id: 'a' });
    expect(slugs([station('a', 1), station('b', 2), station('c', 3)], without)).toEqual({
      a: 'lugano/eni-via-inventata', b: 'lugano/eni-via-inventata-2', c: 'lugano/eni-via-inventata-3',
    });
  });

  it('follows the station when the provider changes its id, or its name', () => {
    const published = recordSwissStationRoutes([station('a', 1), station('b', 2)]);
    expect(slugs([station('b', 2), station('z', 1)], published)).toEqual({
      z: 'lugano/eni-via-inventata', b: 'lugano/eni-via-inventata-2',
    });
    expect(slugs([station('b', 2, { name: 'Altra insegna', brand: 'Altra insegna' })], published)).toEqual({
      b: 'lugano/eni-via-inventata-2',
    });
  });

  it('never moves a station into another zone with its old address', () => {
    const published = recordSwissStationRoutes([station('a', 1)]);
    expect(slugs([station('a', 1, { address: 'Via Inventata 1, 6600 Locarno' })], published)).toEqual({
      a: 'locarno/eni-via-inventata',
    });
  });

  it('is written with the dataset, starting from the addresses of a snapshot that had no record', () => {
    const before = [station('b', 2), station('c', 3)];
    const first = national([outdated('a', 1), ...before], { stations: before });
    expect(first.stationRoutes).toMatchObject({
      'lugano/eni-via-inventata': { id: 'b' },
      'lugano/eni-via-inventata-2': { id: 'c' },
      'lugano/eni-via-inventata-3': { id: 'a' },
    });
    // Next run: `b` disappears, and nobody inherits its address.
    expect(national([outdated('a', 1), station('c', 3)], first).stationRoutes).toEqual(first.stationRoutes);
  });

  it('is what the build publishes', () => {
    const before = [station('b', 2), station('c', 3)];
    const dataset = { municipalities: [], national: national([outdated('a', 1), ...before], { stations: before }) };
    const contexts = collectSwissStationContexts(dataset as unknown as Parameters<typeof collectSwissStationContexts>[0]);
    expect(Object.fromEntries(contexts.map((c) => [c.station.id, c.slug]))).toEqual({
      a: 'eni-via-inventata-3', b: 'eni-via-inventata', c: 'eni-via-inventata-2',
    });
  });
});
