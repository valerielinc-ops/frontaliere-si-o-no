// Controlli sulla trascrizione del video finito: ritrascrizione (soglia 90%) e numeri detti, con DUE motori.
//   1. Parakeet sul file intero: sente tutte le frasi, in pochi secondi. È il motore primario.
//   2. Whisper sul file intero SOLO come secondo parere, e solo se Parakeet da solo non arriva al 90% o manca un numero.
//      Una parola (o un numero) è ritrovata se ALMENO UNO dei due motori l'ha sentita nella sua posizione.
//   3. Se un numero manca ancora, la frase che lo contiene si ritrascrive isolata (Whisper), una volta sola.
// Soglia invariata, nessuna parola esclusa dal conteggio, nessun ripiego silenzioso sul motore: il motore usato lo dice la risposta.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { transcribeDetailed } from './asr.mjs';
import { checkSpokenNumbers, checkTranscription } from './qa.mjs';
import { ffmpeg } from './media.mjs';

const fold = (text) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Convert an exact spelled-out amount into its card value before numeric comparison. */
export function normalizeSpokenValues(words, values, { transcript = false } = {}) {
  const out = [];
  for (let i = 0; i < words.length;) {
    const w = words[i];
    let match;
    for (const { scene, spokenValue, value } of values) {
      if (!transcript && w.scene !== scene) continue;
      const target = fold(spokenValue);
      let actual = '';
      for (let j = i; j < words.length && actual.length < target.length; j++) {
        if (!transcript && words[j].scene !== scene) break;
        actual += fold(words[j].text);
        if (!target.startsWith(actual)) break;
        if (actual === target) {
          match = { endIndex: j, text: String(value) };
          break;
        }
      }
      if (match) break;
    }
    if (match) {
      out.push({ ...w, text: match.text, end: words[match.endIndex].end });
      i = match.endIndex + 1;
    } else {
      out.push(transcript ? { ...w, text: w.text.replace(/€(?=\d)|(?<=\d)€/gu, '') } : w);
      i++;
    }
  }
  return out;
}

const brief = (r) => ({ engine: r.engine, model: r.model, seconds: r.seconds, words: r.words.length });

/**
 * @param {{ forms: object[], words: {text:string,start:number,end:number}[], videoPath: string, workDir: string, env?: object, language?: string,
 *   spokenValues?: {scene:number, spokenValue:string, value:number}[],
 *   transcribe?: typeof transcribeDetailed, cut?: (from:number,to:number,wav:string)=>Promise<void> }} a
 *   forms: parole attese con `at` (secondi); words: le parole del copione con i tempi dell'allineamento
 * @returns {Promise<{ checks: object[], asr: object }>}
 */
export async function runTranscriptionChecks({ forms, words, videoPath, workDir, env, language, spokenValues = [], transcribe = transcribeDetailed, cut }) {
  const cutClip = cut ?? (async (from, to, wav) => { await ffmpeg(['-y', '-ss', String(from), '-t', String(Math.max(0.5, to - from)), '-i', videoPath, '-vn', '-ac', '1', '-ar', '16000', wav]); });
  const primary = await transcribe(videoPath, { dir: path.join(workDir, 'asr-final'), env, engine: 'parakeet' });
  if (primary.engine !== 'parakeet') throw new Error(`controllo finale: chiesto parakeet, ottenuto ${primary.engine}`);
  let cov = checkTranscription(forms, primary.words, { engines: 'parakeet' });
  const numericWords = spokenValues.length ? normalizeSpokenValues(words, spokenValues) : words;
  const heardNumbers = (list) => spokenValues.length ? normalizeSpokenValues(list, spokenValues, { transcript: true }) : list;
  const heard = heardNumbers(primary.words);
  let num = await checkSpokenNumbers({ words: numericWords, transcript: heard });
  let second = null; let reason = null;
  if (!cov.ok || !num.ok) {
    reason = [!cov.ok && `ritrascrizione ${Math.round(cov.coverage * 1000) / 10}%`, !num.ok && 'numero non ritrovato'].filter(Boolean).join(' + ');
    second = await transcribe(videoPath, { dir: path.join(workDir, 'asr-final-whisper'), env, ...(language ? { language } : {}), engine: 'whisper' });
    if (second.engine !== 'whisper') throw new Error(`secondo parere: chiesto whisper, ottenuto ${second.engine}`);
    cov = checkTranscription(forms, primary.words, { second: second.words, engines: 'parakeet + whisper' });
  }
  // numeri: con il secondo parere (se c'è) e, per quelli ancora mancanti, la frase isolata (una volta sola, Whisper)
  let clip = 0;
  const retranscribe = async ({ from, to }) => {
    const dir = path.join(workDir, `asr-numeri-${clip++}`);
    mkdirSync(dir, { recursive: true });
    const wav = path.join(dir, 'frase.wav');
    await cutClip(from, to, wav);
    return heardNumbers((await transcribe(wav, { dir: path.join(dir, 'asr'), env, ...(language ? { language } : {}), engine: 'whisper' })).words);
  };
  if (!num.ok || second) num = await checkSpokenNumbers({ words: numericWords, transcript: heard, second: second && heardNumbers(second.words), retranscribe });
  return { checks: [cov, num], asr: { primary: brief(primary), second: second ? brief(second) : null, secondOpinion: Boolean(second), reason, clips: clip } };
}
