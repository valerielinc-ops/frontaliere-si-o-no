// JSON del copione + tempi allineati → progetto HyperFrames (un solo index.html).
//
// Funzione PURA (nessun I/O, nessun orologio, nessun Math.random): stesso input,
// stessa uscita byte per byte. Restituisce l'HTML e il «piano» (istanti assoluti,
// effetti sonori, eventi visivi, grafici con le loro proporzioni) che serve anche
// a audio.mjs (SFX) e qa.mjs (cadenza degli eventi, proporzioni dal dato).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sceneBounds, normToken } from './align.mjs';
import { endsSentence } from './abbreviations.mjs';
import { scenerySvg, sceneryVariant } from './scenery.mjs';
import { SCENES, CARD, outroMarkup, outroPlan, outroLayout } from './scenes.mjs';
import { defaultMotif, rankingGroups } from './script-schema.mjs';
import { esc, fitText, measureText, FONTS } from './text-fit.mjs';
import { rng, seedFrom } from './wav.mjs';
import { CONFIG } from './config.mjs';

const ASSETS = fileURLToPath(new URL('../assets/', import.meta.url));
const read = (f) => readFileSync(`${ASSETS}${f}`, 'utf8');
const articlePresentation = (file, enabled) => {
  const content = read(file);
  return enabled ? content : content.split('/* Regia articolo verticale */')[0];
};

const RHYTHM_TEXT = {
  it: { index: 'In questo video', save: 'Salvalo' },
  en: { index: 'In this video', save: 'Save it' },
  de: { index: 'In diesem Video', save: 'Speichern' },
  fr: { index: 'Dans cette vidéo', save: 'Enregistrer' },
};

export function resolveExplainerTheme(id, choice = 'attuale') {
  if (choice === 'ab') return createHash('sha256').update(id).digest()[0] < 128 ? 'attuale' : 'collage';
  if (choice === 'attuale' || choice === 'collage' || choice === '') return choice || 'attuale';
  throw new Error(`tema explainer non valido: «${choice}» (attuale, collage o ab)`);
}

export const FPS = 30;
export const WIDTH = 1080;
export const HEIGHT = 1920;
const PORTRAIT = Object.freeze({ width: WIDTH, height: HEIGHT, cardRect: CARD });
const LANDSCAPE = Object.freeze({
  width: 1920, height: 1080, cardRect: Object.freeze({ ...CARD, x: 154, y: 147 }),
  safe: Object.freeze({ x: 96, y: 120, w: 1728, h: 768 }),
  maxVideoBytes: 8_000_000, maxCoverBytes: 200_000,
});

export function explainerLayout(format = 'portrait') {
  if (format === 'portrait') return PORTRAIT;
  if (format === 'landscape') return LANDSCAPE;
  throw new Error(`formato explainer non valido: «${format}» (portrait o landscape)`);
}

export function voiceDisclosure(language, format) {
  if (format !== 'landscape') return CONFIG.disclosure.aiVoiceText;
  return {
    it: 'Voce generata automaticamente',
    en: 'Computer-generated voice',
    de: 'Computergenerierte Stimme',
    fr: 'Voix générée automatiquement',
  }[language ?? 'it'];
}

export const TAIL_SEC = 1.3;
export const WIPE_DUR = 1.15;
export const CUE_MAX_LAG = 1.2;
/** istante (s dall'inizio della corsa) in cui il vagone centrale copre l'intera card */
export const WIPE_SWAP = 0.559;
const TRANSITION_D = { slide: 0.6, flip: 0.62, stack: 0.62, drop: 0.78, zoom: 0.5, train: WIPE_DUR, night: 0.6 };
const VARIANTS = ['slide', 'flip', 'stack', 'drop', 'zoom'];
const r3 = (n) => Math.round(n * 1000) / 1000;

