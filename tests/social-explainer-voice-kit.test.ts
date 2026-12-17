// Integrazione della voce «supertonic» nel kit: testo parlato ≠ mostrato (mappa parola parlata → parola mostrata),
// blocco `voice` validato, ASR con motore scelto, rilievi del revisore su #21988 (workers, --first=).
// Nessuna rete, nessun modello, nessun Chrome.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error moduli .mjs senza tipi
import { alignSpoken, alignWords, scriptWords } from '../scripts/social-video/lib/align.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { toSpeech } from '../scripts/social-video/lib/speech-it.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { CONFIG, loadExplainerConfig, validateExplainerConfig, kitVersion } from '../scripts/social-video/lib/config.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { normalizeSegments, validateVoiceResult } from '../scripts/social-video/lib/tts.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { parseWorkers, defaultWorkers } from '../scripts/social-video/build-explainer.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { parseFirst } from '../scripts/social-video/tools/contact-sheet.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { defaultCacheDir, KIT_CACHE_DIR } from '../scripts/social-video/lib/tts-providers/supertonic/model.mjs';

const scenes = [
  { say: 'Fino a 64 mila franchi l’anno.' },
  { say: 'Con il 5,3% in più, dal 1 maggio.' },
];
const shown = () => scriptWords(scenes);
const speechOf = () => scenes.map((s, i) => { const sp = toSpeech(s.say); return { index: i, shown: sp.shownWords, tokens: sp.tokens, spoken: sp.spoken }; });
/** Parole «sentite» dalla voce: quelle PARLATE, 0,3 s ciascuna. */
const heard = () => {
  const out: any[] = []; let t = 0;
  for (const sp of speechOf()) for (const tok of sp.tokens) for (const w of String(tok.spoken).split(/\s+/u)) { out.push({ text: w, start: t, end: t + 0.3 }); t += 0.34; }
  return { timed: out, duration: t + 0.3 };
};

describe('voce: testo parlato diverso da quello mostrato', () => {
  it('i sottotitoli restano con le cifre e i tempi vengono dalle parole parlate', () => {
    const { timed, duration } = heard();
    const r = alignSpoken(shown(), speechOf(), timed, { duration });
    expect(r.words.map((w: any) => w.text)).toEqual(shown().map((w: any) => w.text));
    expect(r.words.map((w: any) => w.text)).toContain('64');
    expect(r.words.map((w: any) => w.text).join(' ')).not.toMatch(/sessanta/);
    expect(r.stats.coverage).toBe(1);
    for (let i = 1; i < r.words.length; i++) expect(r.words[i].start).toBeGreaterThanOrEqual(r.words[i - 1].start);
    // «64» copre la parola parlata «sessantaquattro»: non è un tempo inventato
    const w64 = r.words.find((w: any) => w.text === '64');
    expect(w64.how).toBe('match');
    expect(w64.end - w64.start).toBeGreaterThan(0.2);
  });

  it('una parola mostrata con più parole parlate prende l’intervallo che le contiene', () => {
    const { timed, duration } = heard();
    const r = alignSpoken(shown(), speechOf(), timed, { duration });
    const pct = r.words.find((w: any) => w.text === '5,3%');
    const parts = timed.filter((w: any) => ['cinque', 'virgola', 'tre', 'per', 'cento'].includes(w.text));
    expect(parts.length).toBe(5);
    expect(pct.start).toBeLessThanOrEqual(parts[0].start + 0.001);
    expect(pct.end).toBeGreaterThanOrEqual(parts[4].end - 0.001);
  });

  it('la mappa deve coprire ogni parola mostrata e restare nella scena', () => {
    const { timed, duration } = heard();
    const bad = speechOf(); bad[0].tokens = bad[0].tokens.filter((t: any) => t.shownIndex !== 2);
    expect(() => alignSpoken(shown(), bad, timed, { duration })).toThrow(/non ha nessuna parola parlata/);
    const out = speechOf(); out[1].tokens[0] = { ...out[1].tokens[0], shownIndex: 99 };
    expect(() => alignSpoken(shown(), out, timed, { duration })).toThrow(/fuori dalla scena/);
    expect(() => alignSpoken(shown(), [speechOf()[0]], timed, { duration })).toThrow(/manca la scena/);
  });

  it('senza mappa vale l’allineamento di prima (stesso risultato)', () => {
    const fixtureWords = shown().map((w: any, i: number) => ({ text: w.text, start: i * 0.4, end: i * 0.4 + 0.3 }));
    const a = alignWords(shown(), fixtureWords, { duration: 6 });
    expect(a.stats.coverage).toBe(1);
  });
});

