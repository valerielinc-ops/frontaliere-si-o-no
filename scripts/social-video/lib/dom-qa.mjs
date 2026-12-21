// Controlli sul DOM della composizione, in un browser headless (puppeteer-core, lo stesso che usa HyperFrames):
//  1. a fine di ogni scena il testo VISIBILE di ogni numero animato è quello atteso dal copione
//     (il QA sui pixel non lo vede: «64.000» che diventa «64» è un video bello e sbagliato);
//  2. all'istante della copertina il titolo del gancio è tutto lì, intero e opaco, dentro la card e
//     dentro l'area centrale 3:4 (griglia del profilo Instagram); la copertina è uno scatto dedicato,
//     senza sottotitoli né riga fonte.
// Funzioni pure in cima (testabili senza browser); il browser si trova da HYPERFRAMES_BIN o dal kit.
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { explainerLayout, voiceDisclosure } from './compose.mjs';
import { CONFIG } from './config.mjs';

const KIT_DIR = fileURLToPath(new URL('../', import.meta.url));
const squash = (s) => String(s ?? '').replace(/\s+/gu, '');

/** Area centrale 3:4 di un fotogramma 1080×1920 (ritaglio della griglia profilo). */
export const GRID_CROP = Object.freeze({ x: 0, y: 240, w: 1080, h: 1440 });

/** Confronto testo mostrato ↔ atteso per i numeri animati. items: [{scene, type, id, expected, actual}] */
export function compareFinals(items) {
  const bad = items.filter((it) => squash(it.actual) !== squash(it.expected));
  return {
    name: 'numeri animati = copione (DOM a fine scena)',
    ok: items.length > 0 ? bad.length === 0 : true,
    detail: bad.length ? bad.map((b) => `scena ${b.scene} (${b.type}) ${b.id}: «${b.actual}» invece di «${b.expected}»`).join('; ') : `${items.length} numeri verificati`,
    checked: items.length, mismatches: bad,
  };
}

/** Copertina: info = {expected, words:[{text,opacity,rect}], card:{x,y,w,h}} */
export function checkCoverTitle(info, { crop = GRID_CROP, tol = 2, cropLabel = 'ritaglio 3:4' } = {}) {
  const problems = [];
  const got = squash(info.words.map((w) => w.text).join(''));
  if (got !== squash(info.expected)) problems.push(`titolo «${info.words.map((w) => w.text).join(' ')}» invece di «${info.expected}»`);
  info.words.forEach((w) => {
    if (w.opacity < 0.98) problems.push(`«${w.text}» non è opaca (${w.opacity.toFixed(2)})`);
    const r = w.rect;
    if (r.x < info.card.x - tol || r.x + r.w > info.card.x + info.card.w + tol || r.y < info.card.y - tol || r.y + r.h > info.card.y + info.card.h + tol) problems.push(`«${w.text}» esce dalla card`);
    if (r.x < crop.x || r.x + r.w > crop.x + crop.w || r.y < crop.y || r.y + r.h > crop.y + crop.h) problems.push(`«${w.text}» esce da ${cropLabel}`);
  });
  return { name: 'copertina: titolo intero e visibile (DOM)', ok: problems.length === 0, detail: problems.length ? [...new Set(problems)].join('; ') : `${info.words.length} parole intere, dentro card e ${cropLabel}`, problems };
}

/** Zona sicura delle storie: niente testo essenziale nei primi topPx e negli ultimi bottomPx (su 1920). */
export function checkStorySafe(m, { topPx, bottomPx, height = 1920 } = {}) {
  const limitBottom = height - bottomPx;
  const none = !Number.isFinite(m.minTop);
  const bad = [];
  if (!none && m.minTop < topPx) bad.push(`«${m.topWhat}» sale a y=${Math.round(m.minTop)} (< ${topPx}) a ${m.topAt} s`);
  if (!none && m.maxBottom > limitBottom) bad.push(`«${m.bottomWhat}» scende a y=${Math.round(m.maxBottom)} (> ${limitBottom}) a ${m.bottomAt} s`);
  return {
    name: 'zona sicura storie', ok: !none && bad.length === 0,
    detail: none ? 'nessun elemento misurato' : bad.length ? bad.join('; ') : `testo essenziale tra y=${Math.round(m.minTop)} e y=${Math.round(m.maxBottom)} (ammesso ${topPx}-${limitBottom})`,
    minTop: none ? null : Math.round(m.minTop), maxBottom: none ? null : Math.round(m.maxBottom),
  };
}

