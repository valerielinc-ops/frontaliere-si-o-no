import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSwissStopIndex, eventArrival, renderEventArrival, type SwissStop } from '../build-plugins/shared/eventArrival';
import { lv95ToWgs84, parseStops } from '../scripts/generate-swiss-stops.mjs';

const dataset = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../data/swiss-stops.json'), 'utf8')) as { stops: SwissStop[] };
const index = buildSwissStopIndex(dataset.stops);
const LUGANO_STATION = { lat: 46.0055, lng: 8.947 };
const LOCALES = ['it', 'en', 'de', 'fr'] as const;

describe('event arrival facts', () => {
  it('finds the stop next to an event with a street address', () => {
    const { stop, crossing } = eventArrival({ geo: LUGANO_STATION, canton: 'TI', comune: 'Lugano', address: { street: 'Piazzale della Stazione' } }, index);
    expect(stop?.name).toMatch(/^Lugano/);
    expect(stop?.metres).toBeLessThanOrEqual(100);
    expect(crossing?.slug).toBeTruthy();
  });

  it('trusts the point of a named venue, not the centre of a town', () => {
    const at = (venue: string | undefined, comune: string, canton: string, geo = LUGANO_STATION) => eventArrival({ geo, venue, comune, canton }, index).stop;
    expect(at('LAC', 'Lugano', 'TI')).toBeDefined();
    expect(at('Lugano', 'Lugano', 'TI')).toBeUndefined();
    expect(at(undefined, 'Lugano', 'TI')).toBeUndefined();
    const centres: [string, string, string][] = [
      ['Zurigo', 'Zürich', 'ZH'], ['Geneva', 'Genève', 'GE'], ['Sion / Sitten', 'Sion', 'VS'], ['Altdorf', 'Altdorf (UR)', 'UR'], ['4915 St. Urban', '', 'LU'],
    ];
    for (const [venue, comune, canton] of centres) expect(at(venue, comune, canton), venue).toBeUndefined();
  });

  it('says nothing beyond one kilometre from a stop and thirty from a crossing', () => {
    const street = { street: 'Via Prova 1' };
    const stops = buildSwissStopIndex([['Vicina', 46.9535, 7.44], ['Lontana', 46.97, 7.44]]);
    const bern = { lat: 46.948, lng: 7.44 };
    expect(eventArrival({ geo: bern, address: street }, stops)).toEqual({ stop: { name: 'Vicina', metres: 600 } });
    expect(eventArrival({ geo: { lat: 46.94, lng: 7.44 }, address: street }, stops)).toEqual({});
    expect(eventArrival({ address: street }, stops)).toEqual({});
  });

  it('does not send people to a crossing on the other shore of a lake', () => {
    const crossing = (lat: number, lng: number) => eventArrival({ geo: { lat, lng } }, buildSwissStopIndex([])).crossing?.name;
    expect(crossing(46.169, 8.795)).toBe('Piaggio Valmara (Cannobio-Brissago)'); // Locarno
    expect(crossing(46.143, 8.843)).toMatch(/Indemini|Dirinella/); // Vira Gambarogno, already on that shore
    expect(crossing(46.5197, 6.6323)).toMatch(/^Vallorbe/); // Lausanne
    expect(crossing(46.46, 6.843)).toBe('Saint-Gingolph'); // Vevey: round the end of the lake it is still the nearest
    expect(crossing(46.213, 6.15)).toMatch(/Vallard|Ferney|Moillesulaz/); // Geneva, by the bridge
  });

  it('finds the nearest stop across the edge of a grid cell', () => {
    const stops = buildSwissStopIndex([['Stessa cella', 46.9505, 7.4401], ['Oltre il bordo', 46.9399, 7.4399]]);
    expect(eventArrival({ geo: { lat: 46.9401, lng: 7.4401 }, address: { street: 'Via Prova 1' } }, stops).stop?.name).toBe('Oltre il bordo');
  });

  it('writes both sentences in every language, with the source the licence asks for', () => {
    const arrival = { stop: { name: 'Lugano <Centro>', metres: 150 }, crossing: { name: 'Ponte Tresa', km: 7, slug: 'ponte-tresa' as const } };
    for (const locale of LOCALES) {
      const html = renderEventArrival(arrival, locale);
      expect(html).toContain('Lugano &lt;Centro&gt;');
      expect(html).toContain(`href="https://opendata.swiss/${locale}/dataset/haltestellen-des-offentlichen-verkehrs"`);
      expect(html).toMatch(/href="\/[^"]*ponte-tresa\/[^"]*\/"/);
      expect(html).not.toMatch(/undefined|\.\.| {2}/);
      expect(renderEventArrival({ crossing: { name: 'Camedo', km: 0 } }, locale)).toMatch(/1 km/);
      expect(renderEventArrival({}, locale)).toBe('');
    }
    expect(renderEventArrival(arrival, 'it')).toContain('Fermata più vicina: Lugano &lt;Centro&gt;, a circa 150 metri in linea d’aria (fonte:');
  });
});

describe('swiss stops file', () => {
  it('covers the country', () => {
    expect(dataset.stops.length).toBeGreaterThan(25_000);
  });

  it('converts Swiss coordinates and keeps only stops in service', () => {
    // Expected values from geodesy.geo.admin.ch/reframe, the official converter.
    const { lat, lng } = lv95ToWgs84(2_700_000, 1_100_000);
    expect(lat).toBeCloseTo(46.04413, 4);
    expect(lng).toBeCloseTo(8.73050, 4);
    const head = 'Name,Betriebspunkttyp_Bezeichnung,Verkehrsmittel_Bezeichnung,Gueltigkeit_EndeGueltigkeit,E,N';
    const rows = [
      '"Lugano, Centro",Haltestelle,Bus,,2717261,1096067', 'Chiusa,Haltestelle,Bus,20261231,2717261,1096067',
      'Molo,Haltestelle,Schiff,,2717261,1096067', 'Bivio,Spurwechsel,,,2717261,1096067',
    ];
    expect(parseStops(`\uFEFF${head}\r\n${rows.join('\r\n')}\r\n`)).toEqual([['Lugano, Centro', 46.00598, 8.95245]]);
    expect(() => parseStops('Nome,E,N\nLugano,1,2')).toThrow(/CSV column missing/);
  });
});
