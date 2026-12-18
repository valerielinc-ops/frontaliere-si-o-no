// Fondale ticinese in SVG: cielo a 4 ore del giorno, Alpi, il monte San Salvatore,
// colline con il paese, il lago Ceresio con la barca, la diga di Melide con un treno
// dalla livrea del sito (viola), e in primo piano — secondo il `kind` del copione —
// la dogana con la coda di auto (border), il lungolago con uffici e gru (job) o la
// stazione con il treno (article). Stagione, meteo e ora di partenza vengono dal seme
// (id del copione): stesso id = stesso fondale.
// Tutto è statico qui (posizioni «casuali» da PRNG con seme): il movimento lo dà
// assets/runtime.js tramite gli id/classi sotto. Nessuna foto, nessun asset esterno.
import { rng, seedFrom } from './wav.mjs';
import { CONFIG } from './config.mjs';

export const CAR_COLORS = ['#dc2626', '#f8fafc', '#2563eb', '#f59e0b', '#0f766e', '#7c3aed', '#e11d48', '#64748b'];
const f1 = (n) => Math.round(n * 10) / 10;

function carSvg(i, color) {
  // auto di lato, rivolta a destra, origine = angolo in alto a sinistra (150×64)
  return `<g class="car" id="car${i}">
<path d="M4 44 L4 34 C4 28 8 26 16 25 L40 22 C48 8 58 4 74 4 L100 4 C112 4 120 12 126 24 L142 28 C148 30 150 34 150 40 L150 44 Z" fill="${color}"/>
<path d="M48 22 C54 12 62 9 74 9 L84 9 L84 24 Z" fill="#cfe8ff"/><path d="M90 9 L100 9 C108 9 113 15 117 24 L90 24 Z" fill="#cfe8ff"/>
<rect x="0" y="40" width="150" height="10" rx="4" fill="#1f2937" opacity=".85"/>
<circle cx="36" cy="50" r="13" fill="#111827"/><circle cx="36" cy="50" r="6" fill="#d1d5db"/>
<circle cx="114" cy="50" r="13" fill="#111827"/><circle cx="114" cy="50" r="6" fill="#d1d5db"/>
<rect x="144" y="30" width="8" height="8" rx="2" fill="#fde68a"/>
<path class="beam" d="M150 34 L220 22 L220 52 Z" fill="#fef08a" opacity="0"/>
</g>`;
}

export function trainCar(x, { nose = false, id = '' } = {}) {
  // livrea propria del sito: corpo viola, fascia chiara, filetto bianco (nessuna azienda ferroviaria reale)
  const w = 168;
  const win = [14, 50, 86, 122].map((wx) => `<rect x="${x + wx}" y="6" width="26" height="17" rx="3.5" class="twin"/>`).join('');
  const W = nose ? w + 4 : w;
  const body = nose
    ? `<path d="M${x} 2 H${x + w - 28} C${x + w - 6} 2 ${x + w + 4} 16 ${x + w + 4} 32 V46 H${x} Z" fill="#533afd"/>`
    : `<rect x="${x}" y="2" width="${w}" height="44" rx="6" fill="#533afd"/>`;
  return `<g ${id ? `id="${id}"` : ''}>${body}<rect x="${x}" y="30" width="${W}" height="10" fill="#9d8dff"/><rect x="${x}" y="40" width="${W}" height="2.5" fill="#fff"/>${win}${nose ? `<path d="M${x + w - 24} 6 L${x + w - 4} 6 C${x + w - 1} 6 ${x + w + 1} 12 ${x + w + 1} 22 L${x + w - 24} 22 Z" class="twin"/>` : ''}<rect x="${x}" y="43" width="${W}" height="5" fill="#1e1b4b"/></g>`;
}

