import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildDirection, buildRoutingDataset } from '../scripts/build-border-routing-geometry.mjs';
import { borderCrossings } from '../data/borderCrossings';
import { BORDER_CROSSINGS } from '../functions/src/borderCrossingsData.js';
import { slugifyCrossingName } from '../services/borderCrossingSlug';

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


function roundaboutFixture() {
  return {
    ...fixture(),
    roads: {
      21: [1, { highway: 'primary' }, [1, 202], [[8.5, 45.975], [8.5, 45.994]]],
      22: [4, { highway: 'primary', junction: 'roundabout' }, [200, 201, 202, 203, 200],
        [[8.5, 45.996], [8.498, 45.995], [8.5, 45.994], [8.502, 45.995], [8.5, 45.996]]],
      23: [1, { highway: 'primary' }, [200, 204], [[8.5, 45.996], [8.5, 46.015]]],
    },
  };
}

describe('Archi delle rotatorie', () => {
  const chain = [[21, 1], [22, 1, 202, 200], [23, 1]];

  it('segue l’ordine dei nodi anche attraversando l’inizio dell’anello', () => {
    expect(buildDirection(roundaboutFixture(), chain, true)).toMatchObject({
      border: [8.5, 46],
      ways: [
        { id: 21, version: 1, orientation: 1 },
        { id: 22, version: 4, orientation: 1, entryNode: 202, exitNode: 200 },
        { id: 23, version: 1, orientation: 1 },
      ],
    });
  });

  it('rifiuta il senso vietato e un ingresso fuori connessione', () => {
    const snapshot = roundaboutFixture();
    expect(() => buildDirection(snapshot, [[21, 1], [22, -1, 202, 200], [23, 1]], true)).toThrow('Senso o accesso');
    expect(() => buildDirection(snapshot, [[21, 1], [22, 1, 201, 200], [23, 1]], true)).toThrow('non connessa');
  });

  it('controlla le barriere sui nodi attraversati e le restrizioni via-way', () => {
    const snapshot = roundaboutFixture();
    expect(() => buildDirection({ ...snapshot, barriers: { 203: { barrier: 'bollard' } } }, chain, true))
      .toThrow('Accesso auto da verificare al nodo 203');
    expect(() => buildDirection({ ...snapshot, restrictions: [
      [41, { restriction: 'no_right_turn' }, [['w', 21, 'from'], ['w', 22, 'via'], ['w', 23, 'to']]],
    ] }, chain, true)).toThrow('Restrizione via-way 41');
  });
});

describe('Identità geografica del catalogo', () => {
  const reference = { slug: 'un-valico', canton: 'TI', lat: 46, lng: 8.5 };
  const selected = { evidence: 'Way dei due sensi nel valico sintetico', manualReview: true,
    toSwitzerland: [[101, 1]], fromSwitzerland: [[102, 1]] };

  it('rifiuta una coppia altrimenti valida assegnata al valico sbagliato', () => {
    const selection = { [reference.slug]: selected };
    expect(buildRoutingDataset([reference], fixture(), selection).records[reference.slug])
      .toMatchObject({ status: 'verified', method: 'manual' });
    expect(() => buildRoutingDataset([{ ...reference, lng: 8.52 }], fixture(), selection))
      .toThrow('Punto di confine incoerente');
  });

  it('rifiuta due checkpoint di confine troppo lontani tra loro', () => {
    const snapshot = fixture();
    snapshot.roads[102][3] = [[8.502, 46.015], [8.502, 46], [8.502, 45.985]];
    expect(() => buildRoutingDataset([reference], snapshot, { [reference.slug]: selected }))
      .toThrow('Punto di confine incoerente');
  });

  it('richiede il nome OSM esatto per un abbinamento algoritmico', () => {
    const snapshot = fixture();
    Object.assign(snapshot.roads[101][1], { name: 'Via del Confine' });
    Object.assign(snapshot.roads[102][1], { name: 'Via del Confine' });
    const crossing = { ...reference, canton: 'GR', name: 'Borgo – Paese, Via del Confine' };
    const review = { [reference.slug]: { ...selected, manualReview: false, identityWays: [101, 102] } };
    expect(buildRoutingDataset([crossing], snapshot, review).records[reference.slug])
      .toMatchObject({ status: 'verified', method: 'algorithmic' });
    expect(() => buildRoutingDataset([{ ...crossing, name: 'Borgo – Paese, Via del Ponte' }], snapshot, review))
      .toThrow('Nome OSM non corroborato');
  });

  it('distingue i candidati e li mantiene privi di coordinate', () => {
    const decision = { evidence: 'Way trovate, identità da verificare', reason: 'da-verificare',
      manualReview: true, candidate: true };
    expect(buildRoutingDataset([reference], fixture(), { [reference.slug]: decision }).records[reference.slug])
      .toEqual({ status: 'candidate', reason: 'da-verificare', evidence: decision.evidence, manualReview: true });
  });
});