export function transitionVariants(n, seed = 0) {
  // quali ingressi (indice scena) hanno la tendina del treno: 1 o 2 per video
  const train = new Set();
  if (n >= 8) { train.add(Math.round(n * 0.35)); train.add(Math.round(n * 0.7)); }
  else train.add(Math.round(n * 0.45));
  const out = [];
  // l'ordine delle transizioni parte da un punto che dipende dal seme (stesso id = stesso ordine)
  let k = seed % VARIANTS.length;
  for (let i = 1; i < n; i++) {
    if (i === n - 1) out[i] = 'night';
    else if (train.has(i)) out[i] = 'train';
    else { out[i] = VARIANTS[k % VARIANTS.length]; k++; }
  }
  return out;
}

function matcher(m) {
  if (typeof m === 'function') return m;
  if (m instanceof RegExp) return (w) => m.test(w.norm);
  if (m && typeof m === 'object' && 'num' in m) {
    const target = String(m.num).replace(/\D/gu, '');
    return (w) => /\d/u.test(w.text) && w.text.replace(/\D/gu, '') === target;
  }
  const n = normToken(m);
  return (w) => w.norm === n || (n.length >= 3 && w.norm.startsWith(n)) || (n.length >= 4 && w.norm.includes(n));
}

/** Parole chiave (cifre, % e quelle indicate in `emphasis`) — pillola ambra + punch. */
export function isKeyWord(w, emphasis = []) {
  if (/\d/u.test(w.text)) return true;
  const n = w.norm;
  return emphasis.some((e) => { const x = normToken(e); return x && (n === x || (x.length >= 4 && n.startsWith(x))); });
}

export function captionGroups(words) {
  const groups = [];
  let cur = [];
  const flush = () => { if (cur.length) { groups.push(cur); cur = []; } };
  words.forEach((w, i) => {
    if (cur.length && words[cur[cur.length - 1]].scene !== w.scene) flush();
    cur.push(i);
    const text = cur.map((k) => words[k].text).join(' ');
    const fits = fitText(text, { font: FONTS.display700, maxWidth: 612, maxLines: 2, maxSize: 58, minSize: 44 });
    if (fits.truncated || fits.size < 44) { cur.pop(); flush(); cur.push(i); }
    const end = endsSentence(w.text);
    const comma = /,$/u.test(w.text);
    if (cur.length >= 4 || end || (comma && cur.length >= 2)) flush();
  });
  flush();
  // niente gruppi da una parola sola (se unibili)
  for (let g = 0; g < groups.length - 1; g++) {
    const a = groups[g], b = groups[g + 1];
    if (a.length === 1 && !endsSentence(words[a[0]].text) && words[a[0]].scene === words[b[0]].scene && a.length + b.length <= 4) {
      const t = [...a, ...b].map((k) => words[k].text).join(' ');
      if (!fitText(t, { font: FONTS.display700, maxWidth: 612, maxLines: 2, maxSize: 58, minSize: 44 }).truncated) { groups.splice(g, 2, [...a, ...b]); g--; }
    }
  }
  return groups;
}

const CLAUSE_SCENES = {
  article: new Set(['number', 'date', 'document', 'percent', 'compare', 'steps', 'follow', 'recap', 'outro']),
  job: new Set(['ranking', 'document', 'follow']),
};

