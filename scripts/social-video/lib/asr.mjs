// Trascrizione con parole e tempi via `hyperframes transcribe`. Due motori, mai uno a caso:
//   - parakeet (NVIDIA Parakeet TDT 0.6B v3, via sherpa-onnx): il motore primario ovunque. Sente tutte le frasi, in pochi secondi.
//   - whisper (small multilingue): SOLO secondo parere, quando Parakeet da solo non basta. Salta frasi intere.
// HyperFrames usa Whisper anche con `--engine parakeet` se si passa `--language` e Whisper è presente: Parakeet parte solo
// SENZA `--language` (sceglie da sé la lingua). Per questo il motore effettivo si legge dalla risposta e, se non è quello
// chiesto, si ferma: nessun ripiego silenzioso.
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runHyperframes } from './hf.mjs';

export const ASR_ENGINES = Object.freeze(['parakeet', 'whisper']);

/**
 * @typedef {{ text: string, start: number, end: number }} AsrWord
 * @returns {Promise<{ words: AsrWord[], engine: string, model: string|null, seconds: number }>}
 */
export async function transcribeDetailed(file, { dir, language = 'it', env, engine = 'parakeet', timeoutMs = 600000, run = runHyperframes } = {}) {
  if (!ASR_ENGINES.includes(engine)) throw new Error(`motore ASR non valido: «${engine}» (ammessi: ${ASR_ENGINES.join(', ')}; «auto» sceglie Whisper se c'è la lingua e non è ammesso)`);
  if (!/^[a-z]{2,3}$/u.test(String(language))) throw new Error(`lingua ASR non valida: «${language}»`);
  mkdirSync(dir, { recursive: true });
  // Parakeet: niente --language (con la lingua HyperFrames passa a Whisper). Whisper: la lingua serve.
  const args = ['transcribe', path.resolve(file), '--engine', engine, ...(engine === 'whisper' ? ['--language', language] : []), '--json', '--dir', dir];
  const t0 = Date.now();
  const r = await run(args, { cwd: dir, env, timeoutMs });
  const start = r.stdout.indexOf('{');
  if (r.code !== 0 || start < 0) throw new Error(`hyperframes transcribe (${engine}) ha fallito (exit ${r.code}): ${[r.stdout, r.stderr].map((out) => String(out ?? '').trim().slice(-400)).filter(Boolean).join(' | ')}`);
  const meta = JSON.parse(r.stdout.slice(start));
  if (!meta.ok || !meta.transcriptPath) throw new Error(`trascrizione (${engine}) non riuscita: ${r.stdout.slice(0, 300)}`);
  // il motore usato deve essere quello chiesto: HyperFrames può passare a Whisper senza dirlo altrove
  if (meta.engine !== engine) throw new Error(`motore ASR diverso dal richiesto: chiesto ${engine}, usato ${meta.engine ?? 'sconosciuto'} (${meta.model ?? 'modello ignoto'}). Per Parakeet: hyperframes models install parakeet`);
  const raw = JSON.parse(readFileSync(meta.transcriptPath, 'utf8'));
  const words = (Array.isArray(raw) ? raw : raw.words ?? []).map((w) => ({ text: String(w.text), start: Number(w.start), end: Number(w.end) }));
  return { words, engine: meta.engine, model: meta.model ?? null, seconds: Math.round((Date.now() - t0)) / 1000 };
}

/**
 * Solo le parole (compatibile con chi si aspetta un array); `engine` e `model` stanno sull'array come proprietà non enumerabili.
 * @returns {Promise<AsrWord[]>}
 */
export async function transcribe(file, opts = {}) {
  const r = await transcribeDetailed(file, opts);
  Object.defineProperties(r.words, { engine: { value: r.engine }, model: { value: r.model }, seconds: { value: r.seconds } });
  return r.words;
}
