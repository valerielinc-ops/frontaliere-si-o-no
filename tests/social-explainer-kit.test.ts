// Kit dei video explainer (scripts/social-video): copione, allineamento, composizione,
// proporzioni dei grafici, escape del testo e calcoli di QA. Nessuna rete, nessun Chrome,
// nessun ffmpeg: tutto sui moduli puri. I file di esempio si leggono soltanto.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
// @ts-expect-error moduli .mjs senza tipi
import { validateExplainerScript, normalizeScript, countWords, LIMITS } from '../scripts/social-video/lib/script-schema.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { alignWords, scriptWords, normToken, italianNumber, sceneBounds, speechSegments, transcriptCoverage } from '../scripts/social-video/lib/align.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { composeExplainer, transitionVariants, WIPE_SWAP } from '../scripts/social-video/lib/compose.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { fitText, measureText, esc, FONTS, MIN_FONT_PX } from '../scripts/social-video/lib/text-fit.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { synthesizeExplainerVoice, DEFAULT_PROVIDER } from '../scripts/social-video/lib/tts.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { resolvePlace, isKnownPlace, projectMap } from '../scripts/social-video/lib/places.mjs';
// @ts-expect-error moduli .mjs senza tipi
import * as qa from '../scripts/social-video/lib/qa.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { renderSfxTrack } from '../scripts/social-video/lib/audio.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { sheetTimes } from '../scripts/social-video/tools/contact-sheet.mjs';

const KIT = new URL('../scripts/social-video/', import.meta.url);
const example = (n: string) => JSON.parse(readFileSync(new URL(`examples/${n}.json`, KIT), 'utf8'));
const EXAMPLES = ['article-vecchio-o-nuovo', 'job-classifica-15-dicembre', 'border-attese-settimana'];

/** Tempi sintetici per parola (nessuna voce): 0,3 s di silenzio, 0,3 s a parola, 0,35 s fra le scene. */
function fakeAligned(script: any) {
  const sw = scriptWords(script.scenes);
  let t = 0.3;
  let scene = 0;
  const words = sw.map((w: any) => {
    if (w.scene !== scene) { t += 0.35; scene = w.scene; }
    const r = { text: w.text, scene: w.scene, start: t, end: t + 0.28, how: 'match' };
    t += 0.3;
    return r;
  });
  return { words, duration: Math.ceil((t + 1.3) * 30) / 30 };
}