/**
 * Dichiarazione «voce generata con IA» dentro il video: presente a ogni istante campionato (ogni 0,5 s, dall'inizio
 * alla fine, outro compresa), col testo della configurazione, opaca e dentro la zona sicura.
 * Con expected=null, ogni campione deve confermare l’assenza del nodo.
 * samples: [{t, text, opacity, top, bottom, left, right}|{t, missing:true}]
 */
export function checkAiDisclosure(samples, expected, { topPx = 250, bottomPx = 340, height = 1920, left = 0, right = 1080 } = {}) {
  if (expected === null) {
    const failures = samples.filter((sample) => sample.missing !== true).length;
    return {
      name: 'assenza dichiarazione IA nel video (DOM)', ok: samples.length > 0 && failures === 0,
      detail: samples.length ? `${failures}/${samples.length} campioni con il nodo presente` : 'nessun campione',
      samples: samples.length, failures,
    };
  }
  const bad = [];
  const norm = (x) => String(x ?? '').replace(/\s+/gu, ' ').trim();
  for (const m of samples) {
    if (m.missing) { bad.push(`assente a ${m.t} s`); continue; }
    if (norm(m.text) !== norm(expected)) bad.push(`testo «${norm(m.text)}» a ${m.t} s`);
    else if (m.opacity < 0.95) bad.push(`non opaca (${m.opacity.toFixed(2)}) a ${m.t} s`);
    else if (m.top < topPx || m.bottom > height - bottomPx || m.left < left || m.right > right) bad.push(`fuori dalla zona sicura a ${m.t} s`);
  }
  const uniq = [...new Set(bad.map((b) => b.replace(/ a [\d.]+ s$/u, '')))];
  return {
    name: 'dichiarazione IA nel video (DOM)', ok: samples.length > 0 && bad.length === 0,
    detail: !samples.length ? 'nessun campione' : bad.length ? `${uniq.join('; ')} (${bad.length}/${samples.length} campioni)` : `«${norm(expected)}» visibile in tutti i ${samples.length} campioni, dall'inizio alla fine`,
    samples: samples.length, failures: bad.length,
  };
}

function findFile(root, name, depth = 6) {
  if (!existsSync(root) || depth < 0) return null;
  let entries; try { entries = readdirSync(root); } catch { return null; }
  for (const e of entries) {
    const p = path.join(root, e);
    let st; try { st = statSync(p); } catch { continue; }
    if (st.isFile() && e === name) return p;
    if (st.isDirectory()) { const f = findFile(p, name, depth - 1); if (f) return f; }
  }
  return null;
}

/** Dimensione minima (byte) di una copertina plausibile: sotto, il file è vuoto o troncato. */
export const COVER_MIN_BYTES = 1000;

/**
 * Decisione sulla copertina dopo lo scatto dal DOM: funzione pura (nessun Chrome, nessun disco).
 * Il ripiego sul fotogramma del video è vietato (può contenere i sottotitoli): senza lo scatto dal DOM,
 * con il file assente o troppo piccolo, la build si ferma.
 * @param {{coverOk?: boolean, checks?: {name?: string, detail?: string}[]}|null|undefined} dom risultato di runDomChecks
 * @param {{ exists: boolean, bytes?: number }} file stato del file della copertina
 * @returns {string|null} il motivo del blocco, o null se la copertina è valida
 */
export function coverShotProblem(dom, { exists, bytes = 0 } = {}) {
  const why = (dom?.checks ?? []).filter((c) => c && c.ok !== true).map((c) => `${c.name}: ${c.detail}`).join('; ');
  if (!dom || dom.coverOk !== true) return `copertina non scattata dal DOM${why ? ` (${why})` : ''}`;
  if (!exists) return 'copertina non scattata dal DOM: file mancante';
  if (!(bytes >= COVER_MIN_BYTES)) return `copertina non scattata dal DOM: file troppo piccolo (${bytes} byte)`;
  return null;
}

export function resolveBrowser(env = process.env) {
  if (env.PUPPETEER_EXECUTABLE_PATH && existsSync(env.PUPPETEER_EXECUTABLE_PATH)) return env.PUPPETEER_EXECUTABLE_PATH;
  const roots = [env.HYPERFRAMES_CACHE_DIR && path.join(env.HYPERFRAMES_CACHE_DIR, 'chrome'), path.join(os.homedir(), '.cache', 'hyperframes', 'chrome'), path.join(os.homedir(), '.cache', 'puppeteer')].filter(Boolean);
  for (const r of roots) { const f = findFile(r, 'chrome-headless-shell') ?? findFile(r, 'chrome'); if (f) return f; }
  return null;
}

