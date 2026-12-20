// Gli «oggetti animati» del gancio (show.motif): ognuno racconta il tema in un
// colpo d'occhio e si muove di continuo per tutta la scena d'apertura.
//
// `motifMarkup(motif, id)` → HTML del palco (732×252, dentro la card).
// `motifSchedule(motif, t0, end)` → istanti ASSOLUTI (s) dei tempi forti, calcolati
//   in aritmetica pura (niente caso): servono sia al runtime (assets/runtime.js,
//   funzioni M.*) sia al piano degli eventi e degli effetti sonori.
//
// Niente marchi di terzi: sagome generiche (auto, banconote, valigette…).
import { CHECK_PATH } from './icons.mjs';

export const STAGE = Object.freeze({ top: 384, height: 252, width: 732 });
/** Il palco è più basso per la coda di auto (solo strada): il titolo guadagna spazio e va più grande. */
export function stageFor(motif) { return motif === 'queue' ? { top: 462, height: 174, width: 732, crop: 78 } : { ...STAGE, crop: 0 }; }
const r3 = (n) => Math.round(n * 1000) / 1000;

/**
 * Pulsazione d'attesa di un elemento che aspetta la voce: parte a `from` e finisce poco PRIMA di `until`
 * (un tween ancora attivo dopo `until` batterebbe il `set` dell'istante `until`). Le mezze corse sono tutte
 * uguali, non più lunghe di `half`, e riempiono l'intervallo per intero (prima solo cicli interi da 0,9 s:
 * nel resto restava fermo, e il solo cambio d'opacità del posto, pallido, non superava la soglia del controllo).
 * → { start, half, halves } oppure null se l'attesa è troppo breve per muoversi.
 */
export const WAIT_PULSE = Object.freeze({ half: 0.45, minSpan: 0.2, guard: 0.04 });
export function waitPulse(from, until) {
  const span = until - WAIT_PULSE.guard - from;
  if (span < WAIT_PULSE.minSpan) return null;
  const halves = Math.max(1, Math.ceil(span / WAIT_PULSE.half));
  return { start: r3(from), half: Math.round((span / halves) * 1e6) / 1e6, halves };
}

/** Dopo la vincita della slot: scintille e cornice per circa 0,9 s, poi i rulli respirano fino alla fine del gancio. */
export const JOBS_WIN_SETTLE = 0.9;

const upTo = (start, step, end, max = 40) => {
  const out = [];
  for (let t = start; t < end && out.length < max; t += step) out.push(r3(t));
  return out;
};

/* ───────────── sagome ───────────── */
const JOB_ICONS = [
  // valigetta
  '<rect x="14" y="34" width="72" height="48" rx="9" fill="#533afd"/><path d="M36 34 V26 C36 22 39 20 43 20 H57 C61 20 64 22 64 26 V34" fill="none" stroke="#533afd" stroke-width="8" stroke-linecap="round"/><rect x="14" y="52" width="72" height="7" fill="#3b25c9"/><rect x="44" y="49" width="12" height="14" rx="3" fill="#fbbf24"/>',
  // elmetto
  '<path d="M16 64 C16 36 32 22 50 22 C68 22 84 36 84 64 Z" fill="#f59e0b"/><rect x="42" y="14" width="16" height="18" rx="5" fill="#d97706"/><rect x="8" y="64" width="84" height="12" rx="6" fill="#b45309"/>',
  // portatile
  '<rect x="22" y="24" width="56" height="38" rx="6" fill="#0f172a"/><rect x="27" y="29" width="46" height="28" rx="3" fill="#7dd3fc"/><path d="M10 70 H90 L84 62 H16 Z" fill="#64748b"/><rect x="38" y="66" width="24" height="4" rx="2" fill="#cbd5e1"/>',
  // ingranaggio
  '<circle cx="50" cy="50" r="24" fill="#059669"/><circle cx="50" cy="50" r="38" fill="none" stroke="#059669" stroke-width="14" stroke-dasharray="11.9 11.9"/><circle cx="50" cy="50" r="10" fill="#ecfdf5"/>',
  // camion
  '<rect x="8" y="30" width="50" height="36" rx="5" fill="#2563eb"/><path d="M58 40 H76 L90 54 V66 H58 Z" fill="#60a5fa"/><circle cx="26" cy="70" r="9" fill="#0f172a"/><circle cx="74" cy="70" r="9" fill="#0f172a"/><circle cx="26" cy="70" r="4" fill="#cbd5e1"/><circle cx="74" cy="70" r="4" fill="#cbd5e1"/>',
  // palazzo
  '<rect x="24" y="16" width="52" height="68" rx="4" fill="#475569"/><g fill="#fde68a"><rect x="32" y="26" width="10" height="10"/><rect x="58" y="26" width="10" height="10"/><rect x="32" y="46" width="10" height="10"/><rect x="58" y="46" width="10" height="10"/></g><rect x="43" y="64" width="14" height="20" rx="2" fill="#0f172a"/>',
];
const CELL_TINT = ['#ede9fe', '#fef3c7', '#e0f2fe', '#d1fae5', '#dbeafe', '#fce7f3'];

