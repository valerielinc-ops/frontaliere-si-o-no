// Trascrizione dei controlli: Parakeet primo motore, Whisper secondo parere; abbreviazioni col punto; manifest dei modelli.
// Nessuna rete e nessun modello: il motore è iniettato.
// @ts-nocheck
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { transcribe, transcribeDetailed } from '../scripts/social-video/lib/asr.mjs';
import { runTranscriptionChecks } from '../scripts/social-video/lib/asr-checks.mjs';
import { matchForms } from '../scripts/social-video/lib/forms-match.mjs';
import { alignSpoken, scriptWords } from '../scripts/social-video/lib/align.mjs';
import { checkSpokenNumbers, checkTranscription } from '../scripts/social-video/lib/qa.mjs';
import { toSpeech } from '../scripts/social-video/lib/speech-it.mjs';
import { abbreviationKey, endsSentence, ABBREVIATIONS } from '../scripts/social-video/lib/abbreviations.mjs';
import { captionGroups } from '../scripts/social-video/lib/compose.mjs';
import { splitUnits } from '../scripts/social-video/lib/tts-providers/supertonic/direction.mjs';
import { resolveConfig } from '../scripts/social-video/lib/tts-providers/supertonic/config.mjs';
import { verifyAsr, ASR_MANIFEST } from '../scripts/social-video/tools/verify-model-cache.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'asr-test-'));
/** l'errore atteso di una promise (senza `.rejects`: gira anche nel lanciatore minimale) */
async function failsWith(p: Promise<any>, re: RegExp) {
  let msg: string | null = null;
  try { await p; } catch (e: any) { msg = String(e.message); }
  if (msg === null) throw new Error(`atteso un errore ${re}, nessun errore`);
  expect(msg).toMatch(re);
}
const W = (...ws: string[]) => ws.map((text, i) => ({ text, start: i * 0.5, end: i * 0.5 + 0.4 }));

describe('asr.mjs: il motore chiesto è il motore usato', () => {
  function fakeRun(engineReturned: string, words = [{ text: 'ciao', start: 0, end: 0.4 }]) {
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      const dir = args[args.indexOf('--dir') + 1];
      const file = path.join(dir, 'transcript.json');
      fs.writeFileSync(file, JSON.stringify(words));
      return { code: 0, stdout: JSON.stringify({ ok: true, engine: engineReturned, model: `${engineReturned}-model`, transcriptPath: file }), stderr: '' };
    };
    return { run, calls };
  }
  it('Parakeet parte SENZA --language (con la lingua HyperFrames passa a Whisper); Whisper la vuole', async () => {
    const p = fakeRun('parakeet'); const w = fakeRun('whisper');
    await transcribeDetailed('x.wav', { dir: tmp(), engine: 'parakeet', run: p.run });
    await transcribeDetailed('x.wav', { dir: tmp(), engine: 'whisper', run: w.run });
    expect(p.calls[0]).toContain('--engine'); expect(p.calls[0][p.calls[0].indexOf('--engine') + 1]).toBe('parakeet');
    expect(p.calls[0]).not.toContain('--language');
    expect(w.calls[0]).toContain('--language');
  });
  it('se HyperFrames risponde con un altro motore, si ferma: niente ripiego silenzioso', async () => {
    const r = fakeRun('whisper');
    await failsWith(transcribeDetailed('x.wav', { dir: tmp(), engine: 'parakeet', run: r.run }), /chiesto parakeet, usato whisper/);
  });
  it('«auto» e i motori sconosciuti sono rifiutati; il default è Parakeet', async () => {
    const r = fakeRun('parakeet');
    await failsWith(transcribeDetailed('x.wav', { dir: tmp(), engine: 'auto', run: r.run }), /motore ASR non valido/);
    await transcribeDetailed('x.wav', { dir: tmp(), run: r.run });
    expect(r.calls[0][r.calls[0].indexOf('--engine') + 1]).toBe('parakeet');
  });
  it('restituisce motore, modello e tempo; `transcribe` li mette sull\'array', async () => {
    const r = fakeRun('parakeet');
    const d = await transcribeDetailed('x.wav', { dir: tmp(), run: r.run });
    expect(d).toMatchObject({ engine: 'parakeet', model: 'parakeet-model' });
    expect(d.words).toEqual([{ text: 'ciao', start: 0, end: 0.4 }]);
    expect(typeof d.seconds).toBe('number');
    expect(typeof transcribe).toBe('function');
  });
  it('la configurazione della voce usa Parakeet e rifiuta «auto»', () => {
    expect(resolveConfig({}).asrEngine).toBe('parakeet');
    expect(() => resolveConfig({ direction: { params: { asrEngine: 'auto' } } })).toThrow(/asrEngine/);
  });
});