describe('copione explainer-v1', () => {
  it.each(EXAMPLES)('l’esempio %s è valido', (n) => {
    const r = validateExplainerScript(example(n));
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('rifiuta forma, lunghezze e tipi sbagliati con messaggi chiari', () => {
    const bad = structuredClone(example('article-vecchio-o-nuovo'));
    bad.scenes[0].type = 'number';
    bad.scenes[2].show.title = 'x'.repeat(80);
    bad.scenes[3].type = 'inventato';
    bad.sourceUrl = 'https://example.com/';
    const r = validateExplainerScript(bad);
    expect(r.ok).toBe(false);
    const msg = r.errors.join('\n');
    expect(msg).toMatch(/scenes\[0\]\.type: la prima scena deve essere hook/);
    expect(msg).toMatch(/scenes\[2\]\.show\.title: troppo lungo/);
    expect(msg).toMatch(/tipo sconosciuto/);
    expect(msg).toMatch(/sourceUrl/);
  });

  it('conta le parole totali nel range 110-200 e rifiuta fuori range', () => {
    const s = example('article-vecchio-o-nuovo');
    const total = s.scenes.reduce((n: number, x: any) => n + countWords(x.say), 0);
    expect(total).toBeGreaterThanOrEqual(LIMITS.words.min);
    expect(total).toBeLessThanOrEqual(LIMITS.words.max);
    const short = structuredClone(s);
    short.scenes.forEach((x: any) => { x.say = 'una frase breve qui'; });
    expect(validateExplainerScript(short).errors.join('\n')).toMatch(/parole/);
  });

  it('rifiuta markup nel testo e luoghi sconosciuti', () => {
    const bad = structuredClone(example('border-attese-settimana'));
    bad.scenes[1].show.pins[0].place = 'Narnia';
    bad.scenes[0].show.title = '<img src=x onerror=alert(1)>';
    const r = validateExplainerScript(bad);
    expect(r.errors.join('\n')).toMatch(/luogo non nel dizionario/);
    expect(r.errors.join('\n')).toMatch(/niente markup/);
  });

  it('normalizeScript porta giorno/anno a numero e i mesi in minuscolo', () => {
    const base = example('article-vecchio-o-nuovo');
    const s = normalizeScript({ ...base, scenes: base.scenes.map((x: any) => (x.type === 'date' ? { ...x, show: { ...x.show, day: '17', month: 'Luglio', year: '2023' } } : x)) });
    expect(s.scenes.find((x: any) => x.type === 'date').show).toMatchObject({ day: 17, month: 'luglio', year: 2023 });
  });
});

describe('auto-fit del testo', () => {
  it('non scende mai sotto il minimo e tronca invece di uscire dal riquadro', () => {
    const long = 'Questa frase è decisamente troppo lunga per stare in due righe larghe seicento pixel senza ridursi sotto il minimo leggibile del telefono';
    const f = fitText(long, { font: FONTS.display700, maxWidth: 600, maxLines: 2, maxSize: 60 });
    expect(f.size).toBeGreaterThanOrEqual(MIN_FONT_PX);
    expect(f.lines.length).toBeLessThanOrEqual(2);
    for (const l of f.lines) expect(measureText(l, FONTS.display700, f.size)).toBeLessThanOrEqual(600);
    expect(f.truncated).toBe(true);
  });
  it('il testo breve resta alla dimensione massima', () => {
    expect(fitText('Ciao', { font: FONTS.display700, maxWidth: 600, maxLines: 1, maxSize: 60 }).size).toBe(60);
  });
  it('esc neutralizza i caratteri HTML', () => {
    expect(esc('<b onclick="x">&\'')).toBe('&lt;b onclick=&quot;x&quot;&gt;&amp;&#39;');
  });
});

describe('allineamento parole ↔ tempi', () => {
  it('i numeri scritti a parole e in cifre coincidono', () => {
    expect(italianNumber('ventitré')).toBe(23);
    expect(italianNumber('trentaquattro')).toBe(34);
    expect(normToken('Cinque')).toBe(normToken('5'));
    expect(normToken('diciassette')).toBe('17');
    expect(normToken('vecchio,')).toBe('vecchio');
  });

  it('ripartisce i tempi mancanti, resta monotono e aggancia alle pause', () => {
    const script = scriptWords([{ say: 'uno due tre quattro cinque sei sette otto' }]);
    const timed = [
      { text: 'uno', start: 0.3, end: 0.6 }, { text: 'due', start: 0.65, end: 0.95 },
      { text: 'sei', start: 2.6, end: 2.9 }, { text: 'sette', start: 2.95, end: 3.3 }, { text: 'otto', start: 3.35, end: 3.8 },
    ];
    const r = alignWords(script, timed, { duration: 4.2, silences: [{ start: 0, end: 0.27 }, { start: 3.9, end: Infinity }] });
    expect(r.words).toHaveLength(8);
    for (let i = 1; i < r.words.length; i++) expect(r.words[i].start).toBeGreaterThanOrEqual(r.words[i - 1].start);
    expect(r.words[2].how).toBe('interp');
    expect(r.words[2].start).toBeGreaterThanOrEqual(0.95 - 1e-9);
    expect(r.words[3].end).toBeLessThanOrEqual(2.6 + 1e-9);
    expect(r.stats.matched).toBe(5);
    expect(r.words[0].start).toBeCloseTo(0.27, 2); // agganciata alla fine della pausa iniziale
  });

  it('sceneBounds: l’inizio di ogni scena è la sua prima parola', () => {
    const al = fakeAligned(example('job-classifica-15-dicembre'));
    const b = sceneBounds(al.words, 6, al.duration);
    expect(b[0].start).toBe(0);
    for (let i = 1; i < b.length; i++) expect(b[i].start).toBe(b[i - 1].end);
    expect(b[5].end).toBe(al.duration);
  });

  it('copertura ASR e tratti di parlato', () => {
    expect(transcriptCoverage(['a', 'b', 'c', 'd'], ['a', 'c', 'd'])).toBe(0.75);
    expect(speechSegments([{ start: 0, end: 0.3 }, { start: 2, end: 2.5 }], 5)).toEqual([[0.3, 2], [2.5, 5]]);
  });
});

describe('tts: provider fixture e punto d’estensione', () => {
  it('il provider predefinito è fixture e restituisce tempi per parola', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-kit-'));
    try {
      expect(DEFAULT_PROVIDER).toBe('fixture');
      const r = await synthesizeExplainerVoice([{ index: 0, text: 'Ciao frontalieri, buongiorno.' }, 'Seconda frase.'], { outDir: dir, env: {} });
      expect(r.provider).toBe('fixture');
      expect(fs.existsSync(r.wavPath)).toBe(true);
      expect(r.durationMs).toBeGreaterThan(1000);
      expect(r.words?.map((w: any) => w.text)).toEqual(['Ciao', 'frontalieri,', 'buongiorno.', 'Seconda', 'frase.']);
      for (let i = 1; i < (r.words?.length ?? 0); i++) expect(r.words[i].start).toBeGreaterThanOrEqual(r.words[i - 1].end);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('un provider con nome non valido o assente dà un errore chiaro', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-kit-'));
    try {
      await expect(synthesizeExplainerVoice(['x y z'], { outDir: dir, env: { SOCIAL_EXPLAINER_VOICE_PROVIDER: '../evil' } })).rejects.toThrow();
      await expect(synthesizeExplainerVoice(['x y z'], { outDir: dir, env: { SOCIAL_EXPLAINER_VOICE_PROVIDER: 'non-esiste' } })).rejects.toThrow();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('luoghi e mappa', () => {
  it('risolve i valichi senza badare ad accenti e maiuscole e proietta i pin nel riquadro', () => {
    expect(isKnownPlace('Chiasso-Brogeda')).toBe(true);
    expect(isKnownPlace('brogeda')).toBe(true);
    expect(isKnownPlace('Narnia')).toBe(false);
    expect(resolvePlace('Chiasso-Brogeda')).toMatchObject({ kind: 'valico' });
    const m = projectMap([{ place: 'Chiasso-Brogeda' }, { place: 'Ponte Tresa' }, { place: 'Gaggiolo' }], { width: 660, height: 300 });
    for (const p of m.pins) {
      expect(p.xy[0]).toBeGreaterThanOrEqual(0); expect(p.xy[0]).toBeLessThanOrEqual(660);
      expect(p.xy[1]).toBeGreaterThanOrEqual(0); expect(p.xy[1]).toBeLessThanOrEqual(300);
    }
  });
});

describe('composizione: copione → HTML + piano', () => {
  it.each(EXAMPLES)('%s: tutte le scene compaiono, id unici, niente API vietate', (n) => {
    const s = normalizeScript(example(n));
    const c = composeExplainer(s, fakeAligned(s));
    for (let i = 0; i < s.scenes.length - 1; i++) expect(c.html).toContain(`id="c${i}" data-type="${s.scenes[i].type}"`);
    expect(c.html).toContain('id="outro"');
    const ids = [...c.html.matchAll(/\sid="([^"]+)"/gu)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const bad of ['Math.random', 'Date.now', 'fetch(', 'repeat: -1', 'repeat:-1', 'setTimeout', 'requestAnimationFrame']) expect(c.html).not.toContain(bad);
    expect(c.html).toContain('data-composition-id="main"');
    expect(c.html).toContain('window.__timelines');
    expect(c.html).toContain('class="card on" id="c0" data-type="hook"');
  });

  it('è deterministica: stesso input, stessi byte', () => {
    const s = normalizeScript(example('job-classifica-15-dicembre'));
    const al = fakeAligned(s);
    expect(composeExplainer(s, al).html).toBe(composeExplainer(s, al).html);
  });

  it('il testo del copione è sempre escapato (HTML e piano JSON)', () => {
    const s = normalizeScript(example('article-vecchio-o-nuovo'));
    s.scenes[0].show.title = 'Tom & Jerry "ciao" \'x\'';
    s.sourceLabel = 'a & b';
    s.scenes[2].show.lines[0] = 'Testo con &amp; e "virgolette"';
    const c = composeExplainer(s, fakeAligned(s));
    expect(c.html).toContain('&amp;</span>');
    expect(c.html).toContain('&quot;ciao&quot;');
    expect(c.html).not.toMatch(/Tom & Jerry|"ciao" /u);
    expect(c.html).toContain('a &amp; b');
    expect(c.html).toContain('&amp;amp;');
    expect(c.html).toContain('&quot;virgolette&quot;');
    const planJson = /<script type="application\/json" id="plan">([\s\S]*?)<\/script>/u.exec(c.html)![1];
    expect(planJson).not.toMatch(/</u);
    expect(JSON.parse(planJson).id).toBe(s.id);
  });

  it('un payload ostile nel copione non produce tag attivi', () => {
    const s = normalizeScript(example('job-classifica-15-dicembre'));
    s.scenes[1].show.items[0].title = 'Titolo "onmouseover=alert(1) x';
    s.scenes[1].show.items[0].subtitle = "a'b";
    const c = composeExplainer(s, fakeAligned(s));
    expect(c.html).not.toMatch(/<[a-z]+[^>]*onmouseover=/iu);
    expect(c.html).not.toContain('<script>alert');
  });

  it('le proporzioni dei grafici seguono il dato (barre e arco)', () => {
    const s = normalizeScript(example('border-attese-settimana'));
    const c = composeExplainer(s, fakeAligned(s));
    const bars = c.charts.find((x: any) => x.kind === 'bars');
    expect(bars.values).toEqual([1.8, 5.4]);
    expect(bars.sizes[1] / bars.sizes[0]).toBeCloseTo(3, 1);
    expect(qa.checkChartProportions(c.charts).ok).toBe(true);
    const hs = [...c.html.matchAll(/class="cmp-bar [^"]*" id="s3-bar\d" style="top:[\d.]+px;height:([\d.]+)px/gu)].map((m) => Number(m[1]));
    expect(hs).toEqual(bars.sizes);
    const a = normalizeScript(example('article-vecchio-o-nuovo'));
    const arc = composeExplainer(a, fakeAligned(a)).charts.find((x: any) => x.kind === 'arc');
    expect(arc.sizes[0]).toBeCloseTo(arc.total * 0.8, 1);
    expect(qa.checkChartProportions([{ kind: 'bars', values: [1, 4], sizes: [100, 240], min: 14 }]).ok).toBe(false);
  });

  it('transizioni: la tendina TILO compare 1-2 volte, l’ultima è la notte, nessuna ripetizione di fila', () => {
    for (const n of [6, 7, 8, 9, 10]) {
      const v = transitionVariants(n) as string[];
      expect(v[n - 1]).toBe('night');
      const trains = v.filter((x) => x === 'train').length;
      expect(trains).toBeGreaterThanOrEqual(1);
      expect(trains).toBeLessThanOrEqual(2);
      for (let i = 2; i < n; i++) expect(v[i]).not.toBe(v[i - 1]);
    }
    const s = normalizeScript(example('article-vecchio-o-nuovo'));
    const c = composeExplainer(s, fakeAligned(s));
    const train = c.plan.scenes.find((x: any) => x.tr?.variant === 'train');
    expect(train.tr.c - train.tr.wipeStart).toBeCloseTo(WIPE_SWAP, 2);
  });

  it('piano: effetti sonori entro la durata, sottotitoli in ordine, cadenza degli eventi', () => {
    const s = normalizeScript(example('article-vecchio-o-nuovo'));
    const al = fakeAligned(s);
    const c = composeExplainer(s, al);
    expect(c.sfx.length).toBeGreaterThan(20);
    for (const e of c.sfx) { expect(e.t).toBeGreaterThanOrEqual(0); expect(e.t).toBeLessThanOrEqual(al.duration); }
    const caps = c.plan.captions;
    for (let i = 1; i < caps.length; i++) expect(caps[i].start).toBeGreaterThanOrEqual(caps[i - 1].end - 1e-6);
    expect(qa.planCadence(c.events, { from: 0.3, to: c.plan.outro.start }).worstGapSec).toBeLessThanOrEqual(3.2);
  });

  it('il runtime è sintatticamente valido e senza callback nascosti', () => {
    const src = readFileSync(new URL('assets/runtime.js', KIT), 'utf8');
    expect(() => new vm.Script(src)).not.toThrow();
    expect(src).not.toMatch(/Math\.random|Date\.now|fetch\(|onUpdate|setInterval/u);
  });
});

describe('QA: calcoli', () => {
  const frames = (n: number, size: number, fn: (i: number, k: number) => number) => {
    const data = Buffer.alloc(n * size);
    for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) data[i * size + k] = fn(i, k);
    return { data, frameSize: size, frames: n, w: size, h: 1 };
  };

  it('durata, formato e loudness', () => {
    expect(qa.checkDuration(24.9).ok).toBe(false);
    expect(qa.checkDuration(25).ok).toBe(true);
    expect(qa.checkDuration(90.5).ok).toBe(false);
    const info = { video: { codec: 'h264', width: 1080, height: 1920, fps: 30, pixFmt: 'yuv420p' }, audio: { codec: 'aac' } };
    expect(qa.checkFormat(info, true).ok).toBe(true);
    expect(qa.checkFormat(info, false).ok).toBe(false);
    expect(qa.checkFormat({ ...info, video: { ...info.video, width: 720 } }, true).ok).toBe(false);
    expect(qa.checkLoudness({ integratedLufs: -14.4, truePeakDb: -1.8 }).ok).toBe(true);
    expect(qa.checkLoudness({ integratedLufs: -12.9, truePeakDb: -1.8 }).ok).toBe(false);
    expect(qa.checkLoudness({ integratedLufs: -14, truePeakDb: -0.5 }).ok).toBe(false);
  });

  it('staticità: misura il massimo intervallo senza variazione visibile', () => {
    const F = 15 * 20; const size = 400;
    const moving = frames(F, size, (i, k) => (k < 120 && Math.floor(i / 15) % 2 ? 200 : 40) + (k % 13) * 9);
    const a = qa.staticAnalysis(moving, { fps: 15 });
    expect(a.maxStaticSec).toBeLessThanOrEqual(1.1);
    expect(qa.checkCardStaticity(a).ok).toBe(true);
    const stuck = frames(F, size, (i, k) => (k < 120 && Math.floor((i < 60 ? i : i < 120 ? 60 : i) / 15) % 2 ? 200 : 40) + (k % 13) * 9);
    const b = qa.staticAnalysis(stuck, { fps: 15 });
    expect(b.maxStaticSec).toBeGreaterThanOrEqual(3.9);
    expect(qa.checkCardStaticity(b).ok).toBe(false);
  });

  it('card vuota: più di 0,3 s di riquadro uniforme è un errore', () => {
    const f = frames(150, 400, (i, k) => (i >= 30 && i < 60 ? 250 : (k % 50) * 4));
    const a = qa.staticAnalysis(f, { fps: 15 });
    expect(a.maxBlankSec).toBeGreaterThanOrEqual(1.9);
    expect(qa.checkCardStaticity(a).ok).toBe(false);
  });

  it('fotogrammi neri/uniformi e lampeggi', () => {
    expect(qa.checkUniformFrames(frames(60, 200, (i, k) => (i >= 20 && i < 32 ? 0 : (k % 10) * 20)), 30).ok).toBe(false);
    expect(qa.checkUniformFrames(frames(60, 200, (i, k) => (i >= 20 && i < 28 ? 0 : (k % 10) * 20)), 30).ok).toBe(true);
    expect(qa.checkFlashes(qa.flashStats(frames(30, 200, (i) => (i % 2 ? 250 : 5)), 30)).ok).toBe(false);
    expect(qa.checkFlashes(qa.flashStats(frames(30, 200, (i) => 100 + i), 30)).ok).toBe(true);
  });

  it('ritrascrizione: soglia al 90% con numeri a parole e in cifre', () => {
    const script = ['il', 'picco', 'è', 'a', 'cinque', 'minuti', 'oggi', 'alle', 'sette', 'del', 'mattino'].map(normToken);
    const t = ['il', 'picco', 'è', 'a', '5', 'minuti', 'oggi', 'alle', '7', 'del', 'mattino'].map((text) => ({ text }));
    expect(qa.checkTranscription(script, t).ok).toBe(true);
    expect(qa.checkTranscription(script, t.slice(0, 6)).ok).toBe(false);
  });
});

describe('audio e mosaico', () => {
  it('la traccia degli effetti ha la durata giusta e non supera 0,9 di picco', () => {
    const { samples, placed } = renderSfxTrack([{ t: 0.5, name: 'pop', gain: 1 }, { t: 0.5, name: 'ding', gain: 1 }, { t: 1.2, name: 'stamp', gain: 1 }], 3);
    expect(placed).toBe(3);
    expect(samples.length).toBe(Math.ceil(3 * 44100));
    let peak = 0; for (const v of samples) peak = Math.max(peak, Math.abs(v));
    expect(peak).toBeGreaterThan(0.01);
    expect(peak).toBeLessThanOrEqual(0.9001);
  });
  it('il mosaico: un fotogramma ogni 0,5 s nei primi 6 s, poi ogni 1,5 s', () => {
    const t = sheetTimes(30) as number[];
    expect(t.slice(0, 13)).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6]);
    expect(t[14] - t[13]).toBeCloseTo(1.5, 5);
  });
});