export function scenerySvg({ seed = 'x', kind = 'border', carCount = 12, env = null, day = null } = {}) {
  const V = env ?? sceneryVariant(seed, kind, day);
  const P = PALETTE[V.season];
  const R = rng(seedFrom(`${seed}:scenery`));
  const rnd = (a, b) => a + (b - a) * R();

  const stars = Array.from({ length: 46 }, (_, i) => `<circle class="star" cx="${f1(rnd(-80, 1160))}" cy="${f1(rnd(10, 560))}" r="${f1(rnd(1.4, 3.4))}" fill="#fff" opacity="0" data-p="${f1(rnd(0, 3))}"/>`).join('');

  const clouds = [
    [180, 210, 1.1, 'cl0'], [720, 120, 0.8, 'cl1'], [950, 330, 0.9, 'cl2'], [-40, 400, 0.7, 'cl3'],
    ...(V.weather === 'clear' ? [] : [[420, 300, 1.2, 'cl4'], [860, 210, 1.0, 'cl5'], [60, 120, 0.9, 'cl6']]),
  ].map(([x, y, s, id]) => `<g class="cloud" id="${id}" transform="translate(${x} ${y}) scale(${s})"><g fill="${V.cloudColor}"><ellipse cx="0" cy="0" rx="120" ry="30"/><ellipse cx="70" cy="-20" rx="70" ry="32"/><ellipse cx="-60" cy="-14" rx="62" ry="26"/></g></g>`).join('');

  const birds = Array.from({ length: 5 }, (_, i) => `<g class="bird" id="bd${i}" transform="translate(${f1(rnd(100, 900))} ${f1(rnd(120, 420))})"><path class="wing" d="M-17 2 Q-8 -12 0 0 Q8 -12 17 2" fill="none" stroke="#1e293b" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/></g>`).join('');

  // paese: case lungo la costa (a un'altezza che segue la collina)
  const houses = Array.from({ length: 16 }, (_, i) => {
    const x = -120 + i * 82 + rnd(-10, 10);
    const y = 1210 - Math.sin((x + 200) / 210) * 14 + rnd(-6, 6);
    const w = rnd(36, 58), h = rnd(30, 46);
    const wall = ['#f4d6a0', '#e9b8a0', '#f2e3c9', '#e8d0b0', '#d9c3e6'][i % 5];
    const roof = ['#b4533c', '#8a3b2d', '#c26a45'][i % 3];
    return `<g class="house" transform="translate(${f1(x)} ${f1(y)})"><rect x="0" y="0" width="${f1(w)}" height="${f1(h)}" fill="${wall}"/><path d="M-5 0 L${f1(w / 2)} -${f1(h * 0.55)} L${f1(w + 5)} 0 Z" fill="${roof}"/><rect class="win" x="${f1(w * 0.3)}" y="${f1(h * 0.3)}" width="${f1(w * 0.22)}" height="${f1(h * 0.3)}" fill="#7a8aa6"/><rect class="winlit" x="${f1(w * 0.3)}" y="${f1(h * 0.3)}" width="${f1(w * 0.22)}" height="${f1(h * 0.3)}" fill="#ffd45e" opacity="0"/></g>`;
  }).join('');
  const campanile = '<g transform="translate(396 1126)"><rect width="26" height="74" fill="#ecdcc0"/><path d="M-4 0 L13 -26 L30 0 Z" fill="#a8412f"/><rect x="8" y="14" width="10" height="16" rx="5" fill="#6b7a96"/></g>';

  const shimmer = Array.from({ length: 30 }, (_, i) => {
    const y = 1272 + R() * 300, x = -80 + R() * 1240, w = 16 + R() * 44;
    return `<rect class="shim" x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="3.6" rx="1.8" fill="#eaf7ff" opacity="0" data-p="${f1(rnd(0, 2.4))}" data-d="${f1(rnd(1.2, 2.4))}"/>`;
  }).join('');

  const poles = Array.from({ length: 8 }, (_, i) => `<rect x="${-110 + i * 190}" y="1368" width="5" height="100" fill="#475569"/>`).join('');
  const pillars = Array.from({ length: 8 }, (_, i) => `<rect x="${-90 + i * 190}" y="1490" width="26" height="86" fill="#6c7280"/>`).join('');

  const cars = Array.from({ length: carCount }, (_, i) => carSvg(i, CAR_COLORS[(i * 3 + 1 + V.carOffset) % CAR_COLORS.length])).join('');
  const lamps = [230, 520].map((x, i) => `<g class="lamp"><rect x="${x}" y="1606" width="8" height="156" fill="#374151"/><rect x="${x - 14}" y="1598" width="40" height="10" rx="4" fill="#374151"/><circle class="lamp-glow" cx="${x + 4}" cy="1618" r="62" fill="#fde68a" opacity="0"/></g>`).join('');

  return `<svg id="bg" class="clip" data-start="0" data-layout-allow-overflow viewBox="0 0 1080 1920" width="1080" height="1920" xmlns="http://www.w3.org/2000/svg">
<defs>
<linearGradient id="gDay" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4aa8f0"/><stop offset=".55" stop-color="#a9dcf8"/><stop offset="1" stop-color="#fdeccf"/></linearGradient>
<linearGradient id="gDawn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7f8fe6"/><stop offset=".5" stop-color="#f4b6c2"/><stop offset="1" stop-color="#ffd9a3"/></linearGradient>
<linearGradient id="gDusk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3d3a96"/><stop offset=".5" stop-color="#d9657e"/><stop offset="1" stop-color="#ffb35e"/></linearGradient>
<linearGradient id="gNight" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#08122e"/><stop offset=".6" stop-color="#1a2a64"/><stop offset="1" stop-color="#3a3f94"/></linearGradient>
<linearGradient id="gLake" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${P.lake[0]}"/><stop offset="1" stop-color="${P.lake[1]}"/></linearGradient>
<linearGradient id="gMtn" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${P.mtn[0]}"/><stop offset=".55" stop-color="${P.mtn[1]}"/><stop offset="1" stop-color="${P.mtn[2]}"/></linearGradient>
<radialGradient id="gSun"><stop offset="0" stop-color="#fff4c2"/><stop offset=".45" stop-color="#ffe27a" stop-opacity=".85"/><stop offset="1" stop-color="#ffe27a" stop-opacity="0"/></radialGradient>
</defs>
<g id="cam"><g id="punch">
<g id="sky">
<rect x="-300" y="-200" width="1680" height="1560" fill="url(#gDay)"/>
<rect id="skyDawn" x="-300" y="-200" width="1680" height="1560" fill="url(#gDawn)"/>
<rect id="skyDusk" x="-300" y="-200" width="1680" height="1560" fill="url(#gDusk)" opacity="0"/>
<rect id="skyNight" x="-300" y="-200" width="1680" height="1560" fill="url(#gNight)" opacity="0"/>
</g>
<g id="stars">${stars}</g>
<g id="sunWrap" opacity="${V.sunOpacity}"><g id="sun"><circle r="150" fill="url(#gSun)"/><circle r="58" fill="#fff1b0"/></g></g>
<g id="moon" opacity="0"><circle r="54" fill="#f6f1d9"/><circle cx="-16" cy="-10" r="9" fill="#e2dcc0"/><circle cx="18" cy="14" r="12" fill="#e2dcc0"/><circle cx="10" cy="-24" r="6" fill="#e2dcc0"/></g>
<rect id="wxSky" x="-300" y="-200" width="1680" height="1560" fill="${V.wxColor}" opacity="${V.wxOpacity}"/>
<g id="clouds" opacity=".92">${clouds}</g>
<g id="birds">${birds}</g>

<g id="L-far">
<path d="M-260 1260 L-260 1050 L-140 950 L-30 1030 L100 900 L230 1010 L350 876 L500 1020 L630 944 L760 1040 L900 926 L1040 1030 L1170 954 L1340 1050 L1340 1260 Z" fill="${P.far}"/>
<path d="M100 900 L68 944 L98 936 L122 956 L146 936 Z M350 876 L318 922 L346 914 L372 936 L394 912 Z M900 926 L868 968 L896 960 L918 976 L942 956 Z M630 944 L606 976 L630 970 L650 984 Z" fill="#fff" opacity=".92"/>${V.season === 'winter' ? '<path d="M-30 1030 L-140 950 L-260 1050 L-260 1070 Z M100 900 L30 990 L230 1010 Z M350 876 L250 1000 L500 1020 Z M630 944 L560 1030 L760 1040 Z M900 926 L810 1030 L1040 1030 Z M1170 954 L1090 1040 L1340 1050 Z" fill="#fff" opacity=".95"/>' : ''}
</g>
<g id="L-mid">
<path d="M-260 1262 C-160 1128 -10 1092 150 1128 C280 1158 380 1206 500 1262 Z" fill="${P.mid}"/>
<path d="M520 1262 C610 1124 740 900 826 786 C846 760 868 760 886 790 C946 900 1070 1110 1340 1262 Z" fill="url(#gMtn)"/>
<path d="M850 770 C846 900 800 1100 714 1262 L820 1262 C880 1100 900 900 868 780 Z" fill="#2a6246" opacity=".5"/>
${V.season === 'winter' ? '<path d="M826 786 C846 760 868 760 886 790 C910 840 930 880 950 920 C900 880 880 900 846 890 C820 880 800 900 770 920 C790 880 810 830 826 786 Z" fill="#fff" opacity=".96"/>' : ''}<rect x="838" y="742" width="16" height="32" fill="#f3eee2"/><path d="M834 742 L858 742 L846 720 Z" fill="#b4533c"/>
</g>
<g id="L-hill">
<path d="M-260 1214 C-60 1160 160 1196 360 1220 C520 1236 700 1196 900 1210 C1060 1220 1200 1200 1340 1220 L1340 1290 L-260 1290 Z" fill="${P.hill}"/>
${houses}${campanile}
<path d="M-260 1250 C0 1216 260 1250 520 1262 C780 1270 1000 1236 1340 1256 L1340 1300 L-260 1300 Z" fill="${P.hill2}"/>
</g>
<g id="L-lake">
<rect x="-260" y="1262" width="1600" height="360" fill="url(#gLake)"/>
<rect x="-260" y="1262" width="1600" height="6" fill="#bfe6ff" opacity=".55"/>
<g id="shimmer">${shimmer}</g>
<g id="boat"><path d="M-44 0 L44 0 L32 16 L-30 16 Z" fill="#f8fafc" stroke="#0f172a" stroke-width="3" stroke-linejoin="round"/><path d="M-2 -4 L-2 -88 L40 -6 Z" fill="#fff" stroke="#0f172a" stroke-width="3" stroke-linejoin="round"/><path d="M-6 -8 L-6 -70 L-38 -8 Z" fill="#ef4444" stroke="#0f172a" stroke-width="3" stroke-linejoin="round"/><path d="M-60 22 q20 -7 40 0 t40 0 t40 0" fill="none" stroke="#e8f6ff" stroke-width="4" stroke-linecap="round" opacity=".8"/></g>
<rect x="-260" y="1472" width="1600" height="22" fill="#8a8f98"/><rect x="-260" y="1464" width="1600" height="8" fill="#555b66"/>
<g fill="#6c7280">${pillars}</g>
<g fill="#475569">${poles}</g><rect x="-260" y="1368" width="1600" height="3" fill="#475569"/>
<g id="trainBg" transform="translate(-700 1418)">${trainCar(0, { id: 'tbA' })}${trainCar(172)}${trainCar(344)}${trainCar(516, { nose: true })}</g>
</g>
<g id="L-near">${foreground(V, { cars, lamps, P })}</g>
${weatherOverlay(V, R)}
<rect id="tintDawn" x="-300" y="-200" width="1680" height="2300" fill="#ff9a76" opacity="0"/>
<rect id="tintDusk" x="-300" y="-200" width="1680" height="2300" fill="#ff7a3d" opacity="0"/>
<rect id="tintNight" x="-300" y="-200" width="1680" height="2300" fill="#0c1a4a" opacity="0"/>
</g></g>
</svg>`;
}

