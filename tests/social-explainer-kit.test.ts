// Kit dei video explainer (scripts/social-video): copione, allineamento, composizione,
// proporzioni dei grafici, escape del testo e calcoli di QA. Nessuna rete, nessun Chrome,
// nessun ffmpeg: tutto sui moduli puri. I file di esempio si leggono soltanto.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import vm from 'node:vm';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
// @ts-expect-error moduli .mjs senza tipi
import { validateExplainerScript, normalizeScript, countWords, LIMITS, MOTIFS, defaultMotif, rankingGroups } from '../scripts/social-video/lib/script-schema.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { alignWords, scriptWords, normToken, italianNumber, sceneBounds, speechSegments, transcriptCoverage } from '../scripts/social-video/lib/align.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { composeExplainer, resolveExplainerTheme, transitionVariants, WIPE_SWAP } from '../scripts/social-video/lib/compose.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { fitText, measureText, esc, FONTS, MIN_FONT_PX, glueUnits, NBSP } from '../scripts/social-video/lib/text-fit.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { synthesizeExplainerVoice, DEFAULT_PROVIDER } from '../scripts/social-video/lib/tts.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { resolvePlace, isKnownPlace, projectMap } from '../scripts/social-video/lib/places.mjs';
// @ts-expect-error moduli .mjs senza tipi
import * as qa from '../scripts/social-video/lib/qa.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { normalizeSpokenValues } from '../scripts/social-video/lib/asr-checks.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { paceCedarLongVoice, readWavMono, renderSfxTrack } from '../scripts/social-video/lib/audio.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { writeWav } from '../scripts/social-video/lib/wav.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { sheetTimes, hookTimes } from '../scripts/social-video/tools/contact-sheet.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { sceneryVariant, scenerySvg } from '../scripts/social-video/lib/scenery.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { JOBS_WIN_SETTLE, motifSchedule, motifMarkup } from '../scripts/social-video/lib/motifs.mjs';

// @ts-expect-error moduli .mjs senza tipi
import { fmtNum, decimalsOf, hookCoverTime, HOOK_OPTION_IN, HOOK_WORD_IN, waitPulse, WAIT_PULSE } from '../scripts/social-video/lib/scenes.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { requiresExplainerAiDisclosure } from '../scripts/social-video/lib/ai-disclosure.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { compareFinals, checkCoverTitle, checkStorySafe, checkAiDisclosure, GRID_CROP } from '../scripts/social-video/lib/dom-qa.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { CONFIG, validateExplainerConfig, loadExplainerConfig, kitVersion, canonicalJson } from '../scripts/social-video/lib/config.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { defaultWorkers } from '../scripts/social-video/build-explainer.mjs';

const KIT = new URL('../scripts/social-video/', import.meta.url);
const example = (n: string) => JSON.parse(readFileSync(new URL(`examples/${n}.json`, KIT), 'utf8'));
const EXAMPLES = ['article-vecchio-o-nuovo', 'job-classifica-15-dicembre', 'border-attese-settimana'];

function longArticle(scenes: number, words: number) {
  const article = example('article-vecchio-o-nuovo');
  const body = article.scenes.find((scene: { type: string }) => scene.type === 'compare');
  const count = Math.floor(words / scenes);
  return {
    ...article,
    profile: 'long',
    scenes: Array.from({ length: scenes }, (_, index) => ({
      ...(index === 0 ? article.scenes[0] : index === scenes - 1 ? article.scenes.at(-1) : body),
      say: Array(count + Number(index < words % scenes)).fill('parola').join(' '),
    })),
  };
}

