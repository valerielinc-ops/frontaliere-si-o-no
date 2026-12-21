// Markup + piano dei tempi di ogni tipo di scena.
//
// `markup(show, ctx)` → HTML della card (coordinate della card 732×676, testo in
//   colonna da 660 px: 36 px di margine ⇒ in pagina x 120..780, dentro la safe zone).
// `plan(show, ctx)`   → { data, beats }: numeri già calcolati dal dato (proporzioni,
//   lunghezze d'arco…) e istanti ASSOLUTI in secondi agganciati alle parole.
//   Il movimento vero (GSAP) sta in assets/runtime.js e legge solo questo piano.
//
// Ogni testo che arriva dal JSON passa da esc(): mai markup nel testo.
import { CHECK_PATH, CROSS_PATH, CROWN, STAMP_SEAL, SPARK, CURSOR, BELL, HEART, SITE_LOGO, pinSvg } from './icons.mjs';
import { esc, fitBlock, fitText, measureText, FONTS, MIN_FONT_PX, glueUnits, BREAKABLE, NBSP } from './text-fit.mjs';
import { projectMap } from './places.mjs';
import { normToken } from './align.mjs';
import { motifMarkup, motifSchedule, stageFor, waitPulse } from './motifs.mjs';
const r3 = (n) => Math.round(n * 1000) / 1000;

// La pulsazione d'attesa vive in motifs.mjs (la usa anche il motivo del gancio); qui la si riesporta.
export { WAIT_PULSE, waitPulse } from './motifs.mjs';

/**
 * Istante della copertina (scatto dal DOM del gancio): a titolo intero, opzioni entrate, motivo nel suo stato
 * migliore, mai oltre 0,2 s prima della fine. Una sola formula per build-explainer.mjs e per il piano del gancio,
 * che tiene ferme le pulsazioni d'attesa in quell'istante: la copertina resta quella di sempre.
 */
export function hookCoverTime({ end, words = [], optIn = [], motif = null }) {
  const lastOpt = Array.isArray(optIn) && optIn.length ? Math.max(...optIn) : 0;
  const lastWord = Array.isArray(words) && words.length ? Math.max(...words) : 0;
  const mo = motif ?? {};
  const motifBest = Math.max(0, ...['win', 'light', 'stamps', 'drops', 'arrive'].flatMap((k) => [mo[k]].flat()).filter((x) => Number.isFinite(x) && x < end - 0.4));
  return Math.min(end - 0.2, Math.max(1.2, lastWord + 0.5, lastOpt + 1.0, motifBest + 0.3));
}

/** Durata dell'entrata di una parola del titolo e di un'opzione del quiz (assets/runtime.js, B.hook). */
export const HOOK_WORD_IN = 0.17;
export const HOOK_OPTION_IN = 0.17;
/** Dopo lo scatto della copertina la pulsazione riparte con questo stacco: nello scatto tutto è fermo. */
const COVER_REST = 0.05;

export const CARD = Object.freeze({ x: 84, y: 352, w: 732, h: 676 });
export const PAD = 40;
export const IW = 660;
const D7 = FONTS.display700, T5 = FONTS.text500, T7 = FONTS.text700;
const TONE_COLOR = { ok: '#059669', warn: '#d97706', bad: '#dc2626' };

/** 1250 → «1.250», 12.5 → «12,5» (stesso formato nel runtime). */
export function fmtNum(v, decimals = 0) {
  const neg = v < 0;
  const fixed = Math.abs(v).toFixed(decimals);
  const [int, dec] = fixed.split('.');
  const g = int.length > 3 ? int.replace(/\B(?=(\d{3})+(?!\d))/gu, '.') : int;
  return `${neg ? '−' : ''}${g}${dec ? `,${dec}` : ''}`;
}

/** Cifre decimali che il valore richiede davvero (0-2): 5,3 resta 5,3, 64000 resta 64.000. */
export function decimalsOf(v) {
  if (!Number.isFinite(v) || Number.isInteger(v)) return 0;
  const f = String(Math.round(v * 100) / 100).split('.')[1];
  return Math.min(2, f ? f.length : 0);
}

const lines = (arr) => arr.map((l) => `<span class="ln">${esc(l)}</span>`).join('');
const wordLines = (arr) => arr.map((l) => `<span class="ln">${l.split(' ').map((w) => `<span class="wd">${esc(w)}</span>`).join(' ')}</span>`).join('');
const sty = (o) => Object.entries(o).map(([k, v]) => `${k}:${typeof v === 'number' && !/opacity|z-index|line-height|flex|font-weight/u.test(k) ? `${v}px` : v}`).join(';');

function kick(text, id, { maxWidth = 640, maxSize = 38 } = {}) {
  const f = fitBlock(text, { font: D7, maxWidth, maxHeight: 88, maxSize, lineHeight: 1.1 });
  return { html: `<div class="kick" id="${id}" style="font-size:${f.size}px;line-height:1.1">${lines(f.lines)}</div>`, h: f.height, fit: f };
}