describe('forms-match: una parola vale solo dove è detta', () => {
  it('`allow` esclude un ritrovamento fuori posizione e `at` dice dove è stato ritrovato', () => {
    const items = [{ alts: [['ciao']] }];
    const got = ['ciao', 'x', 'y', 'ciao'];
    const first = matchForms(items, got, { allow: (_i: number, j: number) => j === 0 });
    expect(first.matched).toEqual([true]); expect(first.at[0]).toBe(0);
    const last = matchForms(items, got, { allow: (_i: number, j: number) => j === 3 });
    expect(last.matched).toEqual([true]); expect(last.at[0]).toBe(3);
    const none = matchForms(items, got, { allow: (_i: number, j: number) => j === 2 });
    expect(none.matched).toEqual([false]); expect(none.at[0]).toBe(-1);
  });
});

describe('ritrascrizione con due motori', () => {
  const SAY = 'Il frontaliere paga le imposte alla fonte in Svizzera ogni mese.';
  function forms(say: string) {
    const sp = toSpeech(say);
    const shown = scriptWords([{ say }]);
    const timed = sp.tokens.map((t: any, i: number) => ({ text: t.spoken, start: i * 0.5, end: i * 0.5 + 0.4 }));
    const al = alignSpoken(shown, [{ index: 0, tokens: sp.tokens }], timed, { duration: sp.tokens.length * 0.5 + 0.5 });
    return al.forms.map((f: any, i: number) => ({ ...f, at: al.words[i].start }));
  }
  const all = SAY.replace(/\./g, '').split(' ');
  it('Parakeet che sente tutto passa da solo, senza secondo parere', () => {
    const r = checkTranscription(forms(SAY), W(...all), { engines: 'parakeet' });
    expect(r.ok).toBe(true); expect(r.coverage).toBe(1); expect(r.detail).toMatch(/\[parakeet\]/);
  });
  it('un motore che salta frasi non passa; l\'altro che le ha sentite fa passare, per merito (soglia invariata)', () => {
    const a = W(...all.slice(0, 5));          // primo motore: sente solo 5 parole su 11
    const b = W(...all);                      // secondo: tutte
    const only = checkTranscription(forms(SAY), a);
    expect(only.ok).toBe(false); expect(only.coverage).toBeLessThan(0.6);
    const both = checkTranscription(forms(SAY), a, { second: b, engines: 'parakeet + whisper' });
    expect(both.ok).toBe(true);
    expect(both.detail).toMatch(/primo motore .*secondo .*insieme/);
  });
  it('se nessuno dei due ha sentito la parola, resta mancante: la soglia non si allenta', () => {
    const a = W(...all.slice(0, 4)); const b = W(...all.slice(0, 5));
    const r = checkTranscription(forms(SAY), a, { second: b });
    expect(r.ok).toBe(false);
    expect(r.missed.length).toBeGreaterThan(1);
  });
  it('una parola ritrovata lontano dal punto in cui è detta non conta', () => {
    const far = all.map((text, i) => ({ text, start: 30 + i * 0.5, end: 30.4 + i * 0.5 })); // tutto 30 s più tardi
    expect(checkTranscription(forms(SAY), far).ok).toBe(false);
  });
});

describe('numeri con due motori', () => {
  const words = [{ text: 'Costa', start: 0, end: 0.4 }, { text: '64', start: 0.5, end: 0.9 }, { text: 'mila', start: 1, end: 1.4 }, { text: 'franchi.', start: 1.5, end: 1.9 }];
  it('il numero che Parakeet non ha sentito ma Whisper sì, vale', async () => {
    const parakeet = W('Costa', 'franchi.');
    const whisper = W('Costa', '64.000', 'franchi.');
    expect((await checkSpokenNumbers({ words, transcript: parakeet })).ok).toBe(false);
    expect((await checkSpokenNumbers({ words, transcript: parakeet, second: whisper })).ok).toBe(true);
  });
  it('un numero DIVERSO sentito da entrambi resta bocciato, con atteso e sentito', async () => {
    const r = await checkSpokenNumbers({ words, transcript: W('Costa', '34.000', 'franchi.'), second: W('Costa', 'trentaquattromila', 'franchi.') });
    expect(r.ok).toBe(false); expect(r.detail).toMatch(/atteso 64000.*sentito 34000/);
  });
});