async function loadPuppeteer(env = process.env) {
  const starts = [KIT_DIR];
  if (env.HYPERFRAMES_BIN && existsSync(env.HYPERFRAMES_BIN)) starts.push(path.dirname(realpathSync(env.HYPERFRAMES_BIN)));
  for (const s of starts) {
    try { const req = createRequire(path.join(s, 'x.js')); return await import(pathToFileURL(req.resolve('puppeteer-core')).href); } catch { /* prossimo */ }
  }
  return null;
}

/**
 * @returns {{checks:object[], coverOk:boolean}}  scrive la copertina in coverPath
 */
export async function runDomChecks(projectDir, { plan, script, coverT, coverPath, format, includeAiDisclosure = true, env = process.env }) {
  const { width, height, safe: frameSafe, maxCoverBytes } = explainerLayout(format);
  const pp = await loadPuppeteer(env); const exe = resolveBrowser(env);
  if (!pp || !exe) {
    const why = `${pp ? '' : 'puppeteer-core non trovato; '}${exe ? '' : 'browser headless non trovato (HYPERFRAMES_CACHE_DIR / PUPPETEER_EXECUTABLE_PATH)'}`;
    return { coverOk: false, checks: [{ name: 'controlli DOM (numeri, copertina)', ok: false, detail: `non eseguibili: ${why}` }] };
  }
  const puppeteer = pp.default ?? pp;
  const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--allow-file-access-from-files', '--hide-scrollbars', '--font-render-hinting=none'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.goto(pathToFileURL(path.join(projectDir, 'index.html')).href, { waitUntil: 'load' });
    let ready = false;
    for (let i = 0; i < 120 && !ready; i++) {
      ready = await page.evaluate('!!(window.__timelines && window.__timelines.main)');
      if (!ready) await new Promise((r) => setTimeout(r, 250));
    }
    if (!ready) throw new Error('la timeline principale non è partita nel browser headless');
    await page.evaluate('document.fonts.ready.then(() => true)');
    const seek = (t) => page.evaluate((x) => { window.__timelines.main.seek(x, false); return true; }, t);

    // un solo passaggio in ordine di tempo (la timeline non si riavvolge): copertina, numeri a fine scena, zona sicura
    const SAFE = CONFIG.checks;
    const times = new Map();
    const add = (t, tag) => { const k = Math.round(t * 1000) / 1000; (times.get(k) ?? times.set(k, new Set()).get(k)).add(tag); };
    add(0, 'title-start');
    add(coverT, 'cover');
    for (const sc of plan.scenes) add(Math.max(sc.start + 0.2, sc.end - 0.12), `end:${sc.i}`);
    for (let t = 0.5; t < plan.duration - 0.1; t += 0.5) add(t, 'safe');
    const aiSamples = [];
    let horizontalProblem = null;
    let coverCheck = null; let titleStartCheck = null; const items = []; const safe = { minTop: Infinity, maxBottom: -Infinity, topAt: null, bottomAt: null, topWhat: null, bottomWhat: null };
    for (const t of [...times.keys()].sort((x, y) => x - y)) {
      await seek(t);
      const tags = times.get(t);
      const live = plan.scenes.filter((sc) => t >= sc.start + 0.9 && t <= sc.end - 0.35).map((sc) => sc.i);
      const rects = await page.evaluate((cards) => {
        const out = [];
        const vis = (e) => { let o = 1; for (let n = e; n && n !== document.body; n = n.parentElement) { const cs = getComputedStyle(n); if (cs.display === 'none' || cs.visibility === 'hidden') return 0; o *= Number(cs.opacity); } return o; };
        const take = (sel, what, minOp = 0.9) => document.querySelectorAll(sel).forEach((e) => { const r = e.getBoundingClientRect(); if (r.width > 1 && r.height > 1 && vis(e) >= minOp) out.push({ what, top: r.top, bottom: r.bottom, left: r.left, right: r.right }); });
        take('#pill .in', 'pill');
        cards.forEach((i) => take(`#c${i}`, `card ${i}`));
        take('#scene-index', 'indice scene');
        take('#save-prompt', 'invito a salvare');
        take('.feature-value', 'dato in evidenza');
        take('.map-paper figcaption', 'credito della carta');
        take('#caps .cw', 'sottotitolo'); take('#src .src span', 'fonte');
        take('#o-logo', 'outro logo'); take('#o-q', 'outro domanda'); take('#o-btn .o-btn-in', 'outro invito'); take('.o-chip', 'outro chip');
        const disclosure = document.querySelector('#aidisc');
        const ae = disclosure?.querySelector('span') ?? disclosure;
        if (ae) { const r = ae.getBoundingClientRect(); out.push({ ai: true, text: ae.textContent, opacity: vis(ae), top: r.top, bottom: r.bottom, left: r.left, right: r.right }); }
        else out.push({ ai: true, missing: true });
        return out;
      }, live);
      for (const r of rects) {
        if (r.ai) {
          if (tags.has('safe')) aiSamples.push({ t, ...r });
          if (r.missing) continue;
          r.what = 'dichiarazione IA';
        }
        if (frameSafe && (r.left < frameSafe.x || r.right > frameSafe.x + frameSafe.w)) horizontalProblem ??= `${r.what} a ${t} s`;
        if (r.top < safe.minTop) { safe.minTop = r.top; safe.topAt = t; safe.topWhat = r.what; }
        if (r.bottom > safe.maxBottom) { safe.maxBottom = r.bottom; safe.bottomAt = t; safe.bottomWhat = r.what; }
      }
      if (tags.has('cover') || tags.has('title-start')) {
        const cover = await page.evaluate(() => {
          const card = document.getElementById('c0').getBoundingClientRect();
          const words = [...document.querySelectorAll('#s0-title .wd')].map((e) => {
            let o = 1; for (let n = e; n && n !== document.body; n = n.parentElement) {
              const style = getComputedStyle(n);
              if (style.visibility === 'hidden' || style.display === 'none') return { text: e.textContent.trim(), opacity: 0, rect: { x: 0, y: 0, w: 0, h: 0 } };
              o *= Number(style.opacity);
            }
            const r = e.getBoundingClientRect();
            return { text: e.textContent.trim(), opacity: o, rect: { x: r.x, y: r.y, w: r.width, h: r.height } };
          });
          return { card: { x: card.x, y: card.y, w: card.width, h: card.height }, words };
        });
        const titleCheck = checkCoverTitle({ expected: script.scenes[0].show.title, words: cover.words, card: cover.card }, frameSafe ? { crop: frameSafe, cropLabel: 'area sicura' } : undefined);
        if (tags.has('title-start')) titleStartCheck = { ...titleCheck, name: 'fotogramma zero: titolo intero e visibile (DOM)' };
        if (!tags.has('cover')) continue;
        coverCheck = { ...titleCheck, coverT };
        await page.evaluate(() => { for (const id of ['caps', 'src']) document.getElementById(id).style.display = 'none'; });
        for (let quality = 92; quality >= 32; quality -= 10) {
          await page.screenshot({ path: coverPath, type: 'jpeg', quality, clip: { x: 0, y: 0, width, height } });
          if (!maxCoverBytes || statSync(coverPath).size < maxCoverBytes) break;
        }
        await page.evaluate(() => { for (const id of ['caps', 'src']) document.getElementById(id).style.display = ''; });
      }
      for (const tag of tags) {
        if (!tag.startsWith('end:')) continue;
        const i = Number(tag.slice(4)); const sc = plan.scenes.find((x) => x.i === i);
        const found = await page.evaluate((k) => {
          const card = document.getElementById(`c${k}`);
          return card ? [...card.querySelectorAll('[data-qa-final]')].map((e) => ({ id: e.id || e.className, expected: e.getAttribute('data-qa-final'), actual: e.innerText })) : null;
        }, i);
        if (found === null) items.push({ scene: i, type: sc.type, id: `c${i}`, expected: 'card presente', actual: 'card assente' });
        else found.forEach((f) => items.push({ scene: i, type: sc.type, ...f }));
      }
    }
    const numbers = compareFinals(items);
    const bounds = frameSafe
      ? { height, topPx: frameSafe.y, bottomPx: height - frameSafe.y - frameSafe.h, left: frameSafe.x, right: frameSafe.x + frameSafe.w }
      : { topPx: SAFE.storySafeTopPx, bottomPx: SAFE.storySafeBottomPx };
    const storySafe = checkStorySafe(safe, bounds);
    const ai = checkAiDisclosure(aiSamples, includeAiDisclosure ? voiceDisclosure(script.language, format) : null, bounds);
    const checks = [numbers, coverCheck, titleStartCheck, storySafe, ai];
    if (frameSafe) {
      const bytes = statSync(coverPath).size;
      checks.push({ name: 'larghezza area sicura', ok: !horizontalProblem, detail: horizontalProblem ?? 'testo entro il 90% della larghezza' });
      checks.push({ name: 'peso copertina', ok: bytes < maxCoverBytes, detail: `${bytes} byte (limite ${maxCoverBytes})` });
    }
    return { coverOk: true, safe, aiDisclosureInVideo: includeAiDisclosure && ai.ok, checks };
  } finally {
    await browser.close().catch(() => {});
  }
}