/* ───────────── stagione, meteo, ora di partenza: dal seme ───────────── */
const SEASONS = ['winter', 'spring', 'summer', 'autumn'];
export const PALETTE = {
  summer: { far: '#aab9e0', mid: '#79b88e', mtn: ['#58a073', '#3f8a60', '#2d6c4c'], hill: '#53a974', hill2: '#3f9a63', lake: ['#63bff1', '#1b6cb0'], grass: ['#5eb36f', '#43a05a', '#2f8449'], leaf: '#2f9a4d', ground: '#d9cdb8' },
  spring: { far: '#b7c6ec', mid: '#8fd09e', mtn: ['#6cb98a', '#4fa070', '#3b8460'], hill: '#6cc285', hill2: '#52b070', lake: ['#6cc6f4', '#2379b8'], grass: ['#7ccd86', '#5db86d', '#41a05a'], leaf: '#58c26f', ground: '#ddd2bf' },
  autumn: { far: '#b4b3d6', mid: '#c9a25a', mtn: ['#b98a4a', '#9a6f3c', '#7c5530'], hill: '#c28b45', hill2: '#a56f35', lake: ['#5fb0d8', '#2b6a9a'], grass: ['#b2a24c', '#9a8a3c', '#7f7230'], leaf: '#d9822b', ground: '#cdbfa8' },
  winter: { far: '#c3cfe6', mid: '#a9bfae', mtn: ['#9fb5ad', '#86a096', '#6f8a82'], hill: '#cfdad8', hill2: '#b9c9c7', lake: ['#7fb2cf', '#3d6f94'], grass: ['#eef3f6', '#dfe8ee', '#cdd9e1'], leaf: '#5b6b66', ground: '#e8edf2' },
};
const FG_BY_KIND = Object.freeze(Object.fromEntries(Object.entries(CONFIG.rubrics).map(([k, r]) => [k, r.foreground])));
const WEATHER = {
  clear: { sunOpacity: 1, wxColor: '#64748b', wxOpacity: 0, cloudColor: '#ffffff', fog: 0 },
  cloudy: { sunOpacity: 0.55, wxColor: '#64748b', wxOpacity: 0.2, cloudColor: '#f1f5f9', fog: 0 },
  rain: { sunOpacity: 0, wxColor: '#475569', wxOpacity: 0.42, cloudColor: '#94a3b8', fog: 0.25 },
  fog: { sunOpacity: 0.3, wxColor: '#e2e8f0', wxOpacity: 0.5, cloudColor: '#f8fafc', fog: 0.8 },
  snow: { sunOpacity: 0.12, wxColor: '#94a3b8', wxOpacity: 0.3, cloudColor: '#e2e8f0', fog: 0.25 },
};