function miniCar(color, k) {
  return `<g class="m-car" id="CAR${k}"><path d="M0 52 L0 40 C0 33 5 30 14 29 L36 26 C44 8 56 4 74 4 L100 4 C114 4 122 14 128 28 L144 32 C150 34 152 38 152 44 L152 52 Z" fill="${color}"/><path d="M44 27 C52 14 60 10 74 10 L84 10 L84 28 Z" fill="#cfe8ff"/><path d="M90 10 L100 10 C108 10 114 17 118 28 L90 28 Z" fill="#cfe8ff"/><circle cx="36" cy="54" r="14" fill="#111827"/><circle cx="36" cy="54" r="6" fill="#d1d5db"/><circle cx="116" cy="54" r="14" fill="#111827"/><circle cx="116" cy="54" r="6" fill="#d1d5db"/><rect class="m-brake" x="-3" y="34" width="9" height="9" rx="2" fill="#ef4444" opacity="0"/><rect x="146" y="34" width="8" height="8" rx="2" fill="#fde68a"/></g>`;
}

const QUEUE_COLORS = ['#dc2626', '#2563eb', '#f59e0b', '#0f766e', '#7c3aed', '#e11d48', '#64748b', '#0891b2'];

/* ───────────── marcatura ───────────── */
export function motifMarkup(motif, id) {
  const SG = stageFor(motif);
  const open = `<div class="mot m-${motif}" id="${id}-mot" style="left:0;top:${SG.top}px;width:${SG.width}px;height:${SG.height}px">`;
  switch (motif) {
    case 'clock': {
      const ticks = Array.from({ length: 12 }, (_, i) => `<rect x="-3.5" y="-104" width="7" height="${i % 3 ? 12 : 20}" rx="3" fill="#0f172a" transform="rotate(${i * 30})"/>`).join('');
      const speed = [-60, 0, 60].map((y, i) => `<rect class="m-spd" x="${i % 2 ? 40 : 10}" y="${96 + y / 2 + i * 6}" width="${90 - i * 14}" height="9" rx="4.5" fill="#533afd" opacity="0"/>`).join('');
      const speedR = [-60, 0, 60].map((y, i) => `<rect class="m-spd" x="${600 - (i % 2 ? 20 : -10)}" y="${96 + y / 2 + i * 6}" width="${90 - i * 14}" height="9" rx="4.5" fill="#533afd" opacity="0"/>`).join('');
      const bell = (x, k) => `<g class="m-bell" id="${id}-b${k}" transform="translate(${x} 36)"><path d="M0 -26 C-18 -26 -24 -10 -24 6 L-24 20 L-32 30 H32 L24 20 L24 6 C24 -10 18 -26 0 -26 Z" fill="#fbbf24"/><circle cx="0" cy="38" r="8" fill="#f59e0b"/><circle cx="0" cy="-30" r="6" fill="#f59e0b"/></g>`;
      return `${open}<svg width="732" height="252" viewBox="0 0 732 252" fill="none" style="position:absolute;left:0;top:0;overflow:visible">
${speed}${speedR}
<circle class="m-ring" id="${id}-p0" cx="366" cy="126" r="120" stroke="#533afd" stroke-width="8" opacity="0"/><circle class="m-ring" id="${id}-p1" cx="366" cy="126" r="120" stroke="#fbbf24" stroke-width="8" opacity="0"/>
${bell(214, 0)}${bell(518, 1)}
<g id="${id}-clk" transform="translate(366 126)"><circle r="116" fill="#fff" stroke="#533afd" stroke-width="12"/>
<path id="${id}-arc" pathLength="100" d="M0 -92 A92 92 0 1 1 -0.01 -92" stroke="#fbbf24" stroke-width="12" stroke-linecap="round" stroke-dasharray="100 200" stroke-dashoffset="100" opacity=".9"/>
${ticks}<g id="${id}-hh"><rect x="-6" y="-62" width="12" height="62" rx="6" fill="#0f172a"/></g><g id="${id}-mh"><rect x="-4.5" y="-90" width="9" height="90" rx="4.5" fill="#dc2626"/></g><circle r="11" fill="#533afd"/></g></svg></div>`;
    }
    case 'queue': {
      const cars = Array.from({ length: 8 }, (_, k) => miniCar(QUEUE_COLORS[k % QUEUE_COLORS.length], k).replace('id="CAR', `id="${id}-car`)).join('');
      return `${open}<svg width="732" height="${SG.height}" viewBox="0 ${SG.crop} 732 ${SG.height}" fill="none" style="position:absolute;left:0;top:0;overflow:visible">
<rect x="-20" y="168" width="772" height="74" rx="14" fill="#374151"/><rect x="-20" y="162" width="772" height="10" fill="#9ca3af"/>
<g fill="#e5e7eb">${Array.from({ length: 9 }, (_, i) => `<rect x="${-10 + i * 90}" y="204" width="50" height="6" rx="3"/>`).join('')}</g>
<g id="${id}-light" transform="translate(676 100)"><rect x="-6" y="40" width="12" height="110" fill="#374151"/><rect x="-22" y="-20" width="44" height="76" rx="12" fill="#0f172a"/><circle id="${id}-lr" cx="0" cy="-2" r="11" fill="#ef4444"/><circle id="${id}-lg" cx="0" cy="32" r="11" fill="#22c55e" opacity=".25"/></g>
<g id="${id}-cars">${cars}</g></svg></div>`;
    }
    case 'money': {
      const coin = (k) => `<g class="m-coin" id="${id}-c${k}"><ellipse cx="0" cy="0" rx="34" ry="34" fill="#f59e0b"/><circle cx="0" cy="0" r="27" fill="#fbbf24" stroke="#d97706" stroke-width="4"/><path d="M-9 -2 H9 M0 -11 V9" stroke="#b45309" stroke-width="6" stroke-linecap="round"/></g>`;
      const note = (k, col) => `<g class="m-note" id="${id}-n${k}"><rect x="-96" y="-48" width="192" height="96" rx="12" fill="${col}"/><rect x="-86" y="-38" width="172" height="76" rx="7" fill="none" stroke="#fff" stroke-width="4" opacity=".7"/><circle cx="0" cy="0" r="26" fill="#fff" opacity=".85"/><path d="M-9 0 H9 M0 -10 V10" stroke="${col}" stroke-width="7" stroke-linecap="round"/></g>`;
      return `${open}<svg width="732" height="252" viewBox="0 0 732 252" fill="none" style="position:absolute;left:0;top:0;overflow:visible">
<ellipse cx="366" cy="236" rx="300" ry="12" fill="#0f172a" opacity=".1"/>
<g id="${id}-notes">${note(0, '#16a34a')}${note(1, '#533afd')}${note(2, '#f59e0b')}${note(3, '#0891b2')}</g>
<g id="${id}-coins">${Array.from({ length: 15 }, (_, k) => coin(k)).join('')}</g></svg></div>`;
    }
    case 'jobs': {
      const sym = (k) => {
        const i = k % 6;
        return `<div class="m-cell" style="top:${k * 216}px;background:${CELL_TINT[i]}"><svg width="130" height="130" viewBox="0 0 100 100">${JOB_ICONS[i]}</svg><i class="b1"></i><i class="b2"></i></div>`;
      };
      const cells = Array.from({ length: 25 }, (_, k) => sym(k)).join('');
      const reels = [0, 1, 2].map((r) => `<div class="m-reel" id="${id}-r${r}" style="left:${28 + r * 196}px"><div class="m-strip" id="${id}-s${r}">${cells}</div></div>`).join('');
      return `${open}${reels}<div class="m-win" id="${id}-win"></div><div class="m-lever" id="${id}-lev"><i></i><b></b></div><div class="m-spk" id="${id}-spk"></div></div>`;
    }
    case 'document': {
      const paper = (k) => `<div class="m-paper" id="${id}-p${k}"><i class="hd"></i><i class="l l0"></i><i class="l l1"></i><i class="l l2"></i><i class="l l3"></i><i class="mk"></i><svg class="stp" id="${id}-st${k}" width="132" height="132" viewBox="0 0 100 100" fill="none"><circle cx="50" cy="50" r="42" stroke="#059669" stroke-width="8"/><circle cx="50" cy="50" r="33" stroke="#059669" stroke-width="3" opacity=".6"/><path class="draw" pathLength="100" d="${CHECK_PATH}" stroke="#059669" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" transform="translate(9 9) scale(.8)"/></svg></div>`;
      return `${open}${paper(0)}${paper(1)}${paper(2)}</div>`;
    }
    case 'question':
    default:
      return `${open}<div class="m-q" id="${id}-q">?</div><div class="m-q2 a" id="${id}-q1">?</div><div class="m-q2 b" id="${id}-q2">?</div><div class="m-q2 c" id="${id}-q3">?</div><div class="m-qring" id="${id}-qr0"></div><div class="m-qring" id="${id}-qr1"></div></div>`;
  }
}

