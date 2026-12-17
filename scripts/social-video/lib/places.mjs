// Dizionario di comuni e valichi ticinesi per la scena `map`, più una sagoma
// STILIZZATA del cantone (illustrazione, non cartografia: i contorni sono a
// mano, con pochi vertici; le coordinate dei luoghi sono arrotondate al centesimo).
//
// Chi scrive i copioni legge `listPlaces()` per sapere cosa accetta lo schema.

const P = (key, label, lat, lon, kind = 'comune', aliases = []) => ({ key, label, lat, lon, kind, aliases });

export const PLACES = Object.freeze([
  // valichi
  P('chiasso-brogeda', 'Chiasso-Brogeda', 45.833, 9.03, 'valico', ['brogeda', 'chiasso brogeda', 'valico di chiasso']),
  P('chiasso-strada', 'Chiasso-Strada', 45.832, 9.034, 'valico', ['chiasso strada']),
  P('novazzano-bizzarone', 'Bizzarone', 45.835, 8.982, 'valico', ['bizzarone', 'novazzano bizzarone']),
  P('pedrinate-drezzo', 'Pedrinate', 45.824, 9.002, 'valico', ['pedrinate', 'drezzo']),
  P('gaggiolo', 'Gaggiolo', 45.849, 8.944, 'valico', ['stabio gaggiolo', 'stabio-gaggiolo']),
  P('san-pietro', 'San Pietro', 45.838, 8.931, 'valico', ['san pietro di stabio', 'stabio san pietro', 'valico di san pietro', 'clivio']),
  P('ponte-tresa-valico', 'Ponte Tresa', 45.968, 8.857, 'valico', ['valico ponte tresa', 'ponte-tresa']),
  P('fornasette', 'Fornasette', 46.0, 8.87, 'valico', ['ponte cremenaga', 'cremenaga']),
  P('porto-ceresio-brusino', 'Brusino-P. Ceresio', 45.913, 8.91, 'valico', ['porto ceresio', 'brusino', 'brusino porto ceresio']),
  P('piaggio-valmara', 'Piaggio Valmara', 46.1, 8.7, 'valico', ['piaggio', 'brissago piaggio']),
  P('cassinone', 'Cassinone', 46.095, 9.13, 'valico', []),
  // comuni
  P('lugano', 'Lugano', 46.004, 8.951), P('mendrisio', 'Mendrisio', 45.871, 8.981),
  P('chiasso', 'Chiasso', 45.832, 9.031), P('stabio', 'Stabio', 45.846, 8.939),
  P('locarno', 'Locarno', 46.171, 8.8), P('bellinzona', 'Bellinzona', 46.194, 9.024),
  P('biasca', 'Biasca', 46.359, 8.97), P('airolo', 'Airolo', 46.528, 8.607),
  P('faido', 'Faido', 46.481, 8.795), P('olivone', 'Olivone', 46.532, 8.949),
  P('ascona', 'Ascona', 46.157, 8.771), P('brissago', 'Brissago', 46.123, 8.713),
  P('minusio', 'Minusio', 46.177, 8.82), P('tenero', 'Tenero', 46.173, 8.853),
  P('magadino', 'Magadino', 46.15, 8.85), P('gambarogno', 'Gambarogno', 46.11, 8.86),
  P('giubiasco', 'Giubiasco', 46.172, 9.003), P('cadenazzo', 'Cadenazzo', 46.157, 8.94),
  P('agno', 'Agno', 45.998, 8.9), P('ponte-tresa', 'Ponte Tresa', 45.968, 8.857),
  P('morcote', 'Morcote', 45.9, 8.92), P('melide', 'Melide', 45.953, 8.948),
  P('paradiso', 'Paradiso', 45.993, 8.946), P('massagno', 'Massagno', 46.01, 8.95),
  P('capolago', 'Capolago', 45.9, 8.97), P('riva-san-vitale', 'Riva San Vitale', 45.9, 8.97),
  P('balerna', 'Balerna', 45.845, 9.0), P('coldrerio', 'Coldrerio', 45.849, 8.979),
  P('vacallo', 'Vacallo', 45.839, 9.0), P('novazzano', 'Novazzano', 45.845, 8.992),
  P('morbio-inferiore', 'Morbio Inf.', 45.856, 9.0, 'comune', ['morbio']),
  P('castel-san-pietro', 'Castel S. Pietro', 45.858, 9.0, 'comune', ['castel san pietro']),
  P('muggio', 'Muggio', 45.9, 9.03), P('caslano', 'Caslano', 45.97, 8.88),
  P('sorengo', 'Sorengo', 45.98, 8.93), P('viganello', 'Viganello', 46.0, 8.97),
  P('tesserete', 'Tesserete', 46.05, 9.0), P('bironico', 'Bironico', 46.12, 8.97),
  P('giornico', 'Giornico', 46.4, 8.87), P('bodio', 'Bodio', 46.34, 8.91),
  P('cevio', 'Cevio', 46.32, 8.6), P('intragna', 'Intragna', 46.196, 8.7),
  P('losone', 'Losone', 46.165, 8.75), P('gordola', 'Gordola', 46.18, 8.86),
]);

