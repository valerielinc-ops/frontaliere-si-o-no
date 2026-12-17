// Trascrizione con parole e tempi via `hyperframes transcribe` (Parakeet se copre la lingua, altrimenti whisper).
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runHyperframes } from './hf.mjs';

/** @returns {Promise<{text:string,start:number,end:number}[]>} */
export async function transcribe(file, { dir, language = 'it', env, engine = 'auto' } = {}) {
  if (!/^[a-z][a-z0-9-]{1,20}$/u.test(String(engine))) throw new Error(`motore ASR non valido: «${engine}»`);
  mkdirSync(dir, { recursive: true });
  const r = await runHyperframes(['transcribe', path.resolve(file), '--engine', engine, '--language', language, '--json', '--dir', dir], { cwd: dir, env, timeoutMs: 600000 });
  const start = r.stdout.indexOf('{');
  if (r.code !== 0 || start < 0) throw new Error(`hyperframes transcribe ha fallito (exit ${r.code}): ${(r.stderr || r.stdout).slice(-400)}`);
  const meta = JSON.parse(r.stdout.slice(start));
  if (!meta.ok || !meta.transcriptPath) throw new Error(`trascrizione non riuscita: ${r.stdout.slice(0, 300)}`);
  const words = JSON.parse(readFileSync(meta.transcriptPath, 'utf8'));
  return (Array.isArray(words) ? words : words.words ?? []).map((w) => ({ text: String(w.text), start: Number(w.start), end: Number(w.end) }));
}