/* ───────────── tempi forti ───────────── */
export function motifSchedule(motif, t0, end) {
  const last = end - 0.45;
  const keep = (a) => a.filter((t) => t < last);
  switch (motif) {
    case 'clock': {
      const rings = keep(upTo(t0 + 0.5, 1.1, end));
      const bells = keep([t0 + 1.9, t0 + 3.9, t0 + 5.9, t0 + 7.9]);
      const pops = keep(upTo(t0 + 0.9, 0.5, end, 60));
      return { inT: r3(t0 + 0.08), rings, bells, pops, events: [{ t: t0 + 0.08, sfx: 'pop' }, ...rings.map((t) => ({ t, sfx: null })), ...bells.map((t) => ({ t, sfx: 'ding' }))] };
    }
    case 'queue': {
      const arrive = [0, 1, 2, 3, 4].map((j) => r3(t0 + 0.18 + 0.55 * j));
      // gancio breve: la prima partenza si anticipa (ma dopo l'ultimo arrivo) perché la scena non resti ferma prima dello stacco
      const c0 = Math.max(arrive[4] + 0.45, Math.min(t0 + 3.4, end - 1.25));
      const cycles = keep(upTo(c0, 1.4, end));
      return { arrive, cycles, light: keep(upTo(t0 + 1.4, 1.4, end)), events: [...arrive.map((t) => ({ t, sfx: 'pop' })), ...cycles.map((t) => ({ t, sfx: 'whoosh' }))] };
    }
    case 'money': {
      const drops = keep(Array.from({ length: 15 }, (_, j) => r3(t0 + 0.12 + 0.27 * j)));
      const notes = keep([t0 + 1.5, t0 + 2.8, t0 + 4.1, t0 + 5.4]);
      return { drops, notes, events: [...drops.filter((_, j) => j % 2 === 0).map((t) => ({ t, sfx: 'tick' })), ...notes.map((t) => ({ t, sfx: 'whoosh' }))] };
    }
    case 'jobs': {
      const spin1 = { start: r3(t0 + 0.12), stops: [r3(t0 + 1.45), r3(t0 + 2.0), r3(t0 + 2.55)] };
      const spin2 = { start: r3(t0 + 3.5), stops: [r3(t0 + 4.75), r3(t0 + 5.3), r3(t0 + 5.85)] };
      const spins = [spin1, ...(spin2.stops[2] < end ? [spin2] : [])];
      const win = spins.length > 1 ? r3(spin2.stops[2]) : r3(spin1.stops[2]);
      // Il 20-12 (job-2026-12-19) un gancio di 5,5 s non aveva spazio per il secondo giro: dopo la prima vincita
      // restava solo il lampeggio sottile della cornice, sotto la soglia del controllo, e la card risultava ferma
      // 1,67 s (da 3,8 a 5,47 s). I rulli respirano dalla fine delle scintille alla fine del gancio.
      const idle = waitPulse(win + JOBS_WIN_SETTLE, end);
      const idleEvents = idle ? Array.from({ length: idle.halves }, (_, k) => ({ t: r3(idle.start + k * idle.half), sfx: null })) : [];
      return { spins, win, idle, events: [{ t: spin1.start, sfx: 'whoosh' }, ...spin1.stops.map((t) => ({ t, sfx: 'thud' })), ...(spins.length > 1 ? [{ t: spin2.start, sfx: 'whoosh' }, ...spin2.stops.map((t) => ({ t, sfx: 'thud' })), { t: spin2.stops[2] + 0.1, sfx: 'ding' }] : []), ...idleEvents] };
    }
    case 'document': {
      const papers = keep([t0 + 0.08, t0 + 2.5, t0 + 4.9, t0 + 7.3]);
      return { papers, stamps: papers.map((t) => r3(t + 1.35)), events: papers.flatMap((t) => [{ t, sfx: 'whoosh' }, { t: t + 1.35, sfx: 'stamp' }]) };
    }
    case 'question':
    default: {
      const jumps = keep(upTo(t0 + 1.25, 1.2, end));
      return { drop: r3(t0 + 0.08), jumps, pops: keep([t0 + 0.9, t0 + 1.4, t0 + 1.9]), events: [{ t: t0 + 0.08, sfx: 'thud' }, ...jumps.map((t) => ({ t, sfx: 'pop' }))] };
    }
  }
}