function captionMarkup(words, groups, scenes, clauseScenes, prominentHook) {
  const plan = [];
  const html = groups.map((idxs, g) => {
    const text = idxs.map((k) => words[k].text).join(' ');
    const scene = scenes[words[idxs[0]].scene];
    const prominent = clauseScenes?.has(scene.type) === true
      || (prominentHook && scene.type === 'hook' && words[idxs[0]].start > 0);
    const f = fitText(text, { font: FONTS.display700, maxWidth: prominent ? 626 : 612, maxLines: 2, maxSize: prominent ? 72 : 58, minSize: 44 });
    // righe come le ha calcolate la misura: niente a-capo del browser
    let pos = 0;
    const lineIdx = f.lines.map((l) => { const n = l.split(' ').length; const r = idxs.slice(pos, pos + n); pos += n; return r; });
    const emph = scene.emphasis ?? [];
    const first = words[idxs[0]], last = words[idxs[idxs.length - 1]];
    const nextFirst = groups[g + 1] ? words[groups[g + 1][0]].start : Infinity;
    const start = Math.max(0.05, first.start - 0.05);
    const end = Math.min(last.end + 0.2, nextFirst - 0.07);
    plan.push({
      id: `g${g}`, start: r3(start), end: r3(Math.max(end, start + 0.2)),
      ...(prominent ? { prominent } : {}),
      words: idxs.map((k) => ({ id: `w${k}`, i: k, start: r3(words[k].start), end: r3(words[k].end), key: isKeyWord(words[k], emph) })),
    });
    return `<div class="grp${prominent ? ' clause' : ''}" id="g${g}" style="font-size:${f.size}px"><div class="gbox">${lineIdx.map((r) => `<div class="gl">${r.map((k) => `<span class="cw" id="w${k}" style="font-size:${f.size}px">${esc(words[k].text)}</span>`).join('')}</div>`).join('')}</div></div>`;
  }).join('\n');
  return { html, plan };
}

/**
 * @param {object} script  copione già normalizzato (normalizeScript)
 * @param {{ words: object[], duration: number, voiceEnd?: number }} aligned  parole con tempo (allineate) e durata totale del video
 * @param {{ format?: "portrait"|"landscape", theme?: "attuale"|"collage"|"ab" }} [opts]
 */