/** Variante del fondale, deterministica: stesso id (e giorno) = stessa scena. */
export function sceneryVariant(seed, kind = 'border', day = null) {
  const R = rng(seedFrom(`${seed}:variant`));
  const month = /^\d{4}-(\d{2})-\d{2}$/u.exec(String(day ?? ''))?.[1];
  const m = month ? Number(month) : null;
  // la stagione segue il giorno del copione (un video di dicembre è invernale); senza giorno decide il seme
  const season = m ? (m === 12 || m <= 2 ? 'winter' : m <= 5 ? 'spring' : m <= 8 ? 'summer' : 'autumn') : SEASONS[Math.floor(R() * 4)];
  const wr = R();
  const weather = season === 'winter'
    ? (wr < 0.42 ? 'snow' : wr < 0.62 ? 'fog' : wr < 0.88 ? 'clear' : 'cloudy')
    : (wr < 0.45 ? 'clear' : wr < 0.72 ? 'cloudy' : wr < 0.9 ? 'rain' : 'fog');
  const sr = R();
  const start = sr < 0.38 ? 'dawn' : sr < 0.76 ? 'day' : 'dusk';
  const carOffset = Math.floor(R() * CAR_COLORS.length);
  const transitionSeed = Math.floor(R() * 1000);
  return { season, weather, start, carOffset, transitionSeed, fg: FG_BY_KIND[kind] ?? 'road', ...WEATHER[weather] };
}