const strip = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase().replace(/[^a-z0-9]+/gu, ' ').trim();
const INDEX = new Map();
for (const p of PLACES) {
  for (const n of [p.key, p.label, ...p.aliases]) {
    const k = strip(n);
    // il comune vince sul valico omonimo solo se non c'è già una voce
    if (!INDEX.has(k)) INDEX.set(k, p);
  }
}

export function listPlaces() { return PLACES.map(({ key, label, kind }) => ({ key, label, kind })); }
export function resolvePlace(name) { return INDEX.get(strip(name)) ?? null; }
export function isKnownPlace(name) { return resolvePlace(name) !== null; }

// ── sagoma stilizzata [lon, lat] ────────────────────────────────────────────
export const TICINO_OUTLINE = Object.freeze([
  [8.46, 46.5], [8.58, 46.56], [8.7, 46.58], [8.8, 46.62], [8.92, 46.6], [9.03, 46.56], [9.12, 46.53],
  [9.19, 46.48], [9.25, 46.4], [9.24, 46.31], [9.17, 46.25], [9.13, 46.19], [9.2, 46.12], [9.17, 46.06],
  [9.1, 46.03], [9.03, 46.02], [9.0, 45.99], [9.03, 45.95], [9.06, 45.92], [9.04, 45.88], [9.07, 45.85],
  [9.04, 45.82], [8.98, 45.82], [8.93, 45.84], [8.9, 45.88], [8.93, 45.91], [8.87, 45.93], [8.84, 45.97],
  [8.87, 46.0], [8.8, 46.04], [8.72, 46.05], [8.7, 46.1], [8.62, 46.14], [8.54, 46.14], [8.46, 46.2],
  [8.4, 46.3], [8.41, 46.4],
]);
export const LAKE_MAGGIORE = Object.freeze([
  [8.8, 46.18], [8.84, 46.17], [8.86, 46.13], [8.82, 46.07], [8.76, 46.0], [8.68, 45.92], [8.64, 45.85], [8.6, 45.78],
  [8.7, 45.78], [8.74, 45.86], [8.76, 45.94], [8.72, 46.02], [8.7, 46.07], [8.74, 46.12], [8.78, 46.16],
]);
export const LAKE_LUGANO = Object.freeze([
  [8.96, 46.0], [9.0, 46.0], [8.98, 45.96], [8.96, 45.92], [8.98, 45.89], [8.95, 45.88], [8.93, 45.9], [8.91, 45.92],
  [8.88, 45.97], [8.84, 45.97], [8.87, 45.99], [8.92, 45.99],
]);

/**
 * Proietta i pin su un riquadro (px), scegliendo il ritaglio dalle posizioni.
 * Proiezione equirettangolare con cos(lat): niente distorsioni da mappa «quadrata».
 */
export function projectMap(pins, { width, height, pad = 34 }) {
  const places = pins.map((p) => resolvePlace(p.place));
  const lats = places.map((p) => p.lat); const lons = places.map((p) => p.lon);
  const full = pins.length === 0;
  const minLat0 = Math.min(...lats), maxLat0 = Math.max(...lats), minLon0 = Math.min(...lons), maxLon0 = Math.max(...lons);
  const cosLat = Math.cos((46.05 * Math.PI) / 180);
  // ritaglio stretto attorno ai pin (le sagome restano riconoscibili perché il ritaglio non scende sotto ~18 km)
  const spanLat = Math.max(0.16, (maxLat0 - minLat0) * 1.5), spanLon = Math.max(0.1, (maxLon0 - minLon0) * 1.5);
  const cLat = (minLat0 + maxLat0) / 2, cLon = (minLon0 + maxLon0) / 2;
  let latLo = cLat - spanLat / 2, latHi = cLat + spanLat / 2, lonLo = cLon - spanLon / 2, lonHi = cLon + spanLon / 2;
  const R = (width - pad * 2) / (height - pad * 2);
  {
    const wk = (lonHi - lonLo) * cosLat, hk = latHi - latLo;
    if (wk / hk < R) { const need = (hk * R) / cosLat; lonLo = cLon - need / 2; lonHi = cLon + need / 2; }
    else { const need = wk / R; latLo = cLat - need / 2; latHi = cLat + need / 2; }
  }
  if (full) { latLo = 45.79; latHi = 46.62; lonLo = 8.36; lonHi = 9.3; }
  const wKm = (lonHi - lonLo) * cosLat, hKm = latHi - latLo;
  const scale = Math.min((width - pad * 2) / wKm, (height - pad * 2) / hKm);
  const w = wKm * scale, h = hKm * scale;
  const ox = (width - w) / 2, oy = (height - h) / 2;
  const proj = ([lon, lat]) => [round(ox + (lon - lonLo) * cosLat * scale), round(oy + (latHi - lat) * scale)];
  return {
    project: proj,
    pins: places.map((pl, i) => ({ ...pins[i], label: pl.label, kind: pl.kind, xy: proj([pl.lon, pl.lat]) })),
    outline: TICINO_OUTLINE.map(proj),
    maggiore: LAKE_MAGGIORE.map(proj),
    lugano: LAKE_LUGANO.map(proj),
    box: { x: round(ox), y: round(oy), w: round(w), h: round(h) },
    bbox: { latLo, latHi, lonLo, lonHi },
  };
}
const round = (n) => Math.round(n * 10) / 10;
