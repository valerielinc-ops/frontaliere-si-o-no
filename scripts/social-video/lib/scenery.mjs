// Fondale ticinese in SVG: cielo a 4 ore del giorno, Alpi, il monte San Salvatore,
// colline con il paese, il lago Ceresio con la barca, la diga di Melide con il
// treno TILO, e in primo piano la dogana con la coda di auto e la sbarra.
// Tutto è statico qui (posizioni «casuali» da PRNG con seme): il movimento lo dà
// assets/runtime.js tramite gli id/classi sotto. Nessuna foto, nessun asset esterno.
import { rng, seedFrom } from './wav.mjs';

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
  const w = 168;
  const win = [14, 50, 86, 122].map((wx) => `<rect x="${x + wx}" y="6" width="26" height="17" rx="3.5" class="twin"/>`).join('');
  const body = nose
    ? `<path d="M${x} 2 H${x + w - 28} C${x + w - 6} 2 ${x + w + 4} 16 ${x + w + 4} 32 V46 H${x} Z" fill="#f4f6fa"/>`
    : `<rect x="${x}" y="2" width="${w}" height="44" rx="6" fill="#f4f6fa"/>`;
  return `<g ${id ? `id="${id}"` : ''}>${body}<rect x="${x}" y="32" width="${nose ? w + 4 : w}" height="9" fill="#d62828"/>${win}${nose ? `<path d="M${x + w - 24} 6 L${x + w - 4} 6 C${x + w - 1} 6 ${x + w + 1} 12 ${x + w + 1} 22 L${x + w - 24} 22 Z" class="twin"/>` : ''}<rect x="${x}" y="43" width="${nose ? w + 4 : w}" height="5" fill="#334155"/></g>`;
}