// ─────────────────────────────────────────────────────────────────────────
export const SCENES = {
  // ── hook ────────────────────────────────────────────────────────────────
  hook: {
    markup(show, { id, motif }) {
      const opts = show.options ?? [];
      const k = show.kicker ? kick(show.kicker, `${id}-kick`) : null;
      const titleTop = k ? 40 + k.h + 12 : 46;
      if (!opts.length) {
        const f = fitBlock(show.title, { font: D7, maxWidth: IW, maxHeight: stageFor(motif).top - 14 - titleTop, maxSize: 124, lineHeight: 1.03 });
        return `${k ? `<div class="abs" style="left:${PAD}px;top:40px">${k.html}</div>` : ''}<h2 class="title" id="${id}-title" data-accent style="left:${PAD}px;top:${titleTop}px;font-size:${f.size}px;line-height:1.03">${wordLines(f.lines)}</h2>${motifMarkup(motif, id)}`;
      }
      const optH = 88, optGap = 14;
      const optBlock = opts.length * optH + (opts.length - 1) * optGap;
      const optTop = 676 - 40 - optBlock;
      const availH = optTop - 26 - titleTop;
      const f = fitBlock(show.title, { font: D7, maxWidth: IW, maxHeight: availH, maxSize: 96, lineHeight: 1.04 });
      const optHtml = opts.map((o, i) => {
        const of = fitText(o, { font: D7, maxWidth: 440, maxLines: 1, maxSize: 44 });
        return `<div class="opt" id="${id}-o${i}" style="top:${optTop + i * (optH + optGap)}px;left:${PAD}px"><span class="ltr">${'ABC'[i]}</span><span class="otxt" style="font-size:${of.size}px">${esc(of.lines[0])}</span><svg class="omark" width="52" height="52" viewBox="0 0 64 64" fill="none" stroke-linecap="round" stroke-linejoin="round"><path pathLength="100" class="draw ocheck" d="${CHECK_PATH}"/><path pathLength="100" class="draw ocross" d="${CROSS_PATH}"/></svg></div>`;
      }).join('');
      return `${k ? `<div class="abs" style="left:${PAD}px;top:40px">${k.html}</div>` : ''}<h2 class="title" id="${id}-title" data-accent style="left:${PAD}px;top:${titleTop}px;font-size:${f.size}px;line-height:1.04">${wordLines(f.lines)}</h2>${optHtml}`;
    },
    plan(show, ctx) {
      const opts = show.options ?? [];
      const n = opts.length;
      const t0 = ctx.ready;
      // parole del titolo: ognuna entra quando la voce la pronuncia (in ordine); se la voce non la dice,
      // entra a ritmo serrato. Mai più di 1,3 s dalla precedente: il gancio non aspetta.
      const tw = glueUnits(show.title).split(BREAKABLE).filter(Boolean);
      const wordT = [];
      let prev = t0 + 0.1 - 0.3, vAfter = t0 - 0.2;
      tw.forEach((w, k) => {
        if (ctx.frameZeroTitle) { wordT.push(0); return; }
        const hit = ctx.find(w.split(NBSP)[0], vAfter);
        let t;
        if (hit) { vAfter = hit.start + 0.01; t = Math.min(hit.start - 0.04, prev + 1.3); }
        else t = prev + 0.3;
        t = Math.max(t, prev + 0.16, t0 + 0.1);
        if (k === 0) t = Math.min(t, t0 + 0.14);
        wordT.push(r3(t)); prev = t;
      });
      // il titolo deve essere intero prima che la scena finisca (copertina e transizione): l'ultima parola entra
      // al più 0,7 s prima della fine; le parole che la voce dice tardi si anticipano, sempre ≥ 0,12 s l'una dall'altra
      const lastMax = ctx.end - 0.7;
      for (let k = wordT.length - 1; k >= 0; k--) {
        const cap = lastMax - (wordT.length - 1 - k) * 0.12;
        if (wordT[k] > cap) wordT[k] = r3(Math.max(cap, t0 + 0.05));
      }
      if (!ctx.frameZeroTitle) wordT.forEach((t, k) => { ctx.ev(t, 'title-word', true); if (k % 2 === 0) ctx.sfx(t, 'tick', 0.5); });
      ctx.ev(t0 + 0.05, 'hook-zoom', true); ctx.sfx(t0 + 0.02, 'thud', 0.8);
      let motifSch = null;
      if (!n) {
        motifSch = motifSchedule(ctx.motif, t0, ctx.end);
        motifSch.events.forEach((e) => { ctx.ev(e.t, `motif-${ctx.motif}`, true); if (e.sfx) ctx.sfx(e.t, e.sfx, 0.55); });
      }
      const optIn = opts.map((o, i) => ctx.cue(o, { frac: 0.18 + 0.2 * i }).t);
      const base = (wordT[wordT.length - 1] ?? t0) + 0.3;
      const inT = optIn.map((t, i) => Math.max(base + i * 0.16, Math.min(t - 0.25, t0 + 2.4 + i * 0.5)));
      const wrong = show.wrong ?? [];
      const reveal = n && wrong.length ? Math.min(Math.max(ctx.at(0.62), (inT[n - 1] ?? t0) + 1.2), ctx.end - 0.9) : null;
      inT.forEach((t) => { ctx.sfx(t, 'pop', 0.7); ctx.ev(t, 'option-in', true); });
      if (reveal !== null) { wrong.forEach((w, k) => ctx.sfx(reveal + k * 0.14, 'thud', 0.8)); ctx.sfx(reveal + 0.45, 'ding', 0.6); ctx.ev(reveal, 'quiz-reveal', true); }
      // Quiz (nessun motivo animato): mentre aspettano la voce le parole già entrate del titolo pulsano fino alla
      // successiva (o alla prima opzione), e ogni opzione pulsa dalla sua entrata alla soluzione (o allo stacco).
      // Le parole possono distare fino a 1,3 s: col solo ingresso di 0,34 s la card restava ferma 1,0 s, al limite
      // del controllo del gancio. Nell'istante della copertina tutto è fermo (la pulsazione si spezza lì).
      let pulse = null;
      if (n) {
        const cover = hookCoverTime({ end: ctx.end, words: wordT, optIn: inT });
        const around = (from, until) => (from < cover && cover < until
          ? [waitPulse(from, cover), waitPulse(cover + COVER_REST, until)]
          : [waitPulse(from, until)]).filter(Boolean);
        pulse = {
          words: wordT.map((t, k) => around(t + HOOK_WORD_IN, k + 1 < wordT.length ? wordT[k + 1] : (inT[0] ?? ctx.end))),
          options: inT.map((t) => around(t + HOOK_OPTION_IN, reveal ?? ctx.end)),
        };
      }
      return { data: { n, wrong, right: opts.map((_, i) => i).filter((i) => !wrong.includes(i)), motif: n ? null : ctx.motif }, beats: { titleIn: ctx.frameZeroTitle ? 0 : t0, frameZeroTitle: Boolean(ctx.frameZeroTitle), words: wordT, motif: motifSch, optIn: inT, reveal, ...(pulse ? { pulse } : {}) } };
    },
  },

  // ── number ──────────────────────────────────────────────────────────────
  number: {
    markup(show, { id }) {
      const k = kick(show.label, `${id}-kick`);
      const isText = typeof show.value === 'string';
      const dec = show.decimals ?? decimalsOf(show.value);
      const final = isText ? show.value : fmtNum(show.value, dec);
      const unit = show.unit ? String(show.unit) : '';
      let size = 200, valHtml, w, hVal;
      if (isText) {
        const f = fitBlock(final, { font: D7, maxWidth: IW - 20, maxHeight: 210, maxSize: 150, lineHeight: 1.02 });
        size = f.size; w = Math.round(Math.max(...f.lines.map((l) => measureText(l, D7, f.size)))); hVal = f.height;
        valHtml = `<span class="nb-val" id="${id}-val" data-qa-final="${esc(final)}" style="font-size:${size}px;line-height:1.02;white-space:normal">${f.lines.map((l) => `<span class="ln">${esc(l)}</span>`).join('')}</span>${unit ? `<span class="nb-unit" id="${id}-unit" style="font-size:${Math.round(Math.min(size * 0.5, 54))}px">${esc(unit)}</span>` : ''}`;
      } else {
        for (; size > 90; size -= 2) {
          const uw = unit ? 14 + measureText(unit, D7, size * 0.36) : 0;
          if (measureText(final, D7, size) + uw <= IW / 1.045) break;
        }
        w = Math.round(measureText(final, D7, size)); hVal = Math.round(size * 1.04);
        valHtml = `<span class="nb-val" id="${id}-val" data-qa-final="${esc(final)}" style="font-size:${size}px;min-width:${w}px">${esc(final)}</span>${unit ? `<span class="nb-unit" id="${id}-unit" style="font-size:${Math.round(size * 0.36)}px">${esc(unit)}</span>` : ''}`;
      }
      const note = show.note ? fitBlock(show.note, { font: T5, maxWidth: IW, maxHeight: 122, maxSize: 44, lineHeight: 1.16 }) : null;
      const wrapTop = Math.round(315 - hVal * 0.54);
      return `<div class="abs" style="left:${PAD}px;top:40px">${k.html}</div>
<div class="nb-panel" id="${id}-panel"></div>
<div class="nb-ring" id="${id}-ring"></div><div class="nb-ring r2" id="${id}-ring2"></div>
<div class="nb-wrap" id="${id}-wrap" data-accent style="top:${wrapTop}px;${isText ? 'flex-direction:column;align-items:center;gap:8px' : ''}">${valHtml}</div>
<div class="nb-line" id="${id}-line" style="width:${Math.min(IW, w)}px;left:${370 - Math.round(Math.min(IW, w) / 2)}px;top:${wrapTop + hVal + (isText && unit ? Math.round(Math.min(size * 0.5, 54)) + 14 : 0) + 6}px"></div>
${note ? `<div class="nb-note" id="${id}-note" style="font-size:${note.size}px;line-height:1.16;top:${Math.min(676 - 40 - note.height, 520)}px">${lines(note.lines)}</div>` : ''}`;
    },
    plan(show, ctx) {
      const isText = typeof show.value === 'string';
      const dec = show.decimals ?? decimalsOf(show.value);
      const digits = isText ? (show.value.match(/\d[\d'’.,]*/u) ?? [''])[0].replace(/\D/gu, '') : show.value;
      const c = ctx.cue(digits ? { num: digits } : '___', { frac: 0.1 });
      const t0 = Math.max(ctx.ready + 0.3, Math.min(c.t - 0.1, ctx.ready + 1.6));
      const dur = isText ? 0.5 : Math.min(1.4, Math.max(0.8, ctx.end - t0 - 1.2));
      const t1 = t0 + dur;
      if (!isText) for (let t = t0; t < t1 - 0.05; t += 0.085) ctx.sfx(t, 'tick', 0.5);
      ctx.sfx(t1, 'ding', 0.8);
      ctx.ev(t0, 'count-start', true); ctx.ev(t1, 'count-land', true);
      const noteT = show.note ? t1 + 0.35 : null;
      if (noteT) { ctx.ev(noteT, 'note-in', true); ctx.sfx(noteT, 'pop', 0.5); }
      return { data: { value: isText ? null : show.value, text: isText, decimals: dec, final: isText ? show.value : fmtNum(show.value, dec) }, beats: { count: [t0, t1], note: noteT },
        highlight: { at: t1, label: [isText ? show.value : fmtNum(show.value, dec), show.unit].filter(Boolean).join(' ') },
      };
    },
  },

  // ── compare ─────────────────────────────────────────────────────────────
  compare: {
    markup(show, { id }) {
      const k = show.title ? kick(show.title, `${id}-kick`) : null;
      const L = show.left, R = show.right;
      const sameUnit = L.unit === R.unit;
      const max = Math.max(L.value, R.value, 1e-9);
      const BASE = 450, MAXH = 240, MINH = 14;
      const cols = [L, R].map((o, i) => {
        const x = PAD + i * 360;
        const h = sameUnit ? Math.max(MINH, Math.round((MAXH * o.value) / max)) : MAXH;
        const lf = fitBlock(o.label, { font: D7, maxWidth: 300, maxHeight: 88, maxSize: 40, lineHeight: 1.08 });
        const nf = o.note ? fitBlock(o.note, { font: T5, maxWidth: 300, maxHeight: 78, maxSize: 34, lineHeight: 1.08 }) : null;
        const vt = fmtNum(o.value, decimalsOf(o.value));
        const vsize = (() => { let s = 64; while (s > MIN_FONT_PX && measureText(vt, D7, s) + 10 + measureText(o.unit, D7, s * 0.5) > 296 / 1.045) s--; return s; })();
        return `<div class="cmp-col" id="${id}-col${i}" style="left:${x}px;width:300px">
${i === 1 ? '<div class="cmp-reveal">' : ''}
<div class="cmp-val" id="${id}-val${i}" style="top:${BASE - h - 68}px;font-size:${vsize}px"><span class="cv" data-qa-final="${esc(vt)}">${esc(vt)}</span><span class="cu" style="font-size:${Math.round(vsize * 0.5)}px">${esc(o.unit)}</span></div>
<div class="cmp-bar ${i ? 'b-r' : 'b-l'}" id="${id}-bar${i}" style="top:${BASE - h}px;height:${h}px;width:${sameUnit ? 200 : 240}px;left:${sameUnit ? 50 : 30}px"></div>
<div class="cmp-lbl" id="${id}-lbl${i}" style="top:${BASE + 14}px;font-size:${lf.size}px;line-height:1.08">${lines(lf.lines)}</div>
${nf ? `<div class="cmp-note" id="${id}-note${i}" style="top:${BASE + 14 + lf.height + 8}px;font-size:${nf.size}px;line-height:1.08">${lines(nf.lines)}</div>` : ''}
${i === 1 ? '</div><div class="cmp-handle" aria-hidden="true"></div>' : ''}
</div>`;
      }).join('');
      const winner = L.value === R.value ? -1 : L.value > R.value ? 0 : 1;
      const lo = Math.min(L.value, R.value);
      const diff = sameUnit && lo > 0 && winner >= 0 ? `+${Math.round((Math.max(L.value, R.value) / lo - 1) * 100)}%` : '';
      return `${k ? `<div class="abs" style="left:${PAD}px;top:40px">${k.html}</div>` : ''}
<div class="cmp-base" style="top:${BASE}px"></div>${cols}
${winner >= 0 ? `<div class="cmp-crown" id="${id}-crown" style="left:${PAD + winner * 360 + 150 - 38}px;top:${BASE - Math.max(14, Math.round((240 * Math.max(L.value, R.value)) / max)) - 68 - 56}px">${CROWN}</div>` : ''}
${diff ? `<div class="cmp-diff-w" style="left:${PAD + winner * 360}px;top:${BASE - Math.max(14, Math.round((240 * Math.max(L.value, R.value)) / max)) + 18}px"><div class="cmp-diff" id="${id}-diff" data-accent>${esc(diff)}</div></div>` : ''}`;
    },
    plan(show, ctx) {
      const L = show.left, R = show.right;
      const sameUnit = L.unit === R.unit;
      const max = Math.max(L.value, R.value, 1e-9);
      const tl = Math.max(ctx.ready + 0.25, ctx.cue(L.label, { frac: 0.1 }).t - 0.3);
      const tr = Math.max(tl + 0.9, ctx.cue(R.label, { frac: 0.4, after: tl }).t - 0.3);
      const tEnd = tr + 1.2;
      const winner = L.value === R.value ? -1 : L.value > R.value ? 0 : 1;
      [tl, tr].forEach((t) => { ctx.sfx(t, 'whoosh', 0.35); ctx.ev(t, 'bar-grow', true); });
      ctx.sfx(tl + 0.9, 'ding', 0.5); ctx.sfx(tr + 0.9, 'ding', 0.6);
      const tBadge = tEnd + 0.15;
      if (winner >= 0) { ctx.sfx(tBadge, 'pop', 0.8); ctx.ev(tBadge, 'winner', true); }
      if (sameUnit) ctx.chart({ kind: 'bars', values: [L.value, R.value], sizes: [Math.max(14, Math.round((240 * L.value) / max)), Math.max(14, Math.round((240 * R.value) / max))], min: 14, unit: L.unit });
      return {
        data: { sameUnit, winner, values: [L.value, R.value], decimals: [decimalsOf(L.value), decimalsOf(R.value)], texts: [fmtNum(L.value, decimalsOf(L.value)), fmtNum(R.value, decimalsOf(R.value))] },
        beats: { left: tl, right: tr, badge: tBadge, dur: 1.1 },
        highlight: sameUnit && Math.min(L.value, R.value) > 0 && winner >= 0
          ? { at: tBadge, label: `+${Math.round((max / Math.min(L.value, R.value) - 1) * 100)}%` }
          : null,
      };
    },
  },

  // ── percent ─────────────────────────────────────────────────────────────
  percent: {
    markup(show, { id }) {
      const k = kick(show.label, `${id}-kick`);
      const R = 150, SW = 46, C = 2 * Math.PI * R;
      const rest = show.restLabel ? fitText(show.restLabel, { font: T7, maxWidth: 560, maxLines: 1, maxSize: 40 }) : null;
      return `<div class="abs" style="left:${PAD}px;top:40px">${k.html}</div>
<svg class="pc-svg" id="${id}-ring" width="360" height="360" viewBox="-180 -180 360 360" style="left:${(732 - 360) / 2}px;top:${rest ? 130 : 160}px">
<circle r="${R}" fill="none" stroke="#ede9ff" stroke-width="${SW}"/>
<circle id="${id}-arc" r="${R}" fill="none" stroke="#533afd" stroke-width="${SW}" stroke-linecap="round" transform="rotate(-90)" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${C.toFixed(2)}"/>
<g id="${id}-orb"><circle cx="0" cy="${-R}" r="${SW / 2 - 8}" fill="#fff" opacity=".9"/></g>
</svg>
<div class="pc-center" id="${id}-center" data-accent style="top:${(rest ? 130 : 160) + 180 - 56}px"><span class="pc-n" id="${id}-n" data-qa-final="${esc(fmtNum(show.value, decimalsOf(show.value)))}">${esc(fmtNum(show.value, decimalsOf(show.value)))}</span><span class="pc-u">%</span></div>
${rest ? `<div class="pc-rest" id="${id}-rest" style="font-size:${rest.size}px"><i class="dot"></i>${esc(rest.lines[0])}</div>` : ''}`;
    },
    plan(show, ctx) {
      const R = 150, C = 2 * Math.PI * R;
      const frac = show.value / 100;
      const c = ctx.cue({ num: show.value }, { frac: 0.12 });
      const t0 = Math.max(ctx.ready + 0.3, Math.min(c.t - 0.2, ctx.ready + 1.8));
      const dur = Math.min(1.6, Math.max(0.9, ctx.end - t0 - 1.4));
      for (let t = t0; t < t0 + dur - 0.05; t += 0.1) ctx.sfx(t, 'tick', 0.4);
      ctx.sfx(t0 + dur, 'ding', 0.8);
      ctx.ev(t0, 'ring-draw', true); ctx.ev(t0 + dur, 'ring-land', true);
      const restT = show.restLabel ? t0 + dur + 0.3 : null;
      if (restT) { ctx.ev(restT, 'rest-in', true); ctx.sfx(restT, 'pop', 0.5); }
      ctx.chart({ kind: 'arc', values: [show.value], sizes: [Math.round(C * frac * 100) / 100], total: Math.round(C * 100) / 100, max: 100 });
      return { data: { value: show.value, decimals: decimalsOf(show.value), dashOffset: Math.round(C * (1 - frac) * 100) / 100, C: Math.round(C * 100) / 100 }, beats: { draw: [t0, t0 + dur], rest: restT },
        highlight: { at: t0 + dur, label: `${fmtNum(show.value, decimalsOf(show.value))}%` },
      };
    },
  },

  // ── date ────────────────────────────────────────────────────────────────
  date: {
    markup(show, { id }) {
      const k = show.label ? kick(show.label, `${id}-kick`) : null;
      const mf = fitText(show.month.toUpperCase(), { font: D7, maxWidth: 400, maxLines: 1, maxSize: 56, letterSpacingEm: 0.06 });
      return `${k ? `<div class="abs" style="left:${PAD}px;top:40px">${k.html}</div>` : ''}
<div class="cal" id="${id}-cal" data-accent>
<i class="ring-l"></i><i class="ring-r"></i>
<div class="cal-head" style="font-size:${mf.size}px;letter-spacing:.06em">${esc(String(show.month).toUpperCase())}</div>
<div class="cal-day" id="${id}-day" data-qa-final="${esc(String(show.day))}">${esc(String(show.day))}</div>
<div class="cal-year">${esc(String(show.year))}</div>
<svg class="cal-mark" id="${id}-mark" width="360" height="260" viewBox="0 0 360 260" fill="none"><ellipse id="${id}-ell" cx="180" cy="130" rx="150" ry="108" stroke="#dc2626" stroke-width="10" stroke-linecap="round" transform="rotate(-6 180 130)"/></svg>
</div>`;
    },
    plan(show, ctx) {
      const c = ctx.cue({ num: show.day }, { frac: 0.35 });
      const tIn = ctx.ready + 0.05;
      const tRoll = Math.max(tIn + 0.5, Math.min(c.t - 0.35, tIn + 2.2));
      const tMark = tRoll + 0.8;
      ctx.sfx(tIn + 0.15, 'thud', 0.9);
      for (let t = tRoll; t < tRoll + 0.7; t += 0.07) ctx.sfx(t, 'tick', 0.4);
      ctx.sfx(tMark, 'stamp', 0.8);
      ctx.ev(tIn, 'calendar-drop', true); ctx.ev(tRoll, 'day-roll', true); ctx.ev(tMark, 'circle-draw', true);
      return { data: { day: show.day }, beats: { drop: tIn, roll: [tRoll, tRoll + 0.75], mark: tMark } };
    },
  },

  // ── steps ───────────────────────────────────────────────────────────────
  steps: {
    markup(show, { id }) {
      const k = kick(show.title, `${id}-kick`);
      const n = show.items.length;
      const top = 40 + k.h + 20, bottom = 640;
      const gap = 12;
      const rowH = Math.min(150, Math.floor((bottom - top - gap * (n - 1)) / n));
      const rows = show.items.map((it, i) => {
        const f = fitBlock(it, { font: D7, maxWidth: IW - 68 - 22, maxHeight: rowH - 14, maxSize: 44, lineHeight: 1.08 });
        return `<div class="stp" id="${id}-r${i}" style="top:${top + i * (rowH + gap)}px;height:${rowH}px"><span class="stp-n" id="${id}-n${i}"><b>${i + 1}</b><svg viewBox="0 0 64 64" fill="none" stroke-linecap="round" stroke-linejoin="round"><path pathLength="100" class="draw" d="${CHECK_PATH}"/></svg></span><span class="stp-t" style="font-size:${f.size}px;line-height:1.08">${lines(f.lines)}</span></div>`;
      }).join('');
      const lineTop = top + 34, lineH = (n - 1) * (rowH + gap);
      return `<div class="abs" style="left:${PAD}px;top:40px">${k.html}</div>
<div class="stp-line" id="${id}-line" style="left:${PAD + 31}px;top:${lineTop}px;height:${lineH}px"><i></i></div>${rows}`;
    },
    plan(show, ctx) {
      const n = show.items.length;
      const times = [];
      let prev = ctx.ready + 0.3;
      show.items.forEach((it, i) => {
        const first = it.split(/\s+/u)[0];
        const c = ctx.cue(first, { frac: (i + 0.3) / n, after: prev - 0.4 });
        const t = Math.max(prev + (i ? 0.9 : 0), Math.min(c.t - 0.2, ctx.end - 1.2 - (n - 1 - i) * 0.9));
        times.push(t); prev = t;
        ctx.sfx(t, 'pop', 0.7); ctx.ev(t, 'step-in', true);
        if (i > 0) { ctx.sfx(t + 0.1, 'tick', 0.6); }
      });
      return { data: { n }, beats: { rows: times } };
    },
  },

  // ── document ────────────────────────────────────────────────────────────
  document: {
    markup(show, { id }) {
      const tf = fitBlock(show.title, { font: D7, maxWidth: 540, maxHeight: 130, maxSize: 60, lineHeight: 1.06 });
      const n = show.lines.length;
      const bodyTop = 26 + tf.height + 58;
      const stampText = show.stamp ? String(show.stamp).toUpperCase() : null;
      const sf = stampText ? fitText(stampText, { font: D7, maxWidth: 300, maxLines: 1, maxSize: 52, letterSpacingEm: 0.05 }) : null;
      const ls = show.lines.map((l, i) => {
        const f = fitBlock(l, { font: T7, maxWidth: 540, maxHeight: 124, maxSize: 52, lineHeight: 1.12 });
        return `<div class="doc-l" id="${id}-l${i}"><span class="doc-mark" id="${id}-hl${i}"></span><span class="doc-t" style="font-size:${f.size}px;line-height:1.12">${lines(f.lines)}</span></div>`;
      }).join('');
      return `<div class="paper" id="${id}-paper" data-accent style="left:46px;top:50px;width:640px;height:590px">
<i class="fold"></i>
<div class="doc-title" style="font-size:${tf.size}px;line-height:1.06">${lines(tf.lines)}</div>
<div class="doc-rule" id="${id}-rule"></div>
<div class="doc-body" style="top:${bodyTop}px">${ls}</div>
${sf ? `<div class="stamp" id="${id}-stamp" style="font-size:${sf.size}px;letter-spacing:.05em">${esc(stampText)}</div>` : `<div class="seal-w" id="${id}-stamp">${STAMP_SEAL}</div>`}
</div>`;
    },
    plan(show, ctx) {
      const n = show.lines.length;
      const rule = ctx.ready + 0.35;
      const lt = [];
      let prev = rule + 0.3;
      show.lines.forEach((l, i) => {
        const c = ctx.cue(l.split(/\s+/u)[0], { frac: 0.2 + (0.45 * i) / n, after: prev });
        const t = Math.max(prev + 0.5, Math.min(c.t - 0.1, ctx.end - 2.0 - (n - 1 - i) * 0.8));
        lt.push(t); prev = t; ctx.sfx(t, 'pen', 0.5); ctx.ev(t, 'line-write', true);
      });
      const stampWord = show.stamp ? ctx.cue(show.stamp.split(/\s+/u)[0], { frac: 0.78 }) : { t: ctx.at(0.78) };
      const stamp = Math.min(Math.max(stampWord.t - 0.05, lt[n - 1] + 0.9), ctx.end - 0.7);
      ctx.sfx(stamp, 'stamp', 1); ctx.ev(rule, 'doc-in', true); ctx.ev(stamp, 'stamp-slam', true);
      // la carta respira finché non arriva la prima riga (la voce può farla attendere fino a CUE_MAX_LAG)
      const idle = waitPulse(ctx.ready + 0.65, lt[0]);
      return { data: { n, stamp: Boolean(show.stamp) }, beats: { rule, lines: lt, stamp, idle } };
    },
  },

  // ── map ─────────────────────────────────────────────────────────────────
  map: {
    markup(show, { id }) {
      const k = kick(show.title, `${id}-kick`);
      const MW = 660;
      const n = show.pins.length;
      const ROW = 50, GAP = 8;
      const legendH = n * ROW + (n - 1) * GAP;
      const mapTop = 40 + k.h + 16;
      const MH = Math.max(200, Math.min(430, 676 - 24 - legendH - mapTop - 14));
      const m = projectMap(show.pins, { width: MW, height: MH, pad: 46 });
      // pin troppo vicini (valichi a poche centinaia di metri): li allargo un poco perché le teste non si sovrappongano
      for (let it = 0; it < 12; it++) {
        for (let a = 0; a < m.pins.length; a++) {
          for (let b = a + 1; b < m.pins.length; b++) {
            const A = m.pins[a].xy, B = m.pins[b].xy;
            const dx = B[0] - A[0], dy = B[1] - A[1];
            if (Math.abs(dx) < 50 && Math.abs(dy) < 54) {
              const push = (50 - Math.abs(dx)) / 2 + 1;
              const dir = dx >= 0 ? 1 : -1;
              A[0] = Math.max(34, Math.min(MW - 34, A[0] - dir * push)); B[0] = Math.max(34, Math.min(MW - 34, B[0] + dir * push));
            }
          }
        }
      }
      const poly = (pts) => pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join(' ') + ' Z';
      const pinHtml = m.pins.map((p, i) => {
        const c = TONE_COLOR[p.tone ?? 'ok'];
        return `<div class="mp" id="${id}-p${i}" style="left:${p.xy[0]}px;top:${p.xy[1]}px"><i class="ripple" id="${id}-rp${i}" style="border-color:${c}"></i>${pinSvg(c, { dot: false })}<span class="pnum">${i + 1}</span></div>`;
      }).join('');
      // legenda sotto la mappa: una riga per pin, numero uguale a quello sul pin (niente etichette sovrapposte)
      const legTop = mapTop + MH + 14;
      const lblHtml = m.pins.map((p, i) => {
        const tone = p.tone ?? 'ok';
        const val = p.value ? String(p.value) : '';
        const nf = fitText(p.label, { font: D7, maxWidth: 660 - 24 - 46 - 14 - (val ? measureText(val, D7, 32) * 1.045 + 24 + 12 : 0), maxLines: 1, maxSize: 34 });
        return `<div class="mlb t-${tone}" id="${id}-b${i}" style="left:${PAD}px;top:${legTop + i * (ROW + GAP)}px;width:${MW}px;height:${ROW}px"><span class="mnum" style="background:${TONE_COLOR[tone]}">${i + 1}</span><span class="mn" style="font-size:${nf.size}px">${esc(nf.lines[0])}</span>${val ? `<span class="mv" style="background:${TONE_COLOR[tone]}">${esc(val)}</span>` : ''}</div>`;
      }).join('');
      // linea fra i pin: un segmento per pin, disegnato quando il pin atterra
      const route = m.pins.map((p, i) => (i === 0 ? '' : `<path id="${id}-seg${i}" class="draw" pathLength="100" d="M${m.pins[i - 1].xy[0]} ${m.pins[i - 1].xy[1] - 8} L${p.xy[0]} ${p.xy[1] - 8}" stroke="#0f172a" stroke-width="6" stroke-linecap="round" opacity=".6"/>`)).join('');
      return `<div class="abs" style="left:${PAD}px;top:40px">${k.html}</div>
<div class="map" id="${id}-map" style="left:${PAD}px;top:${mapTop}px;width:${MW}px;height:${MH}px">
<svg width="${MW}" height="${MH}" viewBox="0 0 ${MW} ${MH}" style="position:absolute;left:0;top:0;overflow:visible">
<defs><clipPath id="${id}-clip"><rect x="0" y="0" width="${MW}" height="${MH}" rx="28"/></clipPath></defs>
<rect id="${id}-land" x="0" y="0" width="${MW}" height="${MH}" rx="28" fill="#e8eef8"/>
<g clip-path="url(#${id}-clip)">
<path id="${id}-lm" d="${poly(m.maggiore)}" fill="#a9d8ff"/>
<path id="${id}-ll" d="${poly(m.lugano)}" fill="#a9d8ff"/>
<path id="${id}-tic" d="${poly(m.outline)}" fill="#ddd6ff" fill-opacity=".9" stroke="#533afd" stroke-width="5" stroke-linejoin="round" stroke-dasharray="14 10"/>
</g>${route}
</svg>${pinHtml}</div>${lblHtml}`;
    },
    plan(show, ctx) {
      const pins = show.pins;
      const times = [];
      let prev = ctx.ready + 0.9;
      pins.forEach((p, i) => {
        const c = ctx.cue(p.place.split(/\s+/u)[0], { frac: 0.15 + (0.6 * i) / pins.length, after: prev });
        const t = Math.max(prev + (i ? 0.55 : 0), Math.min(c.t - 0.25, ctx.end - 1.0 - (pins.length - 1 - i) * 0.55));
        times.push(t); prev = t;
        ctx.sfx(t + 0.28, 'thud', 0.7); ctx.sfx(t + 0.5, 'pop', 0.5); ctx.ev(t, 'pin-drop', true);
      });
      ctx.ev(ctx.ready + 0.1, 'map-draw', true);
      return { data: { n: pins.length, tones: pins.map((p) => p.tone ?? 'ok') }, beats: { draw: ctx.ready + 0.1, pins: times } };
    },
  },

  // ── ranking ─────────────────────────────────────────────────────────────
  ranking: {
    // `group` = { total, before: [item già svelati dalle scene precedenti], mine: [item di questa scena] }
    markup(show, { id, group }) {
      const g = group ?? { total: show.items.length, before: [], mine: show.items };
      const k = kick(show.title, `${id}-kick`);
      const n = g.total;
      const top = 40 + k.h + 38, bottom = 650, gap = 8;
      const rowH = Math.min(112, Math.floor((bottom - top - gap * (n - 1)) / n));
      const byRank = new Map([...g.before, ...g.mine].map((it) => [it.rank, it]));
      const rows = Array.from({ length: n }, (_, idx) => {
        const rank = idx + 1;
        const it = byRank.get(rank);
        const style = `top:${top + idx * (rowH + gap)}px;height:${rowH}px`;
        const slot = `<div class="rk-slot" id="${id}-g${rank}" style="${style}"><span class="rk-n">${rank}</span><i></i></div>`;
        if (!it) return slot;
        const val = it.value ? String(it.value) : '';
        const vw = val ? Math.ceil(measureText(val, D7, 34) * 1.045 + 30) : 0;
        const tw = IW - 72 - 18 - (vw ? vw + 14 : 0) - 14;
        const tf = fitText(it.title, { font: D7, maxWidth: tw, maxLines: 2, maxSize: 40, minSize: 30 });
        const showSub = it.subtitle && tf.lines.length === 1;
        const sf = showSub ? fitText(it.subtitle, { font: T5, maxWidth: tw, maxLines: 1, maxSize: 34, minSize: 28 }) : null;
        const row = `<div class="rk${rank === 1 ? ' first' : ''}" id="${id}-r${rank}" style="${style}"><span class="rk-n" id="${id}-n${rank}">${rank}</span><span class="rk-tx" style="width:${tw}px"><span class="rk-t" style="font-size:${tf.size}px;line-height:1.06">${lines(tf.lines)}</span>${sf ? `<span class="rk-s" style="font-size:${sf.size}px">${esc(sf.lines[0])}</span>` : ''}</span>${val ? `<span class="rk-v" style="font-size:34px">${esc(val)}</span>` : ''}${rank === 1 ? `<span class="rk-crown" id="${id}-crown">${CROWN}</span>` : ''}</div>`;
        return slot + row;
      }).join('');
      return `<div class="abs" style="left:${PAD}px;top:40px">${k.html}</div>${rows}<div class="rk-conf" id="${id}-conf"></div>`;
    },
    plan(show, ctx) {
      const g = ctx.group ?? { total: show.items.length, before: [], mine: show.items };
      const mine = [...g.mine].sort((a, b) => b.rank - a.rank); // dal posto più basso verso il primo
      const m = mine.length;
      const ORD = { 1: /^prim/, 2: /^second/, 3: /^terz/, 4: /^quart/, 5: /^quint/ };
      const times = {};
      let prev = ctx.ready + 0.3;
      mine.forEach((it, k) => {
        // ancoraggio: la parola della posizione («quinto», «5») e poi quelle del titolo, tutte DOPO la precedente
        const keyWords = it.title.split(/\s+/u).map(normToken).filter((w) => w.length >= 4);
        const hit = ctx.find(ORD[it.rank] ?? '___', prev - 0.05) ?? ctx.find({ num: it.rank }, prev - 0.05) ?? keyWords.map((w) => ctx.find(w, prev - 0.05)).find(Boolean);
        const slotEnd = ctx.end - 1.0 - (m - 1 - k) * 0.9;
        const fallback = ctx.ready + 0.4 + ((k + 0.3) / m) * (ctx.end - ctx.ready - 1.6);
        const raw = hit ? hit.start - 0.1 : fallback;
        const t = Math.max(prev + (k ? 0.8 : 0), Math.min(raw, slotEnd));
        times[it.rank] = r3(t); prev = t;
        const first = it.rank === 1;
        ctx.sfx(t, first ? 'whoosh' : 'pop', first ? 0.6 : 0.75); ctx.ev(t, first ? 'winner' : 'rank-in', true);
      });
      // il posto vuoto pulsa finché la voce non lo nomina, senza buchi fermi
      const pulse = {};
      for (const it of mine) { const w = waitPulse(ctx.ready + 0.2, times[it.rank]); if (w) pulse[it.rank] = w; }
      const win = times[1] ?? null;
      if (win !== null) { ctx.sfx(win + 0.3, 'ding', 1); ctx.sfx(win + 0.35, 'confetti', 0.8); }
      return { data: { total: g.total, before: g.before.map((i) => i.rank), mine: mine.map((i) => i.rank), hasFirst: win !== null }, beats: { times, win, pulse } };
    },
  },

  // ── follow ──────────────────────────────────────────────────────────────
  follow: {
    markup(show, { id }) {
      const f = fitBlock(show.text, { font: D7, maxWidth: IW, maxHeight: 190, maxSize: 62, lineHeight: 1.08 });
      return `<div class="fl-prof" id="${id}-prof"><span class="fl-av">${SITE_LOGO}</span><span class="fl-nm"><b>frontaliere</b><em>ticino</em><b>.ch</b></span></div>
<div class="fl-text" id="${id}-text" style="top:240px;font-size:${f.size}px;line-height:1.08">${lines(f.lines)}</div>
<div class="fl-btn" id="${id}-btn" data-accent style="top:${240 + f.height + 56}px"><span class="fl-a" id="${id}-la">Segui</span><span class="fl-b" id="${id}-lb"><svg width="52" height="52" viewBox="0 0 64 64" fill="none" stroke-linecap="round" stroke-linejoin="round"><path pathLength="100" class="draw" d="${CHECK_PATH}"/></svg>Seguito</span></div>
<div class="fl-bell" id="${id}-bell" style="top:${240 + f.height + 76}px">${BELL}</div>
<div class="fl-hearts" id="${id}-hearts" style="top:${240 + f.height + 24}px">${[0, 1, 2, 3].map((i) => `<span class="ht h${i}">${HEART}</span>`).join('')}</div>
<div class="fl-cursor" id="${id}-cursor">${CURSOR}</div>`;
    },
    plan(show, ctx) {
      const c = ctx.cue(/^segu/u, { frac: 0.55 });
      const tap = Math.max(ctx.ready + 1.6, Math.min(c.t + 0.15, ctx.end - 1.4));
      const move = tap - 1.0;
      ctx.sfx(move, 'whoosh', 0.3); ctx.sfx(tap, 'tap', 0.9); ctx.sfx(tap + 0.12, 'ding', 0.7);
      ctx.ev(ctx.ready + 0.1, 'profile-in', true); ctx.ev(move, 'cursor-move', true); ctx.ev(tap, 'follow-tap', true);
      return { data: {}, beats: { move, tap } };
    },
  },

  // ── recap ───────────────────────────────────────────────────────────────
  recap: {
    markup(show, { id }) {
      const k = kick(show.title, `${id}-kick`);
      const n = show.rows.length;
      const top = 40 + k.h + 18, gap = 12, bottom = 642;
      const rowH = Math.floor((bottom - top - gap * (n - 1)) / n);
      const rows = show.rows.map((r, i) => {
        const bw = Math.ceil(measureText(String(r.badge).toUpperCase(), D7, 32, 0.04) * 1.045 + 44);
        const side = fitBlock(r.text, { font: D7, maxWidth: IW - bw - 24 - 62, maxHeight: rowH - 16, maxSize: 44, maxLines: 2, lineHeight: 1.08 });
        let html;
        if (!side.truncated && side.lines.length <= 2) {
          html = `<span class="rc-b" style="width:${bw}px">${esc(String(r.badge).toUpperCase())}</span><span class="rc-t" style="font-size:${side.size}px;line-height:1.08;width:${IW - bw - 24 - 62}px">${lines(side.lines)}</span>`;
        } else {
          const full = fitBlock(r.text, { font: D7, maxWidth: IW - 62, maxHeight: rowH - 56, maxSize: 44, lineHeight: 1.08 });
          html = `<span class="rc-b" style="width:${bw}px">${esc(String(r.badge).toUpperCase())}</span><span class="rc-t rc-st" style="font-size:${full.size}px;line-height:1.08">${lines(full.lines)}</span>`;
        }
        return `<div class="rc" id="${id}-r${i}" style="top:${top + i * (rowH + gap)}px;height:${rowH}px">${html}<span class="rc-ck" id="${id}-ck${i}"><svg viewBox="0 0 64 64" fill="none" stroke-linecap="round" stroke-linejoin="round"><path pathLength="100" class="draw" d="${CHECK_PATH}"/></svg></span></div>`;
      }).join('');
      return `<div class="abs" style="left:${PAD}px;top:40px">${k.html}</div>${rows}`;
    },
    plan(show, ctx) {
      const n = show.rows.length;
      const times = [];
      let prev = ctx.ready + 0.3;
      show.rows.forEach((r, i) => {
        const c = ctx.cue(r.badge, { frac: (i + 0.25) / n, after: prev });
        const t = Math.max(prev + (i ? 0.8 : 0), Math.min(c.t - 0.25, ctx.end - 1.0 - (n - 1 - i) * 0.8));
        times.push(t); prev = t; ctx.sfx(t, 'pop', 0.7); ctx.sfx(t + 0.3, 'tick', 0.7); ctx.ev(t, 'recap-row', true);
      });
      return { data: { n }, beats: { rows: times } };
    },
  },
};

// ── outro (a tutto schermo, non dentro la card) ─────────────────────────────
/** Dove cade ogni blocco dell'outro; `zone` è la fascia verticale occupata dal testo (i coriandoli non ci passano). */
export function outroLayout(show, { wide = false } = {}) {
  const q = fitBlock(show.question, { font: D7, maxWidth: IW, maxHeight: 340, maxSize: 112, lineHeight: 1.03 });
  const cta = fitText(show.cta, { font: D7, maxWidth: 560, maxLines: 1, maxSize: 46 });
  const nn = (show.next ?? []).length;
  const next = (show.next ?? []).map((n) => fitText(n, { font: D7, maxWidth: nn > 1 ? 330 : wide ? 680 : 560, maxLines: 1, maxSize: 36, minSize: wide ? 22 : 28 }));
  const qTop = 396;
  const ctaTop = qTop + q.height + 56;
  const chipsTop = ctaTop + 138;
  const rows = next.length ? Math.ceil(next.length / 2) : 0;
  const bottom = (next.length ? chipsTop + rows * 62 : ctaTop + 112) + 24;
  return { q, cta, next, qTop, ctaTop, chipsTop, zone: { top: 310, bottom, left: 80, right: 830 } };
}

export function outroMarkup(show, opts) {
  const { q, cta, next, qTop, ctaTop, chipsTop } = outroLayout(show, opts);
  return `<div id="o-logo" class="o-logo"><b>frontaliere</b><em>ticino</em><b>.ch</b></div>
<h2 id="o-q" class="o-q" style="top:${qTop}px;font-size:${q.size}px;line-height:1.03">${wordLines(q.lines)}</h2>
<div id="o-btn" class="o-btn" style="top:${ctaTop}px"><span class="o-btn-in" style="font-size:${cta.size}px">${esc(cta.lines[0])}<svg width="46" height="46" viewBox="0 0 46 46" fill="none"><path d="M8 23 H36 M24 11 L36 23 L24 35" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></svg></span></div>
${next.length ? `<div id="o-next" class="o-next" style="top:${chipsTop}px">${next.map((f, i) => `<span class="o-chip" id="o-c${i}" style="font-size:${f.size}px">${esc(f.lines[0])}</span>`).join('')}</div>` : ''}`;
}

export function outroPlan(show, ctx) {
  const a = ctx.start;
  const btn = ctx.cue(/^(scriv|segu|commen|condivid|salv|iscriv|mand|invi)/u, { frac: 0.5 }).t;
  const tBtn = Math.max(a + 1.0, Math.min(btn - 0.2, ctx.end - 2.0));
  ctx.ev(a, 'outro-in', true); ctx.ev(tBtn, 'cta-in', true);
  ctx.sfx(a + 0.1, 'whoosh', 0.6); ctx.sfx(a + 0.35, 'confetti', 0.8); ctx.sfx(tBtn, 'pop', 0.8);
  const nextT = (show.next ?? []).map((_, i) => { const t = tBtn + 0.5 + i * 0.28; ctx.sfx(t, 'pop', 0.45); ctx.ev(t, 'chip-in', true); return t; });
  return { data: { next: (show.next ?? []).length }, beats: { cta: tBtn, next: nextT } };
}

export { SPARK, normToken };