describe('tts: contratto del provider esteso', () => {
  it('normalizeSegments conserva il tipo di scena (gancio/outro) quando c’è', () => {
    expect(normalizeSegments([{ index: 0, text: 'a', type: 'hook' }, 'b', { text: 'c' }])).toEqual([{ index: 0, text: 'a', type: 'hook' }, { index: 1, text: 'b' }, { index: 2, text: 'c' }]);
  });

  it('un `speech` malformato è un errore, non un tempo inventato', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-voice-'));
    try {
      const wav = path.join(dir, 'v.wav'); fs.writeFileSync(wav, 'x');
      const base = { wavPath: wav, durationMs: 1000 };
      const ok = [{ index: 0, tokens: [{ spoken: 'ciao', shownIndex: 0 }] }];
      expect(validateVoiceResult({ ...base, speech: ok }, 'p').speech).toEqual(ok);
      for (const bad of [{}, [{ index: 0 }], [{ index: 0, tokens: [] }], [{ index: 0, tokens: [{ spoken: 'a', shownIndex: -1 }] }], [{ index: 0, tokens: [{ spoken: 5, shownIndex: 0 }] }]]) {
        expect(() => validateVoiceResult({ ...base, speech: bad }, 'p')).toThrow(/speech non valido/);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('config: blocco voice', () => {
  const clone = () => JSON.parse(JSON.stringify(CONFIG));
  it('la voce di produzione è Supertonic M4 «molto espressiva» con regia versionata', () => {
    expect(CONFIG.voice.provider).toBe('supertonic');
    expect(CONFIG.voice.voiceId).toBe('M4');
    expect(CONFIG.voice.direction.style).toBe('molto-espressiva');
    expect(CONFIG.voice.direction.version).toBe('supertonic-direction-2');
    expect(validateExplainerConfig(CONFIG).ok).toBe(true);
  });
  it('voce, livello, prese e ritmo fuori dai limiti → configurazione rifiutata', () => {
    for (const edit of [
      (c: any) => { c.voice.voiceId = 'Z9'; },
      (c: any) => { c.voice.direction.params.level = 'urlata'; },
      (c: any) => { c.voice.direction.params.takes = 0; },
      (c: any) => { c.voice.direction.params.targetWpm = 400; },
      (c: any) => { c.voice.direction.version = 'supertonic-direction-0'; },
      (c: any) => { c.voice.provider = 'non-installato'; },
      (c: any) => { c.voice.provider = '../evil'; },
    ]) { const c = clone(); edit(c); expect(validateExplainerConfig(c).ok).toBe(false); }
  });
  it('la versione del kit cambia se cambia la regia della voce', () => {
    const c = clone(); c.voice.direction.params.takes = 5;
    expect(kitVersion(loadExplainerConfig(c))).not.toBe(kitVersion());
  });
});

describe('cache del modello', () => {
  it('sta sotto scripts/social-video/.cache (ignorata da git), a meno di SUPERTONIC_MODEL_DIR', () => {
    expect(KIT_CACHE_DIR.replace(/\\/g, '/')).toMatch(/scripts\/social-video\/\.cache\/$/);
    expect(defaultCacheDir({}).replace(/\\/g, '/')).toMatch(/scripts\/social-video\/\.cache\/supertonic-3$/);
    expect(defaultCacheDir({ SUPERTONIC_MODEL_DIR: '/tmp/altro' })).toBe('/tmp/altro');
  });
});

describe('rilievi del revisore su #21988', () => {
  it('opts.workers e SOCIAL_EXPLAINER_WORKERS hanno la stessa regola', () => {
    expect(parseWorkers(3, 'opts.workers')).toBe(3);
    expect(parseWorkers('2', 'x')).toBe(2);
    for (const bad of [0, -1, 1.5, NaN, '', ' ', 'due', null, undefined, Infinity]) expect(() => parseWorkers(bad, 'opts.workers')).toThrow(/opts\.workers non valido/);
    expect(defaultWorkers({ SOCIAL_EXPLAINER_WORKERS: '3' })).toBe(3);
    expect(() => defaultWorkers({ SOCIAL_EXPLAINER_WORKERS: '0' })).toThrow(/SOCIAL_EXPLAINER_WORKERS non valido/);
  });
  it('--first= malformato è un errore, non «tutto il video»', () => {
    expect(parseFirst('8')).toBe(8);
    expect(parseFirst('1.5')).toBe(1.5);
    for (const bad of ['', 'x', '0', '-3', 'NaN', 'Infinity', '8s']) expect(() => parseFirst(bad)).toThrow(/--first= non valido/);
  });
});
