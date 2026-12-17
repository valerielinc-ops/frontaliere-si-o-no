#!/usr/bin/env node
// Rilancia il controllo dei numeri detti su un video GIÀ costruito (senza ricostruirlo) o su un audio manomesso.
//   node scripts/social-video/tools/check-numbers.mjs --work=<cartella work del video> [--audio=<file>] [--no-retranscribe]
// Senza --audio usa la trascrizione già salvata (work/asr-final); con --audio trascrive quel file (e ritrascrive la frase
// dubbia da lì). Esce con 1 se il controllo fallisce e stampa il valore atteso e quello sentito.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { transcribe } from '../lib/asr.mjs';
import { ffmpeg } from '../lib/media.mjs';
import { checkSpokenNumbers } from '../lib/qa.mjs';

export async function checkNumbersOnWork(work, { audio, retranscribe = true, env = process.env } = {}) {
  const plan = JSON.parse(readFileSync(path.join(work, 'plan.json'), 'utf8'));
  let transcript;
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'check-numbers-'));
  if (audio) transcript = await transcribe(audio, { dir: path.join(tmp, 'asr'), env });
  else {
    const raw = JSON.parse(readFileSync(path.join(work, 'asr-final', 'transcript.json'), 'utf8'));
    transcript = (Array.isArray(raw) ? raw : raw.words).map((w) => ({ text: String(w.text), start: Number(w.start), end: Number(w.end) }));
  }
  const source = audio ?? [path.join(work, 'video-enc.mp4'), path.join(work, 'mix.wav')].find((f) => existsSync(f));
  let clip = 0;
  const again = retranscribe && source ? async ({ from, to }) => {
    const dir = path.join(tmp, `clip-${clip++}`);
    mkdirSync(dir, { recursive: true });
    const wav = path.join(dir, 'frase.wav');
    await ffmpeg(['-y', '-ss', String(from), '-t', String(Math.max(0.5, to - from)), '-i', source, '-vn', '-ac', '1', '-ar', '16000', wav]);
    return transcribe(wav, { dir: path.join(dir, 'asr'), env });
  } : undefined;
  return checkSpokenNumbers({ words: plan.words, transcript, retranscribe: again });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const a = Object.fromEntries(process.argv.slice(2).map((x) => { const m = /^--([a-z-]+)(?:=(.*))?$/u.exec(x); return m ? [m[1], m[2] ?? true] : []; }));
  if (!a.work) { console.error('uso: check-numbers.mjs --work=<cartella work> [--audio=<file>] [--no-retranscribe]'); process.exit(2); }
  checkNumbersOnWork(path.resolve(a.work), { audio: a.audio ? path.resolve(a.audio) : undefined, retranscribe: !a['no-retranscribe'] })
    .then((c) => { console.log(JSON.stringify(c, null, 2)); process.exit(c.ok ? 0 : 1); })
    .catch((e) => { console.error(e.message); process.exit(2); });
}
