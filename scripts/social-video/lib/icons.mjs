// Icone inline (SVG, tracciati originali). Stroke/fill ereditati da CSS dove serve.
export const CHECK_PATH = 'M12 33 L26 47 L52 17';
export const CROSS_PATH = 'M17 17 L47 47 M47 17 L17 47';

export const svgCheck = (cls = 'ico-check', size = 64) =>
  `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" stroke-linecap="round" stroke-linejoin="round"><path pathLength="100" class="draw" d="${CHECK_PATH}"/></svg>`;
export const svgCross = (cls = 'ico-cross', size = 64) =>
  `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" stroke-linecap="round" stroke-linejoin="round"><path pathLength="100" class="draw" d="${CROSS_PATH}"/></svg>`;

export const CROWN = '<svg class="crown" width="76" height="60" viewBox="0 0 76 60"><path d="M6 50 L2 14 L22 30 L38 4 L54 30 L74 14 L70 50 Z" fill="#fbbf24" stroke="#b45309" stroke-width="4" stroke-linejoin="round"/><rect x="8" y="50" width="60" height="8" rx="3" fill="#f59e0b" stroke="#b45309" stroke-width="3"/><circle cx="38" cy="32" r="5" fill="#fff"/></svg>';

export const SPARK = '<svg class="spark" width="40" height="40" viewBox="-20 -20 40 40"><path d="M0 -18 C2 -6 6 -2 18 0 C6 2 2 6 0 18 C-2 6 -6 2 -18 0 C-6 -2 -2 -6 0 -18 Z" fill="currentColor"/></svg>';

export const CURSOR = '<svg class="cursor" width="76" height="92" viewBox="0 0 76 92"><path d="M10 6 L10 66 L26 52 L38 80 L50 74 L38 48 L60 46 Z" fill="#fff" stroke="#0f172a" stroke-width="5" stroke-linejoin="round"/></svg>';

export const BELL = '<svg class="bell" width="56" height="56" viewBox="0 0 56 56" fill="none"><path d="M28 6 C16 6 12 16 12 26 C12 36 8 38 6 42 L50 42 C48 38 44 36 44 26 C44 16 40 6 28 6 Z" fill="#fbbf24" stroke="#b45309" stroke-width="3.5" stroke-linejoin="round"/><path d="M22 46 C22 52 34 52 34 46" stroke="#b45309" stroke-width="3.5" stroke-linecap="round"/></svg>';

export const HEART = '<svg class="heart" width="44" height="40" viewBox="0 0 44 40"><path d="M22 38 C4 26 2 14 8 8 C14 2 20 6 22 12 C24 6 30 2 36 8 C42 14 40 26 22 38 Z" fill="#f43f5e"/></svg>';

export const STAMP_SEAL = '<svg class="seal" width="150" height="150" viewBox="0 0 150 150" fill="none"><circle cx="75" cy="75" r="66" stroke="#059669" stroke-width="9"/><circle cx="75" cy="75" r="52" stroke="#059669" stroke-width="4"/><path pathLength="100" class="draw" d="M46 78 L66 98 L106 52" stroke="#059669" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** Goccia/pin della mappa (origine = punta in basso, 0,0). */
export const pinSvg = (color, { dot = true } = {}) =>
  `<svg class="pin-svg" width="60" height="78" viewBox="-30 -74 60 78"><path d="M0 0 C-6 -14 -26 -30 -26 -48 C-26 -64 -14 -72 0 -72 C14 -72 26 -64 26 -48 C26 -30 6 -14 0 0 Z" fill="${color}" stroke="#fff" stroke-width="5" stroke-linejoin="round"/>${dot ? '<circle cx="0" cy="-48" r="10" fill="#fff"/>' : ''}</svg>`;

/** Il logo del sito (copia di public/assets/logo.svg: id della maschera reso univoco). */
export const SITE_LOGO = '<svg width="128" height="128" viewBox="8 8 84 84" role="img" aria-label="Frontaliere Ticino"><rect x="10" y="10" width="80" height="80" rx="16" fill="#1e293b"/><rect x="22" y="22" width="56" height="20" rx="4" fill="#94a3b8"/><rect x="22" y="52" width="24" height="24" rx="6" fill="#dc2626"/><path d="M34 58v12M28 64h12" stroke="white" stroke-width="3" stroke-linecap="round"/><mask id="siteLogoMask"><rect x="54" y="52" width="24" height="24" rx="6" fill="white"/></mask><g mask="url(#siteLogoMask)"><rect x="54" y="52" width="8" height="24" fill="#16a34a"/><rect x="62" y="52" width="8" height="24" fill="white"/><rect x="70" y="52" width="8" height="24" fill="#dc2626"/></g></svg>';