/* ───────────── meteo: nebbia, pioggia, neve (animati dal runtime) ───────────── */
function weatherOverlay(V, R) {
  const rnd = (a, b) => a + (b - a) * R();
  let out = '';
  if (V.fog > 0) {
    const o = V.fog;
    out += `<defs><linearGradient id="gFog" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f1f5f9" stop-opacity="0"/><stop offset=".5" stop-color="#f1f5f9" stop-opacity="1"/><stop offset="1" stop-color="#f1f5f9" stop-opacity="0"/></linearGradient></defs>
<g id="fog"><rect id="fog1" x="-500" y="900" width="2100" height="380" fill="url(#gFog)" opacity="${f1(o * 0.85)}"/><rect id="fog2" x="-500" y="1180" width="2100" height="360" fill="url(#gFog)" opacity="${f1(o)}"/><rect id="fog3" x="-500" y="1020" width="2100" height="300" fill="url(#gFog)" opacity="${f1(o * 0.7)}"/></g>`;
  }
  if (V.weather === 'rain') {
    let d = '';
    for (let c = 0; c < 28; c++) {
      const x = -60 + c * 44 + rnd(0, 40), y0 = rnd(0, 150), len = 44 + rnd(0, 26);
      for (let r = -1; r < 15; r++) d += `M${f1(x)} ${f1(y0 + r * 150)}l-10 ${f1(len)}`;
    }
    out += `<g id="rain" data-layout-ignore><path d="${d}" stroke="#dbeafe" stroke-width="3.2" stroke-linecap="round" fill="none" opacity=".55"/></g>`;
  }
  if (V.weather === 'snow') {
    let c = '';
    for (let i = 0; i < 24; i++) {
      const x = -40 + i * 50 + rnd(0, 40), y0 = rnd(0, 210), r = 3 + rnd(0, 5);
      for (let k = -1; k < 10; k++) c += `<circle cx="${f1(x)}" cy="${f1(y0 + k * 210)}" r="${f1(r)}"/>`;
    }
    out += `<g id="snowfall" data-layout-ignore><g id="snowSway" fill="#fff" opacity=".92">${c}</g></g>`;
  }
  return out;
}

/* ───────────── persone che vanno al lavoro ───────────── */
function people(count, { y, R, scale = 1.5, briefcase = true }) {
  const shirts = ['#2563eb', '#dc2626', '#0f766e', '#7c3aed', '#f59e0b', '#0f172a', '#db2777', '#334155'];
  const skins = ['#f1c9a0', '#d9a273', '#a9744f', '#f4d6b8'];
  return Array.from({ length: count }, (_, i) => {
    const dir = i % 3 === 2 ? -1 : 1;
    const v = 62 + Math.floor(R() * 56);
    const f = R();
    const shirt = shirts[Math.floor(R() * shirts.length)], skin = skins[Math.floor(R() * skins.length)];
    const bag = briefcase && R() < 0.6;
    return `<g class="ppl" id="pp${i}" data-dir="${dir}" data-v="${v}" data-f="${f1(f * 100) / 100}" data-y="${y + (i % 3) * 12}"><g transform="scale(${scale})"><rect class="lg lg0" x="-9" y="-32" width="8" height="32" rx="3" fill="#1e293b"/><rect class="lg lg1" x="1" y="-32" width="8" height="32" rx="3" fill="#334155"/><rect x="-12" y="-66" width="24" height="38" rx="10" fill="${shirt}"/><circle cy="-78" r="11" fill="${skin}"/><path d="M-11 -80 C-10 -92 10 -92 11 -80 C6 -86 -6 -86 -11 -80Z" fill="#3f2a1d"/>${bag ? '<rect x="7" y="-40" width="17" height="13" rx="2.5" fill="#5b3a29"/>' : ''}</g></g>`;
  }).join('');
}

/* ───────────── primo piano per rubrica ───────────── */
function conifers(P) {
  const tree = (x, h) => `<path d="M${x} 1960 V${1960 - h * 0.22} M${x} ${1960 - h * 0.18} L${x - h * 0.28} ${1960 - h * 0.18} L${x} ${1960 - h * 0.62} L${x + h * 0.28} ${1960 - h * 0.18} Z M${x - h * 0.22} ${1960 - h * 0.46} L${x} ${1960 - h * 0.86} L${x + h * 0.22} ${1960 - h * 0.46} Z" fill="#2f5d4a" stroke="#244a3a" stroke-width="4"/><path d="M${x - h * 0.18} ${1960 - h * 0.46} L${x} ${1960 - h * 0.8} L${x + h * 0.18} ${1960 - h * 0.46} Z" fill="#fff" opacity=".85"/>`;
  return `<g id="palms">${tree(110, 360)}${tree(1010, 300)}</g>`;
}