describe('tempo della singola presa Cedar long', () => {
  const cedar = { provider: 'openai-realtime', voice: 'cedar', wavPath: 'original.wav', durationMs: 93_750 };
  const options = { profile: 'long', outPath: 'paced.wav', tailSec: 1.3 };

  it('conserva a 1× una presa già entro finestra e lascia intatti standard e altre voci', async () => {
    const transcode = vi.fn();
    const within = { ...cedar, durationMs: 86_400 };
    expect(await paceCedarLongVoice(within, { ...options, transcode })).toEqual({ voice: within, tempo: 1 });
    expect(await paceCedarLongVoice(cedar, { ...options, profile: undefined, transcode })).toEqual({ voice: cedar, tempo: null });
    const other = { ...cedar, provider: 'supertonic', voice: 'M4' };
    expect(await paceCedarLongVoice(other, { ...options, transcode })).toEqual({ voice: other, tempo: null });
    expect(transcode).not.toHaveBeenCalled();
  });

  it('usa atempo circa 1,091×, misura il nuovo WAV e scarta i vecchi tempi parola', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explainer-tempo-'));
    try {
      const outPath = path.join(dir, 'paced.wav');
      const transcode = vi.fn(async () => writeWav(outPath, new Float32Array(85_870), 1000));
      const voice = { ...cedar, words: [{ text: 'parola', start: 0, end: 0.5 }], diagnostics: { estimatedUsd: 0.0391422 } };
      const result = await paceCedarLongVoice(voice, { ...options, outPath, transcode });
      expect(result.tempo).toBeCloseTo(1.09139, 5);
      expect(transcode).toHaveBeenCalledExactlyOnceWith(['-y', '-i', cedar.wavPath, '-af', 'atempo=1.091385', '-c:a', 'pcm_s16le', outPath]);
      expect(result.voice).toMatchObject({ wavPath: outPath, durationMs: 85_870, diagnostics: voice.diagnostics });
      expect(result.voice.words).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('misura la presa da 96,50 s e conserva PCM, inizio e coda prima di atempo', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explainer-long-pauses-'));
    try {
      const wavPath = path.join(dir, 'cedar.wav');
      const outPath = path.join(dir, 'paced.wav');
      const samples = new Float32Array(96_500).fill(0.25);
      samples.fill(0.002, 0, 700);
      samples.fill(-0.002, 95_800);
      samples.fill(0.003, 1500, 2049);
      samples.fill(-0.007, 3000, 3620);
      for (let i = 1; i <= 15; i++) samples.fill(0, i * 5500, i * 5500 + 620);
      writeWav(wavPath, samples, 1000);
      const original = readWavMono(wavPath).samples;
      const transcode = vi.fn(async (args: string[]) => {
        const trimmed = readWavMono(args[2]).samples;
        const nonzero = (pcm: Float32Array) => pcm.filter((sample) => sample !== 0);
        expect(Buffer.from(nonzero(trimmed).buffer).equals(Buffer.from(nonzero(original).buffer))).toBe(true);
        expect(trimmed.subarray(0, 4000)).toEqual(original.subarray(0, 4000));
        expect(trimmed.subarray(-700)).toEqual(original.subarray(-700));
        const pauseSizes = Array.from(trimmed.keys())
          .filter((i) => trimmed[i] === 0 && trimmed[i - 1] !== 0)
          .map((i) => trimmed.subarray(i).findIndex((sample: number) => sample !== 0));
        expect(pauseSizes).toHaveLength(15);
        expect(Math.min(...pauseSizes)).toBeGreaterThanOrEqual(450);
        expect(original.length - trimmed.length).toBeCloseTo(2268, 0);
        expect(args[4]).toMatch(/^atempo=1\.09/);
        writeWav(outPath, new Float32Array(Math.round(trimmed.length / Number(args[4].slice(7)))), 1000);
      });
      const result = await paceCedarLongVoice({ ...cedar, wavPath, durationMs: 96_500 }, { ...options, outPath, transcode });
      expect(result.tempo).toBeLessThanOrEqual(1.1);
      expect(result.voice.durationMs + 1600).toBeLessThanOrEqual(88_000);
      expect(transcode).toHaveBeenCalledOnce();
      expect(fs.existsSync(path.join(dir, 'paced.wav.silence-trimmed.wav'))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rifiuta una presa da 96,50 s con pause interne insufficienti', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explainer-short-pauses-'));
    try {
      const wavPath = path.join(dir, 'cedar.wav');
      const outPath = path.join(dir, 'paced.wav');
      const samples = new Float32Array(96_500).fill(0.25);
      samples.fill(0, 0, 1900);
      samples.fill(0, 4000, 4549);
      samples.fill(0, 7000, 7600);
      samples.fill(0, 94_600);
      writeWav(wavPath, samples, 1000);
      const transcode = vi.fn();
      await expect(paceCedarLongVoice({ ...cedar, wavPath, durationMs: 96_500 }, { ...options, outPath, transcode })).rejects.toThrow(/oltre il cap 1\.10×/);
      expect(transcode).not.toHaveBeenCalled();
      expect(fs.readdirSync(dir)).toEqual(['cedar.wav']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rifiuta una presa da 100 secondi al cap prima di avviare FFmpeg', async () => {
    const transcode = vi.fn();
    await expect(paceCedarLongVoice({ ...cedar, durationMs: 100_000 }, { ...options, transcode })).rejects.toThrow(/oltre il cap 1\.10×/);
    expect(transcode).not.toHaveBeenCalled();
  });

  it('riallinea il WAV adattato e rifiuta il risultato corto prima della composizione', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explainer-aligned-tempo-'));
    const work = path.join(dir, 'work');
    const paced = path.join(work, 'voice-cedar-paced.wav');
    const padded = path.join(work, 'voice-padded.wav');
    const script = longArticle(8, 200);
    const synthesize = vi.fn(async () => ({ ...cedar, words: [{ text: 'tempo originale', start: 0, end: 93 }] }));
    const transcode = vi.fn(async () => writeWav(paced, new Float32Array(85_900), 1000));
    const pad = vi.fn(async () => undefined);
    const transcribe = vi.fn(async () => scriptWords(script.scenes).map((word: { text: string }, index: number) => ({
      text: word.text, start: 0.3 + index * 0.37, end: 0.5 + index * 0.37,
    })));
    vi.resetModules();
    vi.doMock('../scripts/social-video/lib/audio.mjs', async (importOriginal) => {
      const audio = await importOriginal<{ paceCedarLongVoice: typeof paceCedarLongVoice }>();
      return {
        ...audio,
        padVoice: pad,
        paceCedarLongVoice: (voice: typeof cedar, opts: typeof options) => audio.paceCedarLongVoice(voice, { ...opts, transcode }),
      };
    });
    vi.doMock('../scripts/social-video/lib/media.mjs', async (importOriginal) => ({
      ...await importOriginal<Record<string, unknown>>(), detectSilences: async () => [],
    }));
    vi.doMock('../scripts/social-video/lib/asr.mjs', async (importOriginal) => ({
      ...await importOriginal<Record<string, unknown>>(), transcribe,
    }));
    try {
      // @ts-expect-error modulo .mjs senza tipi
      const { buildExplainer } = await import('../scripts/social-video/build-explainer.mjs');
      await expect(buildExplainer(script, { outDir: dir, synthesize })).rejects.toThrow(/voce Cedar long dopo allineamento/);
      expect(synthesize).toHaveBeenCalledTimes(1);
      expect(pad).toHaveBeenCalledExactlyOnceWith(paced, padded, { tailSec: 1.5 });
      expect(transcribe).toHaveBeenCalledExactlyOnceWith(padded, expect.any(Object));
      expect(fs.existsSync(path.join(work, 'project'))).toBe(false);
    } finally {
      vi.doUnmock('../scripts/social-video/lib/audio.mjs');
      vi.doUnmock('../scripts/social-video/lib/media.mjs');
      vi.doUnmock('../scripts/social-video/lib/asr.mjs');
      vi.resetModules();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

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
  it.each([
    [8, 200, true], [12, 235, true], [8, 199, false], [8, 236, false],
    [7, 200, false], [13, 235, false],
  ])('applica al profilo long %i scene e %i parole (valido: %s)', (scenes, words, ok) => {
    const script = longArticle(scenes, words);
    expect(validateExplainerScript(script).ok).toBe(ok);
    if (ok) {
      expect(validateExplainerScript({ ...script, profile: undefined }).ok).toBe(false);
      for (const kind of ['job', 'border']) {
        expect(validateExplainerScript({ ...script, kind }).errors).toContain('profile: long solo per article');
      }
      expect(normalizeScript(script).profile).toBe('long');
    }
  });

  it('mantiene standard per i copioni legacy e rifiuta profili sconosciuti', () => {
    const article = example('article-vecchio-o-nuovo');
    expect(validateExplainerScript({ ...article, profile: 'standard' }).ok).toBe(true);
    expect(validateExplainerScript({ ...article, profile: 'invalid' }).errors).toContain('profile: standard|long');
  });

  it.each([
    [75, true, false], [80, true, true], [88, true, true], [89, false, false],
  ])('separa guardia tecnica e consegna long a %i s', (seconds, technical, delivery) => {
    expect(qa.checkDuration(seconds).ok).toBe(false);
    expect(qa.checkLongTechnicalDuration(seconds).ok).toBe(technical);
    expect(qa.checkLongDeliveryDuration(seconds).ok).toBe(delivery);
  });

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
  it('il provider fixture (solo test e anteprime) restituisce tempi per parola', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-kit-'));
    try {
      const r = await synthesizeExplainerVoice([{ index: 0, text: 'Ciao frontalieri, buongiorno.' }, 'Seconda frase.'], { outDir: dir, provider: 'fixture', env: {} });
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

  it('mostra al fotogramma zero sia il titolo con keyword sia il titolo legacy', () => {
    const script = normalizeScript(example('article-vecchio-o-nuovo'));
    const legacy = composeExplainer(script, fakeAligned(script));
    const enriched = { ...script, searchKeyword: script.scenes[0].show.title };
    const rendered = composeExplainer(enriched, fakeAligned(enriched));
    const beats = rendered.plan.scenes[0].beats;
    expect(rendered.html).toContain('class="card on" id="c0" data-type="hook"');
    expect(beats.titleIn).toBe(0);
    expect(beats.words.length).toBeGreaterThan(0);
    expect(beats.words.every((t: number) => t === 0)).toBe(true);
    expect(legacy.plan.scenes[0].beats.words.every((t: number) => t === 0)).toBe(true);

    const runtime = readFileSync(new URL('assets/runtime.js', KIT), 'utf8');
    const hook = runtime.slice(runtime.indexOf('B.hook = function'), runtime.indexOf('// onda sul titolo completo'));
    const hidden: number[] = [];
    const env = { B: {}, qa: () => [1], st: (word: number, vars: any) => { if (vars.opacity === 0) hidden.push(word); }, ft: () => {} };
    vm.runInNewContext(`${hook}};`, env);
    (env.B as any).hook(rendered.plan.scenes[0]);
    expect(hidden).toEqual([]);
    (env.B as any).hook(legacy.plan.scenes[0]);
    expect(hidden).toEqual([]);
  });

  it('assegna la variante AB stabilmente e con distribuzione vicina al 50% per ogni tipo', () => {
    for (const kind of ['article', 'job', 'border']) {
      const ids = Array.from({ length: 1000 }, (_, i) => `${kind}-${i}`);
      const variants = ids.map((id) => resolveExplainerTheme(id, 'ab'));
      expect(ids.map((id) => resolveExplainerTheme(id, 'ab'))).toEqual(variants);
      const collage = variants.filter((variant) => variant === 'collage').length;
      expect(collage).toBeGreaterThan(450);
      expect(collage).toBeLessThan(550);
    }
  });

  it.each(EXAMPLES)('%s: indice persistente, invito a metà e un whoosh a −0,28 s per transizione', (name) => {
    const s = normalizeScript(example(name));
    const c = composeExplainer(s, fakeAligned(s));
    expect(c.plan.theme).toBe('attuale');
    expect(c.plan.progress).toHaveLength(s.scenes.length);
    expect(c.plan.progress[0]).toBe(0);
    expect(c.plan.progress.at(-1)).toBe(c.plan.outro.start);
    expect(c.plan.save.start).toBeCloseTo(c.plan.duration / 2, 2);
    for (const transition of c.plan.progress.slice(1)) {
      expect(c.sfx.filter(({ t, name }) => name === 'whoosh' && t >= transition - 0.3 && t <= transition - 0.2)).toHaveLength(1);
    }
    const collage = composeExplainer(s, fakeAligned(s), { theme: 'collage' });
    expect(collage.plan.theme).toBe('collage');
    expect(collage.html).toContain('assets/maps/bellinzona.jpeg');
    expect(collage.html).toContain('© swisstopo');
    expect(c.html).not.toContain('bellinzona.jpeg');
  });

  it('porta in primo piano le clausole delle scene di lavoro conservando le parole e i cue', () => {
    const script = normalizeScript(example('job-classifica-15-dicembre'));
    const aligned = fakeAligned(script);
    const portrait = composeExplainer(script, aligned);
    const landscape = composeExplainer(script, aligned, { format: 'landscape' });
    const sceneTypes = new Set(['hook', 'ranking', 'document', 'follow']);
    expect(portrait.plan.captions.some((group) => group.prominent)).toBe(true);
    expect(portrait.plan.captions).toHaveLength(landscape.plan.captions.length);
    expect([...portrait.html.matchAll(/class="cw" id="w(\d+)"/gu)].map((match) => Number(match[1])))
      .toEqual(aligned.words.map((_, i) => i));
    portrait.plan.captions.forEach(({ prominent, ...group }, index) => {
      expect(Boolean(prominent)).toBe(sceneTypes.has(script.scenes[aligned.words[group.words[0].i].scene].type));
      expect(group).toEqual(landscape.plan.captions[index]);
    });
    expect(portrait.plan.scenes[0].beats.frameZeroTitle).toBe(true);
    expect(portrait.plan.scenes[0].beats.words.every((t: number) => t === 0)).toBe(true);
    expect(portrait.plan.captions[0].start).toBeGreaterThan(0);
  });

  it('usa le clausole del gancio articolo nei due temi dopo il titolo al fotogramma zero', () => {
    const script = normalizeScript(example('article-vecchio-o-nuovo'));
    const aligned = fakeAligned(script);
    const attuale = composeExplainer(script, aligned);
    const collage = composeExplainer(script, aligned, { theme: 'collage' });
    expect(attuale.plan.captions[0].prominent).toBe(true);
    expect(collage.plan.captions[0].prominent).toBe(true);
    expect(collage.plan.captions[0].start).toBe(attuale.plan.captions[0].start);
    expect(collage.plan.captions[0].start).toBeGreaterThan(0);
    expect(attuale.plan.scenes[0].beats.frameZeroTitle).toBe(true);
    expect(collage.plan.scenes[0].beats.frameZeroTitle).toBe(true);
    expect(collage.plan.scenes[0].beats.words.every((t: number) => t === 0)).toBe(true);
  });

  it.each([
    ['limiti doganali e documenti', true],
    ['limiti italiani e documenti', false],
  ])('segue la riga follow soltanto se è pronunciata (%s)', (spoken, matches) => {
    const article = example('article-vecchio-o-nuovo');
    const script = normalizeScript({
      ...article,
      scenes: [
        ...article.scenes.slice(0, -1),
        {
          type: 'follow',
          show: { text: 'Limiti doganali e documenti' },
          say: `Seguimi: ti aiuto a non dimenticare ${spoken}.`,
        },
        article.scenes.at(-1),
      ],
    });
    const aligned = fakeAligned(script);
    const portrait = composeExplainer(script, aligned);
    const landscape = composeExplainer(script, aligned, { format: 'landscape' });
    const marker = '/* Regia articolo verticale */';
    expect(landscape.html).not.toContain(marker);
    const inline = [...portrait.html.matchAll(/<script>([\s\S]*?)<\/script>/gu)].at(-1)?.[1] ?? '';
    expect(inline).toContain(marker);

    const dom = new JSDOM(portrait.html);
    try {
      const document = dom.window.document;
      const line = document.querySelector('.fl-text')!;
      const button = document.querySelector('.fl-btn')!;
      const original = { line: line.innerHTML, button: button.outerHTML };
      const followTweens: Array<{ vars: Record<string, unknown>; at: number }> = [];
      const timeline = {
        set: () => {},
        seek: () => {},
        fromTo(target: unknown, _from: unknown, vars: Record<string, unknown>, at: number) {
          if (target === line) followTweens.push({ vars, at });
        },
      };
      vm.runInNewContext(inline.split(marker)[1], { document, window: { __timelines: { main: timeline } } });

      expect(line.classList.contains('article-follow-phrase')).toBe(matches);
      expect(line.innerHTML).toBe(original.line);
      expect(button.outerHTML).toBe(original.button);
      if (matches) {
        const limit = aligned.words.find((word: { text: string }) => word.text === 'limiti');
        const customs = aligned.words.find((word: { text: string }) => word.text === 'doganali');
        expect(followTweens).toHaveLength(2);
        expect(followTweens[0].at).toBeCloseTo(limit!.start, 3);
        expect(followTweens[0].vars).toMatchObject({ '--article-follow-inset': '0%' });
        expect(followTweens[1].at).toBeCloseTo(customs!.start, 3);
        expect(followTweens[1].vars).toMatchObject({ '--article-follow-focus': '100%' });
      } else {
        expect(followTweens).toEqual([]);
      }
    } finally {
      dom.window.close();
    }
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

  it('ritmo sul fotogramma intero: esige meno del 20% fermo e al massimo 0,8 s per intervallo', () => {
    const check = (duration: number, seconds: number[]) => qa.checkScreenRhythm({ duration, holds: seconds.map((s) => ({ seconds: s })) });
    expect(check(10, [0.8, 0.6, 0.5])).toMatchObject({ ok: true, holdFraction: 0.19, maxHoldSec: 0.8 });
    expect(check(10, [0.8, 0.7, 0.5]).ok).toBe(false);
    expect(check(10, [0.81]).ok).toBe(false);
    expect(check(0, []).ok).toBe(false);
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

  it('margini: misura e limite di ogni controllo con un numero, anche quando passa', () => {
    // the job video of 19-12 passed its hook check at exactly the limit
    const checks = [
      { name: 'gancio: movimento nei primi 6 s', ok: true, maxStaticSec: 1 },
      { name: 'card: movimento e riempimento', ok: true, maxStaticSec: 1.2, maxBlankSec: 0 },
      { name: 'ritrascrizione', ok: true, coverage: 0.941, coveragePrimary: 0.902, coverageSecond: 0.88 },
      { name: 'numeri parlati = copione (trascrizione)', ok: true, expected: 8, recovered: 1, failed: [] },
      qa.checkLoudness({ integratedLufs: -14.5, truePeakDb: -1.7 }),
      { name: 'fotogrammi neri/uniformi', ok: true, worstSec: 0 },
      { name: 'lampeggi', ok: true, worst: 0 },
      qa.checkDuration(48.4667),
      { name: 'hyperframes check', ok: true, detail: '0 errori' },
    ];
    expect(qa.qaMargins(checks)).toBe('gancio 1/1 s, card 1.2/1.8 s (vuota 0/0.3 s), ritrascrizione 94.1%/90%, primo motore 90.2%, '
      + 'numeri 8/8 (1 alla seconda trascrizione), loudness -14.5 LUFS (-14 ±1), picco -1.7/-1 dBTP, uniformi 0/0.3 s, lampeggi 0/6, durata 48.47 s (25-59)');
    // a failed number is counted as missing; a check that is absent is simply not listed
    expect(qa.qaMargins([{ name: 'numeri parlati = copione (trascrizione)', ok: false, expected: 8, recovered: 0, failed: [{}, {}] }])).toBe('numeri 6/8');
    // a measure that is not a number is left out, never printed as NaN
    expect(qa.qaMargins([{ name: 'loudness', ok: false, integratedLufs: -14.2, truePeakDb: Number.NaN }])).toBe('loudness -14.2 LUFS (-14 ±1)');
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

describe('v2: gancio cinetico', () => {
  it('motif: elenco chiuso, scelta dal kind e dal tema, nello schema', () => {
    expect(MOTIFS).toEqual(['clock', 'queue', 'money', 'jobs', 'document', 'question']);
    expect(defaultMotif('border')).toBe('queue');
    expect(defaultMotif('job')).toBe('jobs');
    expect(defaultMotif('article', { title: 'Stipendio netto 2026' })).toBe('money');
    expect(defaultMotif('article', { title: 'Puoi restare con la mutua?' })).toBe('question');
    expect(defaultMotif('article', { title: 'Il regime dei nuovi' })).toBe('document');
    const bad = structuredClone(example('border-attese-settimana'));
    bad.scenes[0].show.motif = 'drago';
    expect(validateExplainerScript(bad).errors.join('|')).toContain('motif');
    bad.scenes[0].show.motif = 'clock';
    expect(validateExplainerScript(bad).ok).toBe(true);
  });

  it.each(MOTIFS)('motivo %s: marcatura valida e tempi forti dentro la scena, almeno uno ogni 1,6 s', (m) => {
    const html = motifMarkup(m, 's0');
    expect(html).toContain('id="s0-mot"');
    const sch = motifSchedule(m, 0.25, 7.5);
    const ts = sch.events.map((e: any) => e.t).filter((t: number) => t < 7.5).sort((a: number, b: number) => a - b);
    expect(ts.length).toBeGreaterThan(2);
    let prev = 0.25;
    for (const t of ts) { expect(t - prev).toBeLessThanOrEqual(1.6); prev = t; }
  });

  // 20-12 (job-2026-12-19, run 50619115042): gancio da 0,25 a 5,387 s, niente spazio per il secondo giro della slot.
  // Dopo la vincita (2,8 s) e le scintille restava solo il lampeggio sottile della cornice: card ferma 1,67 s.
  it('slot dei lavori: dopo l’ultima vincita i rulli respirano fino alla fine del gancio, qualunque sia la sua durata', () => {
    const real = motifSchedule('jobs', 0.25, 5.387);
    expect(real.spins).toHaveLength(1);
    expect(real.idle.start).toBeCloseTo(real.win + JOBS_WIN_SETTLE, 3);
    expect(real.idle.start + real.idle.half * real.idle.halves).toBeCloseTo(5.387 - WAIT_PULSE.guard, 3);
    expect(real.idle.half).toBeLessThanOrEqual(WAIT_PULSE.half + 1e-9);
    for (let end = 3.2; end <= 9.01; end += 0.05) {
      const sch = motifSchedule('jobs', 0.25, end);
      const settled = sch.win + JOBS_WIN_SETTLE;
      if (end - WAIT_PULSE.guard - settled >= WAIT_PULSE.minSpan) {
        // dalla fine delle scintille allo stacco: tutto coperto, nessun tween oltre la fine
        expect(sch.idle.start).toBeCloseTo(settled, 3);
        expect(sch.idle.start + sch.idle.half * sch.idle.halves).toBeCloseTo(end - WAIT_PULSE.guard, 3);
      } else {
        // troppo poco tempo per respirare: le scintille e la cornice arrivano quasi allo stacco
        expect(sch.idle).toBeNull();
        expect(end - sch.win).toBeLessThan(JOBS_WIN_SETTLE + WAIT_PULSE.minSpan + WAIT_PULSE.guard + 1e-9);
      }
    }
  });

  it('il titolo del gancio col motivo è intero al fotogramma zero, senza shine', () => {
    const s = normalizeScript(example('border-attese-settimana'));
    const c = composeExplainer(s, fakeAligned(s));
    const hook = c.plan.scenes[0];
    const w = hook.beats.words as number[];
    expect(w.length).toBe(s.scenes[0].show.title.split(/\s+/u).length);
    expect(w.every((t) => t === 0)).toBe(true);
    expect(c.html).not.toMatch(/class="[^"]*\bshine/u);
    expect(hook.data.motif).toBe('queue');
    expect(c.events.some((e: any) => e.major && e.kind === 'motif-queue' && e.t < 1)).toBe(true);
  });

  it('QA: nei primi 6 s la card non resta ferma oltre 1,0 s (finestra sul fotogramma)', () => {
    const fps = 15, size = 64, n = 150;
    const data = new Uint8Array(n * size);
    for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) data[i * size + k] = i < 45 ? ((i * 37 + k * 11) % 256) : ((k * 11) % 256);
    const an = qa.hookWindow({ data, frameSize: size, frames: n }, fps);
    expect(an.maxStaticSec).toBeGreaterThan(1.0);
    expect(qa.checkHookMotion(an).ok).toBe(false);
    const moving = new Uint8Array(n * size);
    for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) moving[i * size + k] = (i * 37 + k * 11) % 256;
    expect(qa.checkHookMotion(qa.hookWindow({ data: moving, frameSize: size, frames: n }, fps)).ok).toBe(true);
  });
});

describe('v2: aperture di scena senza buchi fermi (finestra del gancio)', () => {
  // Il 19-12 il video del lavoro fu bocciato: gancio breve → la finestra di 6 s copre l'apertura della classifica,
  // dove il posto vuoto pulsava solo a cicli interi da 0,9 s (e con opacità pallida, sotto soglia) e restava fermo 1,07 s.
  it('waitPulse: riempie l\u2019attesa per intero, mezze corse ≤ 0,45 s, finisce prima del cue', () => {
    for (const [from, until] of [[4.4, 5.0], [4.4, 5.35], [4.4, 5.9], [4.4, 6.0], [0.45, 9.3]] as const) {
      const w = waitPulse(from, until)!;
      expect(w.start).toBe(from);
      expect(w.half).toBeLessThanOrEqual(WAIT_PULSE.half + 1e-9);
      const end = w.start + w.half * w.halves;
      expect(end).toBeLessThanOrEqual(until - WAIT_PULSE.guard + 0.002);
      expect(end).toBeGreaterThanOrEqual(until - WAIT_PULSE.guard - 0.002);
    }
    expect(waitPulse(4.4, 4.5)).toBeNull();
  });

  // gancio di 4, 6 e 8 s di voce: nelle scene che aspettano la voce nessun intervallo fermo > 0,8 s tra entrata e prima battuta
  it.each([0.2, 0.3, 0.4])('classifica e documento dopo un gancio con parole ogni %s s: attesa riempita da una pulsazione', (step) => {
    const s = normalizeScript(example('job-classifica-15-dicembre'));
    const sw = scriptWords(s.scenes);
    let t = 0.3; let scene = 0;
    const words = sw.map((w: any) => { if (w.scene !== scene) { t += 0.35; scene = w.scene; } const r = { text: w.text, scene: w.scene, start: t, end: t + 0.28, how: 'match' }; t += scene === 0 ? step : 0.6; return r; });
    const c = composeExplainer(s, { words, duration: Math.ceil((t + 1.3) * 30) / 30 });
    const rk = c.plan.scenes.find((x: any) => x.type === 'ranking')!;
    for (const rank of rk.data.mine as number[]) {
      const at = rk.beats.times[rank];
      const w = rk.beats.pulse[rank];
      if (!w) { expect(at - (rk.ready + 0.2)).toBeLessThan(WAIT_PULSE.minSpan + WAIT_PULSE.guard); continue; }
      expect(w.start).toBeCloseTo(rk.ready + 0.2, 3);
      expect(w.start + w.half * w.halves).toBeLessThanOrEqual(at);
      expect(at - (w.start + w.half * w.halves)).toBeLessThanOrEqual(WAIT_PULSE.guard + 0.003);
    }
    // documento: la carta respira fino alla prima riga
    const sd = normalizeScript(example('article-vecchio-o-nuovo'));
    const swd = scriptWords(sd.scenes);
    let td = 0.3; let sc2 = 0;
    const wd = swd.map((w: any) => { if (w.scene !== sc2) { td += 0.35; sc2 = w.scene; } const r = { text: w.text, scene: w.scene, start: td, end: td + 0.28, how: 'match' }; td += sc2 === 0 ? step : 0.6; return r; });
    const cd = composeExplainer(sd, { words: wd, duration: Math.ceil((td + 1.3) * 30) / 30 });
    const doc = cd.plan.scenes.find((x: any) => x.type === 'document');
    if (doc?.beats.idle) {
      const i = doc.beats.idle;
      expect(i.halves + (i.halves % 2)).toBeGreaterThanOrEqual(2);
      expect(i.start + i.half * i.halves).toBeLessThanOrEqual(doc.beats.lines[0]);
    }
  });

  // 20-12: il gancio a quiz (senza motivo) del copione d'esempio arrivava a 1,00 s fermi: le parole del titolo
  // possono distare 1,3 s e l'ingresso dura 0,34 s. Ora titolo e opzioni pulsano mentre aspettano la voce.
  it.each([0.2, 0.3, 0.4, 0.5])('quiz con parole del gancio ogni %s s: titolo e opzioni pulsano nelle attese, ferme nella copertina', (step) => {
    const s = normalizeScript(example('article-vecchio-o-nuovo'));
    const sw = scriptWords(s.scenes);
    let t = 0.3; let scene = 0;
    const words = sw.map((w: any) => { if (w.scene !== scene) { t += 0.35; scene = w.scene; } const r = { text: w.text, scene: w.scene, start: t, end: t + 0.28, how: 'match' }; t += scene === 0 ? step : 0.6; return r; });
    const c = composeExplainer(s, { words, duration: Math.ceil((t + 1.3) * 30) / 30 });
    const hook = c.plan.scenes[0];
    const b = hook.beats;
    expect(hook.data.n).toBeGreaterThan(0);
    const cover = hookCoverTime({ end: hook.end, words: b.words, optIn: b.optIn, motif: b.motif });
    const covered = (from: number, until: number, segs: any[]) => {
      // i tratti riempiono l'attesa, a meno dello stacco intorno alla copertina e della guardia finale
      const spans = segs.map((p) => [p.start, p.start + p.half * p.halves]);
      for (const [a, z] of spans) {
        expect(a).toBeGreaterThanOrEqual(from - 1e-6);
        expect(z).toBeLessThanOrEqual(until + 1e-6);
        // nessun tratto attraversa la copertina: nello scatto tutto è a scala 1
        expect(cover > a + 1e-6 && cover < z - 1e-6).toBe(false);
      }
      // ogni tratto scoperto è più corto di una pulsazione minima (più lo stacco della copertina)
      const edges = [from, ...spans.flat(), until];
      for (let k = 0; k < edges.length; k += 2) expect(edges[k + 1] - edges[k]).toBeLessThan(WAIT_PULSE.minSpan + WAIT_PULSE.guard + 0.05 + 1e-6);
      if (until - from >= 0.6) expect(spans.length).toBeGreaterThan(0);
    };
    b.words.forEach((wt: number, k: number) => covered(wt + HOOK_WORD_IN, k + 1 < b.words.length ? b.words[k + 1] : b.optIn[0], b.pulse.words[k]));
    b.optIn.forEach((ot: number, i: number) => covered(ot + HOOK_OPTION_IN, b.reveal ?? hook.end, b.pulse.options[i]));
  });

  it('copertina: una sola formula per il piano del gancio e per build-explainer; i ganci col motivo non pulsano', () => {
    // il caso reale del 20-12 (job-2026-12-19): vincita a 2,8 s, copertina a 3,1 s
    expect(hookCoverTime({ end: 5.387, words: [0.39, 0.55, 0.84, 1, 1.16, 1.32], optIn: [], motif: { win: 2.8 } })).toBeCloseTo(3.1, 6);
    expect(hookCoverTime({ end: 3.0, words: [0.4, 2.9], optIn: [] })).toBeCloseTo(2.8, 6);
    expect(hookCoverTime({ end: 9, words: [], optIn: [] })).toBe(1.2);
    const s = normalizeScript(example('border-attese-settimana'));
    const c = composeExplainer(s, fakeAligned(s));
    expect(c.plan.scenes[0].beats.pulse).toBeUndefined();
    expect(fs.readFileSync(new URL('../scripts/social-video/build-explainer.mjs', import.meta.url), 'utf8')).toContain('hookCoverTime({ end: comp.plan.scenes[0].end');
  });
});

describe('v2: classifica agganciata alla voce', () => {
  const ranking = (items: any[], say: string) => ({ type: 'ranking', say, show: { title: 'I cinque', items } });
  const it5 = (r: number, t: string) => ({ rank: r, title: t, subtitle: 'Lugano' });

  it('una scena da cinque: i posti arrivano sulla parola «quinto…primo», dal basso verso l’alto, il primo per ultimo', () => {
    const s = normalizeScript(example('job-classifica-15-dicembre'));
    s.scenes.splice(1, 3, ranking([it5(1, 'Alfa uno'), it5(2, 'Beta due'), it5(3, 'Gamma tre'), it5(4, 'Delta quattro'), it5(5, 'Epsilon cinque')],
      'Dal quinto al primo. Quinto: epsilon cinque a Lugano. Quarto: delta quattro a Lugano. Terzo: gamma tre a Lugano. Secondo: beta due a Lugano. Primo: alfa uno a Lugano.'));
    const al = fakeAligned(s);
    const c = composeExplainer(s, al);
    const sc = c.plan.scenes[1];
    const t = sc.beats.times;
    expect(t[5]).toBeLessThan(t[4]); expect(t[4]).toBeLessThan(t[3]); expect(t[3]).toBeLessThan(t[2]); expect(t[2]).toBeLessThan(t[1]);
    const word = (txt: string, from: number) => al.words.filter((w: any) => w.scene === 1 && w.start >= from && normToken(w.text) === txt)[0];
    for (const [rank, ord] of [[5, 'quinto'], [4, 'quarto'], [3, 'terzo'], [2, 'secondo'], [1, 'primo']] as const) {
      const w = al.words.filter((x: any) => x.scene === 1 && normToken(x.text) === ord).at(-1);
      expect(Math.abs(t[rank] - (w.start - 0.1))).toBeLessThan(0.9);
    }
    expect(sc.data.hasFirst).toBe(true);
    expect(sc.beats.win).toBe(t[1]);
    expect(word('primo', 0)).toBeTruthy();
  });

  it('classifica spezzata su più scene: i posti già svelati restano in lista, il primo solo nell’ultima', () => {
    const s = normalizeScript(example('job-classifica-15-dicembre'));
    expect(rankingGroups(s.scenes)).toEqual([[1, 2, 3]]);
    expect(validateExplainerScript(s).errors).toEqual([]);
    const c = composeExplainer(s, fakeAligned(s));
    const [a, b, d] = [1, 2, 3].map((i) => c.plan.scenes[i]);
    expect(a.data).toMatchObject({ total: 5, before: [], mine: [5, 4], hasFirst: false });
    expect(b.data).toMatchObject({ total: 5, before: [5, 4], mine: [3, 2], hasFirst: false });
    expect(d.data).toMatchObject({ total: 5, before: [5, 4, 3, 2], mine: [1], hasFirst: true });
    // nella scena 3 le righe 5..2 sono già in pagina e il posto 1 è un segnaposto finché la voce non lo nomina
    const html = c.html.slice(c.html.indexOf('id="c3"'));
    for (const r of [5, 4, 3, 2, 1]) expect(html).toContain(`id="s3-r${r}"`);
    expect(html).toContain('id="s3-g1"');
  });

  it('schema: rank non 1..n in una scena sola ma completi nel gruppo; scene fuori ordine o lacune sono errori', () => {
    const s = normalizeScript(example('job-classifica-15-dicembre'));
    const swap = structuredClone(s); [swap.scenes[1], swap.scenes[2]] = [swap.scenes[2], swap.scenes[1]];
    expect(validateExplainerScript(swap).errors.join('|')).toContain('rank scendono');
    const gap = structuredClone(s); gap.scenes[2].show.items = [gap.scenes[2].show.items[0]];
    expect(validateExplainerScript(gap).errors.join('|')).toContain('devono essere 1..');
  });

  it('la corona non copre il titolo: la prima riga parte sotto il titolo con margine per la corona', () => {
    const s = normalizeScript(example('job-classifica-15-dicembre'));
    const c = composeExplainer(s, fakeAligned(s));
    const html = c.html.slice(c.html.indexOf('id="c3"'));
    const top1 = Number(/id="s3-r1" style="top:(\d+)px/u.exec(html)![1]);
    const kick = /class="kick" id="s3-kick" style="font-size:(\d+)px;line-height:1.1"/u.exec(html);
    expect(kick).toBeTruthy();
    expect(top1).toBeGreaterThanOrEqual(40 + 38 + 30);
  });
});

describe('v2: marchi di terzi, fondale, peso', () => {
  it('nessun marchio di terzi: niente TILO, livrea viola con «frontaliereticino.ch», logo vero nel follow', () => {
    const s = normalizeScript(example('job-classifica-15-dicembre'));
    const c = composeExplainer(s, fakeAligned(s));
    expect(c.html).not.toMatch(/tilo/iu);
    expect(c.html).not.toContain('#d62828');
    expect(c.html).toContain('>frontaliereticino.ch</text>');
    expect(c.html).toContain('aria-label="Frontaliere Ticino"');
    expect(c.html).not.toContain('<span class="fl-av">f</span>');
  });

  it('il fondale è deterministico per id e cambia con id, kind e giorno', () => {
    const a = sceneryVariant('abc-1', 'job', '2026-12-16');
    expect(sceneryVariant('abc-1', 'job', '2026-12-16')).toEqual(a);
    expect(a.season).toBe('winter');
    expect(sceneryVariant('abc-1', 'job', '2026-07-16').season).toBe('summer');
    expect(sceneryVariant('abc-1', 'border', '2026-12-16').fg).toBe('road');
    expect(a.fg).toBe('work');
    expect(sceneryVariant('abc-1', 'article', '2026-12-16').fg).toBe('station');
    const variants = new Set(Array.from({ length: 40 }, (_, i) => { const v = sceneryVariant(`id-${i}`, 'border', '2026-05-01'); return `${v.weather}/${v.start}`; }));
    expect(variants.size).toBeGreaterThan(4);
    expect(scenerySvg({ seed: 'x', kind: 'job', env: a })).toContain('id="crane"');
    expect(scenerySvg({ seed: 'x', kind: 'article', env: sceneryVariant('x', 'article', '2026-05-01') })).toContain('id="stTrain"');
    expect(scenerySvg({ seed: 'x', kind: 'border', env: sceneryVariant('x', 'border', '2026-05-01') })).toContain('id="dogana"');
  });

  it('l’ordine delle transizioni dipende dal seme ma resta valido', () => {
    const a = transitionVariants(9, 1) as string[]; const b = transitionVariants(9, 3) as string[];
    expect(a).not.toEqual(b);
    for (const v of [a, b]) { expect(v[8]).toBe('night'); for (let i = 2; i < 9; i++) expect(v[i]).not.toBe(v[i - 1]); }
  });

  it('i coriandoli dell’outro non passano sul testo: il piano dà la fascia da evitare', () => {
    const s = normalizeScript(example('article-vecchio-o-nuovo'));
    const c = composeExplainer(s, fakeAligned(s));
    const z = c.plan.outro.zone;
    expect(z.top).toBeLessThan(z.bottom);
    expect(z.bottom).toBeGreaterThan(700);
    const rt = readFileSync(new URL('assets/runtime.js', KIT), 'utf8');
    expect(rt).toContain('var Z = O.zone');
  });

  it('copioni reali: unit lunga, valore testuale, caption assente, classifica da cinque con 80 parole di voce', () => {
    const s = normalizeScript(example('border-attese-settimana'));
    s.scenes[2].show = { label: 'Stipendio mensile', value: "CHF 41'834–64'005 l'anno", unit: '' };
    delete s.scenes[2].show.unit;
    s.scenes[3].show.left.unit = 'CHF al mese'; s.scenes[3].show.right.unit = 'CHF al mese';
    delete s.caption;
    expect(validateExplainerScript(s).errors).toEqual([]);
    const c = composeExplainer(s, fakeAligned(s));
    expect(c.html).toContain("CHF 41&#39;834–64&#39;005 l&#39;anno");
    expect(isKnownPlace('San Pietro')).toBe(true);
    expect(resolvePlace('San Pietro').label).toBe('San Pietro');
  });

  it('il confronto fra tempi: il mosaico del gancio ha un fotogramma ogni 0,5 s fino a 8 s', () => {
    expect(hookTimes(40)).toEqual(Array.from({ length: 16 }, (_, i) => i * 0.5));
  });
});

describe('v2.1: il numero mostrato è sempre quello del copione', () => {
  const cases: Array<[string, string, number, string]> = [
    ['64 mila', 'Lo stipendio arriva fino a 64 mila franchi l’anno.', 64000, '64.000'],
    ['1,2 milioni', 'Il fondo vale 1,2 milioni di franchi in tutto.', 1200000, '1.200.000'],
    ['milleduecentocinquanta', 'Costa milleduecentocinquanta franchi ogni mese qui.', 1250, '1.250'],
    ['5,3 per cento', 'La quota è del 5,3 per cento sul totale lordo.', 5.3, '5,3'],
    ["41'834", 'Il reddito medio è di 41’834 franchi lordi l’anno.', 41834, '41.834'],
  ];
  const base = () => {
    const s = example('article-vecchio-o-nuovo');
    const idx = s.scenes.findIndex((x: any) => x.type === 'percent' || x.type === 'number');
    return { s, idx };
  };
  it.each(cases)('number: voce «%s» → DOM atteso «%s»', (_n, say, value, expected) => {
    const { s, idx } = base();
    s.scenes[idx] = { type: 'number', say, show: { label: 'Valore del caso', value, unit: 'CHF', note: 'nota' } };
    const n = normalizeScript(s);
    const c = composeExplainer(n, fakeAligned(n));
    expect(c.html).toContain(`data-qa-final="${expected}"`);
    const sc = c.plan.scenes[idx];
    expect(sc.data.final).toBe(expected);
    expect(sc.data.value).toBe(value);
  });
  it('percent con decimali mostra il valore intero del copione', () => {
    const s = example('article-vecchio-o-nuovo');
    const idx = s.scenes.findIndex((x: any) => x.type === 'percent');
    expect(idx).toBeGreaterThan(-1);
    s.scenes[idx].show.value = 5.3; s.scenes[idx].say = 'La quota è del 5,3 per cento sul totale lordo della somma.';
    const n = normalizeScript(s);
    const c = composeExplainer(n, fakeAligned(n));
    expect(c.html).toContain('data-qa-final="5,3"');
    expect(c.plan.scenes[idx].data.decimals).toBe(1);
  });
  it('fmtNum / decimalsOf', () => {
    expect(fmtNum(64000, 0)).toBe('64.000');
    expect(fmtNum(1200000, 0)).toBe('1.200.000');
    expect(decimalsOf(5.3)).toBe(1); expect(decimalsOf(12.345)).toBe(2); expect(decimalsOf(64000)).toBe(0);
  });
  it('il runtime non anima mai textContent con tween/set (GSAP legge «64.000» come 64)', () => {
    const rt = readFileSync(new URL('assets/runtime.js', KIT), 'utf8');
    expect(rt).not.toMatch(/\{\s*textContent\s*:/u);
    expect(rt).toContain('textSteps');
  });
  it('QA DOM: «64» invece di «64.000» è bloccante', () => {
    const bad = compareFinals([{ scene: 1, type: 'number', id: 's1-val', expected: '64.000', actual: '64' }]);
    expect(bad.ok).toBe(false);
    expect(bad.detail).toContain('64');
    expect(compareFinals([{ scene: 1, type: 'number', id: 's1-val', expected: '64.000', actual: ' 64.000 ' }]).ok).toBe(true);
    expect(compareFinals([{ scene: 2, type: 'compare', id: 'cv', expected: '1.250', actual: '1.25' }]).ok).toBe(false);
  });
});

describe('v2.1: copertina con titolo intero', () => {
  const card = { x: 84, y: 352, w: 732, h: 676 };
  const w = (text: string, opacity = 1, y = 460) => ({ text, opacity, rect: { x: 124, y, w: 200, h: 90 } });
  it('titolo intero, opaco, dentro card e ritaglio 3:4 → ok', () => {
    expect(checkCoverTitle({ expected: 'Lo stipendio più alto', words: [w('Lo'), w('stipendio'), w('più'), w('alto')], card }).ok).toBe(true);
  });
  it('parola mancante o non ancora opaca → bloccante', () => {
    expect(checkCoverTitle({ expected: 'Nuovi frontalieri e IRPEF italiana', words: [w('Nuovi'), w('frontalieri'), w('e')], card }).ok).toBe(false);
    expect(checkCoverTitle({ expected: 'A B', words: [w('A'), w('B', 0.2)], card }).ok).toBe(false);
  });
  it('titolo fuori dal ritaglio 3:4 o fuori card → bloccante', () => {
    expect(GRID_CROP).toEqual({ x: 0, y: 240, w: 1080, h: 1440 });
    expect(checkCoverTitle({ expected: 'A', words: [w('A', 1, 200)], card }).ok).toBe(false);
    expect(checkCoverTitle({ expected: 'A', words: [{ text: 'A', opacity: 1, rect: { x: 700, y: 460, w: 200, h: 90 } }], card }).ok).toBe(false);
  });
});

describe('v2.1: configurazione unica', () => {
  it('il file è valido e le costanti del kit la leggono', () => {
    expect(validateExplainerConfig(CONFIG).ok).toBe(true);
    expect(qa.LIMITS.hookStaticMaxSec).toBe(CONFIG.checks.hookStaticMaxSec);
    expect(qa.LIMITS.durationSec).toEqual(CONFIG.checks.durationSec);
    expect(DEFAULT_PROVIDER).toBe(CONFIG.voice.provider);
    expect(defaultMotif('border')).toBe(CONFIG.rubrics.border.motif);
    expect(Object.keys(CONFIG.rubrics).sort()).toEqual(['article', 'border', 'job']);
  });
  it('nessuna chiave per saltare un controllo e soglie solo entro i limiti', () => {
    const c = JSON.parse(JSON.stringify(CONFIG));
    expect(() => loadExplainerConfig({ ...c, checks: { ...c.checks, skipAsr: true } })).toThrow(/sconosciuta/);
    expect(() => loadExplainerConfig({ ...c, checks: { ...c.checks, hookStaticMaxSec: 30 } })).toThrow(/limiti/);
    expect(() => loadExplainerConfig({ ...c, checks: { ...c.checks, asrMinCoverage: 0 } })).toThrow(/limiti/);
    expect(() => loadExplainerConfig({ ...c, checks: { ...c.checks, maxBytes: 99 * 1024 * 1024 } })).toThrow(/limiti/);
    expect(() => loadExplainerConfig({ ...c, rubrics: { ...c.rubrics, job: { ...c.rubrics.job, foreground: 'mare' } } })).toThrow(/foreground/);
    expect(() => loadExplainerConfig({ ...c, rubrics: { border: c.rubrics.border } })).toThrow(/mancante/);
  });
  it('kitVersion = versione + hash breve stabile, e cambia se cambia la configurazione', () => {
    expect(kitVersion()).toMatch(/^\d+\.\d+\.\d+\+[0-9a-f]{8}$/u);
    const c = JSON.parse(JSON.stringify(CONFIG));
    expect(kitVersion(c)).toBe(kitVersion());
    c.checks.cardStaticMaxSec = 1.5;
    expect(kitVersion(c)).not.toBe(kitVersion());
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
  });
});

describe('v2.2: storie (max 60 s, zona sicura)', () => {
  it('durata ammessa 25-59 s, bloccante; la configurazione non può allargarla', () => {
    expect(CONFIG.checks.durationSec).toEqual({ min: 25, max: 59 });
    expect(qa.checkDuration(54.7).ok).toBe(true);
    expect(qa.checkDuration(59.9).ok).toBe(false);
    expect(qa.checkDuration(75.3).ok).toBe(false);
    const c = JSON.parse(JSON.stringify(CONFIG));
    c.checks.durationSec.max = 75;
    expect(() => loadExplainerConfig(c)).toThrow(/limiti/);
  });
  it('i copioni sono limitati a 135 parole', () => {
    expect(LIMITS.words.max).toBe(135);
    for (const n of EXAMPLES) expect(validateExplainerScript(example(n)).ok).toBe(true);
  });
  it('zona sicura: niente testo nei primi 250 px e negli ultimi 340 px', () => {
    expect(CONFIG.checks.storySafeTopPx).toBe(250);
    expect(CONFIG.checks.storySafeBottomPx).toBe(340);
    const lim = { topPx: 250, bottomPx: 340 };
    expect(checkStorySafe({ minTop: 294, maxBottom: 1250, topAt: 1, bottomAt: 2, topWhat: 'pill', bottomWhat: 'fonte' }, lim).ok).toBe(true);
    expect(checkStorySafe({ minTop: 200, maxBottom: 1250, topAt: 1, bottomAt: 2, topWhat: 'pill', bottomWhat: 'fonte' }, lim).ok).toBe(false);
    expect(checkStorySafe({ minTop: 300, maxBottom: 1600, topAt: 1, bottomAt: 2, topWhat: 'card 1', bottomWhat: 'sottotitolo' }, lim).detail).toContain('1580');
    expect(checkStorySafe({ minTop: Infinity, maxBottom: -Infinity }, lim).ok).toBe(false);
  });
});

describe('v2.3: dichiarazione «Voce generata con IA» dentro il video', () => {
  const txt = CONFIG.disclosure.aiVoiceText;
  const ok = (t: number) => ({ t, text: txt, opacity: 1, top: 1258, bottom: 1302, left: 300, right: 700 });
  it('il testo è validato nella configurazione del kit', () => {
    expect(txt).toBe('Voce generata con IA');
    const c = JSON.parse(JSON.stringify(CONFIG));
    c.disclosure.aiVoiceText = 'Video del sito';
    expect(() => loadExplainerConfig(c)).toThrow(/IA/);
    c.disclosure = { aiVoiceText: txt, enabled: false };
    expect(() => loadExplainerConfig(c)).toThrow(/sconosciuta/);
  });
  it('è nel markup di ogni composizione, per tutta la durata, dentro la zona sicura', () => {
    for (const n of EXAMPLES) {
      const s = normalizeScript(example(n));
      const c = composeExplainer(s, fakeAligned(s));
      expect(c.html).toContain(`<div id="aidisc" class="clip" data-start="0" data-duration="${c.plan.duration}"`);
      expect(c.html).toContain(`<span>${txt}</span>`);
    }
    const css = readFileSync(new URL('assets/style.css', KIT), 'utf8');
    const top = Number(/#aidisc\{[^}]*top:(\d+)px/u.exec(css)?.[1]);
    expect(top).toBeGreaterThanOrEqual(CONFIG.checks.storySafeTopPx);
    expect(top + 50).toBeLessThanOrEqual(1920 - CONFIG.checks.storySafeBottomPx);
  });
  it.each([
    ['openai-realtime', 'off', false],
    ['supertonic', 'off', true],
    ['openai-realtime', 'on', true],
    ['openai-realtime', undefined, true],
    ['openai-realtime', 'invalid', true],
  ] as const)('composizione con provider %s e modalità %s', (provider, mode, expected) => {
    const s = normalizeScript(example(EXAMPLES[0]));
    const includeAiDisclosure = requiresExplainerAiDisclosure(provider, { SOCIAL_AI_LABEL_MODE: mode });
    const comp = composeExplainer(s, fakeAligned(s), { includeAiDisclosure });
    expect(includeAiDisclosure).toBe(expected);
    expect(comp.html.includes('id="aidisc"')).toBe(expected);
  });
  it('controllo DOM in off: tutti i campioni devono essere privi del nodo', () => {
    const absent = { t: 0, missing: true };
    expect(checkAiDisclosure([absent, { ...absent, t: 1 }], null).ok).toBe(true);
    expect(checkAiDisclosure([absent, ok(1)], null).ok).toBe(false);
    expect(checkAiDisclosure([], null).ok).toBe(false);
  });
  it('controllo DOM: assente, diversa, trasparente o fuori zona → bloccante', () => {
    const lim = { topPx: 250, bottomPx: 340 };
    expect(checkAiDisclosure([ok(0.5), ok(1), ok(40)], txt, lim).ok).toBe(true);
    expect(checkAiDisclosure([ok(0.5), { t: 1, missing: true }], txt, lim).ok).toBe(false);
    expect(checkAiDisclosure([{ ...ok(1), text: 'Voce naturale' }], txt, lim).ok).toBe(false);
    expect(checkAiDisclosure([{ ...ok(1), opacity: 0.4 }], txt, lim).ok).toBe(false);
    expect(checkAiDisclosure([{ ...ok(1), bottom: 1700 }], txt, lim).ok).toBe(false);
    expect(checkAiDisclosure([], txt, lim).ok).toBe(false);
  });
});

describe('v2.4: numero e unità non si separano a capo riga', () => {
  it('glueUnits mette lo spazio non separabile fra numero e unità', () => {
    expect(glueUnits('fino a 64 mila franchi')).toBe(`fino a 64${NBSP}mila franchi`);
    expect(glueUnits('il 5,3 per cento')).toBe(`il 5,3${NBSP}per${NBSP}cento`);
    expect(glueUnits('ogni 5 minuti e 12 %')).toBe(`ogni 5${NBSP}minuti e 12${NBSP}%`);
    expect(glueUnits('5 annunci')).toBe('5 annunci');
  });
  it('a capo, «64 mila» resta sulla stessa riga a qualunque dimensione', () => {
    for (const w of [330, 400, 520, 660]) {
      const f = fitText('Lo stipendio più alto: 64 mila', { font: FONTS.display700, maxWidth: w, maxLines: 4, maxSize: 90, minSize: 30 });
      expect(f.lines.some((l: string) => /64\u00a0mila/u.test(l)), `w=${w}: ${JSON.stringify(f.lines)}`).toBe(true);
    }
  });
  it('il titolo del gancio ha una parola per «64 mila» e il piano ne ha altrettante', () => {
    const s = normalizeScript(example('border-attese-settimana'));
    s.scenes[0].show.title = 'Lo stipendio più alto: 64 mila';
    const c = composeExplainer(s, fakeAligned(s));
    expect(c.html).toContain(`<span class="wd">64${NBSP}mila</span>`);
    expect(c.plan.scenes[0].beats.words.length).toBe(5);
  });
});

describe('processi di render', () => {
  it('accetta un intero positivo e rifiuta ogni altro valore', () => {
    expect(defaultWorkers({ SOCIAL_EXPLAINER_WORKERS: '3' })).toBe(3);
    for (const bad of ['abc', '0', '-1', '1.5']) {
      expect(() => defaultWorkers({ SOCIAL_EXPLAINER_WORKERS: bad }), bad).toThrow(/SOCIAL_EXPLAINER_WORKERS non valido/);
    }
    expect(defaultWorkers({})).toBeGreaterThanOrEqual(2);
  });
});

describe('formato orizzontale', () => {
  it.each(['it', 'en', 'de', 'fr'])('compone il copione Incolla link in %s', (language) => {
    const input = example(`paste-link-${language}`);
    expect(validateExplainerScript(input).errors).toEqual([]);
    const script = normalizeScript(input);
    const words = script.scenes.reduce((sum: number, { say }: { say: string }) => sum + countWords(say), 0);
    expect(words).toBeGreaterThanOrEqual(110);
    expect(words).toBeLessThanOrEqual(130);
    const aligned = fakeAligned(script);
    const { html, plan } = composeExplainer(script, aligned, { format: 'landscape' });
    expect(plan).toMatchObject({ width: 1920, height: 1080, fps: 30 });
    expect(html).toContain(`<html lang="${language}" data-resolution="landscape">`);
    expect(html).toContain(script.sourceUrl.replace('https://', ''));
    expect(plan.captions.flatMap((cue: { words: unknown[] }) => cue.words)).toHaveLength(aligned.words.length);
  });

  it('lega la punteggiatura francese alla parola pronunciata', () => {
    const script = normalizeScript(example('paste-link-fr'));
    expect(script.scenes[0].say).toMatch(/site\?$/u);
    expect(scriptWords(script.scenes).every((word: { norm: string }) => Boolean(word.norm))).toBe(true);
  });

  it('usa il layout verticale in assenza del formato e rifiuta valori ignoti', () => {
    const script = example(EXAMPLES[0]);
    const aligned = fakeAligned(script);
    const portrait = composeExplainer(script, aligned);
    expect(portrait.plan).toMatchObject({ width: 1080, height: 1920, fps: 30 });
    expect(portrait).toEqual(composeExplainer(script, aligned, { format: 'portrait' }));
    expect(() => composeExplainer(script, aligned, { format: 'square' })).toThrow('formato explainer non valido');
  });
});

describe('valore numerico pronunciato', () => {
  it('riconosce il prezzo tedesco in lettere o in cifre e rifiuta un importo diverso', async () => {
    const script = example('paste-link-de');
    const words = fakeAligned(script).words;
    const { value, spokenValue } = script.scenes[2].show;
    const values = [{ scene: 2, value, spokenValue }];
    const expected = normalizeSpokenValues(words, values);
    const heard = normalizeSpokenValues(words, values, { transcript: true });
    expect((await qa.checkSpokenNumbers({ words: expected, transcript: heard })).ok).toBe(true);
    const price = heard.findIndex((word: { text: string }) => word.text === '2.99');
    expect(price).toBeGreaterThanOrEqual(0);
    heard[price].text = '€2,99';
    expect((await qa.checkSpokenNumbers({ words: expected, transcript: normalizeSpokenValues(heard, values, { transcript: true }) })).ok).toBe(true);
    heard[price].text = '€2,98';
    expect((await qa.checkSpokenNumbers({ words: expected, transcript: normalizeSpokenValues(heard, values, { transcript: true }) })).ok).toBe(false);
  });
});