export function scenerySvg({ seed = 'x', carCount = 12 } = {}) {
  const R = rng(seedFrom(`${seed}:scenery`));
  const rnd = (a, b) => a + (b - a) * R();

  const stars = Array.from({ length: 46 }, (_, i) => `<circle class="star" cx="${f1(rnd(-80, 1160))}" cy="${f1(rnd(10, 560))}" r="${f1(rnd(1.4, 3.4))}" fill="#fff" opacity="0" data-p="${f1(rnd(0, 3))}"/>`).join('');

  const clouds = [
    [180, 210, 1.1, 'cl0'], [720, 120, 0.8, 'cl1'], [950, 330, 0.9, 'cl2'], [-40, 400, 0.7, 'cl3'],
  ].map(([x, y, s, id]) => `<g class="cloud" id="${id}" transform="translate(${x} ${y}) scale(${s})"><g fill="#fff"><ellipse cx="0" cy="0" rx="120" ry="30"/><ellipse cx="70" cy="-20" rx="70" ry="32"/><ellipse cx="-60" cy="-14" rx="62" ry="26"/></g></g>`).join('');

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

  const cars = Array.from({ length: carCount }, (_, i) => carSvg(i, CAR_COLORS[(i * 3 + 1) % CAR_COLORS.length])).join('');
  const lamps = [230, 520].map((x, i) => `<g class="lamp"><rect x="${x}" y="1606" width="8" height="156" fill="#374151"/><rect x="${x - 14}" y="1598" width="40" height="10" rx="4" fill="#374151"/><circle class="lamp-glow" cx="${x + 4}" cy="1618" r="62" fill="#fde68a" opacity="0"/></g>`).join('');

  return `<svg id="bg" class="clip" data-start="0" data-layout-allow-overflow viewBox="0 0 1080 1920" width="1080" height="1920" xmlns="http://www.w3.org/2000/svg">
<defs>
<linearGradient id="gDay" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4aa8f0"/><stop offset=".55" stop-color="#a9dcf8"/><stop offset="1" stop-color="#fdeccf"/></linearGradient>
<linearGradient id="gDawn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7f8fe6"/><stop offset=".5" stop-color="#f4b6c2"/><stop offset="1" stop-color="#ffd9a3"/></linearGradient>
<linearGradient id="gDusk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3d3a96"/><stop offset=".5" stop-color="#d9657e"/><stop offset="1" stop-color="#ffb35e"/></linearGradient>
<linearGradient id="gNight" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#08122e"/><stop offset=".6" stop-color="#1a2a64"/><stop offset="1" stop-color="#3a3f94"/></linearGradient>
<linearGradient id="gLake" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#63bff1"/><stop offset="1" stop-color="#1b6cb0"/></linearGradient>
<linearGradient id="gMtn" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#58a073"/><stop offset=".55" stop-color="#3f8a60"/><stop offset="1" stop-color="#2d6c4c"/></linearGradient>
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
<g id="sun"><circle r="150" fill="url(#gSun)"/><circle r="58" fill="#fff1b0"/></g>
<g id="moon" opacity="0"><circle r="54" fill="#f6f1d9"/><circle cx="-16" cy="-10" r="9" fill="#e2dcc0"/><circle cx="18" cy="14" r="12" fill="#e2dcc0"/><circle cx="10" cy="-24" r="6" fill="#e2dcc0"/></g>
<g id="clouds" opacity=".92">${clouds}</g>
<g id="birds">${birds}</g>

<g id="L-far">
<path d="M-260 1260 L-260 1050 L-140 950 L-30 1030 L100 900 L230 1010 L350 876 L500 1020 L630 944 L760 1040 L900 926 L1040 1030 L1170 954 L1340 1050 L1340 1260 Z" fill="#aab9e0"/>
<path d="M100 900 L68 944 L98 936 L122 956 L146 936 Z M350 876 L318 922 L346 914 L372 936 L394 912 Z M900 926 L868 968 L896 960 L918 976 L942 956 Z M630 944 L606 976 L630 970 L650 984 Z" fill="#fff" opacity=".92"/>
</g>
<g id="L-mid">
<path d="M-260 1262 C-160 1128 -10 1092 150 1128 C280 1158 380 1206 500 1262 Z" fill="#79b88e"/>
<path d="M520 1262 C610 1124 740 900 826 786 C846 760 868 760 886 790 C946 900 1070 1110 1340 1262 Z" fill="url(#gMtn)"/>
<path d="M850 770 C846 900 800 1100 714 1262 L820 1262 C880 1100 900 900 868 780 Z" fill="#2a6246" opacity=".5"/>
<rect x="838" y="742" width="16" height="32" fill="#f3eee2"/><path d="M834 742 L858 742 L846 720 Z" fill="#b4533c"/>
</g>
<g id="L-hill">
<path d="M-260 1214 C-60 1160 160 1196 360 1220 C520 1236 700 1196 900 1210 C1060 1220 1200 1200 1340 1220 L1340 1290 L-260 1290 Z" fill="#53a974"/>
${houses}${campanile}
<path d="M-260 1250 C0 1216 260 1250 520 1262 C780 1270 1000 1236 1340 1256 L1340 1300 L-260 1300 Z" fill="#3f9a63"/>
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
<g id="L-near">
<path d="M-260 1612 C-20 1560 240 1596 460 1580 C700 1562 900 1588 1340 1566 L1340 1980 L-260 1980 Z" fill="#5eb36f"/>
<path d="M-260 1700 C0 1660 300 1700 560 1684 C820 1668 1000 1690 1340 1676 L1340 1980 L-260 1980 Z" fill="#43a05a"/>
<rect x="-260" y="1740" width="1600" height="96" fill="#4b5563"/><rect x="-260" y="1736" width="1600" height="6" fill="#9ca3af"/>
<g fill="#e5e7eb">${Array.from({ length: 14 }, (_, i) => `<rect x="${-240 + i * 110}" y="1786" width="60" height="6" rx="3"/>`).join('')}</g>
<path d="M-260 1836 C100 1810 500 1850 1340 1824 L1340 1980 L-260 1980 Z" fill="#2f8449"/>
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
<g id="palms">
<path d="M120 1960 C110 1840 130 1760 150 1680" stroke="#7a5233" stroke-width="22" fill="none" stroke-linecap="round"/>
<g fill="#2f9a4d"><path d="M150 1680 C90 1650 40 1670 10 1720 C70 1690 110 1690 150 1680Z"/><path d="M150 1680 C110 1620 60 1610 20 1630 C80 1640 120 1660 150 1680Z"/><path d="M150 1680 C170 1610 150 1570 110 1550 C130 1600 140 1640 150 1680Z"/><path d="M150 1680 C210 1620 250 1620 280 1650 C230 1650 190 1660 150 1680Z"/><path d="M150 1680 C220 1680 270 1710 280 1760 C240 1720 200 1700 150 1680Z"/></g>
<path d="M1000 1960 C996 1880 1008 1830 1022 1790" stroke="#7a5233" stroke-width="16" fill="none" stroke-linecap="round"/>
<g fill="#37a856"><path d="M1022 1790 C980 1770 940 1780 915 1815 C970 1795 995 1795 1022 1790Z"/><path d="M1022 1790 C1006 1742 972 1732 942 1744 C982 1756 1002 1772 1022 1790Z"/><path d="M1022 1790 C1058 1752 1092 1752 1118 1774 C1078 1776 1048 1782 1022 1790Z"/><path d="M1022 1790 C1066 1800 1096 1830 1098 1865 C1072 1835 1048 1815 1022 1790Z"/></g>
</g>
</g>
<rect id="tintDawn" x="-300" y="-200" width="1680" height="2300" fill="#ff9a76" opacity="0"/>
<rect id="tintDusk" x="-300" y="-200" width="1680" height="2300" fill="#ff7a3d" opacity="0"/>
<rect id="tintNight" x="-300" y="-200" width="1680" height="2300" fill="#0c1a4a" opacity="0"/>
</g></g>
</svg>`;
}