function roundTree(x, y, h, P, V) {
  const bare = V.season === 'winter';
  const crown = bare
    ? `<g stroke="#6b5a4a" stroke-width="7" stroke-linecap="round" fill="none"><path d="M${x} ${y - h * 0.5} L${x - 50} ${y - h * 0.95}"/><path d="M${x} ${y - h * 0.55} L${x + 54} ${y - h}"/><path d="M${x} ${y - h * 0.7} L${x + 8} ${y - h * 1.1}"/></g>`
    : `<circle cx="${x}" cy="${y - h * 0.8}" r="${h * 0.42}" fill="${P.leaf}"/><circle cx="${x - h * 0.26}" cy="${y - h * 0.62}" r="${h * 0.3}" fill="${P.leaf}"/><circle cx="${x + h * 0.28}" cy="${y - h * 0.64}" r="${h * 0.3}" fill="${P.leaf}"/>`;
  return `<g class="tree"><rect x="${x - 9}" y="${y - h * 0.6}" width="18" height="${h * 0.6}" rx="5" fill="#7a5233"/>${crown}</g>`;
}

function foreground(V, { cars, lamps, P }) {
  if (V.fg === 'work') return workForeground(V, { lamps, P });
  if (V.fg === 'station') return stationForeground(V, { lamps, P });
  return roadForeground(V, { cars, lamps, P });
}

function roadForeground(V, { cars, lamps, P }) {
  return `<path d="M-260 1612 C-20 1560 240 1596 460 1580 C700 1562 900 1588 1340 1566 L1340 1980 L-260 1980 Z" fill="${P.grass[0]}"/>
<path d="M-260 1700 C0 1660 300 1700 560 1684 C820 1668 1000 1690 1340 1676 L1340 1980 L-260 1980 Z" fill="${P.grass[1]}"/>
<rect x="-260" y="1740" width="1600" height="96" fill="#4b5563"/><rect x="-260" y="1736" width="1600" height="6" fill="#9ca3af"/>
<g fill="#e5e7eb">${Array.from({ length: 14 }, (_, i) => `<rect x="${-240 + i * 110}" y="1786" width="60" height="6" rx="3"/>`).join('')}</g>
<path d="M-260 1836 C100 1810 500 1850 1340 1824 L1340 1980 L-260 1980 Z" fill="${P.grass[2]}"/>
<g id="dogana">
<rect x="716" y="1640" width="196" height="100" rx="10" fill="#fff" stroke="#0f172a" stroke-width="5"/>
<rect x="716" y="1640" width="196" height="28" rx="10" fill="#dc2626"/>
<rect x="740" y="1684" width="60" height="38" rx="4" fill="#9ccaf0" stroke="#0f172a" stroke-width="3"/>
<rect x="822" y="1684" width="60" height="38" rx="4" fill="#9ccaf0" stroke="#0f172a" stroke-width="3"/>
<rect class="winlit" x="740" y="1684" width="60" height="38" rx="4" fill="#ffd45e" opacity="0"/><rect class="winlit" x="822" y="1684" width="60" height="38" rx="4" fill="#ffd45e" opacity="0"/>
<text data-layout-ignore data-layout-allow-occlusion data-layout-allow-safe-zone x="814" y="1662" text-anchor="middle" font-family="Space Grotesk" font-weight="700" font-size="20" fill="#fff" letter-spacing="2">DOGANA</text>
<rect x="700" y="1736" width="22" height="8" fill="#374151"/>
</g>
<g id="barrier" data-layout-ignore><rect x="560" y="1758" width="146" height="16" rx="4" fill="#fff" stroke="#0f172a" stroke-width="3"/><rect x="560" y="1758" width="32" height="16" fill="#dc2626"/><rect x="624" y="1758" width="32" height="16" fill="#dc2626"/><rect x="688" y="1758" width="18" height="16" fill="#dc2626"/><circle cx="706" cy="1766" r="11" fill="#374151"/></g>
<g id="queue">${cars}</g>
${lamps}
${V.season === 'winter' ? conifers(P) : `<g id="palms">
<path d="M120 1960 C110 1840 130 1760 150 1680" stroke="#7a5233" stroke-width="22" fill="none" stroke-linecap="round"/>
<g fill="#2f9a4d"><path d="M150 1680 C90 1650 40 1670 10 1720 C70 1690 110 1690 150 1680Z"/><path d="M150 1680 C110 1620 60 1610 20 1630 C80 1640 120 1660 150 1680Z"/><path d="M150 1680 C170 1610 150 1570 110 1550 C130 1600 140 1640 150 1680Z"/><path d="M150 1680 C210 1620 250 1620 280 1650 C230 1650 190 1660 150 1680Z"/><path d="M150 1680 C220 1680 270 1710 280 1760 C240 1720 200 1700 150 1680Z"/></g>
<path d="M1000 1960 C996 1880 1008 1830 1022 1790" stroke="#7a5233" stroke-width="16" fill="none" stroke-linecap="round"/>
<g fill="#37a856"><path d="M1022 1790 C980 1770 940 1780 915 1815 C970 1795 995 1795 1022 1790Z"/><path d="M1022 1790 C1006 1742 972 1732 942 1744 C982 1756 1002 1772 1022 1790Z"/><path d="M1022 1790 C1058 1752 1092 1752 1118 1774 C1078 1776 1048 1782 1022 1790Z"/><path d="M1022 1790 C1066 1800 1096 1830 1098 1865 C1072 1835 1048 1815 1022 1790Z"/></g>
</g>`}`;
}