it('riproduce il dataset V4 dai soli dati OSM archiviati e dalle decisioni', () => {
  const snapshot = JSON.parse(gunzipSync(readFileSync(new URL(
    './fixtures/border-routing-geometry-v4.osm.json.gz', import.meta.url,
  ))).toString('utf8'));
  const review = JSON.parse(readFileSync(new URL('../data/border-routing-geometry-review.json', import.meta.url), 'utf8'));
  const expected = readFileSync(new URL('../data/border-routing-geometry.json', import.meta.url), 'utf8');
  const catalogue = borderCrossings.map(({ name, canton, lng, lat }) => ({ slug: slugifyCrossingName(name), name, canton, lng, lat }));
  const dataset = buildRoutingDataset(catalogue, snapshot, review);
  expect(dataset.source).toMatchObject({
    attribution: snapshot.attribution, licence: 'ODbL-1.0', attributionUrl: snapshot.attributionUrl,
  });
  expect(`${JSON.stringify(dataset, null, 2)}\n`).toBe(expected);
  const rows = Object.values(dataset.records);
  expect(rows.filter(row => row.status === 'verified' && row.method === 'manual')).toHaveLength(35);
  expect(rows.filter(row => row.status === 'verified' && row.method === 'algorithmic')).toHaveLength(8);
  expect(rows.filter(row => row.status === 'candidate')).toHaveLength(4);
  expect(rows.filter(row => row.status === 'unavailable')).toHaveLength(113);
  expect(rows.filter(row => row.manualReview)).toHaveLength(50);
  expect(catalogue.filter(crossing => crossing.canton === 'TI' && dataset.records[crossing.slug].manualReview))
    .toHaveLength(26);

  const schaffhausen = [
    {
      slug: 'hilzingen-thayngen-schlattergasse',
      border: [8.7015234, 47.7604957],
      crossingWay: { id: 271083790, version: 5, orientation: 1 },
      identityWay: { id: 987350010, version: 4 },
    },
    {
      slug: 'hilzingen-thayngen-barzheimer-strasse',
      border: [8.7118048, 47.7647848],
      crossingWay: { id: 87215872, version: 11, orientation: -1 },
      identityWay: { id: 112569264, version: 4 },
    },
  ];
  for (const { slug, border, crossingWay, identityWay } of schaffhausen) {
    const row = dataset.records[slug];
    expect(row).toMatchObject({ status: 'verified', method: 'algorithmic' });
    expect(review[slug].identityWays).toEqual([identityWay.id]);
    expect(row.toSwitzerland).toMatchObject({ border, distanceMeters: 1000, boundaryWays: [70039687] });
    expect(row.fromSwitzerland).toMatchObject({ border, distanceMeters: 1000, boundaryWays: [70039687] });
    expect(row.toSwitzerland.origin).toEqual(row.fromSwitzerland.destination);
    expect(row.toSwitzerland.destination).toEqual(row.fromSwitzerland.origin);
    expect(row.toSwitzerland.ways).toContainEqual(crossingWay);
    expect(row.fromSwitzerland.ways).toContainEqual({ ...crossingWay, orientation: -crossingWay.orientation });
    expect(row.toSwitzerland.ways).toContainEqual(expect.objectContaining(identityWay));
    expect(row.fromSwitzerland.ways).toContainEqual(expect.objectContaining(identityWay));
  }
  const konstanzSlug = 'konstanz-tagerwilen-autostrada-b33n-a7';
  const konstanz = dataset.records[konstanzSlug];
  expect(konstanz).toMatchObject({ status: 'verified', method: 'manual', manualReview: true });
  expect(konstanz.fromSwitzerland).toMatchObject({
    border: [9.1614531, 47.6617658], distanceMeters: 1000, boundaryWays: [124053341],
  });
  expect(konstanz.toSwitzerland).toMatchObject({
    border: [9.1612679, 47.661879], distanceMeters: 1000, boundaryWays: [124053341],
  });
  const fromWays = konstanz.fromSwitzerland.ways;
  const toWays = konstanz.toSwitzerland.ways;
  expect(fromWays).toContainEqual({ id: 63904479, version: 11, orientation: 1 });
  expect(toWays).toContainEqual({ id: 27158313, version: 28, orientation: 1 });
  expect(snapshot.roads[63904479][1].ref).toBe('A7');
  expect(snapshot.roads[27158313][1].ref).toBe('A7');
  for (const [ways, ids] of [[fromWays, [63904479, 29452141]], [toWays, [56924095, 27158313]]] as const) {
    const offset = ways.findIndex(way => way.id === ids[0]);
    expect(ways.slice(offset, offset + 2).map(way => way.id)).toEqual(ids);
  }
  expect(snapshot.roads[29452141][1].ref).toBe('B 33n');
  expect(snapshot.roads[56924095][1].ref).toBe('B 33n');

  const northEntry = fromWays.findIndex(way => way.id === 705115334);
  expect(fromWays.slice(northEntry, northEntry + 4).map(way => way.id))
    .toEqual([705115334, 1441519616, 1441519615, 1441519617]);
  expect(snapshot.roads[705115334][2].at(-1)).toBe(1507925865);
  expect(snapshot.roads[1441519616][2][0]).toBe(1507925865);
  const southEntry = toWays.findIndex(way => way.id === 705115335);
  expect(toWays.slice(southEntry, southEntry + 3)).toEqual([
    expect.objectContaining({ id: 705115335, version: 5, orientation: 1 }),
    { id: 137477249, version: 18, orientation: 1, entryNode: 1507925901, exitNode: 1507925870 },
    expect.objectContaining({ id: 137477250, orientation: 1 }),
  ]);
  expect(snapshot.roads[705115335][2].at(-1)).toBe(1507925901);
  expect(snapshot.roads[137477249][2].indexOf(1507925901)).toBeGreaterThan(0);
  expect(snapshot.roads[137477250][2][0]).toBe(1507925870);
  const wrongEntry = review[konstanzSlug].toSwitzerland.map((segment: number[]) =>
    segment[0] === 137477249 ? [137477249, 1] : segment);
  expect(() => buildDirection(snapshot, wrongEntry, true)).toThrow('non connessa');
  for (const direction of [fromWays, toWays]) {
    expect(direction.map(way => way.id)).not.toEqual(expect.arrayContaining([1441519614]));
    expect(direction.map(way => way.id)).not.toEqual(expect.arrayContaining([56924103]));
    expect(direction.map(way => way.id)).not.toEqual(expect.arrayContaining([56924079]));
  }
  expect(dataset.records['konstanz-tagerwilen-gottlieber-strasse'].status).toBe('unavailable');

  const boncourtSlug = 'boncourt-delle';
  const boncourt = dataset.records[boncourtSlug];
  const anchor = { lat: 47.493378, lng: 6.9861002 };
  expect(catalogue.find(crossing => crossing.slug === boncourtSlug)).toMatchObject(anchor);
  expect(BORDER_CROSSINGS.find(crossing => crossing.name === 'Boncourt-Delle (A16)')).toMatchObject(anchor);
  expect(boncourt).toMatchObject({ status: 'verified', method: 'manual', manualReview: true });
  expect(boncourt.fromSwitzerland).toMatchObject({
    border: [anchor.lng, anchor.lat], distanceMeters: 1000, boundaryWays: [124528865],
  });
  expect(boncourt.toSwitzerland).toMatchObject({
    border: [6.9855346, 47.4935339], distanceMeters: 1000, boundaryWays: [124528865],
  });
  for (const [direction, crossing, arc] of [
    [boncourt.fromSwitzerland, [[365649213, 5, 'A16'], [88991101, 15, 'N 19']], [332234601, 332234602]],
    [boncourt.toSwitzerland, [[30822390, 14, 'N 19'], [1267177771, 5, 'A16']], [342211573, 332234599]],
  ] as const) {
    const offset = direction.ways.findIndex(way => way.id === crossing[0][0]);
    expect(direction.ways.slice(offset, offset + 2)).toEqual(
      crossing.map(([id, version]) => ({ id, version, orientation: 1 })),
    );
    for (const [id, , ref] of crossing) expect(snapshot.roads[id][1].ref).toBe(ref);
    expect(direction.ways).toContainEqual({
      id: 30149166, version: 28, orientation: 1, entryNode: arc[0], exitNode: arc[1],
    });
    expect(direction.ways.some(way => way.id === 299872134)).toBe(false);
  }
  expect(snapshot.roads[299872134][1].ref).toBe('6');
  const withoutRoundaboutArc = review[boncourtSlug].fromSwitzerland.map((segment: number[]) =>
    segment[0] === 30149166 ? [30149166, 1] : segment);
  expect(() => buildDirection(snapshot, withoutRoundaboutArc, false)).toThrow('non connessa');

  const blumbergSlug = 'blumberg-bargen-sh-autostrasse-h4';
  const blumberg = dataset.records[blumbergSlug];
  expect(blumberg).toMatchObject({ status: 'verified', method: 'manual', manualReview: true });
  // Carreggiate distinte della Zollstraße fra i nodi 150543810 e 300610672.
  const enteringCustoms = [1445246448, 15219194, 645974819, 645974818, 1445246447];
  const leavingCustoms = [472149487, 1445270296, 645974821, 645974820, 1445270295, 472149488];
  for (const [direction, orientation, customs, otherCustoms] of [
    ['toSwitzerland', 1, enteringCustoms, leavingCustoms],
    ['fromSwitzerland', -1, leavingCustoms, enteringCustoms],
  ] as const) {
    const row = blumberg[direction];
    expect(row).toMatchObject({ border: [8.5756829, 47.8018785], distanceMeters: 1000, boundaryWays: [29412903] });
    const junction = [
      { id: 1445270298, version: 1, orientation },
      { id: 147233735, version: 17, orientation },
    ];
    if (orientation === -1) junction.reverse();
    const crossingOffset = row.ways.findIndex(way => way.id === junction[0].id);
    expect(row.ways.slice(crossingOffset, crossingOffset + 2)).toEqual(junction);
    const ids = row.ways.map(way => way.id);
    const customsOffset = ids.indexOf(customs[0]);
    expect(ids.slice(customsOffset, customsOffset + customs.length)).toEqual(customs);
    expect(ids.filter(id => otherCustoms.includes(id))).toEqual([]);
    expect(row.ways.every(way => ['B 27', 'H4'].includes(snapshot.roads[way.id][1].ref))).toBe(true);
    // Il generatore accetterebbe un giro completo prima del confine: ogni nodo va percorso una volta sola.
    const chainNodes = review[blumbergSlug][direction].flatMap(([id, sense]: [number, 1 | -1], index: number) => {
      const nodes: number[] = sense === 1 ? snapshot.roads[id][2] : snapshot.roads[id][2].toReversed();
      return index ? nodes.slice(1) : nodes;
    });
    expect(chainNodes).toContain(300610672);
    expect(new Set(chainNodes).size).toBe(chainNodes.length);
  }
  expect(snapshot.roads[1445270298][1].ref).toBe('B 27');
  expect(snapshot.roads[147233735][1].ref).toBe('H4');
  expect(snapshot.roads[1445270298][2].at(-1)).toBe(323700452);
  expect(snapshot.roads[147233735][2][0]).toBe(323700452);
  const reversedChain = review[blumbergSlug].fromSwitzerland
    .map(([id, sense]: [number, number]) => [id, -sense]).reverse();
  expect(() => buildDirection(snapshot, reversedChain, true)).toThrow('Senso o accesso auto senza prova');
  expect(dataset.records['blumberg-bargen-sh-alte-bargener-strasse'].status).toBe('unavailable');

  // [slug, way di confine verso CH, way di confine in uscita, membro, strada estera, strada svizzera].
  // Per i valichi con la Germania le strade sono quelle dell'elenco citato in `evidence`, scritte come in OSM.
  // Goumois e Saint-Gingolph si identificano con le dogane OSM che ne portano il nome.
  type CrossingWay = [id: number, version: number, orientation: number];
  const identified: [string, CrossingWay, CrossingWay, number, string[], string[]][] = [
    ['riehen-weil-am-rhein', [219955571, 14, 1], [219955571, 14, -1], 1243841698, ['Hauptstraße'], ['324', 'Weilstrasse']],
    ['inzlingen-riehen', [155642675, 8, 1], [684145682, 3, 1], 124761788, ['K 6331', 'Riehenstraße'], ['323', 'Inzlingerstrasse']],
    ['grenzach-wyhlen-riehen', [569686576, 6, 1], [569686576, 6, -1], 122974618, ['B 34', 'Hörnle'], ['317', 'Grenzacherstrasse']],
    ['hohentengen-am-hochrhein-wasterkingen', [1317669443, 3, 1], [1317669443, 3, -1], 122946465, ['L 161', 'Schaffhauser Straße'], ['Badener Landstrasse']],
    ['klettgau-wil-zh', [623414697, 10, 1], [623414697, 10, -1], 122946484, ['L 164'], ['Bergstrasse']],
    ['dettighofen-rafz', [1484037628, 1, 1], [1484037628, 1, -1], 122944979, ['K 6579'], ['Bergstrasse']],
    ['lottstetten-rafz-schaffhausener-strasse', [11687573, 20, -1], [11687573, 20, 1], 123626449, ['B 27'], ['4', 'Schaffhauserstrasse']],
    ['jestetten-rheinau', [35292231, 13, -1], [35292231, 13, 1], 123623663, ['K 6582'], ['Zollstrasse']],
    ['jestetten-neuhausen-am-rheinfall-zollstrasse', [426662891, 4, 1], [426662891, 4, -1], 1551838680, ['B 27'], ['4', 'Zollstrasse']],
    ['jestetten-wilchingen', [432903056, 10, -1], [432903056, 10, 1], 1551838683, ['L 165', 'Osterfinger Straße'], ['343.1', 'Zollstrasse']],
    ['klettgau-trasadingen', [319487610, 3, 1], [8100308, 25, 1], 82455806, ['B 34', 'Hauptstraße'], ['13', 'Zollstrasse']],
    ['blumberg-beggingen', [71439373, 24, 1], [71439373, 24, -1], 124997913, ['Zubergasse'], ['Zollstrasse']],
    ['dorflingen-gottmadingen-randegg', [27566117, 32, -1], [27566117, 32, 1], 1473483061, ['K 6149', 'Dörflinger Straße'], ['Randeggerstrasse']],
    ['ramsen-moskau-rielasingen-worblingen', [787116715, 2, 1], [787116715, 2, -1], 92514591, ['L 191', 'Ramsener Straße'], ['332', 'Moskau']],
    ['ohningen-stein-am-rhein', [656289971, 9, 1], [656289971, 9, -1], 124315481, ['L 192', 'Steiner Straße'], ['330', 'Oehningerstrasse']],
    ['klettgau-wilchingen', [193797104, 9, 1], [193797104, 9, -1], 124997894, ['K 6571'], ['Löchlistrasse']],
    ['eggingen-hallau', [60137833, 8, -1], [60137833, 8, 1], 82455812, ['K 6506', 'Hallauer Straße'], ['Wunderklingerstrasse']],
    ['gailingen-am-hochrhein-ramsen-sh', [41416307, 10, 1], [41416307, 10, -1], 92514614, ['K 6151', 'Ramsener Straße'], ['329', 'Vor der Brugg']],
    ['gottmadingen-buch-sh', [40168338, 17, 1], [40168338, 17, -1], 1473483060, ['K 6150', 'Zum Grenzstein'], ['Dorfstrasse']],
    ['gottmadingen-buch-blindenhausen-sh', [7978425, 27, 1], [7978425, 27, -1], 92514606, ['Steiner Weg'], ['Steinerstrasse']],
    ['goumois', [25335147, 8, 1], [25335147, 8, -1], 124535148, ['D 437a', 'Route du Jura'], ['248', 'Principale']],
    ['saint-gingolph', [264563388, 7, -1], [264563388, 7, 1], 123064194, ['D 1005', 'Rue Nationale'], ['21', 'Route Cantonale']],
  ];
  expect(identified).toHaveLength(22);
  for (const [slug, entering, leaving, boundaryWay, foreignRoad, swissRoad] of identified) {
    const row = dataset.records[slug];
    expect(row, slug).toMatchObject({ status: 'verified' });
    for (const [direction, [id, version, orientation]] of [
      ['toSwitzerland', entering], ['fromSwitzerland', leaving],
    ] as const) {
      const label = `${slug} ${direction}`;
      const { ways, boundaryWays, distanceMeters } = row[direction];
      expect({ boundaryWays, distanceMeters }, label).toEqual({ boundaryWays: [boundaryWay], distanceMeters: 1000 });
      const offset = ways.findIndex(way => way.id === id);
      expect(ways[offset], label).toEqual({ id, version, orientation });
      const sides = [ways.slice(0, offset + 1), ways.slice(offset)];
      if (direction === 'fromSwitzerland') sides.reverse();
      for (const [index, road] of [foreignRoad, swissRoad].entries()) {
        expect(sides[index].some(way => {
          const { ref, name } = snapshot.roads[way.id][1];
          return road.every(tag => tag === ref || tag === name);
        }), `${label} ${road.join(' ')}`).toBe(true);
      }
      const chainNodes = review[slug][direction].flatMap(([way, sense]: [number, 1 | -1], index: number) => {
        const nodes: number[] = sense === 1 ? snapshot.roads[way][2] : snapshot.roads[way][2].toReversed();
        return index ? nodes.slice(1) : nodes;
      });
      expect(new Set(chainNodes).size, label).toBe(chainNodes.length);
    }
  }
  expect(review['jestetten-neuhausen-am-rheinfall-zollstrasse'].identityWays).toEqual([720332272]);
  // Identità ancora ambigua: etichetta del catalogo in contrasto con la strada o un secondo passaggio vicino.
  for (const slug of [
    'martina-nauders', 'hermance', 'busingen-am-hochrhein-schaffhausen-stemmer',
    'busingen-am-hochrhein-schaffhausen-felsgasse',
  ]) {
    expect(dataset.records[slug], slug).toMatchObject({ status: 'candidate', reason: 'identità-del-valico-da-verificare' });
  }

  expect(rows.filter(row => row.status !== 'verified' && ('toSwitzerland' in row || 'fromSwitzerland' in row)))
    .toHaveLength(0);
});
