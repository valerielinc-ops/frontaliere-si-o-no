#!/usr/bin/env node
// @manual-tool — run against an explicitly selected rendered video or audio; ASR inputs and credentials are not a repository-wide CI fixture.
// Rilancia il controllo dei numeri detti su un video GIÀ costruito (senza ricostruirlo) o su un audio manomesso.
//   node scripts/social-video/tools/check-numbers.mjs --work=<cartella work del video> [--audio=<file>] [--no-second-opinion]
// Con --audio trascrive quel file con Parakeet (motore primario) e, solo se manca un numero, con Whisper (secondo parere) e con la
// frase isolata. Senza --audio legge la trascrizione già salvata (work/asr-final), senza rifare nulla. Esce con 1 se il controllo
// fallisce e stampa il valore atteso e quello sentito; il motore usato sta nel risultato.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { transcribeDetailed } from '../lib/asr.mjs';
import { normalizeSpokenValues } from '../lib/asr-checks.mjs';
import { ffmpeg } from '../lib/media.mjs';
import { checkSpokenNumbers } from '../lib/qa.mjs';

export async function checkNumbersOnWork(work, { audio, secondOpinion = true, env = process.env, transcribe = transcribeDetailed } = {}) {
  const plan = JSON.parse(readFileSync(path.join(work, 'plan.json'), 'utf8'));
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'check-numbers-'));
  let primary; let engines = 'trascrizione salvata';
  if (audio) { const r = await transcribe(audio, { dir: path.join(tmp, 'parakeet'), env, engine: 'parakeet' }); primary = r.words; engines = `${r.engine} (${r.seconds} s)`; }
  else {
    const raw = JSON.parse(readFileSync(path.join(work, 'asr-final', 'transcript.json'), 'utf8'));
    primary = (Array.isArray(raw) ? raw : raw.words).map((w) => ({ text: String(w.text), start: Number(w.start), end: Number(w.end) }));
  }
  const values = plan.spokenValues ?? [];
  const words = values.length ? normalizeSpokenValues(plan.words, values) : plan.words;
  const heard = (list) => values.length ? normalizeSpokenValues(list, values, { transcript: true }) : list;
  primary = heard(primary);
  const language = plan.language ? { language: plan.language } : {};
  let r = await checkSpokenNumbers({ words, transcript: primary });
  if (!r.ok && audio && secondOpinion) {
    const second = await transcribe(audio, { dir: path.join(tmp, 'whisper'), env, ...language, engine: 'whisper' });
    let clip = 0;
    const retranscribe = async ({ from, to }) => {
      const dir = path.join(tmp, `clip-${clip++}`);
      mkdirSync(dir, { recursive: true });
      const wav = path.join(dir, 'frase.wav');
      await ffmpeg(['-y', '-ss', String(from), '-t', String(Math.max(0.5, to - from)), '-i', audio, '-vn', '-ac', '1', '-ar', '16000', wav]);
      return heard((await transcribe(wav, { dir: path.join(dir, 'asr'), env, ...language, engine: 'whisper' })).words);
    };
    r = await checkSpokenNumbers({ words, transcript: primary, second: heard(second.words), retranscribe });
    engines = `${engines} + whisper (${second.seconds} s)`;
  }
  return { ...r, engines };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const a = Object.fromEntries(process.argv.slice(2).map((x) => { const m = /^--([a-z-]+)(?:=(.*))?$/u.exec(x); return m ? [m[1], m[2] ?? true] : []; }));
  if (!a.work || (a.audio && !existsSync(a.audio))) { console.error('uso: check-numbers.mjs --work=<cartella work> [--audio=<file>] [--no-second-opinion]'); process.exit(2); }
  checkNumbersOnWork(path.resolve(a.work), { audio: a.audio ? path.resolve(a.audio) : undefined, secondOpinion: !a['no-second-opinion'] })
    .then((c) => { console.log(JSON.stringify(c, null, 2)); process.exit(c.ok ? 0 : 1); })
    .catch((e) => { console.error(e.message); process.exit(2); });
}