function workForeground(V, { lamps, P }) {
  const R = rng(seedFrom('work'));
  const win = (x, y, cols, rows, w, h, gx, gy, cls = '') => Array.from({ length: cols * rows }, (_, i) => `<rect class="${cls}" x="${x + (i % cols) * gx}" y="${y + Math.floor(i / cols) * gy}" width="${w}" height="${h}" rx="2"/>`).join('');
  const lit = (x, y, cols, rows, w, h, gx, gy) => win(x, y, cols, rows, w, h, gx, gy, 'winlit').replace(/<rect class="winlit"/gu, '<rect class="winlit" fill="#ffd45e" opacity="0"');
  const hazard = Array.from({ length: 10 }, (_, i) => `<path d="M${430 + i * 22} 1690 l11 0 l-22 -50 l-11 0 z" fill="#111827"/>`).join('');
  const lattice = Array.from({ length: 21 }, (_, i) => `<path d="M690 ${1650 - i * 20} l22 -20 M712 ${1650 - i * 20} l-22 -20" stroke="#f59e0b" stroke-width="3"/>`).join('');
  const rails = Array.from({ length: 28 }, (_, i) => `<rect x="${-240 + i * 56}" y="1652" width="6" height="40" fill="#475569"/>`).join('');
  return `<path d="M-260 1612 C-20 1560 240 1596 460 1580 C700 1562 900 1588 1340 1566 L1340 1980 L-260 1980 Z" fill="${P.grass[0]}"/>
<g id="skyline">
<rect x="30" y="1380" width="170" height="276" fill="#5b7fa6"/><rect x="30" y="1380" width="170" height="276" fill="url(#gMtn)" opacity="0"/><g fill="#a8d4f2" opacity=".9">${win(44, 1396, 6, 12, 16, 14, 26, 21)}</g><g>${lit(44, 1396, 6, 12, 16, 14, 26, 21)}</g><rect x="108" y="1344" width="6" height="40" fill="#475569"/><rect x="30" y="1376" width="170" height="8" fill="#334155"/>
<rect x="214" y="1470" width="190" height="186" fill="#d8c9a8"/><g fill="#6b7a96">${win(228, 1486, 6, 7, 20, 12, 28, 24)}</g><g>${lit(228, 1486, 6, 7, 20, 12, 28, 24)}</g><rect x="214" y="1464" width="190" height="8" fill="#a8947a"/>
<rect x="780" y="1432" width="214" height="224" fill="#4f8a8b"/><g fill="#bfe7e4" opacity=".9">${win(796, 1448, 6, 9, 20, 14, 30, 22)}</g><g>${lit(796, 1448, 6, 9, 20, 14, 30, 22)}</g><rect x="780" y="1426" width="214" height="8" fill="#2f5d5e"/>
<g fill="#cbd5e1" opacity=".95">${[0, 1, 2].map((i) => `<rect x="${430 + i * 94}" y="${1500 + i * 0}" width="8" height="150"/>`).join('')}<rect x="430" y="1496" width="214" height="10"/><rect x="430" y="1548" width="214" height="10"/><rect x="430" y="1600" width="214" height="10"/><rect x="636" y="1496" width="8" height="154"/></g>
<rect x="438" y="1560" width="92" height="40" fill="#94a3b8" opacity=".55"/>
</g>
<g id="crane" data-layout-ignore><rect x="690" y="1236" width="22" height="418" fill="#f59e0b" opacity=".25"/>${lattice}<rect x="686" y="1226" width="30" height="22" fill="#f59e0b"/><rect x="696" y="1196" width="10" height="34" fill="#f59e0b"/>
<g id="craneJib"><rect x="530" y="1228" width="440" height="12" fill="#f59e0b"/><path d="M530 1228 L700 1196 L870 1228" stroke="#d97706" stroke-width="4" fill="none"/><rect x="940" y="1224" width="40" height="30" fill="#6b7280"/>
<g id="craneLoad"><rect x="798" y="1236" width="26" height="12" fill="#d97706"/><path d="M811 1248 V1396" stroke="#334155" stroke-width="3"/><path d="M811 1396 v14 a7 7 0 1 1 -7 -7" stroke="#334155" stroke-width="4" fill="none"/><rect x="788" y="1412" width="46" height="34" fill="#a16207"/><rect x="788" y="1412" width="46" height="8" fill="#ca8a04"/></g></g></g>
<g id="fence"><rect x="420" y="1636" width="236" height="54" fill="#fbbf24"/>${hazard}<rect x="420" y="1630" width="236" height="8" fill="#374151"/><path d="M450 1690 l-10 -38 h20 z M600 1690 l-10 -38 h20 z" fill="#f97316"/></g>
<rect x="-260" y="1686" width="1600" height="8" fill="#b8ab93"/><rect x="-260" y="1692" width="1600" height="134" fill="${P.ground}"/>
<g stroke="#b8ab93" stroke-width="3" opacity=".7">${Array.from({ length: 30 }, (_, i) => `<path d="M${-240 + i * 56} 1694 V1826"/>`).join('')}<path d="M-260 1760 H1340"/></g>
<g id="railing"><rect x="-260" y="1656" width="1600" height="6" fill="#475569"/><rect x="-260" y="1676" width="1600" height="4" fill="#475569"/>${rails}</g>
<path d="M-260 1826 C100 1806 500 1840 1340 1818 L1340 1980 L-260 1980 Z" fill="${P.grass[1]}"/>
<path d="M-260 1880 C100 1858 500 1894 1340 1870 L1340 1980 L-260 1980 Z" fill="${P.grass[2]}"/>
${lamps}
${roundTree(960, 1730, 200, P, V)}${roundTree(120, 1720, 170, P, V)}
<g id="walkers">${people(9, { y: 1782, R })}</g>`;
}