describe('runTranscriptionChecks: Parakeet primo, Whisper solo quando serve', () => {
  const SAY = 'Il frontaliere paga 64 mila franchi di imposte alla fonte ogni anno.';
  const sp = toSpeech(SAY); const shown = scriptWords([{ say: SAY }]);
  const timed = sp.tokens.map((t: any, i: number) => ({ text: t.spoken, start: i * 0.5, end: i * 0.5 + 0.4 }));
  const al = alignSpoken(shown, [{ index: 0, tokens: sp.tokens }], timed, { duration: sp.tokens.length * 0.5 + 0.5 });
  const forms = al.forms.map((f: any, i: number) => ({ ...f, at: al.words[i].start }));
  const good = al.words.map((w: any) => ({ text: w.text, start: w.start, end: w.end }));
  const make = (byEngine: Record<string, any[]>, log: string[], returned?: Record<string, string>) => async (file: string, o: any) => {
    log.push(o.engine);
    return { words: byEngine[o.engine] ?? [], engine: returned?.[o.engine] ?? o.engine, model: `${o.engine}-m`, seconds: 1.5 };
  };
  const run = (transcribe: any) => runTranscriptionChecks({ forms, words: al.words, videoPath: 'v.mp4', workDir: tmp(), transcribe, cut: async () => {} });

  it('Parakeet sente tutto: Whisper non viene mai chiamato', async () => {
    const log: string[] = [];
    const r = await run(make({ parakeet: good }, log));
    expect(log).toEqual(['parakeet']);
    expect(r.checks.every((c: any) => c.ok)).toBe(true);
    expect(r.asr).toMatchObject({ secondOpinion: false, primary: { engine: 'parakeet' } });
  });
  it('Parakeet salta frasi: Whisper è il secondo parere sul file intero (una sola volta) e si passa per merito', async () => {
    const log: string[] = [];
    const r = await run(make({ parakeet: good.slice(0, 4), whisper: good }, log));
    expect(log.filter((e) => e === 'whisper')).toHaveLength(1);
    expect(r.asr.secondOpinion).toBe(true);
    expect(r.checks[0].ok).toBe(true); expect(r.checks[0].detail).toMatch(/parakeet \+ whisper/);
    expect(r.checks[0].coveragePrimary).toBeLessThan(0.9);
  });
  it('manca un numero in Parakeet: secondo parere; ancora mancante: la frase isolata, una volta sola, e poi si ferma', async () => {
    const noNum = good.filter((w: any) => !/^64$|^mila$/u.test(w.text));
    const log: string[] = [];
    const r = await run(make({ parakeet: noNum, whisper: noNum }, log));
    expect(r.checks[1].ok).toBe(false);
    expect(log.filter((e) => e === 'parakeet')).toHaveLength(1);
    expect(log.filter((e) => e === 'whisper').length).toBe(2); // file intero + frase isolata
    expect(r.asr.clips).toBe(1);
  });
  it('se HyperFrames usa un altro motore da quello chiesto, il controllo si ferma', async () => {
    await failsWith(run(make({ parakeet: good }, [], { parakeet: 'whisper' })), /chiesto parakeet, ottenuto whisper/);
  });
});

