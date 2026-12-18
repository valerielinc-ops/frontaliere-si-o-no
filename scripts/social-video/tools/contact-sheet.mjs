#!/usr/bin/env node
// Mosaico dei fotogrammi per la revisione a occhio: 1 fotogramma ogni 0,5 s nei
// primi 6 s, poi ogni 1,5 s. Ordine di lettura: da sinistra a destra, dall'alto.
//   node scripts/social-video/tools/contact-sheet.mjs <video.mp4> <mosaico.png> [colonne=8] [larghezza-cella=216] [--first=8]
// Con --first=N il mosaico è solo dei primi N secondi, un fotogramma ogni 0,5 s (revisione del gancio).
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { probe, ffmpeg } from '../lib/media.mjs';

export function sheetTimes(duration, { head = 6, headStep = 0.5, step = 1.5 } = {}) {
  const t = [];
  for (let x = 0; x < Math.min(head, duration); x += headStep) t.push(Math.round(x * 1000) / 1000);
  for (let x = head; x < duration - 0.05; x += step) t.push(Math.round(x * 1000) / 1000);
  return t;
}

/** Solo il gancio: un fotogramma ogni `step` s da 0 a `until` s. */
export function hookTimes(duration, { until = 8, step = 0.5 } = {}) {
  const t = [];
  for (let x = 0; x < Math.min(until, duration); x += step) t.push(Math.round(x * 1000) / 1000);
  return t;
}

/** Valore di --first=: numero > 0 (secondi). Qualunque altra cosa è un errore, non «tutto il video». */
export function parseFirst(text) {
  const n = text.trim() === '' ? NaN : Number(text);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--first= non valido: «${text}» (secondi, numero maggiore di 0)`);
  return n;
}

export async function contactSheet(video, out, { cols = 8, cellW = 216, firstSec = 0 } = {}) {
  const info = await probe(video);
  const fps = info.video.fps || 30;
  const times = firstSec ? hookTimes(info.durationSec, { until: firstSec }) : sheetTimes(info.durationSec);
  const cellH = Math.round((cellW * 16) / 9 / 2) * 2;
  const sel = times.map((t) => `eq(n\\,${Math.round(t * fps)})`).join('+');
  const rows = Math.ceil(times.length / cols);
  await ffmpeg(['-y', '-i', video, '-an', '-vf', `select='${sel}',scale=${cellW}:${cellH}:flags=area,tile=${cols}x${rows}:padding=4:color=0x101018`, '-vsync', '0', '-frames:v', '1', out]);
  return { times, cols, rows, cellW, cellH };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const argv = process.argv.slice(2);
  const firstArg = argv.find((a) => a === '--first' || a.startsWith('--first='));
  const first = firstArg === undefined ? 0 : parseFirst(firstArg.slice(8));
  const [video, out, cols, cellW] = argv.filter((a) => !a.startsWith('--'));
  if (!video || !out) { console.error('uso: contact-sheet.mjs <video.mp4> <mosaico.png> [colonne] [larghezza] [--first=8]'); process.exit(2); }
  contactSheet(video, out, { cols: cols ? Number(cols) : 8, cellW: cellW ? Number(cellW) : 216, firstSec: first }).then((r) => console.log(JSON.stringify(r)));
}