function stationForeground(V, { lamps, P }) {
  const R = rng(seedFrom('station'));
  const arch = (x) => `<path d="M${x} 1690 V1600 a28 28 0 0 1 56 0 V1690 Z" fill="#7aa5c8"/><path class="winlit" d="M${x} 1690 V1600 a28 28 0 0 1 56 0 V1690 Z" fill="#ffd45e" opacity="0"/>`;
  const posts = Array.from({ length: 8 }, (_, i) => `<rect x="${660 + i * 96}" y="1676" width="10" height="90" fill="#475569"/>`).join('');
  const sleepers = Array.from({ length: 36 }, (_, i) => `<rect x="${-250 + i * 46}" y="1796" width="26" height="8" fill="#6b5a4a"/>`).join('');
  const tiles = Array.from({ length: 22 }, (_, i) => `<path d="M${-240 + i * 70} 1850 V1980" /><path d="M${-240 + i * 70 + 30} 1850 L${-300 + i * 80} 1980"/>`).join('');
  const train = [0, 1, 2, 3].map((i) => trainCar(i * 172, { nose: i === 3 })).join('');
  return `<path d="M-260 1612 C-20 1560 240 1596 460 1580 C700 1562 900 1588 1340 1566 L1340 1980 L-260 1980 Z" fill="${P.grass[0]}"/>
<g id="stationBldg"><rect x="60" y="1500" width="620" height="190" fill="#e8dcc6"/><path d="M40 1500 L370 1400 L700 1500 Z" fill="#7c4a3a"/><rect x="40" y="1496" width="660" height="10" fill="#5e3a2d"/>
${[100, 200, 300, 400, 500].map(arch).join('')}<rect x="590" y="1600" width="62" height="90" fill="#7aa5c8"/>
<rect x="250" y="1706" width="240" height="0" fill="none"/><rect x="230" y="1650" width="280" height="30" fill="#533afd" opacity="0"/>
<g data-layout-ignore><circle cx="370" cy="1462" r="40" fill="#fff" stroke="#334155" stroke-width="6"/><g id="stClock"><rect id="stClockH" x="-3" y="-24" width="6" height="26" rx="3" fill="#0f172a" transform="translate(370 1462)"/><rect id="stClockM" x="-2.5" y="-34" width="5" height="36" rx="2.5" fill="#dc2626" transform="translate(370 1462)"/></g></g></g>
<rect x="640" y="1668" width="740" height="10" fill="#334155"/>${posts}<rect x="640" y="1676" width="740" height="6" fill="#64748b" opacity=".5"/>
<rect x="-260" y="1766" width="1600" height="30" fill="#cbd5e1"/><rect x="-260" y="1780" width="1600" height="5" fill="#fbbf24"/><rect x="-260" y="1796" width="1600" height="12" fill="#475569"/>${sleepers}
<g id="stTrain" transform="translate(-980 1690)" data-layout-ignore><g transform="scale(1.4)">${train}</g></g>
<rect x="-260" y="1808" width="1600" height="180" fill="${P.ground}"/>
<g stroke="#b8ab93" stroke-width="3" opacity=".7">${tiles}</g>
${lamps}
${roundTree(980, 1900, 190, P, V)}
<g id="walkers">${people(9, { y: 1858, R, briefcase: true })}</g>`;
}