describe('abbreviazioni col punto: non chiudono la frase', () => {
  it('la tabella e il riconoscimento', () => {
    for (const a of ['St.', 'Dr.', 'Sig.', 'art.', 'ca.', 'ecc.', 'n.', 'Dott.ssa.']) expect(abbreviationKey(a), a).toBeTruthy();
    for (const a of ['Fine.', 'casa.', 'Moritz', 'St', 'n']) expect(abbreviationKey(a), a).toBeNull();
    for (const k of ['st', 'dr', 'sig', 'art', 'ca', 'ecc', 'n']) expect(Object.keys(ABBREVIATIONS)).toContain(k);
  });
  it('endsSentence: il punto di «St.» non chiude, quello di «Moritz.» sì', () => {
    expect(endsSentence('St.')).toBe(false); expect(endsSentence('ecc.')).toBe(false);
    expect(endsSentence('Moritz.')).toBe(true); expect(endsSentence('vero?')).toBe(true); expect(endsSentence('così:')).toBe(true); expect(endsSentence('«fine.»')).toBe(true);
  });
  it('voce: mostrato «St. Moritz», parlato «San Moritz», senza punto che spezzi', () => {
    const sp = toSpeech('Vai a St. Moritz in inverno.');
    expect(sp.spoken).toBe('Vai a San Moritz in inverno.');
    expect(sp.tokens.map((t: any) => t.shownIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(sp.shownWords).toEqual(['Vai', 'a', 'St.', 'Moritz', 'in', 'inverno.']);
    const units = splitUnits(sp);
    expect(units).toHaveLength(1); // una sola frase: il punto di «St.» non l'ha chiusa
    expect(toSpeech('Il Dr. Rossi, art. 5, ca. 40 euro, n. 12.').spoken).toBe('Il Dottor Rossi, articolo cinque, circa quaranta euro, numero dodici.');
    expect(toSpeech('Sig. Verdi e Dott.ssa Bianchi.').spoken).toBe('Signor Verdi e dottoressa Bianchi.');
  });
  it('«n.» è abbreviazione solo davanti a un numero', () => {
    expect(toSpeech('Il corso n. 5.').spoken).toBe('Il corso numero cinque.');
    expect(toSpeech('Dimmi la lettera n. Poi vai.').spoken).toContain('n.');
  });
  it('sottotitoli: «St.» non resta una riga da sola', () => {
    const ws = ['Vai', 'a', 'St.', 'Moritz', 'in', 'inverno.'].map((text, i) => ({ text, scene: 0, norm: text.toLowerCase(), idx: i }));
    const groups = captionGroups(ws).map((g: number[]) => g.map((k) => ws[k].text));
    expect(groups.flat()).toEqual(ws.map((w) => w.text));
    expect(groups.every((g: string[]) => !(g.length === 1 && g[0] === 'St.'))).toBe(true);
    // «St.» e «Moritz» stanno nello stesso gruppo
    const g = groups.find((x: string[]) => x.includes('St.'))!;
    expect(g).toContain('Moritz');
  });
  it('la frase di un numero non finisce a «St.»', async () => {
    const words = ['A', 'St.', 'Moritz', 'costa', '64', 'franchi.'].map((text, i) => ({ text, start: i * 0.5, end: i * 0.5 + 0.4 }));
    let clip: any = null;
    await checkSpokenNumbers({ words, transcript: W('A', 'San', 'Moritz', 'costa', 'franchi.'), retranscribe: async (c: any) => { clip = c; return []; } });
    expect(clip.from).toBeLessThan(0.1); // la frase parte da «A», non da «Moritz»
  });
});

describe('verifyAsr: Parakeet intero, Whisper intero se c è', () => {
  function fakeRoot(withWhisper: boolean, corrupt = false) {
    const root = tmp();
    const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
    const files: Record<string, { bytes: number; sha256: string }> = {};
    const dir = path.join(root, 'parakeet/p');
    fs.mkdirSync(dir, { recursive: true });
    for (const [n, c] of [['a.onnx', 'aaaa'], ['tokens.txt', 'tt']]) { const b = Buffer.from(c); fs.writeFileSync(path.join(dir, n), corrupt && n === 'a.onnx' ? 'xxxx' : b); files[n] = { bytes: b.length, sha256: sha(b) }; }
    const rt = path.join(root, 'optional', `sherpa-onnx-node@1-${process.platform}-${process.arch}`, 'node_modules/sherpa-onnx-node');
    fs.mkdirSync(rt, { recursive: true }); fs.writeFileSync(path.join(rt, 'package.json'), '{}');
    const wb = Buffer.from('whisper-bytes');
    if (withWhisper) { fs.mkdirSync(path.join(root, 'whisper/models'), { recursive: true }); fs.writeFileSync(path.join(root, 'whisper/models/ggml-x.bin'), wb); }
    const manifest = { parakeet: { dir: 'parakeet/p', files, runtime: { dir: 'optional', prefix: 'sherpa-onnx-node@', module: 'node_modules/sherpa-onnx-node/package.json' } }, whisper: { file: 'whisper/models/ggml-x.bin', bytes: wb.length, sha256: sha(wb) } };
    return { root, manifest };
  }
  it('cache intera: ok, Whisper facoltativo', async () => {
    const a = fakeRoot(false); const r = await verifyAsr({ root: a.root, manifest: a.manifest });
    expect(r.parakeet.files).toBe(2); expect(r.whisper.file).toBeNull();
    const b = fakeRoot(true); expect((await verifyAsr({ root: b.root, manifest: b.manifest })).whisper.file).toBe('ggml-x.bin');
  });
  it('un file di Parakeet corrotto, mancante o il runtime assente: non si salva', async () => {
    const c = fakeRoot(false, true);
    await failsWith(verifyAsr({ root: c.root, manifest: c.manifest }), /Parakeet.*SHA-256 errato|dimensione errata/);
    const m = fakeRoot(false); fs.rmSync(path.join(m.root, 'parakeet/p/tokens.txt'));
    await failsWith(verifyAsr({ root: m.root, manifest: m.manifest }), /mancante/);
    const r = fakeRoot(false); fs.rmSync(path.join(r.root, 'optional'), { recursive: true });
    await failsWith(verifyAsr({ root: r.root, manifest: r.manifest }), /runtime/);
  });
  it('un modello Whisper presente ma a metà non si salva', async () => {
    const w = fakeRoot(true); fs.writeFileSync(path.join(w.root, 'whisper/models/ggml-x.bin'), 'tronco');
    await failsWith(verifyAsr({ root: w.root, manifest: w.manifest }), /Whisper/);
  });
  it('il manifest reale elenca i quattro file di Parakeet con SHA-256 e la licenza', () => {
    expect(Object.keys(ASR_MANIFEST.parakeet.files)).toHaveLength(4);
    for (const f of Object.values(ASR_MANIFEST.parakeet.files) as any[]) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(ASR_MANIFEST.parakeet.license).toBe('CC-BY-4.0');
  });
});