export function composeExplainer(script, aligned, opts = {}) {
  const format = opts.format ?? 'portrait';
  const theme = resolveExplainerTheme(script.id, opts.theme);
  const rhythmText = RHYTHM_TEXT[script.language ?? 'it'];
  const includeAiDisclosure = opts.includeAiDisclosure ?? true;
  const { width, height, cardRect, safe } = explainerLayout(format);
  const scenes = script.scenes;
  const N = scenes.length;
  const words = aligned.words.map((w) => ({ ...w, norm: normToken(w.text) }));
  const duration = aligned.duration;
  const bounds = sceneBounds(words, N, duration);
  const env = sceneryVariant(script.id, script.kind, script.day);
  const variants = transitionVariants(N, env.transitionSeed);
  const sfxList = [];
  const events = [];
  const charts = [];
  const sfx = (t, name, gain = 1) => sfxList.push({ t: r3(t), name, gain });
  const ev = (t, kind, major = true) => events.push({ t: r3(t), kind, major });

  // ── passaggi di scena ────────────────────────────────────────────────────
  const tr = [];
  for (let i = 1; i < N; i++) {
    const v = variants[i];
    const d = TRANSITION_D[v];
    const c = Math.max(bounds[i].start - 0.1, bounds[i - 1].wordStart + 0.9);
    const t = { variant: v, c: r3(c), d };
    if (v === 'train') t.wipeStart = r3(c - WIPE_SWAP);
    tr[i] = t;
    ev(v === 'train' ? t.wipeStart : c - 0.3, `transition-${v}`, true);
    sfx(c - 0.28, 'whoosh', 0.7);
  }
  const outroTr = tr[N - 1];

  // ── scene ────────────────────────────────────────────────────────────────
  const outroIdx = N - 1;
  const planScenes = [];
  const markups = [];
  const highlights = [];
  // classifica raccontata in più scene consecutive: ogni scena sa cosa è già stato svelato
  const rankGroupOf = {};
  for (const g of rankingGroups(scenes)) {
    const all = g.flatMap((gi) => scenes[gi].show.items);
    g.forEach((gi, pos) => {
      rankGroupOf[gi] = { total: all.length, before: g.slice(0, pos).flatMap((x) => scenes[x].show.items), mine: scenes[gi].show.items };
    });
  }
  for (let i = 0; i < outroIdx; i++) {
    const sc = scenes[i];
    const b = bounds[i];
    const ready = i === 0 ? 0.25 : r3(tr[i].c + 0.08);
    const leave = r3(tr[i + 1].c - (tr[i + 1].variant === 'train' ? 0.05 : 0.3));
    const sw = words.map((w, gi) => ({ ...w, gi })).filter((w) => w.scene === i);
    const ctx = {
      id: `s${i}`, i, type: sc.type, start: b.start, ready, end: Math.max(leave, ready + 1.2),
      sfx, ev, chart: (c) => charts.push({ scene: i, ...c }),
      at: (f) => ready + f * Math.max(0.4, Math.max(leave, ready + 1.2) - 0.3 - ready),
      motif: sc.type === 'hook' ? (sc.show.motif ?? defaultMotif(script.kind, sc.show)) : null,
      frameZeroTitle: i === 0 && sc.type === 'hook',
      group: rankGroupOf[i] ?? null,
      /** prima parola della scena (dal tempo `after`) che combacia, o null: serve ad agganciare un elemento alla voce */
      find(match, after = -Infinity) { const fn = matcher(match); return sw.find((w) => w.start >= after && fn(w)) ?? null; },
      cue(match, { frac = 0.5, after = -Infinity, lag = CUE_MAX_LAG } = {}) {
        const fn = matcher(match);
        const hit = sw.find((w) => w.start >= Math.max(after, ready - 0.2) && fn(w));
        // nessun elemento arriva più di `lag` dopo il precedente: la card non resta vuota ad aspettare la parola
        const lim = Math.max(after, ready) + lag;
        return hit ? { t: Math.min(hit.start, lim), hit: true } : { t: Math.min(ctx.at(frac), lim), hit: false };
      },
    };
    const def = SCENES[sc.type];
    const plan = def.plan(sc.show, ctx);
    if (plan.highlight && plan.highlight.at + 0.45 < leave) {
      const f = fitText(plan.highlight.label, { font: FONTS.display700, maxWidth: 528, maxLines: 1, maxSize: 88, minSize: 34 });
      if (!f.truncated) highlights.push({ i, at: r3(plan.highlight.at), until: r3(leave), label: f.lines[0], size: f.size });
    }

    markups.push(`<div class="card${i === 0 ? ' on' : ''}" id="c${i}" data-type="${sc.type}"><div class="pbar"><i></i></div>${def.markup(sc.show, { id: ctx.id, motif: ctx.motif, group: ctx.group })}</div>`);
    planScenes.push({ i, id: ctx.id, type: sc.type, start: r3(b.start), ready, end: ctx.end, tr: tr[i] ?? null, beats: plan.beats, data: plan.data, accents: [] });
  }

  // ── outro ────────────────────────────────────────────────────────────────
  const oSc = scenes[outroIdx];
  const outro = safe && !oSc.show.next?.length
    ? { ...oSc.show, next: [new URL(script.sourceUrl).href.replace(/^https:\/\//u, '')] }
    : oSc.show;
  const oStart = r3(outroTr.c);
  const octx = {
    start: oStart, end: duration, sfx, ev,
    cue(match, { frac = 0.5 } = {}) {
      const fn = matcher(match);
      const hit = words.find((w) => w.scene === outroIdx && fn(w));
      return hit ? { t: hit.start, hit: true } : { t: oStart + frac * (duration - oStart), hit: false };
    },
  };
  const oPlan = outroPlan(outro, octx);
  const progress = [0, ...tr.slice(1).map((t) => t.c)];
  const saveStart = Math.min(duration / 2, oStart - 1.5);
  const save = { start: r3(Math.max(0.4, saveStart)), end: r3(Math.min(oStart - 0.2, saveStart + 1.25)) };
  ev(save.start, 'save-prompt', true);
  highlights.forEach(({ at }) => ev(at, 'feature-value', true));

  // ── ore del giorno: alba → giorno → tramonto → notte ─────────────────────
  const duskIdx = Math.max(3, N - 3);
  const tod = {
    start: env.start,
    dawnToDay: r3(tr[Math.min(2, N - 2)].c),
    dayToDusk: r3(tr[Math.min(duskIdx, N - 2)].c),
    duskToNight: oStart,
  };
  if (env.start !== 'dawn') tod.dawnToDay = 0;
  if (env.start === 'dusk') tod.dayToDusk = 0;
  else if (tod.dayToDusk <= tod.dawnToDay + 2) tod.dayToDusk = r3(tod.dawnToDay + 2);

  // ── parole chiave: punch di zoom (al più uno ogni 2,2 s) ──────────────────
  const punches = [];
  words.forEach((w) => {
    if (w.start < 0.7 || w.start > duration - 1.2) return;
    if (!isKeyWord(w, scenes[w.scene].emphasis ?? [])) return;
    if (punches.length && w.start - punches[punches.length - 1] < 2.2) return;
    punches.push(r3(w.start));
  });
  punches.forEach((t) => ev(t, 'punch', false));

  // ── cadenza: dove il piano ha un buco > 2,8 s aggiungo un accento ─────────
  const GAP = 2.8;
  for (const ps of planScenes) {
    const mine = events.filter((e) => e.major && e.t >= ps.ready - 0.3 && e.t <= ps.end).map((e) => e.t).sort((a, b) => a - b);
    const marks = [ps.ready, ...mine, ps.end];
    for (let k = 0; k < marks.length - 1; k++) {
      let a = marks[k]; const z = marks[k + 1];
      while (z - a > GAP) { a += GAP - 0.4; ps.accents.push(r3(a)); ev(a, 'accent', true); sfx(a, 'pop', 0.4); }
    }
  }

  // ── fonti ────────────────────────────────────────────────────────────────
  const srcDefault = script.sourceLabel;
  const srcTexts = [];
  const srcPlan = [];
  planScenes.forEach((ps) => {
    const text = scenes[ps.i].source ?? srcDefault;
    let k = srcTexts.indexOf(text);
    const last = srcPlan[srcPlan.length - 1];
    if (last && srcTexts[last.k] === text) { last.end = ps.end; return; }
    if (k < 0 || true) { srcTexts.push(text); k = srcTexts.length - 1; }
    srcPlan.push({ id: `src${k}`, k, start: r3(i0(ps)), end: r3(ps.end) });
  });
  function i0(ps) { return ps.i === 0 ? 0.3 : ps.tr.c; }
  const srcFit = (t) => fitText(`fonte: ${t}`, { font: FONTS.text500, maxWidth: 650, maxLines: 1, maxSize: 28, minSize: 28 }).lines[0];
  const srcHtml = srcPlan.map((s) => `<div class="src" id="${s.id}"><span>${esc(srcFit(srcTexts[s.k]))}</span></div>`).join('');
  const srcClean = srcPlan.map(({ id, start, end }) => ({ id, start, end }));

  // ── didascalie ───────────────────────────────────────────────────────────
  const groups = captionGroups(words);
  const portrait = format === 'portrait';
  const articlePortrait = portrait && script.kind === 'article';
  const prominentHook = portrait && (script.kind === 'job' || articlePortrait);
  const caps = captionMarkup(words, groups, scenes, portrait ? CLAUSE_SCENES[script.kind] : undefined, prominentHook);

  // ── scenario ─────────────────────────────────────────────────────────────
  const QPERIOD = 4.5;
  const cycles = Math.ceil(duration / QPERIOD) + 1;
  const carCount = cycles + 5;
  const R = rng(seedFrom(`${script.id}:confetti`));
  const palette = ['#533afd', '#fbbf24', '#34d399', '#f472b6', '#38bdf8', '#ffffff'];
  const confetti = Array.from({ length: 56 }, (_, i) => ({
    x: Math.round(R() * 1040 + 20), delay: r3(R() * 2.4), dur: r3(2.6 + R() * 2.2), rot: Math.round(360 + R() * 900),
    sway: Math.round((R() - 0.5) * 160), w: Math.round(10 + R() * 10), h: Math.round(16 + R() * 14), color: palette[i % palette.length], round: i % 4 === 0,
  }));
  const trainPass = [r3(duration * 0.12), r3(duration * 0.6)];
  trainPass.forEach((t) => sfx(t, 'rumble', 0.4));

  const lastCard = planScenes[planScenes.length - 1];
  const plan = {
    v: 1, id: script.id, kind: script.kind, fps: FPS, width, height, duration: r3(duration),
    cardRect, tod, env: { season: env.season, weather: env.weather, fg: env.fg, sunOpacity: env.sunOpacity, wxOpacity: env.wxOpacity }, wipeDur: WIPE_DUR, train: trainPass,
    queue: { period: QPERIOD, cycles, count: carCount, t0: 2.2 },
    scenes: planScenes, outro: { start: oStart, beats: oPlan.beats, data: oPlan.data, zone: outroLayout(outro, { wide: Boolean(safe) }).zone }, outroTr: { c: oStart, variant: 'night' },
    captions: caps.plan, sources: srcClean, punches, confetti,
    theme, progress, save, highlights: highlights.map(({ i, at, until }) => ({ i, at, until })),
    coverTime: r3(Math.min(lastCard.start > 0 ? Math.min(planScenes[0].end - 0.2, 2.2) : 1.4, duration - 0.5)),
  };

  const wipeSvg = wipeTrain();
  let scenery = scenerySvg({ seed: script.id, kind: script.kind, carCount, env });
  if (safe) scenery = scenery.replace('viewBox="0 0 1080 1920"', 'viewBox="0 590 1080 1220" preserveAspectRatio="none"');
  const body = `<div id="root" data-composition-id="main" data-theme="${theme}" data-start="0" data-duration="${r3(duration)}" data-width="${width}" data-height="${height}">
${scenery.replace('<svg id="bg" class="clip" data-start="0"', `<svg id="bg" class="clip" data-start="0" data-duration="${r3(duration)}" data-track-index="0"`)}
<div id="stage" class="clip" data-start="0" data-duration="${r3(duration)}" data-track-index="1">
<div id="pill"><div class="in"><span class="dot"></span>frontaliereticino.ch</div></div>
<div id="czone"><div class="ghost" id="gh2"></div><div class="ghost" id="gh1"></div>
${markups.join('\n')}</div>
<div id="wipe">${wipeSvg}</div>
</div>
<div id="outro" class="clip" data-start="${r3(Math.max(0, oStart - 0.2))}" data-duration="${r3(duration - Math.max(0, oStart - 0.2))}" data-track-index="2"><div id="confetti"></div>${outroMarkup(outro, { wide: Boolean(safe) })}</div>
<div id="src" class="clip" data-start="0" data-duration="${r3(oStart - 0.2)}" data-track-index="3">${srcHtml}</div>
<div id="rhythm" class="clip" data-start="0" data-duration="${r3(duration)}" data-track-index="6">
<div id="scene-index"><span>${rhythmText.index} · </span><span class="index-count">${progress.map((_, i) => `<span>${i + 1}/${N}</span>`).join('')}</span><div class="index-line" aria-hidden="true"><div class="index-fill" style="width:${100 / N}%"></div></div></div>
<div id="save-prompt" class="save-prompt">${rhythmText.save}</div>
${highlights.map(({ i, label, size }) => `<div class="feature-value" id="feature-${i}" style="font-size:${size}px">${esc(label)}</div>`).join('')}
${theme === 'collage' ? '<figure class="map-paper"><img src="assets/maps/bellinzona.jpeg" alt="" width="200" height="200"><i class="map-mark" aria-hidden="true"></i><figcaption>© swisstopo</figcaption></figure>' : ''}
</div>
${includeAiDisclosure ? `<div id="aidisc" class="clip" data-start="0" data-duration="${r3(duration)}" data-track-index="5"><span>${esc(voiceDisclosure(script.language, format))}</span></div>` : ''}
<div id="caps" class="clip" data-start="0" data-duration="${r3(duration)}" data-track-index="4" data-track-kind="captions">${caps.html}</div>
</div>`;

  const planJson = JSON.stringify(plan).replace(/</gu, '\\u003c').replace(/\u2028/gu, '\\u2028').replace(/\u2029/gu, '\\u2029');
  const html = `<!doctype html>
<html lang="${script.language ?? 'it'}" data-resolution="${format}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=${width}, height=${height}" />
<title>${esc(script.id)}</title>
<script src="assets/vendor/gsap.min.js"></script>
<style>
${articlePresentation('style.css', articlePortrait)}${safe ? read('landscape.css') : ''}${theme === 'collage' ? read('collage.css') : ''}
</style>
</head>
<body>
${body}
<script type="application/json" id="plan">${planJson}</script>
<script>
${articlePresentation('runtime.js', articlePortrait)}
</script>
</body>
</html>
`;

  return { html, plan, sfx: sfxList.sort((a, b) => a.t - b.t), events: events.sort((a, b) => a.t - b.t), charts, groups: caps.plan, bounds, variants };
}

/** Il treno «a tendina»: vagoni visti da vicino, 3500×720 (la corsa lo porta da sinistra a destra). Livrea del sito: viola con la scritta frontaliereticino.ch. */
function wipeTrain() {
  const car = (x, nose) => {
    const w = 1150;
    const W = w + (nose ? 40 : 0);
    const win = Array.from({ length: 5 }, (_, k) => `<rect x="${x + 70 + k * 200}" y="130" width="150" height="190" rx="26" fill="#1e1b4b"/><rect x="${x + 82 + k * 200}" y="142" width="40" height="166" rx="14" fill="#fff" opacity=".22"/>`).join('');
    const shape = nose
      ? `<path d="M${x} 30 H${x + w - 240} C${x + w - 90} 30 ${x + w + 10} 150 ${x + w + 40} 330 L${x + w + 40} 640 H${x} Z" fill="#533afd"/>`
      : `<rect x="${x}" y="30" width="${w}" height="610" rx="22" fill="#533afd"/>`;
    const front = nose ? `<path d="M${x + w - 230} 120 C${x + w - 100} 120 ${x + w - 10} 190 ${x + w + 14} 330 L${x + w - 230} 330 Z" fill="#1e1b4b"/>` : '';
    const label = `<text data-layout-ignore data-layout-allow-occlusion data-layout-allow-safe-zone x="${x + 560}" y="${nose ? 456 : 456}" text-anchor="middle" font-family="Space Grotesk" font-weight="700" font-size="${nose ? 54 : 64}" fill="#fff" letter-spacing="1">frontaliereticino.ch</text>`;
    return `${shape}<rect x="${x}" y="360" width="${W}" height="130" fill="#7c68ff"/><rect x="${x}" y="500" width="${W}" height="14" fill="#fff"/>${win}${front}${label}<rect x="${x}" y="590" width="${W}" height="90" fill="#1e1b4b"/><circle cx="${x + 160}" cy="650" r="46" fill="#0f172a"/><circle cx="${x + W - 170}" cy="650" r="46" fill="#0f172a"/>`;
  };
  return `<svg width="3500" height="720" viewBox="0 0 3500 720" xmlns="http://www.w3.org/2000/svg" data-layout-allow-overflow>
<rect x="0" y="0" width="3500" height="720" fill="none"/>
<g opacity=".5" fill="#fff"><rect x="-300" y="160" width="400" height="10" rx="5"/><rect x="-200" y="260" width="300" height="10" rx="5"/><rect x="-260" y="360" width="360" height="10" rx="5"/></g>
${car(0, false)}${car(1160, false)}${car(2320, true)}
<rect x="1150" y="100" width="12" height="520" fill="#111827"/><rect x="2310" y="100" width="12" height="520" fill="#111827"/>
</svg>`;
}
